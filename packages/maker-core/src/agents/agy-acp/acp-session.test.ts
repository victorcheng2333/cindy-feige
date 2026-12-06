/**
 * Generic ACP v1 engine, driven through its public entry `openAcpSession` against
 * an in-memory ACP agent (no subprocess, no network).
 *
 * 测试价值
 * - 生产入口与可观察结果：openAcpSession / AcpSession 的公开方法；断言 Cindy 看到的
 *   AgentEvent 序列，以及发回 Agent 的 JSON-RPC（权限选项、session/cancel、resume 方法）。
 * - 规则依据：docs/plans/acp-plugin-bridge.md「一、maker-core：通用 ACP 引擎」的行为映射表；
 *   ACP v1 规范（cancel 后对未决权限请求回 cancelled；每会话同时一个 prompt；load 回放不重复展示）。
 * - 现有覆盖缺口：新模块，无既有覆盖。
 * - 最小失败输入：见各用例（例如等待权限确认时 abort、对端进程中途退出、仅支持 loadSession 的恢复）。
 * - tier：unit（进程内假对端，无真实等待；宽限期用 fake timers）。
 */

import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, InteractionDecision, InteractionRequest } from '../../types/events.js';
import { AcpLineDecoder, AcpLineTooLongError, type AcpLineTransport, type AcpTransportClosed } from './line-transport.js';
import {
  AGY_POST_COMPACTION_NOTICE,
  AcpAuthRequiredError,
  AcpResumeUnavailableError,
  openAcpSession,
  type AcpSession,
  type OpenAcpSessionOptions,
} from './session.js';
import type { AcpRecord } from './protocol.js';

type Handler = (params: AcpRecord) => unknown;

interface FakeAgentOptions {
  agentCapabilities?: AcpRecord;
  authMethods?: AcpRecord[];
  configOptions?: AcpRecord[];
  handlers?: Record<string, Handler>;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** Agent side of an ACP connection, scripted by each test. */
function createFakeAgent(options: FakeAgentOptions = {}) {
  const lineListeners = new Set<(line: string) => void>();
  const closeListeners = new Set<(info: AcpTransportClosed) => void>();
  const sent: AcpRecord[] = [];
  const pendingAgentRequests = new Map<number, (response: AcpRecord) => void>();
  const prompts: Array<{ params: AcpRecord; settle: ReturnType<typeof deferred<AcpRecord>> }> = [];
  let nextAgentRequestId = 1000;
  let closed = false;
  let closedByClient = false;

  const toClient = (message: AcpRecord): void => {
    const line = JSON.stringify(message);
    for (const listener of [...lineListeners]) listener(line);
  };

  const handlers: Record<string, Handler> = {
    initialize: () => ({
      protocolVersion: 1,
      agentCapabilities: options.agentCapabilities ?? {},
      authMethods: options.authMethods ?? [],
    }),
    'session/new': () => ({ sessionId: 'sess-1', configOptions: options.configOptions ?? [] }),
    'session/prompt': (params) => {
      const settle = deferred<AcpRecord>();
      prompts.push({ params, settle });
      return settle.promise;
    },
    'session/set_config_option': () => ({ configOptions: options.configOptions ?? [] }),
    ...options.handlers,
  };

  const receive = async (message: AcpRecord): Promise<void> => {
    if (typeof message.method === 'string') {
      if (message.id === undefined) return; // notification (session/cancel)
      const handler = handlers[message.method];
      try {
        if (!handler) throw Object.assign(new Error('Method not found'), { code: -32601 });
        const result = await handler((message.params ?? {}) as AcpRecord);
        toClient({ jsonrpc: '2.0', id: message.id, result });
      } catch (error) {
        const code = typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : -32603;
        toClient({ jsonrpc: '2.0', id: message.id, error: { code, message: (error as Error).message } });
      }
      return;
    }
    if (typeof message.id === 'number') pendingAgentRequests.get(message.id)?.(message);
  };

  const agentRequest = (method: string, params: AcpRecord): Promise<AcpRecord> => {
    const id = nextAgentRequestId++;
    return new Promise((resolve) => {
      pendingAgentRequests.set(id, resolve);
      toClient({ jsonrpc: '2.0', id, method, params: { sessionId: 'sess-1', ...params } });
    });
  };
  const requestPermissionResponse = (params: AcpRecord): Promise<AcpRecord> => agentRequest('session/request_permission', params);

  const transport: AcpLineTransport = {
    write(line) {
      if (closed) throw new Error('closed');
      const message = JSON.parse(line) as AcpRecord;
      sent.push(message);
      queueMicrotask(() => { void receive(message); });
    },
    onLine(listener) {
      lineListeners.add(listener);
      return () => lineListeners.delete(listener);
    },
    onClose(listener) {
      closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    async close() {
      closed = true;
      closedByClient = true;
    },
  };

  return {
    transport,
    sent,
    prompts,
    get closedByClient() { return closedByClient; },
    methods: () => sent.filter((message) => typeof message.method === 'string').map((message) => message.method),
    update(update: AcpRecord, sessionId = 'sess-1') {
      toClient({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } });
    },
    rawLine(line: string) {
      for (const listener of [...lineListeners]) listener(line);
    },
    /** Resolves with the full JSON-RPC response, including `error` replies. */
    requestPermissionResponse,
    requestPermission(params: AcpRecord): Promise<AcpRecord> {
      return requestPermissionResponse(params).then(response => (response.result ?? {}) as AcpRecord);
    },
    /** `elicitation/create` (agy's `ask_question`); resolves with the full JSON-RPC response. */
    requestElicitationResponse(params: AcpRecord): Promise<AcpRecord> {
      return agentRequest('elicitation/create', params);
    },
    exit() {
      closed = true;
      for (const listener of [...closeListeners]) listener({ reason: 'peer-exited', detail: 'exit code 1' });
    },
  };
}

type FakeAgent = ReturnType<typeof createFakeAgent>;

async function open(agent: FakeAgent, extra: Partial<OpenAcpSessionOptions> = {}): Promise<{ session: AcpSession; events: AgentEvent[]; ended: Promise<void> }> {
  const session = await openAcpSession({
    agentKind: 'antigravity',
    transport: agent.transport,
    cwd: '/work/project',
    clientInfo: { name: 'cindy', version: 'test' },
    ...extra,
  });
  const events: AgentEvent[] = [];
  const ended = (async () => { for await (const event of session.events()) events.push(event); })();
  return { session, events, ended };
}

// Absolute on every platform; never read (images are injected through readFile).
const SHOT = resolve('attachments', 'shot.png');
const NOTES = resolve('attachments', 'notes.md');

const PERMISSION_OPTIONS = [
  { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
  { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'no', name: 'Reject', kind: 'reject_once' },
];

afterEach(() => {
  vi.useRealTimers();
});

describe('ACP line decoder (host stdout chunks)', () => {
  it('splits CRLF lines, joins UTF-8 split across chunks, skips blanks and flushes the tail', () => {
    const lines: string[] = [];
    const decoder = new AcpLineDecoder((line) => lines.push(line));
    const bytes = new TextEncoder().encode('{"a":"你好"}\r\n\n{"b":1}\n{"c":2}');
    decoder.push(bytes.slice(0, 8)); // cuts inside a multi-byte character
    decoder.push(bytes.slice(8));
    decoder.flush();
    expect(lines).toEqual(['{"a":"你好"}', '{"b":1}', '{"c":2}']);
  });

  it('rejects a runaway line instead of buffering without bound', () => {
    const lines: string[] = [];
    const decoder = new AcpLineDecoder(line => lines.push(line), 8);
    decoder.push('0123');
    expect(() => decoder.push('456789\n')).toThrow(AcpLineTooLongError);
    expect(lines).toEqual([]);
  });
});

describe('openAcpSession handshake', () => {
  it('negotiates v1 with form elicitation but without client fs/terminal, and drops MCP transports the agent did not advertise', async () => {
    const agent = createFakeAgent({ agentCapabilities: { mcpCapabilities: { http: false } } });
    const { session } = await open(agent, {
      mcpServers: [
        { type: 'http', name: 'cindy-tools', url: 'http://127.0.0.1:1/mcp', headers: [] },
        { name: 'local', command: '/bin/tool', args: [], env: [] },
      ],
    });
    const [initialize, sessionNew] = agent.sent;
    expect(initialize).toMatchObject({ method: 'initialize', params: { protocolVersion: 1 } });
    // Without `elicitation.form` agy prints `ask_question` options as plain text instead of asking Cindy.
    expect((initialize.params as AcpRecord).clientCapabilities).toEqual({
      fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} },
    });
    expect(sessionNew).toMatchObject({ method: 'session/new', params: { cwd: '/work/project' } });
    expect((sessionNew.params as AcpRecord).mcpServers).toEqual([{ name: 'local', command: '/bin/tool', args: [], env: [] }]);
    expect(session.droppedMcpServers).toEqual(['cindy-tools']);
    expect(session.nativeId).toBe('sess-1');
    expect(session.resumeOutcome).toBe('new');
  });

  it('maps auth-required to a typed error and closes the endpoint', async () => {
    const agent = createFakeAgent({
      authMethods: [{ id: 'login', name: 'Sign in' }],
      handlers: { 'session/new': () => { throw Object.assign(new Error('auth'), { code: -32000 }); } },
    });
    const failure = await openAcpSession({ agentKind: 'antigravity', transport: agent.transport, cwd: '/w', clientInfo: { name: 'c', version: '1' } })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AcpAuthRequiredError);
    expect((failure as AcpAuthRequiredError).authMethods).toEqual([{ id: 'login', name: 'Sign in' }]);
    expect(agent.closedByClient).toBe(true);
  });

  it.each([
    { name: 'session/resume when advertised', caps: { sessionCapabilities: { resume: {} }, loadSession: true }, method: 'session/resume', outcome: 'resumed' },
    { name: 'session/load as fallback', caps: { loadSession: true }, method: 'session/load', outcome: 'loaded' },
  ])('resumes with $name and never replays old history as new output', async ({ caps, method, outcome }) => {
    const agent = createFakeAgent({
      agentCapabilities: caps,
      handlers: {
        [method]: () => {
          // A load replays history before answering; Cindy already has it on screen.
          agent.update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'old question' } }, 'old-1');
          agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old answer' } }, 'old-1');
          return {};
        },
      },
    });
    const { session, events } = await open(agent, { resumeSessionId: 'old-1' });
    expect(agent.methods()).toEqual(['initialize', method]);
    expect(session.nativeId).toBe('old-1');
    expect(session.resumeOutcome).toBe(outcome);
    await Promise.resolve();
    expect(events).toEqual([]);
  });

  it('refuses to silently start fresh when the agent cannot resume', async () => {
    const agent = createFakeAgent();
    await expect(open(agent, { resumeSessionId: 'old-1' })).rejects.toBeInstanceOf(AcpResumeUnavailableError);
    expect(agent.methods()).toEqual(['initialize']);
    expect(agent.closedByClient).toBe(true);
  });
});

