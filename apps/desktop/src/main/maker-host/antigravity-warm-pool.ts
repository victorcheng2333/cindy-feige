import { createHash, randomUUID } from 'node:crypto';
import type { AgyAcpProcessHandle, AgyLogCursor, PreinitializedAcpConnection } from '@cindy/maker-core';

export const AGY_WARM_DEFAULT_MAX_SLOTS = 2;
export const AGY_WARM_MAX_SLOTS_CAP = 3;
export const AGY_WARM_TTL_MS = 45 * 60_000;
export const AGY_WARM_REPLENISH_DELAY_MS = 1_500;
export const AGY_WARM_REBUILD_DEBOUNCE_MS = 1_000;
export const AGY_WARM_WAKE_PROBE_DELAY_MS = 2_500;
export const AGY_WARM_CLAIM_WARMING_BUDGET_MS = 2_500;
export const AGY_WARM_CLAIM_MAX_TOTAL_WARMUP_MS = 3_500;
export const AGY_WARM_STABLE_READY_MS = 30_000;
export const AGY_WARM_MEMORY_PRESSURE_RETRY_MS = 60_000;
export const AGY_WARM_RETRY_BACKOFF_MS = [3_000, 10_000, 30_000, 60_000, 120_000] as const;

export interface AgyWarmFingerprintInput {
  ownerGeneration: number;
  accountId: string;
  binaryPath: string;
  binaryStatKey: string;
  useG1Credits: boolean;
  orchestratorExecutorModel: string;
  nativeConfigDigest: string;
  env: NodeJS.ProcessEnv;
}

export function computeAgyWarmFingerprint(input: AgyWarmFingerprintInput): string {
  const sortedEnv = Object.keys(input.env)
    .sort()
    .map(key => [key, input.env[key] ?? '']);
  return createHash('sha256')
    .update(JSON.stringify([
      input.ownerGeneration,
      input.accountId,
      input.binaryPath,
      input.binaryStatKey,
      input.useG1Credits,
      input.orchestratorExecutorModel,
      input.nativeConfigDigest,
      sortedEnv,
    ]))
    .digest('hex');
}

export interface AgyWarmProcessInstance {
  readonly slotId: string;
  readonly stateDir: string;
  readonly endpoint: AgyAcpProcessHandle;
  readonly preinitialized: PreinitializedAcpConnection;
  readonly logCursor: AgyLogCursor;
  readonly env?: NodeJS.ProcessEnv;
  probe(): Promise<boolean>;
  closeAndClean(): Promise<void>;
}

export interface AgyWarmPoolLogger {
  info?(message: string, meta?: Record<string, unknown>): void;
  warn?(message: string, meta?: Record<string, unknown>): void;
  debug?(message: string, meta?: Record<string, unknown>): void;
}

export interface AgyWarmPoolDeps {
  maxSlots?: number;
  ttlMs?: number;
  replenishDelayMs?: number;
  rebuildDebounceMs?: number;
  wakeProbeDelayMs?: number;
  claimWarmingBudgetMs?: number;
  claimWarmingMaxTotalMs?: number;
  stableReadyMs?: number;
  memoryPressureRetryMs?: number;
  retryBackoffMs?: readonly number[];
  now?: () => number;
  logger?: AgyWarmPoolLogger;
  isMemoryPressured?: () => boolean | Promise<boolean>;
  getOwnerGeneration: () => number;
  resolveAccountFingerprint: (accountId: string) => Promise<string | null>;
  spawnWarmSlot: (input: {
    accountId: string;
    slotId: string;
    ownerGeneration: number;
    signal: AbortSignal;
  }) => Promise<AgyWarmProcessInstance>;
  classifyFailure?: (error: unknown) => 'terminal' | 'transient';
}

export interface ClaimedAgyWarmSlot {
  readonly slotId: string;
  readonly stateDir: string;
  readonly endpoint: AgyAcpProcessHandle;
  readonly preinitialized: PreinitializedAcpConnection;
  readonly logCursor: AgyLogCursor;
  readonly env?: NodeJS.ProcessEnv;
}

export type ClaimAgyWarmResult =
  | { hit: true; reason: 'ready' | 'warming-joined'; slot: ClaimedAgyWarmSlot }
  | { hit: false; reason: string };

type SlotState = 'warming' | 'ready' | 'claimed' | 'disposing';

