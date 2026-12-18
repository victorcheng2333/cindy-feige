import {
  messageContentToPreview,
  parseMessageToolUse,
  shouldHideToolResult,
} from '@cindy/maker-shared/message-normalize';
import {
  DEFAULT_TOOL_ROW_WORDING,
  formatToolRowText,
  isToolResultFailureLike,
  type ToolRowWording,
} from '@cindy/maker-shared/message-presentation';
import {
  describeToolUse,
  type ToolUseDescriptor,
} from '@cindy/maker-shared/tool-use-descriptor';
import { extractThinkingPhaseTitle } from '@cindy/maker-shared/work-activity-projection';

export type PluginTaskWorkKind =
  | 'search'
  | 'fetch'
  | 'run'
  | 'read'
  | 'find'
  | 'edit'
  | 'browse'
  | 'agent'
  | 'tool';

export type PluginTaskWorkState = 'completed' | 'error' | 'empty';

export type PluginTaskMessageWork =
  | {
      label: string;
      kind: PluginTaskWorkKind;
      state?: PluginTaskWorkState;
    }
  | {
      title: string;
      durationMs?: number;
    }
  | {
      state: PluginTaskWorkState;
    };

export interface PluginTaskRawMessage {
  id: string;
  clientId?: string | null;
  role: string;
  content: unknown;
  toolUseId?: string | null;
  createdAt: number;
}

export interface PluginTaskPresentedMessage {
  id: string;
  role: string;
  content: unknown;
  toolUseId?: string;
  createdAt: number;
  work?: PluginTaskMessageWork;
}

const WORK_LABEL_MAX_CHARS = 240;
const WORK_DURATION_MAX_MS = 3_600_000;

function singleLine(text: string, maxChars: number): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxChars) return compact;
  return `${compact.slice(0, maxChars - 1).trimEnd()}…`;
}

function workKindOf(descriptor: ToolUseDescriptor): PluginTaskWorkKind {
  switch (descriptor.kind) {
    case 'command':
      return 'run';
    case 'file':
      return descriptor.action === 'read' ? 'read' : 'edit';
    case 'fileChange':
      return 'edit';
    case 'search':
      return 'find';
    case 'web':
      return descriptor.mode === 'fetch' ? 'fetch' : 'search';
    case 'task':
    case 'collab':
      return 'agent';
    case 'mcp':
      return /browser/i.test(descriptor.server) ? 'browse' : 'tool';
    default:
      return 'tool';
  }
}

function thinkingFields(content: unknown): { text: string; redacted: boolean; durationMs?: number } {
  if (typeof content === 'string') return { text: content, redacted: false };
  if (!content || typeof content !== 'object' || Array.isArray(content)) {
    return { text: '', redacted: false };
  }
  const record = content as { text?: unknown; isRedacted?: unknown; durationMs?: unknown };
  const rawMs = typeof record.durationMs === 'number' && Number.isFinite(record.durationMs) && record.durationMs > 0
    ? Math.min(Math.round(record.durationMs), WORK_DURATION_MAX_MS)
    : undefined;
  return {
    text: typeof record.text === 'string' ? record.text : '',
    redacted: record.isRedacted === true,
    ...(rawMs !== undefined ? { durationMs: rawMs } : {}),
  };
}

function resultStateFor(toolName: string, descriptor: ToolUseDescriptor, content: unknown): PluginTaskWorkState {
  const preview = messageContentToPreview(content);
  if (!preview.trim() || (toolName && shouldHideToolResult(toolName, preview))) return 'empty';
  return isToolResultFailureLike(descriptor, preview) ? 'error' : 'completed';
}

export function presentPluginTaskMessages(
  items: readonly PluginTaskRawMessage[],
  wording: ToolRowWording = DEFAULT_TOOL_ROW_WORDING,
): PluginTaskPresentedMessage[] {
  const descriptorsByToolUseId = new Map<string, { toolName: string; descriptor: ToolUseDescriptor }>();
  const resultContentByToolUseId = new Map<string, unknown>();

  for (const item of items) {
    if (item.role === 'tool_use') {
      const parsed = parseMessageToolUse({
        clientId: item.clientId ?? item.id,
        role: item.role,
        content: item.content,
        toolUseId: item.toolUseId ?? undefined,
      });
      if (!parsed.toolName) continue;
      const descriptor = describeToolUse(parsed.toolName, parsed.input, { acp: parsed.acp });
      if (parsed.toolUseId) {
        descriptorsByToolUseId.set(parsed.toolUseId, { toolName: parsed.toolName, descriptor });
      }
    } else if (item.role === 'tool_result' && item.toolUseId) {
      resultContentByToolUseId.set(item.toolUseId, item.content);
    }
  }

  return items.map((item): PluginTaskPresentedMessage => {
    const base: PluginTaskPresentedMessage = {
      id: item.clientId ?? item.id,
      role: item.role,
      content: item.content,
      ...(item.toolUseId ? { toolUseId: item.toolUseId } : {}),
      createdAt: item.createdAt,
    };

    if (item.role === 'tool_use') {
      const parsed = parseMessageToolUse({
        clientId: item.clientId ?? item.id,
        role: item.role,
        content: item.content,
        toolUseId: item.toolUseId ?? undefined,
      });
      if (!parsed.toolName) return base;
      const cached = parsed.toolUseId ? descriptorsByToolUseId.get(parsed.toolUseId) : undefined;
      const descriptor = cached?.descriptor ?? describeToolUse(parsed.toolName, parsed.input, { acp: parsed.acp });
      const label = singleLine(formatToolRowText(descriptor, wording).label, WORK_LABEL_MAX_CHARS);
      if (!label) return base;
      const state = parsed.toolUseId && resultContentByToolUseId.has(parsed.toolUseId)
        ? resultStateFor(parsed.toolName, descriptor, resultContentByToolUseId.get(parsed.toolUseId))
        : undefined;
      return {
        ...base,
        work: {
          label,
          kind: workKindOf(descriptor),
          ...(state ? { state } : {}),
        },
      };
    }

    if (item.role === 'tool_result') {
      const owner = item.toolUseId ? descriptorsByToolUseId.get(item.toolUseId) : undefined;
      const state = resultStateFor(
        owner?.toolName ?? '',
        owner?.descriptor ?? { kind: 'generic', toolName: '' },
        item.content,
      );
      return { ...base, work: { state } };
    }

    if (item.role === 'thinking') {
      const thought = thinkingFields(item.content);
      if (thought.redacted || !thought.text.trim()) return base;
      const title = singleLine(extractThinkingPhaseTitle(thought.text), WORK_LABEL_MAX_CHARS);
      if (!title) return base;
      return {
        ...base,
        work: {
          title,
          ...(thought.durationMs !== undefined ? { durationMs: thought.durationMs } : {}),
        },
      };
    }

    return base;
  });
}
