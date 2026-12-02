/**
 * ACP `session/update` → Cindy `AgentEvent`, one instance per session.
 *
 * The instance outlives turns so a tool call that starts during autonomous
 * background work and finishes inside a later prompt keeps a single card.
 * `finish()` closes the current turn; whether events belong to a turn or to
 * background work is decided by the session when it emits them.
 *
 * Event payloads follow the shapes the other engines already emit (see
 * `agents/pi/translator.ts`), so the renderer, persistence and IM channels need
 * no ACP-specific branch:
 *  - text:      `{ text, isFinal: false }` deltas, then `{ text, isFinal: true, isFullText: true }` per segment
 *  - thinking:  `stage: 'start' | 'delta' | 'final'` with a stable `blockId`
 *  - tools:     `tool_use` (including input patches), then paired results when the call settles
 *  - turn end:  `done` with `result` = last non-empty assistant segment
 *
 * Usage, configuration and session-info updates are session state and are
 * handled by `AcpSession`, not here.
 */

import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createTwoFilesPatch } from 'diff';
import { extractAgySubagentConversationId } from '@cindy/maker-shared/agent-task';
import { parseMessageToolUse } from '@cindy/maker-shared/message-normalize';
import { collectNativeToolMedia, type NativeToolMedia } from '@cindy/maker-shared/tool-process-media';
import { readAgyMcpCall } from './mcp-call.js';
import type { AgentEvent } from '../../types/events.js';
import {
  asNonEmptyString,
  asRecord,
  normalizeToolCallFields,
  type AcpPromptUsage,
  type AcpRecord,
  type AcpStopReason,
  type AcpToolCallFields,
} from './protocol.js';

const MAX_TOOL_OUTPUT_CHARS = 200_000;
const OUTPUT_LIMIT_MESSAGE = 'The model reached its output limit. The response may be incomplete.';

interface ToolState extends AcpToolCallFields {
  settled: boolean;
  startedAt: number;
  /** Codex-shaped `changes` from a completed edit's diff, so the row shows a diff and +N/-N. */
  fileChanges?: AcpFileChange[];
}

interface AcpFileChange {
  path: string;
  kind: { type: 'add' | 'update' };
  diff: string;
}

/** agy's `generate_image` result text (agy 1.5.x: "Generated image is saved at %s."). */
const GENERATED_IMAGE_PREFIX = 'Generated image is saved at ';
const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp)$/i;

/**
 * The path in `generate_image`'s result: the line that starts with agy's sentence, found without
 * a regex (the text is model-controlled and may be large).
 */
function generatedImagePath(text: string): string | undefined {
  let at = text.indexOf(GENERATED_IMAGE_PREFIX);
  while (at > 0 && text[at - 1] !== '\n') at = text.indexOf(GENERATED_IMAGE_PREFIX, at + 1);
  if (at === -1) return undefined;
  const lineEnd = text.indexOf('\n', at);
  let path = text.slice(at + GENERATED_IMAGE_PREFIX.length, lineEnd === -1 ? undefined : lineEnd).trim();
  if (path.endsWith('.')) path = path.slice(0, -1);
  return isAbsolute(path) && IMAGE_FILE.test(path) ? path : undefined;
}

/**
 * Images a completed Agy tool produced, kept with its tool step like Codex `view_image`: ACP
 * image content blocks, and the file agy's own `generate_image` tool saved. Only that tool's
 * result names a file: text from pages, files, commands or MCP tools that happens to contain the
 * same sentence never pulls a local file into the task. The host keeps it only if the bytes are
 * an image.
 */
function agyToolMedia(tool: ToolState, renderedText: string): NativeToolMedia[] {
  const blocks = (tool.content ?? []).map((entry) => {
    const item = entry !== null && typeof entry === 'object' ? entry as Record<string, unknown> : null;
    return item?.type === 'content' ? item.content : entry;
  });
  const media = collectNativeToolMedia(blocks);
  if (normalizeAcpToolBaseName(tool) !== 'generate_image' || tool.kind === 'execute') return media;
  const saved = generatedImagePath(renderedText);
  if (saved) media.push({ kind: 'image', path: saved });
  return media;
}

