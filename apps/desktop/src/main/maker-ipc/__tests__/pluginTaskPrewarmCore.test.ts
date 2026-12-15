import { describe, expect, it, vi } from 'vitest';

import { prewarmPluginTaskSession, type PluginTaskPrewarmDeps } from '../pluginTaskPrewarmCore.js';

type Opts = { id: string; agentKind: string };

function harness(patch: Partial<PluginTaskPrewarmDeps<Opts>> = {}) {
  const events: string[] = [];
  let locked = false;
  let pending: number | null = null;
  const deps: PluginTaskPrewarmDeps<Opts> = {
    isLive: () => false,
    withSendLock: async (_id, fn) => {
      events.push('lock');
      locked = true;
      try { return await fn(); } finally { locked = false; events.push('unlock'); }
    },
    hasPendingSwitch: () => pending !== null,
    pendingSwitchRevision: () => pending,
    applyPendingSwitch: vi.fn(async (_id: string, revision: number | undefined) => {
      events.push(`apply:${revision}`);
      pending = null;
    }),
    readCreateOpts: vi.fn(async (id: string) => {
      events.push('read');
      return { id, agentKind: 'claude-code' };
    }),
    requestPrewarm: vi.fn(async () => {
      events.push(locked ? 'prewarm:locked' : 'prewarm');
      return 'started';
    }),
    assertCurrent: () => {},
    ...patch,
  };
  return { deps, events, setPending: (revision: number | null) => { pending = revision; } };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('prewarmPluginTaskSession', () => {
  it('applies the pending route switch under the send lock, then starts the runtime outside it', async () => {
    const h = harness();
    h.setPending(7);
    await expect(prewarmPluginTaskSession(h.deps, 't')).resolves.toBe(true);
    await settle();
    expect(h.events).toEqual(['lock', 'apply:7', 'read', 'unlock', 'prewarm']);
    expect(h.deps.requestPrewarm).toHaveBeenCalledWith('t', { id: 't', agentKind: 'claude-code' });
  });

  it('starts without a switch when the route is already applied', async () => {
    const h = harness();
    await expect(prewarmPluginTaskSession(h.deps, 't')).resolves.toBe(true);
    await settle();
    expect(h.deps.applyPendingSwitch).not.toHaveBeenCalled();
    expect(h.events).toEqual(['lock', 'read', 'unlock', 'prewarm']);
  });

  it('does nothing for a task whose agent is already running', async () => {
    const h = harness({ isLive: () => true });
    await expect(prewarmPluginTaskSession(h.deps, 't')).resolves.toBe(false);
    expect(h.events).toEqual([]);
  });

  it('declines when the switch is still pending after applying it', async () => {
    const h = harness({ applyPendingSwitch: vi.fn(async () => {}) });
    h.setPending(3);
    await expect(prewarmPluginTaskSession(h.deps, 't')).resolves.toBe(false);
    await settle();
    expect(h.deps.readCreateOpts).not.toHaveBeenCalled();
    expect(h.deps.requestPrewarm).not.toHaveBeenCalled();
  });

  it('declines a task that may not be prewarmed', async () => {
    const h = harness({ readCreateOpts: vi.fn(async () => null) });
    await expect(prewarmPluginTaskSession(h.deps, 't')).resolves.toBe(false);
    await settle();
    expect(h.deps.requestPrewarm).not.toHaveBeenCalled();
  });

  it('stops when the caller is no longer current', async () => {
    const h = harness({ assertCurrent: () => { throw new Error('stale'); } });
    await expect(prewarmPluginTaskSession(h.deps, 't')).rejects.toThrow('stale');
    await settle();
    expect(h.deps.requestPrewarm).not.toHaveBeenCalled();
  });

  it('does not wait for the runtime and logs a start that fails', async () => {
    const warn = vi.fn();
    let finish!: () => void;
    const h = harness({
      requestPrewarm: vi.fn(() => new Promise<unknown>((_, reject) => { finish = () => reject(new Error('boom')); })),
      log: { warn },
    });
    await expect(prewarmPluginTaskSession(h.deps, 't')).resolves.toBe(true);
    await settle();
    finish();
    await settle();
    expect(warn).toHaveBeenCalledWith('plugin task prewarm failed', { taskId: 't', error: 'boom' });
  });
});
