/**
 * Feeds Cindy's "files changed in this turn" capture (and its Undo) for an Agy task.
 *
 * Measured on agy 1.5.20 (2026-12-01): the `diff` attached to `session/request_permission`
 * carries only the edited snippet (`oldText: "epsilon"`), while the completed
 * `tool_call_update` carries the whole file before and after. Recording the permission-time
 * `oldText` as a preimage would make Undo overwrite the file with that snippet, so this never
 * trusts it. Instead:
 *  - when Cindy answers Allow, agy has not written yet: the host reads the file from disk;
 *  - when an edit completes without that (Auto and Full access skip the request), its diff is
 *    used only if `newText` equals the file now on disk, which proves it is the whole file, and
 *    only when `oldText` is text (a `null` "new file" claim is not trusted: Undo would delete);
 *  - every command, every MCP call (like Claude Code's `mcp__*`), every subagent / workflow /
 *    timer launch (their own tool calls never reach this stream) and every edit not proven exact
 *    by the end of the turn is reported as an untracked ("opaque") write, so the card says it may
 *    be incomplete instead of offering a wrong or partial Undo;
 *  - a turn that starts while work from an earlier turn may still be running (that turn was
 *    yielded to a new message while held for background work, or a subagent it launched is
 *    still seen running) is reported as untracked too: that work can write during this turn.
 * Callers pass the translator's merged tool state: `tool_call_update` may omit `kind`.
 */
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Logger } from '../../interfaces/logger.js';
import type { TurnChangeCaptureHooks } from '../base-agent.js';
import { readAgyMcpCall } from './mcp-call.js';
import { asNonEmptyString, asRecord, type AcpToolCallFields } from './protocol.js';

const FILE_MUTATION_KINDS: ReadonlySet<string> = new Set(['edit', 'delete', 'move']);
/** Agy tools that start work whose file writes never appear as tool calls in this session. */
const BACKGROUND_WORK_TOOLS: ReadonlySet<string> = new Set([
  'invoke_subagent', 'run_workflow', 'swarm', 'schedule', 'send_message',
]);
/** Above this the after-image check is skipped and the write is reported as untracked. */
const MAX_VERIFY_BYTES = 4 * 1024 * 1024;
/** Turn end waits at most this long for completion checks, so capture never holds a reply back. */
const IDLE_WAIT_MAX_MS = 2_000;
/** Opaque-note key for delegated work carried over from an earlier turn. */
const INHERITED_BACKGROUND = 'background-work-from-earlier-turn';
const PATH_KEYS = ['AbsolutePath', 'Path', 'TargetFile', 'file_path', 'filePath', 'path', 'Source', 'Destination'] as const;

function targetPaths(toolCall: AcpToolCallFields): string[] {
  const paths = new Set<string>();
  for (const location of toolCall.locations ?? []) if (location.path.trim()) paths.add(location.path.trim());
  const input = asRecord(toolCall.rawInput);
  for (const key of PATH_KEYS) {
    const value = asNonEmptyString(input[key])?.trim();
    if (value) paths.add(value);
  }
  return [...paths];
}

function toolBaseName(toolCall: AcpToolCallFields): string {
  return (toolCall.name ?? toolCall.title ?? '').trim().replace(/^Run\s+/i, '').trim().toLowerCase();
}

interface FullFileDiff {
  path: string;
  oldText: string;
  newText: string;
}

/** Only diffs with text on both sides; anything else is not usable as an exact preimage. */
function completedDiffs(content: readonly unknown[] | undefined): FullFileDiff[] | undefined {
  const diffs: FullFileDiff[] = [];
  for (const entry of content ?? []) {
    const item = asRecord(entry);
    if (item.type !== 'diff') continue;
    const path = asNonEmptyString(item.path)?.trim();
    if (!path || typeof item.newText !== 'string' || typeof item.oldText !== 'string') return undefined;
    diffs.push({ path, oldText: item.oldText, newText: item.newText });
  }
  return diffs.length > 0 ? diffs : undefined;
}