interface SlotEntry {
  readonly accountId: string;
  readonly slotId: string;
  readonly ownerGeneration: number;
  readonly fingerprint: string;
  readonly createdAt: number;
  state: SlotState;
  abortController: AbortController;
  warmingPromise?: Promise<void>;
  readyAt?: number;
  instance?: AgyWarmProcessInstance;
  ttlTimer?: ReturnType<typeof setTimeout>;
  stableTimer?: ReturnType<typeof setTimeout>;
}

interface AccountBackoff {
  failures: number;
  halted: boolean;
  haltReason?: 'terminal' | 'transient';
  retryTimer?: ReturnType<typeof setTimeout>;
}

function defaultClassifyFailure(error: unknown): 'terminal' | 'transient' {
  const reason = (error as { reason?: unknown } | null)?.reason;
  if (reason === 'agy-region-blocked' || reason === 'agy-sign-in-not-loaded' || reason === 'acp-auth-required') {
    return 'terminal';
  }
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (/removed from cindy|no saved sign-in|not logged into|sign in again|authentication required|region/i.test(message)) {
    return 'terminal';
  }
  return 'transient';
}

export class AntigravityWarmPool {
  private readonly maxSlots: number;
  private readonly ttlMs: number;
  private readonly replenishDelayMs: number;
  private readonly rebuildDebounceMs: number;
  private readonly wakeProbeDelayMs: number;
  private readonly claimWarmingBudgetMs: number;
  private readonly claimWarmingMaxTotalMs: number;
  private readonly stableReadyMs: number;
  private readonly memoryPressureRetryMs: number;
  private readonly retryBackoffMs: readonly number[];
  private readonly now: () => number;
  private readonly slots = new Map<string, SlotEntry>();
  private readonly backoffs = new Map<string, AccountBackoff>();
  private readonly replenishTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private desiredAccounts: string[] = [];
  private serialWarmQueue: Promise<void> = Promise.resolve();
  private rebuildTimer?: ReturnType<typeof setTimeout>;
  private wakeProbeTimer?: ReturnType<typeof setTimeout>;
  private disposed = false;

  constructor(private readonly deps: AgyWarmPoolDeps) {
    this.maxSlots = Math.max(0, Math.min(AGY_WARM_MAX_SLOTS_CAP, deps.maxSlots ?? AGY_WARM_DEFAULT_MAX_SLOTS));
    this.ttlMs = deps.ttlMs ?? AGY_WARM_TTL_MS;
    this.replenishDelayMs = deps.replenishDelayMs ?? AGY_WARM_REPLENISH_DELAY_MS;
    this.rebuildDebounceMs = deps.rebuildDebounceMs ?? AGY_WARM_REBUILD_DEBOUNCE_MS;
    this.wakeProbeDelayMs = deps.wakeProbeDelayMs ?? AGY_WARM_WAKE_PROBE_DELAY_MS;
    this.claimWarmingBudgetMs = deps.claimWarmingBudgetMs ?? AGY_WARM_CLAIM_WARMING_BUDGET_MS;
    this.claimWarmingMaxTotalMs = Math.max(
      this.claimWarmingBudgetMs,
      deps.claimWarmingMaxTotalMs ?? AGY_WARM_CLAIM_MAX_TOTAL_WARMUP_MS,
    );
    this.stableReadyMs = Math.max(0, deps.stableReadyMs ?? AGY_WARM_STABLE_READY_MS);
    this.memoryPressureRetryMs = deps.memoryPressureRetryMs ?? AGY_WARM_MEMORY_PRESSURE_RETRY_MS;
    this.retryBackoffMs = deps.retryBackoffMs ?? AGY_WARM_RETRY_BACKOFF_MS;
    this.now = deps.now ?? Date.now;
  }

  activeSlotIds(): ReadonlySet<string> {
    const ids = new Set<string>();
    for (const entry of this.slots.values()) {
      if (entry.state !== 'disposing') ids.add(entry.slotId);
    }
    return ids;
  }

  snapshot(): Array<{ accountId: string; slotId: string; state: SlotState; readyAt?: number }> {
    return [...this.slots.values()].map(entry => ({
      accountId: entry.accountId,
      slotId: entry.slotId,
      state: entry.state,
      ...(entry.readyAt !== undefined ? { readyAt: entry.readyAt } : {}),
    }));
  }

