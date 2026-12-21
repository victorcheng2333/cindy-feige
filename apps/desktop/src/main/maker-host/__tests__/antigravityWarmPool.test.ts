import { mkdtemp, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgyAcpProcessHandle, PreinitializedAcpConnection } from '@cindy/maker-core';
import {
  antigravityStateDir,
  antigravityWarmSlotDir,
  bindAntigravityWarmStateDir,
  removeAntigravityTaskState,
  retainAntigravityTaskState,
  sweepOrphanedWarmStateDirs,
  unbindAntigravityWarmStateDir,
} from '../antigravity-state.js';
import {
  AntigravityWarmPool,
  computeAgyWarmFingerprint,
  type AgyWarmProcessInstance,
} from '../antigravity-warm-pool.js';

function createFakeWarmInstance(
  slotId: string,
  options?: {
    probeResult?: boolean;
    stopped?: boolean;
  },
) {
  let isStopped = options?.stopped === true;
  let resolveStopped!: () => void;
  const whenStopped = new Promise<void>(resolve => {
    resolveStopped = resolve;
  });
  const closeAndClean = vi.fn(async () => {
    if (!isStopped) {
      isStopped = true;
      resolveStopped();
    }
  });
  const probe = vi.fn(async () => !isStopped && (options?.probeResult ?? true));
  const endpoint = {
    transport: {
      write: vi.fn(),
      onLine: vi.fn(() => () => {}),
      onClose: vi.fn(() => () => {}),
      close: vi.fn(async () => {
        if (!isStopped) {
          isStopped = true;
          resolveStopped();
        }
      }),
    },
    whenStopped,
    stopped: () => isStopped,
    hasForeignProcesses: vi.fn(async () => false),
  } as unknown as AgyAcpProcessHandle;
  const preinitialized = {
    close: vi.fn(async () => {}),
  } as unknown as PreinitializedAcpConnection;
  const instance: AgyWarmProcessInstance = {
    slotId,
    stateDir: `/tmp/warm/${slotId}`,
    endpoint,
    preinitialized,
    logCursor: { frontLogBytes: 0, workerLogs: new Set() },
    probe,
    closeAndClean,
  };
  return {
    instance,
    closeAndClean,
    probe,
    triggerExit() {
      if (!isStopped) {
        isStopped = true;
        resolveStopped();
      }
    },
  };
}

