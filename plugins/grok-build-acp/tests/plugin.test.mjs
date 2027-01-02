import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pluginDir = path.resolve(import.meta.dirname, '..', 'plugin');

const accountDir = require(path.join(pluginDir, 'account-dir.js'));
const resolveCli = require(path.join(pluginDir, 'resolve-cli.js'));
const remoteWorkspace = require(path.join(pluginDir, 'remote-workspace.js'));
const bridge = require(path.join(pluginDir, 'grok-build-acp-bridge.js'));
const modelsProbe = require(path.join(pluginDir, 'models-probe.js'));
const usageProbe = require(path.join(pluginDir, 'usage-probe.js'));
const accountAuth = require(path.join(pluginDir, 'account-auth.js'));
const { createSpareWarmup, readLastProject, rememberProject } = require(path.join(pluginDir, 'spare-warmup.js'));

test('ghost.json declares schemaVersion 3 standalone ACP harness', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'ghost.json'), 'utf8'));
  assert.equal(manifest.schemaVersion, 3);
  assert.equal(manifest.id, 'grok-build-acp');
  assert.equal(manifest.node.entry, 'worker.js');
  assert.equal(manifest.node.protocol, 'json-rpc-stdio');
  assert.deepEqual(manifest.node.entries, ['grok-build-acp.js']);
  assert.equal(manifest.harnesses.length, 1);
  assert.equal(manifest.harnesses[0].id, 'grok-build');
  assert.equal(manifest.harnesses[0].protocol, 'acp');
  assert.equal(manifest.harnesses[0].entry, 'grok-build-acp.js');
  assert.equal(manifest.harnesses[0].standaloneProvider, true);
});

test('account-dir isolates managed accounts from the host environment', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-acct-test-'));
  try {
    const deepDir = path.join(tmp, 'a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40));
    const { env, dirs } = accountDir.buildAccountEnv(deepDir, { env: { XAI_API_KEY: 'secret', PATH: '/usr/bin' } });
    assert.equal(env.XAI_API_KEY, undefined);
    assert.equal(env.HOME, dirs.home);
    assert.equal(env.GROK_HOME, dirs.grokHome);
    assert.equal(env.GROK_DISABLE_AUTOUPDATER, '1');
    assert.ok(fs.existsSync(path.join(dirs.grokHome, 'config.toml')));

  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('resolve-cli enforces 2.x unified versions and rejects 1.x', () => {
  assert.equal(resolveCli.parseVersion('grok 2.0.31 (abc123)'), '2.0.31');
  assert.equal(resolveCli.isUnifiedVersion('2.0.31'), true);
  assert.equal(resolveCli.isUnifiedVersion('1.0.89'), false);
  assert.equal(resolveCli.compareVersions('2.0.31', '2.0.32'), -1);
  assert.equal(resolveCli.compareVersions('2.1.0', '2.0.31'), 1);
});

test('bridge lifts _meta.usage, classifies errors, and enforces remote/guest workspace isolation', () => {
  const lifted = bridge.liftPromptUsage({
    jsonrpc: '2.0',
    id: 5,
    result: {
      stopReason: 'end_turn',
      _meta: { usage: { inputTokens: 100, outputTokens: 40, cacheCreationTokens: 20, cachedReadTokens: 10 } },
    },
  });
  assert.deepEqual(lifted.result.usage, {
    inputTokens: 100,
    outputTokens: 40,
    cachedReadTokens: 10,
    cachedWriteTokens: 20,
  });

  const authErr = bridge.enrichErrorReply({
    jsonrpc: '2.0',
    id: 2,
    error: { code: -32000, message: 'Authentication required' },
  });
  assert.equal(authErr.error.data._meta.cindy.kind, 'auth-required');

  const rateErr = bridge.enrichErrorReply({
    jsonrpc: '2.0',
    id: 3,
    error: { code: -32603, message: 'HTTP 429 usage limit exceeded' },
  });
  assert.equal(rateErr.error.data._meta.cindy.kind, 'usage-limit');
});

const permission = (id, toolCall) => JSON.stringify({
  jsonrpc: '2.0', id, method: 'session/request_permission',
  params: { sessionId: 's', toolCall: { toolCallId: `t-${id}`, ...toolCall }, options: [{ optionId: 'no', kind: 'reject_once' }] },
});
const toolUpdate = (update) => JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update } });
const mcpCall = (name, input = {}) => ({ title: name, rawInput: { variant: 'MCPTool', tool_name: name, tool_input: input } });

