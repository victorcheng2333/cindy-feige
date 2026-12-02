/**
 * Remote-workspace mode for device-hosted Antigravity tasks (same-account only).
 *
 * When a task's files live on another computer of the same Cindy account, Agy runs on this
 * computer and must not touch it: every file and command goes through the task's loopback tunnel
 * MCP servers (`cindy_exec` + the controller's MCP servers), which run on the task computer.
 *
 * Agy runs under its default agent, held in by lifecycle hooks written into a private launch
 * directory (agy >= 1.5.19; older versions are refused). Since agy 1.5.17 a session under a
 * custom `--agent` definition uses the Gemini quota four times as fast as one under the default
 * agent (google-antigravity/antigravity-cli#1890, intended upstream); the official Antigravity
 * plugin measured the same task at about a third of the quota under the default agent.
 * How the hooks hold the session in (recorded with the real agy 1.5.20 on 2026-12-01):
 *  - `.agents/hooks.json` in agy's working directory is loaded for new and resumed sessions.
 *  - A `PreToolUse` hook that prints `{"decision":"deny"}` stops the tool before it runs; agy
 *    reports the call `in_progress`, then `failed` with "tool call denied by pre-tool hook". A
 *    hook that fails also stops the tool, but one that prints nothing lets it run, so the hook
 *    only prints a fixed file of this launch (`cat`): without the file the tool is stopped.
 *  - The hook's `matcher` (RE2, whole tool name) names every tool except the task's MCP tools
 *    (`mcp_<server>_<tool>`) and the agy built-ins in ANTIGRAVITY_REMOTE_ALLOWED_NATIVE_TOOLS, so a
 *    tool a later agy adds is stopped as well. When several hooks answer, `deny` wins.
 *  - A `PreInvocation` hook runs before every model call, in new and resumed sessions, and leaves
 *    a marker file. Model output without the marker means agy did not load the hooks: the task
 *    is stopped before the model can act (`AcpSession.verifyFirstModelOutput`).
 *  - `--gemini_dir` is Cindy's per-task state directory, so the user's global Antigravity MCP
 *    servers, plugins and custom agents in `~/.gemini` are not loaded.
 *  - The relay check below stays as the last line: a non-MCP tool that touches this computer
 *    and is reported `completed` (it ran despite the hooks) stops the task; a permission request
 *    for one is refused.
 *
 * Model instructions for this mode go through ACP's `systemPrompt` append (see
 * `buildAntigravityRemoteInstructions`), not through agent definitions or rule files.
 */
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

/** First agy version whose hooks were checked for this mode (default agent, see above). */
export const ANTIGRAVITY_REMOTE_WORKSPACE_MIN_VERSION = [1, 5, 19] as const;

const SERVER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const MAX_REMOTE_SERVERS = 64;
const MAX_TRACKED_CALLS = 2_000;
const LAUNCH_DIR_PREFIX = 'remote-agent-';
const STALE_LAUNCH_DIR_MS = 24 * 60 * 60 * 1000;

const HOOK_NAME = 'cindy-remote-workspace';
/** Files in the launch directory's `.agents/`, where agy runs the hooks. */
const HOOK_DENY_FILE = 'cindy-deny.json';
const HOOK_MARKER_FILE = 'cindy-hooks-loaded';
/** Seconds agy gives a hook; one that takes longer stops the tool. */
const HOOK_TIMEOUT_SECONDS = 10;
const HOOK_DENY_REASON =
  "This tool of Antigravity's own is turned off: the project of this task is on another computer. "
  + `Use the tools of the ${DEVICE_HOSTED_EXEC_MCP_SERVER} MCP server (Bash, Read, Write, Edit) instead.`;

/** ACP tool kinds that indicate local filesystem or shell access when not an MCP call. */
export const ANTIGRAVITY_LOCAL_TOOL_KINDS: ReadonlySet<string> = new Set([
  'read', 'edit', 'delete', 'move', 'execute',
]);

/**
 * Agy built-in tools a remote-workspace task may call besides the tunnel MCP servers. None of
 * them reads this computer's files, runs commands here or starts another agent (a subagent,
 * workflow, swarm or browser agent would act on this computer). Every other tool is denied by
 * the hook. `exit_plan_mode` and `update_focus` only change session state (Agy 1.5.18
 * Orchestrator, as in auto-review-policy).
 */
export const ANTIGRAVITY_REMOTE_ALLOWED_NATIVE_TOOLS: ReadonlySet<string> = new Set([
  'search_web', 'update_steps', 'update_focus', 'exit_plan_mode', 'ask_question', 'schedule',
]);

/**
 * Agy's tool name without the `Run ` prefix it may put on `name` (Agy 1.5.18 Orchestrator sends
 * `Run exit_plan_mode`), or from a `Run <tool_name>` title when `name` is absent. Case is kept
 * for matching `mcp_<server>_<tool>`.
 */
function nativeToolName(toolCall: AcpToolCallFields): string | undefined {
  const name = toolCall.name?.trim().replace(/^Run\s+/i, '').trim();
  if (name) return name;
  return /^Run\s+([A-Za-z][A-Za-z0-9_]*)$/.exec(toolCall.title?.trim() ?? '')?.[1];
}

/** Display tool kinds for Cindy's `cindy_exec` remote workspace tools. */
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

/** `1.5.19`, `agy 1.6.0-beta.2`, ... at or above the checked version. Unreadable versions fail closed. */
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

