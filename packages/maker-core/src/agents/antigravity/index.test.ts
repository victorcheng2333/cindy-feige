import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createConsoleLogger } from '../../interfaces/logger.js';
import type { AgentEvent } from '../../types/events.js';
import type { StartSessionOptions, AgentSessionHandle } from '../base-agent.js';
import { AntigravityAgent, probeAntigravityCatalog } from './index.js';
import { buildAgySettingsJson, classifyAgyProcessExit, runAntigravityAccountCommand, seedAgyStateDir } from './acp-process.js';
import {
  AGY_INVALID_THINKING_SIGNATURE_REASON,
  readAntigravityBackgroundState,
  readAntigravityCheckpointSteps,
  watchAntigravityPromptOutcome,
} from './native-state.js';

vi.mock('node:child_process', async (load) => ({
  ...await load<typeof import('node:child_process')>(),
  spawn: vi.fn(),
}));

const spawnMock = vi.mocked(spawn);

type Request = { id?: number; method: string; params: Record<string, unknown> };
class AgyProcess extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly requests: Request[] = [];
  private selection = { model: 'gemini-4-neon', thought_level: 'high', mode: 'default' };
  constructor(
    readonly id: string, readonly reply = 'Ready', readonly pauseLogin = false,
    readonly options = {
      model: ['gemini-4-neon', 'gemini-3.8-flash'],
      thought_level: ['high', 'low', 'ultra'],
      mode: ['default', 'accept-edits', 'auto', 'plan'],
    },
  ) {
    super();
    this.stdin.on('data', (chunk: Buffer) => this.handleRequest(JSON.parse(chunk.toString()) as Request));
    this.stdin.once('finish', () => this.emit('close'));
    spawnMock.mockReturnValueOnce(this as unknown as ReturnType<typeof spawn>);
  }

  private write(payload: Record<string, unknown>) {
    this.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n');
  }

  private configuration() {
    return Object.entries(this.options).filter(([, values]) => values.length > 0).map(([id, values]) => ({
      id, name: id, type: 'select',
      currentValue: values.includes(this.selection[id as keyof typeof this.selection])
        ? this.selection[id as keyof typeof this.selection] : values[0],
      options: values.map(value => ({ value, name: value })),
    }));
  }

  changeMode(mode: string) {
    this.selection.mode = mode;
    this.write({ method: 'session/update', params: { sessionId: this.id, update: {
      sessionUpdate: 'current_mode_update', currentModeId: mode,
    } } });
  }

  private handleRequest(request: Request) {
    this.requests.push(request);
    this.emit('request', request);
    if (this.pauseLogin && request.method === 'authenticate') return;
    if (request.id === undefined) return;
    let result: Record<string, unknown> = {};
    switch (request.method) {
      case 'initialize':
        result = { protocolVersion: 1, agentCapabilities: {
          // Mirrors agy 1.5.13, which advertises additionalDirectories.
          sessionCapabilities: { resume: {}, close: {}, additionalDirectories: {} }, auth: { logout: {} },
          _meta: { antigravity: { systemPrompt: { append: true } } },
        }, authMethods: [{ id: 'oauth-personal', name: 'Sign in with Google' }] };
        break;
      case 'session/new':
      case 'session/resume':
        result = { sessionId: this.id, configOptions: this.configuration() };
        break;
      case 'session/set_config_option':
        this.selection[request.params.configId as keyof typeof this.selection] = String(request.params.value);
        result = { configOptions: this.configuration() };
        break;
      case 'session/prompt':
        this.write({ method: 'session/update', params: { sessionId: this.id, update: {
          sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: this.reply },
        } } });
        result = { stopReason: 'end_turn', usage: {
          inputTokens: 2369, outputTokens: 45, cachedReadTokens: 11468, cachedWriteTokens: 0,
          thoughtTokens: 34, totalTokens: 13882,
        } };
        break;
    }
    this.write({ id: request.id, result });
  }
}

async function withAgy(run: (start: (overrides?: Partial<StartSessionOptions>) => Promise<AgentSessionHandle>, agent: AntigravityAgent) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cindy-agy-acp-test-'));
  const agent = new AntigravityAgent({
    binaryPath: '/test/agy',
    logger: createConsoleLogger('agy-test'),
    auth: {
      getState: async () => ({ authenticated: true }),
      triggerLogin: async () => ({ authenticated: true }),
      logout: async () => {},
      getAuthEnv: async () => ({}),
    },
    runtimeConfig: { systemPrompt: 'Fixture product instructions' },
    prepareAcp: async () => ({ stateDir: dir, servers: [], dispose() {} }),
    getEnv: () => ({}),
    localSystemPrompt: 'Fixture local shell notes',
    getDiscoveredCapabilities: () => undefined,
    clientVersion: '9.8.7',
  });
  const handles: AgentSessionHandle[] = [];
  try {
    await run(async overrides => {
      const handle = await agent.startSession({ workingDir: dir, model: 'gemini-4-neon', ...overrides });
      handles.push(handle);
      return handle;
    }, agent);
  } finally {
    try { await Promise.all(handles.map(handle => handle.close())); }
    finally { await rm(dir, { recursive: true, force: true }); }
  }
}

async function sendTurn(handle: AgentSessionHandle): Promise<AgentEvent[]> {
  await handle.send({ type: 'user', content: 'Reply to this test.' });
  const events: AgentEvent[] = [];
  for await (const event of handle.events()) {
    events.push(event);
    if (event.type === 'done' || event.type === 'error') break;
  }
  return events;
}