test('remote mode passes Cindy tools, rejects everything else, and ends the task if a built-in tool ran', () => {
  const processor = bridge.createBridgeProcessor({ remote: true });
  const opened = JSON.parse(processor.fromClient(JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'session/new', params: { cwd: '/x', mcpServers: [{ name: 'cindy_exec' }] },
  })).forward);
  assert.match(opened.params._meta.rules, /cindy_exec/);

  const allowed = JSON.parse(processor.fromAgent(permission(2, mcpCall('cindy_exec__Bash', { command: 'ls' }))).forward);
  assert.equal(allowed.params.toolCall.title, 'Bash');
  assert.deepEqual(allowed.params.toolCall.rawInput, { command: 'ls' });

  for (const blocked of [
    mcpCall('Gmail__send_email'),
    { title: 'mcp__other__x', rawInput: {} },
    { title: 'Execute `ls`', _meta: { 'x.ai/tool': { name: 'run_terminal_command' } }, rawInput: { command: 'ls' } },
    { title: 'use_tool', rawInput: { tool_name: 'cindy_exec__Bash', tool_input: {}, tool_input_file: '/etc/passwd' } },
  ]) {
    const reply = processor.fromAgent(permission(3, blocked));
    assert.equal(reply.forward, undefined);
    assert.equal(JSON.parse(reply.replyToAgent).result.outcome.optionId, 'no');
  }

  const start = toolUpdate({ sessionUpdate: 'tool_call', toolCallId: 'a', title: 'run_terminal_command', rawInput: {} });
  const end = (id, status) => toolUpdate({ sessionUpdate: 'tool_call_update', toolCallId: id, status });
  assert.equal(processor.fromAgent(start).abort, undefined);
  assert.equal(processor.fromAgent(end('a', 'failed')).abort, undefined);
  assert.match(processor.fromAgent(end('a', 'completed')).abort, /run_terminal_command/);
  processor.fromAgent(toolUpdate({ sessionUpdate: 'tool_call', toolCallId: 'b', ...mcpCall('cindy_exec__Read') }));
  assert.equal(processor.fromAgent(end('b', 'completed')).abort, undefined);
});

test('local Cindy tools are reported under their own name instead of the generic caller', () => {
  const processor = bridge.createBridgeProcessor({});
  const forwarded = JSON.parse(processor.fromAgent(permission(1, mcpCall('cindy_helper__call_tool', { name: 'x' }))).forward);
  assert.equal(forwarded.params.toolCall.title, 'mcp__cindy_helper__call_tool');
  assert.deepEqual(forwarded.params.toolCall.rawInput, { name: 'x' });
});

test('a resumed session keeps its mode although Grok omits the session id in the reply', () => {
  const processor = bridge.createBridgeProcessor({});
  processor.fromClient(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'session/resume', params: { sessionId: 'r', cwd: '/x', mcpServers: [] } }));
  processor.fromAgent(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {
    modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'plan' }] },
    configOptions: [{ id: 'model', category: 'model', type: 'select', currentValue: 'grok-4.7', options: [] }],
  } }));
  processor.fromClient(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'session/set_config_option', params: { sessionId: 'r', configId: 'mode', value: 'plan' } }));
  const reply = JSON.parse(processor.fromAgent(JSON.stringify({ jsonrpc: '2.0', id: 2, result: {} })).forward);
  assert.equal(reply.result.configOptions.find((option) => option.id === 'mode').currentValue, 'plan');
});