describe('antigravity warm state pointer files', () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(roots.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
  });

  it('resolves warm pointer transparently and deletes both pointer and warm target on task removal', async () => {
    const ownerRoot = await mkdtemp(path.join(os.tmpdir(), 'agy-warm-state-'));
    roots.push(ownerRoot);
    const slotId = '11111111-2222-3333-4444-555555555555';
    const warmDir = antigravityWarmSlotDir(slotId, ownerRoot);
    await mkdir(warmDir, { recursive: true });
    await writeFile(path.join(warmDir, 'cindy-acp-session-id'), 'native-1');

    const beforeBind = antigravityStateDir('sess-1', '/repo/a', ownerRoot);
    expect(beforeBind).not.toBe(warmDir);

    const bound = await bindAntigravityWarmStateDir('sess-1', '/repo/a', slotId, ownerRoot);
    expect(bound).toBe(warmDir);
    expect(antigravityStateDir('sess-1', '/repo/a', ownerRoot)).toBe(warmDir);

    const release = retainAntigravityTaskState('sess-1', ownerRoot);
    const removing = removeAntigravityTaskState('sess-1', null, ownerRoot);
    await expect(stat(warmDir)).resolves.toBeDefined();
    release();
    await removing;

    await expect(stat(warmDir)).rejects.toThrow();
    expect(antigravityStateDir('sess-1', '/repo/a', ownerRoot)).toBe(beforeBind);
  });

  it('unbinds a warm pointer cleanly and sweeps only unreferenced orphaned warm directories', async () => {
    const ownerRoot = await mkdtemp(path.join(os.tmpdir(), 'agy-warm-sweep-'));
    roots.push(ownerRoot);
    const referencedSlot = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const activeSlot = '12345678-1234-1234-1234-1234567890ab';
    const orphanSlot = '99999999-8888-7777-6666-555555555555';
    const unboundSlot = '77777777-6666-5555-4444-333333333333';

    for (const id of [referencedSlot, activeSlot, orphanSlot, unboundSlot]) {
      await mkdir(antigravityWarmSlotDir(id, ownerRoot), { recursive: true });
    }
    await bindAntigravityWarmStateDir('sess-keep', '/repo/k', referencedSlot, ownerRoot);
    await bindAntigravityWarmStateDir('sess-unbind', '/repo/u', unboundSlot, ownerRoot);
    await unbindAntigravityWarmStateDir('sess-unbind', '/repo/u', ownerRoot);

    await expect(stat(antigravityWarmSlotDir(unboundSlot, ownerRoot))).rejects.toThrow();

    const removed = await sweepOrphanedWarmStateDirs(new Set([activeSlot]), ownerRoot, { minAgeMs: 0 });
    expect(removed).toBe(1);
    await expect(stat(antigravityWarmSlotDir(referencedSlot, ownerRoot))).resolves.toBeDefined();
    await expect(stat(antigravityWarmSlotDir(activeSlot, ownerRoot))).resolves.toBeDefined();
    await expect(stat(antigravityWarmSlotDir(orphanSlot, ownerRoot))).rejects.toThrow();
  });

  it('aborts orphan sweep on corrupt pointer files and skips freshly created warm directories', async () => {
    const ownerRoot = await mkdtemp(path.join(os.tmpdir(), 'agy-warm-guard-'));
    roots.push(ownerRoot);
    const boundSlot = '11111111-1111-1111-1111-111111111111';
    const freshOrphanSlot = '22222222-2222-2222-2222-222222222222';
    await mkdir(antigravityWarmSlotDir(boundSlot, ownerRoot), { recursive: true });
    await mkdir(antigravityWarmSlotDir(freshOrphanSlot, ownerRoot), { recursive: true });

    await expect(sweepOrphanedWarmStateDirs(new Set(), ownerRoot)).resolves.toBe(0);
    await expect(stat(antigravityWarmSlotDir(freshOrphanSlot, ownerRoot))).resolves.toBeDefined();

    await bindAntigravityWarmStateDir('sess-corrupt', '/repo/c', boundSlot, ownerRoot);
    const corruptDir = path.join(ownerRoot, 'acp', 'corrupt-task', 'corrupt-work');
    await mkdir(corruptDir, { recursive: true });
    await writeFile(path.join(corruptDir, 'cindy-warm-pointer.json'), '{not-json');

    await expect(sweepOrphanedWarmStateDirs(new Set(), ownerRoot, { minAgeMs: 0 })).resolves.toBe(0);
    await expect(stat(antigravityWarmSlotDir(boundSlot, ownerRoot))).resolves.toBeDefined();
    await expect(stat(antigravityWarmSlotDir(freshOrphanSlot, ownerRoot))).resolves.toBeDefined();
  });
});

