import { describe, expect, it, vi } from 'vitest';

import type { AgentEvent, SessionSendResult } from '@cindy/maker-core';

import { GoalController } from '../controller';
import { APP_QUIT_MARK, isQuitMarked, withQuitMark } from '../types';
import type { GoalControllerDeps, GoalState, GoalStorageLike, SessionLike } from '../types';

class Session implements SessionLike {
  readonly id = 's1';
  readonly agentKind = 'claude-code' as const;
  readonly sends: string[] = [];
  failWith: Error | null = null;
  running = false;
  private listener: ((event: AgentEvent) => void) | null = null;

  async send(
    message: { type: 'user'; content: string } | string,
    opts?: { onDispatching?: () => void; onAccepted?: () => void | Promise<void> },
  ): Promise<SessionSendResult> {
    if (this.failWith) throw this.failWith;
    this.sends.push(typeof message === 'string' ? message : message.content);
    opts?.onDispatching?.();
    await opts?.onAccepted?.();
    return { accepted: true };
  }

  onEvent(listener: (event: AgentEvent) => void): () => void {
    this.listener = listener;
    return () => {
      if (this.listener === listener) this.listener = null;
    };
  }

  isTurnRunning(): boolean {
    return this.running;
  }

  async abort(): Promise<void> {}

  endGoalTurnAskingToContinue(): void {
    this.listener?.({ type: 'tool_use', data: { name: 'Bash' } } as AgentEvent);
    this.listener?.({ type: 'text', data: { text: '```json\n{"goal_status":"continue","reason":"wip"}\n```', isFinal: true } } as AgentEvent);
    this.listener?.({ type: 'status', data: { isRunning: false, tokenUsage: 0 } } as AgentEvent);
    this.listener?.({ type: 'done', data: {}, turnOrigin: { kind: 'goal' } } as AgentEvent);
  }
}

class Storage implements GoalStorageLike {
  readonly rows = new Map<string, GoalState>();
  async get(sessionId: string): Promise<GoalState | null> {
    const row = this.rows.get(sessionId);
    return row ? { ...row } : null;
  }
  async upsert(state: GoalState): Promise<void> {
    this.rows.set(state.sessionId, { ...state });
  }
  async update(sessionId: string, patch: Partial<GoalState>): Promise<GoalState | null> {
    const row = this.rows.get(sessionId);
    if (!row) return null;
    this.rows.set(sessionId, { ...row, ...patch });
    return { ...row, ...patch };
  }
  async clear(sessionId: string): Promise<void> {
    this.rows.delete(sessionId);
  }
  async listActive(): Promise<GoalState[]> {
    return [...this.rows.values()].filter((row) => row.status === 'active');
  }
  async listUsageLimited(): Promise<GoalState[]> {
    return [...this.rows.values()].filter((row) => row.status === 'usageLimited');
  }
  markQuitSync(sessionId: string): void {
    const row = this.rows.get(sessionId);
    if (row?.status === 'active' && !isQuitMarked(row.lastReason)) this.rows.set(sessionId, { ...row, lastReason: withQuitMark(row.lastReason) });
  }
}

function controllerFor(storage: Storage, session: Session, opts: { live: boolean | (() => boolean); quitting?: () => boolean }) {
  const live = typeof opts.live === 'function' ? opts.live : () => opts.live as boolean;
  const statuses: Array<string | null> = [];
  const deps: GoalControllerDeps = {
    storage,
    getSession: (id) => (live() && id === session.id ? session : undefined),
    ensureSession: async (id) => (id === session.id ? session : undefined),
    isSessionInTurn: () => false,
    stopActiveGoalTurn: () => {},
    emitStatus: (update) => { statuses.push(update.goal?.lastReason ?? null); },
    getDefaults: () => ({ maxTurns: 20, budgetTokens: null, noProgressLimit: 3 }),
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    now: () => 1_000,
    continuationDebounceMs: 0,
    isShuttingDown: opts.quitting,
  };
  return Object.assign(new GoalController(deps), { statuses });
}

const reasonOf = async (storage: Storage) => (await storage.get('s1'))?.lastReason;