function spareHarness() {
  const timers = [];
  const sent = [];
  const forwarded = [];
  const state = { stamp: 'a', stale: 0 };
  const spare = createSpareWarmup({
    cwd: () => '/tmp/spare',
    send: (line) => sent.push(JSON.parse(line)),
    forward: (line) => forwarded.push(line),
    onStale: () => { state.stale += 1; },
    readStamp: () => state.stamp,
    setTimer: (run) => timers.push(run) - 1,
    clearTimer: (index) => { if (typeof index === 'number') timers[index] = null; },
  });
  return { spare, timers, sent, forwarded, state };
}

test('a local task tells Grok that Cindy names the task and remembers the project for the next spare', () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-cache-'));
  try {
    const processor = bridge.createBridgeProcessor({ onProjectOpened: (cwd) => rememberProject(cacheDir, cwd) });
    const sent = JSON.parse(processor.fromClient(JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'session/new', params: { cwd: cacheDir, mcpServers: [], _meta: { rules: 'Keep this.' } },
    })).forward);
    assert.match(sent.params._meta.rules, /^Keep this\.\n\n.*rename_chat tool do not exist here/s);
    assert.doesNotMatch(sent.params._meta.rules, /cindy_exec/);
    assert.equal(readLastProject(cacheDir), cacheDir);
    rememberProject(cacheDir, path.join(cacheDir, 'deleted'));
    assert.equal(readLastProject(cacheDir), null);
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test('an idle spare connects one throwaway session, hides it from Cindy, and closes it after the task took over', () => {
  const { spare, timers, sent, state } = spareHarness();
  timers[0]();
  assert.equal(sent[0].method, 'initialize');
  assert.equal(spare.fromAgent(JSON.stringify({ id: sent[0].id, result: {} })), true);
  assert.equal(sent[1].method, 'session/new');
  assert.equal(spare.fromAgent(JSON.stringify({ id: sent[1].id, result: { sessionId: 'throwaway' } })), true);
  assert.equal(sent[1].params.cwd, '/tmp/spare');
  assert.equal(sent[2].method, '_x.ai/mcp/list');
  assert.equal(spare.fromAgent(JSON.stringify({ id: sent[2].id, result: {} })), true);
  assert.equal(spare.fromAgent(JSON.stringify({ method: '_x.ai/announcements/update', params: {} })), true);
  state.stamp = 'b';
  timers[1]();
  assert.equal(state.stale, 1);
  assert.equal(spare.fromClient('{"id":1,"method":"initialize"}'), false);
  timers.at(-1)();
  assert.deepEqual([sent[3].method, sent[3].params], ['session/close', { sessionId: 'throwaway' }]);
  assert.equal(spare.fromAgent(JSON.stringify({ method: 'session/update', params: { sessionId: 'throwaway' } })), true);
  assert.equal(spare.fromAgent(JSON.stringify({ id: 1, result: {} })), false);
});

test('a task that starts right away never warms up, and one that arrives mid-handshake waits for it', () => {
  const direct = spareHarness();
  assert.equal(direct.spare.fromClient('first'), false);
  assert.equal(direct.timers[0], null);
  const racing = spareHarness();
  racing.timers[0]();
  assert.equal(racing.spare.fromClient('first'), true);
  assert.equal(racing.spare.fromAgent(JSON.stringify({ id: racing.sent[0].id, result: {} })), true);
  assert.deepEqual(racing.forwarded, ['first']);
  assert.equal(racing.sent.length, 1);
});

test('models-probe extracts grouped models, modes, efforts, and speeds', () => {
  const configOptions = [
    {
      id: 'model',
      category: 'model',
      type: 'select',
      currentValue: 'claude-opus-4',
      options: [
        {
          name: 'Anthropic',
          options: [{ value: 'claude-opus-4', name: 'Claude Opus 4' }],
        },
        { value: 'grok-4', name: 'Grok 4', description: 'Flagship' },
      ],
    },
    {
      id: 'mode',
      category: 'mode',
      type: 'select',
      currentValue: 'default',
      options: [
        { value: 'default', name: 'Default' },
        { value: 'accept-edits', name: 'Accept Edits' },
        { value: 'plan', name: 'Plan' },
      ],
    },
    {
      id: 'thought_level',
      category: 'thought_level',
      type: 'select',
      currentValue: 'high',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High' },
        { value: 'off', name: 'Off' },
      ],
    },
    {
      id: 'speed',
      category: 'speed',
      type: 'select',
      currentValue: 'standard',
      options: [
        { value: 'standard', name: 'Standard' },
        { value: 'fast', name: 'Fast' },
      ],
    },
  ];
  const { models } = modelsProbe.extractModelsFromConfigOptions(configOptions);
  assert.equal(models.length, 2);
  assert.equal(models[0].group, 'Anthropic');
  assert.deepEqual(modelsProbe.extractModes(configOptions), {
    modes: ['default', 'acceptEdits', 'plan'],
    defaultMode: 'default',
  });
  assert.deepEqual(modelsProbe.extractEfforts(configOptions), {
    efforts: ['low', 'high'],
    defaultEffort: 'high',
  });
  assert.deepEqual(modelsProbe.extractSpeeds(configOptions), ['standard', 'fast']);
});