/** Build the tunnel-backed ACP MCP server list (`cindy_exec` + controller servers). */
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

/**
 * How agy names a server's tools (`mcp_<server>_<tool>`): other characters become `_`; agy 1.5.20
 * keeps hyphens, older spellings turned them into `_` as well.
 */
function mcpToolPrefixes(server: string): string[] {
  const underscored = `mcp_${server.replace(/[^A-Za-z0-9_]/g, '_')}_`;
  const hyphenated = `mcp_${server.replace(/[^A-Za-z0-9_-]/g, '_')}_`;
  return underscored === hyphenated ? [underscored] : [underscored, hyphenated];
}

/**
 * Instructions appended to agy's own system prompt in remote-workspace mode. They replace the
 * local-task sandbox notes, which describe tools this mode turns off.
 */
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

/**
 * A regular expression (RE2, the syntax agy uses) matching every whole string except the exact
 * `names` and those starting with one of `prefixes`. RE2 has no lookahead, so it walks a trie of
 * the allowed strings: wherever a string leaves the trie it is matched; below a prefix nothing is.
 * (Ported from the official Antigravity plugin.)
 */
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

/** The tools the `PreToolUse` hook denies: all but the task's MCP tools and agy's harmless built-ins. */
export function buildAntigravityRemoteHookMatcher(serverNames: readonly string[]): string {
  return everythingExcept(ANTIGRAVITY_REMOTE_ALLOWED_NATIVE_TOOLS, serverNames.flatMap(mcpToolPrefixes));
}

/**
 * The hook commands. agy runs them with `sh -c` (macOS, Linux) or `cmd /c` (Windows) in `.agents/`;
 * a missing deny file fails the command, which also stops the tool.
 */
function hookCommands(platform: NodeJS.Platform): { preInvocation: string; preToolUse: string } {
  return platform === 'win32'
    ? { preInvocation: `type nul > ${HOOK_MARKER_FILE}`, preToolUse: `type ${HOOK_DENY_FILE}` }
    : { preInvocation: `: > ${HOOK_MARKER_FILE}`, preToolUse: `cat ${HOOK_DENY_FILE}` };
}

/** `.agents/hooks.json` of a remote-workspace launch. */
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
  /** Agy's working directory for this launch; it holds only `.agents/` with the hooks. */
  dir: string;
  /** Whether agy has run the `PreInvocation` hook of this launch (it loaded the hooks). */
  hooksLoaded(): boolean;
  cleanup(): Promise<void>;
}

/**
 * Prepare an isolated launch directory containing only the hooks of this launch. Passing it as
 * agy's `cwd` keeps them separate from both the Agent computer's files and the controller's
 * synced shadow files; each launch gets a fresh directory, so the marker is this launch's own.
 */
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

/** `mcp_cindy_exec_Bash` -> `{ server: 'cindy_exec', tool: 'Bash' }` for a session server (longest name wins). */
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

/**
 * Inspect ACP tool updates and permission requests for a remote-workspace session:
 *  - Recognises MCP calls to the session's tunnel servers (`mcp_<server>_<tool>`, and the nested
 *    `call_mcp_tool` `{ ServerName, ToolName, Arguments }` form), rewrites them to Cindy's tool
 *    names (`Bash`, `Read`, ..., or `mcp__<server>__<tool>`), and hands permission gating off to
 *    the task computer's MCP approval layer (`autoApproveOnce: true`).
 *  - Any other tool that touches this computer (a local kind, or a name outside
 *    ANTIGRAVITY_REMOTE_ALLOWED_NATIVE_TOOLS) is denied by the hook before it runs; agy reports it
 *    `in_progress`, then `failed`, and those updates pass so the user sees the refused call. One
 *    reported `completed` ran despite the hooks and stops the task (`block`); a permission request
 *    for one is refused (`reject`).
 */
export function createAntigravityRemoteWorkspaceGuard(serverNames: readonly string[]) {
  const allowedServers = new Set(serverNames);
  const seenMcpCalls = new Map<string, { title: string; kind: string }>();
  /** Calls that must never complete, with the tool they named. */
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
        // Real authorization runs on the task computer's MCP router/ExecutorGate;
        // release Agy's local one-time prompt so the request reaches the tunnel without double-prompting.
        ...(source === 'permission' ? { autoApproveOnce: true } : {}),
      };
    }

    const kind = toolCall.kind ?? '';
    const name = toolName?.toLowerCase();
    let refused: string | undefined;
    if (ANTIGRAVITY_LOCAL_TOOL_KINDS.has(kind)) {
      refused = toolName || kind;
    } else if (name === 'call_mcp_tool' && source === 'update' && !(isRecord(raw) && 'ServerName' in raw)) {
      // `call_mcp_tool` updates whose arguments have not arrived yet carry no server to check.
    } else if (name && !ANTIGRAVITY_REMOTE_ALLOWED_NATIVE_TOOLS.has(name)) {
      refused = toolName!;
    }
    if (refused === undefined && id) refused = refusedCalls.get(id);
    if (refused === undefined) return { action: 'pass' };
    if (id) remember(refusedCalls, id, refused);
    // The hook should have stopped it; a request to approve it means agy is about to run it.
    if (source === 'permission') return { action: 'reject' };
    if (toolCall.status === 'completed') {
      return { action: 'block', reason: ANTIGRAVITY_REMOTE_TOOL_BLOCKED_MESSAGE, tool: refused };
    }
    return { action: 'pass' };
  }

  return { inspect };
}