  syncDesiredAccounts(accountIds: readonly string[]): void {
    if (this.disposed) return;
    if (this.rebuildTimer) {
      clearTimeout(this.rebuildTimer);
      this.rebuildTimer = undefined;
    }
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const id of accountIds) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      deduped.push(id);
      if (deduped.length >= this.maxSlots) break;
    }
    this.desiredAccounts = deduped;
    const desiredSet = new Set(deduped);

    for (const [accountId, entry] of [...this.slots.entries()]) {
      if (!desiredSet.has(accountId)) {
        this.clearAccountTimers(accountId);
        this.backoffs.delete(accountId);
        void this.disposeEntry(entry, 'unconfigured');
      }
    }
    for (const accountId of [...this.replenishTimers.keys()]) {
      if (!desiredSet.has(accountId)) this.clearReplenishTimer(accountId);
    }
    for (const accountId of [...this.backoffs.keys()]) {
      if (!desiredSet.has(accountId)) {
        this.clearBackoffTimer(accountId);
        this.backoffs.delete(accountId);
      }
    }

    for (const accountId of deduped) {
      const existing = this.slots.get(accountId);
      if (existing && (existing.state === 'warming' || existing.state === 'ready')) continue;
      const backoff = this.backoffs.get(accountId);
      if (backoff?.halted || backoff?.retryTimer) continue;
      this.enqueueWarm(accountId);
    }
  }

  async claim(input: {
    accountId: string;
    fingerprint: string;
    ownerGeneration: number;
  }): Promise<ClaimAgyWarmResult> {
    if (this.disposed) return { hit: false, reason: 'disposed' };
    const entry = this.slots.get(input.accountId);
    if (!entry) {
      return {
        hit: false,
        reason: this.desiredAccounts.includes(input.accountId) ? 'miss' : 'disabled',
      };
    }
    if (entry.ownerGeneration !== input.ownerGeneration || entry.fingerprint !== input.fingerprint) {
      void this.disposeEntry(entry, 'fingerprint-mismatch');
      if (this.desiredAccounts.includes(input.accountId)) {
        this.scheduleReplenish(input.accountId);
      }
      return { hit: false, reason: 'fingerprint-mismatch' };
    }

    if (entry.state === 'ready') {
      return this.tryTakeReadyEntry(entry, 'ready', input);
    }

    if (entry.state === 'warming' && entry.warmingPromise) {
      const budgetMs = this.computeWarmingClaimBudgetMs(entry);
      if (budgetMs <= 0) {
        return { hit: false, reason: 'warming-timeout' };
      }
      const joined = await this.waitForWarmingEntry(entry, budgetMs);
      if (!joined) {
        return { hit: false, reason: 'warming-timeout' };
      }
      const currentState = entry.state as SlotState;
      if (this.slots.get(input.accountId) !== entry || currentState !== 'ready') {
        return { hit: false, reason: 'warming-unavailable' };
      }
      return this.tryTakeReadyEntry(entry, 'warming-joined', input);
    }

    return { hit: false, reason: 'unavailable' };
  }

  invalidateAccount(accountId: string, reason: string, options?: { rebuild?: boolean }): void {
    this.clearAccountTimers(accountId);
    this.backoffs.delete(accountId);
    const entry = this.slots.get(accountId);
    if (entry) void this.disposeEntry(entry, reason);
    if (!this.disposed && options?.rebuild && this.desiredAccounts.includes(accountId)) {
      this.scheduleReplenish(accountId, this.rebuildDebounceMs);
    }
  }

  invalidateAll(reason: string, options?: { rebuild?: boolean }): void {
    if (this.rebuildTimer) {
      clearTimeout(this.rebuildTimer);
      this.rebuildTimer = undefined;
    }
    if (this.wakeProbeTimer) {
      clearTimeout(this.wakeProbeTimer);
      this.wakeProbeTimer = undefined;
    }
    for (const accountId of [...this.replenishTimers.keys()]) this.clearReplenishTimer(accountId);
    for (const accountId of [...this.backoffs.keys()]) this.clearBackoffTimer(accountId);
    this.backoffs.clear();

    for (const entry of [...this.slots.values()]) {
      void this.disposeEntry(entry, reason);
    }

    if (!this.disposed && options?.rebuild && this.desiredAccounts.length > 0) {
      this.rebuildTimer = setTimeout(() => {
        this.rebuildTimer = undefined;
        if (!this.disposed) this.syncDesiredAccounts([...this.desiredAccounts]);
      }, this.rebuildDebounceMs);
      this.rebuildTimer.unref?.();
    }
  }

  noteTaskSuccess(accountId: string): void {
    if (this.disposed) return;
    const backoff = this.backoffs.get(accountId);
    if (backoff) {
      this.clearBackoffTimer(accountId);
      this.backoffs.delete(accountId);
    }
    if (this.desiredAccounts.includes(accountId) && !this.slots.has(accountId)) {
      this.scheduleReplenish(accountId);
    }
  }

  handleSystemResume(): void {
    if (this.disposed) return;
    if (this.wakeProbeTimer) clearTimeout(this.wakeProbeTimer);
    this.wakeProbeTimer = setTimeout(() => {
      this.wakeProbeTimer = undefined;
      void this.probeAllReadySlots();
    }, this.wakeProbeDelayMs);
    this.wakeProbeTimer.unref?.();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.rebuildTimer) {
      clearTimeout(this.rebuildTimer);
      this.rebuildTimer = undefined;
    }
    if (this.wakeProbeTimer) {
      clearTimeout(this.wakeProbeTimer);
      this.wakeProbeTimer = undefined;
    }
    for (const accountId of [...this.replenishTimers.keys()]) this.clearReplenishTimer(accountId);
    for (const accountId of [...this.backoffs.keys()]) this.clearBackoffTimer(accountId);
    this.backoffs.clear();
    const disposals = [...this.slots.values()].map(entry => this.disposeEntry(entry, 'pool-disposed'));
    await Promise.allSettled(disposals);
  }

  private tryTakeReadyEntry(
    entry: SlotEntry,
    hitReason: 'ready' | 'warming-joined',
    input: { accountId: string; fingerprint: string; ownerGeneration: number },
  ): ClaimAgyWarmResult {
    if (entry.state !== 'ready' || this.slots.get(input.accountId) !== entry) {
      return { hit: false, reason: 'raced' };
    }
    if (entry.ownerGeneration !== input.ownerGeneration || entry.fingerprint !== input.fingerprint) {
      void this.disposeEntry(entry, 'fingerprint-mismatch');
      return { hit: false, reason: 'fingerprint-mismatch' };
    }
    const instance = entry.instance;
    const expired = entry.readyAt !== undefined && this.now() - entry.readyAt >= this.ttlMs;
    if (!instance || instance.endpoint.stopped() || expired) {
      void this.disposeEntry(entry, expired ? 'expired' : 'stopped');
      if (this.desiredAccounts.includes(input.accountId)) {
        this.scheduleReplenish(input.accountId);
      }
      return { hit: false, reason: expired ? 'expired' : 'stopped' };
    }

    entry.state = 'claimed';
    if (entry.ttlTimer) {
      clearTimeout(entry.ttlTimer);
      entry.ttlTimer = undefined;
    }
    if (entry.stableTimer) {
      clearTimeout(entry.stableTimer);
      entry.stableTimer = undefined;
    }
    this.slots.delete(input.accountId);
    if (this.desiredAccounts.includes(input.accountId)) {
      this.scheduleReplenish(input.accountId);
    }
    return {
      hit: true,
      reason: hitReason,
      slot: {
        slotId: instance.slotId,
        stateDir: instance.stateDir,
        endpoint: instance.endpoint,
        preinitialized: instance.preinitialized,
        logCursor: instance.logCursor,
        ...(instance.env ? { env: instance.env } : {}),
      },
    };
  }

  private computeWarmingClaimBudgetMs(entry: SlotEntry): number {
    const elapsed = Math.max(0, this.now() - entry.createdAt);
    const remaining = Math.max(0, this.claimWarmingMaxTotalMs - elapsed);
    return Math.min(this.claimWarmingBudgetMs, remaining);
  }

  private async waitForWarmingEntry(entry: SlotEntry, budgetMs: number): Promise<boolean> {
    if (!entry.warmingPromise) return entry.state === 'ready';
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const outcome = await Promise.race([
        entry.warmingPromise.then(() => 'settled' as const),
        new Promise<'timeout'>(resolve => {
          timer = setTimeout(() => resolve('timeout'), budgetMs);
          timer.unref?.();
        }),
      ]);
      return outcome === 'settled' && entry.state === 'ready';
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private enqueueWarm(accountId: string): void {
    this.serialWarmQueue = this.serialWarmQueue
      .then(() => this.startWarmSlot(accountId))
      .catch(() => {});
  }

  private async startWarmSlot(accountId: string): Promise<void> {
    if (this.disposed) return;
    if (!this.desiredAccounts.includes(accountId)) return;
    if (this.slots.has(accountId)) return;
    if (await Promise.resolve(this.deps.isMemoryPressured?.()).catch(() => false)) {
      this.deps.logger?.info?.('antigravity warm pool: deferring warmup under memory pressure', {
        accountId,
        retryMs: this.memoryPressureRetryMs,
      });
      if (!this.disposed && this.desiredAccounts.includes(accountId) && !this.slots.has(accountId)) {
        this.scheduleReplenish(accountId, this.memoryPressureRetryMs);
      }
      return;
    }

    const ownerGeneration = this.deps.getOwnerGeneration();
    const fingerprint = await this.deps.resolveAccountFingerprint(accountId).catch(() => null);
    if (this.disposed || !fingerprint || ownerGeneration !== this.deps.getOwnerGeneration()) return;
    if (!this.desiredAccounts.includes(accountId) || this.slots.has(accountId)) return;

    const slotId = randomUUID();
    const abortController = new AbortController();
    const entry: SlotEntry = {
      accountId,
      slotId,
      ownerGeneration,
      fingerprint,
      createdAt: this.now(),
      state: 'warming',
      abortController,
    };
    this.slots.set(accountId, entry);

    const runWarmup = async (): Promise<void> => {
      try {
        const instance = await this.deps.spawnWarmSlot({
          accountId,
          slotId,
          ownerGeneration,
          signal: abortController.signal,
        });
        if (
          this.disposed
          || entry.state !== 'warming'
          || this.slots.get(accountId) !== entry
          || ownerGeneration !== this.deps.getOwnerGeneration()
        ) {
          await instance.closeAndClean().catch(() => {});
          return;
        }
        if (instance.endpoint.stopped()) {
          await instance.closeAndClean().catch(() => {});
          throw new Error('Agy warm process exited during warmup');
        }
        entry.instance = instance;
        entry.readyAt = this.now();
        entry.state = 'ready';
        if (this.stableReadyMs === 0) {
          this.backoffs.delete(accountId);
        } else {
          entry.stableTimer = setTimeout(() => {
            entry.stableTimer = undefined;
            if (!this.disposed && entry.state === 'ready' && this.slots.get(accountId) === entry) {
              this.backoffs.delete(accountId);
            }
          }, this.stableReadyMs);
          entry.stableTimer.unref?.();
        }

        entry.ttlTimer = setTimeout(() => {
          if (this.slots.get(accountId) !== entry || entry.state !== 'ready') return;
          this.deps.logger?.debug?.('antigravity warm pool: rotating expired slot', { accountId, slotId });
          void this.disposeEntry(entry, 'ttl-expired');
          if (!this.disposed && this.desiredAccounts.includes(accountId)) {
            this.scheduleReplenish(accountId, this.rebuildDebounceMs);
          }
        }, this.ttlMs);
        entry.ttlTimer.unref?.();

        void instance.endpoint.whenStopped.then(() => {
          if (entry.state !== 'ready' || this.slots.get(accountId) !== entry) return;
          void this.disposeEntry(entry, 'process-exited');
          if (!this.disposed && this.desiredAccounts.includes(accountId)) {
            this.recordWarmFailure(accountId, new Error('Agy warm process exited while idle'));
          }
        });

        this.deps.logger?.info?.('antigravity warm pool: slot ready', {
          accountId,
          slotId: slotId.slice(0, 8),
          warmupMs: Math.max(0, this.now() - entry.createdAt),
        });
      } catch (error) {
        if (this.slots.get(accountId) === entry) {
          this.slots.delete(accountId);
        }
        if (entry.state === 'disposing' || abortController.signal.aborted || this.disposed) return;
        entry.state = 'disposing';
        this.recordWarmFailure(accountId, error);
      }
    };

    entry.warmingPromise = runWarmup();
    await entry.warmingPromise;
  }

  private recordWarmFailure(accountId: string, error: unknown): void {
    if (this.disposed || !this.desiredAccounts.includes(accountId)) return;
    const classification = (this.deps.classifyFailure ?? defaultClassifyFailure)(error);
    const existing = this.backoffs.get(accountId) ?? { failures: 0, halted: false };
    this.clearBackoffTimer(accountId);

    if (classification === 'terminal') {
      existing.halted = true;
      existing.haltReason = 'terminal';
      this.backoffs.set(accountId, existing);
      this.deps.logger?.warn?.('antigravity warm pool: halting background warmup after terminal error', {
        accountId,
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    existing.failures += 1;
    if (existing.failures > this.retryBackoffMs.length) {
      existing.halted = true;
      existing.haltReason = 'transient';
      this.backoffs.set(accountId, existing);
      this.deps.logger?.warn?.('antigravity warm pool: pausing background warmup after repeated failures', {
        accountId,
        failures: existing.failures,
      });
      return;
    }

    const delayMs = this.retryBackoffMs[existing.failures - 1]!;
    existing.retryTimer = setTimeout(() => {
      existing.retryTimer = undefined;
      if (!this.disposed && this.desiredAccounts.includes(accountId) && !this.slots.has(accountId)) {
        this.enqueueWarm(accountId);
      }
    }, delayMs);
    existing.retryTimer.unref?.();
    this.backoffs.set(accountId, existing);
    this.deps.logger?.debug?.('antigravity warm pool: scheduled retry after warmup failure', {
      accountId,
      attempt: existing.failures,
      delayMs,
    });
  }

  private async probeAllReadySlots(): Promise<void> {
    if (this.disposed) return;
    const readyEntries = [...this.slots.values()].filter(entry => entry.state === 'ready');
    for (const entry of readyEntries) {
      if (this.disposed || entry.state !== 'ready' || this.slots.get(entry.accountId) !== entry) continue;
      const healthy = await entry.instance?.probe().catch(() => false);
      if (!healthy && entry.state === 'ready' && this.slots.get(entry.accountId) === entry) {
        this.deps.logger?.info?.('antigravity warm pool: replacing unhealthy slot after system resume', {
          accountId: entry.accountId,
        });
        void this.disposeEntry(entry, 'resume-unhealthy');
        if (!this.disposed && this.desiredAccounts.includes(entry.accountId)) {
          this.scheduleReplenish(entry.accountId, this.rebuildDebounceMs);
        }
      }
    }
    for (const accountId of [...this.desiredAccounts]) {
      if (this.disposed || this.slots.has(accountId)) continue;
      const backoff = this.backoffs.get(accountId);
      if (backoff?.haltReason === 'terminal') continue;
      if (backoff) {
        this.clearBackoffTimer(accountId);
        this.backoffs.delete(accountId);
      }
      this.scheduleReplenish(accountId, this.rebuildDebounceMs);
    }
  }

  private scheduleReplenish(accountId: string, delayMs = this.replenishDelayMs): void {
    this.clearReplenishTimer(accountId);
    const timer = setTimeout(() => {
      this.replenishTimers.delete(accountId);
      if (this.disposed || !this.desiredAccounts.includes(accountId) || this.slots.has(accountId)) return;
      const backoff = this.backoffs.get(accountId);
      if (backoff?.halted || backoff?.retryTimer) return;
      this.enqueueWarm(accountId);
    }, delayMs);
    timer.unref?.();
    this.replenishTimers.set(accountId, timer);
  }

  private clearReplenishTimer(accountId: string): void {
    const timer = this.replenishTimers.get(accountId);
    if (timer) {
      clearTimeout(timer);
      this.replenishTimers.delete(accountId);
    }
  }

  private clearBackoffTimer(accountId: string): void {
    const backoff = this.backoffs.get(accountId);
    if (backoff?.retryTimer) {
      clearTimeout(backoff.retryTimer);
      backoff.retryTimer = undefined;
    }
  }

  private clearAccountTimers(accountId: string): void {
    this.clearReplenishTimer(accountId);
    this.clearBackoffTimer(accountId);
  }

  private async disposeEntry(entry: SlotEntry, reason: string): Promise<void> {
    if (entry.state === 'claimed' || entry.state === 'disposing') return;
    entry.state = 'disposing';
    if (entry.ttlTimer) {
      clearTimeout(entry.ttlTimer);
      entry.ttlTimer = undefined;
    }
    if (entry.stableTimer) {
      clearTimeout(entry.stableTimer);
      entry.stableTimer = undefined;
    }
    if (this.slots.get(entry.accountId) === entry) {
      this.slots.delete(entry.accountId);
    }
    entry.abortController.abort();
    if (entry.instance) {
      await entry.instance.closeAndClean().catch(() => {});
    }
    this.deps.logger?.debug?.('antigravity warm pool: slot disposed', {
      accountId: entry.accountId,
      slotId: entry.slotId.slice(0, 8),
      reason,
    });
  }
}