test('usage-probe normalizes windows, weekly period, and balances cleanly', () => {
  const snap = usageProbe.normalizeUsagePayload({
    windows: [
      { label: 'Ultra Monthly', usedPercent: 25, resetsAt: '2027-02-01T00:00:00Z' },
    ],
    onDemand: { remainingCents: 1550 },
  }, 1_700_000_000_000);
  assert.equal(snap.updatedAt, 1_700_000_000_000);
  assert.equal(snap.windows.length, 1);
  assert.equal(snap.windows[0].remainingPercent, 75);
  assert.deepEqual(snap.balances, [{ currency: 'USD', amount: '15.50' }]);

  const weekly = usageProbe.normalizeUsagePayload({
    status: 'ok',
    plan: 'Ultra',
    period: 'weekly',
    usedPercent: 0.6155,
    resetsAt: '2027-01-08T05:04:41Z',
  }, 1_700_000_000_000);
  assert.equal(weekly.windows[0].label, 'Weekly');
  assert.equal(weekly.windows[0].windowMinutes, 10080);
  assert.equal(weekly.windows[0].remainingPercent, 99.4);
  assert.equal(weekly.windows[0].resetsAt, Date.parse('2027-01-08T05:04:41Z'));
});

test('bridge translates speed/fast, synthesizes mode configOption, and emits usage_update ring', () => {
  const processor = bridge.createBridgeProcessor({ remote: false, guest: false });
  processor.fromClient(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'session/new', params: { cwd: '/tmp', mcpServers: [] } }));
  const newReply = processor.fromAgent(JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    result: {
      sessionId: 's-1',
      modes: {
        currentModeId: 'default',
        availableModes: [
          { id: 'default', name: 'Agent' },
          { id: 'plan', name: 'Plan' },
        ],
      },
      models: {
        currentModelId: 'grok-4.7',
        availableModels: [
          { modelId: 'grok-4.7', name: 'Grok 4.7', _meta: { totalContextTokens: 256000 } },
        ],
      },
      configOptions: [
        { id: 'model', category: 'model', type: 'select', currentValue: 'grok-4.7', options: [{ value: 'grok-4.7', name: 'Grok 4.7' }] },
        { id: 'fast', type: 'select', currentValue: 'false', options: [{ value: 'false', name: 'Standard' }, { value: 'true', name: 'Fast' }] },
      ],
    },
  }));
  const parsedNew = JSON.parse(newReply.forward);
  assert.equal(parsedNew.result.configOptions[0].id, 'mode');
  assert.equal(parsedNew.result.configOptions[0].category, 'mode');
  const speedOpt = parsedNew.result.configOptions.find((o) => o.id === 'speed');
  assert.equal(speedOpt.category, 'speed');
  assert.equal(speedOpt.currentValue, 'standard');

  const speedReq = processor.fromClient(JSON.stringify({
    jsonrpc: '2.0',
    id: 2,
    method: 'session/set_config_option',
    params: { sessionId: 's-1', configId: 'speed', value: 'fast' },
  }));
  assert.equal(JSON.parse(speedReq.forward).params.configId, 'fast');
  assert.equal(JSON.parse(speedReq.forward).params.value, 'true');

  const modeReq = processor.fromClient(JSON.stringify({
    jsonrpc: '2.0',
    id: 3,
    method: 'session/set_config_option',
    params: { sessionId: 's-1', configId: 'mode', value: 'plan' },
  }));
  assert.equal(JSON.parse(modeReq.forward).method, 'session/set_mode');
  assert.equal(JSON.parse(modeReq.forward).params.modeId, 'plan');

  const modeReply = processor.fromAgent(JSON.stringify({ jsonrpc: '2.0', id: 3, result: {} }));
  const modeOptAfter = JSON.parse(modeReply.forward).result.configOptions.find((o) => o.id === 'mode');
  assert.equal(modeOptAfter.currentValue, 'plan');

  processor.fromClient(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'session/prompt', params: { sessionId: 's-1', prompt: [] } }));
  const promptReply = processor.fromAgent(JSON.stringify({
    jsonrpc: '2.0',
    id: 4,
    result: {
      stopReason: 'end_turn',
      _meta: {
        modelId: 'grok-4.7',
        totalTokens: 12000,
        usage: { inputTokens: 10000, outputTokens: 2000, totalTokens: 12000, reasoningTokens: 400 },
      },
    },
  }));
  assert.equal(promptReply.preForward.length, 1);
  const usageUpdate = JSON.parse(promptReply.preForward[0]);
  assert.equal(usageUpdate.params.update.sessionUpdate, 'usage_update');
  assert.equal(usageUpdate.params.update.used, 12000);
  assert.equal(usageUpdate.params.update.size, 256000);
  assert.equal(JSON.parse(promptReply.forward).result.usage.thoughtTokens, 400);
});

