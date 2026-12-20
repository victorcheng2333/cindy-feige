import { randomUUID } from 'node:crypto';
import {
  diffClaudeHostedWarmFingerprintParts,
  type ClaudeHostedWarmSlotInstance,
} from '@cindy/maker-core';

export const CLAUDE_WARM_DEFAULT_MAX_SLOTS = 4;
export const CLAUDE_WARM_MAX_SLOTS_CAP = 4;
export const CLAUDE_WARM_TTL_MS = 45 * 60_000;
export const CLAUDE_WARM_REPLENISH_DELAY_MS = 1_500;
export const CLAUDE_WARM_REBUILD_DEBOUNCE_MS = 1_000;
export const CLAUDE_WARM_WAKE_PROBE_DELAY_MS = 2_500;
export const CLAUDE_WARM_CLAIM_WARMING_BUDGET_MS = 5_000;
export const CLAUDE_WARM_MEMORY_PRESSURE_RETRY_MS = 60_000;
export const CLAUDE_WARM_RETRY_BACKOFF_MS = [3_000, 10_000, 30_000, 60_000, 120_000] as const;

export interface ClaudeWarmPoolLogger {
  info?(message: string, meta?: Record<string, unknown>): void;
  warn?(message: string, meta?: Record<string, unknown>): void;
  debug?(message: string, meta?: Record<string, unknown>): void;
}

export interface ClaudeHostedWarmPoolDeps {
  maxSlots?: number;
  ttlMs?: number;
  replenishDelayMs?: number;
  rebuildDebounceMs?: number;
  wakeProbeDelayMs?: number;
  claimWarmingBudgetMs?: number;
  memoryPressureRetryMs?: number;
  retryBackoffMs?: readonly number[];
  now?: () => number;
  logger?: ClaudeWarmPoolLogger;
  isMemoryPressured?: () => boolean | Promise<boolean>;
  getOwnerGeneration: () => number;
  resolveAccountFingerprint: (accountId: string) => Promise<string | null>;
  resolveAccountFingerprintParts?: (accountId: string) => Promise<Record<string, string> | null>;
  spawnWarmSlot: (input: {
    accountId: string;
    slotId: string;
    ownerGeneration: number;
    signal: AbortSignal;
  }) => Promise<ClaudeHostedWarmSlotInstance>;
  classifyFailure?: (error: unknown) => 'terminal' | 'transient';
}

export type ClaimClaudeWarmPoolResult =
  | { hit: true; reason: 'ready' | 'warming-joined'; slot: ClaudeHostedWarmSlotInstance }
  | { hit: false; reason: string };

type SlotState = 'warming' | 'ready' | 'claimed' | 'disposing';

interface SlotEntry {
  readonly accountId: string;
  readonly slotId: string;
  readonly ownerGeneration: number;
  readonly fingerprint: string;
  readonly fingerprintParts?: Record<string, string>;
  readonly createdAt: number;
  state: SlotState;
  abortController: AbortController;
  warmingPromise?: Promise<void>;
  readyAt?: number;
  instance?: ClaudeHostedWarmSlotInstance;
  ttlTimer?: ReturnType<typeof setTimeout>;
}

interface AccountBackoff {
  failures: number;
  halted: boolean;
  retryTimer?: ReturnType<typeof setTimeout>;
}

function defaultClassifyClaudeWarmFailure(error: unknown): 'terminal' | 'transient' {
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (/not logged in|not authenticated|sign in again|authentication required|account was removed|account is unavailable|await-claim|unknown option|cli_version_too_old|org_config_refused|gateway_signin_required|account_mismatch/i.test(message)) {
    return 'terminal';
  }
  return 'transient';
}

export class ClaudeHostedWarmPool {
  private readonly maxSlots: number;
  private readonly ttlMs: number;
  private readonly replenishDelayMs: number;
  private readonly rebuildDebounceMs: number;
  private readonly wakeProbeDelayMs: number;
  private readonly claimWarmingBudgetMs: number;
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

