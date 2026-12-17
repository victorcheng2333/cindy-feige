import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';

import {
  AGENT_PREWARM_COMPANION_ROLE_SQL,
  createAgentPrewarmer,
  isAgentDevicePrewarmEligible,
  isAgentPrewarmEligible,
  type AgentPrewarmDeps,
  type AgentPrewarmSessionRow,
} from '../agentPrewarm.js';

function harness(maxWarm = 2) {
  const timers = new Map<number, () => void>();
  let nextTimer = 0;
  const start = vi.fn<AgentPrewarmDeps['start']>(async () => true);
  const closeIfUnused = vi.fn<AgentPrewarmDeps['closeIfUnused']>(async () => {});
  const closedRuntimes = new Set<string>();
  const prewarmer = createAgentPrewarmer(
    {
      start,
      isLive: (sessionId) => !closedRuntimes.has(sessionId),
      closeIfUnused,
      setTimer: (fn) => {
        const id = ++nextTimer;
        timers.set(id, fn);
        return id;
      },
      clearTimer: (id) => timers.delete(id as number),
      log: { info: vi.fn(), warn: vi.fn() },
    },
    { maxWarm, idleMs: 1_000 },
  );
  const fireAll = () => {
    const pending = [...timers.values()];
    timers.clear();
    for (const fn of pending) fn();
  };
  return { prewarmer, start, closeIfUnused, fireAll, timers, closedRuntimes };
}