describe('a goal cut off by the app quitting', () => {
  it('stays active when its next turn cannot be sent, and carries on with its last note after the restart', async () => {
    const storage = new Storage();
    const session = new Session();
    let quitting = false;
    const before = controllerFor(storage, session, { live: true, quitting: () => quitting });
    await before.setGoal({ sessionId: 's1', objective: 'ship it', agentKind: 'claude-code' });
    expect(session.sends).toHaveLength(1);

    quitting = true;
    session.failWith = new Error('[DEVICE_LINK_NOT_CONNECTED] device-link client not initialized');
    session.endGoalTurnAskingToContinue();
    await vi.waitFor(async () => expect(await reasonOf(storage)).toBe(`${APP_QUIT_MARK}wip`));
    expect((await storage.get('s1'))?.status).toBe('active');
    await before.dispose();

    session.failWith = null;
    const after = controllerFor(storage, session, { live: false });
    await after.resumeActiveGoals();
    await vi.waitFor(() => expect(session.sends).toHaveLength(2));
    expect(session.sends[1]).toContain('Last status note: wip');
    expect(session.sends[1]).not.toContain(APP_QUIT_MARK);
    expect(await reasonOf(storage)).toBe('wip');
    expect(after.statuses.some((reason) => reason?.startsWith(APP_QUIT_MARK))).toBe(false);
    await after.dispose();
  });

  it('marks a goal whose turn is still running when the app quits, and resumes it after the restart', async () => {
    const storage = new Storage();
    const session = new Session();
    const before = controllerFor(storage, session, { live: true });
    await before.setGoal({ sessionId: 's1', objective: 'ship it', agentKind: 'claude-code' });
    session.running = true;
    before.markDrivenGoalsForQuit();
    expect(await reasonOf(storage)).toBe(APP_QUIT_MARK);
    await before.dispose();

    session.running = false;
    const after = controllerFor(storage, session, { live: false });
    await after.resumeActiveGoals();
    await vi.waitFor(() => expect(session.sends).toHaveLength(2));
    expect(await reasonOf(storage)).toBeNull();
    await after.dispose();
  });

  it('clears the mark when the task is opened before the startup scan reaches it', async () => {
    const storage = new Storage();
    const session = new Session();
    await storage.upsert({
      sessionId: 's1', objective: 'ship it', status: 'active', budgetTokens: null, maxTurns: null, noProgressLimit: null,
      turnsUsed: 1, tokensUsed: 0, noProgressStreak: 0, usageResetAt: null, networkFirstFailedAt: null, networkOnlineAttempts: 0,
      lastReason: withQuitMark('half done'), agentKind: 'claude-code', startedAt: 100, updatedAt: 100,
    });
    const controller = controllerFor(storage, session, { live: false });
    await controller.resumeOnOpen('s1');
    await vi.waitFor(() => expect(session.sends).toHaveLength(1));
    expect(session.sends[0]).toContain('Last status note: half done');
    expect(await reasonOf(storage)).toBe('half done');
    await controller.resumeActiveGoals();
    expect(session.sends).toHaveLength(1);
    await controller.dispose();
  });

  it('still blocks on a dispatch failure while the app keeps running', async () => {
    const storage = new Storage();
    const session = new Session();
    const controller = controllerFor(storage, session, { live: true, quitting: () => false });
    await controller.setGoal({ sessionId: 's1', objective: 'ship it', agentKind: 'claude-code' });
    session.failWith = new Error('provider rejected the request');
    session.endGoalTurnAskingToContinue();
    await vi.waitFor(async () => expect((await storage.get('s1'))?.status).toBe('blocked'));
    await controller.dispose();
  });

  it('picks a dormant goal back up once its task comes back and finishes a turn on its own', async () => {
    const storage = new Storage();
    const session = new Session();
    const before = controllerFor(storage, session, { live: true });
    await before.setGoal({ sessionId: 's1', objective: 'ship it', agentKind: 'claude-code' });
    await before.dispose();
    let live = false;
    const after = controllerFor(storage, session, { live: () => live });
    await after.resumeActiveGoals();
    expect(session.sends).toHaveLength(1);
    live = true;
    await after.maybeContinueActiveGoal('s1');
    await vi.waitFor(() => expect(session.sends).toHaveLength(2));
    expect(session.sends[1]).toMatch(/^\[Goal\][\s\S]*ship it/);
    await after.maybeContinueActiveGoal('s1');
    session.endGoalTurnAskingToContinue();
    await vi.waitFor(() => expect(session.sends).toHaveLength(3));
    expect(session.sends[2]).toContain('Last status note: wip');
    await after.dispose();
  });

  it('does not bring back a task that is not running, or one being quit, to take up its goal', async () => {
    const storage = new Storage();
    const session = new Session();
    const before = controllerFor(storage, session, { live: true });
    await before.setGoal({ sessionId: 's1', objective: 'ship it', agentKind: 'claude-code' });
    await before.dispose();
    let live = false;
    let quitting = false;
    const after = controllerFor(storage, session, { live: () => live, quitting: () => quitting });
    await after.resumeActiveGoals();
    await after.maybeContinueActiveGoal('s1');
    live = true;
    quitting = true;
    await after.maybeContinueActiveGoal('s1');
    expect(session.sends).toHaveLength(1);
    expect(await reasonOf(storage)).toBeNull();
    await after.dispose();
  });

  it('only looks at goals left dormant at startup when a task goes idle', async () => {
    const storage = new Storage();
    const session = new Session();
    const reads = vi.spyOn(storage, 'get');
    const controller = controllerFor(storage, session, { live: true });
    await controller.resumeActiveGoals();
    reads.mockClear();
    await controller.maybeContinueActiveGoal('s1');
    await controller.maybeContinueActiveGoal('other');
    expect(reads).not.toHaveBeenCalled();
    expect(session.sends).toHaveLength(0);
    await controller.dispose();
  });

  it('leaves unmarked active goals of tasks that are not open dormant at startup', async () => {
    const storage = new Storage();
    const session = new Session();
    const before = controllerFor(storage, session, { live: true });
    await before.setGoal({ sessionId: 's1', objective: 'ship it', agentKind: 'claude-code' });
    await before.dispose();
    const after = controllerFor(storage, session, { live: false });
    await after.resumeActiveGoals();
    expect(session.sends).toHaveLength(1);
    expect((await storage.get('s1'))?.status).toBe('active');
    await after.dispose();
  });
});
