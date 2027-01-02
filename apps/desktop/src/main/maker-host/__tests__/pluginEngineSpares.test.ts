import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NodeWorkerProcess } from '../../cindy-brain/nodeRuntimeBroker.js';
import {
  createPluginEngineSpares,
  SPARE_ENGINE_MAX_AGE_MS,
  SPARE_ENGINE_REPLENISH_DELAY_MS,
  SPARE_ENGINE_RETRY_MS,
  SPARE_ENGINE_STARTUP_DELAY_MS,
} from '../pluginEngineSpares.js';

const KEY = '_ns__local__grok-build-acp:grok-build';
const available = [{ key: KEY, availability: { state: 'available' as const } }];

function setup() {
  const started: Array<{ proc: EventEmitter & { kill: ReturnType<typeof vi.fn> }; options: unknown }> = [];
  const spawn = vi.fn(async (_key: string, options?: unknown) => {
    const proc = Object.assign(new EventEmitter(), { pid: 100 + started.length, kill: vi.fn(() => true) });
    started.push({ proc, options });
    return proc as unknown as NodeWorkerProcess;
  });
  const spares = createPluginEngineSpares({ spawn, logger: { info: vi.fn(), warn: vi.fn() } });
  return { spares, spawn, started };
}

describe('plugin engine spares', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('hands the spare to the next local task in any folder and replaces it', async () => {
    const { spares, started } = setup();
    spares.sync(available);
    await vi.advanceTimersByTimeAsync(SPARE_ENGINE_STARTUP_DELAY_MS);
    expect(started).toHaveLength(1);
    expect(await spares.acquire(KEY, { workingDir: '/project' })).toBe(started[0]!.proc);
    expect(started).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(SPARE_ENGINE_REPLENISH_DELAY_MS);
    expect(started).toHaveLength(2);
    started[0]!.proc.emit('exit', 0, null);
    await vi.advanceTimersByTimeAsync(SPARE_ENGINE_REPLENISH_DELAY_MS);
    expect(started).toHaveLength(2);
  });

  it('never uses a spare for remote tasks, host-routed models or other engines', async () => {
    const { spares, started } = setup();
    spares.sync(available);
    await vi.advanceTimersByTimeAsync(SPARE_ENGINE_STARTUP_DELAY_MS);
    const spare = started[0]!.proc;
    expect(await spares.acquire(KEY, { remoteWorkspace: true })).not.toBe(spare);
    expect(await spares.acquire(KEY, { hostModelProxy: {} as never })).not.toBe(spare);
    expect(await spares.acquire('dsh-acp:dsh', { workingDir: '/project' })).not.toBe(spare);
    expect(spare.kill).not.toHaveBeenCalled();
  });

  it('follows the account in use instead of handing out a spare signed in to another one', async () => {
    const { spares, started } = setup();
    spares.sync(available);
    await vi.advanceTimersByTimeAsync(SPARE_ENGINE_STARTUP_DELAY_MS);
    expect(await spares.acquire(KEY, { accountDir: '/accounts/b', workingDir: '/project' })).toBe(started[1]!.proc);
    expect(started[0]!.proc.kill).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SPARE_ENGINE_REPLENISH_DELAY_MS);
    expect(started[2]!.options).toEqual({ accountDir: '/accounts/b' });
  });

  it('renews an old spare and stops it when the engine goes away', async () => {
    const { spares, started } = setup();
    spares.sync(available);
    await vi.advanceTimersByTimeAsync(SPARE_ENGINE_STARTUP_DELAY_MS + SPARE_ENGINE_MAX_AGE_MS + SPARE_ENGINE_REPLENISH_DELAY_MS);
    expect(started).toHaveLength(2);
    expect(started[0]!.proc.kill).toHaveBeenCalled();
    spares.sync([]);
    expect(started[1]!.proc.kill).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SPARE_ENGINE_MAX_AGE_MS);
    expect(started).toHaveLength(2);
  });

  it('backs off and gives up when spares keep exiting', async () => {
    const { spares, started } = setup();
    spares.sync(available);
    await vi.advanceTimersByTimeAsync(SPARE_ENGINE_STARTUP_DELAY_MS);
    for (const delay of SPARE_ENGINE_RETRY_MS) {
      started.at(-1)!.proc.emit('exit', 1, null);
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect(started).toHaveLength(1 + SPARE_ENGINE_RETRY_MS.length);
    started.at(-1)!.proc.emit('exit', 1, null);
    await vi.advanceTimersByTimeAsync(SPARE_ENGINE_MAX_AGE_MS);
    expect(started).toHaveLength(1 + SPARE_ENGINE_RETRY_MS.length);
  });

  it('does not keep a spare that finished starting after the engine was removed', async () => {
    const { spares, spawn, started } = setup();
    let finish: () => void = () => {};
    spawn.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { finish = resolve; });
      const proc = Object.assign(new EventEmitter(), { pid: 1, kill: vi.fn(() => true) });
      started.push({ proc, options: undefined });
      return proc as unknown as NodeWorkerProcess;
    });
    spares.sync(available);
    await vi.advanceTimersByTimeAsync(SPARE_ENGINE_STARTUP_DELAY_MS);
    spares.sync([]);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(started[0]!.proc.kill).toHaveBeenCalled();
  });
});