describe('Agent prewarm lifecycle', () => {
  it('keeps at most the newest unused runtimes and closes the oldest', async () => {
    const { prewarmer, closeIfUnused } = harness(2);
    for (const id of ['a', 'b', 'c']) await prewarmer.request(id, {});
    expect(prewarmer.warmSessionIds()).toEqual(['b', 'c']);
    expect(closeIfUnused.mock.calls.map(([id]) => id)).toEqual(['a']);
  });

  it('closes an unused runtime after the idle window but never one a send has used', async () => {
    const { prewarmer, closeIfUnused, fireAll, start } = harness();
    await prewarmer.request('idle', {});
    await prewarmer.request('used', {});
    await expect(prewarmer.request('idle', {})).resolves.toBe('warm');
    prewarmer.markUsed('used');
    fireAll();
    await Promise.resolve();
    expect(start).toHaveBeenCalledTimes(2);
    expect(closeIfUnused.mock.calls.map(([id]) => id)).toEqual(['idle']);
    expect(prewarmer.warmSessionIds()).toEqual([]);
  });

  it('starts again when the warm runtime was closed by a settings change, without closing anything', async () => {
    const { prewarmer, start, closeIfUnused, closedRuntimes } = harness();
    await prewarmer.request('a', {});
    closedRuntimes.add('a');
    const next = prewarmer.request('a', { model: 'new' });
    closedRuntimes.delete('a');
    await expect(next).resolves.toBe('started');
    expect(start).toHaveBeenCalledTimes(2);
    expect(start.mock.calls[1]).toEqual(['a', { model: 'new' }]);
    expect(closeIfUnused).not.toHaveBeenCalled();
    expect(prewarmer.warmSessionIds()).toEqual(['a']);
  });

  it('does not track a task whose runtime was not started by prewarm', async () => {
    const { prewarmer, start, timers } = harness();
    start.mockResolvedValueOnce(false);
    start.mockRejectedValueOnce(new Error('credential switch busy'));
    await expect(prewarmer.request('live', {})).resolves.toBe('skipped');
    await expect(prewarmer.request('broken', {})).resolves.toBe('skipped');
    expect(prewarmer.warmSessionIds()).toEqual([]);
    expect(timers.size).toBe(0);
  });
  it('does not hand a runtime to idle reclaim when a send took it over while it was starting', async () => {
    const { prewarmer, closeIfUnused, fireAll, start, timers } = harness();
    let finishStart!: (started: boolean) => void;
    start.mockImplementationOnce(() => new Promise<boolean>((resolve) => (finishStart = resolve)));
    const pending = prewarmer.request('racing', {});
    prewarmer.markUsed('racing');
    finishStart(true);
    await pending;
    expect(prewarmer.warmSessionIds()).toEqual([]);
    expect(timers.size).toBe(0);
    fireAll();
    await Promise.resolve();
    expect(closeIfUnused).not.toHaveBeenCalled();
    await prewarmer.request('racing', {});
    expect(prewarmer.warmSessionIds()).toEqual(['racing']);
  });
  it('counts runtimes that are still starting against the cap', async () => {
    const { prewarmer, start } = harness(2);
    const finish: Array<(started: boolean) => void> = [];
    start.mockImplementation(() => new Promise<boolean>((resolve) => finish.push(resolve)));
    const outcomes = ['a', 'b', 'c', 'd'].map((id) => prewarmer.request(id, {}));
    expect(start).toHaveBeenCalledTimes(2);
    await expect(outcomes[2]).resolves.toBe('skipped');
    await expect(outcomes[3]).resolves.toBe('skipped');
    finish.forEach((resolve) => resolve(true));
    await Promise.all(outcomes);
    expect(prewarmer.warmSessionIds()).toEqual(['a', 'b']);
  });
  describe('eligibility', () => {
    const row = (patch: Partial<AgentPrewarmSessionRow> = {}): AgentPrewarmSessionRow => ({
      status: 'active',
      source: 'desktop',
      workingDir: '/repo',
      remoteHostId: null,
      agentKind: 'cc',
      agentDeviceId: null,
      orcaRole: null,
      ...patch,
    });

    it('prewarms an ordinary local task whether or not it has been sent in yet', () => {
      expect(isAgentPrewarmEligible(row())).toBe(true);
    });

    it('prewarms Agy borrowed from another own computer', () => {
      expect(isAgentPrewarmEligible(row({ agentKind: 'antigravity', agentDeviceId: 'other-computer' }))).toBe(true);
    });

    it('prewarms Claude Code and Codex on another own computer, by stored and runtime kind', () => {
      expect(isAgentPrewarmEligible(row({ agentDeviceId: 'other-computer' }))).toBe(true);
      expect(isAgentPrewarmEligible(row({ agentKind: 'codex', agentDeviceId: 'other-computer' }))).toBe(true);
      expect(isAgentDevicePrewarmEligible('claude-code', 'other-computer')).toBe(true);
      expect(isAgentDevicePrewarmEligible('codex', 'other-computer')).toBe(true);
      expect(isAgentDevicePrewarmEligible('claude-code', 'share:abc')).toBe(false);
      expect(isAgentDevicePrewarmEligible('pi', 'other-computer')).toBe(false);
      expect(isAgentDevicePrewarmEligible('acp', 'other-computer')).toBe(false);
      expect(isAgentDevicePrewarmEligible('claude-code', 42)).toBe(false);
      expect(isAgentDevicePrewarmEligible('pi', null)).toBe(true);
    });

    it.each([
      { status: 'archived' },
      { source: 'scheduler' },
      { workingDir: null },
      { remoteHostId: 'ssh-1' },
      { agentKind: 'pi', agentDeviceId: 'other-computer' },
      { agentKind: 'acp', agentDeviceId: 'other-computer' },
      { agentDeviceId: 'share:abc' },
      { agentKind: 'antigravity', agentDeviceId: 'share:abc' },
      { orcaRole: 'worker' },
    ])('skips %o', (patch) => {
      expect(isAgentPrewarmEligible(row(patch))).toBe(false);
    });

    it('prewarms the owner chat and DM threads with a teammate, not its automated work', () => {
      expect(isAgentPrewarmEligible(row({ source: 'bot', companionRole: 'canonical' }))).toBe(true);
      expect(isAgentPrewarmEligible(row({ source: 'bot', companionRole: 'thread', agentDeviceId: 'other-computer' }))).toBe(true);
      for (const companionRole of ['history', 'delegation', 'group', 'channel', 'routine', 'collab', null, undefined]) {
        expect(isAgentPrewarmEligible(row({ source: 'bot', companionRole }))).toBe(false);
      }
      expect(isAgentPrewarmEligible(row({ source: 'bot', companionRole: 'canonical', agentDeviceId: 'share:abc' }))).toBe(false);
    });

    it('prewarms an Orca lead session but not a worker', () => {
      expect(isAgentPrewarmEligible(row({ orcaRole: 'lead' }))).toBe(true);
      expect(isAgentPrewarmEligible(row({ orcaRole: 'worker' }))).toBe(false);
    });

    it('skips a missing task', () => {
      expect(isAgentPrewarmEligible(undefined)).toBe(false);
    });
  });
  it('lets a send that arrives while the close is queued keep the runtime', async () => {
    const { prewarmer, closeIfUnused, fireAll } = harness();
    let stillUnused!: () => boolean;
    closeIfUnused.mockImplementationOnce(async (_id, check) => {
      stillUnused = check;
    });
    await prewarmer.request('racing', {});
    fireAll();
    await Promise.resolve();
    expect(stillUnused()).toBe(true);
    prewarmer.markUsed('racing');
    expect(stillUnused()).toBe(false);
  });
});

describe('companion role lookup', () => {
  it('reads the live link of each selected task, not the link row id', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY);
      CREATE TABLE bot_session_links (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, archived_at INTEGER);
      INSERT INTO sessions (id) VALUES ('mate'), ('task'), ('old');
      INSERT INTO bot_session_links VALUES ('link-1', 'mate', 'canonical', NULL), ('link-2', 'old', 'thread', 5);`);
    const rows = db.prepare(`SELECT "id", ${AGENT_PREWARM_COMPANION_ROLE_SQL} AS role FROM "sessions" ORDER BY "id"`).all();
    expect(rows).toEqual([{ id: 'mate', role: 'canonical' }, { id: 'old', role: null }, { id: 'task', role: null }]);
    db.close();
  });
});