  constructor(private readonly deps: ClaudeHostedWarmPoolDeps) {
    this.maxSlots = Math.max(0, Math.min(CLAUDE_WARM_MAX_SLOTS_CAP, deps.maxSlots ?? CLAUDE_WARM_DEFAULT_MAX_SLOTS));
    this.ttlMs = deps.ttlMs ?? CLAUDE_WARM_TTL_MS;
    this.replenishDelayMs = deps.replenishDelayMs ?? CLAUDE_WARM_REPLENISH_DELAY_MS;
    this.rebuildDebounceMs = deps.rebuildDebounceMs ?? CLAUDE_WARM_REBUILD_DEBOUNCE_MS;
    this.wakeProbeDelayMs = deps.wakeProbeDelayMs ?? CLAUDE_WARM_WAKE_PROBE_DELAY_MS;
    this.claimWarmingBudgetMs = deps.claimWarmingBudgetMs ?? CLAUDE_WARM_CLAIM_WARMING_BUDGET_MS;
    this.memoryPressureRetryMs = deps.memoryPressureRetryMs ?? CLAUDE_WARM_MEMORY_PRESSURE_RETRY_MS;
    this.retryBackoffMs = deps.retryBackoffMs ?? CLAUDE_WARM_RETRY_BACKOFF_MS;
    this.now = deps.now ?? Date.now;
  }

  activeSlotIds(): ReadonlySet<string> {
    const ids = new Set<string>();
    for (const entry of this.slots.values()) {
      if (entry.state !== 'disposing') ids.add(entry.slotId);
    }
    return ids;
  }

  hasReadySlot(accountId: string): boolean {
    if (this.disposed) return false;
    const entry = this.slots.get(accountId);
    if (!entry || entry.state !== 'ready' || !entry.instance) return false;
    return entry.instance.isAlive();
  }

  snapshot(): Array<{ accountId: string; slotId: string; state: SlotState; readyAt?: number }> {
    return [...this.slots.values()].map((entry) => ({
      accountId: entry.accountId,
      slotId: entry.slotId,
      state: entry.state,
      ...(entry.readyAt !== undefined ? { readyAt: entry.readyAt } : {}),
    }));
  }

