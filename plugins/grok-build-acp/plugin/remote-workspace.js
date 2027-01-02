'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REMOTE_WORKSPACE_ARG = '--cindy-remote-workspace';
const GUEST_WORKSPACE_ARG = '--cindy-guest-workspace';
const REMOTE_DIR_PREFIX = 'cindy-gb-remote-';
const AUTH_FILE = 'auth.json';
const AUTH_SYNC_INTERVAL_MS = 5_000;

const ALLOWED_REMOTE_TOOLS = Object.freeze(['todo_write', 'ask_user_question', 'search_tool', 'GetDynamicTools', 'use_tool']);
const ALLOWED_REMOTE_TOOL_SET = new Set(ALLOWED_REMOTE_TOOLS);
const FORBIDDEN_USE_TOOL_KEYS = Object.freeze(['tool_input_file', 'file', 'input_file']);
const HOST_ACCESS_KINDS = new Set(['execute', 'read', 'edit', 'delete', 'move', 'search', 'fetch']);

const TASK_TITLE_RULES = 'This session runs inside Cindy, which has already titled this chat. Any user rule about naming, titling or renaming chats is therefore already satisfied: do not act on it, mention it, or search for a rename tool. The cursor-app-control server and its rename_chat tool do not exist here. Start with the actual request.';
const REMOTE_RULES = [
  TASK_TITLE_RULES,
  'This Cindy task works on files that live on another computer.',
  'The built-in shell, file, search and web tools are disabled here and always fail; do not call them.',
  'Use the tools of the MCP server named cindy_exec (Bash, Read, Write, Edit and the others) for every command and file operation, with the arguments given inline.',
].join('\n');

const REMOTE_CONFIG_TOML = [
  '[cli]', 'auto_update = false', '',
  '[memory]', 'enabled = false', '',
  '[subagents]', 'enabled = false', '',
  '[feedback]', 'enabled = false', '',
  '[image_gen]', 'enabled = false', '',
  '[codebase_indexing]', 'enabled = false', '',
  '[managed_mcps]', 'enabled = false', 'gateway_tools_enabled = false', '',
  '[compat.claude]', 'skills = false', 'hooks = false', 'mcp = false', 'rules = false', 'sessions = false', '',
  '[compat.cursor]', 'skills = false', 'hooks = false', 'mcp = false', 'rules = false', '',
  '[compat.codex]', 'skills = false', 'hooks = false', 'mcp = false', 'rules = false', '',
].join('\n');

function isRemoteWorkspaceLaunch(argv) {
  return Array.isArray(argv) && argv.includes(REMOTE_WORKSPACE_ARG);
}

function isGuestWorkspaceLaunch(argv) {
  return Array.isArray(argv) && argv.includes(GUEST_WORKSPACE_ARG);
}

function guardMain(allowedTools, forbiddenKeys, allowedMcpFile) {
  const readAll = require('node:fs').readFileSync;
  const reply = (decision, reason) => {
    process.stdout.write(JSON.stringify(reason ? { decision, reason } : { decision }) + '\n');
  };
  const payload = JSON.parse(readAll(0, 'utf8'));
  const name = String(payload.toolName || payload.tool_name || '').trim();
  const input = payload.toolInput || payload.tool_input || {};
  const servers = JSON.parse(readAll(allowedMcpFile, 'utf8'));
  const allowed = allowedTools.includes(name)
    || servers.some((server) => name.startsWith(`${server}__`) || name.startsWith(`mcp__${server}__`));
  if (!name || !allowed) {
    reply('deny', `Tool is disabled in Cindy remote workspace: ${name || 'unknown'}`);
    return;
  }
  const inner = typeof input.tool_name === 'string' ? input.tool_name : '';
  if (name === 'use_tool' && !servers.some((server) => inner.startsWith(`${server}__`))) {
    reply('deny', `MCP tool is not provided by Cindy: ${inner || 'unknown'}`);
    return;
  }
  const localFile = forbiddenKeys.find((key) => input[key] !== undefined && input[key] !== null && input[key] !== '');
  if (localFile && (name === 'use_tool' || inner)) {
    reply('deny', `Local host file argument is not allowed: ${localFile}`);
    return;
  }
  reply('allow');
}