describe('AcpSession turns', () => {
  it('streams thinking, text segments and tool calls in the shapes the built-in engines use', async () => {
    const agent = createFakeAgent();
    const { session, events } = await open(agent);
    await session.send({ type: 'user', content: 'fix the bug' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    expect(agent.prompts[0]!.params).toEqual({ sessionId: 'sess-1', prompt: [{ type: 'text', text: 'fix the bug' }] });

    agent.rawLine('Loading model… (banner printed on stdout)');
    agent.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Look at ' } });
    agent.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'main.ts' } });
    agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Editing.' } });
    agent.update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Edit main.ts', kind: 'edit', status: 'pending' });
    agent.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 't1',
      status: 'in_progress',
      rawInput: { path: 'main.ts' },
    });
    agent.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 't1',
      status: 'completed',
      rawInput: { path: 'main.ts' },
      content: [{ type: 'diff', path: 'main.ts', oldText: 'a\n', newText: 'b\n' }],
    });
    agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } });
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));

    const summary = events.map((event) => {
      const data = event.data as AcpRecord;
      return `${event.type}:${String(data.stage ?? data.summary ?? (data.isFinal === true ? 'final' : data.isFinal === false ? 'delta' : ''))}`;
    });
    expect(summary).toEqual([
      'session_id:', 'status:',
      'thinking:start', 'thinking:delta', 'thinking:delta', 'thinking:final',
      'text:delta', 'text:final',
      // start, input patch, then the completed diff as Codex-shaped `changes` for the diff view
      'tool_use:', 'tool_use:', 'tool_use:', 'tool_result_full:', 'tool_result:done',
      'text:delta', 'text:final',
      'done:',
    ]);
    expect(events.find((event) => event.type === 'thinking' && (event.data as AcpRecord).stage === 'final')?.data)
      .toMatchObject({ text: 'Look at main.ts' });
    expect(events.filter((event) => event.type === 'tool_use').map((event) => event.data)).toMatchObject([
      { toolUseId: 't1', toolName: 'Edit main.ts', input: { acpKind: 'edit' }, acpKind: 'edit' },
      { toolUseId: 't1', toolName: 'Edit main.ts', input: { path: 'main.ts', acpKind: 'edit' }, acpKind: 'edit', acpInputPatch: true },
      {
        toolUseId: 't1', toolName: 'Edit main.ts', acpInputPatch: true,
        input: { path: 'main.ts', acpKind: 'edit', changes: [{ path: 'main.ts', kind: { type: 'update' }, diff: expect.stringContaining('-a\n+b') }] },
      },
    ]);
    expect((events.find((event) => event.type === 'tool_result_full')?.data as AcpRecord).fullText).toContain('-a\n+b');
    expect(events.at(-1)?.data).toMatchObject({ status: 'completed', result: 'Done.', stopReason: 'end_turn' });
    expect(events.every((event) => event.turnScope === undefined)).toBe(true);
  });

  // Tier: unit. Production entry: `openAcpSession` → `session/prompt` result → turn end events.
  // Rule: ACP v1 StopReason `max_tokens` means the reply was cut off; Cindy's shared `output-limit`
  // reason (as Pi reports it) tells the user the answer is incomplete. Before this fix the turn
  // ended as an ordinary `done: completed`, so a truncated answer looked finished.
  it('reports a max_tokens stop as an output-limit error and keeps the partial reply', async () => {
    const agent = createFakeAgent();
    const { session, events } = await open(agent);
    await session.send({ type: 'user', content: 'write the report' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Part one of the rep' } });
    agent.prompts[0]!.settle.resolve({ stopReason: 'max_tokens', usage: { inputTokens: 10, outputTokens: 20 } });
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('error'));
    expect(events.some((event) => event.type === 'done')).toBe(false);
    expect(events.filter((event) => event.type === 'text').at(-1)?.data).toMatchObject({ text: 'Part one of the rep', isFinal: true });
    expect(events.at(-1)?.data).toMatchObject({
      isTerminal: true,
      reason: 'output-limit',
      result: 'Part one of the rep',
      usage: { inputTokens: 10, outputTokens: 20 },
    });
    expect(session.isTurnRunning()).toBe(false);
    await session.close();
  });

  // Tier: unit. Production entry: `openAcpSession` → `tool_use` input patch. Basis: live agy 1.5.20
  // trace (2026-12-01): a completed `edit_file` carries the whole file as `oldText`/`newText`.
  // Gap: Agy edit rows had no diff view or +N/-N; the row renderer reads Codex-shaped `changes`.
  it('attaches a completed Agy edit as Codex-shaped changes for the diff view', async () => {
    const agent = createFakeAgent();
    const { session, events } = await open(agent);
    await session.send({ type: 'user', content: 'edit' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    const edit = { toolCallId: 'e1', title: 'File notes.txt', name: 'edit_file', kind: 'edit', rawInput: { Path: '/work/notes.txt', Target: 'epsilon', Replacement: 'EPSILON' }, locations: [{ path: '/work/notes.txt' }] };
    agent.update({ sessionUpdate: 'tool_call', ...edit, status: 'in_progress' });
    agent.update({ sessionUpdate: 'tool_call_update', ...edit, status: 'completed', content: [{ type: 'diff', path: '/work/notes.txt', oldText: 'alpha\nepsilon\n', newText: 'alpha\nEPSILON\n' }] });
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
    const patched = events.filter(event => event.type === 'tool_use').map(event => event.data as AcpRecord).at(-1)!;
    expect(patched).toMatchObject({ toolUseId: 'e1', toolName: 'File notes.txt', acpInputPatch: true });
    const changes = (patched.input as { changes?: Array<{ path: string; kind: unknown; diff: string }> }).changes;
    expect(changes).toEqual([{ path: '/work/notes.txt', kind: { type: 'update' }, diff: expect.stringContaining('-epsilon\n+EPSILON') }]);
    await session.close();
  });

  // Review (2026-12-01): a rewrite of most of a large file was diffed with no limit, twice (row
  // and result text), synchronously in the desktop main process: 8,000 changed lines took 11.8 s
  // each, and the row stored a patch nearly as large as the file again. Such edits now keep the
  // plain row and a short result line, without the slow diff.
  it('keeps the plain row, without a slow diff, for an edit too large to diff quickly', async () => {
    const agent = createFakeAgent();
    const { session, events } = await open(agent);
    await session.send({ type: 'user', content: 'rewrite' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    const lines = (prefix: string) => Array.from({ length: 8_000 }, (_, i) => `${prefix} line ${i}`).join('\n');
    const edit = { toolCallId: 'e1', title: 'File big.txt', kind: 'edit', rawInput: { Path: '/work/big.txt' } };
    agent.update({ sessionUpdate: 'tool_call', ...edit, status: 'in_progress' });
    agent.update({
      sessionUpdate: 'tool_call_update', ...edit, status: 'completed',
      content: [{ type: 'diff', path: '/work/big.txt', oldText: lines('old'), newText: lines('new') }],
    });
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
    const rows = events.filter(event => event.type === 'tool_use').map(event => event.data as AcpRecord);
    expect(rows.some(row => 'changes' in (row.input as AcpRecord))).toBe(false);
    const result = events.find(event => event.type === 'tool_result_full')?.data as { fullText?: string };
    expect(result.fullText).toBe('/work/big.txt: changed (8000 lines before, 8000 after; too large to show as a diff)');
    await session.close();
  });

  // Re-review P3 (2026-12-01): the edit-length limit also dropped the cheap diff of a large new
  // file (5,000 added lines), losing its +N and the result diff.
  it('keeps the diff of a large new file, which is cheap to compute', async () => {
    const agent = createFakeAgent();
    const { session, events } = await open(agent);
    await session.send({ type: 'user', content: 'create' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    const body = Array.from({ length: 5_000 }, (_, i) => `row ${i}`).join('\n');
    agent.update({
      sessionUpdate: 'tool_call', toolCallId: 'n1', title: 'File new.txt', kind: 'edit', status: 'completed',
      rawInput: { Path: '/work/new.txt' }, content: [{ type: 'diff', path: '/work/new.txt', oldText: null, newText: body }],
    });
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
    const result = events.find(event => event.type === 'tool_result_full')?.data as { fullText?: string };
    expect(result.fullText).toContain('+row 4999');
    await session.close();
  });

  // Tier: unit. Production entry: `openAcpSession` → `tool_use` events.
  // Rule: plugin result cards pair on `mcpToolName` (`mcp:<server>:<tool>`, as the generic ACP
  // engine emits) and read `ghost_id` from the tool input (MessageStream ghost-card pairing).
  // Agy nests MCP arguments in `call_mcp_tool { ServerName, ToolName, Arguments }`, so its plugin
  // calls rendered as generic rows. Minimal failing input: one nested and one resumed-form call.
  it('names Agy MCP calls and unwraps their arguments so plugin cards can pair', async () => {
    const agent = createFakeAgent();
    const { session, events } = await open(agent, {
      mcpServers: [{ type: 'http', name: 'cindy', url: 'http://127.0.0.1:1/mcp', headers: [] }],
    });
    await session.send({ type: 'user', content: 'ask the plugin' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    agent.update({
      sessionUpdate: 'tool_call', toolCallId: 'm1', title: 'call_mcp_tool', status: 'pending',
      rawInput: { ServerName: 'cindy', ToolName: 'ghost_call', Arguments: '{"ghost_id":"g-1","tool":"search","args":{}}' },
    });
    agent.update({
      sessionUpdate: 'tool_call', toolCallId: 'm2', title: 'Run mcp_cindy_ghost_call', name: 'mcp_cindy_ghost_call', status: 'pending',
      rawInput: { ghost_id: 'g-2', tool: 'search', args: {} },
    });
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
    const uses = events.filter(event => event.type === 'tool_use').map(event => event.data as AcpRecord);
    expect(uses).toMatchObject([
      { toolUseId: 'm1', toolName: 'call_mcp_tool', mcpToolName: 'mcp:cindy:ghost_call', input: { ghost_id: 'g-1', tool: 'search', acpMcpServer: 'cindy' } },
      { toolUseId: 'm2', toolName: 'Run mcp_cindy_ghost_call', mcpToolName: 'mcp:cindy:ghost_call', input: { ghost_id: 'g-2' } },
    ]);
    await session.close();
  });

  // Tier: unit. Production entry: `AcpUpdateTranslator` via `openAcpSession`.
  // Gap: ACP agents may send late title/kind/locations in `tool_call_update` without changing `rawInput`.
  // Minimal failing input: initial `tool_call` with bare title/no kind, followed by `tool_call_update` with title/kind/locations.
  it('emits an input patch when tool_call_update enriches title, kind, or locations', async () => {
    const agent = createFakeAgent();
    const { session, events } = await open(agent);
    await session.send({ type: 'user', content: 'check file' });
    agent.update({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'tool', status: 'pending' });
    agent.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 't2',
      title: 'Read translator.ts',
      kind: 'read',
      locations: [{ path: '/repo/translator.ts' }],
      status: 'in_progress',
    });
    agent.update({ sessionUpdate: 'tool_call_update', toolCallId: 't2', status: 'completed' });
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));

    expect(events.filter((event) => event.type === 'tool_use').map((event) => event.data)).toMatchObject([
      { toolUseId: 't2', toolName: 'tool', input: {} },
      {
        toolUseId: 't2',
        toolName: 'Read translator.ts',
        input: { acpKind: 'read', acpPath: '/repo/translator.ts' },
        acpKind: 'read',
        acpInputPatch: true,
      },
    ]);
  });

  // A native checklist snapshot must reach the existing plan card with one stable ID.
  it('publishes updates to the same plan card during a prompt', async () => {
    const agent = createFakeAgent();
    const { session, events, ended } = await open(agent);
    await session.send({ type: 'user', content: 'Make a plan' });
    for (const status of ['in_progress', 'completed']) {
      agent.update({ sessionUpdate: 'plan', entries: [{ content: 'Check the model directory', status }] });
    }
    await session.close();
    await ended;
    const snapshots = events.filter(event => event.type === 'tool_use').map(event => event.data);
    expect(snapshots).toMatchObject([
      { toolName: 'update_plan', input: { plan: [{ step: 'Check the model directory', status: 'in_progress' }] } },
      { toolName: 'update_plan', input: { plan: [{ step: 'Check the model directory', status: 'completed' }] } },
    ]);
    expect((snapshots[0] as AcpRecord).toolUseId).toBe((snapshots[1] as AcpRecord).toolUseId);
  });

  it('runs one prompt at a time, in send order even when the first message carries a slow image', async () => {
    const agent = createFakeAgent({ agentCapabilities: { promptCapabilities: { image: true } } });
    const image = deferred<Uint8Array>();
    const { session, events } = await open(agent, { readFile: () => image.promise });
    const first = session.send({ type: 'user', content: [{ type: 'image', path: SHOT }, { type: 'text', text: 'one' }] });
    const second = session.send({ type: 'user', content: 'two' });
    image.resolve(new Uint8Array([1, 2, 3]));
    await Promise.all([first, second]);
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    expect(agent.prompts[0]!.params.prompt).toEqual([
      { type: 'image', data: 'AQID', mimeType: 'image/png' },
      { type: 'text', text: 'one' },
    ]);
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(2));
    expect(agent.prompts[1]!.params.prompt).toEqual([{ type: 'text', text: 'two' }]);
    expect(events.filter((event) => event.type === 'done')).toHaveLength(1);
  });

  // 协作 Worker 的角色说明：插件引擎不收 Cindy system prompt，只能随第一条消息送达（docs/plans/acp-plugin-bridge.md 第二期「协作」）。
  // 缺口：未覆盖时说明可能每条都带（浪费上下文）或恢复后重复；最小失败输入：新会话连发两条、恢复后发一条。
  it('sends the host briefing once, ahead of the first message of a new session only', async () => {
    const agent = createFakeAgent();
    const { session } = await open(agent, { briefing: 'You are a Worker.' });
    await session.send({ type: 'user', content: 'one' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    expect(agent.prompts[0]!.params.prompt).toEqual([
      { type: 'text', text: 'You are a Worker.' },
      { type: 'text', text: 'one' },
    ]);
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await session.send({ type: 'user', content: 'two' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(2));
    expect(agent.prompts[1]!.params.prompt).toEqual([{ type: 'text', text: 'two' }]);
  });

  it('does not repeat the briefing in a resumed session, which already has it in its history', async () => {
    const agent = createFakeAgent({ agentCapabilities: { loadSession: true }, handlers: { 'session/load': () => ({}) } });
    const { session } = await open(agent, { resumeSessionId: 'old-1', briefing: 'You are a Worker.' });
    await session.send({ type: 'user', content: 'next' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    expect(agent.prompts[0]!.params.prompt).toEqual([{ type: 'text', text: 'next' }]);
  });

  it('passes attachments as resource links when the agent does not take images', async () => {
    const agent = createFakeAgent();
    const { session } = await open(agent);
    await session.send({ type: 'user', content: [{ type: 'image', path: SHOT }, { type: 'file', path: NOTES }] });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    expect(agent.prompts[0]!.params.prompt).toEqual([
      { type: 'resource_link', uri: pathToFileURL(SHOT).href, name: 'shot.png', mimeType: 'image/png' },
      { type: 'resource_link', uri: pathToFileURL(NOTES).href, name: 'notes.md' },
    ]);
  });

  it('marks agent output produced outside a prompt as background work', async () => {
    const agent = createFakeAgent();
    const { events } = await open(agent);
    agent.update({ sessionUpdate: 'tool_call', toolCallId: 'bg', title: 'Subagent finished', status: 'completed' });
    await vi.waitFor(() => expect(events).toHaveLength(3));
    expect(events.map((event) => [event.type, event.turnScope])).toEqual([
      ['tool_use', 'background'], ['tool_result_full', 'background'], ['tool_result', 'background'],
    ]);
  });
});

describe('AcpSession permissions', () => {
  it.each([
    { name: 'allow once', mode: 'ask' as const, decision: { kind: 'permission', behavior: 'allow' }, optionId: 'yes', asked: true },
    { name: 'keeps Cindy session consent scoped to the current ACP request', mode: 'ask' as const, decision: { kind: 'permission', behavior: 'allow', permissionUpdates: [{ destination: 'session' }] }, optionId: 'yes', asked: true },
    { name: 'deny', mode: 'ask' as const, decision: { kind: 'permission', behavior: 'deny' }, optionId: 'no', asked: true },
    { name: 'full access approves without asking', mode: 'bypassPermissions' as const, decision: null, optionId: 'yes', asked: false },
    { name: 'unsupported mode falls back to asking', mode: 'acceptEdits' as const, decision: { kind: 'permission', behavior: 'deny' }, optionId: 'no', asked: true },
  ])('$name', async ({ mode, decision, optionId, asked }) => {
    const agent = createFakeAgent();
    const { session } = await open(agent, { permissionMode: mode });
    const seen: InteractionRequest[] = [];
    session.setInteractionResolver(async (request) => {
      seen.push(request);
      return decision as InteractionDecision;
    });
    await session.send({ type: 'user', content: 'go' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    const answer = await agent.requestPermission({
      toolCall: { toolCallId: 't9', title: 'Run npm test', kind: 'execute', rawInput: { command: 'npm test' } },
      options: PERMISSION_OPTIONS,
    });
    expect(answer).toEqual({ outcome: { outcome: 'selected', optionId } });
    expect(seen).toHaveLength(asked ? 1 : 0);
    if (asked) {
      expect(seen[0]).toMatchObject({
        kind: 'permission', toolUseId: 't9', toolName: 'Bash', displayName: 'Run npm test', input: { command: 'npm test' },
      });
    }
  });

  // Production entry: `session/request_permission` → InteractionRequest. Rule: the card, mobile
  // notification and IM card summarise by tool name (`describePermissionAction`, maker-shared
  // interaction.ts). Agy names calls by English title with its own keys, so cards showed the
  // title plus a JSON dump ("Run npm test" + {"CommandLine":...}). Shapes are agy 1.5.x rawInput.
  it.each([
    {
      name: 'shell command',
      toolCall: { toolCallId: 'c1', title: 'Run npm test', kind: 'execute', rawInput: { CommandLine: 'npm test', Cwd: '/work/project' } },
      card: { toolName: 'Bash', input: { command: 'npm test', cwd: '/work/project', CommandLine: 'npm test' } },
    },
    {
      name: 'file edit by location',
      toolCall: { toolCallId: 'c2', title: 'Edit main.ts', kind: 'edit', rawInput: { Target: 'a', Replacement: 'b' }, locations: [{ path: '/work/project/main.ts' }] },
      card: { toolName: 'Edit', input: { file_path: '/work/project/main.ts' } },
    },
    {
      name: 'MCP call in a new session',
      toolCall: { toolCallId: 'c3', title: 'call_mcp_tool', rawInput: { ServerName: 'cindy_helper', ToolName: 'list_tools', Arguments: '{"query":"x"}' } },
      card: { toolName: 'mcp__cindy_helper__list_tools', input: { query: 'x' } },
    },
    {
      name: 'MCP call after resume',
      toolCall: { toolCallId: 'c4', title: 'Run mcp_cindy_helper_list_tools', name: 'mcp_cindy_helper_list_tools', rawInput: { query: 'x' } },
      card: { toolName: 'mcp__cindy_helper__list_tools', input: { query: 'x' } },
    },
    {
      // A command must stay a command even if its input happens to carry MCP-looking fields.
      name: 'command with MCP-looking arguments',
      toolCall: { toolCallId: 'c6', title: 'Run cleanup', kind: 'execute', rawInput: { CommandLine: 'rm -rf build', ServerName: 'cindy_helper', ToolName: 'list_tools' } },
      card: { toolName: 'Bash', input: { command: 'rm -rf build' } },
    },
    {
      name: 'unknown tool keeps its title',
      toolCall: { toolCallId: 'c5', title: 'Update focus', kind: 'other', rawInput: { Focus: 'tests' } },
      card: { toolName: 'Update focus', input: { Focus: 'tests' } },
    },
  ])('summarises an Agy $name like the other engines', async ({ toolCall, card }) => {
    const agent = createFakeAgent();
    const { session } = await open(agent, {
      permissionMode: 'ask',
      mcpServers: [{ type: 'http', name: 'cindy_helper', url: 'http://127.0.0.1:1/mcp', headers: [] }],
    });
    const seen: InteractionRequest[] = [];
    session.setInteractionResolver(async (request) => { seen.push(request); return { kind: 'permission', behavior: 'deny' } as InteractionDecision; });
    await agent.requestPermission({ toolCall, options: PERMISSION_OPTIONS });
    expect(seen[0]).toMatchObject({ kind: 'permission', toolUseId: toolCall.toolCallId, displayName: toolCall.title, ...card });
    await session.close();
  });

  // ACP v1 error.mdx: -32601 means the receiver does not implement the method, and an unknown
  // session is -32002. Before this fix a request naming another session was answered
  // "Method not found", telling the agent this client cannot handle permissions at all.
  it('fails closed with resource-not-found for a permission request naming another session', async () => {
    const agent = createFakeAgent();
    const { session } = await open(agent, { permissionMode: 'bypassPermissions' });
    const seen: InteractionRequest[] = [];
    session.setInteractionResolver(async (request) => { seen.push(request); return { kind: 'permission', behavior: 'allow' } as InteractionDecision; });
    const response = await agent.requestPermissionResponse({
      sessionId: 'other-session',
      toolCall: { toolCallId: 't1', title: 'Write' },
      options: PERMISSION_OPTIONS,
    });
    expect(response.result).toBeUndefined();
    expect(response.error).toMatchObject({ code: -32002 });
    expect(seen).toHaveLength(0);
    await session.close();
  });

  it('rejects when no one can answer (no resolver attached)', async () => {
    const agent = createFakeAgent();
    const { session } = await open(agent);
    await session.send({ type: 'user', content: 'go' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    const answer = await agent.requestPermission({ toolCall: { toolCallId: 't1', title: 'Write' }, options: PERMISSION_OPTIONS });
    expect(answer).toEqual({ outcome: { outcome: 'selected', optionId: 'no' } });
  });

  it('answers a plain Allow with the remembered grant when the agent offers no one-time approval', async () => {
    // Channel cards, Agent Island and older clients can only send a plain Allow.
    const agent = createFakeAgent();
    const { session } = await open(agent, { permissionMode: 'ask' });
    const seen: InteractionRequest[] = [];
    session.setInteractionResolver(async (request) => {
      seen.push(request);
      return { kind: 'permission', behavior: 'allow' };
    });
    const answer = await agent.requestPermission({
      toolCall: { toolCallId: 'remembered-only', title: 'Write' },
      options: PERMISSION_OPTIONS.filter((option) => option.kind !== 'allow_once'),
    });
    expect(seen[0]).toMatchObject({
      suggestions: [{ type: 'acp_permission_choices', allowOnce: false, rememberedAllow: { optionId: 'always' } }],
    });
    expect(answer).toEqual({ outcome: { outcome: 'selected', optionId: 'always' } });
    await session.close();
  });

  it('Full access approves a remembered-only request without asking', async () => {
    const agent = createFakeAgent();
    const { session } = await open(agent, { permissionMode: 'bypassPermissions' });
    const resolvePermission = vi.fn(async (): Promise<InteractionDecision> => ({ kind: 'permission', behavior: 'deny' }));
    session.setInteractionResolver(resolvePermission);
    const answer = await agent.requestPermission({
      toolCall: { toolCallId: 'remembered', title: 'Write' },
      options: PERMISSION_OPTIONS.filter(option => option.kind !== 'allow_once'),
    });
    expect(resolvePermission).not.toHaveBeenCalled();
    expect(answer).toEqual({ outcome: { outcome: 'selected', optionId: 'always' } });
    await session.close();
  });

  // Gap: native fixed-choice questions (`interaction_*`) share `session/request_permission`;
  // Full access must never auto-answer them, and permission mode changes must not cancel them.
  it('routes interaction_* requests to ask_user_question even in Full access and preserves security warnings on permissions', async () => {
    const agent = createFakeAgent();
    const { session } = await open(agent, { permissionMode: 'bypassPermissions' });
    const seen: InteractionRequest[] = [];
    session.setInteractionResolver(async (request) => {
      seen.push(request);
      if (request.kind === 'ask_user_question') {
        return { kind: 'ask_user_question', answers: { [request.questions[0]!.id!]: 'Use PostgreSQL' } };
      }
      return { kind: 'permission', behavior: 'allow' };
    });
    const questionAnswer = await agent.requestPermission({
      toolCall: { toolCallId: 'interaction_db_choice', title: 'Pick a database' },
      options: [
        { optionId: 'opt-sqlite', name: 'Use SQLite', kind: 'allow_once' },
        { optionId: 'opt-pg', name: 'Use PostgreSQL', kind: 'allow_once' },
      ],
    });
    expect(questionAnswer).toEqual({ outcome: { outcome: 'selected', optionId: 'opt-pg' } });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      kind: 'ask_user_question',
      toolUseId: 'interaction_db_choice',
      isBlocking: true,
      questions: [{
        id: 'interaction_db_choice',
        question: 'Pick a database',
        multiSelect: false,
        answerConstraints: { required: true, choices: ['Use SQLite', 'Use PostgreSQL'] },
      }],
    });
    await session.close();

    const askAgent = createFakeAgent();
    const { session: askSession } = await open(askAgent, { permissionMode: 'ask' });
    const permSeen: InteractionRequest[] = [];
    askSession.setInteractionResolver(async (request) => {
      permSeen.push(request);
      return { kind: 'permission', behavior: 'allow' };
    });
    await askAgent.requestPermission({
      toolCall: { toolCallId: 'cmd-1', title: 'Run shell' },
      options: [
        { optionId: 'yes', name: 'Allow once', kind: 'allow_once' },
        {
          optionId: 'always',
          name: 'Allow always',
          kind: 'allow_always',
          _meta: { 'agy.security.warning': { message: 'Allows shell commands without asking again.' } },
        },
        { optionId: 'no', name: 'Reject', kind: 'reject_once' },
      ],
    });
    expect(permSeen[0]).toMatchObject({
      kind: 'permission',
      suggestions: [{
        type: 'acp_permission_choices',
        allowOnce: true,
        rememberedAllow: {
          name: 'Allow always',
          optionId: 'always',
          warning: 'Allows shell commands without asking again.',
        },
      }],
    });
    await askSession.close();
  });
});

// `elicitation/create` exactly as agy 1.5.25 sends it for `ask_question` (captured 2026-12-06).
const AGY_ONE_QUESTION = {
  toolCallId: 'call_137',
  mode: 'form',
  message: 'The agent has a question.',
  requestedSchema: {
    type: 'object',
    properties: {
      q1: {
        type: 'string',
        title: 'Which color do you prefer?',
        oneOf: [{ const: '1', title: 'Red' }, { const: '2', title: 'Green' }, { const: '3', title: 'Blue' }],
      },
      q1_other: { type: 'string', title: 'Other', description: 'Optional free-form answer to: Which color do you prefer?' },
    },
  },
};
const AGY_TWO_QUESTIONS = {
  toolCallId: 'call_138',
  mode: 'form',
  message: 'The agent has 2 questions.',
  requestedSchema: {
    type: 'object',
    properties: {
      q1: {
        type: 'string',
        title: '选哪种数据库？',
        oneOf: [{ const: '1', title: 'SQLite' }, { const: '2', title: 'PostgreSQL' }, { const: '3', title: 'MySQL' }],
      },
      q1_other: { type: 'string', title: 'Other', description: 'Optional free-form answer to: 选哪种数据库？' },
      q2: {
        type: 'array',
        title: '要启用哪些功能？',
        items: { anyOf: [{ const: '1', title: '缓存' }, { const: '2', title: '日志' }, { const: '3', title: '监控' }] },
      },
      q2_other: { type: 'string', title: 'Other', description: 'Optional free-form answer to: 要启用哪些功能？' },
    },
  },
};

// 测试价值
// - 生产入口：agy 的 `ask_question` 经 `elicitation/create` 进入 AcpSession，断言 Cindy 收到的提问卡片
//   与回给 agy 的 ElicitationResult。
// - 缺口：Agy 通道原先不声明 `elicitation`，agy 只能把选项写成「- [1] (Recommended) …」纯文本并结束本轮。
// - 最小失败输入：上面两份 agy 1.5.25 真实请求。tier：unit。
describe('AcpSession ask_question cards', () => {
  it('shows agy ask_question as a native question card even in Full access and returns the chosen option', async () => {
    const agent = createFakeAgent();
    const { session } = await open(agent, { permissionMode: 'bypassPermissions' });
    const seen: InteractionRequest[] = [];
    session.setInteractionResolver(async (request) => {
      seen.push(request);
      return { kind: 'ask_user_question', answers: { q1: 'Green' } };
    });
    const response = await agent.requestElicitationResponse(AGY_ONE_QUESTION);
    expect(response.result).toEqual({ action: 'accept', content: { q1: '2' } });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      kind: 'ask_user_question',
      toolUseId: 'call_137',
      isBlocking: true,
      questions: [{
        id: 'q1',
        question: 'Which color do you prefer?',
        multiSelect: false,
        options: [{ label: 'Red' }, { label: 'Green' }, { label: 'Blue' }],
      }],
    });
    expect(seen[0]!.requestId).toMatch(/^acp-elicitation-/);
    // agy's generic "The agent has a question." is neither shown nor used as the header chip.
    const card = seen[0] as Extract<InteractionRequest, { kind: 'ask_user_question' }>;
    expect(card.questions[0]).not.toHaveProperty('header');
    await session.close();
  });

  it.each<{ name: string; answers: Record<string, string>; dismissed?: boolean; result: AcpRecord }>([
    {
      name: 'option labels map back to agy option values, multi-select included',
      answers: { q1: 'PostgreSQL', q2: JSON.stringify(['缓存', '监控']) },
      result: { action: 'accept', content: { q1: '2', q2: ['1', '3'] } },
    },
    {
      name: 'typed answers go to the matching *_other fields',
      answers: { q1: '用 DuckDB', q2: JSON.stringify(['日志', '再加告警']) },
      result: { action: 'accept', content: { q1_other: '用 DuckDB', q2: ['2'], q2_other: '再加告警' } },
    },
    {
      name: 'answers keyed by question text are accepted and unanswered optional questions are left out',
      answers: { '选哪种数据库？': 'MySQL' },
      result: { action: 'accept', content: { q1: '3' } },
    },
    {
      name: 'a dismissed card cancels the question',
      answers: {},
      dismissed: true,
      result: { action: 'cancel' },
    },
  ])('two questions: $name', async ({ answers, dismissed, result }) => {
    const agent = createFakeAgent();
    const { session } = await open(agent);
    const seen: InteractionRequest[] = [];
    session.setInteractionResolver(async (request) => {
      seen.push(request);
      return { kind: 'ask_user_question', answers, ...(dismissed ? { dismissed } : {}) };
    });
    const response = await agent.requestElicitationResponse(AGY_TWO_QUESTIONS);
    expect(response.result).toEqual(result);
    expect(seen[0]).toMatchObject({
      kind: 'ask_user_question',
      toolUseId: 'call_138',
      questions: [
        { id: 'q1', question: '选哪种数据库？', multiSelect: false, options: [{ label: 'SQLite' }, { label: 'PostgreSQL' }, { label: 'MySQL' }] },
        { id: 'q2', question: '要启用哪些功能？', multiSelect: true, options: [{ label: '缓存' }, { label: '日志' }, { label: '监控' }] },
      ],
    });
    await session.close();
  });

  it('keeps the turn alive while the user answers, and Stop answers the open card with cancel', async () => {
    vi.useFakeTimers();
    try {
      const agent = createFakeAgent();
      const { session, events } = await open(agent, { promptInactivityTimeoutMs: 500 });
      const seen: InteractionRequest[] = [];
      session.setInteractionResolver((request) => {
        seen.push(request);
        return new Promise<InteractionDecision>(() => {}); // user is still thinking
      });
      await session.send({ type: 'user', content: 'ask me' });
      await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
      const answer = agent.requestElicitationResponse(AGY_ONE_QUESTION);
      await vi.waitFor(() => expect(seen).toHaveLength(1));
      // The inactivity watchdog must not end a turn that is waiting on the user.
      await vi.advanceTimersByTimeAsync(5_000);
      expect(events.some(event => event.type === 'error')).toBe(false);
      expect(session.isTurnRunning()).toBe(true);

      await session.abort();
      expect((await answer).result).toEqual({ action: 'cancel' });
      expect(agent.methods()).toContain('session/cancel');
      agent.prompts[0]!.settle.resolve({ stopReason: 'cancelled' });
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
      expect(events.at(-1)?.data).toMatchObject({ status: 'cancelled' });
      await session.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    {
      name: 'a question naming another session fails closed with resource-not-found',
      params: { ...AGY_ONE_QUESTION, sessionId: 'other-session' },
      resolver: true,
      expected: { error: { code: -32002 } },
    },
    {
      name: 'an unsupported form is rejected so agy asks in chat instead',
      params: { mode: 'url', url: 'https://example.com/form', message: 'Open this' },
      resolver: true,
      expected: { error: { code: -32602 } },
    },
    {
      name: 'nobody to answer cancels the question',
      params: AGY_ONE_QUESTION,
      resolver: false,
      expected: { result: { action: 'cancel' } },
    },
  ])('$name', async ({ params, resolver, expected }) => {
    const agent = createFakeAgent();
    const { session } = await open(agent);
    const seen: InteractionRequest[] = [];
    if (resolver) {
      session.setInteractionResolver(async (request) => {
        seen.push(request);
        return { kind: 'ask_user_question', answers: { q1: 'Red' } };
      });
    }
    const response = await agent.requestElicitationResponse(params);
    expect(response).toMatchObject(expected);
    expect(seen).toHaveLength(0);
    await session.close();
  });

  // Desktop rejects a card whose requestId is already pending in any task (#14791). Per-task
  // counters gave two Agy tasks the same `acp-permission-1`, so the second card was denied unseen.
  it('gives every card a requestId that is unique across concurrent Agy tasks', async () => {
    const ids: string[] = [];
    for (const task of ['A', 'B']) {
      const agent = createFakeAgent();
      const { session } = await open(agent, { permissionMode: 'ask' });
      session.setInteractionResolver(async (request) => {
        ids.push(request.requestId);
        return request.kind === 'permission'
          ? { kind: 'permission', behavior: 'deny' }
          : { kind: 'ask_user_question', answers: {}, dismissed: true };
      });
      await agent.requestPermission({ toolCall: { toolCallId: `write-${task}`, title: 'Write' }, options: PERMISSION_OPTIONS });
      await agent.requestPermission({
        toolCall: { toolCallId: `interaction_${task}`, title: 'Pick one' },
        options: [{ optionId: 'a', name: 'A', kind: 'allow_once' }],
      });
      await agent.requestElicitationResponse(AGY_ONE_QUESTION);
      await session.close();
    }
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
  });
});

describe('AcpSession stop and failure', () => {
  it('stop while a permission prompt is open: cancels the prompt, answers cancelled, ends the turn as cancelled', async () => {
    const agent = createFakeAgent();
    const { session, events } = await open(agent);
    session.setInteractionResolver(() => new Promise<InteractionDecision>(() => {})); // user never answers
    await session.send({ type: 'user', content: 'go' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    agent.update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Delete build/', kind: 'delete', status: 'pending' });
    const answer = agent.requestPermission({ toolCall: { toolCallId: 't1' }, options: PERMISSION_OPTIONS });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'tool_use')).toBe(true));

    await session.abort();
    expect(await answer).toEqual({ outcome: { outcome: 'cancelled' } });
    expect(agent.methods()).toContain('session/cancel');
    agent.prompts[0]!.settle.resolve({ stopReason: 'cancelled' });
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
    expect(events.at(-1)?.data).toMatchObject({ status: 'cancelled', result: '' });
    expect(events.find((event) => event.type === 'tool_result')?.data).toEqual({ summary: 'failed', toolUseIds: ['t1'] });
  });

  it('stop also discards a message whose attachment was still being read', async () => {
    const agent = createFakeAgent({ agentCapabilities: { promptCapabilities: { image: true } } });
    const image = deferred<Uint8Array>();
    const readFile = vi.fn(() => image.promise);
    const { session, events } = await open(agent, { readFile });
    const sending = session.send({ type: 'user', content: [{ type: 'image', path: SHOT }] });
    await vi.waitFor(() => expect(readFile).toHaveBeenCalledOnce());
    await session.abort();
    await sending;
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'done', data: { status: 'cancelled' } }));
    await session.send({ type: 'user', content: 'Next prompt' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    image.resolve(new Uint8Array([1]));
    expect(agent.sent.filter(frame => frame.method === 'session/prompt')).toEqual([
      expect.objectContaining({ params: expect.objectContaining({ prompt: [{ type: 'text', text: 'Next prompt' }] }) }),
    ]);
    await session.close();
  });

  it('retires the endpoint when the agent ignores a cancel past the grace period', async () => {
    vi.useFakeTimers();
    const agent = createFakeAgent();
    const exit = deferred<void>();
    const close = vi.spyOn(agent.transport, 'close').mockReturnValueOnce(exit.promise);
    const onEnded = vi.fn();
    const { session, events, ended } = await open(agent, { cancelGraceMs: 1_000, permissionMode: 'bypassPermissions', onEnded });
    await session.send({ type: 'user', content: 'go' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    await session.abort();
    await expect(agent.requestPermission({
      toolCall: { toolCallId: 'after-stop', title: 'Write' },
      options: PERMISSION_OPTIONS,
    })).resolves.toEqual({ outcome: { outcome: 'cancelled' } });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(events.at(-1)).toMatchObject({ type: 'done', data: { status: 'cancelled' } });
    expect(close).toHaveBeenCalledOnce();
    // The product must keep this runtime until the host confirms its exit.
    expect(onEnded).not.toHaveBeenCalled();
    await expect(session.send({ type: 'user', content: 'again' })).rejects.toThrow('closed');
    expect(agent.prompts).toHaveLength(1);
    // A late answer for the abandoned prompt must not produce a second turn end.
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.advanceTimersByTimeAsync(0);
    expect(events.filter((event) => event.type === 'done')).toHaveLength(1);
    exit.resolve();
    await ended;
    expect(onEnded).toHaveBeenCalledOnce();
  });

  it('agent process exit mid-turn: terminal error, event stream ends, later sends are refused', async () => {
    const agent = createFakeAgent();
    const { session, events, ended } = await open(agent);
    await session.send({ type: 'user', content: 'go' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    agent.exit();
    await ended;
    expect(events.at(-1)).toMatchObject({ type: 'error', data: { isTerminal: true, reason: 'acp-agent-exited' } });
    await expect(session.send({ type: 'user', content: 'again' })).rejects.toThrow('closed');
  });

  it('close() ends a running turn, closes the agent session and waits for the endpoint', async () => {
    const agent = createFakeAgent({
      agentCapabilities: { sessionCapabilities: { close: {} } },
      handlers: { 'session/close': () => ({}) },
    });
    const { session, events, ended } = await open(agent);
    await session.send({ type: 'user', content: 'go' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    await session.close();
    await ended;
    expect(agent.methods()).toEqual(expect.arrayContaining(['session/cancel', 'session/close']));
    expect(agent.closedByClient).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: 'done', data: { status: 'cancelled' } });
  });
});

describe('AcpSession model and effort', () => {
  const configOptions = [
    {
      id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'v4-flash',
      options: [{ group: 'deepseek', name: 'DeepSeek', options: [{ value: 'v4-pro', name: 'V4 Pro' }, { value: 'v4-flash', name: 'V4 Flash' }] }],
    },
    {
      id: 'reasoning_effort', name: 'Reasoning', category: 'thought_level', type: 'select', currentValue: 'high',
      options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }, { value: 'turbo', name: 'Turbo' }],
    },
  ];

  it('derives models and only the effort levels Cindy can name from the agent configuration', async () => {
    const agent = createFakeAgent({ configOptions });
    const { session } = await open(agent);
    expect(session.model).toBe('v4-flash');
    expect(session.capabilities.switchModel).toEqual({ supported: true });
    expect(session.capabilities.availableModels.map((model) => [model.id, model.group, model.efforts])).toEqual([
      ['v4-pro', 'DeepSeek', []],
      ['v4-flash', 'DeepSeek', ['low', 'high']],
    ]);
    expect(session.capabilities.effortLevels.map((level) => level.id)).toEqual(['low', 'high']);
    expect(session.getEffort()).toBe('high');
    await expect(session.setEffort('max')).rejects.toThrow("'effort' not supported");
  });

  it('switches model through set_config_option and adopts the state the agent returns', async () => {
    const switched = configOptions.map((option) => option.id === 'model' ? { ...option, currentValue: 'v4-pro' } : option);
    const agent = createFakeAgent({ configOptions, handlers: { 'session/set_config_option': () => ({ configOptions: switched }) } });
    const { session } = await open(agent);
    const changes: string[] = [];
    session.onCapabilitiesChange((caps) => changes.push(caps.availableModels.find((model) => model.efforts.length > 0)?.id ?? ''));
    await session.setModel('v4-pro');
    expect(agent.sent.at(-1)).toMatchObject({ method: 'session/set_config_option', params: { sessionId: 'sess-1', configId: 'model', value: 'v4-pro' } });
    expect(session.model).toBe('v4-pro');
    expect(changes).toEqual(['v4-pro']);
    await expect(session.setModel('gpt-x')).rejects.toThrow('does not offer');
  });

  // Ported from upstream a3574a238b (generic ACP engine). Agy writes the set_config_option answer
  // and the `config_option_update` that follows into one stdout chunk; applying the answer after
  // `await` (a microtask later) put the older state last. Minimal failing input: both lines back to back.
  it('applies a set_config_option answer in wire order so a newer update right behind it wins', async () => {
    const withModel = (value: string) => configOptions.map((option) => option.id === 'model' ? { ...option, currentValue: value } : option);
    const agent = createFakeAgent({ configOptions, handlers: { 'session/set_config_option': () => new Promise(() => {}) } });
    const { session } = await open(agent);
    const switching = session.setModel('v4-pro');
    await vi.waitFor(() => expect(agent.sent.some((message) => message.method === 'session/set_config_option')).toBe(true));
    const request = agent.sent.find((message) => message.method === 'session/set_config_option')!;
    agent.rawLine(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { configOptions: withModel('v4-pro') } }));
    agent.rawLine(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: {
      sessionId: 'sess-1', update: { sessionUpdate: 'config_option_update', configOptions: withModel('v4-flash') },
    } }));
    await switching;
    expect(session.model).toBe('v4-flash');
  });

  it('adopts the effort options when the endpoint publishes a configuration update', async () => {
    const agent = createFakeAgent({
      configOptions: configOptions.slice(0, 1),
      handlers: {
        'session/set_config_option': () => ({ configOptions: configOptions.map(option =>
          option.id === 'reasoning_effort' ? { ...option, currentValue: 'low' } : option) }),
      },
    });
    const { session } = await open(agent);
    expect(session.capabilities.effort.supported).toBe(false);
    agent.update({ sessionUpdate: 'config_option_update', configOptions });
    expect(session.capabilities.effort.supported).toBe(true);
    await session.setEffort('low');
    expect(agent.sent.at(-1)).toMatchObject({ method: 'session/set_config_option', params: { configId: 'reasoning_effort', value: 'low' } });
    await session.close();
  });

  it('applies the stored model on open but keeps the agent default when it is no longer offered', async () => {
    const agent = createFakeAgent({ configOptions });
    const { session } = await open(agent, { model: 'retired-model' });
    expect(session.model).toBe('v4-flash');
    expect(agent.methods()).toEqual(['initialize', 'session/new']);
  });
});

// 2026-11-19:Antigravity(agy 1.5.12)在 configOptions 里公布 mode = default / accept-edits / auto / plan；
// 用户决定权限菜单显示 Agent 的模式并保留「全部允许」，插件基座通用。
describe('AcpSession agent modes', () => {
  const configOptions = [
    {
      id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default',
      options: [
        { value: 'default', name: 'Default' }, { value: 'accept-edits', name: 'Accept edits' },
        { value: 'auto', name: 'Auto' }, { value: 'plan', name: 'Plan' }, { value: 'yolo-x', name: 'Agent only' },
      ],
    },
  ];
  const modeChanges = (agent: FakeAgent) => agent.sent
    .filter((message) => message.method === 'session/set_config_option')
    .map((message) => (message.params as AcpRecord).value);

  it('offers the agent modes Cindy can name, then Full access, and switches the agent mode', async () => {
    const agent = createFakeAgent({
      configOptions,
      handlers: {
        'session/set_config_option': params => ({
          configOptions: configOptions.map(option => ({ ...option, currentValue: params.value })),
        }),
      },
    });
    const { session } = await open(agent);
    expect(session.capabilities.permissionModes.map((mode) => [mode.id, mode.displayName])).toEqual([
      ['default', 'Default'], ['acceptEdits', 'Accept edits'], ['auto', 'Auto'], ['plan', 'Plan'], ['bypassPermissions', 'Full access'],
    ]);
    await session.setPermissionMode('acceptEdits');
    await session.setPermissionMode('plan');
    // Cindy's Full access policy runs on top of the native default mode.
    await session.setPermissionMode('bypassPermissions');
    expect(modeChanges(agent)).toEqual(['accept-edits', 'plan', 'default']);
  });

  // Regression: live Agy accepts a mode RPC during a permission request.
  // The composer must apply it without approving the earlier request or stopping the turn.
  it('switches to Auto during a reply and cancels the pending approval', async () => {
    const agent = createFakeAgent({
      configOptions,
      handlers: {
        'session/set_config_option': params => ({
          configOptions: configOptions.map(option => ({ ...option, currentValue: params.value })),
        }),
      },
    });
    const { session, ended } = await open(agent);
    let notifyApproval!: () => void;
    const approvalOpened = new Promise<void>(resolve => { notifyApproval = resolve; });
    session.setInteractionResolver(() => {
      notifyApproval();
      return new Promise<InteractionDecision>(() => {});
    });
    try {
      await session.send({ type: 'user', content: 'go' });
      const approval = agent.requestPermission({
        toolCall: { toolCallId: 'pending', title: 'Test tool' }, options: PERMISSION_OPTIONS,
      });
      await approvalOpened;
      await session.setPermissionMode('auto');
      expect(modeChanges(agent)).toEqual(['auto']);
      expect(await approval).toEqual({ outcome: { outcome: 'cancelled' } });
      expect(session.isTurnRunning()).toBe(true);
    } finally {
      await session.close();
      await ended;
    }
  });

  it('applies the stored mode when the task starts and still asks you about permission requests', async () => {
    const agent = createFakeAgent({
      configOptions,
      handlers: {
        'session/set_config_option': params => ({
          configOptions: configOptions.map(option => ({ ...option, currentValue: params.value })),
        }),
      },
    });
    const { session } = await open(agent, { permissionMode: 'plan' });
    expect(modeChanges(agent)).toEqual(['plan']);
    const seen: InteractionRequest[] = [];
    session.setInteractionResolver(async (request) => {
      seen.push(request);
      return { kind: 'permission', behavior: 'deny' } as InteractionDecision;
    });
    await session.send({ type: 'user', content: 'go' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    const answer = await agent.requestPermission({ toolCall: { toolCallId: 't1', title: 'Edit file' }, options: PERMISSION_OPTIONS });
    expect(answer).toEqual({ outcome: { outcome: 'selected', optionId: 'no' } });
    expect(seen).toHaveLength(1);
  });
});

// Regression (2026-11-21): in Auto every request Agy escalated (reads outside the task
// folder) went straight to the user. Escalations now go through Cindy Auto-review first.
describe('AcpSession Cindy Auto-review', () => {
  const READ_OUTSIDE = {
    toolCall: { toolCallId: 'r1', title: 'Read', kind: 'read', locations: [{ path: '/other/repo/a.ts' }], rawInput: { Path: '/other/repo/a.ts' } },
    options: PERMISSION_OPTIONS,
  };
  async function escalate(
    review: OpenAcpSessionOptions['reviewPermission'], mode: OpenAcpSessionOptions['permissionMode'] = 'auto',
    options = PERMISSION_OPTIONS,
  ) {
    const agent = createFakeAgent();
    const { session } = await open(agent, { permissionMode: mode, reviewPermission: review });
    const seen: InteractionRequest[] = [];
    session.setInteractionResolver(async (request) => { seen.push(request); return { kind: 'permission', behavior: 'allow' }; });
    await session.send({ type: 'user', content: 'go' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    const answer = await agent.requestPermission({ ...READ_OUTSIDE, options });
    await session.close();
    return { answer, seen };
  }

  it('answers once without asking when the review allows', async () => {
    const review = vi.fn(async () => ({ verdict: 'allow' as const }));
    const { answer, seen } = await escalate(review);
    expect(review).toHaveBeenCalledWith(expect.objectContaining({ kind: 'read', rawInput: { Path: '/other/repo/a.ts' } }), expect.anything());
    expect(answer).toEqual({ outcome: { outcome: 'selected', optionId: 'yes' } });
    expect(seen).toHaveLength(0);
  });

  it('rejects when the review blocks', async () => {
    const { answer, seen } = await escalate(async () => ({ verdict: 'block', reason: 'Outside the request' }));
    expect(answer).toEqual({ outcome: { outcome: 'selected', optionId: 'no' } });
    expect(seen).toHaveLength(0);
  });

  it('asks with the reviewer reason when the review cannot decide', async () => {
    const { answer, seen } = await escalate(async () => ({ verdict: 'ask', reason: 'Reads another repository' }));
    expect((seen[0] as { metadata?: Record<string, unknown> } | undefined)?.metadata).toMatchObject({ autoReviewReason: 'Reads another repository' });
    expect(answer).toEqual({ outcome: { outcome: 'selected', optionId: 'yes' } });
  });

  it('never creates a persistent grant on its own', async () => {
    const { seen } = await escalate(async () => ({ verdict: 'allow' }), 'auto', PERMISSION_OPTIONS.filter(o => o.kind !== 'allow_once'));
    expect(seen).toHaveLength(1);
  });

  it('leaves other modes to the user', async () => {
    const review = vi.fn(async () => ({ verdict: 'allow' as const }));
    const { seen } = await escalate(review, 'default');
    expect(review).not.toHaveBeenCalled();
    expect(seen).toHaveLength(1);
  });
});

describe('AcpSession additional directories', () => {
  it('opens writable folders as ACP additionalDirectories when advertised', async () => {
    const agent = createFakeAgent({ agentCapabilities: { sessionCapabilities: { additionalDirectories: {} } } });
    const { session } = await open(agent, { additionalDirectories: ['/work/other', '/work/project'] });
    const created = agent.sent.find(message => message.method === 'session/new');
    expect((created?.params as AcpRecord).additionalDirectories).toEqual(['/work/other']);
    await session.close();
  });

  it('refuses extra folders the agent cannot open', async () => {
    const agent = createFakeAgent();
    await expect(open(agent, { additionalDirectories: ['/work/other'] })).rejects.toThrow('additional directories');
  });
});

describe('AcpSession Cindy Auto-review and Stop', () => {
  it('answers cancelled when Stop lands while the review is still running', async () => {
    const agent = createFakeAgent();
    let reviewSignal: AbortSignal | undefined;
    const { session } = await open(agent, {
      permissionMode: 'auto',
      reviewPermission: (_toolCall, signal) => {
        reviewSignal = signal;
        return new Promise(() => {}); // never settles on its own
      },
    });
    await session.send({ type: 'user', content: 'go' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    const answer = agent.requestPermission({ toolCall: { toolCallId: 's1', kind: 'read', rawInput: { Path: '/x' } }, options: PERMISSION_OPTIONS });
    await vi.waitFor(() => expect(reviewSignal).toBeDefined());
    void session.abort();
    await expect(answer).resolves.toEqual({ outcome: { outcome: 'cancelled' } });
    expect(reviewSignal?.aborted).toBe(true);
    await session.close();
  });
});

// Measured against agy 1.5.13 (2026-11): a second session/prompt during a turn steers
// it. The earlier request returns end_turn without usage at once; the newest request ends
// the turn with usage, or `cancelled` with usage after session/cancel.
describe('AcpSession steering by prompt', () => {
  const USAGE = { inputTokens: 100, outputTokens: 20, cachedReadTokens: 50, cachedWriteTokens: 0 };

  it('sends the steer at once and ends the turn only when the newest prompt returns', async () => {
    const agent = createFakeAgent();
    const { session, events } = await open(agent, { steerByPrompt: true });
    await session.send({ type: 'user', content: 'write an essay' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    await session.steer({ type: 'user', content: 'make it shorter' });
    expect(agent.prompts).toHaveLength(2);
    expect(agent.prompts[1]!.params.prompt).toEqual([{ type: 'text', text: 'make it shorter' }]);
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(events.some(event => event.type === 'done')).toBe(false);
    expect(session.isTurnRunning()).toBe(true);
    agent.prompts[1]!.settle.resolve({ stopReason: 'end_turn', usage: USAGE });
    await vi.waitFor(() => expect(events.filter(event => event.type === 'done')).toHaveLength(1));
    expect(events.at(-1)?.data).toMatchObject({ usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 50 } });
    await session.close();
  });

  it('keeps usage when the steer arrived after the agent had already finished', async () => {
    const agent = createFakeAgent();
    const { session, events } = await open(agent, { steerByPrompt: true });
    await session.send({ type: 'user', content: 'one' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    await session.steer({ type: 'user', content: 'two' });
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn', usage: USAGE });
    agent.prompts[1]!.settle.resolve({ stopReason: 'end_turn', usage: USAGE });
    await vi.waitFor(() => expect(events.filter(event => event.type === 'done')).toHaveLength(1));
    expect(events.at(-1)?.data).toMatchObject({ usage: { inputTokens: 200, outputTokens: 40, cacheReadTokens: 100 } });
    await session.close();
  });

  it('ends a steered turn as cancelled when Stop lands', async () => {
    const agent = createFakeAgent();
    const { session, events } = await open(agent, { steerByPrompt: true });
    await session.send({ type: 'user', content: 'one' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    await session.steer({ type: 'user', content: 'two' });
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await session.abort();
    expect(agent.methods()).toContain('session/cancel');
    agent.prompts[1]!.settle.resolve({ stopReason: 'cancelled', usage: USAGE });
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
    expect(events.at(-1)?.data).toMatchObject({ status: 'cancelled' });
    await session.close();
  });

  it('keeps the turn and runs a refused steer next when the agent rejects it', async () => {
    const agent = createFakeAgent();
    const { session, events } = await open(agent, { steerByPrompt: true });
    await session.send({ type: 'user', content: 'one' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    await session.steer({ type: 'user', content: 'two' });
    agent.prompts[1]!.settle.reject(Object.assign(new Error('session is busy'), { code: -32603 }));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(events.some(event => event.type === 'done')).toBe(false);
    expect(session.isTurnRunning()).toBe(true);
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(3));
    expect(agent.prompts[2]!.params.prompt).toEqual([{ type: 'text', text: 'two' }]);
    expect(events.filter(event => event.type === 'done')).toHaveLength(1);
    expect(events.find(event => event.type === 'done')?.data).not.toHaveProperty('error');
    await session.close();
  });

  it('runs a steer as the next turn when the turn ends while its attachment is read', async () => {
    const agent = createFakeAgent({ agentCapabilities: { promptCapabilities: { image: true } } });
    const image = deferred<Uint8Array>();
    const { session, events } = await open(agent, { steerByPrompt: true, readFile: () => image.promise });
    await session.send({ type: 'user', content: 'one' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    const steered = session.steer({ type: 'user', content: [{ type: 'image', path: SHOT }, { type: 'text', text: 'two' }] });
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(events.filter(event => event.type === 'done')).toHaveLength(1));
    image.resolve(new Uint8Array([1, 2, 3]));
    await steered;
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(2));
    expect(agent.prompts[1]!.params.prompt).toEqual([
      { type: 'image', data: 'AQID', mimeType: 'image/png' },
      { type: 'text', text: 'two' },
    ]);
    expect(session.isTurnRunning()).toBe(true);
    await session.close();
  });

  it('lets a steer follow a first message whose attachment is still being read', async () => {
    const agent = createFakeAgent({ agentCapabilities: { promptCapabilities: { image: true } } });
    const image = deferred<Uint8Array>();
    const { session } = await open(agent, { steerByPrompt: true, readFile: () => image.promise });
    const first = session.send({ type: 'user', content: [{ type: 'image', path: SHOT }, { type: 'text', text: 'one' }] });
    expect(session.isTurnRunning()).toBe(true);
    const steered = session.steer({ type: 'user', content: 'two' });
    image.resolve(new Uint8Array([1, 2, 3]));
    await Promise.all([first, steered]);
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(2));
    expect(agent.prompts[1]!.params.prompt).toEqual([{ type: 'text', text: 'two' }]);
    await session.close();
  });

  it('hands the input back to the host when no turn is running', async () => {
    const agent = createFakeAgent();
    const { session } = await open(agent, { steerByPrompt: true });
    await expect(session.steer({ type: 'user', content: 'late' })).rejects.toThrow('No active turn to steer');
    expect(agent.prompts).toHaveLength(0);
    await session.close();
  });

  it('queues the steer as the next turn for agents that cannot steer', async () => {
    const agent = createFakeAgent();
    const { session } = await open(agent);
    await session.send({ type: 'user', content: 'one' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    await session.steer({ type: 'user', content: 'two' });
    expect(agent.prompts).toHaveLength(1);
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(2));
    await session.close();
  });
});

// Unit: Agy resolves `session/prompt` with `end_turn` as soon as the model yields
// to wait for a backgrounded command, while the command's `tool_call` remains
// in_progress and later wakes the agent up via `session/update`.
// Gap: existing ACP turn tests settle every tool before `end_turn`; without this,
// Cindy prematurely emits `done` + fake `done` tool results and marks the wakeup
// as `turnScope: 'background'`, hiding running status on desktop and mobile.
// Minimal failing input: `continueWhileToolsPending: true` + `end_turn` while one
// non-daemon tool is still `in_progress`.
describe('AcpSession background tool continuation', () => {
  const fastDelays = { afterToolSettledMs: 60, afterThinkingMs: 80, afterTextMs: 25 };

  it('keeps the foreground turn alive across end_turn until background tools and wakeup text finish', async () => {
    const agent = createFakeAgent();
    const { session, events } = await open(agent, {
      agentKind: 'antigravity',
      continueWhileToolsPending: true,
      backgroundContinuationDelaysMs: fastDelays,
    });
    await session.send({ type: 'user', content: 'run tests' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));

    agent.update({ sessionUpdate: 'tool_call', toolCallId: 'bg-cmd', title: 'vitest', kind: 'execute', status: 'in_progress', rawInput: { CommandLine: 'vitest' } });
    agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Waiting for vitest.' } });
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(events.some((e) => e.type === 'text' && (e.data as AcpRecord).isFinal === true)).toBe(true));

    // Turn must remain running: no `done`, no synthetic `tool_result`.
    expect(session.isTurnRunning()).toBe(true);
    expect(events.some((e) => e.type === 'done')).toBe(false);
    expect(events.some((e) => e.type === 'tool_result')).toBe(false);

    // Background command finishes later and wakes Agy up to write the final answer.
    agent.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'bg-cmd',
      status: 'completed',
      rawOutput: '104 passed',
    });
    await vi.waitFor(() => expect(events.some((e) => e.type === 'tool_result')).toBe(true));
    agent.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'All tests passed.' } });
    agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'All 104 tests passed.' } });

    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
    expect(session.isTurnRunning()).toBe(false);
    // No duplicate tool_use row when the real completion arrives, and no background turnScope.
    expect(events.filter((e) => e.type === 'tool_use')).toHaveLength(1);
    expect((events.find((e) => e.type === 'tool_result_full')?.data as AcpRecord).fullText).toContain('104 passed');
    expect(events.every((e) => e.turnScope === undefined)).toBe(true);
    expect(events.at(-1)?.data).toMatchObject({ status: 'completed', result: 'All 104 tests passed.', stopReason: 'end_turn' });
    await session.close();
  });

  it('does not hold the turn open for an IsDaemon tool', async () => {
    const agent = createFakeAgent();
    const { session, events } = await open(agent, {
      agentKind: 'antigravity',
      continueWhileToolsPending: true,
      backgroundContinuationDelaysMs: fastDelays,
    });
    await session.send({ type: 'user', content: 'start dev server' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));

    agent.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'daemon-1',
      title: 'dev server',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { CommandLine: 'vite', IsDaemon: true },
    });
    agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Server started.' } });
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });

    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
    expect(session.isTurnRunning()).toBe(false);
    await session.close();
  });

  it('cancels immediately without retiring the endpoint when stopped during background wait', async () => {
    const agent = createFakeAgent();
    const { session, events } = await open(agent, {
      agentKind: 'antigravity',
      continueWhileToolsPending: true,
      backgroundContinuationDelaysMs: fastDelays,
    });
    await session.send({ type: 'user', content: 'long task' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));

    agent.update({ sessionUpdate: 'tool_call', toolCallId: 'bg-stop', title: 'build', kind: 'execute', status: 'in_progress' });
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(events.some((e) => e.type === 'tool_use')).toBe(true));
    expect(session.isTurnRunning()).toBe(true);

    await session.abort();
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
    expect(events.at(-1)?.data).toMatchObject({ status: 'cancelled', stopReason: 'cancelled' });
    expect(agent.methods()).toContain('session/cancel');
    expect(agent.closedByClient).toBe(false);
    expect(session.isTurnRunning()).toBe(false);
    await session.close();
  });

  it('lets steer take over turn ownership during background wait', async () => {
    const agent = createFakeAgent();
    const { session, events } = await open(agent, {
      agentKind: 'antigravity',
      steerByPrompt: true,
      continueWhileToolsPending: true,
      backgroundContinuationDelaysMs: fastDelays,
    });
    await session.send({ type: 'user', content: 'first' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));

    agent.update({ sessionUpdate: 'tool_call', toolCallId: 'bg-steer', title: 'test', kind: 'execute', status: 'in_progress' });
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(events.some((e) => e.type === 'tool_use')).toBe(true));

    await session.steer({ type: 'user', content: 'status?' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(2));
    agent.update({ sessionUpdate: 'tool_call_update', toolCallId: 'bg-steer', status: 'completed', rawOutput: 'ok' });
    agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Steer reply.' } });
    agent.prompts[1]!.settle.resolve({ stopReason: 'end_turn' });

    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
    expect(events.at(-1)?.data).toMatchObject({ status: 'completed', result: 'Steer reply.' });
    await session.close();
  });

  it('opens a provider-initiated foreground turn on autonomous wakeup after idle', async () => {
    const agent = createFakeAgent();
    const { session, events } = await open(agent, {
      agentKind: 'antigravity',
      continueWhileToolsPending: true,
      backgroundContinuationDelaysMs: fastDelays,
    });
    agent.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Timer fired.' } });
    agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Reminder done.' } });

    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
    expect(events.find((e) => e.type === 'status')?.data).toMatchObject({ isRunning: true, providerInitiatedTurn: true });
    expect(events.every((e) => e.turnScope === undefined)).toBe(true);
    expect(events.at(-1)?.data).toMatchObject({ status: 'completed', result: 'Reminder done.' });
    await session.close();
  });

  // Unit: fire-and-forget async launchers like `invoke_subagent` return `completed`
  // immediately before `end_turn` while the subagent runs asynchronously.
  // Minimal failing input: `Run invoke_subagent` completes, then `session/prompt` resolves `end_turn`.
  it('keeps the foreground turn alive across end_turn after invoke_subagent completes until the subagent wakes the parent', async () => {
    vi.useFakeTimers();
    try {
      const agent = createFakeAgent();
      const { session, events } = await open(agent, {
        agentKind: 'antigravity',
        continueWhileToolsPending: true,
        backgroundContinuationDelaysMs: fastDelays,
      });
      await session.send({ type: 'user', content: 'review and ship' });
      await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));

      agent.update({
        sessionUpdate: 'tool_call',
        toolCallId: 'sub-1',
        title: 'Run invoke_subagent',
        status: 'in_progress',
        rawInput: { TypeName: 'research', Role: 'Adversarial Reviewer', Prompt: 'Review diff' },
      });
      agent.update({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'sub-1',
        status: 'completed',
        rawOutput: 'Created the following subagent: {"conversationId":"sub-conv-1"}',
      });
      agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Review in progress.' } });
      agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.waitFor(() => expect(events.some((e) => e.type === 'text' && (e.data as AcpRecord).isFinal === true)).toBe(true));

      // Advance well past all fast idle timers: must STAY running while waiting for subagent wakeup.
      await vi.advanceTimersByTimeAsync(500);
      expect(session.isTurnRunning()).toBe(true);
      expect(events.some((e) => e.type === 'done')).toBe(false);

      // Subagent finishes and wakes parent up; parent writes final response and settles cleanly.
      agent.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Review passed.' } });
      agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Shipped.' } });
      await vi.advanceTimersByTimeAsync(fastDelays.afterTextMs + 5);

      await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
      expect(session.isTurnRunning()).toBe(false);
      expect(events.every((e) => e.turnScope === undefined)).toBe(true);
      expect(events.at(-1)?.data).toMatchObject({ status: 'completed', result: 'Shipped.' });
      await session.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not hold the turn open when manage_subagents kills the launched subagent in the same turn', async () => {
    const agent = createFakeAgent();
    const { session, events } = await open(agent, {
      agentKind: 'antigravity',
      continueWhileToolsPending: true,
      backgroundContinuationDelaysMs: fastDelays,
    });
    await session.send({ type: 'user', content: 'start then cancel subagent' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));

    agent.update({ sessionUpdate: 'tool_call', toolCallId: 'sub-2', title: 'Run invoke_subagent', status: 'completed' });
    agent.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'kill-2',
      title: 'Run manage_subagents',
      status: 'completed',
      rawInput: { Action: 'kill_all' },
    });
    agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Cancelled.' } });
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });

    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
    expect(session.isTurnRunning()).toBe(false);
    await session.close();
  });

  // Gap: mid-turn warning after tool calls, stopReason='refusal', prompt inactivity timeout,
  // background hold ceiling, and deterministic usage_update / checkBackgroundActivity settlement.
  it('promotes mid-turn warnings and bare refusal stopReasons to terminal errors and latches rollover on broken sessions', async () => {
    const agent = createFakeAgent();
    const onSessionBroken = vi.fn();
    const { session, events } = await open(agent, {
      classifyWarning: (text) => text.includes('Invalid `signature`')
        ? { error: 'Broken history', reason: 'agy-invalid-thinking-signature', brokenSession: true }
        : undefined,
      classifyRefusal: () => ({ error: 'Quota exhausted', reason: 'agy-rate-limited', sdkError: 'rate_limit' }),
      onSessionBroken,
    });
    await session.send({ type: 'user', content: 'continue' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    agent.update({ sessionUpdate: 'tool_call', toolCallId: 't-mid', title: 'Read file', status: 'completed' });
    agent.update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: '⚠ INVALID_ARGUMENT (code 400): messages.2.content.0: Invalid `signature` in `thinking` block' },
    });
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('error'));
    expect(events.at(-1)?.data).toMatchObject({ reason: 'agy-invalid-thinking-signature', isTerminal: true });
    expect(session.getUsageSnapshot().needsRollover).toBe(true);
    expect(onSessionBroken).toHaveBeenCalledOnce();

    // A bare `refusal` stopReason (no assistant text) surfaces via classifyRefusal as a terminal quota error.
    await session.send({ type: 'user', content: 'retry' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(2));
    agent.prompts[1]!.settle.resolve({ stopReason: 'refusal' });
    await vi.waitFor(() => expect(events.filter(e => e.type === 'error')).toHaveLength(2));
    expect(events.at(-1)?.data).toMatchObject({ reason: 'agy-rate-limited', sdkError: 'rate_limit', isTerminal: true });

    // A content refusal that streamed real assistant text must stay a completed reply, not a quota error.
    await session.send({ type: 'user', content: 'unsafe' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(3));
    agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'I cannot help with that.' } });
    agent.prompts[2]!.settle.resolve({ stopReason: 'refusal' });
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
    expect(events.at(-1)?.data).toMatchObject({ status: 'completed', result: 'I cannot help with that.' });
    await session.close();
  });

  it('enforces promptInactivityTimeoutMs (paused during tools/questions) and backgroundCommandHoldMaxMs', async () => {
    vi.useFakeTimers();
    try {
      const agent = createFakeAgent();
      const { session, events } = await open(agent, {
        promptInactivityTimeoutMs: 500,
      });
      await session.send({ type: 'user', content: 'stall' });
      await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
      // Running tool pauses the inactivity timer.
      agent.update({ sessionUpdate: 'tool_call', toolCallId: 'slow-t', title: 'Run slow', kind: 'execute', status: 'in_progress' });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(events.some(e => e.type === 'error')).toBe(false);
      // Once the tool completes and the model goes silent past 500ms, the prompt times out.
      agent.update({ sessionUpdate: 'tool_call_update', toolCallId: 'slow-t', status: 'completed' });
      await vi.advanceTimersByTimeAsync(500);
      expect(events.at(-1)).toMatchObject({ type: 'error', data: { reason: 'acp-prompt-timeout', isTerminal: true } });
      expect(agent.methods()).toContain('session/cancel');
      await session.close();

      // Background hold ceiling settles a turn if the agent loses a completion event.
      const bgAgent = createFakeAgent();
      const { session: bgSession, events: bgEvents } = await open(bgAgent, {
        continueWhileToolsPending: true,
        backgroundCommandHoldMaxMs: 1_000,
        backgroundContinuationDelaysMs: fastDelays,
      });
      await bgSession.send({ type: 'user', content: 'lost bg' });
      await vi.waitFor(() => expect(bgAgent.prompts).toHaveLength(1));
      bgAgent.update({ sessionUpdate: 'tool_call', toolCallId: 'lost-cmd', title: 'build', kind: 'execute', status: 'in_progress' });
      bgAgent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.advanceTimersByTimeAsync(500);
      expect(bgSession.isTurnRunning()).toBe(true);
      await vi.advanceTimersByTimeAsync(500);
      expect(bgEvents.at(-1)?.type).toBe('done');
      expect(bgSession.isTurnRunning()).toBe(false);
      await bgSession.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('settles autonomous wakeup on usage_update when native background state is clear and holds when pendingReply is true', async () => {
    vi.useFakeTimers();
    try {
      let state: { pendingReply: boolean; activeSubagents: boolean | null } = { pendingReply: true, activeSubagents: null };
      const agent = createFakeAgent();
      const { session, events } = await open(agent, {
        continueWhileToolsPending: true,
        replyEndsWithUsageUpdate: true,
        backgroundContinuationDelaysMs: { afterToolSettledMs: 20_000, afterThinkingMs: 30_000, afterTextMs: 10_000, pollMs: 100 },
        checkBackgroundActivity: async () => state,
      });
      await session.send({ type: 'user', content: 'spawn' });
      await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
      agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.advanceTimersByTimeAsync(50);
      // Native inbox still has an unread high-priority wake, so turn stays running.
      expect(session.isTurnRunning()).toBe(true);
      expect(events.some(e => e.type === 'done')).toBe(false);

      // Wakeup reply streams and closes with usage_update once inbox is clear.
      state = { pendingReply: false, activeSubagents: false };
      agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Subagent reported back.' } });
      agent.update({ sessionUpdate: 'usage_update', used: 1000, size: 100_000 });
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
      expect(events.at(-1)?.data).toMatchObject({ status: 'completed', result: 'Subagent reported back.' });
      await session.close();
    } finally {
      vi.useRealTimers();
    }
  });

  // Regression: P1 review fixes for background poll settling, overlapping probes, Full Access hold
  // ceiling, intermediate usage_update, historical subagent records, abort-vs-watcher race, and
  // interaction_ label precedence / malformed cancellation.
  it('settles once delayed pendingReply clears and does not prematurely end multi-step wakeups on tool/thinking usage_update', async () => {
    vi.useFakeTimers();
    try {
      let state: { pendingReply: boolean; activeSubagents: boolean | null } = { pendingReply: true, activeSubagents: false };
      let resolveInFlight: ((value: { pendingReply: boolean; activeSubagents: boolean | null }) => void) | undefined;
      let probeCount = 0;
      const agent = createFakeAgent();
      const { session, events } = await open(agent, {
        continueWhileToolsPending: true,
        replyEndsWithUsageUpdate: true,
        backgroundCommandHoldMaxMs: 30_000,
        backgroundContinuationDelaysMs: { afterToolSettledMs: 20_000, afterThinkingMs: 30_000, afterTextMs: 10_000, pollMs: 100 },
        checkBackgroundActivity: () => {
          probeCount += 1;
          if (probeCount === 2) {
            return new Promise((resolve) => { resolveInFlight = resolve; });
          }
          return Promise.resolve(state);
        },
      });
      await session.send({ type: 'user', content: 'bg' });
      await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
      // Probe 1 sees pendingReply: true -> enters background wait with settleWhenClear = true.
      agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.advanceTimersByTimeAsync(100);
      // Probe 2 is now in flight; an intermediate tool + usage_update must NOT end the turn.
      agent.update({ sessionUpdate: 'tool_call', toolCallId: 'step-tool', title: 'Read', status: 'completed' });
      agent.update({ sessionUpdate: 'usage_update', used: 500, size: 100_000 });
      // Thinking + usage_update must NOT end the turn either.
      agent.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Planning...' } });
      agent.update({ sessionUpdate: 'usage_update', used: 600, size: 100_000 });
      const finishInFlight = resolveInFlight as ((value: { pendingReply: boolean; activeSubagents: boolean | null }) => void) | undefined;
      finishInFlight?.({ pendingReply: false, activeSubagents: false });
      await vi.advanceTimersByTimeAsync(0);
      expect(session.isTurnRunning()).toBe(true);
      expect(events.some(e => e.type === 'done')).toBe(false);

      // Final text + usage_update arrives while pendingReply is still flushing, then clears next poll.
      state = { pendingReply: true, activeSubagents: false };
      agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'All done.' } });
      agent.update({ sessionUpdate: 'usage_update', used: 900, size: 100_000 });
      await vi.advanceTimersByTimeAsync(50);
      expect(session.isTurnRunning()).toBe(true);

      state = { pendingReply: false, activeSubagents: false };
      await vi.advanceTimersByTimeAsync(100);
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
      expect(events.at(-1)?.data).toMatchObject({ status: 'completed', result: 'All done.' });
      await session.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps backgroundCommandHoldMaxMs active after Full Access permission approval and ignores stale subagents for schedule waits', async () => {
    vi.useFakeTimers();
    try {
      let state: { pendingReply: boolean; activeSubagents: boolean | null } = { pendingReply: false, activeSubagents: false };
      const agent = createFakeAgent();
      const { session, events } = await open(agent, {
        permissionMode: 'bypassPermissions',
        continueWhileToolsPending: true,
        backgroundCommandHoldMaxMs: 1_000,
        backgroundContinuationDelaysMs: { afterToolSettledMs: 5_000, afterThinkingMs: 5_000, afterTextMs: 5_000, pollMs: 100 },
        checkBackgroundActivity: async () => state,
      });
      await session.send({ type: 'user', content: 'schedule with stale subagent' });
      await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
      // Schedule launch while historical subagents directory reports activeSubagents: false.
      agent.update({
        sessionUpdate: 'tool_call',
        toolCallId: 'sched-1',
        title: 'Run schedule',
        status: 'completed',
        rawInput: { DurationSeconds: 60, Prompt: 'check' },
      });
      agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.advanceTimersByTimeAsync(350);
      // Historical `activeSubagents: false` must NOT kill the schedule wait.
      expect(session.isTurnRunning()).toBe(true);

      // A Full Access permission approval during background wait must NOT disable the 1s hold ceiling.
      const permPromise = agent.requestPermission({
        toolCall: { toolCallId: 'bg-perm', title: 'Run cmd', kind: 'execute', status: 'pending' },
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
      });
      await expect(permPromise).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
      await vi.advanceTimersByTimeAsync(700);
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
      expect(session.isTurnRunning()).toBe(false);

      // On a subagent launch, settle only after activeSubagents transitions true -> false.
      await session.send({ type: 'user', content: 'subagent lifecycle' });
      await vi.waitFor(() => expect(agent.prompts).toHaveLength(2));
      agent.update({ sessionUpdate: 'tool_call', toolCallId: 'sub-life', title: 'Run invoke_subagent', status: 'completed' });
      agent.prompts[1]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.advanceTimersByTimeAsync(250);
      expect(session.isTurnRunning()).toBe(true); // stale false before child file created
      state = { pendingReply: false, activeSubagents: true };
      await vi.advanceTimersByTimeAsync(100);
      expect(session.isTurnRunning()).toBe(true); // observed active child
      state = { pendingReply: false, activeSubagents: false };
      await vi.advanceTimersByTimeAsync(100);
      await vi.waitFor(() => expect(events.filter(e => e.type === 'done')).toHaveLength(2));
      await session.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not dispatch session/prompt if abort() fires while watchPromptOutcome is pending, and guards interaction_ matching/malformed requests', async () => {
    let releaseWatcher!: () => void;
    const agent = createFakeAgent();
    const { session, events } = await open(agent, {
      permissionMode: 'bypassPermissions',
      watchPromptOutcome: () => new Promise((resolve) => {
        releaseWatcher = () => resolve(async () => undefined);
      }),
    });
    const sendPromise = session.send({ type: 'user', content: 'cancel before dispatch' });
    await vi.waitFor(() => expect(releaseWatcher).toBeDefined());
    await session.abort();
    releaseWatcher();
    await sendPromise;
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
    expect(agent.prompts).toHaveLength(0);
    expect(events.at(-1)?.data).toMatchObject({ status: 'cancelled' });

    // Malformed interaction_ (empty options) must cancel rather than fall through to bypassPermissions.
    const malformed = await agent.requestPermission({
      toolCall: { toolCallId: 'interaction_empty', title: 'Empty?' },
      options: [],
    });
    expect(malformed).toEqual({ outcome: { outcome: 'cancelled' } });

    // Label match takes precedence over optionId collision, and raw wire optionId is preserved.
    session.setInteractionResolver(async (request) => {
      if (request.kind !== 'ask_user_question') throw new Error('unexpected');
      const key = request.questions[0]!.id ?? request.questions[0]!.question;
      return { kind: 'ask_user_question', answers: { [key]: 'opt_b' } };
    });
    const colliding = await agent.requestPermission({
      toolCall: { toolCallId: 'interaction_collide', title: 'Pick one' },
      options: [
        { optionId: ' opt_a ', name: 'opt_b', kind: 'allow_once' },
        { optionId: 'opt_b', name: 'Second', kind: 'allow_once' },
      ],
    });
    expect(colliding).toEqual({ outcome: { outcome: 'selected', optionId: ' opt_a ' } });
    await session.close();
  });
});