  syncDesiredAccounts(accountIds: readonly string[]): void {
    if (this.disposed) return;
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
    fingerprintParts?: Record<string, string>;
    ownerGeneration: number;
  }): Promise<ClaimClaudeWarmPoolResult> {
    if (this.disposed) return { hit: false, reason: 'disposed' };
    const entry = this.slots.get(input.accountId);
    if (!entry) {
      return {
        hit: false,
        reason: this.desiredAccounts.includes(input.accountId) ? 'miss' : 'disabled',
      };
    }
    if (entry.ownerGeneration !== input.ownerGeneration || entry.fingerprint !== input.fingerprint) {
      const diffFields = entry.fingerprintParts && input.fingerprintParts
        ? diffClaudeHostedWarmFingerprintParts(entry.fingerprintParts, input.fingerprintParts)
        : undefined;
      this.deps.logger?.info?.('claude hosted warm pool: fingerprint mismatch', {
        accountId: input.accountId,
        slotId: entry.slotId,
        ...(diffFields ? { diffFields } : {}),
      });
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
      const joined = await this.waitForWarmingEntry(entry, this.claimWarmingBudgetMs);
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

  noteSessionCommitted(accountId: string): void {
    if (this.disposed) return;
    const backoff = this.backoffs.get(accountId);
    if (!backoff) return;
    const wasHalted = backoff.halted;
    this.clearBackoffTimer(accountId);
    this.backoffs.delete(accountId);
    if (wasHalted && this.desiredAccounts.includes(accountId) && !this.slots.has(accountId)) {
      this.scheduleReplenish(accountId);
    }
  }

  invalidateAccount(accountId: string, reason: string, options?: { rebuild?: boolean }): void {
    if (this.disposed) return;
    const entry = this.slots.get(accountId);
    if (entry) {
      void this.disposeEntry(entry, reason);
    }
    this.clearAccountTimers(accountId);
    this.backoffs.delete(accountId);
    if (options?.rebuild !== false && this.desiredAccounts.includes(accountId)) {
      this.scheduleRebuildAll();
    }
  }

  invalidateAll(reason: string, options?: { rebuild?: boolean }): void {
    if (this.disposed) return;
    for (const entry of [...this.slots.values()]) {
      void this.disposeEntry(entry, reason);
    }
    for (const accountId of [...this.replenishTimers.keys()]) {
      this.clearReplenishTimer(accountId);
    }
    for (const accountId of [...this.backoffs.keys()]) {
      this.clearBackoffTimer(accountId);
    }
    this.backoffs.clear();
    if (options?.rebuild !== false && this.desiredAccounts.length > 0) {
      this.scheduleRebuildAll();
    }
  }

  handleSystemResume(): void {
    if (this.disposed) return;
    if (this.wakeProbeTimer) clearTimeout(this.wakeProbeTimer);
    this.wakeProbeTimer = setTimeout(() => {
      this.wakeProbeTimer = undefined;
      void this.probeAllReadySlots('system-resume');
    }, this.wakeProbeDelayMs);
    this.wakeProbeTimer.unref?.();
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rebuildTimer) {
      clearTimeout(this.rebuildTimer);
      this.rebuildTimer = undefined;
    }
    if (this.wakeProbeTimer) {
      clearTimeout(this.wakeProbeTimer);
      this.wakeProbeTimer = undefined;
    }
    for (const accountId of [...this.replenishTimers.keys()]) {
      this.clearReplenishTimer(accountId);
    }
    for (const accountId of [...this.backoffs.keys()]) {
      this.clearBackoffTimer(accountId);
    }
    this.backoffs.clear();
    const disposals = [...this.slots.values()].map((entry) => this.disposeEntry(entry, 'dispose'));
    await Promise.allSettled(disposals);
  }

  private tryTakeReadyEntry(
    entry: SlotEntry,
    reason: 'ready' | 'warming-joined',
    input: { accountId: string; fingerprint: string; ownerGeneration: number },
  ): ClaimClaudeWarmPoolResult {
    if (this.slots.get(input.accountId) !== entry || entry.state !== 'ready' || !entry.instance) {
      return { hit: false, reason: 'race-lost' };
    }
    if (entry.ownerGeneration !== input.ownerGeneration || entry.fingerprint !== input.fingerprint) {
      void this.disposeEntry(entry, 'fingerprint-mismatch');
      if (this.desiredAccounts.includes(input.accountId)) {
        this.scheduleReplenish(input.accountId);
      }
      return { hit: false, reason: 'fingerprint-mismatch' };
    }
    if (!entry.instance.isAlive()) {
      void this.disposeEntry(entry, 'process-stopped');
      if (this.desiredAccounts.includes(input.accountId)) {
        this.scheduleReplenish(input.accountId);
      }
      return { hit: false, reason: 'process-stopped' };
    }

    entry.state = 'claimed';
    if (entry.ttlTimer) {
      clearTimeout(entry.ttlTimer);
      entry.ttlTimer = undefined;
    }
    this.slots.delete(input.accountId);
    const slot = entry.instance;
    entry.instance = undefined;

    if (this.desiredAccounts.includes(input.accountId)) {
      this.scheduleReplenish(input.accountId);
    }

    this.deps.logger?.info?.('claude hosted warm pool: claimed slot', {
      accountId: input.accountId,
      slotId: entry.slotId,
      reason,
      idleMs: entry.readyAt !== undefined ? Math.max(0, this.now() - entry.readyAt) : 0,
    });
    return { hit: true, reason, slot };
  }

  private async waitForWarmingEntry(entry: SlotEntry, budgetMs: number): Promise<boolean> {
    if (!entry.warmingPromise) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        entry.warmingPromise.then(() => true, () => false),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), budgetMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private scheduleReplenish(accountId: string, delayMs = this.replenishDelayMs): void {
    if (this.disposed || !this.desiredAccounts.includes(accountId)) return;
    this.clearReplenishTimer(accountId);
    const timer = setTimeout(() => {
      this.replenishTimers.delete(accountId);
      if (this.disposed || !this.desiredAccounts.includes(accountId)) return;
      if (this.slots.has(accountId)) return;
      const backoff = this.backoffs.get(accountId);
      if (backoff?.halted || backoff?.retryTimer) return;
      this.enqueueWarm(accountId);
    }, delayMs);
    timer.unref?.();
    this.replenishTimers.set(accountId, timer);
  }

  private scheduleRebuildAll(): void {
    if (this.disposed) return;
    if (this.rebuildTimer) clearTimeout(this.rebuildTimer);
    this.rebuildTimer = setTimeout(() => {
      this.rebuildTimer = undefined;
      if (this.disposed) return;
      for (const accountId of this.desiredAccounts) {
        if (this.slots.has(accountId)) continue;
        const backoff = this.backoffs.get(accountId);
        if (backoff?.halted || backoff?.retryTimer) continue;
        this.enqueueWarm(accountId);
      }
    }, this.rebuildDebounceMs);
    this.rebuildTimer.unref?.();
  }

  private enqueueWarm(accountId: string): void {
    if (this.disposed || !this.desiredAccounts.includes(accountId)) return;
    if (this.slots.has(accountId)) return;
    this.serialWarmQueue = this.serialWarmQueue
      .then(() => this.warmAccount(accountId))
      .catch((error) => {
        this.deps.logger?.warn?.('claude hosted warm pool: unexpected queue error', {
          accountId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }

  private async warmAccount(accountId: string): Promise<void> {
    if (this.disposed || !this.desiredAccounts.includes(accountId)) return;
    if (this.slots.has(accountId)) return;
    const backoff = this.backoffs.get(accountId);
    if (backoff?.halted) return;

    const pressured = await Promise.resolve(this.deps.isMemoryPressured?.() ?? false).catch(() => false);
    if (pressured) {
      this.deps.logger?.info?.('claude hosted warm pool: skipping warmup under memory pressure', { accountId });
      this.scheduleReplenish(accountId, this.memoryPressureRetryMs);
      return;
    }

    const ownerGeneration = this.deps.getOwnerGeneration();
    const [fingerprint, fingerprintParts] = await Promise.all([
      this.deps.resolveAccountFingerprint(accountId).catch(() => null),
      this.deps.resolveAccountFingerprintParts?.(accountId).catch(() => null) ?? Promise.resolve(null),
    ]);
    if (this.disposed || !this.desiredAccounts.includes(accountId) || !fingerprint) return;
    if (this.deps.getOwnerGeneration() !== ownerGeneration) return;
    if (this.slots.has(accountId)) return;

    const slotId = randomUUID();
    const abortController = new AbortController();
    const entry: SlotEntry = {
      accountId,
      slotId,
      ownerGeneration,
      fingerprint,
      ...(fingerprintParts ? { fingerprintParts } : {}),
      createdAt: this.now(),
      state: 'warming',
      abortController,
    };
    this.slots.set(accountId, entry);

    const startMs = this.now();
    const warmingPromise = (async () => {
      try {
        const instance = await this.deps.spawnWarmSlot({
          accountId,
          slotId,
          ownerGeneration,
          signal: abortController.signal,
        });
        if (
          this.disposed
          || this.slots.get(accountId) !== entry
          || entry.state !== 'warming'
          || abortController.signal.aborted
          || this.deps.getOwnerGeneration() !== ownerGeneration
          || !instance.isAlive()
        ) {
          await instance.closeAndClean().catch(() => {});
          return;
        }
        entry.instance = instance;
        entry.state = 'ready';
        entry.readyAt = this.now();
        this.backoffs.delete(accountId);
        this.armTtl(entry);
        void instance.spare.exited.then(() => {
          if (this.slots.get(accountId) === entry && entry.state === 'ready') {
            void this.disposeEntry(entry, 'unexpected-exit');
            if (this.desiredAccounts.includes(accountId)) {
              this.scheduleReplenish(accountId);
            }
          }
        });
        this.deps.logger?.info?.('claude hosted warm pool: slot ready', {
          accountId,
          slotId,
          warmupMs: Math.max(0, this.now() - startMs),
        });
      } catch (error) {
        if (this.slots.get(accountId) === entry) {
          this.slots.delete(accountId);
        }
        entry.state = 'disposing';
        if (this.disposed || abortController.signal.aborted || !this.desiredAccounts.includes(accountId)) {
          return;
        }
        this.recordWarmFailure(accountId, error);
      }
    })();

    entry.warmingPromise = warmingPromise;
    await warmingPromise;
  }

  private armTtl(entry: SlotEntry): void {
    if (entry.ttlTimer) clearTimeout(entry.ttlTimer);
    entry.ttlTimer = setTimeout(() => {
      entry.ttlTimer = undefined;
      if (this.slots.get(entry.accountId) !== entry || entry.state !== 'ready') return;
      void this.disposeEntry(entry, 'ttl-expired');
      if (this.desiredAccounts.includes(entry.accountId)) {
        this.scheduleReplenish(entry.accountId);
      }
    }, this.ttlMs);
    entry.ttlTimer.unref?.();
  }

  private recordWarmFailure(accountId: string, error: unknown): void {
    const classify = this.deps.classifyFailure ?? defaultClassifyClaudeWarmFailure;
    const kind = classify(error);
    const message = error instanceof Error ? error.message : String(error ?? '');
    if (kind === 'terminal') {
      this.clearBackoffTimer(accountId);
      this.backoffs.set(accountId, { failures: 1, halted: true });
      this.deps.logger?.warn?.('claude hosted warm pool: halted warmup after terminal error', {
        accountId,
        error: message,
      });
      return;
    }

    const previous = this.backoffs.get(accountId);
    const failures = (previous?.failures ?? 0) + 1;
    this.clearBackoffTimer(accountId);
    if (failures > this.retryBackoffMs.length) {
      this.backoffs.set(accountId, { failures, halted: true });
      this.deps.logger?.warn?.('claude hosted warm pool: halted warmup after repeated transient failures', {
        accountId,
        failures,
        error: message,
      });
      return;
    }

    const delayMs = this.retryBackoffMs[failures - 1] ?? this.retryBackoffMs[this.retryBackoffMs.length - 1];
    const retryTimer = setTimeout(() => {
      const current = this.backoffs.get(accountId);
      if (current) current.retryTimer = undefined;
      if (this.disposed || !this.desiredAccounts.includes(accountId)) return;
      this.enqueueWarm(accountId);
    }, delayMs);
    retryTimer.unref?.();
    this.backoffs.set(accountId, { failures, halted: false, retryTimer });
    this.deps.logger?.warn?.('claude hosted warm pool: transient warmup failed, scheduling retry', {
      accountId,
      failures,
      delayMs,
      error: message,
    });
  }

  private async probeAllReadySlots(reason: string): Promise<void> {
    if (this.disposed) return;
    const entries = [...this.slots.values()].filter((entry) => entry.state === 'ready' && entry.instance);
    for (const entry of entries) {
      if (this.disposed || this.slots.get(entry.accountId) !== entry || entry.state !== 'ready' || !entry.instance) {
        continue;
      }
      const ownerGeneration = this.deps.getOwnerGeneration();
      const currentFingerprint = await this.deps.resolveAccountFingerprint(entry.accountId).catch(() => null);
      const healthy = entry.instance.isAlive()
        && entry.ownerGeneration === ownerGeneration
        && currentFingerprint !== null
        && currentFingerprint === entry.fingerprint;
      if (!healthy && this.slots.get(entry.accountId) === entry && entry.state === 'ready') {
        void this.disposeEntry(entry, `${reason}-probe-failed`);
        if (this.desiredAccounts.includes(entry.accountId)) {
          this.scheduleReplenish(entry.accountId);
        }
      }
    }
  }

  private async disposeEntry(entry: SlotEntry, reason: string): Promise<void> {
    if (entry.state === 'claimed' || entry.state === 'disposing') return;
    const previousState = entry.state;
    entry.state = 'disposing';
    if (entry.ttlTimer) {
      clearTimeout(entry.ttlTimer);
      entry.ttlTimer = undefined;
    }
    if (this.slots.get(entry.accountId) === entry) {
      this.slots.delete(entry.accountId);
    }
    entry.abortController.abort(new Error(`Claude warm slot disposed: ${reason}`));
    const instance = entry.instance;
    entry.instance = undefined;
    if (instance) {
      await instance.closeAndClean().catch(() => {});
    }
    if (previousState === 'ready' || previousState === 'warming') {
      this.deps.logger?.debug?.('claude hosted warm pool: slot disposed', {
        accountId: entry.accountId,
        slotId: entry.slotId,
        reason,
      });
    }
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
}