/**
 * Larger edits keep the plain row; the diff then stays in the tool result only. The first bound
 * keeps the synchronous diff in the event path cheap; the second bounds what the row stores
 * (a rewrite of most of a file makes a patch as large as the file).
 */
const MAX_ROW_DIFF_SOURCE_CHARS = 256_000;
const MAX_ROW_DIFF_CHARS = 128_000;
/**
 * A diff of mostly different lines is slow (8,000 changed lines took 11.8 s, in the desktop main
 * process where Agy runs); every Agy diff gives up early instead.
 */
const DIFF_LIMITS = { context: 3, maxEditLength: 4_000, timeout: 100 } as const;

/** Above this the result text skips the diff without even splitting the files into lines. */
const MAX_RESULT_DIFF_SOURCE_CHARS = 1_000_000;

/** Unified diff of one file, or `undefined` when it is too large to compute quickly. */
function boundedFilePatch(path: string, oldText: string, newText: string): string | undefined {
  if (oldText.length + newText.length > MAX_RESULT_DIFF_SOURCE_CHARS) return undefined;
  // A new or emptied file is a linear diff, however many lines: no edit-length limit for it.
  const limits = oldText && newText ? DIFF_LIMITS : { context: DIFF_LIMITS.context, timeout: DIFF_LIMITS.timeout };
  return createTwoFilesPatch(path, path, oldText, newText, undefined, undefined, limits);
}

/**
 * Agy attaches the whole file before and after to a completed edit (`oldText` is `null` for a new
 * file). Shape it like Codex `file_change` so the existing diff view and stats render it.
 */
function completedEditChanges(content: readonly unknown[] | undefined): AcpFileChange[] | undefined {
  const changes: AcpFileChange[] = [];
  let size = 0;
  let patchChars = 0;
  for (const entry of content ?? []) {
    const item = asRecord(entry);
    if (item.type !== 'diff') continue;
    const path = asNonEmptyString(item.path);
    if (!path || typeof item.newText !== 'string' || (typeof item.oldText !== 'string' && item.oldText !== null)) return undefined;
    const oldText = typeof item.oldText === 'string' ? item.oldText : '';
    size += oldText.length + item.newText.length;
    if (size > MAX_ROW_DIFF_SOURCE_CHARS) return undefined;
    const diff = boundedFilePatch(path, oldText, item.newText);
    if (diff === undefined) return undefined;
    patchChars += diff.length;
    if (patchChars > MAX_ROW_DIFF_CHARS) return undefined;
    changes.push({ path, kind: { type: item.oldText === null ? 'add' : 'update' }, diff });
  }
  return changes.length > 0 ? changes : undefined;
}

interface ThinkingBlock {
  blockId: string;
  startedAt: number;
  text: string;
}

export interface AcpWarningClassification {
  error: string;
  reason: string;
  sdkError?: string;
  usageResetAt?: number;
  brokenSession?: boolean;
}

export interface AcpLaunchedSubagent {
  childId: string;
  parentToolUseId: string;
  title?: string;
  description?: string;
  spawnedAt: number;
}

export interface AcpUpdateTranslatorOptions {
  /** Unique per session; keeps thinking block ids distinct. */
  blockIdPrefix: string;
  now?: () => number;
  /** Enables Antigravity `invoke_subagent` → `agent_task_update` lifecycle events. */
  emitAgySubagentTasks?: boolean;
  /** MCP servers handed to the session, to recognise `mcp_<server>_<tool>` calls. */
  mcpServerNames?: readonly string[];
  onSubagentLaunched?: (launch: AcpLaunchedSubagent) => void;
  /** Fired whenever a subagent launcher (`invoke_subagent` / `swarm add`) completes, even without a childId in tool output. */
  onSubagentLauncherCompleted?: (startedAt: number) => void;
  onSubagentsKilled?: (childIds: readonly string[] | 'all') => void;
  onSubagentMessaged?: (childId: string) => void;
  classifyWarning?: (text: string) => AcpWarningClassification | undefined;
  /** Optional classifier for a bare `refusal` stopReason (no assistant reply text). */
  classifyRefusal?: () => AcpWarningClassification | undefined;
}

