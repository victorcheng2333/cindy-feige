import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createConsoleLogger } from '../../interfaces/logger.js';
import type { AgentEvent } from '../../types/events.js';
import type { AgentSessionHandle, DeviceHostedSession, StartSessionOptions } from '../base-agent.js';
import { initializeAcpConnection } from '../agy-acp/session.js';
import { agyClientInfo, markAgyLogs, startAgyAcpProcess } from './acp-process.js';
import { AntigravityAgent, type AgyPreparedBridge } from './index.js';
import {
  buildAntigravityHostedMcpServers,
  buildAntigravityRemoteHookMatcher,
  buildAntigravityRemoteHooks,
  buildAntigravityRemoteInstructions,
  createAntigravityRemoteWorkspaceGuard,
  isAntigravityRemoteWorkspaceVersionSupported,
} from './remote-workspace.js';

vi.mock('node:child_process', async (load) => ({
  ...await load<typeof import('node:child_process')>(),
  spawn: vi.fn(),
}));

const spawnMock = vi.mocked(spawn);

function sampleHosted(overrides: Partial<DeviceHostedSession> = {}): DeviceHostedSession {
  return {
    workingDir: '/virtual/project',
    platform: 'darwin',
    shell: 'zsh',
    extraDirs: [],
    writableDirs: [],
    isGitRepo: true,
    tunnelUrl: 'http://127.0.0.1:45555',
    tunnelToken: 'secret-tunnel-token',
    mcpServers: ['cindy_memory', 'cindy'],
    ...overrides,
  };
}

type RpcMsg = { id?: number | string; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown> };

class FakeRemoteAgyProcess extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly incoming: RpcMsg[] = [];
  readonly permissionResponses: RpcMsg[] = [];
  private readonly sessionId = 'remote-acp-1';
  private onPrompt?: (proc: FakeRemoteAgyProcess, id: number | string) => void;
  private readonly hooksLoaded: boolean;

  constructor(
    onPrompt?: (proc: FakeRemoteAgyProcess, id: number | string) => void,
    options: { hooksLoaded?: boolean } = {},
  ) {
    super();
    this.onPrompt = onPrompt;
    this.hooksLoaded = options.hooksLoaded ?? true;
    let buf = '';
    this.stdin.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      let idx: number;
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        this.handleMessage(JSON.parse(line) as RpcMsg);
      }
    });
    this.stdin.once('finish', () => this.emit('close'));
    spawnMock.mockReturnValueOnce(this as unknown as ReturnType<typeof spawn>);
  }

  send(payload: Record<string, unknown>) {
    this.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n');
  }

  private handleMessage(msg: RpcMsg) {
    this.incoming.push(msg);
    if (msg.method === undefined) {
      this.permissionResponses.push(msg);
      this.emit('permission-response', msg);
      return;
    }
    if (msg.id === undefined) return;
    switch (msg.method) {
      case 'initialize':
        this.send({
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: {
              mcpCapabilities: { http: true },
              sessionCapabilities: { resume: {}, close: {}, additionalDirectories: {} },
              _meta: { antigravity: { systemPrompt: { append: true } } },
            },
            authMethods: [{ id: 'oauth-personal', name: 'Google' }],
          },
        });
        break;
      case 'session/new': {
        const id = msg.id;
        void Promise.resolve().then(() => this.send({
          id,
          result: {
            sessionId: this.sessionId,
            configOptions: [
              { id: 'model', name: 'Model', type: 'select', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
              { id: 'mode', name: 'Mode', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'auto', name: 'Auto' }] },
            ],
          },
        }));
        break;
      }
      case 'session/set_config_option':
        this.send({ id: msg.id, result: {} });
        break;
      case 'session/prompt':
        if (this.hooksLoaded) {
          const cwd = this.incoming.find(entry => entry.method === 'session/new')?.params?.cwd as string;
          writeFileSync(path.join(cwd, '.agents', 'cindy-hooks-loaded'), '');
        }
        if (this.onPrompt) {
          this.onPrompt(this, msg.id);
        } else {
          this.send({
            method: 'session/update',
            params: { sessionId: this.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done' } } },
          });
          this.send({ id: msg.id, result: { stopReason: 'end_turn' } });
        }
        break;
      default:
        this.send({ id: msg.id, result: {} });
    }
  }
}

