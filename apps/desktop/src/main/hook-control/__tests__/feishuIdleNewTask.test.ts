import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HookMessage, TaskDispatchPayload } from '@cindy/slack-hook-protocol';

import type { SessionRuntimeRouteChange } from '../../maker-ipc/sessionRuntimeControl';
import { createHookBindingStore } from '../bindings';
import { createHookDispatcher, type HookDispatcherDeps, type HookRunRequest } from '../dispatcher';
import { IDLE_NEW_TASK_AFTER_MS, latestActivity, readFeishuIdleNewTask, setFeishuIdleNewTask } from '../feishuIdleNewTaskCore';
import { companionLaneKey, officialCompanionLane } from '../officialCompanionLane';
import { readCompanionRouteNotice } from '../replyNotices';
import { createSlackHookStore, type HookConnectionConfig } from '../store';

vi.mock('../../im/shared/imText.js', () => ({
  imText: (key: string, params?: Record<string, unknown>) => `${key.split('.').at(-1)}${params ? JSON.stringify(params) : ''}`,
}));

const NOW = Date.parse('2026-12-16T08:01:33.000Z');
const DM = 'feishu:dm:cli_bot:ou_user:g1';
const CONNECTION = 'account:feishu';
const HOME = path.resolve('/companion/home');
const DIALOGUES = path.resolve('/userdata/dialogues');
const log = { info: () => {}, warn: () => {} };

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feishu-idle-'));
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});


function harness(options: { companion?: boolean; idleNewTask?: boolean; deps?: Partial<HookDispatcherDeps> } = {}) {
  const config: HookConnectionConfig = {
    id: CONNECTION, name: 'Cindy Feishu', url: 'wss://x', enabled: true, workspaces: {}, createdAt: 0,
    companionBotId: options.companion === false ? null : 'bot-one', idleNewTask: options.idleNewTask ?? true,
  };
  const tasks = new Map<string, { lastActivityAt: number; workingDir: string; companion: boolean }>();
  const lanes = new Map<string, string>();
  const runs: HookRunRequest[] = [];
  const busy = new Set<string>();
  const sent: HookMessage[] = [];
  const bindings = createHookBindingStore({ filePath: path.join(dir, 'hook-bindings.json'), log });
  const dispatcher = createHookDispatcher({
    getConnection: () => config,
    bindings,
    dialogue: { rootDir: () => DIALOGUES, allocateDir: async (id) => path.join(DIALOGUES, id) },
    resolveCompanionTarget: async (_bot, key) => {
      const existing = lanes.get(key);
      if (existing) return { sessionId: existing, workingDir: HOME };
      const sessionId = `lane-${lanes.size + 1}`;
      lanes.set(key, sessionId);
      tasks.set(sessionId, { lastActivityAt: Date.now(), workingDir: HOME, companion: true });
      return { sessionId, workingDir: HOME, initialTopicTitle: 'topic' };
    },
    runner: {
      isBusy: (id) => busy.has(id),
      inspect: async (id) => {
        const task = tasks.get(id);
        return task ? { workingDir: task.workingDir, usable: true, companionOwned: task.companion, lastActivityAt: task.lastActivityAt } : null;
      },
      run: async (req) => {
        runs.push(req);
        tasks.set(req.sessionId, { lastActivityAt: Date.now(), workingDir: req.workingDir, companion: Boolean(req.companionBotId) });
        return { status: 'ok', finalText: 'answer', errorMessage: null, durationMs: 1 };
      },
    },
    taskLink: (id) => `cindy://session/${id}`,
    log,
    ...options.deps,
  });
  let seq = 0;
  function post(externalKey: string): string {
    const payload: TaskDispatchPayload = {
      requestId: `req-${++seq}`, externalKey, workspace: 'chat', sessionId: null, prompt: 'hi', source: { im: 'feishu', userText: 'hi' },
    };
    dispatcher.handleDispatch(CONNECTION, payload, (message) => { sent.push(message); return true; });
    return payload.requestId;
  }
  function ack() {
    const requestId = post(DM);
    return vi.waitFor(() => {
      const found = sent.find((message) => message.type === 'task.ack' && message.payload.requestId === requestId);
      if (found?.type !== 'task.ack') throw new Error('no ack yet');
      return found.payload;
    });
  }
  async function say(externalKey = DM): Promise<{ sessionId: string; reply: string }> {
    const requestId = post(externalKey);
    const end = await vi.waitFor(() => {
      const found = sent.find((message) => message.type === 'turn.end' && message.payload.requestId === requestId);
      if (found?.type !== 'turn.end') throw new Error('no reply yet');
      return found;
    });
    return { sessionId: runs.at(-1)!.sessionId, reply: end.payload.finalText };
  }
  return { say, ack, config, tasks, runs, busy, bindings, dispatcher, pass: (ms: number) => vi.setSystemTime(Date.now() + ms) };
}