export type AcpTurnOutcome = (
  | { stopReason: AcpStopReason }
  | {
      error: string;
      reason?: string;
      sdkError?: string;
      usageResetAt?: number;
      brokenSession?: boolean;
    }
) & { usage?: AcpPromptUsage };

function clip(text: string): string {
  return text.length > MAX_TOOL_OUTPUT_CHARS ? `${text.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n…` : text;
}

function stringify(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2) ?? '';
  } catch {
    return '';
  }
}

function contentBlockText(block: AcpRecord): string {
  switch (block.type) {
    case 'text':
      return typeof block.text === 'string' ? block.text : '';
    case 'resource_link':
      return asNonEmptyString(block.uri) ?? '';
    case 'resource': {
      const resource = asRecord(block.resource);
      return typeof resource.text === 'string' ? resource.text : asNonEmptyString(resource.uri) ?? '';
    }
    case 'image':
      return '[image]';
    case 'audio':
      return '[audio]';
    default:
      return '';
  }
}

/** Counted without splitting: the text may be many megabytes. */
function lineCount(text: string): number {
  if (!text) return 0;
  let lines = 0;
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) lines += 1;
  return text.endsWith('\n') ? lines : lines + 1;
}

/** Renders ACP tool call content (text, diffs, terminal refs) as the detail-panel text. */
export function renderAcpToolContent(content: readonly unknown[] | undefined, rawOutput: unknown): string {
  const parts: string[] = [];
  for (const entry of content ?? []) {
    const item = asRecord(entry);
    if (item.type === 'content') {
      const text = contentBlockText(asRecord(item.content));
      if (text) parts.push(text);
    } else if (item.type === 'diff') {
      const path = asNonEmptyString(item.path) ?? 'file';
      const oldText = typeof item.oldText === 'string' ? item.oldText : '';
      const newText = typeof item.newText === 'string' ? item.newText : '';
      parts.push(boundedFilePatch(path, oldText, newText)
        ?? `${path}: changed (${lineCount(oldText)} lines before, ${lineCount(newText)} after; too large to show as a diff)`);
    } else if (item.type === 'terminal') {
      const terminalId = asNonEmptyString(item.terminalId);
      if (terminalId) parts.push(`[terminal ${terminalId}]`);
    }
  }
  if (parts.length === 0 && rawOutput !== undefined && rawOutput !== null) {
    const text = stringify(rawOutput);
    if (text) parts.push(text);
  }
  return clip(parts.join('\n'));
}

/** Display name for a tool card / permission prompt: the agent's human title first. */
export function acpToolDisplayName(fields: Pick<AcpToolCallFields, 'title' | 'name' | 'kind'>): string {
  return fields.title ?? fields.name ?? fields.kind ?? 'tool';
}

function isDaemonToolInput(rawInput: unknown): boolean {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) return false;
  const record = rawInput as Record<string, unknown>;
  return record.IsDaemon === true || record.isDaemon === true;
}

function normalizeAcpToolBaseName(tool: Pick<AcpToolCallFields, 'name' | 'title'>): string {
  const raw = (tool.name ?? tool.title ?? '').trim();
  return raw.replace(/^Run\s+/i, '').trim().toLowerCase();
}

function classifyAsyncBackgroundLauncher(
  tool: Pick<AcpToolCallFields, 'name' | 'title' | 'rawInput'>,
): 'subagent' | 'other' | null {
  const base = normalizeAcpToolBaseName(tool);
  if (base === 'invoke_subagent') return 'subagent';
  if (base === 'run_workflow') return 'other';
  const input = tool.rawInput && typeof tool.rawInput === 'object' && !Array.isArray(tool.rawInput)
    ? tool.rawInput as Record<string, unknown>
    : null;
  if (base === 'swarm') return input?.action === 'add' ? 'subagent' : null;
  if (base === 'schedule') {
    if (isDaemonToolInput(tool.rawInput)) return null;
    return typeof input?.DurationSeconds === 'number' && input.DurationSeconds > 0 ? 'other' : null;
  }
  return null;
}

function readToolInputString(rawInput: unknown, keys: readonly string[]): string | undefined {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) return undefined;
  const record = rawInput as Record<string, unknown>;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