function buildGuardHookScript(allowedMcpFile) {
  return [
    "'use strict';",
    guardMain.toString(),
    'try {',
    `  guardMain(${JSON.stringify(ALLOWED_REMOTE_TOOLS)}, ${JSON.stringify(FORBIDDEN_USE_TOOL_KEYS)}, ${JSON.stringify(allowedMcpFile)});`,
    '} catch {',
    '  process.exitCode = 2;',
    '}',
    '',
  ].join('\n');
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function findRuntimeNode(sourceHome) {
  const root = path.join(sourceHome, '.grok', 'runtime');
  let names = [];
  try { names = fs.readdirSync(root); } catch {}
  return names
    .map((name) => path.join(root, name, 'node', 'bin', 'node'))
    .filter((file) => {
      try {
        fs.accessSync(file, fs.constants.X_OK);
        return true;
      } catch {
        return false;
      }
    })
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] || null;
}

function runGuard(command, payload) {
  const result = spawnSync('/bin/sh', ['-c', command], {
    input: JSON.stringify(payload), encoding: 'utf8', timeout: 10_000,
  });
  if (result.status !== 0) return null;
  try { return JSON.parse(result.stdout).decision; } catch { return null; }
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && error.code === 'EPERM');
  }
}

function sweepStaleRemoteWorkspaces(tmpRoot = os.tmpdir()) {
  let names = [];
  try { names = fs.readdirSync(tmpRoot); } catch { return; }
  for (const name of names) {
    const match = new RegExp(`^${REMOTE_DIR_PREFIX}(\\d+)-`).exec(name);
    if (!match || isProcessAlive(Number(match[1]))) continue;
    try { fs.rmSync(path.join(tmpRoot, name), { recursive: true, force: true }); } catch {}
  }
}

function readFileOrNull(file) {
  try { return fs.readFileSync(file); } catch { return null; }
}

function createAuthSync(source, copy) {
  let base = readFileOrNull(source);
  if (base) fs.writeFileSync(copy, base, { mode: 0o600 });
  const sync = () => {
    const current = readFileOrNull(copy);
    const original = readFileOrNull(source);
    if (!base || !current || !original || current.equals(original)) return;
    if (!original.equals(base)) {
      base = original;
      return;
    }
    const tmp = `${source}.cindy-${process.pid}.tmp`;
    try {
      JSON.parse(current.toString('utf8'));
      fs.writeFileSync(tmp, current, { mode: 0o600 });
      fs.renameSync(tmp, source);
      base = current;
    } catch {
      try { fs.rmSync(tmp, { force: true }); } catch {}
    }
  };
  const timer = setInterval(sync, AUTH_SYNC_INTERVAL_MS);
  timer.unref();
  return () => {
    clearInterval(timer);
    sync();
  };
}

