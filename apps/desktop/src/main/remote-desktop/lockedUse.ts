export const LOCKED_USE_IDLE_MS = 2 * 60_000;
export const LOCKED_USE_RETRY_MS = 60_000;
const OWN_UNLOCK_EVENT_MS = 5_000;

export type LockedUseRefusal =
  | 'off'
  | 'needs_setup'
  | 'paused'
  | 'not_allowed'
  | 'failed'
  | 'unavailable'
  | 'remote_viewer';

export type LockedUseOutlook = 'ready' | Exclude<LockedUseRefusal, 'not_allowed' | 'unavailable'>;

export type LockedUseResult = 'not_locked' | 'unlocked' | 'busy' | LockedUseRefusal;

export interface LockedUseDeps {
  ready(): Promise<'ready' | 'off' | 'needs_setup'>;
  screenLocked(): boolean;
  allowed(sessionId: string): Promise<boolean>;
  running(sessionId: string): boolean;
  cover(): Promise<void>;
  covered(): boolean;
  uncover(reason: string): Promise<void>;
  unlock(): Promise<void>;
  cancelUnlock(): void;
  lock(): Promise<void>;
  remoteViewer(): boolean;
  secureInput(): Promise<boolean>;
  screenShared(): Promise<boolean>;
  now(): number;
  log(event: string, detail?: Record<string, unknown>): void;
}

type Phase = 'idle' | 'unlocking' | 'active';