function readKilledSubagentTargets(
  tool: Pick<AcpToolCallFields, 'name' | 'title' | 'rawInput'>,
): readonly string[] | 'all' | null {
  const base = normalizeAcpToolBaseName(tool);
  const input = tool.rawInput && typeof tool.rawInput === 'object' && !Array.isArray(tool.rawInput)
    ? tool.rawInput as Record<string, unknown>
    : null;
  if (base === 'manage_subagents') {
    if (input?.Action === 'kill_all') return 'all';
    if (input?.Action === 'kill') {
      const ids = Array.isArray(input.ConversationIds)
        ? input.ConversationIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
        : [];
      return ids.length > 0 ? ids : 'all';
    }
  }
  if (base === 'swarm' && input?.action === 'kill') return 'all';
  return null;
}

function isAsyncBackgroundCanceller(tool: Pick<AcpToolCallFields, 'name' | 'title' | 'rawInput'>): boolean {
  return readKilledSubagentTargets(tool) !== null;
}

type PlanSnapshotStatus = 'pending' | 'in_progress' | 'completed';
type PlanSnapshotEntry = { step: string; status: PlanSnapshotStatus };

function mapUpdateStepStatus(status: unknown): PlanSnapshotStatus {
  if (status === 'done' || status === 'completed' || status === 'skipped') return 'completed';
  if (status === 'in_progress' || status === 'inProgress' || status === 'running') return 'in_progress';
  return 'pending';
}

function extractUpdateStepsPlan(rawInput: unknown): PlanSnapshotEntry[] | undefined {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) return undefined;
  const steps = (rawInput as Record<string, unknown>).steps;
  if (!Array.isArray(steps)) return undefined;
  const plan: PlanSnapshotEntry[] = [];
  for (const item of steps) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const rawTitle = record.title ?? record.content ?? record.step;
    const step = typeof rawTitle === 'string' ? rawTitle.trim() : '';
    if (!step) continue;
    plan.push({ step, status: mapUpdateStepStatus(record.status) });
  }
  return plan;
}

export class AcpUpdateTranslator {
  private segmentText = '';
  private segmentMessageId: string | undefined;
  private holdingWarning = false;
  private lastText = '';
  private thinking: ThinkingBlock | null = null;
  private thinkingSeq = 0;
  private readonly tools = new Map<string, ToolState>();
  private readonly suppressedPlanToolIds = new Set<string>();
  private awaitingSubagentLaunch = false;
  private awaitingOtherAsyncLaunch = false;
  private planId: string | undefined;
  private lastPlanSignature: string | undefined;
  private planSeq = 0;
  private readonly now: () => number;

  constructor(private readonly options: AcpUpdateTranslatorOptions) {
    this.now = options.now ?? Date.now;
  }

  handleUpdate(update: AcpRecord): AgentEvent[] {
    const events: AgentEvent[] = [];
    switch (update.sessionUpdate) {
      case 'agent_message_chunk': {
        const block = asRecord(update.content);
        if (block.type !== 'text' || typeof block.text !== 'string' || block.text.length === 0) return events;
        this.closeThinking(events);
        const messageId = asNonEmptyString(update.messageId);
        if (messageId && this.segmentMessageId && messageId !== this.segmentMessageId) this.flushText(events);
        if (messageId) this.segmentMessageId = messageId;
        if (!this.segmentText && this.options.classifyWarning) {
          this.holdingWarning = block.text.trimStart().startsWith('⚠');
        }
        this.segmentText += block.text;
        if (!this.holdingWarning) events.push({ type: 'text', data: { text: block.text, isFinal: false } });
        return events;
      }
      case 'agent_thought_chunk': {
        const block = asRecord(update.content);
        if (block.type !== 'text' || typeof block.text !== 'string' || block.text.length === 0) return events;
        this.flushText(events);
        if (!this.thinking) {
          this.thinking = { blockId: `${this.options.blockIdPrefix}-think-${++this.thinkingSeq}`, startedAt: this.now(), text: '' };
          events.push({ type: 'thinking', data: { stage: 'start', blockId: this.thinking.blockId, startedAt: this.thinking.startedAt } });
        }
        this.thinking.text += block.text;
        events.push({ type: 'thinking', data: { stage: 'delta', blockId: this.thinking.blockId, text: block.text } });
        return events;
      }
      case 'tool_call':
      case 'tool_call_update': {
        // Agents use the two interchangeably (ACP v2 RFD "tool-call-updates"):
        // treat both as an upsert keyed by toolCallId.
        const fields = normalizeToolCallFields(update);
        if (fields) this.upsertTool(fields, events);
        return events;
      }
      case 'plan': {
        const entries = Array.isArray(update.entries) ? update.entries : [];
        const plan: PlanSnapshotEntry[] = entries.flatMap((entry) => {
          const record = asRecord(entry);
          const step = asNonEmptyString(record.content);
          const status: PlanSnapshotStatus = record.status === 'in_progress' || record.status === 'completed' ? record.status : 'pending';
          return step ? [{ step, status }] : [];
        });
        this.emitPlanSnapshot(plan, events);
        return events;
      }
      default:
        return events;
    }
  }

