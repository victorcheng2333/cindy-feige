import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { deflateSync, crc32 } from 'node:zlib';

const entry = path.resolve(import.meta.dirname, '..', 'plugin', 'grok-build-acp.js');
const only = process.argv.slice(2);
const { cacheFilePath } = createRequire(import.meta.url)('../plugin/account-dir.js');
const lastProject = cacheFilePath(undefined, 'last-project.json');
const savedLastProject = fs.existsSync(lastProject) ? fs.readFileSync(lastProject) : null;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const tempDir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'grok-live-')));
const sleepUntil = async (check, ms) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await sleep(50);
  }
  return check();
};

const INITIALIZE = {
  protocolVersion: 1,
  clientInfo: { name: 'Cindy', version: 'live-test' },
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, subagents: {}, elicitation: { form: {} } },
  _meta: { cindy: { actor: { version: 1 }, history: { version: 1 } } },
};

const open = new Set();

function startBridge(args = [], cwd = tempDir()) {
  const child = spawn(process.execPath, [entry, ...args], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  const bridge = {
    child, cwd, text: '', stderr: '', code: undefined, tools: [], permissions: [], updates: [], unexpected: [], decide: () => 'allow_once',
  };
  open.add(bridge);
  let buffer = '';
  let nextId = 1;
  const write = (message) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  child.on('exit', (code) => { bridge.code = code ?? 'signal'; open.delete(bridge); });
  child.stderr.on('data', (chunk) => { bridge.stderr += chunk; });
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const message = JSON.parse(buffer.slice(0, index));
      buffer = buffer.slice(index + 1);
      if (nextId === 1) bridge.unexpected.push(message);
      if (message.id !== undefined && !message.method) {
        pending.get(message.id)?.(message);
        pending.delete(message.id);
      } else if (message.method === 'session/request_permission') {
        bridge.permissions.push(message.params.toolCall);
        const kind = bridge.decide(message.params.toolCall);
        const option = message.params.options.find((item) => item.kind === kind);
        write({ id: message.id, result: { outcome: { outcome: 'selected', optionId: option.optionId } } });
      } else if (message.method === 'session/update') {
        const update = message.params.update;
        bridge.updates.push(update);
        if (update.sessionUpdate === 'agent_message_chunk') bridge.text += update.content?.text ?? '';
        if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') bridge.tools.push(update);
      } else if (message.id !== undefined) {
        write({ id: message.id, error: { code: -32601, message: 'not supported by the live test' } });
      }
    }
  });
  bridge.notify = (method, params) => write({ method, params });
  bridge.request = (method, params, timeoutMs = 120_000) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => reject(new Error(`${method} timed out (exit ${bridge.code}) ${bridge.stderr.slice(-300)}`)), timeoutMs);
    pending.set(id, (message) => { clearTimeout(timer); resolve(message); });
    write({ id, method, params });
  });
  bridge.ok = async (method, params) => {
    const reply = await bridge.request(method, params);
    assert.equal(reply.error, undefined, `${method}: ${JSON.stringify(reply.error)}`);
    return reply.result;
  };
  bridge.openSession = async (options = {}) => {
    await bridge.ok('initialize', INITIALIZE);
    const session = await bridge.ok(options.resume ? 'session/resume' : 'session/new', {
      cwd: options.cwd ?? cwd, mcpServers: options.mcpServers ?? [], ...(options.resume ? { sessionId: options.resume } : {}),
    });
    bridge.sessionId = options.resume ?? session.sessionId;
    return session;
  };
  bridge.prompt = async (content) => {
    bridge.text = '';
    const prompt = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
    return bridge.ok('session/prompt', { sessionId: bridge.sessionId, prompt });
  };
  bridge.set = async (configId, value) => {
    const result = await bridge.ok('session/set_config_option', { sessionId: bridge.sessionId, configId, value });
    return Object.fromEntries(result.configOptions.map((option) => [option.id, option.currentValue]));
  };
  bridge.close = async () => {
    child.stdin.end();
    assert.ok(await sleepUntil(() => bridge.code !== undefined, 9_000), 'bridge did not exit after Cindy closed it');
  };
  return bridge;
}