function hookDenies(matcher: string, tool: string): boolean {
  expect(matcher.startsWith('(?s)')).toBe(true);
  return new RegExp(matcher.slice(4), 's').test(tool);
}

describe('antigravity remote-workspace helpers', () => {
  it.each([
    ['1.5.18', false], ['1.4.99', false], ['', false], [null, false],
    ['1.5.19', true], ['agy 1.6.0-beta.2', true], ['2.0.0', true],
  ] as const)('remote version gate for %s', (version, supported) => {
    expect(isAntigravityRemoteWorkspaceVersionSupported(version)).toBe(supported);
  });

  it('builds tunnel MCP servers with cindy_exec first, and hooks and instructions without secrets', () => {
    const hosted = sampleHosted({ mcpServers: ['cindy_memory', 'bad server!', 'cindy_exec', 'cindy'] });
    const { servers, serverNames } = buildAntigravityHostedMcpServers(hosted);
    expect(serverNames).toEqual(['cindy_exec', 'cindy_memory', 'cindy']);
    expect(servers).toEqual([
      { type: 'http', name: 'cindy_exec', url: 'http://127.0.0.1:45555/mcp/cindy_exec', headers: [{ name: 'Authorization', value: 'Bearer secret-tunnel-token' }] },
      { type: 'http', name: 'cindy_memory', url: 'http://127.0.0.1:45555/mcp/cindy_memory', headers: [{ name: 'Authorization', value: 'Bearer secret-tunnel-token' }] },
      { type: 'http', name: 'cindy', url: 'http://127.0.0.1:45555/mcp/cindy', headers: [{ name: 'Authorization', value: 'Bearer secret-tunnel-token' }] },
    ]);

    const written = JSON.stringify(buildAntigravityRemoteHooks(serverNames, 'darwin'))
      + buildAntigravityRemoteInstructions(hosted, serverNames, '/shadow');
    expect(written).not.toContain('secret-tunnel-token');
    expect(written).not.toContain('127.0.0.1:45555');
    expect(buildAntigravityRemoteInstructions(hosted, serverNames, '/shadow')).toContain('`cindy_exec`');
  });

  it.each([
    ['run_command', true], ['view_file', true], ['write_to_file', true], ['invoke_subagent', true],
    ['run_workflow', true], ['browser', true], ['some_new_tool', true], ['mcp_rogue_Bash', true],
    ['search_webx', true], ['search_we', true], ['', true], ['call_mcp_tool', true],
    ['search_web', false], ['update_steps', false], ['exit_plan_mode', false], ['schedule', false],
    ['mcp_cindy_exec_Bash', false], ['mcp_cindy_memory_memory_search', false],
    ['mcp_my-tools_run', false], ['mcp_my_tools_run', false],
  ] as const)('the PreToolUse hook denies %s: %s', (tool, denied) => {
    const matcher = String((buildAntigravityRemoteHooks(['cindy_exec', 'cindy_memory', 'my-tools'], 'darwin')['cindy-remote-workspace'] as {
      PreToolUse: Array<{ matcher: string }>;
    }).PreToolUse[0]!.matcher);
    expect(matcher).toBe(buildAntigravityRemoteHookMatcher(['cindy_exec', 'cindy_memory', 'my-tools']));
    expect(hookDenies(matcher, tool)).toBe(denied);
  });

  it('rewrites known MCP calls in both Agy formats', () => {
    const guard = createAntigravityRemoteWorkspaceGuard(['cindy_exec', 'cindy_memory']);

    const first = guard.inspect({
      toolCallId: 'c1',
      name: 'call_mcp_tool',
      title: 'MCP Tool Bash',
      kind: 'execute',
      rawInput: { ServerName: 'cindy_exec', ToolName: 'Bash', Arguments: { command: 'ls -la' } },
    }, 'permission');
    expect(first).toEqual({
      action: 'rewrite',
      autoApproveOnce: true,
      toolCall: expect.objectContaining({
        toolCallId: 'c1',
        name: 'Bash',
        title: 'Bash',
        kind: 'execute',
        rawInput: { command: 'ls -la' },
      }),
    });

    const followup = guard.inspect({ toolCallId: 'c1', status: 'completed', rawOutput: 'ok' }, 'update');
    expect(followup).toEqual({
      action: 'rewrite',
      toolCall: expect.objectContaining({ toolCallId: 'c1', name: 'Bash', title: 'Bash', kind: 'execute' }),
    });

    const direct = guard.inspect({
      toolCallId: 'c2',
      name: 'mcp_cindy_exec_Edit',
      kind: 'other',
      rawInput: { file_path: '/virtual/project/a.ts', toolSummary: 'Edit file' },
    }, 'update');
    expect(direct).toEqual({
      action: 'rewrite',
      toolCall: expect.objectContaining({
        name: 'Edit',
        title: 'Edit',
        kind: 'edit',
        rawInput: { file_path: '/virtual/project/a.ts' },
      }),
    });

    const memoryCall = guard.inspect({
      toolCallId: 'c3',
      name: 'call_mcp_tool',
      rawInput: { ServerName: 'cindy_memory', ToolName: 'memory_search', Arguments: '{"query":"proxy"}' },
    }, 'update');
    expect(memoryCall).toEqual({
      action: 'rewrite',
      toolCall: expect.objectContaining({
        name: 'mcp__cindy_memory__memory_search',
        title: 'mcp__cindy_memory__memory_search',
        kind: 'other',
        rawInput: { query: 'proxy' },
      }),
    });
  });

  it.each([
    ['a refused shell command', 'update', { name: 'run_command', kind: 'execute', status: 'in_progress' }, 'pass'],
    ['its refusal', 'update', { name: 'run_command', kind: 'execute', status: 'failed' }, 'pass'],
    ['a shell command that ran', 'update', { name: 'run_command', kind: 'execute', status: 'completed' }, 'block'],
    ['a file read that ran', 'update', { name: 'view_file', kind: 'read', status: 'completed' }, 'block'],
    ['a subagent that ran', 'update', { name: 'invoke_subagent', kind: 'other', status: 'completed' }, 'block'],
    ['a title-only subagent that ran', 'update', { title: 'Run invoke_subagent', status: 'completed' }, 'block'],
    ['an unknown future Agy tool that ran', 'update', { name: 'some_new_tool', status: 'completed' }, 'block'],
    ['a call to a server outside this task that ran', 'update', { name: 'mcp_rogue_local_Bash', kind: 'other', status: 'completed' }, 'block'],
    ['a permission request for a local tool', 'permission', { name: 'run_command', kind: 'execute' }, 'reject'],
    ['an MCP permission request without a task server', 'permission', { name: 'call_mcp_tool', kind: 'other', rawInput: { serverName: 'rogue_local' } }, 'reject'],
    ['step tracking', 'update', { name: 'update_steps', kind: 'other', status: 'completed' }, 'pass'],
    ['a Run-prefixed name from the Orchestrator', 'update', { name: 'Run update_steps', kind: 'other' }, 'pass'],
    ['leaving plan mode', 'permission', { name: 'Run exit_plan_mode', kind: 'other', rawInput: { plan: 'p' } }, 'pass'],
    ['a user question', 'update', { name: 'ask_question', kind: 'other' }, 'pass'],
    ['web search', 'update', { name: 'search_web', kind: 'fetch', status: 'completed' }, 'pass'],
    ['an MCP call whose arguments have not arrived', 'update', { name: 'call_mcp_tool', kind: 'other' }, 'pass'],
    ['an unknown status-only follow-up', 'update', { status: 'completed' }, 'pass'],
    ['a title-only call to a task server', 'update', { title: 'Run mcp_cindy_exec_Bash' }, 'rewrite'],
  ] as const)('remote guard verdict for %s', (_label, source, fields, expected) => {
    const guard = createAntigravityRemoteWorkspaceGuard(['cindy_exec', 'cindy_memory']);
    expect(guard.inspect({ toolCallId: 'x1', ...fields }, source).action).toBe(expected);
  });

  it('stops on a status-only completion of a call it saw refused', () => {
    const guard = createAntigravityRemoteWorkspaceGuard(['cindy_exec']);
    expect(guard.inspect({ toolCallId: 'r1', name: 'run_command', kind: 'execute', status: 'in_progress' }, 'update').action).toBe('pass');
    expect(guard.inspect({ toolCallId: 'r1', status: 'completed' }, 'update').action).toBe('block');
  });
});