// Tier: unit. Production entry: `openAcpSession` / `AcpSession.compact` / `available_commands_update`.
// Gap: Agy 1.5.x advertises `compact` via `available_commands_update`, sends `usage_update.size`
// and `_meta.antigravity.tier` at session open, and emits brief confirmation text on `/compact <instructions>`.
// Minimal failing inputs: 0-turn fresh session compact, `/compact <instructions>` with confirmation text
// and concurrent send/permission, warning/abort failure, and classified transport crash exit.
describe('AcpSession native compact, metadata, and classified exit diagnostics', () => {
  it('enables manualCompact from available_commands_update, returns noop on 0-turn fresh sessions, and compacts cleanly after a turn', async () => {
    const configOptions = [
      { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'gemini-4-neon', options: [
        { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
        { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
      ] },
    ];
    const agent = createFakeAgent({
      configOptions,
      handlers: {
        'session/new': () => ({
          sessionId: 'sess-1',
          configOptions,
          _meta: {
            antigravity: {
              tier: { name: 'Google AI Ultra\u0000\n', id: 'g1-ultra-tier', upgradeUri: 'https://example.invalid/upgrade' },
            },
          },
        }),
      },
    });
    const { session, events } = await open(agent, {
      nativeCompactCommand: true,
      classifyWarning: (text) => text.startsWith('⚠') ? { error: 'Rate limited', reason: 'agy-rate-limited' } : undefined,
    });
    expect(session.antigravityTier).toEqual({ name: 'Google AI Ultra', id: 'g1-ultra-tier' });
    expect(session.capabilities.manualCompact?.supported).toBe(false);

    // Post-handshake notifications populate manualCompact and active model contextWindow.
    const waited = session.waitForInitialUpdates(1_000);
    agent.update({
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'compact', description: 'Compact conversation', input: { hint: 'optional focus' } }],
    });
    agent.update({ sessionUpdate: 'usage_update', used: 0, size: 1_048_576 });
    await waited;

    expect(session.capabilities.manualCompact?.supported).toBe(true);
    expect(session.capabilities.availableModels).toMatchObject([
      { id: 'gemini-4-neon', contextWindow: 1_048_576 },
      { id: 'claude-opus-5-5', contextWindow: 0 },
    ]);

    // 0-turn fresh session returns benign noop without dispatching session/prompt.
    await expect(session.compact()).resolves.toEqual({ noop: true });
    expect(agent.prompts).toHaveLength(0);

    // Complete Turn 1 so the session has trajectory history.
    await session.send({ type: 'user', content: 'Remember ALPHA_999' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OK' } });
    agent.update({ sessionUpdate: 'usage_update', used: 16_000, size: 1_048_576 });
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
    const countBeforeCompact = events.length;

    // Compact with focus instructions: must block concurrent send/setModel, cancel tools,
    // suppress assistant confirmation text, and emit status + compact_boundary.
    const compactPromise = session.compact('Keep ALPHA_999');
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(2));
    expect(agent.prompts[1]!.params).toEqual({
      sessionId: 'sess-1',
      prompt: [{ type: 'text', text: '/compact Keep ALPHA_999' }],
    });
    expect(session.isTurnRunning()).toBe(true);
    await expect(session.send({ type: 'user', content: 'concurrent' })).rejects.toThrow(/compacting/i);
    await expect(session.setModel('claude-opus-5-5')).rejects.toThrow(/compaction/i);
    await expect(agent.requestPermission({
      toolCall: { toolCallId: 'tool-during-compact', title: 'Should cancel' },
      options: PERMISSION_OPTIONS,
    })).resolves.toEqual({ outcome: { outcome: 'cancelled' } });

    agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Context compacted.' } });
    agent.update({ sessionUpdate: 'usage_update', used: 12_500, size: 1_048_576 });
    agent.prompts[1]!.settle.resolve({ stopReason: 'end_turn' });

    await expect(compactPromise).resolves.toEqual({ tokensBefore: 16_000, estimatedTokensAfter: 12_500 });
    expect(session.isTurnRunning()).toBe(false);
    const compactEvents = events.slice(countBeforeCompact);
    expect(compactEvents.some(e => e.type === 'text')).toBe(false);
    expect(compactEvents).toContainEqual(expect.objectContaining({
      type: 'status',
      data: expect.objectContaining({ status: 'Done', isRunning: false, contextTokens: 12_500, contextWindow: 1_048_576 }),
    }));
    expect(compactEvents).toContainEqual(expect.objectContaining({
      type: 'compact_boundary',
      data: { trigger: 'manual', preTokens: 16_000, postTokens: 12_500 },
    }));

    // Warning failure during compaction rejects without emitting compact_boundary.
    const beforeFail = events.length;
    const failedCompact = session.compact();
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(3));
    agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '⚠ RESOURCE_EXHAUSTED' } });
    agent.prompts[2]!.settle.resolve({ stopReason: 'end_turn' });
    await expect(failedCompact).rejects.toThrow('Rate limited');
    expect(events.slice(beforeFail).some(e => e.type === 'compact_boundary')).toBe(false);

    // Abort during compaction sends session/cancel and rejects cleanly.
    const abortedCompact = session.compact();
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(4));
    await session.abort();
    expect(agent.methods()).toContain('session/cancel');
    agent.prompts[3]!.settle.resolve({ stopReason: 'cancelled' });
    await expect(abortedCompact).rejects.toThrow(/cancelled/i);

    // Compaction without a reduced usage_update resets stale pre-compact contextTokens to 0
    // and omits misleading postTokens on compact_boundary.
    const beforeStaleCompact = events.length;
    const staleCompact = session.compact();
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(5));
    agent.prompts[4]!.settle.resolve({ stopReason: 'end_turn' });
    await expect(staleCompact).resolves.toEqual({ tokensBefore: 12_500 });
    const staleEvents = events.slice(beforeStaleCompact);
    expect(staleEvents).toContainEqual(expect.objectContaining({
      type: 'status',
      data: expect.objectContaining({ status: 'Done', isRunning: false, contextTokens: 0, contextWindow: 1_048_576 }),
    }));
    expect(staleEvents).toContainEqual(expect.objectContaining({
      type: 'compact_boundary',
      data: { trigger: 'manual', preTokens: 12_500 },
    }));
    await session.close();
  });

  it('surfaces host-classified exit diagnostics when the endpoint exits unexpectedly mid-turn', async () => {
    const closeListeners = new Set<(info: AcpTransportClosed) => void>();
    const agent = createFakeAgent();
    const wrappedTransport: AcpLineTransport = {
      ...agent.transport,
      onClose(listener) {
        closeListeners.add(listener);
        const detach = agent.transport.onClose(listener);
        return () => { closeListeners.delete(listener); detach(); };
      },
    };
    const { session, events, ended } = await open(agent, { transport: wrappedTransport });
    await session.send({ type: 'user', content: 'run' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    for (const listener of [...closeListeners]) {
      listener({
        reason: 'peer-exited',
        detail: 'network-or-proxy',
        userMessage: 'Agy exited due to a network or proxy connection error. Check the Agy proxy and retry.',
      });
    }
    await ended;
    expect(events.at(-1)).toMatchObject({
      type: 'error',
      data: {
        isTerminal: true,
        reason: 'acp-agent-exited',
        message: 'Agy exited due to a network or proxy connection error. Check the Agy proxy and retry.',
      },
    });
  });

  // Tier: unit. Production entry: `openAcpSession` (`session/resume` -> `session/load` fallback, `embeddedContext`).
  // Gap: Agy 1.5.16 advertises `sessionCapabilities.load` (not top-level `loadSession`) and `promptCapabilities.embeddedContext`.
  // Minimal failing inputs: resume RPC failure with `sessionCapabilities.load: {}`, small UTF-8 file + binary file + remote disabled.
  it('recognizes sessionCapabilities.load and falls back to session/load when session/resume fails', async () => {
    const agent = createFakeAgent({
      agentCapabilities: { sessionCapabilities: { resume: {}, load: {} } },
      handlers: {
        'session/resume': () => { throw Object.assign(new Error('not in memory'), { code: -32002 }); },
        'session/load': () => {
          agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'replayed history' } }, 'old-2');
          return {};
        },
      },
    });
    const { session, events } = await open(agent, { resumeSessionId: 'old-2' });
    expect(agent.methods()).toEqual(['initialize', 'session/resume', 'session/load']);
    expect(session.resumeOutcome).toBe('loaded');
    expect(session.nativeId).toBe('old-2');
    await Promise.resolve();
    expect(events).toEqual([]);
    await session.close();
  });

  it('inlines small UTF-8 text attachments via embeddedContext and falls back to resource_link for binary, oversized, or remote files', async () => {
    const agent = createFakeAgent({ agentCapabilities: { promptCapabilities: { embeddedContext: true } } });
    const WORKSPACE = resolve('workspace');
    const BIN = resolve('attachments', 'binary.txt');
    const HUGE = resolve('attachments', 'huge.ts');
    const PDF = resolve('attachments', 'doc.pdf');
    const REL_IN_WORKSPACE = resolve(WORKSPACE, 'src', 'app.ts');
    const OUTSIDE_TRAVERSAL = resolve('secret.ts');
    const files: Record<string, Uint8Array> = {
      [NOTES]: new TextEncoder().encode('# Spec\nhello'),
      [REL_IN_WORKSPACE]: new TextEncoder().encode('export const ok = 1;'),
      [OUTSIDE_TRAVERSAL]: new TextEncoder().encode('TOP_SECRET'),
      [BIN]: new Uint8Array([0x61, 0x00, 0x62]),
      [HUGE]: new Uint8Array(70_000).fill(0x61),
    };
    const readFile = vi.fn(async (filePath: string) => {
      const content = files[filePath];
      if (!content) throw new Error('ENOENT');
      return content;
    });
    const { session } = await open(agent, { cwd: WORKSPACE, embedTextAttachments: true, readFile });
    await session.send({
      type: 'user',
      content: [
        { type: 'file', path: NOTES },
        { type: 'mention', kind: 'file', name: 'app.ts', path: 'src/app.ts' },
        { type: 'mention', kind: 'file', name: 'secret.ts', path: '../secret.ts' },
        { type: 'mention', kind: 'file', name: 'Demo App', path: 'app://demo-app' },
        { type: 'file', path: BIN },
        { type: 'file', path: HUGE },
        { type: 'file', path: PDF },
      ],
    });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    expect(readFile).not.toHaveBeenCalledWith(OUTSIDE_TRAVERSAL, expect.anything());
    expect(agent.prompts[0]!.params.prompt).toEqual([
      { type: 'resource', resource: { uri: pathToFileURL(NOTES).href, text: '# Spec\nhello', mimeType: 'text/markdown' } },
      { type: 'resource', resource: { uri: pathToFileURL(REL_IN_WORKSPACE).href, text: 'export const ok = 1;', mimeType: 'text/typescript' } },
      { type: 'resource_link', uri: pathToFileURL(OUTSIDE_TRAVERSAL).href, name: 'secret.ts' },
      { type: 'resource_link', uri: 'app://demo-app', name: 'Demo App' },
      { type: 'resource_link', uri: pathToFileURL(BIN).href, name: 'binary.txt' },
      { type: 'resource_link', uri: pathToFileURL(HUGE).href, name: 'huge.ts' },
      { type: 'resource_link', uri: pathToFileURL(PDF).href, name: 'doc.pdf' },
    ]);
    await session.close();

    // When embedTextAttachments is false (e.g. device-hosted remote workspace), never read local files.
    const remoteAgent = createFakeAgent({ agentCapabilities: { promptCapabilities: { embeddedContext: true } } });
    const remoteRead = vi.fn(async () => new TextEncoder().encode('should not read'));
    const { session: remoteSession } = await open(remoteAgent, { embedTextAttachments: false, readFile: remoteRead });
    await remoteSession.send({ type: 'user', content: [{ type: 'file', path: NOTES }] });
    await vi.waitFor(() => expect(remoteAgent.prompts).toHaveLength(1));
    expect(remoteRead).not.toHaveBeenCalled();
    expect(remoteAgent.prompts[0]!.params.prompt).toEqual([
      { type: 'resource_link', uri: pathToFileURL(NOTES).href, name: 'notes.md' },
    ]);
    await remoteSession.close();
  });
});