// Unit: real entry point over a fake subprocess. The retired driver and an
// early ACP identity must never take over a previously used Cindy task.
describe('Agy ACP-only sessions', () => {
  beforeEach(() => spawnMock.mockReset());

  it('prepares ACP before send, drops a CLI identity and resumes the new ACP identity', async () => {
    await withAgy(async (start, agent) => {
      // Pre-discovery capabilities must advertise Auto so PermissionSelector does not snap Auto to Default.
      expect(agent.capabilities.permissionModes.map(mode => mode.id)).toEqual(['default', 'auto', 'bypassPermissions']);
      const fresh = new AgyProcess('acp-saved');
      const handle = await start({ resumeSessionId: 'old-cli-id', model: 'gemini-3.8-flash-ultra' });
      expect(handle.id).toBe('<pending>');
      expect(handle.model).toBe('gemini-3.8-flash');
      expect(fresh.requests).toContainEqual(expect.objectContaining({
        method: 'session/set_config_option', params: expect.objectContaining({ configId: 'thought_level', value: 'ultra' }),
      }));
      expect(fresh.requests.some(request => request.method === 'session/prompt')).toBe(false);
      expect(fresh.requests).toContainEqual(expect.objectContaining({
        method: 'session/set_config_option',
        params: expect.objectContaining({ configId: 'mode', value: 'auto' }),
      }));
      expect(fresh.requests).toContainEqual(expect.objectContaining({
        method: 'session/new',
        params: expect.objectContaining({
          _meta: { antigravity: { systemPrompt: { append: 'Fixture product instructions\n\nFixture local shell notes' } } },
        }),
      }));
      expect(spawnMock.mock.calls[0]?.[1]).toEqual(expect.arrayContaining(['acp', '--process-per-session']));
      // ACP `clientInfo` is the host's real implementation version (it lands in Agy's logs).
      expect(fresh.requests.find(request => request.method === 'initialize')?.params.clientInfo)
        .toEqual({ name: 'cindy', title: 'Cindy', version: '9.8.7' });
      const events = await sendTurn(handle);
      expect(events).toContainEqual({ type: 'session_id', source: 'antigravity', data: 'acp-saved' });
      await handle.close();

      const next = new AgyProcess('acp-saved');
      const resumed = await start({ resumeSessionId: handle.id });
      expect(resumed.id).toBe('acp-saved');
      expect(next.requests).toContainEqual(expect.objectContaining({
        method: 'session/resume', params: expect.objectContaining({ sessionId: 'acp-saved' }),
      }));
    });
  });

  it('keeps Auto via Cindy review when Agy only advertises Default', async () => {
    await withAgy(async start => {
      const child = new AgyProcess('fixed-model', 'Ready', false, {
        model: ['gpt-oss-120b-medium'], thought_level: [], mode: ['default'],
      });
      const handle = await start({ model: 'gpt-oss-120b-medium', effort: 'medium', permissionMode: 'auto' });
      expect(handle.model).toBe('gpt-oss-120b-medium');
      expect(handle.initialPermissionMode).toBe('auto');
      expect(handle.negotiatedCapabilities).toMatchObject({
        effort: { supported: false },
        planMode: { supported: false },
        multimodal: { image: { supported: false } },
      });
      expect(handle.negotiatedCapabilities?.permissionModes.map(mode => mode.id)).toEqual(['default', 'auto', 'bypassPermissions']);
      // Agy stays on native default while Cindy handles Auto-review.
      expect(child.requests.some(request => request.method === 'session/set_config_option')).toBe(false);
      expect((await sendTurn(handle)).at(-1)).toMatchObject({ type: 'done' });
    });
  });

  it('inserts Cindy Auto before Full access and switches Agy back to Default when native Auto is absent', async () => {
    await withAgy(async start => {
      const child = new AgyProcess('no-native-auto', 'Ready', false, {
        model: ['gemini-4-neon'], thought_level: ['high'], mode: ['default', 'accept-edits', 'plan'],
      });
      const handle = await start({ model: 'gemini-4-neon', permissionMode: 'acceptEdits' });
      expect(handle.initialPermissionMode).toBe('acceptEdits');
      expect(handle.negotiatedCapabilities?.permissionModes.map(mode => mode.id)).toEqual([
        'default', 'acceptEdits', 'auto', 'bypassPermissions',
      ]);
      await handle.setPermissionMode?.('auto');
      expect(child.requests).toContainEqual(expect.objectContaining({
        method: 'session/set_config_option',
        params: expect.objectContaining({ configId: 'mode', value: 'default' }),
      }));
      expect((await sendTurn(handle)).at(-1)).toMatchObject({ type: 'done' });
    });
  });

  it('starts in the regular mode and turns the saved Plan off when this task offers no Plan', async () => {
    // The host may have enabled Plan from an earlier catalog; the task must still start.
    await withAgy(async start => {
      const child = new AgyProcess('no-plan', 'Ready', false, {
        model: ['gemini-4-neon'], thought_level: ['high'], mode: ['default'],
      });
      const handle = await start({ planMode: true });
      expect(handle.getPlanMode?.()).toBe(false);
      expect(child.requests.some(request => request.method === 'session/set_config_option'
        && (request.params as { value?: unknown }).value === 'plan')).toBe(false);
      const events = await sendTurn(handle);
      expect(events).toContainEqual(expect.objectContaining({ type: 'plan_mode_changed', data: { enabled: false } }));
      expect(events.at(-1)).toMatchObject({ type: 'done' });
    });
  });

  // Regression (2026-11-21): Agy refused any task with extra folders, so work in a sibling
  // worktree counted as outside the workspace and Auto kept asking.
  it('opens writable folders in Agy, mounts read-only folders via --settings read_file, and keeps read-only folders out of additionalDirectories', async () => {
    await withAgy(async start => {
      const child = new AgyProcess('with-folders');
      const docsDir = path.resolve('/refs/docs');
      const siblingDir = path.resolve('/work/sibling');
      const handle = await start({ extraDirs: [docsDir, siblingDir], writableDirs: [siblingDir] });
      const created = child.requests.find(request => request.method === 'session/new');
      expect((created?.params as { additionalDirectories?: string[] }).additionalDirectories).toEqual([siblingDir]);
      const spawnArgs = spawnMock.mock.calls[0]?.[1] as string[];
      const settingsIdx = spawnArgs.indexOf('--settings');
      expect(settingsIdx).toBeGreaterThanOrEqual(0);
      expect(JSON.parse(spawnArgs[settingsIdx + 1]!)).toEqual({
        useG1Credits: false,
        permissions: { allow: [`read_file(${docsDir})`] },
      });
      expect(handle.negotiatedCapabilities).toMatchObject({ extraDirs: { supported: true }, writableDirs: { supported: true }, sameTurnSteer: { supported: true } });
    });
  });

  it('writes one turn receipt without counting cached input or thinking twice', async () => {
    await withAgy(async start => {
      new AgyProcess('acp-usage');
      const handle = await start();
      const events = await sendTurn(handle);
      expect(events.at(-1)).toMatchObject({
        type: 'done', data: { usage: { inputTokens: 2369, cacheReadTokens: 11468, outputTokens: 45 } },
      });
      expect(handle.getUsageSnapshot()).toMatchObject({ tokenUsage: 13882, outputTokens: 45 });
    });
  });

  it('surfaces the native region failure as a terminal error instead of an assistant reply', async () => {
    await withAgy(async start => {
      new AgyProcess('acp-error', '⚠ FAILED_PRECONDITION (code 400): User location is not supported for the API use.');
      const events = await sendTurn(await start());
      expect(events.filter(event => event.type === 'text' || event.type === 'done')).toEqual([]);
      expect(events.at(-1)).toMatchObject({ type: 'error', data: { reason: 'agy-region-blocked', isTerminal: true } });
    });
  });

  it('switches model, effort and native modes in one process before sending', async () => {
    await withAgy(async start => {
      const child = new AgyProcess('acp-options');
      const handle = await start({ permissionMode: 'acceptEdits' });
      await handle.setModel?.('gemini-3.8-flash', { effort: 'low' });
      await handle.setPlanMode?.(true);
      expect(handle.getPlanMode?.()).toBe(true);
      child.changeMode('default');
      expect(handle.getPlanMode?.()).toBe(false);
      await vi.waitFor(() => expect(child.requests.filter(request => request.method === 'session/set_config_option').at(-1)?.params)
        .toMatchObject({ configId: 'mode', value: 'accept-edits' }));
      await handle.setPlanMode?.(true);
      await handle.setPermissionMode?.('bypassPermissions');
      await handle.setPlanMode?.(false);

      expect(handle.model).toBe('gemini-3.8-flash');
      expect(spawnMock).toHaveBeenCalledTimes(1);
      expect(child.requests.filter(request => request.method === 'session/set_config_option').map(request => request.params.value))
        .toEqual(['accept-edits', 'gemini-3.8-flash', 'low', 'plan', 'accept-edits', 'plan', 'default']);
      const events = await sendTurn(handle);
      expect(events).toContainEqual(expect.objectContaining({
        type: 'plan_mode_changed', data: { enabled: false },
      }));
    });
  });
});


