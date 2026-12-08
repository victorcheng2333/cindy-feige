import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { DeviceHostedSession } from '../base-agent.js';
import type { AcpMcpServer, AcpToolCallFields } from '../agy-acp/protocol.js';
import {
  DEVICE_HOSTED_EXEC_MCP_SERVER,
  deviceHostedEnvironmentNote,
  deviceHostedMcpUrl,
} from '../shared/device-hosted.js';

export const ANTIGRAVITY_REMOTE_WORKSPACE_MIN_VERSION = [1, 5, 19] as const;

const SERVER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const MAX_REMOTE_SERVERS = 64;
const MAX_TRACKED_CALLS = 2_000;
const LAUNCH_DIR_PREFIX = 'remote-agent-';
const STALE_LAUNCH_DIR_MS = 24 * 60 * 60 * 1000;

const HOOK_NAME = 'cindy-remote-workspace';
const HOOK_DENY_FILE = 'cindy-deny.json';
const HOOK_MARKER_FILE = 'cindy-hooks-loaded';
const HOOK_TIMEOUT_SECONDS = 10;
const HOOK_DENY_REASON =
  "This tool of Antigravity's own is turned off: the project of this task is on another computer. "
  + `Use the tools of the ${DEVICE_HOSTED_EXEC_MCP_SERVER} MCP server (Bash, Read, Write, Edit) instead.`;

export const ANTIGRAVITY_LOCAL_TOOL_KINDS: ReadonlySet<string> = new Set([
  'read', 'edit', 'delete', 'move', 'execute',
]);

export const ANTIGRAVITY_REMOTE_ALLOWED_NATIVE_TOOLS: ReadonlySet<string> = new Set([
  'search_web', 'update_steps', 'update_focus', 'exit_plan_mode', 'ask_question', 'schedule',
]);

function nativeToolName(toolCall: AcpToolCallFields): string | undefined {
  const name = toolCall.name?.trim().replace(/^Run\s+/i, '').trim();
  if (name) return name;
  return /^Run\s+([A-Za-z][A-Za-z0-9_]*)$/.exec(toolCall.title?.trim() ?? '')?.[1];
}

const EXEC_TOOL_KINDS: Readonly<Record<string, string>> = {
  Bash: 'execute',
  BashOutput: 'execute',
  KillShell: 'execute',
  Read: 'read',
  Write: 'edit',
  Edit: 'edit',
  NotebookEdit: 'edit',
  WebFetch: 'fetch',
};

export const ANTIGRAVITY_REMOTE_TOOL_BLOCKED_MESSAGE =
  'Antigravity tried to use a local tool on the Agent computer, so the task was stopped. '
  + "This task's files are on another computer; it may only use the tools that computer provides.";

export const ANTIGRAVITY_REMOTE_HOOKS_NOT_LOADED_MESSAGE =
  'Antigravity did not load the tool restrictions Cindy set for this task, so the task was stopped. '
  + "This task's files are on another computer; without these restrictions it could use tools on the Agent computer. "
  + 'Try again; if it keeps happening, update agy on that computer.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isAntigravityRemoteWorkspaceVersionSupported(version: string | null | undefined): boolean {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(typeof version === 'string' ? version : '');
  if (!match) return false;
  for (let i = 0; i < 3; i += 1) {
    const part = Number(match[i + 1]);
    const required = ANTIGRAVITY_REMOTE_WORKSPACE_MIN_VERSION[i]!;
    if (part !== required) return part > required;
  }
  return true;
}

export function buildAntigravityHostedMcpServers(hosted: DeviceHostedSession): {
  servers: AcpMcpServer[];
  serverNames: string[];
} {
  const rawNames = [DEVICE_HOSTED_EXEC_MCP_SERVER, ...hosted.mcpServers];
  const serverNames: string[] = [];
  const seen = new Set<string>();
  for (const name of rawNames) {
    if (typeof name !== 'string' || !SERVER_NAME_PATTERN.test(name) || seen.has(name)) continue;
    if (serverNames.length >= MAX_REMOTE_SERVERS) break;
    seen.add(name);
    serverNames.push(name);
  }
  const servers: AcpMcpServer[] = serverNames.map(name => ({
    type: 'http',
    name,
    url: deviceHostedMcpUrl(hosted, name),
    headers: [{ name: 'Authorization', value: `Bearer ${hosted.tunnelToken}` }],
  }));
  return { servers, serverNames };
}

function mcpToolPrefixes(server: string): string[] {
  const underscored = `mcp_${server.replace(/[^A-Za-z0-9_]/g, '_')}_`;
  const hyphenated = `mcp_${server.replace(/[^A-Za-z0-9_-]/g, '_')}_`;
  return underscored === hyphenated ? [underscored] : [underscored, hyphenated];
}