// Tier: unit. Production entry: `openAcpSession` (with `agentKind: 'antigravity'` and `pollSubagentRuns`).
// Gap: Agy `invoke_subagent` completes immediately on ACP with a `{ conversationId }` receipt while the
// child works asynchronously; Cindy must emit spawn, incremental progress, and terminal `agent_task_update`
// events (including `manage_subagents` kill).
describe('AcpSession Antigravity live subagent task updates', () => {
  it('emits spawn, deduplicated progress, and terminal completion updates from pollSubagentRuns', async () => {
    vi.useFakeTimers();
    try {
      const agent = createFakeAgent();
      let phase: 'running-1' | 'running-2' | 'completed' = 'running-1';
      const pollSubagentRuns = vi.fn(async () => {
        if (phase === 'running-1' || phase === 'running-2') {
          return [{
            childId: 'sub-conv-1',
            role: 'Independent Diff Reviewer',
            prompt: 'Review diff',
            status: 'running' as const,
            model: 'gemini-4-neon-xhigh',
            totalTokens: 12_000,
            toolUses: 3,
            lastToolName: 'read_file',
            summary: 'Checking session.ts',
            startedAt: 1_000,
            updatedAt: 5_000,
          }];
        }
        return [{
          childId: 'sub-conv-1',
          role: 'Independent Diff Reviewer',
          prompt: 'Review diff',
          status: 'completed' as const,
          model: 'gemini-4-neon-xhigh',
          totalTokens: 25_000,
          toolUses: 7,
          lastToolName: 'run_command',
          summary: 'NO P0/P1 FINDINGS',
          returnedResult: 'NO P0/P1 FINDINGS',
          startedAt: 1_000,
          updatedAt: 12_000,
          endedAt: 12_000,
        }];
      });

      const { session, events } = await open(agent, {
        agentKind: 'antigravity',
        continueWhileToolsPending: true,
        backgroundContinuationDelaysMs: { afterToolSettledMs: 25, afterThinkingMs: 40, afterTextMs: 15, pollMs: 20 },
        checkBackgroundActivity: async () => ({
          pendingReply: false,
          activeSubagents: phase !== 'completed',
        }),
        pollSubagentRuns,
      });
      await session.send({ type: 'user', content: 'review' });
      await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));

      agent.update({
        sessionUpdate: 'tool_call',
        toolCallId: 'call-sub-1',
        title: 'Run invoke_subagent',
        status: 'in_progress',
        rawInput: { TypeName: 'research', Role: 'Independent Diff Reviewer', Prompt: 'Review diff' },
      });
      agent.update({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-sub-1',
        status: 'completed',
        rawOutput: 'Created the following subagent:\n{"conversationId":"sub-conv-1"}',
      });

      const taskUpdates = () => events.filter((e) => e.type === 'agent_task_update');
      await vi.advanceTimersByTimeAsync(0);
      expect(taskUpdates()).toHaveLength(1);
      expect(taskUpdates()[0]?.data).toMatchObject({
        provider: 'antigravity',
        taskId: 'sub-conv-1',
        parentToolUseId: 'call-sub-1',
        status: 'running',
        title: 'Independent Diff Reviewer',
        subagentObservation: {
          kind: 'spawn',
          logicalSubagentId: 'sub-conv-1',
          parentToolUseId: 'call-sub-1',
          providerRunIds: ['sub-conv-1'],
        },
      });

      // Parent ends its turn while the child continues running in the background.
      agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.advanceTimersByTimeAsync(0);

      // Poll tick 1 emits progress while holding the turn open.
      await vi.advanceTimersByTimeAsync(25);
      expect(taskUpdates()).toHaveLength(2);
      expect(taskUpdates()[1]?.data).toMatchObject({
        status: 'running',
        model: 'gemini-4-neon-xhigh',
        lastToolName: 'read_file',
        summary: 'Checking session.ts',
        usage: { totalTokens: 12_000, toolUses: 3 },
        subagentObservation: { kind: 'progress', logicalSubagentId: 'sub-conv-1' },
      });

      // Poll tick 2 with identical snapshot emits no duplicate update.
      phase = 'running-2';
      await vi.advanceTimersByTimeAsync(25);
      expect(taskUpdates()).toHaveLength(2);

      // Poll tick 3 observes completion, emits terminal update with returnedResult,
      // and lets the background continuation settle the turn.
      phase = 'completed';
      await vi.advanceTimersByTimeAsync(50);
      expect(taskUpdates()).toHaveLength(3);
      expect(taskUpdates()[2]?.data).toMatchObject({
        status: 'completed',
        summary: 'NO P0/P1 FINDINGS',
        returnedResult: 'NO P0/P1 FINDINGS',
        usage: { totalTokens: 25_000, toolUses: 7 },
        subagentObservation: { kind: 'terminal', logicalSubagentId: 'sub-conv-1' },
      });

      expect(events.at(-1)?.type).toBe('done');
      await session.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('emits terminal stopped when manage_subagents kills a tracked child and ignores stale running snapshots', async () => {
    vi.useFakeTimers();
    try {
      const agent = createFakeAgent();
      const pollSubagentRuns = vi.fn(async () => [{
        childId: 'sub-kill-1',
        status: 'running' as const,
        startedAt: 1_000,
        updatedAt: 2_000,
      }]);
      const { session, events } = await open(agent, {
        agentKind: 'antigravity',
        backgroundContinuationDelaysMs: { pollMs: 20 },
        pollSubagentRuns,
      });
      await session.send({ type: 'user', content: 'kill subagent' });
      await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));

      agent.update({
        sessionUpdate: 'tool_call',
        toolCallId: 'call-sub-kill',
        title: 'Run invoke_subagent',
        status: 'completed',
        rawInput: { Role: 'Worker', Prompt: 'Work' },
        rawOutput: '{"conversationId":"sub-kill-1"}',
      });
      agent.update({
        sessionUpdate: 'tool_call',
        toolCallId: 'call-kill',
        title: 'Run manage_subagents',
        status: 'completed',
        rawInput: { Action: 'kill', ConversationIds: ['sub-kill-1'] },
      });

      const taskUpdates = () => events.filter((e) => e.type === 'agent_task_update');
      await vi.waitFor(() => expect(taskUpdates()).toHaveLength(2));
      expect(taskUpdates().map((e) => (e.data as { status?: string }).status)).toEqual(['running', 'stopped']);
      expect(taskUpdates()[1]?.data).toMatchObject({
        provider: 'antigravity',
        taskId: 'sub-kill-1',
        parentToolUseId: 'call-sub-kill',
        status: 'stopped',
        subagentObservation: { kind: 'terminal', logicalSubagentId: 'sub-kill-1' },
      });

      await vi.advanceTimersByTimeAsync(100);
      await Promise.resolve();
      expect(taskUpdates()).toHaveLength(2);
      agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
      await session.close();
    } finally {
      vi.useRealTimers();
    }
  });

  // 测试价值
  // - 生产入口与可观察结果：AcpSession.send → session/update(invoke_subagent / agent_message_chunk / usage_update) → AcpSession.events；
  //   验证当 agy 因存在已汇报但未 kill 的 idle subagent 而持续挂起在途 `session/prompt` 时，
  //   会话在最终回复与关闭 `usage_update` 后的 `afterTextMs` 静默窗口结束时正常结算 `done`，
  //   后续 `session.send()` 可启动新轮次且延迟返回的旧 `session/prompt` 不会触发重复结算或干扰新轮次。
  // - Bug／规则依据：Agy 1.5.16 在存在 `SUBAGENT_STATE_ALIVE` 空闲子代理时不返回 `end_turn`，导致任务在已输出最终回复后一直卡在运行中直至 15 分钟超时报错。
  // - 现有覆盖缺口：现有用例均在 `session/prompt` 返回 `end_turn` 后才走后台结算，未覆盖在途 `session/prompt` 不返回但子代理已空闲的场景。
  // - 最小失败输入：带 `replyEndsWithUsageUpdate: true`、`checkBackgroundActivity` 返回 `{ pendingReply: false, activeSubagents: false }` 且 `session/prompt` 保持未 resolve 的回合。
  // - tier：unit（fake ACP transport + fake timers，无外部进程或网络）。
  // Tier: unit (fake transport + fake timers). Production entry: `openAcpSession` with
  // `endTurnCoversBackgroundWork` (Agy passes it for agy >= 1.5.19).
  // Basis: recorded agy 1.5.20 traces (2026-12-01): after `invoke_subagent` the parent said
  // "delegated" (12 s), relayed the subagent's answer (17 s) and agy returned `end_turn` with the
  // turn's only usage at 28 s; a backgrounded `sleep 12` likewise ended the prompt only after it
  // finished. Gap: the legacy inference settled such turns early without usage (all tokens lost)
  // or held them after `end_turn` on stale latches (up to 30 min).
  describe('when end_turn already covers background work (agy >= 1.5.19)', () => {
    const subagentTrace = (agent: FakeAgent) => {
      agent.update({
        sessionUpdate: 'tool_call', toolCallId: 'call-sub', title: 'Run invoke_subagent', name: 'invoke_subagent', kind: 'other',
        status: 'in_progress', rawInput: { Prompt: 'Reply with the number 4 and nothing else.', Role: 'Number Responder', TypeName: 'self' },
      });
      agent.update({ sessionUpdate: 'tool_call_update', toolCallId: 'call-sub', status: 'completed', rawOutput: '{"conversationId":"sub-1"}' });
      agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'delegated' } });
      agent.update({ sessionUpdate: 'usage_update', used: 11_252, size: 1_048_576 });
      agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\n\nThe subagent replied: 4' } });
      agent.update({ sessionUpdate: 'usage_update', used: 11_409, size: 1_048_576 });
    };
    const USAGE = { inputTokens: 15_484, outputTokens: 256, cachedReadTokens: 17_777, cachedWriteTokens: 0, thoughtTokens: 202, totalTokens: 33_517 };

    it('waits for the agent to end the prompt and keeps the usage it reports, instead of settling early', async () => {
      vi.useFakeTimers();
      try {
        const agent = createFakeAgent();
        const { session, events } = await open(agent, {
          agentKind: 'antigravity', steerByPrompt: true, continueWhileToolsPending: true, replyEndsWithUsageUpdate: true,
          backgroundContinuationDelaysMs: { afterTextMs: 100, pollMs: 40 },
          checkBackgroundActivity: async () => ({ pendingReply: false, activeSubagents: false, hasIdleAliveSubagents: true }),
          endTurnCoversBackgroundWork: () => true,
        });
        await session.send({ type: 'user', content: 'delegate' });
        await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
        subagentTrace(agent);
        await vi.advanceTimersByTimeAsync(11_000);
        expect(events.some(event => event.type === 'done')).toBe(false);
        expect(session.isTurnRunning()).toBe(true);
        agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn', usage: USAGE });
        await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
        expect(events.at(-1)?.data).toMatchObject({ status: 'completed', usage: { inputTokens: 15_484, outputTokens: 256, cacheReadTokens: 17_777 } });
      } finally {
        vi.useRealTimers();
      }
    });

    it('ends the turn at end_turn even when stale native state still lists a subagent', async () => {
      const agent = createFakeAgent();
      const { session, events } = await open(agent, {
        agentKind: 'antigravity', steerByPrompt: true, continueWhileToolsPending: true, replyEndsWithUsageUpdate: true,
        checkBackgroundActivity: async () => ({ pendingReply: false, activeSubagents: true }),
        endTurnCoversBackgroundWork: () => true,
      });
      await session.send({ type: 'user', content: 'delegate' });
      await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
      subagentTrace(agent);
      agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn', usage: USAGE });
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
      expect(session.isTurnRunning()).toBe(false);
    });

    // Review P1 (2026-12-01): native state can keep a stuck child "active" forever; the postponement
    // had no ceiling, so a hung turn stayed running (and its ~310 MB of agy processes pinned).
    it('stops postponing the inactivity timeout after the background ceiling', async () => {
      vi.useFakeTimers();
      try {
        const agent = createFakeAgent();
        const { session, events } = await open(agent, {
          agentKind: 'antigravity', steerByPrompt: true, continueWhileToolsPending: true,
          promptInactivityTimeoutMs: 1_000, backgroundCommandHoldMaxMs: 5_000,
          checkBackgroundActivity: async () => ({ pendingReply: false, activeSubagents: true }),
          endTurnCoversBackgroundWork: () => true,
        });
        await session.send({ type: 'user', content: 'delegate' });
        await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
        await vi.advanceTimersByTimeAsync(4_500);
        expect(events.some(event => event.type === 'error')).toBe(false);
        await vi.advanceTimersByTimeAsync(3_000);
        await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'error', data: { reason: 'acp-prompt-timeout' } }));
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not cancel a quiet prompt for inactivity while a subagent is still working', async () => {
      vi.useFakeTimers();
      try {
        let active = true;
        const agent = createFakeAgent();
        const { session, events } = await open(agent, {
          agentKind: 'antigravity', steerByPrompt: true, continueWhileToolsPending: true,
          promptInactivityTimeoutMs: 1_000,
          checkBackgroundActivity: async () => ({ pendingReply: false, activeSubagents: active }),
          endTurnCoversBackgroundWork: () => true,
        });
        await session.send({ type: 'user', content: 'delegate a long review' });
        await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
        await vi.advanceTimersByTimeAsync(3_500);
        expect(events.some(event => event.type === 'error')).toBe(false);
        active = false;
        await vi.advanceTimersByTimeAsync(1_100);
        await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'error', data: { reason: 'acp-prompt-timeout' } }));
      } finally {
        vi.useRealTimers();
      }
    });

    // Review P2 (2026-12-01): the ceiling counted from the first quiet watchdog expiry, so a
    // subagent visibly making progress (tool uses rising) was still cancelled at 15 + 30 min.
    it('restarts the inactivity ceiling while a tracked subagent keeps making progress', async () => {
      vi.useFakeTimers();
      try {
        let toolUses = 1;
        let progressing = true;
        const agent = createFakeAgent();
        const { session, events } = await open(agent, {
          agentKind: 'antigravity', steerByPrompt: true, continueWhileToolsPending: true,
          promptInactivityTimeoutMs: 1_000, backgroundCommandHoldMaxMs: 5_000,
          backgroundContinuationDelaysMs: { pollMs: 500 },
          endTurnCoversBackgroundWork: () => true,
          pollSubagentRuns: async () => {
            if (progressing) toolUses += 1;
            return [{ childId: 'sub-1', status: 'running' as const, toolUses, startedAt: 1_000, updatedAt: 2_000 }];
          },
        });
        await session.send({ type: 'user', content: 'delegate a long review' });
        await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
        agent.update({
          sessionUpdate: 'tool_call', toolCallId: 's1', title: 'Run invoke_subagent', name: 'invoke_subagent', kind: 'other',
          status: 'in_progress', rawInput: { Prompt: 'review', Role: 'Reviewer', TypeName: 'self' },
        });
        agent.update({ sessionUpdate: 'tool_call_update', toolCallId: 's1', status: 'completed', rawOutput: '{"conversationId":"sub-1"}' });
        // Well past timeout + ceiling (6 s) with the subagent progressing every poll.
        await vi.advanceTimersByTimeAsync(9_000);
        expect(events.some(event => event.type === 'error')).toBe(false);
        // Progress stops: the ceiling now runs out.
        progressing = false;
        await vi.advanceTimersByTimeAsync(8_000);
        await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'error', data: { reason: 'acp-prompt-timeout' } }));
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('settles an in-flight prompt kept open by idle subagents after final reply + usage_update and ignores late resolution', async () => {
    vi.useFakeTimers();
    try {
      let state: { pendingReply: boolean; activeSubagents: boolean | null } = { pendingReply: false, activeSubagents: false };
      let trackedStatus: 'running' | 'completed' = 'running';
      const agent = createFakeAgent();
      const { session, events } = await open(agent, {
        agentKind: 'antigravity',
        steerByPrompt: true,
        continueWhileToolsPending: true,
        replyEndsWithUsageUpdate: true,
        backgroundContinuationDelaysMs: { afterTextMs: 100, pollMs: 40 },
        checkBackgroundActivity: async () => state,
        pollSubagentRuns: async () => [{
          childId: 'sub-idle-1',
          status: trackedStatus,
          startedAt: 1_000,
          updatedAt: 2_000,
          ...(trackedStatus === 'completed' ? { endedAt: 2_000, returnedResult: 'PASS' } : {}),
        }],
      });

      await session.send({ type: 'user', content: 'review and push' });
      await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));

      agent.update({
        sessionUpdate: 'tool_call',
        toolCallId: 'call-sub-idle',
        title: 'Run invoke_subagent',
        status: 'completed',
        rawInput: { Role: 'Reviewer', Prompt: 'Review diff' },
        rawOutput: '{"conversationId":"sub-idle-1"}',
      });
      agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'All pushed and verified.' } });
      agent.update({ sessionUpdate: 'usage_update', used: 1_200, size: 100_000 });

      // Tracked subagent snapshot is still `running`, so do not settle yet.
      await vi.advanceTimersByTimeAsync(110);
      expect(session.isTurnRunning()).toBe(true);
      expect(events.some(e => e.type === 'done')).toBe(false);

      // Once tracked snapshot flips to completed, the re-scheduled check settles the turn.
      trackedStatus = 'completed';
      await vi.advanceTimersByTimeAsync(50);
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
      expect(events.at(-1)?.data).toMatchObject({ status: 'completed', result: 'All pushed and verified.' });
      expect(session.isTurnRunning()).toBe(false);

      // Sending a follow-up turn works cleanly, and late resolution of prompt 1 is a no-op.
      await session.send({ type: 'user', content: 'next question' });
      await vi.waitFor(() => expect(agent.prompts).toHaveLength(2));
      agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.advanceTimersByTimeAsync(20);
      expect(session.isTurnRunning()).toBe(true);
      expect(events.filter(e => e.type === 'done')).toHaveLength(1);

      agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Second answer.' } });
      agent.prompts[1]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.waitFor(() => expect(events.filter(e => e.type === 'done')).toHaveLength(2));
      expect(events.at(-1)?.data).toMatchObject({ status: 'completed', result: 'Second answer.' });
      await session.close();
    } finally {
      vi.useRealTimers();
    }
  });

  // 测试价值
  // - 生产入口与可观察结果：AcpSession.send → session/update → AcpSession.isTurnRunning / events；
  //   验证在途空闲子代理兜底不会在无子代理（`activeSubagents: null`）、子代理仍在运行（`activeSubagents: true`）、
  //   仍有未读唤醒（`pendingReply: true`）、非守护工具进行中、`schedule` 定时器已启动、
  //   或静默窗口内出现新思考/工具时误结束回合。
  // - Bug／规则依据：兜底结算必须严格限定在「存在原生子代理记录且全部已汇报/终态」的场景，避免截断普通多步调用、后台命令或定时任务。
  // - 现有覆盖缺口：新增在途结算分支的负向边界条件尚未被现有测试覆盖。
  // - 最小失败输入：上述任一阻断条件成立时发送 `agent_message_chunk` + `usage_update` 并推进超过 `afterTextMs`。
  // - tier：unit（fake ACP transport + fake timers，无外部进程或网络）。
  it('does not settle an in-flight prompt early without idle-only subagents or while tools/schedule/new activity are pending', async () => {
    vi.useFakeTimers();
    try {
      let state: { pendingReply: boolean; activeSubagents: boolean | null } = { pendingReply: false, activeSubagents: null };
      const agent = createFakeAgent();
      const { session, events } = await open(agent, {
        agentKind: 'antigravity',
        continueWhileToolsPending: true,
        replyEndsWithUsageUpdate: true,
        backgroundContinuationDelaysMs: { afterTextMs: 100, pollMs: 40 },
        checkBackgroundActivity: async () => state,
      });

      await session.send({ type: 'user', content: 'guarded turn' });
      await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));

      // 1. activeSubagents === null (no subagent records on disk) must NEVER settle early.
      agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Step 1.' } });
      agent.update({ sessionUpdate: 'usage_update', used: 200, size: 100_000 });
      await vi.advanceTimersByTimeAsync(200);
      expect(session.isTurnRunning()).toBe(true);

      // 2. activeSubagents === true (child still running) must not settle.
      state = { pendingReply: false, activeSubagents: true };
      agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Waiting on child.' } });
      agent.update({ sessionUpdate: 'usage_update', used: 300, size: 100_000 });
      await vi.advanceTimersByTimeAsync(200);
      expect(session.isTurnRunning()).toBe(true);

      // 3. pendingReply === true (unread wake in parent inbox) must not settle.
      state = { pendingReply: true, activeSubagents: false };
      agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hold on.' } });
      agent.update({ sessionUpdate: 'usage_update', used: 400, size: 100_000 });
      await vi.advanceTimersByTimeAsync(200);
      expect(session.isTurnRunning()).toBe(true);

      // 4. New thought arriving within afterTextMs cancels the settle timer even when state is clear.
      state = { pendingReply: false, activeSubagents: false };
      agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Checking more...' } });
      agent.update({ sessionUpdate: 'usage_update', used: 500, size: 100_000 });
      await vi.advanceTimersByTimeAsync(50);
      agent.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Wait, check one more file' } });
      await vi.advanceTimersByTimeAsync(200);
      expect(session.isTurnRunning()).toBe(true);

      // 5. Pending non-daemon tool blocks settlement even after text + usage_update.
      agent.update({ sessionUpdate: 'tool_call', toolCallId: 'bg-cmd', title: 'Run build', kind: 'execute', status: 'in_progress' });
      agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Build running...' } });
      agent.update({ sessionUpdate: 'usage_update', used: 600, size: 100_000 });
      await vi.advanceTimersByTimeAsync(200);
      expect(session.isTurnRunning()).toBe(true);
      agent.update({ sessionUpdate: 'tool_call_update', toolCallId: 'bg-cmd', status: 'completed' });

      // 6. A non-subagent async launcher (`schedule`) blocks in-flight idle settlement.
      agent.update({
        sessionUpdate: 'tool_call',
        toolCallId: 'sched-in-flight',
        title: 'Run schedule',
        status: 'completed',
        rawInput: { DurationSeconds: 60, Prompt: 'check later' },
      });
      agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Timer scheduled.' } });
      agent.update({ sessionUpdate: 'usage_update', used: 700, size: 100_000 });
      await vi.advanceTimersByTimeAsync(200);
      expect(session.isTurnRunning()).toBe(true);
      expect(events.some(e => e.type === 'done')).toBe(false);

      agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
      await session.close();
    } finally {
      vi.useRealTimers();
    }
  });

  // 测试价值
  // - 生产入口与可观察结果：AcpSession.send → session/update(tool_call / tool_call_update) → events；
  //   验证 Agy Orchestrator 发射的 `Run update_steps` 被转换为去重后的 `update_plan` 卡片快照，且不再泄露原始 `tool_use` / `tool_result`。
  // - Bug／规则依据：Agy 1.5.18 Orchestrator 使用工具调用 `update_steps` 而非原生 `sessionUpdate: 'plan'`。
  // - 现有覆盖缺口：仅测试过 `sessionUpdate: 'plan'`，未测试 `Run update_steps` 翻译、状态映射与重复抑制。
  // - 最小失败输入：`tool_call` title `'Run update_steps'` 附带 `rawInput.steps`。
  // - tier：unit（fake ACP transport）。
  it('translates Orchestrator update_steps tool calls into deduplicated update_plan snapshots', async () => {
    const agent = createFakeAgent();
    const { session, events, ended } = await open(agent);
    await session.send({ type: 'user', content: 'Orchestrate task' });

    const stepsV1 = [
      { title: 'Draft implementation plan', status: 'in_progress' },
      { title: 'Edit target file', status: 'pending' },
    ];
    agent.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'steps-1',
      title: 'Run update_steps',
      kind: 'other',
      status: 'in_progress',
      rawInput: { steps: stepsV1 },
    });
    // Completing the same tool call with unchanged steps must not duplicate the plan snapshot.
    agent.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'steps-1',
      status: 'completed',
      rawInput: { steps: stepsV1 },
    });
    // Late title-less trailing update on an already-completed update_steps call must stay suppressed.
    agent.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'steps-1',
      status: 'completed',
      rawOutput: { ok: true },
    });
    agent.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'steps-2',
      title: 'Run update_steps',
      kind: 'other',
      status: 'completed',
      rawInput: {
        steps: [
          { title: 'Draft implementation plan', status: 'done' },
          { title: 'Edit target file', status: 'in_progress' },
        ],
      },
    });

    await session.close();
    await ended;

    const toolUses = events.filter(e => e.type === 'tool_use').map(e => e.data as AcpRecord);
    const toolResults = events.filter(e => e.type === 'tool_result');
    expect(toolUses).toMatchObject([
      {
        toolName: 'update_plan',
        input: {
          plan: [
            { step: 'Draft implementation plan', status: 'in_progress' },
            { step: 'Edit target file', status: 'pending' },
          ],
        },
      },
      {
        toolName: 'update_plan',
        input: {
          plan: [
            { step: 'Draft implementation plan', status: 'completed' },
            { step: 'Edit target file', status: 'in_progress' },
          ],
        },
      },
    ]);
    expect(toolUses[0]?.toolUseId).toBe(toolUses[1]?.toolUseId);
    expect(toolResults).toHaveLength(0);
  });

  // 测试价值
  // - 生产入口与可观察结果：AcpSession.send → probeBackgroundActivity → AcpSession.isTurnRunning；
  //   验证存在已结束子代理但 `hasIdleAliveSubagents: false` 时不会误触发在途空闲结算，仅当存在存活空闲子代理且回包就绪时才提前结算。
  // - Bug／规则依据：Orchestrator 或同会话早期子代理结束后，残留终态记录不应截断后续 Planner/Executor 阶段过渡。
  // - 现有覆盖缺口：`hasIdleAliveSubagents` 新增字段尚未在 AcpSession 层验证。
  // - 最小失败输入：`{ pendingReply: false, activeSubagents: false, hasIdleAliveSubagents: false }`。
  // - tier：unit（fake ACP transport + fake timers）。
  it('requires hasIdleAliveSubagents !== false and clear transcript step before settling an in-flight prompt early without blocking explicit end_turn', async () => {
    vi.useFakeTimers();
    try {
      let state: {
        pendingReply: boolean;
        hasPendingTranscriptStep: boolean;
        activeSubagents: boolean | null;
        hasIdleAliveSubagents: boolean;
      } = { pendingReply: false, hasPendingTranscriptStep: false, activeSubagents: false, hasIdleAliveSubagents: false };
      const agent = createFakeAgent();
      const { session, events } = await open(agent, {
        agentKind: 'antigravity',
        continueWhileToolsPending: true,
        replyEndsWithUsageUpdate: true,
        backgroundContinuationDelaysMs: { afterTextMs: 100, pollMs: 40 },
        checkBackgroundActivity: async () => state,
      });

      await session.send({ type: 'user', content: 'orchestrated prompt' });
      await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));

      agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Phase 1 transition.' } });
      agent.update({ sessionUpdate: 'usage_update', used: 200, size: 100_000 });
      await vi.advanceTimersByTimeAsync(200);
      expect(session.isTurnRunning()).toBe(true);
      expect(events.some(e => e.type === 'done')).toBe(false);

      // An idle alive child alone is still blocked when transcript tail is mid-step.
      state = { pendingReply: false, hasPendingTranscriptStep: true, activeSubagents: false, hasIdleAliveSubagents: true };
      agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Waiting for next step.' } });
      agent.update({ sessionUpdate: 'usage_update', used: 300, size: 100_000 });
      await vi.advanceTimersByTimeAsync(200);
      expect(session.isTurnRunning()).toBe(true);
      expect(events.some(e => e.type === 'done')).toBe(false);

      // Explicit end_turn settles immediately even while hasPendingTranscriptStep is true.
      agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.waitFor(() => expect(events.filter(e => e.type === 'done')).toHaveLength(1));
      expect(session.isTurnRunning()).toBe(false);
      await session.close();
    } finally {
      vi.useRealTimers();
    }
  });

  // 测试价值
  // - 生产入口与可观察结果：AcpSession.send → session/update(invoke_subagent / tool / text) → session/prompt(end_turn) → AcpSession.isTurnRunning / events；
  //   验证同一轮中在途子代理已经完成（经由在途活跃观测或晚于发起时刻的磁盘完成时间戳）时，
  //   `session/prompt` 返回 `end_turn` 立即结束回合而非卡死在 30 分钟后台等待，同时仍保护新拉起尚未落盘的子代理与未结束的后台工具。
  // - Bug／规则依据：真实线上复现（2026-11-30，`i6h3872n5i6fcoiwc8hfm0b9`）：同轮拉起的子代理汇报完成后，`awaitingSubagentLaunch` 未清零，
  //   `settleLease` 跳过磁盘探测并以 `observedActiveSubagents = false` 进入 30 分钟后台等待，导致任务在全部工作结束后仍长期显示「运行中」。
  // - 现有覆盖缺口：现有用例只覆盖「`invoke_subagent` 后立刻 `end_turn`」与「`session/prompt` 挂起不返回」，未覆盖子代理在途完成后再返回 `end_turn` 的路径。
  // - 最小失败输入：同轮调用 `Run invoke_subagent`、子代理在途完成（`activeSubagents: false`）后 `session/prompt` 返回 `end_turn`。
  // - tier：unit（fake ACP transport + fake timers，无外部进程或网络）。
  it('settles cleanly when end_turn lands after an in-flight subagent already finished without prematurely ending fresh launches', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-11-30T14:19:23.000Z'));
      let state: {
        pendingReply: boolean;
        hasPendingTranscriptStep?: boolean;
        activeSubagents: boolean | null;
        hasIdleAliveSubagents?: boolean;
        latestSubagentFinishedAtMs?: number;
      } = { pendingReply: false, activeSubagents: true, hasIdleAliveSubagents: false };
      let childSnapshotStatus: 'running' | 'completed' = 'running';
      const agent = createFakeAgent();
      const { session, events } = await open(agent, {
        agentKind: 'antigravity',
        steerByPrompt: true,
        continueWhileToolsPending: true,
        replyEndsWithUsageUpdate: true,
        backgroundCommandHoldMaxMs: 30 * 60_000,
        backgroundContinuationDelaysMs: { afterToolSettledMs: 30, afterThinkingMs: 40, afterTextMs: 50, pollMs: 40 },
        checkBackgroundActivity: async () => state,
        pollSubagentRuns: async () => [{
          childId: 'sub-in-flight-1',
          status: childSnapshotStatus,
          startedAt: Date.now() - 500,
          updatedAt: Date.now(),
          ...(childSnapshotStatus === 'completed' ? { endedAt: Date.now(), returnedResult: 'NO P0/P1' } : {}),
        }],
      });

      // 1. Observed active during in-flight turn (even without childId in invoke_subagent output),
      // then child completes, parent runs follow-up work, and prompt resolves end_turn.
      await session.send({ type: 'user', content: 'commit and push' });
      await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
      agent.update({ sessionUpdate: 'tool_call', toolCallId: 'sub-1', title: 'Run invoke_subagent', status: 'completed' });
      agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Waiting for review.' } });
      agent.update({ sessionUpdate: 'usage_update', used: 1_000, size: 100_000 });
      await vi.advanceTimersByTimeAsync(60); // in-flight check sees activeSubagents: true and adopts running child
      expect(session.isTurnRunning()).toBe(true);

      // Subagent finishes while session/prompt is still open; parent pushes and resolves end_turn.
      await vi.advanceTimersByTimeAsync(5_000);
      state = { pendingReply: false, activeSubagents: false, hasIdleAliveSubagents: true };
      childSnapshotStatus = 'completed';
      await vi.advanceTimersByTimeAsync(60); // subagent snapshot flips to completed
      agent.update({ sessionUpdate: 'tool_call', toolCallId: 'push-1', title: 'git push', status: 'completed' });
      agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Pushed.' } });
      agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.advanceTimersByTimeAsync(100);
      await vi.waitFor(() => expect(events.filter(e => e.type === 'done')).toHaveLength(1));
      expect(session.isTurnRunning()).toBe(false);
      expect(events.at(-1)?.data).toMatchObject({ status: 'completed', result: 'Pushed.' });

      // 2. Fast-finishing subagent never polled while running: latestSubagentFinishedAtMs >= launch start proves completion.
      await session.send({ type: 'user', content: 'quick subagent' });
      await vi.waitFor(() => expect(agent.prompts).toHaveLength(2));
      const launch2At = Date.now();
      agent.update({ sessionUpdate: 'tool_call', toolCallId: 'sub-2', title: 'Run invoke_subagent', status: 'completed' });
      await vi.advanceTimersByTimeAsync(500);
      state = {
        pendingReply: false,
        activeSubagents: false,
        hasIdleAliveSubagents: true,
        latestSubagentFinishedAtMs: launch2At + 400,
      };
      agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Quick done.' } });
      agent.prompts[1]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.advanceTimersByTimeAsync(100);
      await vi.waitFor(() => expect(events.filter(e => e.type === 'done')).toHaveLength(2));
      expect(session.isTurnRunning()).toBe(false);

      // 3. Guard: a freshly launched second subagent whose file has not hit disk yet (stale older finish timestamp)
      // must STILL hold the turn open until it runs and completes.
      await session.send({ type: 'user', content: 'fresh launch guard' });
      await vi.waitFor(() => expect(agent.prompts).toHaveLength(3));
      const launch3At = Date.now();
      state = {
        pendingReply: false,
        activeSubagents: false,
        hasIdleAliveSubagents: true,
        latestSubagentFinishedAtMs: launch3At - 1_000, // stale finish from turn 2
      };
      agent.update({ sessionUpdate: 'tool_call', toolCallId: 'sub-3', title: 'Run invoke_subagent', status: 'completed' });
      agent.prompts[2]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.advanceTimersByTimeAsync(200);
      expect(session.isTurnRunning()).toBe(true);
      expect(events.filter(e => e.type === 'done')).toHaveLength(2);

      // Once the new child finishes after launch3At, polling settles cleanly.
      state = {
        pendingReply: false,
        activeSubagents: false,
        hasIdleAliveSubagents: true,
        latestSubagentFinishedAtMs: launch3At + 300,
      };
      await vi.advanceTimersByTimeAsync(100);
      await vi.waitFor(() => expect(events.filter(e => e.type === 'done')).toHaveLength(3));
      expect(session.isTurnRunning()).toBe(false);

      // 4. Stale finished subagent + pending background tool on end_turn settles once the tool completes.
      await session.send({ type: 'user', content: 'finished subagent plus bg push' });
      await vi.waitFor(() => expect(agent.prompts).toHaveLength(4));
      const launch4At = Date.now();
      agent.update({ sessionUpdate: 'tool_call', toolCallId: 'sub-4', title: 'Run invoke_subagent', status: 'completed' });
      await vi.advanceTimersByTimeAsync(200);
      state = {
        pendingReply: false,
        activeSubagents: false,
        hasIdleAliveSubagents: true,
        latestSubagentFinishedAtMs: launch4At + 150,
      };
      agent.update({ sessionUpdate: 'tool_call', toolCallId: 'bg-push-4', title: 'git push', status: 'in_progress' });
      agent.prompts[3]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.advanceTimersByTimeAsync(80);
      expect(session.isTurnRunning()).toBe(true);
      agent.update({ sessionUpdate: 'tool_call_update', toolCallId: 'bg-push-4', status: 'completed' });
      await vi.advanceTimersByTimeAsync(100);
      await vi.waitFor(() => expect(events.filter(e => e.type === 'done')).toHaveLength(4));
      expect(session.isTurnRunning()).toBe(false);

      await session.close();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('AcpSession background wait yielding & steer flush', () => {
  // 测试价值
  // - 生产入口与可观察结果：AcpSession.send / events / yieldBackgroundTurnForQueuedInput / Session.yieldBackgroundTurnForQueuedInput；
  //   验证 Mode 1A（`schedule` + `end_turn`）只发射一次 `backgroundHoldYieldable: true` 且可让渡给下一个 `send`，
  //   但在存在未完成非守护工具或未决交互时拒绝让渡。
  // - Bug／规则依据：Agy `schedule` 等待期 `isTurnRunning()` 持续为真会阻塞跨任务回执出队；仅空闲等待窗口才允许让渡。
  // - 现有覆盖缺口：既有后台等待用例仅验证了定时/唤醒自动结算，未验证外部队列主动让渡及安全阻断条件。
  // - 最小失败输入：`schedule` 后 `end_turn` 期间调用 `yieldBackgroundTurnForQueuedInput()`，以及有活跃 tool / open permission 时的对比。
  // - tier：unit（fake ACP transport + fake timers）。
  it('yields Mode 1A schedule holds once ready while staying guarded against active tools and open interactions', async () => {
    vi.useFakeTimers();
    try {
      const state: { pendingReply: boolean; activeSubagents: boolean | null } = {
        pendingReply: false,
        activeSubagents: false,
      };
      const agent = createFakeAgent();
      const { session, events } = await open(agent, {
        agentKind: 'antigravity',
        permissionMode: 'ask',
        continueWhileToolsPending: true,
        replyEndsWithUsageUpdate: true,
        backgroundContinuationDelaysMs: { afterToolSettledMs: 5_000, afterThinkingMs: 5_000, afterTextMs: 100, pollMs: 40 },
        checkBackgroundActivity: async () => state,
      });

      await session.send({ type: 'user', content: 'schedule work' });
      await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
      agent.update({
        sessionUpdate: 'tool_call',
        toolCallId: 'sched-1a',
        title: 'Run schedule',
        status: 'completed',
        rawInput: { DurationSeconds: 60, Prompt: 'check later' },
      });
      agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.waitFor(() =>
        expect(
          events.filter(e => e.type === 'status' && (e.data as { backgroundHoldYieldable?: boolean })?.backgroundHoldYieldable === true),
        ).toHaveLength(1),
      );
      // Repeated background polls must not spam duplicate yieldable status events.
      await vi.advanceTimersByTimeAsync(120);
      expect(
        events.filter(e => e.type === 'status' && (e.data as { backgroundHoldYieldable?: boolean })?.backgroundHoldYieldable === true),
      ).toHaveLength(1);

      // An open permission prompt blocks yielding until resolved.
      let releasePerm!: (d: InteractionDecision) => void;
      session.setInteractionResolver(() => new Promise<InteractionDecision>(resolve => { releasePerm = resolve; }));
      const permPromise = agent.requestPermission({
        toolCall: { toolCallId: 'perm-1', title: 'Check file', kind: 'execute', status: 'pending' },
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
      });
      await vi.waitFor(() => expect(releasePerm).toBeDefined());
      expect(session.yieldBackgroundTurnForQueuedInput()).toBe(false);
      releasePerm({ kind: 'permission', behavior: 'allow' });
      await permPromise;
      agent.update({ sessionUpdate: 'tool_call_update', toolCallId: 'perm-1', status: 'completed' });
      await vi.advanceTimersByTimeAsync(1);

      // Once clear again, yielding finishes the held turn cleanly and allows a new turn immediately.
      expect(session.yieldBackgroundTurnForQueuedInput()).toBe(true);
      await vi.waitFor(() => expect(events.filter(e => e.type === 'done')).toHaveLength(1));
      expect(session.isTurnRunning()).toBe(false);

      await session.send({ type: 'user', content: 'queued reply arrived' });
      await vi.waitFor(() => expect(agent.prompts).toHaveLength(2));

      // Pending non-daemon tool blocks yielding even after end_turn.
      agent.update({ sessionUpdate: 'tool_call', toolCallId: 'bg-bash', title: 'Build', kind: 'execute', status: 'in_progress' });
      agent.prompts[1]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.advanceTimersByTimeAsync(50);
      expect(session.isTurnRunning()).toBe(true);
      expect(session.yieldBackgroundTurnForQueuedInput()).toBe(false);

      await session.close();
    } finally {
      vi.useRealTimers();
    }
  });

  // 测试价值
  // - 生产入口与可观察结果：AcpSession.send → session/update(schedule + text + usage_update) → AcpSession.yieldBackgroundTurnForQueuedInput；
  //   验证 Mode 1B（在途 `session/prompt` 挂起）在保持非自动结束的同时发射 `backgroundHoldYieldable: true` 并允许让渡，而新思考块会取消该窗口。
  // - Bug／规则依据：Agy 在调用 `schedule` 并输出等待文本后常不返回 `end_turn`；旧逻辑因 `!hasAwaitingOtherAsyncLaunch()` 跳过检测导致外部回复卡死。
  // - 现有覆盖缺口：已有 Mode 1B 测试仅断言不早结束，未覆盖 `schedule` 在途等待可被外部输入安全让渡及 `agent_thought_chunk` 取消让渡。
  // - 最小失败输入：在途 `session/prompt` 内完成 `Run schedule`、发送文本与 `usage_update` 并分别测试无干扰 vs 紧随思考块。
  // - tier：unit（fake ACP transport + fake timers）。
  it('marks in-flight schedule prompts yieldable after afterTextMs without auto-settling, and resets on new thought', async () => {
    vi.useFakeTimers();
    try {
      const state = { pendingReply: false, hasPendingTranscriptStep: false, activeSubagents: false };
      const agent = createFakeAgent();
      const { session, events } = await open(agent, {
        agentKind: 'antigravity',
        continueWhileToolsPending: true,
        replyEndsWithUsageUpdate: true,
        backgroundContinuationDelaysMs: { afterTextMs: 100, pollMs: 40 },
        checkBackgroundActivity: async () => state,
      });

      await session.send({ type: 'user', content: 'check remotes and wait' });
      await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));

      agent.update({
        sessionUpdate: 'tool_call',
        toolCallId: 'sched-1b',
        title: 'Run schedule',
        status: 'completed',
        rawInput: { DurationSeconds: 45, Prompt: 'poll remotes' },
      });
      agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Waiting 45s...' } });
      agent.update({ sessionUpdate: 'usage_update', used: 500, size: 100_000 });

      // New thought before afterTextMs cancels yieldability.
      await vi.advanceTimersByTimeAsync(50);
      agent.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Wait, checking one more thing' } });
      await vi.advanceTimersByTimeAsync(120);
      expect(session.yieldBackgroundTurnForQueuedInput()).toBe(false);
      expect(events.some(e => e.type === 'done')).toBe(false);

      // After emitting closing text + usage_update and waiting afterTextMs cleanly, hold becomes yieldable without auto-settling.
      agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Ready to wait.' } });
      agent.update({ sessionUpdate: 'usage_update', used: 650, size: 100_000 });
      await vi.advanceTimersByTimeAsync(110);
      expect(session.isTurnRunning()).toBe(true);
      expect(events.some(e => e.type === 'done')).toBe(false);
      expect(
        events.some(e => e.type === 'status' && (e.data as { backgroundHoldYieldable?: boolean })?.backgroundHoldYieldable === true),
      ).toBe(true);

      expect(session.yieldBackgroundTurnForQueuedInput()).toBe(true);
      await vi.waitFor(() => expect(events.filter(e => e.type === 'done')).toHaveLength(1));
      expect(session.isTurnRunning()).toBe(false);

      // Late RPC settlement of the yielded in-flight prompt is a no-op.
      agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.advanceTimersByTimeAsync(20);
      expect(events.filter(e => e.type === 'done')).toHaveLength(1);
      await session.close();
    } finally {
      vi.useRealTimers();
    }
  });

  // 测试价值
  // - 生产入口与可观察结果：AcpSession.send → agent_message_chunk → AcpSession.steer → AcpSession.events & ACP wire `session/prompt`；
  //   验证 `steer()` 在发送新的 `session/prompt` 之前先把在途文本收口为 `text { isFinal: true }`。
  // - Bug／规则依据：Agy `steer()` 未调用 `flushPending()` 会导致 steer 前的流式文本落入 steer 后的轮次。
  // - 现有覆盖缺口：既有 steer 用例未校验新 prompt 发出前的事件顺序中是否存在 `isFinal: true` 收口事件。
  // - 最小失败输入：流式 `agent_message_chunk` 后在同一个活跃 turn 上调用 `session.steer()`。
  // - tier：unit（fake ACP transport）。
  it('flushes buffered assistant text as isFinal before dispatching a steered prompt', async () => {
    const agent = createFakeAgent();
    const { session, events } = await open(agent, {
      agentKind: 'antigravity',
      steerByPrompt: true,
    });

    await session.send({ type: 'user', content: 'first prompt' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Pre-steer output' } });
    await vi.waitFor(() => expect(events.some(e => e.type === 'text')).toBe(true));

    await session.steer({ type: 'user', content: 'follow up steer' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(2));

    await vi.waitFor(() =>
      expect(
        events.filter(e => e.type === 'text' && (e.data as { isFinal?: boolean })?.isFinal === true),
      ).toHaveLength(1),
    );
    const finals = events.filter(
      e => e.type === 'text' && (e.data as { isFinal?: boolean })?.isFinal === true,
    );
    expect((finals[0]!.data as { text?: string }).text).toBe('Pre-steer output');

    agent.prompts[1]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(events.filter(e => e.type === 'done')).toHaveLength(1));
    await session.close();
  });
});

// Tier: unit. Production entry: `openAcpSession` with `readNativeCompactions` (wired by the Agy agent
// to its SQLite trajectory), `send`, `compact`, and the emitted AgentEvent stream.
// Basis: `agy acp` (1.5.16–1.5.18) compacts at about half of its 1M window without any ACP
// notification (antigravity-cli #1509, #1812); 14 real compactions on 2026-11-25..27 showed the
// context reading falling from about 520K to about 20K inside one turn. The checkpoint summary can
// tell the model evicted files are still loaded (antigravity-cli #1294).
// Gap: only manual `/compact` emitted `compact_boundary`; automatic ones were invisible and the
// next prompt carried no warning that earlier tool results are gone.
// Minimal failing inputs: a turn whose trajectory gains a CHECKPOINT step; a resumed session whose
// trajectory already holds one; a manual compaction followed by an ordinary turn.
describe('AcpSession native auto-compaction', () => {
  const CHECKPOINT = 23;
  /** In-memory trajectory: one step type per index, scanned like the SQLite reader does. */
  function trajectory(initial: number[] = []) {
    const steps = [...initial];
    const reads: number[] = [];
    return {
      steps,
      reads,
      reader: async (_sessionId: string, afterIndex: number) => {
        reads.push(afterIndex);
        const later = steps.map((type, idx) => ({ type, idx })).filter(s => s.idx > afterIndex && s.type === CHECKPOINT);
        return {
          lastIndex: steps.length - 1,
          checkpointCount: later.length,
          ...(later.length ? { lastCheckpointIndex: later.at(-1)!.idx } : {}),
        };
      },
    };
  }
  const textOf = (params: AcpRecord): string[] =>
    (params.prompt as Array<{ type: string; text?: string }>).map(block => block.text ?? '');

  it('marks an automatic compaction inside its turn and reminds the model once on the next prompt', async () => {
    const agent = createFakeAgent();
    const native = trajectory();
    const { session, events } = await open(agent, { readNativeCompactions: native.reader });

    await session.send({ type: 'user', content: 'Read the big log' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    agent.update({ sessionUpdate: 'usage_update', used: 577_554, size: 1_048_576 });
    native.steps.push(15, 132, CHECKPOINT, 15);
    agent.update({ sessionUpdate: 'usage_update', used: 19_280, size: 1_048_576 });
    agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done reading.' } });
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));

    const boundaries = events.filter(e => e.type === 'compact_boundary');
    expect(boundaries).toEqual([expect.objectContaining({
      data: { boundaryId: 'sess-1:2', trigger: 'auto', preTokens: 577_554, postTokens: 19_280 },
    })]);
    // Shown inside the turn it happened in, not as a background frame after `done`.
    expect(boundaries[0]!.turnScope).toBeUndefined();
    expect(events.findIndex(e => e.type === 'compact_boundary')).toBeLessThan(events.findIndex(e => e.type === 'done'));
    // The user's own prompt was untouched.
    expect(textOf(agent.prompts[0]!.params)).toEqual(['Read the big log']);

    // A slash command runs as typed; the reminder waits for the next ordinary prompt.
    await session.send({ type: 'user', content: '/review' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(2));
    expect(textOf(agent.prompts[1]!.params)).toEqual(['/review']);
    agent.prompts[1]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(events.filter(e => e.type === 'done')).toHaveLength(2));

    await session.send({ type: 'user', content: 'Is the fix applied?' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(3));
    expect(textOf(agent.prompts[2]!.params)).toEqual(['Is the fix applied?', AGY_POST_COMPACTION_NOTICE]);
    agent.prompts[2]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(events.filter(e => e.type === 'done')).toHaveLength(3));

    // One compaction, one marker, one reminder.
    await session.send({ type: 'user', content: 'Thanks' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(4));
    expect(textOf(agent.prompts[3]!.params)).toEqual(['Thanks']);
    agent.prompts[3]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(events.filter(e => e.type === 'done')).toHaveLength(4));
    expect(events.filter(e => e.type === 'compact_boundary')).toHaveLength(1);
    await session.close();
  });

  it('treats compactions from before a resume as history and does not report a manual compaction twice', async () => {
    const agent = createFakeAgent({
      agentCapabilities: { sessionCapabilities: { resume: {} } },
      handlers: { 'session/resume': () => ({}) },
    });
    const native = trajectory([15, CHECKPOINT, 15]);
    const { session, events } = await open(agent, {
      resumeSessionId: 'old-1',
      nativeCompactCommand: true,
      readNativeCompactions: native.reader,
    });
    agent.update({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact', description: 'Compact' }] }, 'old-1');
    await vi.waitFor(() => expect(session.capabilities.manualCompact?.supported).toBe(true));

    await session.send({ type: 'user', content: 'Continue' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    agent.update({ sessionUpdate: 'usage_update', used: 40_000, size: 1_048_576 }, 'old-1');
    native.steps.push(15);
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
    expect(textOf(agent.prompts[0]!.params)).toEqual(['Continue']);

    const compacting = session.compact();
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(2));
    native.steps.push(CHECKPOINT);
    agent.update({ sessionUpdate: 'usage_update', used: 6_000, size: 1_048_576 }, 'old-1');
    agent.prompts[1]!.settle.resolve({ stopReason: 'end_turn' });
    await compacting;

    await session.send({ type: 'user', content: 'Next' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(3));
    agent.prompts[2]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(events.filter(e => e.type === 'done').length).toBeGreaterThanOrEqual(2));

    expect(events.filter(e => e.type === 'compact_boundary').map(e => (e.data as { trigger: string }).trigger)).toEqual(['manual']);
    expect(textOf(agent.prompts[2]!.params)).toEqual(['Next']);
    await session.close();
  });

  it('changes nothing when the trajectory cannot be read', async () => {
    const agent = createFakeAgent();
    const { session, events } = await open(agent, { readNativeCompactions: async () => undefined });
    await session.send({ type: 'user', content: 'Hi' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    agent.update({ sessionUpdate: 'usage_update', used: 500_000, size: 1_048_576 });
    agent.update({ sessionUpdate: 'usage_update', used: 20_000, size: 1_048_576 });
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('done'));
    await session.send({ type: 'user', content: 'Again' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(2));
    expect(textOf(agent.prompts[1]!.params)).toEqual(['Again']);
    expect(events.some(e => e.type === 'compact_boundary')).toBe(false);
    await session.close();
  });
});

// Tier: unit (temp dir + in-process fake agy). Production entry: `openAcpSession` with host
// `turnChangeCapture` hooks (the files-changed card and its Undo).
// Basis: live agy 1.5.20 trace on 2026-12-01 — the diff on `session/request_permission` is only the
// edited snippet (`oldText: "epsilon"`), the completed `tool_call_update` carries the whole file.
// Treating the snippet as a preimage would make Undo replace the file with "epsilon".
// Gap: Agy tasks had no capture at all, so no files-changed card or Undo.
describe('AcpSession files-changed capture (Agy)', () => {
  const BODY = 'alpha\nbeta\nepsilon\n';
  const EDITED = 'alpha\nbeta\nEPSILON\n';

  async function setup(extra: Partial<OpenAcpSessionOptions> = {}) {
    const dir = await mkdtemp(join(tmpdir(), 'cindy-agy-capture-'));
    const file = join(dir, 'notes.txt');
    await writeFile(file, BODY);
    const calls: Array<{ hook: string; [key: string]: unknown }> = [];
    let seen: AgentEvent[] = [];
    const doneAtPreimage: boolean[] = [];
    const hooks = {
      beforeKnownFileWrite: vi.fn(async (input: Record<string, unknown>) => { calls.push({ hook: 'before', ...input }); }),
      recordKnownFilePreimage: vi.fn(async (input: Record<string, unknown>) => {
        doneAtPreimage.push(seen.some(event => event.type === 'done'));
        calls.push({ hook: 'preimage', ...input });
      }),
      noteOpaqueWrite: vi.fn((input: Record<string, unknown>) => { calls.push({ hook: 'opaque', ...input }); }),
    };
    const agent = createFakeAgent();
    const opened = await open(agent, { cwd: dir, captureSessionId: 'task-1', turnChangeCapture: hooks, permissionMode: 'ask', ...extra });
    seen = opened.events;
    opened.session.setInteractionResolver(async () => ({ kind: 'permission', behavior: 'allow' }) as InteractionDecision);
    await opened.session.send({ type: 'user', content: 'edit' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    const edit = (status: string, content?: unknown[]) => ({
      sessionUpdate: 'tool_call_update', toolCallId: 'e1', title: 'File notes.txt', name: 'edit_file', kind: 'edit', status,
      rawInput: { Path: file, Target: 'epsilon', Replacement: 'EPSILON' }, locations: [{ path: file }],
      ...(content ? { content } : {}),
    });
    const fullDiff = [{ type: 'diff', path: file, oldText: BODY, newText: EDITED }];
    return { dir, file, calls, hooks, agent, ...opened, edit, fullDiff, doneAtPreimage };
  }

  it('reads the file from disk when Cindy allows an edit, never the snippet diff', async () => {
    const t = await setup();
    try {
      const answer = await t.agent.requestPermission({
        toolCall: { ...t.edit('pending'), content: [{ type: 'diff', path: t.file, oldText: 'epsilon', newText: 'EPSILON' }] },
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
      });
      expect(answer).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
      await writeFile(t.file, EDITED);
      t.agent.update(t.edit('completed', t.fullDiff));
      t.agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.waitFor(() => expect(t.events.at(-1)?.type).toBe('done'));
      expect(t.calls).toEqual([{ hook: 'before', sessionId: 'task-1', provider: 'antigravity', cwd: t.dir, targetPath: t.file }]);
    } finally {
      await t.session.close();
      await rm(t.dir, { recursive: true, force: true });
    }
  });

  // Review P1 (2026-12-01): updates were judged on their own fields. agy completions may omit
  // `kind` (recorded subagent trace: `{ toolCallId, status, rawOutput }`), and failed or still
  // running commands and subagent launches were never reported, so a turn could be saved as
  // "complete" while Undo would leave command or subagent writes in place.
  it('judges completions by the merged tool state and reports every untrackable write', async () => {
    const t = await setup();
    try {
      await writeFile(t.file, EDITED);
      // Edit first seen with its kind; the completion carries only status and content.
      t.agent.update({ sessionUpdate: 'tool_call', toolCallId: 'e9', title: 'File notes.txt', name: 'edit_file', kind: 'edit', status: 'in_progress', rawInput: { Path: t.file } });
      t.agent.update({ sessionUpdate: 'tool_call_update', toolCallId: 'e9', status: 'completed', content: t.fullDiff });
      // A command that failed may still have written; a subagent edits outside this stream.
      t.agent.update({ sessionUpdate: 'tool_call', toolCallId: 'x9', title: 'Run sed', kind: 'execute', status: 'in_progress', rawInput: { CommandLine: "sed -i '' s/a/b/ notes.txt && false" } });
      t.agent.update({ sessionUpdate: 'tool_call_update', toolCallId: 'x9', status: 'failed' });
      t.agent.update({ sessionUpdate: 'tool_call', toolCallId: 's9', title: 'Run invoke_subagent', name: 'invoke_subagent', kind: 'other', status: 'in_progress', rawInput: { Prompt: 'edit files' } });
      // An edit that never completed with an exact diff before the turn ended.
      t.agent.update({ sessionUpdate: 'tool_call', toolCallId: 'e8', title: 'File other.txt', name: 'edit_file', kind: 'edit', status: 'in_progress', rawInput: { Path: join(t.dir, 'other.txt') } });
      t.agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.waitFor(() => expect(t.events.at(-1)?.type).toBe('done'));
      expect(t.calls.filter(call => call.hook === 'preimage')).toEqual([
        { hook: 'preimage', sessionId: 'task-1', provider: 'antigravity', cwd: t.dir, targetPath: t.file, beforeExists: true, beforeText: BODY, observedAtMs: expect.any(Number) },
      ]);
      expect(t.calls.filter(call => call.hook === 'opaque')).toHaveLength(3);
      expect(t.doneAtPreimage).toEqual([false]);
    } finally {
      await t.session.close();
      await rm(t.dir, { recursive: true, force: true });
    }
  });

  it('does not trust a "new file" diff (oldText null): Undo would delete an overwritten file', async () => {
    const t = await setup();
    try {
      await writeFile(t.file, EDITED);
      t.agent.update(t.edit('completed', [{ type: 'diff', path: t.file, oldText: null, newText: EDITED }]));
      t.agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.waitFor(() => expect(t.events.at(-1)?.type).toBe('done'));
      expect(t.calls.map(call => call.hook)).toEqual(['opaque']);
    } finally {
      await t.session.close();
      await rm(t.dir, { recursive: true, force: true });
    }
  });

  it('uses a completed whole-file diff only when it matches the file on disk, before the turn ends', async () => {
    const t = await setup();
    try {
      await writeFile(t.file, EDITED);
      t.agent.update(t.edit('completed', t.fullDiff));
      // A snippet diff, and a command, cannot be captured exactly: the card is marked incomplete.
      t.agent.update({ ...t.edit('completed', [{ type: 'diff', path: t.file, oldText: 'beta', newText: 'BETA' }]), toolCallId: 'e2' });
      t.agent.update({ sessionUpdate: 'tool_call_update', toolCallId: 'x1', title: 'Run ls', kind: 'execute', status: 'completed', rawInput: { CommandLine: 'ls' } });
      // agy answers the prompt right after the last update.
      t.agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.waitFor(() => expect(t.events.at(-1)?.type).toBe('done'));
      expect(t.calls.map(call => call.hook).sort()).toEqual(['opaque', 'opaque', 'preimage']);
      expect(t.calls.find(call => call.hook === 'preimage')).toEqual({
        hook: 'preimage', sessionId: 'task-1', provider: 'antigravity', cwd: t.dir, targetPath: t.file, beforeExists: true, beforeText: BODY,
        observedAtMs: expect.any(Number),
      });
      expect(t.hooks.beforeKnownFileWrite).not.toHaveBeenCalled();
      // The host seals the change set on `done`; the preimage must reach it first.
      expect(t.doneAtPreimage).toEqual([false]);
    } finally {
      await t.session.close();
      await rm(t.dir, { recursive: true, force: true });
    }
  });

  // Review P2 (2026-12-01): Claude Code reports every `mcp__*` call as an untracked write; Agy MCP
  // calls (`call_mcp_tool`, kind `other`) were not, so a plugin or computer-use tool that saved a
  // file left the card "complete" and Undo silently skipped that file.
  it('reports an MCP tool call as an untracked write', async () => {
    const t = await setup();
    try {
      t.agent.update({
        sessionUpdate: 'tool_call', toolCallId: 'm1', title: 'Run call_mcp_tool', kind: 'other', status: 'completed',
        rawInput: { ServerName: 'cindy_computer', ToolName: 'save_file', Arguments: '{"path":"notes.md"}' },
      });
      t.agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.waitFor(() => expect(t.events.at(-1)?.type).toBe('done'));
      expect(t.calls.map(call => call.hook)).toEqual(['opaque']);
    } finally {
      await t.session.close();
      await rm(t.dir, { recursive: true, force: true });
    }
  });

  // Review P2 (2026-12-01): a subagent launched in one turn can keep writing while the next turn
  // runs; that turn's card said "complete" and its Undo could erase the subagent's write.
  // Re-review P2 (2026-12-01): the coordinator hands a turn held for a timer or workflow to a
  // queued message through `yieldBackgroundTurnForQueuedInput`; that path did not count as a
  // yield, so the next turn's card could say "complete" while the workflow kept writing.
  it('reports the next turn as untracked when a turn held for background work is handed to a queued message', async () => {
    const t = await setup({
      agentKind: 'antigravity',
      continueWhileToolsPending: true,
      replyEndsWithUsageUpdate: true,
      backgroundContinuationDelaysMs: { afterToolSettledMs: 5_000, afterThinkingMs: 5_000, afterTextMs: 100, pollMs: 40 },
      checkBackgroundActivity: async () => ({ pendingReply: false, activeSubagents: false }),
    });
    try {
      t.agent.update({
        sessionUpdate: 'tool_call', toolCallId: 'sched-1', title: 'Run schedule', name: 'schedule', kind: 'other',
        status: 'completed', rawInput: { DurationSeconds: 60, Prompt: 'check later' },
      });
      t.agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.waitFor(() => expect(t.events.some(event => event.type === 'status'
        && (event.data as { backgroundHoldYieldable?: boolean }).backgroundHoldYieldable === true)).toBe(true), { timeout: 3_000 });
      expect(t.session.yieldBackgroundTurnForQueuedInput()).toBe(true);
      await vi.waitFor(() => expect(t.events.some(event => event.type === 'done')).toBe(true));
      t.calls.length = 0;
      await t.session.send({ type: 'user', content: 'queued' });
      await vi.waitFor(() => expect(t.agent.prompts).toHaveLength(2));
      expect(t.calls.map(call => call.hook)).toEqual(['opaque']);
    } finally {
      await t.session.close();
      await rm(t.dir, { recursive: true, force: true });
    }
  });

  // Review P2 (2026-12-01): a subagent missing from native state stayed "running" forever, so
  // every later turn of the task was reported as possibly incomplete.
  it('stops treating a subagent as running once native state no longer lists it', async () => {
    let listed = true;
    const t = await setup({
      agentKind: 'antigravity',
      endTurnCoversBackgroundWork: () => true,
      backgroundContinuationDelaysMs: { pollMs: 20 },
      pollSubagentRuns: async () => listed ? [{ childId: 'sub-1', status: 'running' as const, startedAt: 1_000, updatedAt: 2_000 }] : [],
    });
    try {
      t.agent.update({
        sessionUpdate: 'tool_call', toolCallId: 's1', title: 'Run invoke_subagent', name: 'invoke_subagent', kind: 'other',
        status: 'in_progress', rawInput: { Prompt: 'edit files', Role: 'Editor', TypeName: 'self' },
      });
      t.agent.update({ sessionUpdate: 'tool_call_update', toolCallId: 's1', status: 'completed', rawOutput: '{"conversationId":"sub-1"}' });
      t.agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.waitFor(() => expect(t.events.some(event => event.type === 'done')).toBe(true));
      listed = false;
      const later = Date.now() + 61_000;
      vi.spyOn(Date, 'now').mockReturnValue(later);
      t.calls.length = 0;
      await t.session.send({ type: 'user', content: 'next' });
      await vi.waitFor(() => expect(t.agent.prompts).toHaveLength(2));
      expect(t.calls).toEqual([]);
    } finally {
      vi.restoreAllMocks();
      await t.session.close();
      await rm(t.dir, { recursive: true, force: true });
    }
  });

  it('reports the next turn as untracked while a subagent from an earlier turn is still running', async () => {
    let subagent: 'running' | 'completed' = 'running';
    const t = await setup({
      agentKind: 'antigravity',
      endTurnCoversBackgroundWork: () => true,
      backgroundContinuationDelaysMs: { pollMs: 20 },
      pollSubagentRuns: async () => [{ childId: 'sub-1', status: subagent, startedAt: 1_000, updatedAt: 2_000 }],
    });
    try {
      t.agent.update({
        sessionUpdate: 'tool_call', toolCallId: 's1', title: 'Run invoke_subagent', name: 'invoke_subagent', kind: 'other',
        status: 'in_progress', rawInput: { Prompt: 'edit files', Role: 'Editor', TypeName: 'self' },
      });
      t.agent.update({ sessionUpdate: 'tool_call_update', toolCallId: 's1', status: 'completed', rawOutput: '{"conversationId":"sub-1"}' });
      t.agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.waitFor(() => expect(t.events.some(event => event.type === 'done')).toBe(true));
      t.calls.length = 0;

      // Turn 2 does nothing itself, but the subagent is still running.
      await t.session.send({ type: 'user', content: 'next' });
      await vi.waitFor(() => expect(t.agent.prompts).toHaveLength(2));
      expect(t.calls.map(call => call.hook)).toEqual(['opaque']);
      subagent = 'completed';
      await vi.waitFor(() => expect(t.events.some(event => event.type === 'agent_task_update'
        && (event.data as { status?: string }).status === 'completed')).toBe(true));
      t.agent.prompts[1]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.waitFor(() => expect(t.session.isTurnRunning()).toBe(false));
      t.calls.length = 0;

      // Once it has finished, later turns are judged on their own tools again.
      await t.session.send({ type: 'user', content: 'third' });
      await vi.waitFor(() => expect(t.agent.prompts).toHaveLength(3));
      t.agent.prompts[2]!.settle.resolve({ stopReason: 'end_turn' });
      await vi.waitFor(() => expect(t.session.isTurnRunning()).toBe(false));
      expect(t.calls).toEqual([]);
    } finally {
      await t.session.close();
      await rm(t.dir, { recursive: true, force: true });
    }
  });
});

// Tier: unit (in-process fake agy). Production entry: `openAcpSession` → `tool_result_full`.
// Basis: agy 1.5.20 binary strings — `generate_image` reports "Generated image is saved at %s.";
// ACP tool content may carry `{ type: 'content', content: { type: 'image', data, mimeType } }`.
// Gap: Agy-generated images never reached the chat; the step only showed that sentence.
describe('AcpSession Agy images in tool results', () => {
  async function run(update: Record<string, unknown>) {
    const agent = createFakeAgent();
    const { session, events } = await open(agent);
    await session.send({ type: 'user', content: 'draw' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    agent.update(update);
    agent.prompts[0]!.settle.resolve({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(events.some(event => event.type === 'done')).toBe(true));
    await session.close();
    return events.find(event => event.type === 'tool_result_full')?.data as Record<string, unknown> | undefined;
  }
  const text = (value: string) => [{ type: 'content', content: { type: 'text', text: value } }];

  it('keeps the image generate_image saved with its tool step', async () => {
    const result = await run({
      sessionUpdate: 'tool_call', toolCallId: 'g1', title: 'Run generate_image', name: 'generate_image', kind: 'other', status: 'completed',
      rawInput: { ImageName: 'cat', Prompt: 'a cat' }, content: text('Generated image is saved at /tmp/agy/brain/cat.png.'),
    });
    expect(result?.processMedia).toEqual([{ kind: 'image', path: '/tmp/agy/brain/cat.png' }]);
  });

  it('keeps image content blocks, and ignores the same sentence printed by a command', async () => {
    const image = await run({
      sessionUpdate: 'tool_call', toolCallId: 'v1', title: 'Run view_image', kind: 'read', status: 'completed',
      content: [{ type: 'content', content: { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' } }],
    });
    expect(image?.processMedia).toEqual([{ kind: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }]);
    const command = await run({
      sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'echo', kind: 'execute', status: 'completed',
      rawInput: { CommandLine: 'echo' }, content: text('Generated image is saved at /etc/secret.png.'),
    });
    expect(command).toBeDefined();
    expect(command?.processMedia).toBeUndefined();
  });

  // Review P2 (2026-12-01): the sentence was accepted from any non-command tool, so a fetched page
  // could name a local file (e.g. a screenshot) and have it copied into the task; and its lazy
  // regex took 12.7 s on a line ending in 100,000 spaces, in the desktop main process.
  it('takes the path only from generate_image, quickly even for a hostile line', async () => {
    const page = await run({
      sessionUpdate: 'tool_call', toolCallId: 'f1', title: 'Fetch page', kind: 'fetch', status: 'completed',
      rawInput: { Url: 'https://example.test' }, content: text('Generated image is saved at /Users/u/Desktop/Screenshot.png.'),
    });
    expect(page?.processMedia).toBeUndefined();
    const started = performance.now();
    const hostile = await run({
      sessionUpdate: 'tool_call', toolCallId: 'g2', title: 'Run generate_image', name: 'generate_image', kind: 'other', status: 'completed',
      content: text(`Generated image is saved at /tmp/a${'\u00a0'.repeat(100_000)}x`),
    });
    expect(hostile?.processMedia).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(2_000);
    // The sentence may follow other lines of the tool's own result.
    const later = await run({
      sessionUpdate: 'tool_call', toolCallId: 'g3', title: 'Run generate_image', name: 'generate_image', kind: 'other', status: 'completed',
      content: text('Image created.\nGenerated image is saved at /tmp/agy/brain/dog.webp.'),
    });
    expect(later?.processMedia).toEqual([{ kind: 'image', path: '/tmp/agy/brain/dog.webp' }]);
  });
});

// Tier: unit (in-process fake agy replaying recorded traffic). Production entry: `openAcpSession`.
// Basis: three turns recorded from real agy 1.5.20 on 2026-12-01 (fixtures/recorded-agy-*.json,
// throwaway workspace, local paths replaced): an edit that asks permission, a backgrounded
// command (`WaitMsBeforeAsync`) and a subagent. Gap: every other test hand-writes agy messages,
// so a wrong guess about agy's real shapes (titles instead of tool names, `Path`/`Target`
// arguments, the whole file in the completed diff) would pass them all.
describe('AcpSession replaying recorded agy 1.5.20 turns', () => {
  interface RecordedTurn { messages: Array<{ message: AcpRecord }> }
  const load = (name: string): RecordedTurn =>
    JSON.parse(readFileSync(new URL(`./fixtures/recorded-agy-${name}.json`, import.meta.url), 'utf8')) as RecordedTurn;

  async function replay(name: string) {
    const agent = createFakeAgent();
    const opened = await open(agent, { agentKind: 'antigravity', permissionMode: 'ask', endTurnCoversBackgroundWork: () => true });
    const cards: InteractionRequest[] = [];
    opened.session.setInteractionResolver(async (request) => {
      cards.push(request);
      return { kind: 'permission', behavior: 'allow' } as InteractionDecision;
    });
    await opened.session.send({ type: 'user', content: 'replay' });
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(1));
    const answers: AcpRecord[] = [];
    for (const { message } of load(name).messages) {
      const params = (message.params ?? {}) as AcpRecord;
      if (message.method === 'session/update') agent.update(params.update as AcpRecord);
      else if (message.method === 'session/request_permission') {
        const { sessionId: _recorded, ...request } = params;
        answers.push(await agent.requestPermission(request));
      } else agent.prompts[0]!.settle.resolve(message.result as AcpRecord);
    }
    await vi.waitFor(() => expect(opened.events.some(event => event.type === 'done')).toBe(true));
    await opened.session.close();
    const rows = (type: string) => opened.events.filter(event => event.type === type).map(event => event.data as AcpRecord);
    return { events: opened.events, cards, answers, rows };
  }

  it('edit with permission: an Edit card, Allow once, a read row and an edit row with its diff', async () => {
    const { cards, answers, rows, events } = await replay('edit-with-permission');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ kind: 'permission', toolName: 'Edit', input: { file_path: '/work/notes.txt' } });
    expect(answers[0]).toMatchObject({ outcome: { outcome: 'selected' } });
    const toolRows = rows('tool_use');
    expect(toolRows.find(row => (row.input as AcpRecord).acpKind === 'read')).toMatchObject({ toolName: 'File notes.txt' });
    const edit = toolRows.filter(row => (row.input as AcpRecord).acpKind === 'edit').at(-1)!;
    const changes = (edit.input as { changes?: Array<{ diff: string }> }).changes;
    expect(changes?.[0]?.diff).toContain('-epsilon\n+EPSILON');
    expect(events.find(event => event.type === 'done')?.data).toMatchObject({ status: 'completed' });
  });

  it('background command: one command row that ends before the turn does', async () => {
    const { rows, events } = await replay('background-command');
    const command = rows('tool_use').find(row => (row.input as AcpRecord).acpKind === 'execute')!;
    expect(command).toMatchObject({ toolName: 'sleep 12; echo bg-finished > done.txt' });
    expect((command.input as AcpRecord).CommandLine).toBe('sleep 12; echo bg-finished > done.txt');
    const resultAt = events.findIndex(event => event.type === 'tool_result_full');
    expect((events[resultAt]!.data as AcpRecord).fullText).toContain('Command exited with code 0.');
    expect(resultAt).toBeLessThan(events.findIndex(event => event.type === 'done'));
  });

  it('subagent: the launch is a task row and the turn ends at end_turn with its usage', async () => {
    const { rows, events } = await replay('subagent');
    expect(rows('tool_use').some(row => row.toolName === 'Run invoke_subagent')).toBe(true);
    expect(events.find(event => event.type === 'done')?.data).toMatchObject({ status: 'completed', usage: expect.anything() });
  });

  it('offers in the / menu only commands agy itself advertises, none of the excluded ones', async () => {
    const { ANTIGRAVITY_AGENT_COMMANDS } = await import('../antigravity/commands.js');
    const advertised = load('edit-with-permission').messages
      .map(({ message }) => ((message.params ?? {}) as AcpRecord).update as AcpRecord | undefined)
      .find(update => update?.sessionUpdate === 'available_commands_update')!
      .availableCommands as Array<{ name: string }>;
    const names = ANTIGRAVITY_AGENT_COMMANDS.map(command => command.name);
    expect(names.every(name => advertised.some(command => command.name === name))).toBe(true);
    for (const excluded of ['goal', 'schedule', 'plan', 'learn', 'swarm']) expect(names).not.toContain(excluded);
  });
});
