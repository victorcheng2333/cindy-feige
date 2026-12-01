/**
 * Recognises an Agy MCP tool call. Agy 1.5.x sends two shapes:
 *  - `call_mcp_tool` with `rawInput: { ServerName, ToolName, Arguments }` (new sessions;
 *    `Arguments` may be a JSON string), and
 *  - a tool named `mcp_<server>_<tool>` with the arguments as `rawInput` (resumed sessions).
 * Server names come from the MCP servers Cindy handed to the session, so a server whose name
 * contains `_` still splits correctly.
 */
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

/** Agy's tool name without the `Run ` prefix it may add, or from a `Run <tool>` title. */
export function agyNativeToolName(toolCall: Pick<AcpToolCallFields, 'name' | 'title'>): string | undefined {
  const name = toolCall.name?.trim().replace(/^Run\s+/i, '').trim();
  if (name) return name;
  return /^Run\s+([A-Za-z][A-Za-z0-9_]*)$/.exec(toolCall.title?.trim() ?? '')?.[1];
}

export interface AgyMcpCall {
  server: string;
  tool: string;
  /** The tool's own arguments (unwrapped from `Arguments` for the nested shape). */
  args: Record<string, unknown>;
}

export function readAgyMcpCall(
  toolCall: Pick<AcpToolCallFields, 'name' | 'title' | 'rawInput' | 'kind'>,
  serverNames: readonly string[],
): AgyMcpCall | undefined {
  // agy sends MCP calls without a kind (or `other`). A command, edit or read that merely carries
  // `ServerName`/`ToolName` arguments must keep its real description on cards and in history.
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