  /**
   * Registers a tool call seen outside `session/update` (the permission request
   * carries one) so its card exists before the user is asked about it.
   */
  noteToolCall(fields: AcpToolCallFields): AgentEvent[] {
    const events: AgentEvent[] = [];
    this.upsertTool(fields, events);
    return events;
  }

  /** Closes open text / thinking segments without ending the turn (used before a new turn starts). */
  flushPending(): AgentEvent[] {
    const events: AgentEvent[] = [];
    this.flushText(events);
    this.closeThinking(events);
    return events;
  }

  /** The tool call merged across all its updates (later updates may omit `kind`, title, input). */
  getToolCall(toolCallId: string): AcpToolCallFields | undefined {
    return this.tools.get(toolCallId);
  }

  /** True while at least one non-daemon tool call has not yet received a terminal status. */
  hasPendingNonDaemonTools(): boolean {
    for (const tool of this.tools.values()) {
      if (!tool.settled && !isDaemonToolInput(tool.rawInput)) return true;
    }
    return false;
  }

  /** True when a fire-and-forget async launcher (e.g. `invoke_subagent`, `schedule`, `run_workflow`) succeeded since last cleared. */
  hasAwaitingAsyncLaunch(): boolean {
    return this.awaitingSubagentLaunch || this.awaitingOtherAsyncLaunch;
  }

  /** True when the pending async launch(es) consist solely of subagents (no timers/workflows). */
  hasAwaitingSubagentOnlyLaunch(): boolean {
    return this.awaitingSubagentLaunch && !this.awaitingOtherAsyncLaunch;
  }

  /** True when a non-subagent async launcher (e.g. `schedule`, `run_workflow`) succeeded since last cleared. */
  hasAwaitingOtherAsyncLaunch(): boolean {
    return this.awaitingOtherAsyncLaunch;
  }

  clearAwaitingAsyncLaunch(): void {
    this.awaitingSubagentLaunch = false;
    this.awaitingOtherAsyncLaunch = false;
  }

  clearAwaitingSubagentLaunch(): void {
    this.awaitingSubagentLaunch = false;
  }

  hasOpenThinking(): boolean {
    return this.thinking !== null;
  }

  hasPendingText(): boolean {
    return this.segmentText.length > 0;
  }

  /** True when the current turn has produced non-warning assistant text. */
  hasResponseText(): boolean {
    return this.lastText.trim().length > 0 || (this.segmentText.trim().length > 0 && !this.holdingWarning);
  }

  /**
   * Evaluates and consumes a held `⚠` warning segment when a prompt settles with `end_turn`
   * or `refusal`. Returns the classified failure if matched, leaving normal text intact otherwise.
   */
  consumeHeldWarningFailure(stopReason: AcpStopReason): AcpWarningClassification | undefined {
    if (!this.holdingWarning || (stopReason !== 'end_turn' && stopReason !== 'refusal')) {
      return undefined;
    }
    const failure = this.options.classifyWarning?.(this.segmentText);
    if (!failure) return undefined;
    this.segmentText = '';
    this.segmentMessageId = undefined;
    this.holdingWarning = false;
    return failure;
  }

