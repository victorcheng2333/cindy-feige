import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createTwoFilesPatch } from 'diff';
import { extractAgySubagentConversationId } from '@cindy/maker-shared/agent-task';
import { parseMessageToolUse } from '@cindy/maker-shared/message-normalize';
import { collectNativeToolMedia, type NativeToolMedia } from '@cindy/maker-shared/tool-process-media';
import { readAgyMcpCall } from './mcp-call.js';
import type { AgentEvent, UsageSnapshot } from '../../types/events.js';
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
  fileChanges?: AcpFileChange[];
}

export interface AcpFileChange {
  path: string;
  kind: { type: 'add' | 'update' };
  diff: string;
}

const GENERATED_IMAGE_PREFIX = 'Generated image is saved at ';
const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp)$/i;

function generatedImagePath(text: string): string | undefined {
  let at = text.indexOf(GENERATED_IMAGE_PREFIX);
  while (at > 0 && text[at - 1] !== '\n') at = text.indexOf(GENERATED_IMAGE_PREFIX, at + 1);
  if (at === -1) return undefined;
  const lineEnd = text.indexOf('\n', at);
  let path = text.slice(at + GENERATED_IMAGE_PREFIX.length, lineEnd === -1 ? undefined : lineEnd).trim();
  if (path.endsWith('.')) path = path.slice(0, -1);
  return isAbsolute(path) && IMAGE_FILE.test(path) ? path : undefined;
}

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

const MAX_ROW_DIFF_SOURCE_CHARS = 256_000;
const MAX_ROW_DIFF_CHARS = 128_000;
const DIFF_LIMITS = { context: 3, maxEditLength: 4_000, timeout: 100 } as const;

const MAX_RESULT_DIFF_SOURCE_CHARS = 1_000_000;

function boundedFilePatch(path: string, oldText: string, newText: string): string | undefined {
  if (oldText.length + newText.length > MAX_RESULT_DIFF_SOURCE_CHARS) return undefined;
  const limits = oldText && newText ? DIFF_LIMITS : { context: DIFF_LIMITS.context, timeout: DIFF_LIMITS.timeout };
  return createTwoFilesPatch(path, path, oldText, newText, undefined, undefined, limits);
}

export function extractAcpEditChanges(content: readonly unknown[] | undefined): AcpFileChange[] | undefined {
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
  blockIdPrefix: string;
  now?: () => number;
  emitAgySubagentTasks?: boolean;
  mcpServerNames?: readonly string[];
  onSubagentLaunched?: (launch: AcpLaunchedSubagent) => void;
  onSubagentLauncherCompleted?: (startedAt: number) => void;
  onSubagentsKilled?: (childIds: readonly string[] | 'all') => void;
  onSubagentMessaged?: (childId: string) => void;
  classifyWarning?: (text: string) => AcpWarningClassification | undefined;
  classifyRefusal?: () => AcpWarningClassification | undefined;
}

export type AcpTurnOutcome = (
  | { stopReason: AcpStopReason; contextSnapshot?: Pick<UsageSnapshot, 'contextTokens' | 'contextWindow'> }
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

function lineCount(text: string): number {
  if (!text) return 0;
  let lines = 0;
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) lines += 1;
  return text.endsWith('\n') ? lines : lines + 1;
}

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

  noteToolCall(fields: AcpToolCallFields): AgentEvent[] {
    const events: AgentEvent[] = [];
    this.upsertTool(fields, events);
    return events;
  }

  flushPending(): AgentEvent[] {
    const events: AgentEvent[] = [];
    this.flushText(events);
    this.closeThinking(events);
    return events;
  }

  getToolCall(toolCallId: string): AcpToolCallFields | undefined {
    return this.tools.get(toolCallId);
  }

  hasPendingNonDaemonTools(): boolean {
    for (const tool of this.tools.values()) {
      if (!tool.settled && !isDaemonToolInput(tool.rawInput)) return true;
    }
    return false;
  }

  hasAwaitingAsyncLaunch(): boolean {
    return this.awaitingSubagentLaunch || this.awaitingOtherAsyncLaunch;
  }

  hasAwaitingSubagentOnlyLaunch(): boolean {
    return this.awaitingSubagentLaunch && !this.awaitingOtherAsyncLaunch;
  }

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

  hasResponseText(): boolean {
    return this.lastText.trim().length > 0 || (this.segmentText.trim().length > 0 && !this.holdingWarning);
  }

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

  finish(outcome: AcpTurnOutcome): AgentEvent[] {
    if ('stopReason' in outcome) {
      const failure = this.consumeHeldWarningFailure(outcome.stopReason);
      if (failure) outcome = { ...failure, usage: outcome.usage };
    }
    if ('stopReason' in outcome && outcome.stopReason === 'refusal' && !this.hasResponseText()) {
      const refusalFailure = this.options.classifyRefusal?.();
      if (refusalFailure) outcome = { ...refusalFailure, usage: outcome.usage };
    }
    if ('stopReason' in outcome && outcome.stopReason === 'max_tokens') {
      outcome = {
        error: OUTPUT_LIMIT_MESSAGE,
        reason: 'output-limit',
        sdkError: 'ACP prompt stopped with max_tokens',
        ...(outcome.usage ? { usage: outcome.usage } : {}),
      };
    }
    if (this.holdingWarning && 'error' in outcome) {
      this.segmentText = '';
      this.segmentMessageId = undefined;
      this.holdingWarning = false;
    }
    const events = this.flushPending();
    const interrupted = 'error' in outcome || outcome.stopReason === 'cancelled';
    for (const tool of this.tools.values()) {
      if (tool.settled) continue;
      this.settleTool(tool, events, interrupted ? 'interrupted' : 'done');
    }
    this.tools.clear();
    this.suppressedPlanToolIds.clear();
    this.awaitingSubagentLaunch = false;
    this.awaitingOtherAsyncLaunch = false;
    const planOwner = this.planId?.startsWith('plan:')
      ? { acpPlanTurnId: this.planId.slice('plan:'.length) }
      : {};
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
          ...(outcome.reason === 'output-limit' && result ? { result } : {}),
          ...planOwner,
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
        ...(outcome.contextSnapshot ? { contextSnapshot: outcome.contextSnapshot } : {}),
        ...planOwner,
      },
    });
    return events;
  }

  private emitPlanSnapshot(plan: PlanSnapshotEntry[], events: AgentEvent[]): void {
    const signature = JSON.stringify(plan);
    if (signature === this.lastPlanSignature) return;
    this.lastPlanSignature = signature;
    this.planId ??= `plan:${this.options.blockIdPrefix}-plan-${++this.planSeq}`;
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
      const changes = extractAcpEditChanges(tool.content);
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