it.each(['authenticate', 'logout'] as const)('sends the explicit account action %s to the native ACP endpoint', async action => {
  const child = new AgyProcess('account-only');
  await runAntigravityAccountCommand({ binary: '/test/agy', directory: '/test', env: {}, action });
  expect(child.requests.map(request => request.method)).toEqual(['initialize', action]);
  // A host that does not pass its version keeps the previous placeholder.
  expect(child.requests[0]?.params.clientInfo).toEqual({ name: 'cindy', title: 'Cindy', version: '1.0.0' });
  expect(child.requests[1]?.params).toEqual(action === 'authenticate' ? { methodId: 'oauth-personal' } : {});
  expect(child.stdin.writableEnded).toBe(true);
});

it('supports explicit oauth-business authentication when advertised', async () => {
  const child = new AgyProcess('business-auth');
  const origHandle = (child as unknown as { handleRequest: (req: Request) => void }).handleRequest.bind(child);
  (child as unknown as { handleRequest: (req: Request) => void }).handleRequest = (req: Request) => {
    if (req.method === 'initialize') {
      child.requests.push(req);
      child.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: { auth: { logout: {} } },
          authMethods: [{ id: 'oauth-personal', name: 'Personal' }, { id: 'oauth-business', name: 'Business' }],
        },
      }) + '\n');
      return;
    }
    origHandle(req);
  };
  await runAntigravityAccountCommand({
    binary: '/test/agy',
    directory: '/test',
    env: {},
    action: 'authenticate',
    authMethod: 'oauth-business',
  });
  expect(child.requests[1]?.params).toEqual({ methodId: 'oauth-business' });
});


it('closes the native ACP process when Google sign-in is cancelled', async () => {
  const child = new AgyProcess('account-only', 'Ready', true);
  const controller = new AbortController();
  const requested = new Promise<void>(resolve => {
    child.on('request', (request: Request) => { if (request.method === 'authenticate') resolve(); });
  });
  const login = runAntigravityAccountCommand({
    binary: '/test/agy', directory: '/test', env: {}, action: 'authenticate', signal: controller.signal,
  });
  await requested;
  controller.abort();
  await expect(login).rejects.toThrow();
  expect(child.stdin.writableEnded).toBe(true);
});