  /** Ends the current turn: closes segments, settles open tool calls, emits `done` or a terminal `error`. */
  finish(outcome: AcpTurnOutcome): AgentEvent[] {
    if ('stopReason' in outcome) {
      const failure = this.consumeHeldWarningFailure(outcome.stopReason);
      if (failure) outcome = { ...failure, usage: outcome.usage };
    }
    if ('stopReason' in outcome && outcome.stopReason === 'refusal' && !this.hasResponseText()) {
      const refusalFailure = this.options.classifyRefusal?.();
      if (refusalFailure) outcome = { ...refusalFailure, usage: outcome.usage };
    }
    // ACP `max_tokens` means the reply was cut off. Report it as the shared `output-limit`
    // stop (as Pi does) so the user is told the answer is incomplete; streamed text stays.
    if ('stopReason' in outcome && outcome.stopReason === 'max_tokens') {
      outcome = {
        error: OUTPUT_LIMIT_MESSAGE,
        reason: 'output-limit',
        sdkError: 'ACP prompt stopped with max_tokens',
        ...(outcome.usage ? { usage: outcome.usage } : {}),
      };
    }
    // If an external outcome watcher promoted a warning-shaped message to a terminal error,
    // drop the raw held warning banner instead of echoing it as a normal assistant reply.
    if (this.holdingWarning && 'error' in outcome) {
      this.segmentText = '';
      this.segmentMessageId = undefined;
      this.holdingWarning = false;
    }
    const events = this.flushPending();
    const interrupted = 'error' in outcome || outcome.stopReason === 'cancelled';
    for (const tool of this.tools.values()) {
      if (tool.settled) continue;
      // An agent that ends the turn without a final status still ran the tool;
      // only a cancelled or failed turn marks unfinished calls as failed.
      this.settleTool(tool, events, interrupted ? 'interrupted' : 'done');
    }
    this.tools.clear();
    this.suppressedPlanToolIds.clear();
    this.awaitingSubagentLaunch = false;
    this.awaitingOtherAsyncLaunch = false;
    this.planId = undefined;
    this.lastPlanSignature = undefined;
    const result = this.lastText;
    this.lastText = '';
    if ('error' in outcome) {
      events.push({
        type: 'error',
        data: {
          message: outcome.error,
          isTerminal: true,
          ...(outcome.reason ? { reason: outcome.reason } : {}),
          ...(outcome.sdkError ? { sdkError: outcome.sdkError } : {}),
          ...(typeof outcome.usageResetAt === 'number' && Number.isFinite(outcome.usageResetAt)
            ? { usageResetAt: outcome.usageResetAt }
            : {}),
          ...(outcome.usage ? { usage: outcome.usage } : {}),
          // Consumers may settle on this error and ignore a paired done; keep the partial reply.
          ...(outcome.reason === 'output-limit' && result ? { result } : {}),
        },
      });
      return events;
    }
    events.push({
      type: 'done',
      data: {
        type: 'acp/prompt_end',
        status: outcome.stopReason === 'cancelled' ? 'cancelled' : 'completed',
        result: outcome.stopReason === 'cancelled' ? '' : result,
        stopReason: outcome.stopReason,
        ...(outcome.usage ? { usage: outcome.usage } : {}),
      },
    });
    return events;
  }

  private emitPlanSnapshot(plan: PlanSnapshotEntry[], events: AgentEvent[]): void {
    const signature = JSON.stringify(plan);
    if (signature === this.lastPlanSignature) return;
    this.lastPlanSignature = signature;
    this.planId ??= `${this.options.blockIdPrefix}-plan-${++this.planSeq}`;
    // The existing plan card consumes native checklist snapshots from every harness.
    events.push({ type: 'tool_use', data: {
      toolUseId: this.planId, toolName: 'update_plan', runtimeActivity: 'snapshot', input: { plan },
    } });
  }