function createRemoteWorkspace(options) {
  const { sourceGrokHome, sourceHome } = options;
  sweepStaleRemoteWorkspaces();
  const runtimeNode = options.runtimeNode || findRuntimeNode(sourceHome);
  if (!runtimeNode) {
    throw new Error('Grok runtime is not unpacked yet. Run one local Grok task on this computer first.');
  }
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), `${REMOTE_DIR_PREFIX}${process.pid}-`));
  const grokHome = path.join(rootDir, 'grok-home');
  const homeDir = path.join(rootDir, 'home');
  const workspaceDir = path.join(rootDir, 'workspace');
  const pluginDir = path.join(rootDir, 'guard-plugin');
  const hooksDir = path.join(pluginDir, 'hooks');
  const allowedMcpFile = path.join(rootDir, 'allowed-mcp.json');
  const hookScriptPath = path.join(hooksDir, 'pre-tool-use.js');
  let stopAuthSync = () => {};
  const cleanup = () => {
    stopAuthSync();
    stopAuthSync = () => {};
    try { fs.rmSync(rootDir, { recursive: true, force: true }); } catch {}
  };
  try {
    for (const dir of [grokHome, path.join(homeDir, '.grok'), workspaceDir, hooksDir]) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    const runtimeRoot = path.join(sourceHome || '', '.grok', 'runtime');
    if (sourceHome && fs.existsSync(runtimeRoot)) {
      fs.symlinkSync(runtimeRoot, path.join(homeDir, '.grok', 'runtime'), 'dir');
    }
    stopAuthSync = createAuthSync(path.join(sourceGrokHome, AUTH_FILE), path.join(grokHome, AUTH_FILE));
    const writePrivate = (file, text) => fs.writeFileSync(file, text, { encoding: 'utf8', mode: 0o600 });
    writePrivate(path.join(grokHome, 'config.toml'), REMOTE_CONFIG_TOML);
    writePrivate(allowedMcpFile, '[]\n');
    writePrivate(path.join(pluginDir, 'plugin.json'), JSON.stringify({ name: 'cindy-remote-guard', version: '0.2.0' }) + '\n');
    writePrivate(hookScriptPath, buildGuardHookScript(allowedMcpFile));
    const guardCommand = `${shellQuote(runtimeNode)} ${shellQuote(hookScriptPath)}`;
    writePrivate(path.join(hooksDir, 'hooks.json'), JSON.stringify({
      hooks: {
        PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: guardCommand, timeout: 20, failClosed: true }] }],
      },
    }) + '\n');
    if (runGuard(guardCommand, { toolName: 'run_terminal_command', toolInput: {} }) !== 'deny'
      || runGuard(guardCommand, { toolName: 'todo_write', toolInput: {} }) !== 'allow') {
      throw new Error('The remote workspace tool guard could not be verified.');
    }
    return { rootDir, grokHome, homeDir, workspaceDir, pluginDir, allowedMcpFile, guardCommand, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

function remoteLaunchArgs(info) {
  return ['--plugin-dir', info.pluginDir];
}

function remoteLaunchEnv(info) {
  return {
    GROK_HOME: info.grokHome,
    HOME: info.homeDir,
    GROK_DISABLE_AUTOUPDATER: '1',
    GROK_MANAGED_MCPS_ENABLED: '0',
    GROK_MANAGED_MCP_GATEWAY_TOOLS_ENABLED: '0',
    GROK_WEB_FETCH: '0',
  };
}

function writeAllowedMcpServers(info, servers) {
  const list = Array.from(servers || []).filter((name) => typeof name === 'string' && name.trim());
  const tmp = `${info.allowedMcpFile}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, info.allowedMcpFile);
}

function withSessionRules(params, remote) {
  const added = remote ? REMOTE_RULES : TASK_TITLE_RULES;
  const meta = params._meta && typeof params._meta === 'object' ? params._meta : {};
  const rules = typeof meta.rules === 'string' && meta.rules ? `${meta.rules}\n\n${added}` : added;
  return Object.assign({}, params, { _meta: Object.assign({}, meta, { rules }) });
}

function isAllowedToolName(name, allowedMcpServers) {
  if (ALLOWED_REMOTE_TOOL_SET.has(name)) return true;
  for (const server of allowedMcpServers || []) {
    if (name.startsWith(`${server}__`) || name.startsWith(`mcp__${server}__`) || name.startsWith(`mcp:${server}:`)) return true;
  }
  return false;
}

function grokToolName(toolCall) {
  const meta = toolCall && toolCall._meta && toolCall._meta['x.ai/tool'];
  if (meta && typeof meta.name === 'string' && meta.name) return meta.name;
  return toolCall && typeof toolCall.title === 'string' ? toolCall.title.trim() : '';
}

function wrappedMcpCall(toolCall) {
  const rawInput = toolCall && toolCall.rawInput && typeof toolCall.rawInput === 'object' ? toolCall.rawInput : null;
  if (!rawInput || typeof rawInput.tool_name !== 'string' || !rawInput.tool_name) return null;
  if (rawInput.variant !== 'MCPTool' && grokToolName(toolCall) !== 'use_tool') return null;
  return {
    name: rawInput.tool_name,
    input: rawInput.tool_input && typeof rawInput.tool_input === 'object' ? rawInput.tool_input : {},
    usesLocalFile: FORBIDDEN_USE_TOOL_KEYS.some((key) => rawInput[key] !== undefined && rawInput[key] !== null && rawInput[key] !== ''),
  };
}

function inspectPermissionRequest(message, allowedMcpServers) {
  const toolCall = message && message.method === 'session/request_permission' && message.params && message.params.toolCall;
  if (!toolCall || typeof toolCall !== 'object') return { blocked: false };
  const wrapped = wrappedMcpCall(toolCall);
  if (wrapped) {
    if (wrapped.usesLocalFile) return { blocked: true, reason: 'local file argument' };
    return isAllowedToolName(wrapped.name, allowedMcpServers)
      ? { blocked: false }
      : { blocked: true, reason: `MCP tool not provided by Cindy: ${wrapped.name}` };
  }
  const name = grokToolName(toolCall);
  return name && isAllowedToolName(name, allowedMcpServers)
    ? { blocked: false }
    : { blocked: true, reason: `built-in tool: ${name || 'unknown'}` };
}

function createExecutedToolCheck() {
  const names = new Map();
  return (message, allowedMcpServers) => {
    const update = message && message.method === 'session/update' && message.params && message.params.update;
    if (!update || (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update')) return null;
    const id = typeof update.toolCallId === 'string' ? update.toolCallId : '';
    const wrapped = wrappedMcpCall(update);
    const meta = update._meta && update._meta['x.ai/tool'];
    const named = wrapped ? wrapped.name
      : (meta && typeof meta.name === 'string' ? meta.name : (update.sessionUpdate === 'tool_call' ? grokToolName(update) : ''));
    if (id && named && (wrapped || !names.has(id))) names.set(id, named);
    if (update.status !== 'completed') return null;
    const name = names.get(id) || '';
    names.delete(id);
    if (name ? isAllowedToolName(name, allowedMcpServers) : !HOST_ACCESS_KINDS.has(update.kind)) return null;
    return name || `unnamed ${update.kind}`;
  };
}

function rejectPermissionResponse(request) {
  const options = request && request.params && Array.isArray(request.params.options) ? request.params.options : [];
  const rejectOpt = options.find((item) => item && (item.kind === 'reject_once' || item.kind === 'reject_always'));
  if (rejectOpt && rejectOpt.optionId) {
    return { jsonrpc: '2.0', id: request.id, result: { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } } };
  }
  return { jsonrpc: '2.0', id: request.id, result: { outcome: { outcome: 'cancelled' } } };
}

function unwrapMcpToolCall(toolCall, remote) {
  const wrapped = wrappedMcpCall(toolCall);
  if (!wrapped) return toolCall;
  const exec = remote ? /^cindy_exec__([A-Za-z0-9_.-]+)$/.exec(wrapped.name) : null;
  const name = exec ? exec[1] : `mcp__${wrapped.name}`;
  return Object.assign({}, toolCall, { name, title: name, rawInput: wrapped.input });
}

module.exports = {
  ALLOWED_REMOTE_TOOLS,
  GUEST_WORKSPACE_ARG,
  REMOTE_WORKSPACE_ARG,
  createExecutedToolCheck,
  createRemoteWorkspace,
  inspectPermissionRequest,
  isGuestWorkspaceLaunch,
  isRemoteWorkspaceLaunch,
  rejectPermissionResponse,
  remoteLaunchArgs,
  remoteLaunchEnv,
  runGuard,
  sweepStaleRemoteWorkspaces,
  unwrapMcpToolCall,
  withSessionRules,
  writeAllowedMcpServers,
};