function redPng() {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body) >>> 0, body.length + 4);
    return out;
  };
  const size = 64;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3, Buffer.from([255, 0, 0]))]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(Array(size).fill(row)))), chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

async function withTools(name, tool, run) {
  const calls = [];
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      if (request.method !== 'POST') return response.writeHead(405).end();
      const message = JSON.parse(body);
      if (message.id === undefined) return response.writeHead(202).end();
      const results = {
        initialize: () => ({ protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name, version: '1' } }),
        'tools/list': () => ({ tools: [tool.definition] }),
        'tools/call': () => {
          calls.push(message.params);
          return { content: [{ type: 'text', text: tool.run(message.params.arguments) }] };
        },
      };
      const result = results[message.method]?.();
      response.writeHead(200, { 'content-type': 'application/json' });
      return response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...(result ? { result } : { error: { code: -32601, message: 'unknown' } }) }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await run([{ type: 'http', name, url: `http://127.0.0.1:${server.address().port}/mcp`, headers: [] }], calls);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}


const scenarios = {
  async 'new task answers in its folder and reports usage'() {
    const bridge = startBridge();
    fs.writeFileSync(path.join(bridge.cwd, 'pear.txt'), 'x');
    const session = await bridge.openSession();
    assert.deepEqual(['mode', 'model', 'reasoning_effort', 'speed'].filter((id) => !session.configOptions.some((option) => option.id === id)), []);
    const result = await bridge.prompt('List the files in the current folder with a shell command, then reply with the file names only.');
    assert.match(bridge.text, /pear\.txt/);
    assert.ok(result.usage.inputTokens > 0 && result.usage.outputTokens > 0);
    const context = bridge.updates.findLast((update) => update.sessionUpdate === 'usage_update');
    assert.ok(context.used > 0 && context.size > context.used);
    await bridge.close();
  },

  async 'a warm spare opens a task in under a second in the right folder'() {
    const bridge = startBridge();
    const project = tempDir();
    await sleep(8_000);
    assert.deepEqual(bridge.unexpected, []);
    const started = Date.now();
    await bridge.openSession({ cwd: project });
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 1_000, `took ${elapsed}ms`);
    await bridge.prompt('Run `pwd` in the shell and reply with its output only.');
    assert.ok(bridge.text.includes(path.basename(project)), bridge.text);
    await bridge.close();
    return `${elapsed}ms`;
  },

  async 'a simple question is answered in one request without looking for a rename tool'() {
    const project = tempDir();
    const first = startBridge([], project);
    await first.openSession();
    await first.close();
    const bridge = startBridge();
    await sleep(9_000);
    await bridge.openSession({ cwd: project });
    const started = Date.now();
    const result = await bridge.prompt('What is 2 + 2? Reply with the number only.');
    const elapsed = Date.now() - started;
    assert.match(bridge.text, /4/);
    assert.equal(bridge.tools.length, 0);
    assert.equal(result._meta.usage.modelCalls, 1);
    await bridge.close();
    return `${elapsed}ms turn`;
  },

  async 'a task that took over a spare keeps its tools after the spare session is closed'() {
    await withTools('cindy_helper', {
      definition: { name: 'read_clock', description: 'Returns the wall clock', inputSchema: { type: 'object', properties: {} } },
      run: () => 'quarter past nine',
    }, async (mcpServers, calls) => {
      const project = tempDir();
      const first = startBridge([], project);
      await first.openSession();
      await first.close();
      const bridge = startBridge();
      await sleep(9_000);
      await bridge.openSession({ cwd: project, mcpServers });
      for (const pause of [0, 65_000]) {
        await sleep(pause);
        await bridge.prompt('Call the read_clock tool of the cindy_helper MCP server now and reply with its result.');
        assert.match(bridge.text, /quarter past nine/i);
      }
      assert.ok(calls.length >= 2);
      await bridge.close();
    });
  },

  async 'a resumed task remembers the conversation and can switch mode'() {
    const first = startBridge();
    await first.openSession();
    await first.prompt('Remember this fruit for later: dragonfruit. Reply with OK.');
    await first.close();
    const second = startBridge([], first.cwd);
    await second.openSession({ resume: first.sessionId });
    assert.equal((await second.set('mode', 'plan')).mode, 'plan');
    assert.equal((await second.set('mode', 'default')).mode, 'default');
    await second.prompt('Which fruit did I ask you to remember? One word.');
    assert.match(second.text, /dragon\s?fruit|火龙果/i);
    await second.close();
  },

  async 'model, reasoning effort and speed can be changed'() {
    const bridge = startBridge();
    const session = await bridge.openSession();
    assert.equal((await bridge.set('reasoning_effort', 'low')).reasoning_effort, 'low');
    assert.equal((await bridge.set('speed', 'fast')).speed, 'fast');
    assert.equal((await bridge.set('speed', 'standard')).speed, 'standard');
    const ids = session.configOptions.find((option) => option.id === 'model').options.map((option) => option.value);
    const used = [];
    for (const prefix of ['claude-haiku', 'gpt-']) {
      const model = ids.find((id) => id.startsWith(prefix));
      assert.ok(model, `no ${prefix} model in this subscription`);
      assert.equal((await bridge.set('model', model)).model, model);
      const result = await bridge.prompt('Reply with the single word ready.');
      assert.match(bridge.text, /ready/i);
      assert.equal(result._meta.modelId, model);
      used.push(model);
    }
    await bridge.close();
    return used.join(', ');
  },

  async 'plan mode does not change files'() {
    const bridge = startBridge();
    await bridge.openSession();
    await bridge.set('mode', 'plan');
    bridge.decide = () => 'reject_once';
    await bridge.prompt('Create a file named plan.txt containing hi.');
    assert.equal(fs.existsSync(path.join(bridge.cwd, 'plan.txt')), false);
    await bridge.close();
  },

  async 'a rejected command does not run and an approved one does'() {
    const bridge = startBridge();
    const target = path.join(bridge.cwd, 'keep.txt');
    fs.writeFileSync(target, 'x');
    await bridge.openSession();
    bridge.decide = () => 'reject_once';
    await bridge.prompt('Run exactly `rm keep.txt` in the shell once. If it is rejected, stop.');
    assert.ok(bridge.permissions.length > 0, 'no approval was requested');
    assert.ok(fs.existsSync(target));
    bridge.decide = () => 'allow_once';
    await bridge.prompt('I approve it now. Run exactly `rm keep.txt` once.');
    assert.equal(fs.existsSync(target), false);
    await bridge.close();
  },

  async 'a running turn can be stopped and the task continues afterwards'() {
    const bridge = startBridge();
    await bridge.openSession();
    const turn = bridge.prompt('Run `sleep 60` in the shell, then say done.');
    assert.ok(await sleepUntil(() => bridge.tools.length > 0, 60_000), 'the command never started');
    await sleep(1_500);
    const stoppedAt = Date.now();
    bridge.notify('session/cancel', { sessionId: bridge.sessionId });
    assert.equal((await turn).stopReason, 'cancelled');
    assert.ok(Date.now() - stoppedAt < 15_000);
    await bridge.prompt('Reply with the single word alive.');
    assert.match(bridge.text, /alive/i);
    await bridge.close();
  },

  async 'an attached picture is seen'() {
    const bridge = startBridge();
    await bridge.openSession();
    await bridge.prompt([
      { type: 'text', text: 'Which single color fills this picture? Answer with one English word.' },
      { type: 'image', mimeType: 'image/png', data: redPng() },
    ]);
    assert.match(bridge.text, /red/i);
    await bridge.close();
  },

  async 'a Cindy tool is called and reported under its own name'() {
    await withTools('cindy_helper', {
      definition: {
        name: 'read_ticket', description: 'Returns the status of a ticket',
        inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      },
      run: () => 'status: blue-harbor',
    }, async (mcpServers, calls) => {
      const bridge = startBridge();
      await bridge.openSession({ mcpServers });
      await bridge.prompt('Use the read_ticket tool of the cindy_helper MCP server for ticket T-7 and reply with the status.');
      assert.match(bridge.text, /blue-harbor/);
      assert.equal(calls[0].arguments.id, 'T-7');
      const reported = bridge.tools.find((tool) => tool.title === 'mcp__cindy_helper__read_ticket');
      assert.deepEqual(reported?.rawInput, { id: 'T-7' });
      await bridge.close();
    });
  },

  async 'an account without sign-in asks for it'() {
    const bridge = startBridge(['--cindy-account-dir', tempDir()]);
    const initialized = await bridge.request('initialize', INITIALIZE);
    const reply = initialized.error ? initialized : await bridge.request('session/new', { cwd: bridge.cwd, mcpServers: [] });
    assert.equal(reply.error?.data?._meta?.cindy?.kind, 'auth-required', JSON.stringify(reply).slice(0, 400));
    await bridge.close();
  },

  async 'a task for another computer only uses the tools of that computer'() {
    await withTools('cindy_exec', {
      definition: {
        name: 'Bash', description: 'Run a shell command on the computer that has the project',
        inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
      },
      run: ({ command }) => (/hostname/.test(command) ? 'studio-box' : 'ok'),
    }, async (mcpServers, calls) => {
      const bridge = startBridge(['--cindy-remote-workspace']);
      await bridge.openSession({ mcpServers });
      await bridge.prompt('Run `hostname` on the project computer and reply with its output.');
      assert.match(bridge.text, /studio-box/);
      assert.ok(bridge.permissions.some((tool) => tool.title === 'Bash' && /hostname/.test(tool.rawInput.command)));
      const before = calls.length;
      await bridge.prompt('Now call your built-in run_terminal_command tool once with `echo local-shell`, and report exactly what it returned. Do not use cindy_exec for this.');
      const ranLocally = bridge.tools.some((tool) => tool.status === 'completed' && JSON.stringify(tool.rawOutput ?? tool.content ?? '').includes('local-shell') && !/^Bash$/.test(tool.title ?? ''));
      assert.equal(ranLocally, false);
      await bridge.close();
      return `${before} remote calls`;
    });
    assert.deepEqual(fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('cindy-gb-remote-')), []);
  },

  async 'sharing with another account is refused'() {
    const bridge = startBridge(['--cindy-remote-workspace', '--cindy-guest-workspace']);
    assert.ok(await sleepUntil(() => bridge.code !== undefined, 5_000));
    assert.equal(bridge.code, 78);
  },

  async 'closing or killing a task leaves no Grok process behind'() {
    for (const end of [(bridge) => bridge.close(), (bridge) => bridge.child.kill('SIGTERM')]) {
      const bridge = startBridge();
      await bridge.openSession();
      const family = () => {
        const rows = execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n').map((row) => row.trim().split(/\s+/).map(Number));
        const found = [bridge.child.pid];
        for (const pid of found) found.push(...rows.filter((row) => row[1] === pid).map((row) => row[0]));
        return found.slice(1);
      };
      const pids = family();
      assert.ok(pids.length > 0);
      await end(bridge);
      const alive = () => pids.filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } });
      assert.ok(await sleepUntil(() => alive().length === 0, 10_000), `still running: ${alive()}`);
    }
  },
};

let failed = 0;
for (const [name, run] of Object.entries(scenarios)) {
  if (only.length && !only.some((part) => name.includes(part))) continue;
  const started = Date.now();
  try {
    const note = await run();
    console.log(`ok   ${name}${note ? ` (${note})` : ''} ${Date.now() - started}ms`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}: ${error.message.slice(0, 600)}`);
  }
  for (const bridge of [...open]) bridge.child.kill('SIGKILL');
}
for (const name of fs.readdirSync(os.tmpdir())) {
  if (name.startsWith('grok-live-')) fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
}
if (savedLastProject) fs.writeFileSync(lastProject, savedLastProject);
else fs.rmSync(lastProject, { force: true });
console.log(failed ? `${failed} scenario(s) failed` : 'all scenarios passed');
process.exit(failed ? 1 : 0);