  private upsertTool(fields: AcpToolCallFields, events: AgentEvent[]): void {
    this.flushText(events);
    this.closeThinking(events);
    const isUpdateSteps =
      this.suppressedPlanToolIds.has(fields.toolCallId)
      || normalizeAcpToolBaseName(fields) === 'update_steps';
    if (isUpdateSteps) {
      this.suppressedPlanToolIds.add(fields.toolCallId);
      if (fields.status !== 'failed') {
        const plan = extractUpdateStepsPlan(fields.rawInput);
        if (plan !== undefined && (plan.length > 0 || this.planId !== undefined)) {
          this.emitPlanSnapshot(plan, events);
        }
      }
      return;
    }
    let tool = this.tools.get(fields.toolCallId);
    if (!tool) {
      tool = { ...fields, settled: false, startedAt: this.now() };
      this.tools.set(fields.toolCallId, tool);
      this.emitToolUse(tool, events);
    } else {
      // Later updates replace only the fields they carry.
      const prevTitle = tool.title;
      const prevKind = tool.kind;
      const prevLocation = tool.locations?.[0]?.path;
      if (fields.title !== undefined) tool.title = fields.title;
      if (fields.name !== undefined) tool.name = fields.name;
      if (fields.kind !== undefined) tool.kind = fields.kind;
      if (fields.status !== undefined) tool.status = fields.status;
      if (fields.content !== undefined) tool.content = fields.content;
      if (fields.locations !== undefined) tool.locations = fields.locations;
      if (fields.rawOutput !== undefined) tool.rawOutput = fields.rawOutput;
      const rawInputChanged =
        fields.rawInput !== undefined && !isDeepStrictEqual(fields.rawInput, tool.rawInput);
      const metadataChanged =
        tool.title !== prevTitle
        || tool.kind !== prevKind
        || tool.locations?.[0]?.path !== prevLocation;
      if (rawInputChanged) tool.rawInput = fields.rawInput;
      if (!tool.settled && (rawInputChanged || metadataChanged)) {
        this.emitToolUse(tool, events, true);
      }
    }
    if (!tool.settled && tool.status === 'completed' && tool.kind === 'edit' && !tool.fileChanges) {
      const changes = completedEditChanges(tool.content);
      if (changes) {
        tool.fileChanges = changes;
        this.emitToolUse(tool, events, true);
      }
    }
    if (!tool.settled && (tool.status === 'completed' || tool.status === 'failed')) {
      if (tool.status === 'completed') {
        const launchKind = classifyAsyncBackgroundLauncher(tool);
        if (launchKind === 'subagent') {
          this.awaitingSubagentLaunch = true;
          this.options.onSubagentLauncherCompleted?.(tool.startedAt);
        } else if (launchKind === 'other') this.awaitingOtherAsyncLaunch = true;
        else if (isAsyncBackgroundCanceller(tool)) this.awaitingSubagentLaunch = false;
      }
      this.settleTool(tool, events, tool.status === 'failed' ? 'failed' : 'done');
    }
  }

  private emitToolUse(tool: ToolState, events: AgentEvent[], inputPatch = false): void {
    const rawInput = tool.rawInput !== null && typeof tool.rawInput === 'object'
      ? tool.rawInput
      : tool.rawInput === undefined ? {} : { value: tool.rawInput };
    const locationPath = tool.locations?.[0]?.path;
    // Plugin result cards and MCP rows pair on `mcpToolName` and read the tool's own arguments
    // (`ghost_id`, ...), which Agy nests in `call_mcp_tool { ServerName, ToolName, Arguments }`.
    const mcp = readAgyMcpCall(tool, this.options.mcpServerNames ?? []);
    let input: unknown = mcp
      ? { ...mcp.args, acpMcpServer: mcp.server, acpMcpTool: mcp.tool }
      : tool.fileChanges && !Array.isArray(rawInput)
        ? { ...(rawInput as Record<string, unknown>), changes: tool.fileChanges }
        : rawInput;
    if (!Array.isArray(input)) {
      const record = input as Record<string, unknown>;
      const needsKind = Boolean(tool.kind && !('acpKind' in record));
      const needsPath = Boolean(locationPath && !('acpPath' in record));
      if (needsKind || needsPath) {
        input = {
          ...record,
          ...(needsKind ? { acpKind: tool.kind } : {}),
          ...(needsPath ? { acpPath: locationPath } : {}),
        };
      }
    }
    events.push({
      type: 'tool_use',
      data: {
        ...parseMessageToolUse({
          role: 'tool_use',
          content: { toolName: acpToolDisplayName(tool), input },
          toolUseId: tool.toolCallId,
        }),
        toolUseId: tool.toolCallId,
        ...(mcp ? { mcpToolName: `mcp:${mcp.server}:${mcp.tool}` } : {}),
        ...(tool.kind ? { acpKind: tool.kind } : {}),
        ...(tool.locations?.length ? { acpLocations: tool.locations } : {}),
        ...(inputPatch ? { acpInputPatch: true } : {}),
      },
    });
  }

