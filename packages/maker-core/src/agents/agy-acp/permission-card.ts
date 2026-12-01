/**
 * Shapes an Agy `session/request_permission` tool call for Cindy's permission card.
 *
 * Cindy's card, mobile notification and IM card summarise a request by tool name
 * (`describePermissionAction` in maker-shared): `Bash` + `command`, `Read`/`Edit` +
 * `file_path`, `mcp__<server>__<tool>`. Agy names a call by its English title ("Run npm
 * test") and uses its own input keys (`CommandLine`, `Path`, `{ ServerName, ToolName,
 * Arguments }`), so its cards fell back to the title and a JSON dump. This maps the ACP
 * `kind` and Agy's keys onto those names. Only the card changes: tool cards, history and
 * Auto-review keep reading the raw tool call.
 */
import { readAgyMcpCall } from './mcp-call.js';
import { acpToolDisplayName } from './translator.js';
import type { AcpToolCallFields } from './protocol.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(...values: unknown[]): string | undefined {
  for (const value of values) if (typeof value === 'string' && value.trim()) return value;
  return undefined;
}

export interface AgyPermissionCardTool {
  toolName: string;
  input: Record<string, unknown>;
}

export function agyPermissionCardTool(
  toolCall: AcpToolCallFields,
  mcpServerNames: readonly string[] = [],
): AgyPermissionCardTool {
  const raw = toolCall.rawInput;
  const record: Record<string, unknown> = isRecord(raw) ? raw : raw === undefined ? {} : { value: raw };
  const fallback = { toolName: acpToolDisplayName(toolCall), input: record };

  const mcp = readAgyMcpCall(toolCall, mcpServerNames);
  if (mcp) return { toolName: `mcp__${mcp.server}__${mcp.tool}`, input: mcp.args };

  const locations = toolCall.locations ?? [];
  const path = text(record.AbsolutePath, record.Path, record.TargetFile, record.file_path, record.filePath, record.path)
    ?? (locations.length === 1 ? locations[0]!.path : undefined);
  switch (toolCall.kind) {
    case 'execute': {
      const command = text(record.CommandLine, record.command, record.cmd);
      if (!command) return fallback;
      const cwd = text(record.Cwd, record.cwd);
      return { toolName: 'Bash', input: { ...record, command, ...(cwd ? { cwd } : {}) } };
    }
    case 'read':
      return path ? { toolName: 'Read', input: { ...record, file_path: path } } : fallback;
    case 'edit':
      return path ? { toolName: 'Edit', input: { ...record, file_path: path } } : fallback;
    case 'search': {
      const pattern = text(record.Query, record.query, record.Pattern, record.pattern);
      const where = text(record.SearchPath, record.SearchDirectory, record.DirectoryPath) ?? path;
      if (!pattern && !where) return fallback;
      return { toolName: 'Grep', input: { ...record, ...(pattern ? { pattern } : {}), ...(where ? { path: where } : {}) } };
    }
    case 'fetch': {
      const url = text(record.Url, record.url, record.URL);
      return url ? { toolName: 'WebFetch', input: { ...record, url } } : fallback;
    }
    default:
      return fallback;
  }
}
