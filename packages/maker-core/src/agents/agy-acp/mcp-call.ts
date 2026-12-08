import type { AcpToolCallFields } from './protocol.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

export function parseAgyMcpArguments(value: unknown): Record<string, unknown> {
  if (isRecord(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed: unknown = JSON.parse(value);
      return isRecord(parsed) ? parsed : { value: parsed };
    } catch {
      return { value };
    }
  }
  return {};
}

export function agyNativeToolName(toolCall: Pick<AcpToolCallFields, 'name' | 'title'>): string | undefined {
  const name = toolCall.name?.trim().replace(/^Run\s+/i, '').trim();
  if (name) return name;
  return /^Run\s+([A-Za-z][A-Za-z0-9_]*)$/.exec(toolCall.title?.trim() ?? '')?.[1];
}

export interface AgyMcpCall {
  server: string;
  tool: string;
  args: Record<string, unknown>;
}

export function readAgyMcpCall(
  toolCall: Pick<AcpToolCallFields, 'name' | 'title' | 'rawInput' | 'kind'>,
  serverNames: readonly string[],
): AgyMcpCall | undefined {
  if (toolCall.kind && toolCall.kind !== 'other') return undefined;
  const raw = toolCall.rawInput;
  if (isRecord(raw)) {
    const server = nonEmpty(raw.ServerName);
    const tool = nonEmpty(raw.ToolName);
    if (server && tool) return { server, tool, args: parseAgyMcpArguments(raw.Arguments) };
  }
  const name = agyNativeToolName(toolCall);
  if (!name?.startsWith('mcp_')) return undefined;
  let found: { server: string; tool: string } | undefined;
  for (const server of serverNames) {
    const prefix = `mcp_${server.replace(/[^A-Za-z0-9_]/g, '_')}_`;
    if (name.startsWith(prefix) && name.length > prefix.length && (!found || server.length > found.server.length)) {
      found = { server, tool: name.slice(prefix.length) };
    }
  }
  if (!found) return undefined;
  return { ...found, args: isRecord(raw) ? raw : raw === undefined ? {} : { value: raw } };
}
