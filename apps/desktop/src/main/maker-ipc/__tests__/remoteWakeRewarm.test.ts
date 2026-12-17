import { describe, expect, it, vi } from 'vitest';

import {
  createRemoteWakeRewarm,
  pickRemoteWakeRewarmSessions,
  REMOTE_WAKE_REWARM_RECENT_MS,
  type RemoteWakeRewarmCandidate,
  type RemoteWakeRewarmDeps,
} from '../remoteWakeRewarm.js';

const NOW = 1_000_000_000;

function candidate(sessionId: string, agoMs: number | null, companion = false): RemoteWakeRewarmCandidate {
  return { sessionId, companion, userSendAt: agoMs === null ? null : NOW - agoMs };
}

describe('pickRemoteWakeRewarmSessions', () => {
  it('keeps every recently used teammate chat and only the newest ordinary tasks', () => {
    const picked = pickRemoteWakeRewarmSessions([
      candidate('task-old', 5_000),
      candidate('mate-a', 9_000, true),
      candidate('task-new', 1_000),
      candidate('task-mid', 3_000),
      candidate('task-older', 7_000),
      candidate('mate-b', 2_000, true),
    ], NOW, 3);
    expect(picked).toEqual(['mate-b', 'mate-a', 'task-new', 'task-mid', 'task-old']);
  });

  it('skips conversations never sent in or idle for more than a day', () => {
    const picked = pickRemoteWakeRewarmSessions([
      candidate('never', null, true),
      candidate('stale-mate', REMOTE_WAKE_REWARM_RECENT_MS + 1, true),
      candidate('stale-task', REMOTE_WAKE_REWARM_RECENT_MS + 1),
      candidate('fresh', 60_000),
    ], NOW);
    expect(picked).toEqual(['fresh']);
  });
});

function harness(candidates: RemoteWakeRewarmCandidate[]) {
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let nextTimer = 0;
  let resume: (() => void) | null = null;
  const stopResume = vi.fn();
  const rewarm = vi.fn<RemoteWakeRewarmDeps['rewarm']>(async (id) => id !== 'already-live');
  const info = vi.fn();
  const handle = createRemoteWakeRewarm({
    onResume: (listener) => {
      resume = listener;
      return stopResume;
    },
    listCandidates: async () => candidates,
    rewarm,
    now: () => NOW,
    setTimer: (fn, ms) => {
      const id = ++nextTimer;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimer: (id) => timers.delete(id as number),
    log: { info, warn: vi.fn() },
  }, [10, 30]);
  const fire = async (ms: number) => {
    for (const [id, timer] of [...timers]) {
      if (timer.ms !== ms) continue;
      timers.delete(id);
      timer.fn();
    }
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { handle, timers, rewarm, info, stopResume, resume: () => resume?.(), fire };
}

describe('createRemoteWakeRewarm', () => {
  it('rewarms the picked conversations on each delayed sweep after waking', async () => {
    const h = harness([candidate('mate', 1_000, true), candidate('already-live', 2_000)]);
    h.resume();
    expect([...h.timers.values()].map((timer) => timer.ms)).toEqual([10, 30]);
    await h.fire(10);
    expect(h.rewarm.mock.calls.map(([id]) => id)).toEqual(['mate', 'already-live']);
    expect(h.info).toHaveBeenCalledWith('remote wake rewarm', { attempt: 1, picked: 2, rewarmed: 1 });
    await h.fire(30);
    expect(h.rewarm).toHaveBeenCalledTimes(4);
  });

  it('restarts the sweep schedule when waking again and stops after dispose', async () => {
    const h = harness([candidate('mate', 1_000, true)]);
    h.resume();
    h.resume();
    expect(h.timers.size).toBe(2);
    h.handle.dispose();
    expect(h.timers.size).toBe(0);
    expect(h.stopResume).toHaveBeenCalledTimes(1);
    h.resume();
    expect(h.timers.size).toBe(0);
    expect(h.rewarm).not.toHaveBeenCalled();
  });
});