export interface AgyTurnChangeTrackerOptions {
  hooks: TurnChangeCaptureHooks;
  /** Cindy task id the host keys the change set by. */
  sessionId: string;
  cwd: string;
  /** MCP servers handed to the session, to recognise `mcp_<server>_<tool>` calls. */
  mcpServerNames?: readonly string[];
  /** True while a subagent this session launched was recently seen running. */
  subagentsLive?: () => boolean;
  logger?: Logger;
}

export class AgyTurnChangeTracker {
  /** File edits seen this turn, and those whose preimage is known exactly. */
  private readonly mutations = new Set<string>();
  private readonly accounted = new Set<string>();
  /** Tools already reported as untracked this turn. */
  private readonly opaque = new Set<string>();
  /** Completed tool calls already checked. */
  private readonly checked = new Set<string>();
  private readonly inFlight = new Set<Promise<void>>();
  /** Bumped at every turn end; work that started in an earlier turn never reaches the host. */
  private generation = 0;
  /** This turn launched delegated work (subagent, workflow, swarm, timer, message). */
  private launchedBackground = false;
  /**
   * Work from an earlier turn may still be running: `yield` (that turn was handed over while held
   * for background work) or `subagents` (a subagent it launched was still seen running).
   */
  private inheritedBackground: 'yield' | 'subagents' | null = null;

  constructor(private readonly options: AgyTurnChangeTrackerOptions) {}

  /** True while a completion check has not reported to the host yet. */
  get busy(): boolean {
    return this.inFlight.size > 0;
  }