describe('AntigravityWarmPool', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('hands a ready slot to only one concurrent claimant and enforces maxSlots cap', async () => {
    const spawned: ReturnType<typeof createFakeWarmInstance>[] = [];
    const pool = new AntigravityWarmPool({
      maxSlots: 2,
      replenishDelayMs: 60_000,
      getOwnerGeneration: () => 1,
      resolveAccountFingerprint: async accountId => `fp:${accountId}`,
      spawnWarmSlot: async ({ slotId }) => {
        const fake = createFakeWarmInstance(slotId);
        spawned.push(fake);
        return fake.instance;
      },
    });

    pool.syncDesiredAccounts(['default', 'acc-2', 'acc-3']);
    await vi.waitFor(() => expect(pool.snapshot().filter(item => item.state === 'ready')).toHaveLength(2));
    expect(pool.snapshot().map(item => item.accountId).sort()).toEqual(['acc-2', 'default']);

    const [first, second] = await Promise.all([
      pool.claim({ accountId: 'default', fingerprint: 'fp:default', ownerGeneration: 1 }),
      pool.claim({ accountId: 'default', fingerprint: 'fp:default', ownerGeneration: 1 }),
    ]);

    expect([first.hit, second.hit].filter(Boolean)).toHaveLength(1);
    const miss = first.hit ? second : first;
    expect(miss).toEqual({ hit: false, reason: 'miss' });

    await pool.dispose();
  });

  it('lets a claimant join an in-flight warmup and rejects mismatched fingerprints', async () => {
    let releaseSpawn!: () => void;
    const spawnGate = new Promise<void>(resolve => { releaseSpawn = resolve; });
    const fakeRef: { current?: ReturnType<typeof createFakeWarmInstance> } = {};
    const pool = new AntigravityWarmPool({
      replenishDelayMs: 60_000,
      claimWarmingBudgetMs: 2_000,
      getOwnerGeneration: () => 1,
      resolveAccountFingerprint: async () => 'fp:v1',
      spawnWarmSlot: async ({ slotId }) => {
        await spawnGate;
        const fake = createFakeWarmInstance(slotId);
        fakeRef.current = fake;
        return fake.instance;
      },
    });

    pool.syncDesiredAccounts(['default']);
    await vi.waitFor(() => expect(pool.snapshot()).toHaveLength(1));
    expect(pool.snapshot()[0]?.state).toBe('warming');

    const pendingClaim = pool.claim({ accountId: 'default', fingerprint: 'fp:v1', ownerGeneration: 1 });
    const mismatchClaim = await pool.claim({ accountId: 'default', fingerprint: 'fp:v2', ownerGeneration: 1 });
    expect(mismatchClaim).toEqual({ hit: false, reason: 'fingerprint-mismatch' });

    releaseSpawn();
    const pendingResult = await pendingClaim;
    expect(pendingResult.hit).toBe(false);
    expect(fakeRef.current?.closeAndClean).toHaveBeenCalled();

    await pool.dispose();
  });

  it('joins warming slot successfully when fingerprint stays valid', async () => {
    let releaseSpawn!: () => void;
    const spawnGate = new Promise<void>(resolve => { releaseSpawn = resolve; });
    const pool = new AntigravityWarmPool({
      replenishDelayMs: 60_000,
      claimWarmingBudgetMs: 2_000,
      getOwnerGeneration: () => 1,
      resolveAccountFingerprint: async () => 'fp:v1',
      spawnWarmSlot: async ({ slotId }) => {
        await spawnGate;
        return createFakeWarmInstance(slotId).instance;
      },
    });

    pool.syncDesiredAccounts(['default']);
    await vi.waitFor(() => expect(pool.snapshot()[0]?.state).toBe('warming'));

    const joining = pool.claim({ accountId: 'default', fingerprint: 'fp:v1', ownerGeneration: 1 });
    releaseSpawn();
    const result = await joining;
    expect(result.hit).toBe(true);
    if (result.hit) {
      expect(result.reason).toBe('warming-joined');
    }
    await pool.dispose();
  });

  it('halts immediately on terminal auth failure and resumes after task success', async () => {
    vi.useFakeTimers();
    let shouldFail = true;
    const spawnWarmSlot = vi.fn(async ({ slotId }: { slotId: string }) => {
      if (shouldFail) {
        throw Object.assign(new Error('Authentication required'), { reason: 'acp-auth-required' });
      }
      return createFakeWarmInstance(slotId).instance;
    });
    const pool = new AntigravityWarmPool({
      replenishDelayMs: 10,
      retryBackoffMs: [10, 20, 30],
      getOwnerGeneration: () => 1,
      resolveAccountFingerprint: async () => 'fp:default',
      spawnWarmSlot,
    });

    pool.syncDesiredAccounts(['default']);
    await vi.advanceTimersByTimeAsync(100);
    expect(spawnWarmSlot).toHaveBeenCalledTimes(1);

    shouldFail = false;
    pool.noteTaskSuccess('default');
    await vi.advanceTimersByTimeAsync(100);
    expect(pool.snapshot()[0]?.state).toBe('ready');
    expect(spawnWarmSlot).toHaveBeenCalledTimes(2);
    await pool.dispose();
  });

  it('replaces unhealthy slots after system resume and hashes env deterministically', async () => {
    let generation = 0;
    const instances: ReturnType<typeof createFakeWarmInstance>[] = [];
    const pool = new AntigravityWarmPool({
      wakeProbeDelayMs: 10,
      rebuildDebounceMs: 10,
      replenishDelayMs: 10,
      getOwnerGeneration: () => 1,
      resolveAccountFingerprint: async () => 'fp:default',
      spawnWarmSlot: async ({ slotId }) => {
        generation += 1;
        const fake = createFakeWarmInstance(slotId, { probeResult: generation > 1 });
        instances.push(fake);
        return fake.instance;
      },
    });

    pool.syncDesiredAccounts(['default']);
    await vi.waitFor(() => expect(pool.snapshot()[0]?.state).toBe('ready'));
    const firstSlotId = pool.snapshot()[0]!.slotId;

    pool.handleSystemResume();
    await vi.waitFor(() => expect(instances).toHaveLength(2));
    await vi.waitFor(() => expect(pool.snapshot()[0]?.slotId).not.toBe(firstSlotId));
    expect(instances[0]?.closeAndClean).toHaveBeenCalled();

    const fpA = computeAgyWarmFingerprint({
      ownerGeneration: 1,
      accountId: 'default',
      binaryPath: '/bin/agy',
      binaryStatKey: '1:2:3',
      useG1Credits: false,
      orchestratorExecutorModel: '',
      nativeConfigDigest: 'abc',
      env: { B: '2', A: '1' },
    });
    const fpB = computeAgyWarmFingerprint({
      ownerGeneration: 1,
      accountId: 'default',
      binaryPath: '/bin/agy',
      binaryStatKey: '1:2:3',
      useG1Credits: false,
      orchestratorExecutorModel: '',
      nativeConfigDigest: 'abc',
      env: { A: '1', B: '2' },
    });
    const fpC = computeAgyWarmFingerprint({
      ownerGeneration: 1,
      accountId: 'default',
      binaryPath: '/bin/agy',
      binaryStatKey: '1:2:3',
      useG1Credits: true,
      orchestratorExecutorModel: '',
      nativeConfigDigest: 'abc',
      env: { A: '1', B: '2' },
    });
    expect(fpA).toBe(fpB);
    expect(fpA).not.toBe(fpC);

    await pool.dispose();
  });

  it('defers warmup under memory pressure and automatically retries once pressure clears', async () => {
    vi.useFakeTimers();
    let pressured = true;
    const spawnWarmSlot = vi.fn(async ({ slotId }: { slotId: string }) => createFakeWarmInstance(slotId).instance);
    const pool = new AntigravityWarmPool({
      memoryPressureRetryMs: 50,
      isMemoryPressured: async () => pressured,
      getOwnerGeneration: () => 1,
      resolveAccountFingerprint: async () => 'fp:default',
      spawnWarmSlot,
    });

    pool.syncDesiredAccounts(['default']);
    await vi.advanceTimersByTimeAsync(20);
    expect(spawnWarmSlot).not.toHaveBeenCalled();
    expect(pool.snapshot()).toHaveLength(0);

    pressured = false;
    await vi.advanceTimersByTimeAsync(60);
    expect(spawnWarmSlot).toHaveBeenCalledTimes(1);
    expect(pool.snapshot()[0]?.state).toBe('ready');

    await pool.dispose();
  });

  it('halts crash-looping warm slots that exit before stableReadyMs elapses', async () => {
    vi.useFakeTimers();
    const spawnWarmSlot = vi.fn(async ({ slotId }: { slotId: string }) => {
      const fake = createFakeWarmInstance(slotId);
      setTimeout(() => fake.triggerExit(), 5);
      return fake.instance;
    });
    const pool = new AntigravityWarmPool({
      retryBackoffMs: [10, 20],
      stableReadyMs: 30_000,
      getOwnerGeneration: () => 1,
      resolveAccountFingerprint: async () => 'fp:default',
      spawnWarmSlot,
    });

    pool.syncDesiredAccounts(['default']);
    await vi.advanceTimersByTimeAsync(500);
    expect(spawnWarmSlot).toHaveBeenCalledTimes(3);
    expect(pool.snapshot()).toHaveLength(0);

    await pool.dispose();
  });

  it('recovers transient-exhausted accounts on system resume without reviving terminal auth failures', async () => {
    vi.useFakeTimers();
    let transientFailing = true;
    const spawnWarmSlot = vi.fn(async ({ accountId, slotId }: { accountId: string; slotId: string }) => {
      if (accountId === 'auth-bad') {
        throw Object.assign(new Error('Authentication required'), { reason: 'acp-auth-required' });
      }
      if (transientFailing) {
        throw new Error('upstream proxy EOF');
      }
      return createFakeWarmInstance(slotId).instance;
    });
    const pool = new AntigravityWarmPool({
      maxSlots: 2,
      retryBackoffMs: [10],
      wakeProbeDelayMs: 20,
      rebuildDebounceMs: 10,
      getOwnerGeneration: () => 1,
      resolveAccountFingerprint: async accountId => `fp:${accountId}`,
      spawnWarmSlot,
    });

    pool.syncDesiredAccounts(['default', 'auth-bad']);
    await vi.advanceTimersByTimeAsync(100);
    expect(pool.snapshot()).toHaveLength(0);
    const callsBeforeWake = spawnWarmSlot.mock.calls.length;

    transientFailing = false;
    pool.handleSystemResume();
    await vi.advanceTimersByTimeAsync(100);
    expect(pool.snapshot().map(item => item.accountId)).toEqual(['default']);
    expect(spawnWarmSlot.mock.calls.slice(callsBeforeWake).map(call => call[0].accountId)).toEqual(['default']);

    await pool.dispose();
  });

  it('does not revive disabled accounts when syncDesiredAccounts clears during rebuild debounce', async () => {
    vi.useFakeTimers();
    const spawnWarmSlot = vi.fn(async ({ slotId }: { slotId: string }) => createFakeWarmInstance(slotId).instance);
    const pool = new AntigravityWarmPool({
      rebuildDebounceMs: 50,
      getOwnerGeneration: () => 1,
      resolveAccountFingerprint: async () => 'fp:default',
      spawnWarmSlot,
    });

    pool.syncDesiredAccounts(['default']);
    await vi.advanceTimersByTimeAsync(10);
    expect(spawnWarmSlot).toHaveBeenCalledTimes(1);

    pool.invalidateAll('settings-changed', { rebuild: true });
    pool.syncDesiredAccounts([]);
    await vi.advanceTimersByTimeAsync(200);

    expect(spawnWarmSlot).toHaveBeenCalledTimes(1);
    expect(pool.snapshot()).toHaveLength(0);
    await pool.dispose();
  });

  it('short-circuits warming claim immediately when warmup already exceeded total wait cap', async () => {
    let nowMs = 1_000;
    let releaseSpawn!: () => void;
    const spawnGate = new Promise<void>(resolve => { releaseSpawn = resolve; });
    const pool = new AntigravityWarmPool({
      now: () => nowMs,
      claimWarmingBudgetMs: 2_500,
      claimWarmingMaxTotalMs: 3_500,
      getOwnerGeneration: () => 1,
      resolveAccountFingerprint: async () => 'fp:default',
      spawnWarmSlot: async ({ slotId }) => {
        await spawnGate;
        return createFakeWarmInstance(slotId).instance;
      },
    });

    pool.syncDesiredAccounts(['default']);
    await vi.waitFor(() => expect(pool.snapshot()[0]?.state).toBe('warming'));

    nowMs = 5_000;
    const result = await pool.claim({ accountId: 'default', fingerprint: 'fp:default', ownerGeneration: 1 });
    expect(result).toEqual({ hit: false, reason: 'warming-timeout' });

    releaseSpawn();
    await pool.dispose();
  });
});
