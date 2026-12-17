import { describe, expect, it } from 'vitest';
import { LOCKED_USE_IDLE_MS, LockedUseController, type LockedUseDeps } from '../lockedUse';

function setup(overrides: Partial<LockedUseDeps> = {}) {
  const state = {
    now: 0,
    locked: true,
    covered: false,
    allowed: true,
    running: true,
    viewer: false,
    secure: false,
    coverFails: false,
    unlockError: null as string | null,
    duringUnlock: null as (() => void) | null,
    events: [] as string[],
  };
  const deps: LockedUseDeps = {
    ready: async () => 'ready',
    screenLocked: () => state.locked,
    allowed: async () => state.allowed,
    running: () => state.running,
    remoteViewer: () => state.viewer,
    secureInput: async () => state.secure,
    screenShared: async () => false,
    cover: async () => {
      if (state.coverFails) throw new Error('DESKTOP_PRIVACY_UNAVAILABLE');
      state.covered = true;
      state.events.push('cover');
    },
    covered: () => state.covered,
    uncover: async (reason) => {
      state.events.push(`uncover:${reason}`);
      if (state.covered && !state.locked) state.locked = true;
      state.covered = false;
    },
    unlock: async () => {
      state.events.push('unlock');
      state.duringUnlock?.();
      if (state.unlockError) throw new Error(state.unlockError);
      state.locked = false;
    },
    cancelUnlock: () => state.events.push('cancel'),
    lock: async () => {
      state.events.push('lock');
      state.locked = true;
    },
    now: () => state.now,
    log: () => {},
    ...overrides,
  };
  return { state, controller: new LockedUseController(deps) };
}

describe('LockedUseController', () => {
  it('covers before unlocking and locks again once the task stops or goes quiet', async () => {
    const { state, controller } = setup();
    await expect(controller.prepare('task-1')).resolves.toBe('unlocked');
    expect(state.events).toEqual(['cover', 'unlock']);
    controller.unlocked();
    await controller.tick();
    expect(state.locked).toBe(false);
    state.running = false;
    await controller.tick();
    expect(state.events.at(-1)).toBe('uncover:finished');
    expect(state.locked).toBe(true);

    state.running = true;
    state.now += 60_000;
    await expect(controller.prepare('task-1')).resolves.toBe('unlocked');
    state.now += LOCKED_USE_IDLE_MS - 1;
    await expect(controller.prepare('task-1')).resolves.toBe('not_locked');
    state.now += LOCKED_USE_IDLE_MS - 1;
    await controller.tick();
    expect(state.locked).toBe(false);
    state.now += 1;
    await controller.tick();
    expect(state.locked).toBe(true);
  });

  it('never unlocks without the cover, nor for a task the host does not allow', async () => {
    const { state, controller } = setup();
    state.allowed = false;
    await expect(controller.prepare('guest-task')).resolves.toBe('not_allowed');
    state.allowed = true;
    state.coverFails = true;
    await expect(controller.prepare('task-1')).resolves.toBe('unavailable');
    expect(state.events).not.toContain('unlock');
    expect(state.locked).toBe(true);
    expect(controller.refusal()).toBe('unavailable');
  });

  it('locks again and pauses when someone touches the Mac during the unlock, until the owner unlocks', async () => {
    const { state, controller } = setup();
    state.duringUnlock = () => {
      state.covered = false;
      controller.touched();
    };
    await expect(controller.prepare('task-1')).resolves.toBe('paused');
    expect(state.events).toEqual(['cover', 'unlock', 'cancel', 'lock', 'uncover:unlock no longer wanted']);
    expect(state.locked).toBe(true);

    controller.unlocked();
    state.duringUnlock = null;
    await expect(controller.prepare('task-1')).resolves.toBe('paused');

    state.now += 10_000;
    controller.unlocked();
    state.locked = true;
    await expect(controller.prepare('task-1')).resolves.toBe('unlocked');
  });

  it('does not unlock when someone touches the lock screen while the cover goes up', async () => {
    const { state, controller } = setup({
      cover: async () => {
        state.events.push('cover');
        controller.touched();
      },
    });
    await expect(controller.prepare('task-1')).resolves.toBe('paused');
    expect(state.events).not.toContain('unlock');
    expect(state.locked).toBe(true);
  });

  it('tells in advance whether it can unlock, without covering, unlocking or changing the last refusal', async () => {
    let ready: 'ready' | 'off' | 'needs_setup' = 'ready';
    const { state, controller } = setup({ ready: async () => ready });
    await expect(controller.outlook()).resolves.toBe('ready');
    state.viewer = true;
    await expect(controller.outlook()).resolves.toBe('remote_viewer');
    state.viewer = false;
    ready = 'off';
    await expect(controller.outlook()).resolves.toBe('off');
    ready = 'needs_setup';
    await expect(controller.outlook()).resolves.toBe('needs_setup');
    expect(state.events).toEqual([]);
    expect(controller.refusal()).toBeNull();

    ready = 'ready';
    state.unlockError = 'CREDENTIAL_UNLOCK_UNAVAILABLE';
    await controller.prepare('task-1');
    await expect(controller.outlook()).resolves.toBe('failed');
    state.now += 60_000;
    await expect(controller.outlook()).resolves.toBe('ready');
    controller.touched();
    await expect(controller.outlook()).resolves.toBe('paused');
  });

  it('locks the Mac itself when ending the cover left it unlocked', async () => {
    const { state, controller } = setup({
      uncover: async (reason) => {
        state.events.push(`uncover:${reason}`);
        state.covered = false;
      },
    });
    await controller.prepare('task-1');
    state.running = false;
    await controller.tick();
    expect(state.events.slice(-2)).toEqual(['uncover:finished', 'lock']);
    expect(state.locked).toBe(true);
  });

  it('lets only tasks allowed to unlock use the Mac it opened, never a plugin', async () => {
    const allowed = new Set(['task-1', 'task-2']);
    const { state, controller } = setup({ allowed: async (id) => allowed.has(id) });
    await expect(controller.prepare('task-1')).resolves.toBe('unlocked');
    await expect(controller.prepare('im-guest-task')).resolves.toBe('busy');
    await expect(controller.prepare(null)).resolves.toBe('busy');
    await expect(controller.prepare('task-2')).resolves.toBe('not_locked');
    state.running = false;
    await controller.tick();
    expect(state.locked).toBe(true);
    await expect(controller.prepare(null)).resolves.toBe('not_locked');
  });

  it.each([
    ['a remote viewer connects', (state: { viewer: boolean }) => { state.viewer = true; }],
    ['an app turns on secure keyboard input', (state: { secure: boolean }) => { state.secure = true; }],
  ])('locks again when %s, and never unlocks with a viewer connected', async (_case, change) => {
    const { state, controller } = setup();
    await expect(controller.prepare('task-1')).resolves.toBe('unlocked');
    change(state as never);
    await controller.tick();
    expect(state.locked).toBe(true);
    expect(state.covered).toBe(false);
    state.secure = false;
    if (state.viewer) await expect(controller.prepare('task-1')).resolves.toBe('remote_viewer');
  });

  it('asks for setup again when the saved password is rejected, without retrying it', async () => {
    const { state, controller } = setup();
    state.unlockError = 'CREDENTIAL_SAVED_BINDING_CHANGED';
    await expect(controller.prepare('task-1')).resolves.toBe('needs_setup');
    expect(state.events).toEqual(['cover', 'unlock', 'uncover:unlock failed']);
    expect(state.covered).toBe(false);
    expect(controller.refusal()).toBe('needs_setup');
  });
});