  /**
   * Resolves once pending completion checks reached the host (bounded). The host seals a turn's
   * change set when the turn ends, so these must land first.
   */
  async idle(): Promise<void> {
    if (this.inFlight.size === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled([...this.inFlight]),
      new Promise<void>(done => { timer = setTimeout(done, IDLE_WAIT_MAX_MS); }),
    ]);
    if (timer) clearTimeout(timer);
  }

  /** Call after Cindy decided to allow a request and before answering agy (nothing written yet). */
  async beforeApprovedWrite(toolCall: AcpToolCallFields): Promise<void> {
    this.noteToolSeen(toolCall);
    if (!toolCall.kind || !FILE_MUTATION_KINDS.has(toolCall.kind)) return;
    const paths = targetPaths(toolCall);
    if (paths.length === 0) return;
    const { hooks, sessionId, cwd } = this.options;
    const generation = this.generation;
    for (const targetPath of paths) {
      try {
        await hooks.beforeKnownFileWrite({ sessionId, provider: 'antigravity', cwd, targetPath });
      } catch (error) {
        this.options.logger?.warn('acp: could not capture an Agy edit target before approval', {
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
    }
    if (generation === this.generation) this.accounted.add(toolCall.toolCallId);
  }

  /**
   * Call when a turn starts (user prompt or autonomous turn), after the previous one ended.
   * Delegated work an earlier turn left running can write during this turn.
   */
  beginTurn(): void {
    if (this.inheritedBackground === 'subagents' && !this.subagentsLive()) this.inheritedBackground = null;
    if (this.inheritedBackground) this.noteOpaque(INHERITED_BACKGROUND);
  }

  /** Call with the merged tool state after every `tool_call` / `tool_call_update` while a turn runs. */
  onToolUpdate(toolCall: AcpToolCallFields): Promise<void> {
    this.noteToolSeen(toolCall);
    // agy applies an edit whole or not at all: a failed edit wrote nothing.
    if (toolCall.status === 'failed' && !this.accounted.has(toolCall.toolCallId)) this.mutations.delete(toolCall.toolCallId);
    if (toolCall.status !== 'completed' || !toolCall.kind || !FILE_MUTATION_KINDS.has(toolCall.kind)) {
      return Promise.resolve();
    }
    const id = toolCall.toolCallId;
    if (this.checked.has(id) || this.accounted.has(id)) return Promise.resolve();
    this.checked.add(id);
    const generation = this.generation;
    const work = this.recordCompletedEdit(toolCall, generation, performance.timeOrigin + performance.now());
    this.inFlight.add(work);
    void work.finally(() => this.inFlight.delete(work));
    return work;
  }

  /**
   * Call when a turn ends, before its end is published. Edits whose preimage is still unknown
   * are reported as untracked; per-turn state is cleared and late checks are dropped.
   * `yielded`: the turn was handed to a new message while held for background work.
   */
  endTurn(options: { yielded?: boolean } = {}): void {
    for (const id of this.mutations) if (!this.accounted.has(id)) this.noteOpaque(id);
    this.inheritedBackground = options.yielded
      ? 'yield'
      : (this.launchedBackground || this.inheritedBackground) && this.subagentsLive() ? 'subagents' : null;
    this.generation += 1;
    this.launchedBackground = false;
    this.mutations.clear();
    this.accounted.clear();
    this.opaque.clear();
    this.checked.clear();
  }

  private subagentsLive(): boolean {
    try {
      return this.options.subagentsLive?.() === true;
    } catch {
      return false;
    }
  }

  private noteToolSeen(toolCall: AcpToolCallFields): void {
    const delegated = BACKGROUND_WORK_TOOLS.has(toolBaseName(toolCall));
    if (delegated) this.launchedBackground = true;
    if (
      toolCall.kind === 'execute'
      || delegated
      || readAgyMcpCall(toolCall, this.options.mcpServerNames ?? [])
    ) {
      // Commands, MCP tools and delegated work can write anywhere, whether they finish, fail or
      // keep running.
      this.noteOpaque(toolCall.toolCallId);
      return;
    }
    if (toolCall.kind && FILE_MUTATION_KINDS.has(toolCall.kind)) this.mutations.add(toolCall.toolCallId);
  }

  /**
   * `observedAtMs`: when the completed edit arrived. The host drops a preimage observed before
   * its current turn began, which happens when a held turn's check lands after the next
   * message was dispatched.
   */
  private async recordCompletedEdit(
    toolCall: AcpToolCallFields,
    generation: number,
    observedAtMs: number,
  ): Promise<void> {
    const diffs = completedDiffs(toolCall.content);
    const { hooks, sessionId, cwd } = this.options;
    if (!diffs || !hooks.recordKnownFilePreimage) return;
    const matches = await Promise.all(diffs.map(diff => this.matchesDisk(diff)));
    if (matches.includes(false)) return;
    try {
      for (const diff of diffs) {
        // The turn ended meanwhile: `endTurn` already reported this edit as untracked.
        if (generation !== this.generation) return;
        await hooks.recordKnownFilePreimage({
          sessionId,
          provider: 'antigravity',
          cwd,
          targetPath: diff.path,
          beforeExists: true,
          beforeText: diff.oldText,
          observedAtMs,
        });
      }
      if (generation === this.generation) this.accounted.add(toolCall.toolCallId);
    } catch { /* Left unaccounted: reported as untracked when the turn ends. */ }
  }

  private async matchesDisk(diff: FullFileDiff): Promise<boolean> {
    const file = resolve(this.options.cwd, diff.path);
    try {
      const info = await stat(file);
      if (!info.isFile() || info.size > MAX_VERIFY_BYTES) return false;
      return await readFile(file, 'utf8') === diff.newText;
    } catch {
      return false;
    }
  }

  private noteOpaque(toolCallId: string): void {
    if (this.opaque.has(toolCallId)) return;
    this.opaque.add(toolCallId);
    const { hooks, sessionId, cwd } = this.options;
    try {
      hooks.noteOpaqueWrite({ sessionId, provider: 'antigravity', cwd });
    } catch { /* The host hook only records an incomplete-capture reason. */ }
  }
}