describe.each([{ companion: true }, { companion: false }])('feishu direct chat idle for a day (companion: $companion)', ({ companion }) => {
  it('starts one new task, links the old one once, then keeps using the new task', async () => {
    const h = harness({ companion });
    const first = await h.say();
    expect(first.reply).toBe('answer');

    h.pass(IDLE_NEW_TASK_AFTER_MS - 60_000);
    expect((await h.say()).sessionId).toBe(first.sessionId);

    h.pass(IDLE_NEW_TASK_AFTER_MS);
    const second = await h.say();
    expect(second.sessionId).not.toBe(first.sessionId);
    expect(second.reply).toBe(`idleNewTask${JSON.stringify({ link: `cindy://session/${first.sessionId}` })}\n\nanswer`);

    expect(await h.say()).toEqual({ sessionId: second.sessionId, reply: 'answer' });
    h.pass(IDLE_NEW_TASK_AFTER_MS);
    expect((await h.say()).sessionId).not.toBe(second.sessionId);
    h.dispatcher.dispose();
  });

  it('keeps the task when the setting is off, the task is busy, or the chat is a group', async () => {
    const off = harness({ companion, idleNewTask: false });
    const kept = await off.say();
    off.pass(IDLE_NEW_TASK_AFTER_MS * 5);
    expect((await off.say()).sessionId).toBe(kept.sessionId);
    off.dispatcher.dispose();
    fs.rmSync(path.join(dir, 'hook-bindings.json'), { force: true });

    const h = harness({ companion });
    const group = 'feishu:topic:cli_bot:oc_chat:om_root:ou_user:g1';
    const grouped = await h.say(group);
    const direct = await h.say();
    h.pass(IDLE_NEW_TASK_AFTER_MS * 5);
    expect((await h.say(group)).sessionId).toBe(grouped.sessionId);
    h.busy.add(direct.sessionId);
    const before = h.runs.length;
    expect(await h.ack()).toMatchObject({ result: 'queued', sessionId: direct.sessionId });
    expect(h.runs).toHaveLength(before);
    expect(h.bindings.get(CONNECTION, DM)).toBe(direct.sessionId);
    h.dispatcher.dispose();
  });
});

it('continues the new companion task after an app restart', async () => {
  const lanes = new Map<string, string>();
  const tasks = new Map<string, number>();
  const boot = () => harness({ deps: {
    resolveCompanionTarget: async (_bot, key) => {
      const existing = lanes.get(key);
      if (existing) return { sessionId: existing, workingDir: HOME };
      const sessionId = `kept-${lanes.size + 1}`;
      lanes.set(key, sessionId);
      tasks.set(sessionId, Date.now());
      return { sessionId, workingDir: HOME, initialTopicTitle: 'topic' };
    },
  } });
  const before = boot();
  const first = await before.say();
  before.pass(IDLE_NEW_TASK_AFTER_MS);
  const second = await before.say();
  expect(second.sessionId).not.toBe(first.sessionId);
  before.dispatcher.dispose();

  const after = boot();
  expect((await after.say()).sessionId).toBe(second.sessionId);
  const lane = after.bindings.lane?.(CONNECTION, DM);
  const { routeKey } = officialCompanionLane('feishu', companionLaneKey(DM, lane));
  expect(after.dispatcher.boundFeishuConversation?.(CONNECTION, second.sessionId, HOME, { botId: 'bot-one', routeKey })?.key).toBe(DM);
  after.dispatcher.dispose();
});

describe('companion model change notice', () => {
  const change = (patch: Partial<SessionRuntimeRouteChange> = {}): SessionRuntimeRouteChange => ({
    at: '2026-12-16T08:01:33.659Z', by: 'config-sync', reason: 'config-sync',
    from: { agentKind: 'claude-code', model: 'claude-opus-5-5', providerId: 'anthropic', agentDeviceId: 'dev-a' },
    to: { agentKind: 'codex', model: 'gpt-6.3-astra', providerId: 'openai', agentDeviceId: null },
    ...patch,
  });
  const names = { model: async () => 'GPT-6.3-Astra', device: (id: string | null) => (id === null ? 'M5-Pro' : null) };

  it('covers only changes synced from companion settings', async () => {
    expect(await readCompanionRouteNotice(change(), names)).toEqual({
      at: '2026-12-16T08:01:33.659Z', model: 'GPT-6.3-Astra', device: 'M5-Pro',
    });
    expect(await readCompanionRouteNotice(change({ by: 'user', reason: 'explicit' }), names)).toBeNull();
    expect(await readCompanionRouteNotice(change({ reason: 'gateway-switch' }), names)).toBeNull();
    const sameRun = { ...change().from, providerId: 'anthropic-2' };
    expect(await readCompanionRouteNotice(change({ to: sameRun }), names)).toBeNull();
    expect(await readCompanionRouteNotice(null, names)).toBeNull();
  });

  it('is said once per change, in direct chats only', async () => {
    let at = 'first';
    const h = harness({ deps: { companionRouteNotice: async () => ({ at, model: 'Astra', device: null }) } });
    expect((await h.say()).reply).toBe('companionModelChanged{"model":"Astra"}\n\nanswer');
    expect((await h.say()).reply).toBe('answer');
    at = 'second';
    expect((await h.say()).reply).toBe('companionModelChanged{"model":"Astra"}\n\nanswer');
    at = 'third';
    expect((await h.say('feishu:topic:cli_bot:oc_chat:om_root:ou_user:g1')).reply).toBe('answer');
    h.dispatcher.dispose();
  });

  it('still delivers the answer when the model cannot be read', async () => {
    const h = harness({ deps: { companionRouteNotice: async () => { throw new Error('offline'); } } });
    expect((await h.say()).reply).toBe('answer');
    h.dispatcher.dispose();
  });
});

it('turns the setting off and back on, and is on by default', () => {
  const open = () => createSlackHookStore({
    filePath: path.join(dir, 'slack-hook.json'), defaultUrl: () => '', getAccountFingerprint: () => 'account-1234', log,
  });
  expect(readFeishuIdleNewTask(open())).toEqual({ enabled: true });
  expect(setFeishuIdleNewTask(open(), { enabled: false })).toEqual({ enabled: false });
  expect(readFeishuIdleNewTask(open())).toEqual({ enabled: false });
  expect(setFeishuIdleNewTask(open(), { enabled: true })).toEqual({ enabled: true });
  expect(() => setFeishuIdleNewTask(open(), { enabled: 'no' })).toThrow();
});

it('measures idleness from the latest real activity', () => {
  expect(latestActivity({ createdAt: 10, userSendAt: 30, lastActivityAt: 20, lastTurnEndedAt: null })).toBe(30);
  expect(latestActivity({})).toBeNull();
});