export class LockedUseController {
  private phase: Phase = 'idle';
  private readonly leases = new Map<string, number>();
  private paused = false;
  private retryAt = 0;
  private lastRefusal: LockedUseRefusal | null = null;
  private unlocking: Promise<LockedUseResult> | null = null;
  private generation = 0;
  private ownUnlockAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly deps: LockedUseDeps) {}

  get isPaused(): boolean {
    return this.paused;
  }

  get holdsDesktop(): boolean {
    return this.phase !== 'idle';
  }

  get isUnlocking(): boolean {
    return this.phase === 'unlocking';
  }

  refusal(): LockedUseRefusal | null {
    return this.deps.screenLocked() ? this.lastRefusal : null;
  }

  async outlook(): Promise<LockedUseOutlook> {
    const { deps } = this;
    if (this.paused) return 'paused';
    const ready = await deps.ready();
    if (ready !== 'ready') return ready;
    if (deps.now() < this.retryAt) return 'failed';
    if (deps.remoteViewer() || (await deps.screenShared())) return 'remote_viewer';
    return 'ready';
  }

  async prepare(sessionId: string | null): Promise<LockedUseResult> {
    const { deps } = this;
    if (this.unlocking) return this.join(sessionId, await this.unlocking);
    if (this.phase === 'active') return this.join(sessionId, 'unlocked');
    if (!deps.screenLocked() || sessionId === null) return 'not_locked';
    this.unlocking = this.start(sessionId).finally(() => {
      this.unlocking = null;
    });
    return this.unlocking;
  }

  private async join(sessionId: string | null, result: LockedUseResult): Promise<LockedUseResult> {
    const { deps } = this;
    if (this.phase !== 'active') return result;
    if (sessionId === null) return 'busy';
    if (!this.leases.has(sessionId) && !(await deps.allowed(sessionId))) return 'busy';
    if (this.phase !== 'active') return 'busy';
    this.leases.set(sessionId, deps.now());
    return 'not_locked';
  }

  private refuse(reason: LockedUseRefusal): LockedUseResult {
    this.lastRefusal = reason;
    return reason;
  }

  private async start(sessionId: string): Promise<LockedUseResult> {
    const { deps } = this;
    if (this.paused) return this.refuse('paused');
    const ready = await deps.ready();
    if (ready !== 'ready') return this.refuse(ready);
    if (!(await deps.allowed(sessionId))) return this.refuse('not_allowed');
    if (deps.now() < this.retryAt) return this.refuse('failed');
    if (deps.remoteViewer() || (await deps.screenShared())) return this.refuse('remote_viewer');
    if (!deps.screenLocked()) return 'not_locked';
    const generation = ++this.generation;
    this.phase = 'unlocking';
    try {
      await deps.cover();
    } catch (error) {
      this.phase = 'idle';
      this.retryAt = deps.now() + LOCKED_USE_RETRY_MS;
      deps.log('locked use cover unavailable', { error: errorCode(error) });
      await deps.uncover('cover failed').catch(() => {});
      return this.refuse('unavailable');
    }
    if (generation !== this.generation || !deps.covered()) {
      this.phase = 'idle';
      await deps.uncover('touched while covering').catch(() => {});
      return this.refuse('paused');
    }
    try {
      await deps.unlock();
      this.ownUnlockAt = deps.now();
    } catch (error) {
      const code = errorCode(error);
      deps.log('locked use unlock failed', { error: code });
      this.phase = 'idle';
      if (generation === this.generation) await deps.uncover('unlock failed').catch(() => {});
      if (code === 'CREDENTIAL_SAVED_BINDING_CHANGED' || code === 'CREDENTIAL_SAVED_PASSWORD_MISSING')
        return this.refuse('needs_setup');
      if (code === 'CREDENTIAL_CANCELLED' || this.paused) return this.refuse('paused');
      this.retryAt = deps.now() + LOCKED_USE_RETRY_MS;
      return this.refuse('failed');
    }
    if (generation !== this.generation || !deps.covered()) {
      deps.log('locked use unlock no longer wanted');
      if (!deps.screenLocked()) await deps.lock().catch(() => {});
      this.phase = 'idle';
      await deps.uncover('unlock no longer wanted').catch(() => {});
      return this.refuse('paused');
    }
    if (deps.screenLocked()) {
      this.phase = 'idle';
      this.retryAt = deps.now() + LOCKED_USE_RETRY_MS;
      await deps.uncover('still locked').catch(() => {});
      return this.refuse('failed');
    }
    this.phase = 'active';
    this.lastRefusal = null;
    this.leases.set(sessionId, deps.now());
    deps.log('locked use unlocked');
    return 'unlocked';
  }

  async tick(): Promise<void> {
    if (this.phase !== 'active') return;
    const { deps } = this;
    if (!deps.covered()) return this.stop('cover gone');
    if (deps.remoteViewer() || (await deps.screenShared())) return this.stop('remote viewer connected');
    if (await deps.secureInput()) return this.stop('secure input');
    if (this.phase !== 'active') return;
    const now = deps.now();
    for (const [sessionId, at] of this.leases) {
      if (!deps.running(sessionId) || now - at >= LOCKED_USE_IDLE_MS) this.leases.delete(sessionId);
    }
    if (this.leases.size === 0) await this.stop('finished');
  }

  async disable(): Promise<void> {
    this.generation++;
    this.deps.cancelUnlock();
    if (this.phase !== 'idle') await this.stop('disabled');
  }

  touched(): void {
    this.generation++;
    this.paused = true;
    this.leases.clear();
    this.deps.cancelUnlock();
    if (this.phase === 'active') this.phase = 'idle';
    this.deps.log('locked use paused', { reason: 'touched' });
  }

  locked(): void {
    this.generation++;
    this.leases.clear();
    if (this.phase === 'active') this.phase = 'idle';
  }

  unlocked(): void {
    if (this.phase !== 'idle' || this.deps.now() - this.ownUnlockAt < OWN_UNLOCK_EVENT_MS) return;
    if (this.paused) this.deps.log('locked use resumed', { reason: 'owner unlocked' });
    this.paused = false;
    this.retryAt = 0;
    this.lastRefusal = null;
  }

  private async stop(reason: string): Promise<void> {
    this.phase = 'idle';
    this.leases.clear();
    this.deps.log('locked use ended', { reason });
    try {
      await this.deps.uncover(reason);
    } catch (error) {
      this.deps.log('locked use relock failed', { error: errorCode(error) });
    }
    if (!this.deps.screenLocked()) {
      this.deps.log('locked use relock not confirmed; locking');
      try {
        await this.deps.lock();
      } catch (error) {
        this.deps.log('locked use lock failed', { error: errorCode(error) });
      }
    }
  }
}

function errorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return /^[A-Z][A-Z0-9_]{1,80}$/.test(message) ? message : 'UNKNOWN';
}