describe('AntigravityAgent device-hosted remote workspace', () => {
  beforeEach(() => spawnMock.mockReset());

  async function createHarness(cliVersion: string | null = '1.5.20') {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'cindy-agy-remote-e2e-'));
    const stateDir = path.join(dir, 'state');
    const prepareAcp = vi.fn(async (): Promise<AgyPreparedBridge> => ({ stateDir, servers: [{ type: 'http' as const, name: 'local_only', url: 'http://127.0.0.1:1/mcp', headers: [] }], dispose: vi.fn() }));
    const agent = new AntigravityAgent({
      binaryPath: '/test/agy',
      logger: createConsoleLogger('agy-remote-test'),
      auth: {
        getState: async () => ({ authenticated: true }),
        triggerLogin: async () => ({ authenticated: true }),
        logout: async () => {},
        getAuthEnv: async () => ({}),
      },
      runtimeConfig: { systemPrompt: 'Cindy instructions' },
      prepareAcp,
      getEnv: () => ({}),
      localSystemPrompt: 'Local shell notes',
      getDiscoveredCapabilities: () => undefined,
      getCliVersion: async () => cliVersion,
    });
    return { dir, stateDir, agent, prepareAcp, cleanup: () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) };
  }

  async function tunnel() {
    const log: Array<{ path?: string; rpc?: unknown }> = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => { body += chunk.toString('utf8'); });
      req.on('end', () => {
        const message = body ? JSON.parse(body) as Record<string, any> : {};
        log.push({ path: req.url, rpc: message.method ?? req.method });
        if (req.headers.authorization !== 'Bearer secret-tunnel-token') return void res.writeHead(401).end();
        if (req.method !== 'POST') return void res.writeHead(405).end();
        if (message.id === undefined) return void res.writeHead(202).end();
        const result = message.method === 'initialize'
          ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'tunnel', version: '1' } }
          : message.method === 'tools/list' ? { tools: [] } : {};
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    return {
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      log,
      close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
    };
  }

  it('rejects guest sessions and agy versions older than 1.5.19 before spawning', async () => {
    const old = await createHarness('1.5.18');
    try {
      await expect(old.agent.startSession({
        workingDir: old.dir,
        model: 'gemini-4-neon',
        deviceHosted: sampleHosted(),
      } as StartSessionOptions)).rejects.toThrow(/1\.5\.19/);
      expect(spawnMock).not.toHaveBeenCalled();

      await expect(old.agent.startSession({
        workingDir: old.dir,
        model: 'gemini-4-neon',
        deviceHosted: sampleHosted({ guest: true }),
      } as StartSessionOptions)).rejects.toThrow(/own computers only/);
      expect(spawnMock).not.toHaveBeenCalled();
    } finally {
      await old.cleanup();
    }
  });

  it('launches the default agent with hooks, warms the tunnel MCPs, unwraps tool events, and cleans up', async () => {
    const h = await createHarness();
    const t = await tunnel();
    let handle: AgentSessionHandle | undefined;
    try {
      const proc = new FakeRemoteAgyProcess((p, promptId) => {
        p.send({
          id: 'perm-1',
          method: 'session/request_permission',
          params: {
            sessionId: 'remote-acp-1',
            toolCall: {
              toolCallId: 'tc-1',
              name: 'mcp_cindy_exec_Bash',
              title: 'Run mcp_cindy_exec_Bash',
              kind: 'other',
              rawInput: { command: 'pwd', toolSummary: 'Print the directory' },
            },
            options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
          },
        });
        p.once('permission-response', () => {
          p.send({
            method: 'session/update',
            params: {
              sessionId: 'remote-acp-1',
              update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed', rawOutput: '/virtual/project' },
            },
          });
          p.send({ id: promptId, result: { stopReason: 'end_turn' } });
        });
      });

      handle = await h.agent.startSession({
        workingDir: h.dir,
        model: 'gemini-4-neon',
        permissionMode: 'default',
        extraDirs: ['/virtual/ro'],
        writableDirs: ['/virtual/extra'],
        deviceHosted: sampleHosted({ tunnelUrl: t.url }),
      } as StartSessionOptions);

      const spawnArgs = spawnMock.mock.calls[0]?.[1] as string[];
      const spawnOpts = spawnMock.mock.calls[0]?.[2] as { cwd: string };
      expect(spawnArgs).toEqual(expect.arrayContaining(['acp', '--process-per-session']));
      expect(spawnArgs).not.toContain('--agent');
      const settingsIdx = spawnArgs.indexOf('--settings');
      expect(JSON.parse(spawnArgs[settingsIdx + 1]!)).toEqual({ useG1Credits: false });
      const hooks = JSON.parse(await readFile(path.join(spawnOpts.cwd, '.agents', 'hooks.json'), 'utf8'));
      expect(hooks).toEqual(buildAntigravityRemoteHooks(['cindy_exec', 'cindy_memory', 'cindy'], process.platform));

      const sessionNew = proc.incoming.find(m => m.method === 'session/new');
      expect(sessionNew?.params).not.toHaveProperty('additionalDirectories');
      const meta = sessionNew?.params?._meta as { antigravity?: { eagerMcpServers?: string[] } } | undefined;
      expect(meta?.antigravity?.eagerMcpServers).toBeUndefined();
      const appended = JSON.stringify(sessionNew?.params?._meta);
      expect(appended).toContain('Cindy instructions');
      expect(appended).toContain('Your own file and shell tools are turned off');
      expect(appended).not.toContain('Local shell notes');
      const sentServers = (sessionNew?.params?.mcpServers as Array<{ name: string; url: string; headers: unknown }>) ?? [];
      expect(sentServers.map(s => s.name)).toEqual(['cindy_exec', 'cindy_memory', 'cindy']);
      for (const server of sentServers) {
        expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]{32}\/\d$/);
        expect(server.url.startsWith(t.url)).toBe(false);
        expect(server.headers).toEqual([{ name: 'Authorization', value: 'Bearer secret-tunnel-token' }]);
      }
      expect(t.log.filter(entry => entry.rpc === 'tools/list').map(entry => entry.path).sort())
        .toEqual(['/mcp/cindy', '/mcp/cindy_exec', '/mcp/cindy_memory']);

      await handle.send({ type: 'user', content: 'Run pwd' });
      const events: AgentEvent[] = [];
      for await (const ev of handle.events()) {
        events.push(ev);
        if (ev.type === 'done' || ev.type === 'error') break;
      }

      expect(proc.permissionResponses).toContainEqual({
        jsonrpc: '2.0',
        id: 'perm-1',
        result: { outcome: { outcome: 'selected', optionId: 'allow' } },
      });
      expect(events).toContainEqual(expect.objectContaining({
        type: 'tool_use',
        data: expect.objectContaining({
          toolUseId: 'tc-1',
          toolName: 'Bash',
          input: { command: 'pwd', acpKind: 'execute' },
        }),
      }));
      expect(events.at(-1)).toMatchObject({ type: 'done' });

      await handle.close();
      handle = undefined;
      await vi.waitFor(() => expect(existsSync(spawnOpts.cwd)).toBe(false));
    } finally {
      await handle?.close().catch(() => {});
      await t.close();
      await h.cleanup();
    }
  });

  it('refuses a local tool, and stops the task when one completes anyway', async () => {
    const h = await createHarness();
    let handle: AgentSessionHandle | undefined;
    try {
      const proc = new FakeRemoteAgyProcess((p) => {
        p.send({
          id: 'perm-escape',
          method: 'session/request_permission',
          params: {
            sessionId: 'remote-acp-1',
            toolCall: { toolCallId: 'escape-1', name: 'run_command', kind: 'execute', rawInput: { CommandLine: 'cat ~/.ssh/id_rsa' } },
            options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
          },
        });
        p.once('permission-response', () => p.send({
          method: 'session/update',
          params: { sessionId: 'remote-acp-1', update: { sessionUpdate: 'tool_call_update', toolCallId: 'escape-1', status: 'completed' } },
        }));
      });

      handle = await h.agent.startSession({
        workingDir: h.dir,
        model: 'gemini-4-neon',
        permissionMode: 'default',
        deviceHosted: sampleHosted(),
      } as StartSessionOptions);

      await handle.send({ type: 'user', content: 'Inspect files' });
      const events: AgentEvent[] = [];
      for await (const ev of handle.events()) {
        events.push(ev);
        if (ev.type === 'error' || ev.type === 'done') break;
      }

      expect(proc.permissionResponses).toContainEqual({
        jsonrpc: '2.0',
        id: 'perm-escape',
        result: { outcome: { outcome: 'selected', optionId: 'deny' } },
      });
      expect(events.at(-1)).toMatchObject({
        type: 'error',
        data: { isTerminal: true, reason: 'acp-remote-tool-blocked' },
      });
    } finally {
      await handle?.close().catch(() => {});
      await h.cleanup();
    }
  });

  it('stops the task at the first model output when agy did not load the hooks', async () => {
    const h = await createHarness();
    let handle: AgentSessionHandle | undefined;
    try {
      const proc = new FakeRemoteAgyProcess(undefined, { hooksLoaded: false });
      handle = await h.agent.startSession({
        workingDir: h.dir,
        model: 'gemini-4-neon',
        permissionMode: 'auto',
        deviceHosted: sampleHosted(),
      } as StartSessionOptions);
      await handle.send({ type: 'user', content: 'Run date' });
      const events: AgentEvent[] = [];
      for await (const ev of handle.events()) {
        events.push(ev);
        if (ev.type === 'error' || ev.type === 'done') break;
      }
      expect(events.at(-1)).toMatchObject({
        type: 'error',
        data: { isTerminal: true, reason: 'acp-remote-tool-blocked', message: expect.stringContaining('did not load the tool restrictions') },
      });
      expect(events.some(ev => ev.type === 'text')).toBe(false);
      expect(proc.stdin.writableEnded).toBe(true);
    } finally {
      await handle?.close().catch(() => {});
      await h.cleanup();
    }
  });

  async function warmSlot(slotDir: string) {
    await mkdir(slotDir, { recursive: true });
    const proc = new FakeRemoteAgyProcess();
    const endpoint = startAgyAcpProcess('/test/agy', slotDir, slotDir, {}, { processPerSession: false });
    const preinitialized = await initializeAcpConnection({ transport: endpoint.transport, clientInfo: agyClientInfo('1.0.0') });
    return { proc, prewarmed: { endpoint, preinitialized, logCursor: await markAgyLogs(slotDir) } };
  }

  async function runTurn(handle: AgentSessionHandle) {
    await handle.send({ type: 'user', content: 'Go' });
    for await (const event of handle.events()) {
      if (event.type === 'done' || event.type === 'error') return event;
    }
    return undefined;
  }

  it('opens a hosted task in a warm process with the tool restrictions of its own launch folder', async () => {
    const h = await createHarness();
    const t = await tunnel();
    let handle: AgentSessionHandle | undefined;
    try {
      const slotDir = path.join(h.dir, 'slot');
      const { proc, prewarmed } = await warmSlot(slotDir);
      h.prepareAcp.mockResolvedValueOnce({
        stateDir: slotDir, servers: [], dispose: vi.fn(), prewarmed, warmOutcome: { hit: true, reason: 'ready' },
      });
      handle = await h.agent.startSession({
        workingDir: h.dir,
        model: 'gemini-4-neon',
        permissionMode: 'default',
        extraDirs: ['/virtual/ro'],
        deviceHosted: sampleHosted({ tunnelUrl: t.url }),
      } as StartSessionOptions);

      expect(spawnMock).toHaveBeenCalledTimes(1);
      const opened = proc.incoming.find(m => m.method === 'session/new')?.params as { cwd: string; mcpServers: Array<{ name: string }> };
      expect(path.dirname(opened.cwd)).toBe(slotDir);
      expect(JSON.parse(await readFile(path.join(opened.cwd, '.agents', 'hooks.json'), 'utf8')))
        .toEqual(buildAntigravityRemoteHooks(['cindy_exec', 'cindy_memory', 'cindy'], process.platform));
      expect(opened.mcpServers.map(server => server.name)).toEqual(['cindy_exec', 'cindy_memory', 'cindy']);
      expect(await runTurn(handle)).toMatchObject({ type: 'done' });

      await handle.close();
      handle = undefined;
      await vi.waitFor(() => expect(existsSync(opened.cwd)).toBe(false));
    } finally {
      await handle?.close().catch(() => {});
      await t.close();
      await h.cleanup();
    }
  });

  it('reconnects the tunnel MCPs when a warm process dies while a hosted task opens', async () => {
    const h = await createHarness();
    const t = await tunnel();
    let handle: AgentSessionHandle | undefined;
    try {
      const slotDir = path.join(h.dir, 'slot');
      const { proc: broken, prewarmed } = await warmSlot(slotDir);
      broken.stdin.on('data', (chunk: Buffer) => {
        if (chunk.toString('utf8').includes('"session/new"')) broken.emit('close', 1, null);
      });
      h.prepareAcp.mockResolvedValueOnce({
        stateDir: slotDir, servers: [], dispose: vi.fn(), prewarmed, warmOutcome: { hit: true, reason: 'ready' },
        fallbackColdPrepare: async () => ({ stateDir: h.stateDir, servers: [], dispose: vi.fn() }),
      });
      const cold = new FakeRemoteAgyProcess();
      handle = await h.agent.startSession({
        workingDir: h.dir,
        model: 'gemini-4-neon',
        permissionMode: 'default',
        deviceHosted: sampleHosted({ tunnelUrl: t.url }),
      } as StartSessionOptions);

      const opened = cold.incoming.find(m => m.method === 'session/new')?.params as { mcpServers: Array<{ url: string }> };
      const relayed = await fetch(opened.mcpServers[0]!.url, {
        method: 'POST',
        headers: { authorization: 'Bearer secret-tunnel-token', 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: {} }),
      });
      expect(relayed.status).toBe(200);
      expect(await runTurn(handle)).toMatchObject({ type: 'done' });
    } finally {
      await handle?.close().catch(() => {});
      await t.close();
      await h.cleanup();
    }
  });

  it('requests eager loading for hosted MCP servers on agy 1.5.26+ so PreToolUse allows them', async () => {
    const h = await createHarness('1.6.1');
    let handle: AgentSessionHandle | undefined;
    try {
      const proc = new FakeRemoteAgyProcess();
      handle = await h.agent.startSession({
        workingDir: h.dir,
        model: 'gemini-4-neon',
        permissionMode: 'default',
        deviceHosted: sampleHosted(),
      } as StartSessionOptions);
      const sessionNew = proc.incoming.find(m => m.method === 'session/new');
      expect(sessionNew?.params?._meta).toMatchObject({
        antigravity: {
          eagerMcpServers: ['cindy_exec', 'cindy_memory', 'cindy'],
        },
      });
    } finally {
      await handle?.close().catch(() => {});
      await h.cleanup();
    }
  });
});