export function buildAntigravityRemoteInstructions(
  hosted: DeviceHostedSession,
  serverNames: readonly string[],
  localWorkingDir: string,
): string {
  const others = serverNames.filter(name => name !== DEVICE_HOSTED_EXEC_MCP_SERVER);
  return [
    'You are a coding agent running inside Cindy. The project you are working on is on another computer, not on this one.',
    '',
    `Your own file and shell tools are turned off in this task: calls to them are refused. Everything that reads or changes files, or runs commands, goes through the MCP server \`${DEVICE_HOSTED_EXEC_MCP_SERVER}\` (Bash: { command }, BashOutput: { bash_id }, KillShell: { shell_id }, Read: { file_path }, Write: { file_path, content }, Edit: { file_path, old_string, new_string }, NotebookEdit: { notebook_path, new_source }). Those tools run on the computer the project is on.`,
    ...(others.length
      ? [`The other MCP servers of this task (${others.map(name => `\`${name}\``).join(', ')}) are Cindy's own tools on that computer. List a server's tools before you use them.`]
      : []),
    '',
    deviceHostedEnvironmentNote(hosted, localWorkingDir),
    '',
    '- Search files with Bash (rg, find, ls). Read a file before you edit it, and make the smallest change that does the job.',
    '- Subagents, workflows and the browser agent are turned off in this task; do the work yourself with the MCP tools.',
    '- Never say you read, changed or ran something unless the tool call for it succeeded. If a tool is refused or missing, say so instead of guessing.',
  ].join('\n');
}

const escapeLiteral = (ch: string) => (/[.*+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch);
const escapeInClass = (ch: string) => (/[\\\]^[-]/.test(ch) ? `\\${ch}` : ch);

interface TrieNode {
  children: Map<string, TrieNode>;
  end: boolean;
  open: boolean;
}

function everythingExcept(names: Iterable<string>, prefixes: Iterable<string>): string {
  const node = (): TrieNode => ({ children: new Map(), end: false, open: false });
  const root = node();
  const add = (word: string, open: boolean) => {
    let at = root;
    for (const ch of word) {
      if (at.open) return;
      let next = at.children.get(ch);
      if (!next) {
        next = node();
        at.children.set(ch, next);
      }
      at = next;
    }
    if (open) {
      at.open = true;
      at.children.clear();
    } else {
      at.end = true;
    }
  };
  for (const prefix of prefixes) add(prefix, true);
  for (const name of names) add(name, false);
  const build = (at: TrieNode): string => {
    const keys = [...at.children.keys()];
    const branches = [keys.length ? `[^${keys.map(escapeInClass).join('')}].*` : '.+'];
    for (const [ch, child] of at.children) {
      if (!child.open) branches.push(`${escapeLiteral(ch)}${build(child)}`);
    }
    if (!at.end) branches.push('');
    return `(?:${branches.join('|')})`;
  };
  return `(?s)^${build(root)}$`;
}

export function buildAntigravityRemoteHookMatcher(serverNames: readonly string[]): string {
  return everythingExcept(ANTIGRAVITY_REMOTE_ALLOWED_NATIVE_TOOLS, serverNames.flatMap(mcpToolPrefixes));
}

function hookCommands(platform: NodeJS.Platform): { preInvocation: string; preToolUse: string } {
  return platform === 'win32'
    ? { preInvocation: `type nul > ${HOOK_MARKER_FILE}`, preToolUse: `type ${HOOK_DENY_FILE}` }
    : { preInvocation: `: > ${HOOK_MARKER_FILE}`, preToolUse: `cat ${HOOK_DENY_FILE}` };
}

export function buildAntigravityRemoteHooks(serverNames: readonly string[], platform: NodeJS.Platform = process.platform): Record<string, unknown> {
  const commands = hookCommands(platform);
  return {
    [HOOK_NAME]: {
      PreInvocation: [{ type: 'command', command: commands.preInvocation, timeout: HOOK_TIMEOUT_SECONDS }],
      PreToolUse: [{
        matcher: buildAntigravityRemoteHookMatcher(serverNames),
        hooks: [{ type: 'command', command: commands.preToolUse, timeout: HOOK_TIMEOUT_SECONDS }],
      }],
    },
  };
}

async function pruneStaleLaunchDirs(stateDir: string, now = Date.now()): Promise<void> {
  const names = await readdir(stateDir).catch(() => [] as string[]);
  await Promise.all(
    names
      .filter(name => name.startsWith(LAUNCH_DIR_PREFIX))
      .map(async name => {
        const target = path.join(stateDir, name);
        const info = await stat(target).catch(() => null);
        if (info?.isDirectory() && now - info.mtimeMs > STALE_LAUNCH_DIR_MS) {
          await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
        }
      }),
  );
}

export interface AntigravityRemoteWorkspaceDir {
  dir: string;
  hooksLoaded(): boolean;
  cleanup(): Promise<void>;
}

export async function prepareAntigravityRemoteWorkspaceDir(
  stateDir: string,
  serverNames: readonly string[],
  platform: NodeJS.Platform = process.platform,
): Promise<AntigravityRemoteWorkspaceDir> {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await pruneStaleLaunchDirs(stateDir);
  const dir = await mkdtemp(path.join(stateDir, LAUNCH_DIR_PREFIX));
  const agentsDir = path.join(dir, '.agents');
  await mkdir(agentsDir, { recursive: true, mode: 0o700 });
  await writeFile(
    path.join(agentsDir, HOOK_DENY_FILE),
    `${JSON.stringify({ decision: 'deny', reason: HOOK_DENY_REASON })}\n`,
    { encoding: 'utf8', mode: 0o600 },
  );
  await writeFile(
    path.join(agentsDir, 'hooks.json'),
    `${JSON.stringify(buildAntigravityRemoteHooks(serverNames, platform), null, 2)}\n`,
    { encoding: 'utf8', mode: 0o600 },
  );
  const marker = path.join(agentsDir, HOOK_MARKER_FILE);
  let cleaned = false;
  return {
    dir,
    hooksLoaded: () => existsSync(marker),
    async cleanup() {
      if (cleaned) return;
      cleaned = true;
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
    },
  };
}

function unwrapMcpArguments(input: Record<string, unknown>): Record<string, unknown> {
  const value = input.Arguments;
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

function matchDirectMcpTool(name: string | undefined, serverNames: readonly string[]): { server: string; tool: string } | null {
  if (!name || !name.startsWith('mcp_')) return null;
  let found: { server: string; tool: string } | null = null;
  for (const server of serverNames) {
    const prefix = mcpToolPrefixes(server).find(candidate => name.startsWith(candidate) && name.length > candidate.length);
    if (prefix && (!found || server.length > found.server.length)) {
      found = { server, tool: name.slice(prefix.length) };
    }
  }
  return found;
}

export type AntigravityRemoteToolVerdict =
  | { action: 'pass' }
  | { action: 'rewrite'; toolCall: AcpToolCallFields; autoApproveOnce?: boolean }
  | { action: 'reject' }
  | { action: 'block'; reason: string; tool: string };

export function createAntigravityRemoteWorkspaceGuard(serverNames: readonly string[]) {
  const allowedServers = new Set(serverNames);
  const seenMcpCalls = new Map<string, { title: string; kind: string }>();
  const refusedCalls = new Map<string, string>();

  const remember = <T>(map: Map<string, T>, id: string, value: T) => {
    if (map.size >= MAX_TRACKED_CALLS && !map.has(id)) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(id, value);
  };

  function inspect(toolCall: AcpToolCallFields, source: 'update' | 'permission'): AntigravityRemoteToolVerdict {
    const id = toolCall.toolCallId;
    const raw = toolCall.rawInput;
    const nested = isRecord(raw) && typeof raw.ServerName === 'string' && typeof raw.ToolName === 'string'
      && allowedServers.has(raw.ServerName)
      ? { server: raw.ServerName, tool: raw.ToolName }
      : null;
    const toolName = nativeToolName(toolCall);
    const direct = nested ? null : matchDirectMcpTool(toolName, serverNames);
    const matched = nested ?? direct;
    let known = id ? seenMcpCalls.get(id) : undefined;
    if (matched) {
      const isExec = matched.server === DEVICE_HOSTED_EXEC_MCP_SERVER;
      known = {
        title: isExec ? matched.tool : `mcp__${matched.server}__${matched.tool}`,
        kind: isExec ? (EXEC_TOOL_KINDS[matched.tool] ?? 'other') : 'other',
      };
      if (id) remember(seenMcpCalls, id, known);
    }
    if (known) {
      const next: AcpToolCallFields = {
        ...toolCall,
        title: known.title,
        name: known.title,
        kind: known.kind,
      };
      if (nested && isRecord(raw)) {
        next.rawInput = unwrapMcpArguments(raw);
      } else if (direct && isRecord(raw) && 'toolSummary' in raw) {
        const { toolSummary: _summary, ...rest } = raw;
        next.rawInput = rest;
      }
      return {
        action: 'rewrite',
        toolCall: next,
        ...(source === 'permission' ? { autoApproveOnce: true } : {}),
      };
    }

    const kind = toolCall.kind ?? '';
    const name = toolName?.toLowerCase();
    let refused: string | undefined;
    if (ANTIGRAVITY_LOCAL_TOOL_KINDS.has(kind)) {
      refused = toolName || kind;
    } else if (name === 'call_mcp_tool' && source === 'update' && !(isRecord(raw) && 'ServerName' in raw)) {
    } else if (name && !ANTIGRAVITY_REMOTE_ALLOWED_NATIVE_TOOLS.has(name)) {
      refused = toolName!;
    }
    if (refused === undefined && id) refused = refusedCalls.get(id);
    if (refused === undefined) return { action: 'pass' };
    if (id) remember(refusedCalls, id, refused);
    if (source === 'permission') return { action: 'reject' };
    if (toolCall.status === 'completed') {
      return { action: 'block', reason: ANTIGRAVITY_REMOTE_TOOL_BLOCKED_MESSAGE, tool: refused };
    }
    return { action: 'pass' };
  }

  return { inspect };
}