// Unit: read-only SQLite trajectory inspection & native inbox/subagent detection against
// temporary `--gemini_dir` fixtures (matches live Agy `antigravity-cli/` layout).
describe('Antigravity native state inspection', () => {
  // Native auto-compaction writes a CHECKPOINT step (type 23) and `agy acp` sends no notification.
  // Uses the production default opener (`node:sqlite`, no injected binding).
  it('counts CHECKPOINT steps after a known index and fails closed without a trajectory', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'cindy-agy-checkpoint-'));
    try {
      const convDir = path.join(dir, 'antigravity-cli', 'conversations');
      await mkdir(convDir, { recursive: true });
      const { DatabaseSync } = await import('node:sqlite');
      const db = new DatabaseSync(path.join(convDir, 'sess-cp.db'));
      db.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB)');
      const insert = db.prepare('INSERT INTO steps (idx, step_type, step_payload) VALUES (?, ?, ?)');
      [15, 132, 23, 15, 23, 132].forEach((type, idx) => insert.run(idx, type, Buffer.from('x')));
      db.close();
      const read = (afterIndex: number, sessionId = 'sess-cp') =>
        readAntigravityCheckpointSteps({ stateDir: dir, sessionId, afterIndex });

      expect(await read(-1)).toEqual({ lastIndex: 5, checkpointCount: 2, lastCheckpointIndex: 4 });
      expect(await read(2)).toEqual({ lastIndex: 5, checkpointCount: 1, lastCheckpointIndex: 4 });
      expect(await read(5)).toEqual({ lastIndex: 5, checkpointCount: 0 });
      expect(await read(-1, 'sess-missing')).toBeUndefined();
      expect(await read(-1, '../escape')).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('classifies SQLite error steps (quota reset delay, invalid thinking signature, 404 before/after model)', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'cindy-agy-native-'));
    try {
      const convDir = path.join(dir, 'antigravity-cli', 'conversations');
      await mkdir(convDir, { recursive: true });
      const dbPath = path.join(convDir, 'sess-sqlite.db');
      const db = new Database(dbPath);
      db.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB)');
      const openReadonly = (file: string) => new Database(file, { readonly: true, fileMustExist: true });

      const baseNow = 1_700_000_000_000;
      const checkQuota = await watchAntigravityPromptOutcome({
        stateDir: dir, sessionId: 'sess-sqlite', openSqlite: openReadonly, nowMs: () => baseNow,
      });
      db.prepare('INSERT INTO steps (idx, step_type, step_payload) VALUES (?, ?, ?)').run(
        1, 17, Buffer.from('Error 429, Message: Quota exceeded [reason:QUOTA_EXHAUSTED quotaResetDelay:2m30s], Status: RESOURCE_EXHAUSTED'),
      );
      expect(await checkQuota('end_turn')).toMatchObject({
        reason: 'agy-rate-limited',
        sdkError: 'rate_limit',
        usageResetAt: baseNow + 150_000,
      });

      const checkBroken = await watchAntigravityPromptOutcome({
        stateDir: dir, sessionId: 'sess-sqlite', openSqlite: openReadonly, nowMs: () => baseNow,
      });
      db.prepare('INSERT INTO steps (idx, step_type, step_payload) VALUES (?, ?, ?)').run(
        2, 17, Buffer.from('INVALID_ARGUMENT (code 400): messages.4.content.0.thinking.signature: Field required'),
      );
      expect(await checkBroken('end_turn')).toMatchObject({
        reason: AGY_INVALID_THINKING_SIGNATURE_REASON,
        brokenSession: true,
      });

      const check404AfterModel = await watchAntigravityPromptOutcome({
        stateDir: dir, sessionId: 'sess-sqlite', openSqlite: openReadonly, nowMs: () => baseNow,
      });
      db.prepare('INSERT INTO steps (idx, step_type, step_payload) VALUES (?, ?, ?)').run(3, 15, Buffer.from('ok'));
      db.prepare('INSERT INTO steps (idx, step_type, step_payload) VALUES (?, ?, ?)').run(
        4, 17, Buffer.from('Error 404, Message: edge not found, Status: NOT_FOUND'),
      );
      expect(await check404AfterModel('end_turn')).toMatchObject({ reason: 'acp-request-failed' });

      // On stopReason='refusal', a concrete SQLite error (e.g. broken signature) must not be
      // overwritten as quota exhaustion, and protobuf/JSON/EOL delimiters on reset fields must parse.
      const checkBrokenRefusal = await watchAntigravityPromptOutcome({
        stateDir: dir, sessionId: 'sess-sqlite', openSqlite: openReadonly, nowMs: () => baseNow,
      });
      db.prepare('INSERT INTO steps (idx, step_type, step_payload) VALUES (?, ?, ?)').run(
        5, 17, Buffer.from('INVALID_ARGUMENT (code 400): messages.1.content.0: Invalid `signature` in `thinking` block'),
      );
      expect(await checkBrokenRefusal('refusal')).toMatchObject({
        reason: AGY_INVALID_THINKING_SIGNATURE_REASON,
        brokenSession: true,
      });

      const checkProtobufQuota = await watchAntigravityPromptOutcome({
        stateDir: dir, sessionId: 'sess-sqlite', openSqlite: openReadonly, nowMs: () => baseNow,
      });
      db.prepare('INSERT INTO steps (idx, step_type, step_payload) VALUES (?, ?, ?)').run(
        6, 17, Buffer.from('reason:QUOTA_EXHAUSTED quotaResetTimeStamp:2026-11-23T01:00:00Z\u0008retryDelay:45s'),
      );
      expect(await checkProtobufQuota('refusal')).toMatchObject({
        reason: 'agy-rate-limited',
        sdkError: 'rate_limit',
        usageResetAt: Date.parse('2026-11-23T01:00:00Z'),
      });

      const checkTextRefusal = await watchAntigravityPromptOutcome({
        stateDir: dir, sessionId: 'sess-sqlite', openSqlite: openReadonly, nowMs: () => baseNow,
      });
      expect(await checkTextRefusal('refusal', { hasResponseText: true })).toBeUndefined();
      expect(await checkTextRefusal('refusal', { hasResponseText: false })).toMatchObject({
        reason: 'agy-rate-limited',
        sdkError: 'rate_limit',
      });
      db.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('detects unread high-priority inbox wakes, trailing SYSTEM_MESSAGE, and active vs reported subagents', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'cindy-agy-bg-'));
    try {
      const sysGen = path.join(dir, 'antigravity-cli', 'brain', 'sess-bg', '.system_generated');
      const messagesDir = path.join(sysGen, 'messages');
      const logsDir = path.join(sysGen, 'logs');
      const subagentsDir = path.join(sysGen, 'subagents');
      await mkdir(messagesDir, { recursive: true });
      await mkdir(logsDir, { recursive: true });
      await mkdir(subagentsDir, { recursive: true });

      await writeFile(path.join(subagentsDir, 'child-1.json'), JSON.stringify({ conversationId: 'child-1', state: 'RUNNING' }));
      expect(await readAntigravityBackgroundState(dir, 'sess-bg')).toEqual({ pendingReply: false, hasPendingTranscriptStep: false, activeSubagents: true, hasIdleAliveSubagents: false });

      // Child reports back with high-priority message -> activeSubagents becomes false, pendingReply becomes true.
      await writeFile(path.join(messagesDir, 'msg-1.json'), JSON.stringify({ id: 'msg-1', sender: 'child-1', priority: 'MESSAGE_PRIORITY_HIGH' }));
      expect(await readAntigravityBackgroundState(dir, 'sess-bg')).toEqual({ pendingReply: true, hasPendingTranscriptStep: false, activeSubagents: false, hasIdleAliveSubagents: true, latestSubagentFinishedAtMs: expect.any(Number) });

      // Parent reads the message and transcript ends with SYSTEM_MESSAGE -> still pendingReply until planner responds.
      await writeFile(path.join(messagesDir, 'read.json'), JSON.stringify({ 'msg-1': true }));
      await writeFile(path.join(logsDir, 'transcript.jsonl'), `${JSON.stringify({ step_index: 5, type: 'SYSTEM_MESSAGE', content: '[Message] priority=MESSAGE_PRIORITY_HIGH' })}\n`);
      expect(await readAntigravityBackgroundState(dir, 'sess-bg')).toEqual({ pendingReply: true, hasPendingTranscriptStep: false, activeSubagents: false, hasIdleAliveSubagents: true, latestSubagentFinishedAtMs: expect.any(Number) });

      // Once planner responds, both are clear.
      await writeFile(path.join(logsDir, 'transcript.jsonl'), `${JSON.stringify({ step_index: 6, type: 'PLANNER_RESPONSE', content: 'Done' })}\n`);
      expect(await readAntigravityBackgroundState(dir, 'sess-bg')).toEqual({ pendingReply: false, hasPendingTranscriptStep: false, activeSubagents: false, hasIdleAliveSubagents: true, latestSubagentFinishedAtMs: expect.any(Number) });

      // Stale SUBAGENT_STATE_ALIVE child stopped by a newer system notice does not pin activeSubagents,
      // while subsequent activity newer than the stop notice marks it active again.
      const childLogsDir = path.join(dir, 'antigravity-cli', 'brain', 'child-stale', '.system_generated', 'logs');
      await mkdir(childLogsDir, { recursive: true });
      await writeFile(
        path.join(subagentsDir, 'child-stale.json'),
        JSON.stringify({ conversationId: 'child-stale', state: 'SUBAGENT_STATE_ALIVE' }),
      );
      await writeFile(
        path.join(childLogsDir, 'transcript.jsonl'),
        `${JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-11-25T06:00:00Z' })}\n`,
      );
      await writeFile(
        path.join(messagesDir, 'sys-stop.json'),
        JSON.stringify({
          id: 'sys-stop',
          sender: 'system',
          priority: 'MESSAGE_PRIORITY_LOW',
          timestamp: '2026-11-25T06:05:00Z',
          content: '[Notice] All your subagents and background tasks have been stopped due to server restart.',
        }),
      );
      expect(await readAntigravityBackgroundState(dir, 'sess-bg')).toEqual({ pendingReply: false, hasPendingTranscriptStep: false, activeSubagents: false, hasIdleAliveSubagents: true, latestSubagentFinishedAtMs: expect.any(Number) });

      await writeFile(
        path.join(childLogsDir, 'transcript.jsonl'),
        `${JSON.stringify({ step_index: 2, type: 'SYSTEM_MESSAGE', created_at: '2026-11-25T06:06:00Z', content: 'revived' })}\n`,
      );
      expect(await readAntigravityBackgroundState(dir, 'sess-bg')).toEqual({ pendingReply: false, hasPendingTranscriptStep: false, activeSubagents: true, hasIdleAliveSubagents: expect.any(Boolean) });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // 测试价值
  // - 生产入口与可观察结果：readAntigravityBackgroundState；
  //   验证曾向父会话汇报过的 `SUBAGENT_STATE_ALIVE` 子代理在收到父会话新的高优先级唤醒消息（无论未读或已读）
  //   或 transcript 出现晚于上次汇报的 `SYSTEM_MESSAGE` 时，`activeSubagents` 重新返回 `true`，
  //   且汇报后子代理自身的收尾 `PLANNER_RESPONSE` 不会误判为唤醒，新汇报落盘后恢复为 `false`。
  // - Bug／规则依据：原实现仅用 `inbox.senders.has(convId)` 判断子代理是否完成，被 `send_message` 二次唤醒的子代理会被误判为已空闲。
  // - 现有覆盖缺口：index.test.ts 原用例仅覆盖子代理首次汇报和 system stop 后的恢复，未覆盖已汇报子代理被二次 `send_message` 唤醒的完整周期。
  // - 最小失败输入：已向父 inbox 写入 `msg-1` 的 `SUBAGENT_STATE_ALIVE` 子代理在其自身 inbox 收到晚于 `msg-1` 的高优先级消息。
  // - tier：unit（临时本地目录文件读写，无外部进程或网络）。
  it('treats a previously reported SUBAGENT_STATE_ALIVE subagent as active again when revived via inbox or transcript', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'cindy-agy-revive-'));
    try {
      const parentSys = path.join(dir, 'antigravity-cli', 'brain', 'sess-revive', '.system_generated');
      const parentMessages = path.join(parentSys, 'messages');
      const parentSubagents = path.join(parentSys, 'subagents');
      const childSys = path.join(dir, 'antigravity-cli', 'brain', 'child-revive', '.system_generated');
      const childMessages = path.join(childSys, 'messages');
      const childLogs = path.join(childSys, 'logs');
      await mkdir(parentMessages, { recursive: true });
      await mkdir(parentSubagents, { recursive: true });
      await mkdir(childMessages, { recursive: true });
      await mkdir(childLogs, { recursive: true });

      await writeFile(
        path.join(parentSubagents, 'child-revive.json'),
        JSON.stringify({ conversationId: 'child-revive', state: 'SUBAGENT_STATE_ALIVE' }),
      );
      await writeFile(
        path.join(parentMessages, 'report-1.json'),
        JSON.stringify({
          id: 'report-1',
          sender: 'child-revive',
          priority: 'MESSAGE_PRIORITY_HIGH',
          timestamp: '2026-11-26T10:00:00.000Z',
        }),
      );
      await writeFile(path.join(parentMessages, 'read.json'), JSON.stringify({ 'report-1': true }));
      // A closing PLANNER_RESPONSE written shortly after the report does NOT mean the child was revived.
      await writeFile(
        path.join(childLogs, 'transcript.jsonl'),
        [
          JSON.stringify({ step_index: 1, type: 'USER_INPUT', created_at: '2026-11-26T09:59:00.000Z' }),
          JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', created_at: '2026-11-26T10:00:04.000Z', content: 'Sent report.' }),
        ].join('\n') + '\n',
      );
      expect(await readAntigravityBackgroundState(dir, 'sess-revive')).toEqual({
        pendingReply: false,
        hasPendingTranscriptStep: false,
        activeSubagents: false,
        hasIdleAliveSubagents: true,
        latestSubagentFinishedAtMs: Date.parse('2026-11-26T10:00:00.000Z'),
      });

      // 1. Parent revives child via send_message (unread high-priority wake in child inbox).
      await writeFile(
        path.join(childMessages, 'wake-1.json'),
        JSON.stringify({
          id: 'wake-1',
          sender: 'sess-revive',
          priority: 'MESSAGE_PRIORITY_HIGH',
          timestamp: '2026-11-26T10:01:00.000Z',
          content: 'Check one more file',
        }),
      );
      expect(await readAntigravityBackgroundState(dir, 'sess-revive')).toEqual({ pendingReply: false, hasPendingTranscriptStep: false, activeSubagents: true, hasIdleAliveSubagents: false });

      // 2. Child dequeues the wake into read.json & transcript; still active until it reports back again.
      await writeFile(path.join(childMessages, 'read.json'), JSON.stringify({ 'wake-1': true }));
      await writeFile(
        path.join(childLogs, 'transcript.jsonl'),
        [
          JSON.stringify({ step_index: 1, type: 'USER_INPUT', created_at: '2026-11-26T09:59:00.000Z' }),
          JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', created_at: '2026-11-26T10:00:04.000Z' }),
          JSON.stringify({ step_index: 3, type: 'SYSTEM_MESSAGE', created_at: '2026-11-26T10:01:02.000Z', content: 'Check one more file' }),
        ].join('\n') + '\n',
      );
      expect(await readAntigravityBackgroundState(dir, 'sess-revive')).toEqual({ pendingReply: false, hasPendingTranscriptStep: false, activeSubagents: true, hasIdleAliveSubagents: false });

      // 3. Child sends its second report -> activeSubagents clears again once parent reads it.
      await writeFile(
        path.join(parentMessages, 'report-2.json'),
        JSON.stringify({
          id: 'report-2',
          sender: 'child-revive',
          priority: 'MESSAGE_PRIORITY_HIGH',
          timestamp: '2026-11-26T10:02:00.000Z',
        }),
      );
      await writeFile(path.join(parentMessages, 'read.json'), JSON.stringify({ 'report-1': true, 'report-2': true }));
      expect(await readAntigravityBackgroundState(dir, 'sess-revive')).toEqual({
        pendingReply: false,
        hasPendingTranscriptStep: false,
        activeSubagents: false,
        hasIdleAliveSubagents: true,
        latestSubagentFinishedAtMs: Date.parse('2026-11-26T10:02:00.000Z'),
      });

      // 4. Even without a newer child inbox file, a newer SYSTEM_MESSAGE in child transcript marks it active.
      await writeFile(
        path.join(childLogs, 'transcript.jsonl'),
        [
          JSON.stringify({ step_index: 3, type: 'SYSTEM_MESSAGE', created_at: '2026-11-26T10:01:02.000Z' }),
          JSON.stringify({ step_index: 4, type: 'SYSTEM_MESSAGE', created_at: '2026-11-26T10:03:00.000Z', content: 'One more check' }),
        ].join('\n') + '\n',
      );
      expect(await readAntigravityBackgroundState(dir, 'sess-revive')).toEqual({ pendingReply: false, hasPendingTranscriptStep: false, activeSubagents: true, hasIdleAliveSubagents: false });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // 测试价值
  // - 生产入口与可观察结果：readAntigravityBackgroundState；
  //   验证 `GENERIC` 行或带 `tool_calls` 的 `PLANNER_RESPONSE` 行仅标记 `hasPendingTranscriptStep: true`（不污染 `pendingReply`），
  //   且终态子代理（`KILLED`）不会设置 `hasIdleAliveSubagents: true`。
  // - Bug／规则依据：Agy 1.5.18 Orchestrator 在 Planner→Executor 切换及阶段过渡期间会在 transcript 尾写入这些中间步骤，
  //   仅阻止在途提前结算而不拖住显式 `end_turn`，同时已结束子代理不应误放行在途空闲结算。
  // - 现有覆盖缺口：此前仅测试了 `SYSTEM_MESSAGE` / 无工具 `PLANNER_RESPONSE` 以及 `RUNNING`/`ALIVE` 子代理。
  // - 最小失败输入：`transcript.jsonl` 末尾为 `PLANNER_RESPONSE` + `tool_calls`，或 `subagents/*.json` 为 `KILLED`。
  // - tier：unit（临时目录 + readAntigravityBackgroundState）。
  it('marks GENERIC and tool-calling PLANNER_RESPONSE tails via hasPendingTranscriptStep and keeps hasIdleAliveSubagents false for KILLED children', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'cindy-agy-orch-state-'));
    try {
      const logsDir = path.join(dir, 'antigravity-cli', 'brain', 'sess-orch', '.system_generated', 'logs');
      const subagentsDir = path.join(dir, 'antigravity-cli', 'brain', 'sess-orch', '.system_generated', 'subagents');
      await mkdir(logsDir, { recursive: true });
      await mkdir(subagentsDir, { recursive: true });

      await writeFile(path.join(subagentsDir, 'child-killed.json'), JSON.stringify({ conversationId: 'child-killed', state: 'KILLED' }));
      await writeFile(
        path.join(logsDir, 'transcript.jsonl'),
        `${JSON.stringify({ step_index: 1, type: 'GENERIC', content: 'handing off to executor' })}\n`,
      );
      expect(await readAntigravityBackgroundState(dir, 'sess-orch')).toEqual({
        pendingReply: false,
        hasPendingTranscriptStep: true,
        activeSubagents: false,
        hasIdleAliveSubagents: false,
        latestSubagentFinishedAtMs: expect.any(Number),
      });

      await writeFile(
        path.join(logsDir, 'transcript.jsonl'),
        `${JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', tool_calls: [{ id: 'tc1', name: 'read_file' }] })}\n`,
      );
      expect(await readAntigravityBackgroundState(dir, 'sess-orch')).toEqual({
        pendingReply: false,
        hasPendingTranscriptStep: true,
        activeSubagents: false,
        hasIdleAliveSubagents: false,
        latestSubagentFinishedAtMs: expect.any(Number),
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('retires cindy-acp-session-id marker and sets needsRollover when INVALID_THINKING_SIGNATURE hits', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'cindy-agy-broken-'));
    try {
      const agent = new AntigravityAgent({
        binaryPath: '/test/agy',
        logger: createConsoleLogger('agy-test'),
        auth: {
          getState: async () => ({ authenticated: true }),
          triggerLogin: async () => ({ authenticated: true }),
          logout: async () => {},
          getAuthEnv: async () => ({}),
        },
        runtimeConfig: { systemPrompt: 'Fixture product instructions' },
        prepareAcp: async () => ({ stateDir: dir, servers: [], dispose() {} }),
        getEnv: () => ({}),
        getDiscoveredCapabilities: () => undefined,
      });
      new AgyProcess('acp-broken', '⚠ INVALID_ARGUMENT (code 400): messages.2.content.0: Invalid `signature` in `thinking` block');
      const handle = await agent.startSession({ workingDir: dir, model: 'gemini-4-neon' });
      const marker = path.join(dir, 'cindy-acp-session-id');
      expect((await stat(marker)).isFile()).toBe(true);
      const events = await sendTurn(handle);
      expect(events.at(-1)).toMatchObject({ type: 'error', data: { reason: AGY_INVALID_THINKING_SIGNATURE_REASON, isTerminal: true } });
      expect(handle.getUsageSnapshot().needsRollover).toBe(true);
      await vi.waitFor(async () => {
        await expect(stat(marker)).rejects.toThrow();
      });
      await handle.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

// Tier: unit. Production entries: `buildAgySettingsJson`, `classifyAgyProcessExit`, `probeAntigravityCatalog`.
// Gap: --settings read_file sanitization (root/glob/paren rejection), stderr-based crash classification
// without leaking secrets/URLs, and discovery capture of tier/contextWindow/manualCompact.
describe('Agy settings, crash diagnostics, and catalog discovery metadata', () => {
  beforeEach(() => spawnMock.mockReset());

  it('sanitizes read-only sandbox paths in --settings, supports useG1Credits, and rejects root or rule-syntax injection', () => {
    expect(JSON.parse(buildAgySettingsJson([]))).toEqual({ useG1Credits: false });
    expect(JSON.parse(buildAgySettingsJson({ useG1Credits: true, readOnlyDirs: ['/safe/dir'] }))).toEqual({
      useG1Credits: true,
      permissions: { allow: ['read_file(/safe/dir)'] },
    });
    expect(JSON.parse(buildAgySettingsJson([
      '/',
      'relative/path',
      '/safe/dir/',
      '/safe/dir',
      '/bad/(inject)',
      '/bad/glob*',
      '/bad/newline\npath',
    ]))).toEqual({
      useG1Credits: false,
      permissions: { allow: ['read_file(/safe/dir)'] },
    });
  });

  it('classifies unexpected Agy exits into fixed categories without leaking raw stderr', () => {
    const proxy = classifyAgyProcessExit({
      code: 1,
      signal: null,
      stderr: 'proxyconnect tcp: dial tcp 127.0.0.1:7897 user:secret@proxy.corp: connection refused',
    });
    expect(proxy).toEqual({
      detail: 'network-or-proxy',
      userMessage: expect.stringContaining('proxy'),
    });
    expect(JSON.stringify(proxy)).not.toContain('secret');
    expect(JSON.stringify(proxy)).not.toContain('7897');

    expect(classifyAgyProcessExit({
      code: 1,
      signal: null,
      stderr: 'FAILED_PRECONDITION: User location is not supported for the API use.',
    })).toMatchObject({ detail: 'region-blocked', errorReason: 'agy-region-blocked' });

    expect(classifyAgyProcessExit({
      code: 1,
      signal: null,
      stderr: 'Error: Please sign in to view available models',
    })).toMatchObject({ detail: 'auth-required', errorReason: 'acp-auth-required' });

    expect(classifyAgyProcessExit({
      code: null,
      signal: 'SIGKILL',
      stderr: '',
    })).toEqual({ detail: 'signal SIGKILL' });

    expect(classifyAgyProcessExit({
      code: 137,
      signal: null,
      stderr: 'internal panic with token=abcd',
    })).toEqual({ detail: 'exit code 137' });
  });

  it('captures tier, usage_update contextWindow, and manualCompact during probeAntigravityCatalog', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'cindy-agy-probe-'));
    try {
      const child = new AgyProcess('probe-1');
      // Patch session/new response by sending post-handshake notifications right after session/new.
      child.on('request', (request: Request) => {
        if (request.method === 'session/new') {
          queueMicrotask(() => {
            child.stdout.write(JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: 'probe-1',
                update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact' }] },
              },
            }) + '\n');
            child.stdout.write(JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: 'probe-1',
                update: { sessionUpdate: 'usage_update', used: 0, size: 1_048_576 },
              },
            }) + '\n');
          });
        }
      });
      const caps = await probeAntigravityCatalog('/test/agy', root, {}, { initialUpdateSettleMs: 500 });
      expect(caps.manualCompact).toEqual({ supported: true });
      expect(caps.availableModels.find(m => m.id === 'gemini-4-neon')?.contextWindow).toBe(1_048_576);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // 测试价值
  // - 生产入口与可观察结果：AntigravityAgent.listAgentSkills 与 AntigravityAgent.startSession → handle.send；
  //   验证 `/` 菜单可见、新会话首轮注入 `<cindy-skills>`（且脱敏描述中的 `/命令` 防 agy 误触发）、
  //   `/<skill>` 在新会话与恢复会话中内联展开为 `<skill>` 正文、以及恢复会话不重复注入清单。
  // - Bug／规则依据：内置 AntigravityAgent 此前未接入 listSessionSkills，导致 `~/.agents/skills` 与项目/托管 Skill 均不可见。
  // - 现有覆盖缺口：index.test.ts 原用例未传入 listSessionSkills，未覆盖技能清单注入与斜杠展开链路。
  // - 最小失败输入：配置了含 `/learn` 描述的技能的 AntigravityAgent 实例执行 listAgentSkills、新会话首轮发送与 `/<skill>` 调用。
  // - tier：unit（进程内 fake AgyProcess 与临时 SKILL.md，无真实网络或外部 CLI）。
  it('lists enabled Skills, briefs new sessions with defused slash mentions, and expands /<skill> across resumes', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'cindy-agy-skills-test-'));
    try {
      const skillFile = path.join(dir, 'opencli', 'SKILL.md');
      await mkdir(path.dirname(skillFile), { recursive: true });
      await writeFile(skillFile, '---\nname: opencli\ndescription: Run /learn or browser tasks\n---\nUse opencli to inspect pages.\n');
      const listSessionSkills = vi.fn(async () => [
        { name: 'opencli', description: 'Run /learn or browser tasks', path: skillFile, scope: 'user' as const },
      ]);
      const agent = new AntigravityAgent({
        binaryPath: '/test/agy',
        logger: createConsoleLogger('agy-skills-test'),
        auth: {
          getState: async () => ({ authenticated: true }),
          triggerLogin: async () => ({ authenticated: true }),
          logout: async () => {},
          getAuthEnv: async () => ({}),
        },
        runtimeConfig: { systemPrompt: 'Fixture instructions' },
        prepareAcp: async () => ({ stateDir: dir, servers: [], dispose() {} }),
        getEnv: () => ({}),
        getDiscoveredCapabilities: () => undefined,
        listSessionSkills,
      });

      expect(await agent.listAgentSkills({ workingDir: dir })).toEqual({
        skills: [{
          kind: 'agent-skill',
          name: 'opencli',
          description: 'Run /learn or browser tasks',
          source: 'skill',
          path: skillFile,
          scope: 'user',
          enabled: true,
        }],
      });
      expect(await agent.listAgentSkills({ workingDir: dir, remoteHostId: 'ssh-1' })).toEqual({ skills: [] });

      // New session: first non-slash message carries <cindy-skills> with `/learn` defused.
      const fresh = new AgyProcess('acp-skills-1');
      const handle = await agent.startSession({ workingDir: dir, model: 'gemini-4-neon' });
      try {
        await sendTurn(handle);
        const promptReq = fresh.requests.find((req) => req.method === 'session/prompt');
        const promptBlocks = promptReq?.params.prompt as Array<{ type: string; text?: string }>;
        expect(promptBlocks).toHaveLength(2);
        expect(promptBlocks[0]?.text).toContain('<cindy-skills>');
        expect(promptBlocks[0]?.text).toContain(JSON.stringify(skillFile));
        expect(promptBlocks[0]?.text).not.toContain('/learn');
        expect(promptBlocks[1]?.text).toBe('Reply to this test.');
      } finally {
        await handle.close();
      }

      // Resumed session: no duplicate <cindy-skills>, and `/<skill>` still expands inline.
      const resumedProc = new AgyProcess('acp-skills-1');
      const resumed = await agent.startSession({ workingDir: dir, model: 'gemini-4-neon', resumeSessionId: 'acp-skills-1' });
      try {
        await resumed.send({ type: 'user', content: '/opencli check homepage' });
        for await (const event of resumed.events()) {
          if (event.type === 'done' || event.type === 'error') break;
        }
        const promptReq = resumedProc.requests.find((req) => req.method === 'session/prompt');
        const promptBlocks = promptReq?.params.prompt as Array<{ type: string; text?: string }>;
        expect(promptBlocks).toHaveLength(1);
        expect(promptBlocks[0]?.text).not.toContain('<cindy-skills>');
        expect(promptBlocks[0]?.text).toContain('<skill name="opencli"');
        expect(promptBlocks[0]?.text).toContain('Use opencli to inspect pages.');
        expect(promptBlocks[0]?.text).toContain('check homepage');
      } finally {
        await resumed.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // 测试价值
  // - 生产入口与可观察结果：seedAgyStateDir 与 AntigravityAgent.startSession；
  //   验证从原生 `<homeDir>/.gemini/config/config.json` 仅同步 `userSettings.orchestratorModel` /
  //   `orchestratorExecutorModel` 到任务隔离的 `<stateDir>/config/config.json`，不拷贝权限/沙箱/插件等
  //   其他配置；保留任务目录已有运行时键；当原生配置恢复默认（删除字段）时清理任务目录中的陈旧覆盖值；
  //   缺失或损坏源文件不阻断启动。
  // - Bug／规则依据：Cindy 以独立 `--gemini_dir=<stateDir>` 启动 `agy acp`，此前未同步这两个字段，
  //   导致用户在 Antigravity App 中配置的 Orchestrator / Executor 模型与 effort 在 Cindy 中不生效。
  // - 现有覆盖缺口：index.test.ts 原用例 `getEnv: () => ({})` 未覆盖 `seedAgyStateDir` 的配置同步与复位。
  // - 最小失败输入：`<homeDir>/.gemini/config/config.json` 含 `userSettings.orchestratorModel` 时调用
  //   `AntigravityAgent.startSession`，检查 `<stateDir>/config/config.json` 是否包含该字段且不含权限/插件。
  // - tier：unit（临时目录文件读写 + 进程内 fake AgyProcess，无外部进程或真实 HOME 读取）。
  it('syncs only orchestratorModel and orchestratorExecutorModel from native Agy config into the isolated stateDir', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'cindy-agy-orch-cfg-'));
    try {
      const fakeHome = path.join(root, 'home');
      const stateDir = path.join(root, 'state');
      const nativeConfig = path.join(fakeHome, '.gemini', 'config', 'config.json');
      await mkdir(path.dirname(nativeConfig), { recursive: true });
      await writeFile(nativeConfig, JSON.stringify({
        plugins: { swarm: { enabled: true } },
        userSettings: {
          orchestratorModel: 'MODEL_PLACEHOLDER_M532',
          orchestratorExecutorModel: 'MODEL_PLACEHOLDER_M540',
          permissionPreset: 'AGENT_PERMISSION_PRESET_TURBO',
          enableTerminalSandbox: false,
          nonWorkspaceFileAccessPolicy: 'AGENT_SETTING_POLICY_ALLOW',
        },
      }));

      // Start via AntigravityAgent.startSession with fakeHome in env.HOME.
      const agent = new AntigravityAgent({
        binaryPath: '/test/agy',
        logger: createConsoleLogger('agy-orch-cfg-test'),
        auth: {
          getState: async () => ({ authenticated: true }),
          triggerLogin: async () => ({ authenticated: true }),
          logout: async () => {},
          getAuthEnv: async () => ({}),
        },
        runtimeConfig: { systemPrompt: 'Fixture instructions' },
        prepareAcp: async () => ({ stateDir, servers: [], dispose() {} }),
        getEnv: () => ({ HOME: fakeHome }),
        getDiscoveredCapabilities: () => undefined,
      });
      new AgyProcess('acp-orch-cfg');
      const handle = await agent.startSession({ workingDir: root, model: 'gemini-4-neon' });
      await handle.close();

      const syncedConfigPath = path.join(stateDir, 'config', 'config.json');
      expect(JSON.parse(await readFile(syncedConfigPath, 'utf8'))).toEqual({
        userSettings: {
          orchestratorModel: 'MODEL_PLACEHOLDER_M532',
          orchestratorExecutorModel: 'MODEL_PLACEHOLDER_M540',
        },
      });

      // Preserve task-local keys written by agy acp, update changed values, and clear reset keys.
      await writeFile(syncedConfigPath, JSON.stringify({
        plugins: { localOnly: { enabled: true } },
        userSettings: {
          orchestratorModel: 'MODEL_PLACEHOLDER_M532',
          orchestratorExecutorModel: 'MODEL_PLACEHOLDER_M540',
          themeMode: 'THEME_MODE_DARK',
        },
      }));
      await writeFile(nativeConfig, JSON.stringify({
        userSettings: {
          orchestratorModel: 'MODEL_PLACEHOLDER_M533',
          // orchestratorExecutorModel removed (reset to default)
        },
      }));
      await seedAgyStateDir(stateDir, { homeDir: fakeHome });
      expect(JSON.parse(await readFile(syncedConfigPath, 'utf8'))).toEqual({
        plugins: { localOnly: { enabled: true } },
        userSettings: {
          orchestratorModel: 'MODEL_PLACEHOLDER_M533',
          themeMode: 'THEME_MODE_DARK',
        },
      });

      // Missing / malformed / invalid values fail safely and do not create config.json on fresh stateDir.
      const freshState = path.join(root, 'fresh-state');
      await writeFile(nativeConfig, JSON.stringify({
        userSettings: {
          orchestratorModel: 'bad value with spaces',
          orchestratorExecutorModel: { nested: true },
        },
      }));
      await seedAgyStateDir(freshState, { homeDir: fakeHome });
      await expect(stat(path.join(freshState, 'config', 'config.json'))).rejects.toThrow();

      await writeFile(nativeConfig, '{not valid json');
      await expect(seedAgyStateDir(freshState, { homeDir: fakeHome })).resolves.toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
