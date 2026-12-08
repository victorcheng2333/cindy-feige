import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Logger } from '../../interfaces/logger.js';
import type { TurnChangeCaptureHooks } from '../base-agent.js';
import { readAgyMcpCall } from './mcp-call.js';
import { asNonEmptyString, asRecord, type AcpToolCallFields } from './protocol.js';

const FILE_MUTATION_KINDS: ReadonlySet<string> = new Set(['edit', 'delete', 'move']);
const BACKGROUND_WORK_TOOLS: ReadonlySet<string> = new Set([
  'invoke_subagent', 'run_workflow', 'swarm', 'schedule', 'send_message',
]);
const MAX_VERIFY_BYTES = 4 * 1024 * 1024;
const IDLE_WAIT_MAX_MS = 2_000;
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
  sessionId: string;
  cwd: string;
  mcpServerNames?: readonly string[];
  subagentsLive?: () => boolean;
  logger?: Logger;
}

export class AgyTurnChangeTracker {
  private readonly mutations = new Set<string>();
  private readonly accounted = new Set<string>();
  private readonly opaque = new Set<string>();
  private readonly checked = new Set<string>();
  private readonly inFlight = new Set<Promise<void>>();
  private generation = 0;
  private launchedBackground = false;
  private inheritedBackground: 'yield' | 'subagents' | null = null;

  constructor(private readonly options: AgyTurnChangeTrackerOptions) {}

  get busy(): boolean {
    return this.inFlight.size > 0;
  }

  async idle(): Promise<void> {
    if (this.inFlight.size === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled([...this.inFlight]),
      new Promise<void>(done => { timer = setTimeout(done, IDLE_WAIT_MAX_MS); }),
    ]);
    if (timer) clearTimeout(timer);
  }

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

  beginTurn(): void {
    if (this.inheritedBackground === 'subagents' && !this.subagentsLive()) this.inheritedBackground = null;
    if (this.inheritedBackground) this.noteOpaque(INHERITED_BACKGROUND);
  }

  onToolUpdate(toolCall: AcpToolCallFields): Promise<void> {
    this.noteToolSeen(toolCall);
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
      this.noteOpaque(toolCall.toolCallId);
      return;
    }
    if (toolCall.kind && FILE_MUTATION_KINDS.has(toolCall.kind)) this.mutations.add(toolCall.toolCallId);
  }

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
    } catch { }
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
    } catch { }
  }
}