test('account-auth parses whoami JSON and text formats without leaking secrets', () => {
  const parsed = accountAuth.parseWhoamiOutput(JSON.stringify({
    status: 'authenticated',
    isAuthenticated: true,
    userInfo: { email: 'user@example.com', firstName: 'Jane', lastName: 'Doe' },
  }));
  assert.equal(parsed.signedIn, true);
  assert.equal(parsed.email, 'user@example.com');
  assert.equal(parsed.name, 'Jane Doe');
  assert.equal(accountAuth.parseWhoamiOutput('Not logged in').signedIn, false);
});

test('remote workspace verifies its guard, denies on failure, and keeps the sign-in of the account current', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-src-'));
  const sourceGrokHome = path.join(root, 'grok');
  fs.mkdirSync(sourceGrokHome);
  const auth = path.join(sourceGrokHome, 'auth.json');
  fs.writeFileSync(auth, '{"token":"old"}');
  const options = { sourceGrokHome, sourceHome: path.join(root, 'home') };
  try {
    assert.throws(() => remoteWorkspace.createRemoteWorkspace(options), /not unpacked/);
    assert.throws(() => remoteWorkspace.createRemoteWorkspace({ ...options, runtimeNode: '/usr/bin/true' }), /could not be verified/);
    const info = remoteWorkspace.createRemoteWorkspace({ ...options, runtimeNode: process.execPath });
    const decide = (toolName, toolInput = {}) => remoteWorkspace.runGuard(info.guardCommand, { toolName, toolInput });
    assert.equal(decide('cindy_exec__Bash'), 'deny');
    remoteWorkspace.writeAllowedMcpServers(info, new Set(['cindy_exec']));
    assert.equal(decide('cindy_exec__Bash'), 'allow');
    assert.equal(decide('Gmail__send_email'), 'deny');
    assert.equal(decide('Execute'), 'deny');
    assert.equal(decide(''), 'deny');
    fs.writeFileSync(info.allowedMcpFile, 'broken');
    assert.equal(decide('todo_write'), null);
    assert.equal(JSON.parse(fs.readFileSync(path.join(info.pluginDir, 'hooks', 'hooks.json'), 'utf8')).hooks.PreToolUse[0].hooks[0].failClosed, true);
    fs.writeFileSync(path.join(info.grokHome, 'auth.json'), '{"token":"rotated"}');
    info.cleanup();
    assert.equal(fs.readFileSync(auth, 'utf8'), '{"token":"rotated"}');
    assert.equal(fs.existsSync(info.rootDir), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