  private settleTool(tool: ToolState, events: AgentEvent[], result: 'done' | 'failed' | 'interrupted'): void {
    tool.settled = true;
    const isError = result !== 'done';
    const rendered = renderAcpToolContent(tool.content, tool.rawOutput);
    const fullText = result === 'interrupted' && !rendered ? 'Interrupted before the tool finished.' : rendered;
    const processMedia = isError ? [] : agyToolMedia(tool, rendered);
    events.push({
      type: 'tool_result_full',
      data: { toolUseId: tool.toolCallId, fullText, isError, ...(processMedia.length > 0 ? { processMedia } : {}) },
    });
    events.push({ type: 'tool_result', data: { summary: isError ? 'failed' : 'done', toolUseIds: [tool.toolCallId] } });
    if (this.options.emitAgySubagentTasks) {
      const base = normalizeAcpToolBaseName(tool);
      if (base === 'invoke_subagent') {
        const now = this.now();
        const isoNow = new Date(now).toISOString();
        const title = readToolInputString(tool.rawInput, ['Role', 'role', 'TypeName', 'typeName']);
        const description = readToolInputString(tool.rawInput, ['Prompt', 'prompt']);
        if (!isError) {
          const childId = extractAgySubagentConversationId(fullText);
          if (childId) {
            events.push({
              type: 'agent_task_update',
              data: {
                provider: 'antigravity',
                taskId: childId,
                parentToolUseId: tool.toolCallId,
                status: 'running',
                taskType: 'agy_subagent',
                subagentParentContext: 'none',
                ...(title ? { title } : {}),
                ...(description ? { description } : {}),
                createdAt: isoNow,
                updatedAt: isoNow,
                subagentObservation: {
                  kind: 'spawn',
                  logicalSubagentId: childId,
                  parentToolUseId: tool.toolCallId,
                  identityAliases: [tool.toolCallId, childId],
                  providerRunIds: [childId],
                },
              },
            });
            this.options.onSubagentLaunched?.({
              childId,
              parentToolUseId: tool.toolCallId,
              ...(title ? { title } : {}),
              ...(description ? { description } : {}),
              spawnedAt: now,
            });
          }
        } else {
          const failedSummary = fullText.trim();
          events.push({
            type: 'agent_task_update',
            data: {
              provider: 'antigravity',
              taskId: tool.toolCallId,
              parentToolUseId: tool.toolCallId,
              status: result === 'interrupted' ? 'stopped' : 'failed',
              taskType: 'agy_subagent',
              subagentParentContext: 'none',
              ...(title ? { title } : {}),
              ...(description ? { description } : {}),
              ...(failedSummary ? { summary: failedSummary.slice(0, 2_000) } : {}),
              createdAt: isoNow,
              updatedAt: isoNow,
            },
          });
        }
      } else if (!isError) {
        const killed = readKilledSubagentTargets(tool);
        if (killed !== null) {
          this.options.onSubagentsKilled?.(killed);
        } else if (base === 'send_message') {
          const recipient = readToolInputString(tool.rawInput, ['Recipient', 'recipient']);
          if (recipient) this.options.onSubagentMessaged?.(recipient);
        }
      }
    }
  }

  private flushText(events: AgentEvent[]): void {
    if (this.segmentText.length === 0) return;
    const text = this.segmentText;
    this.segmentText = '';
    this.segmentMessageId = undefined;
    this.holdingWarning = false;
    if (text.trim().length > 0) this.lastText = text;
    events.push({ type: 'text', data: { text, isFinal: true, isFullText: true } });
  }

  private closeThinking(events: AgentEvent[]): void {
    if (!this.thinking) return;
    const block = this.thinking;
    this.thinking = null;
    events.push({
      type: 'thinking',
      data: { stage: 'final', blockId: block.blockId, text: block.text, durationMs: Math.max(0, this.now() - block.startedAt) },
    });
  }
}
