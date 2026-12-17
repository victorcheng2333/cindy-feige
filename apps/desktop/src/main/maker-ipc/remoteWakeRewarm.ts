export const REMOTE_WAKE_REWARM_DELAYS_MS: readonly number[] = [10_000, 30_000, 90_000];
export const REMOTE_WAKE_REWARM_RECENT_MS = 24 * 60 * 60_000;
export const REMOTE_WAKE_REWARM_MAX_TASKS = 3;

export interface RemoteWakeRewarmCandidate {
  sessionId: string;
  companion: boolean;
  userSendAt: number | null;
}

export function pickRemoteWakeRewarmSessions(
  candidates: readonly RemoteWakeRewarmCandidate[],
  now: number,
  maxTasks = REMOTE_WAKE_REWARM_MAX_TASKS,
): string[] {
  const recent = candidates
    .filter((candidate) => candidate.userSendAt !== null && now - candidate.userSendAt <= REMOTE_WAKE_REWARM_RECENT_MS)
    .sort((a, b) => (b.userSendAt ?? 0) - (a.userSendAt ?? 0));
  const companions = recent.filter((candidate) => candidate.companion);
  const tasks = recent.filter((candidate) => !candidate.companion).slice(0, maxTasks);
  return [...companions, ...tasks].map((candidate) => candidate.sessionId);
}

export interface RemoteWakeRewarmDeps {
  onResume(listener: () => void): () => void;
  listCandidates(): Promise<RemoteWakeRewarmCandidate[]>;
  rewarm(sessionId: string): Promise<boolean>;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  log: {
    info(message: string, fields?: Record<string, unknown>): void;
    warn(message: string, fields?: Record<string, unknown>): void;
  };
}

export function createRemoteWakeRewarm(
  deps: RemoteWakeRewarmDeps,
  delaysMs: readonly number[] = REMOTE_WAKE_REWARM_DELAYS_MS,
): { dispose(): void } {
  let timers: unknown[] = [];
  let disposed = false;

  const clearPending = () => {
    for (const timer of timers) deps.clearTimer(timer);
    timers = [];
  };

  const sweep = async (attempt: number) => {
    if (disposed) return;
    try {
      const picked = pickRemoteWakeRewarmSessions(await deps.listCandidates(), deps.now());
      let rewarmed = 0;
      for (const sessionId of picked) {
        if (disposed) return;
        if (await deps.rewarm(sessionId)) rewarmed += 1;
      }
      if (rewarmed > 0) deps.log.info('remote wake rewarm', { attempt, picked: picked.length, rewarmed });
    } catch (error) {
      deps.log.warn('remote wake rewarm failed', {
        attempt,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const stopResume = deps.onResume(() => {
    if (disposed) return;
    clearPending();
    timers = delaysMs.map((ms, index) => deps.setTimer(() => { void sweep(index + 1); }, ms));
  });

  return {
    dispose() {
      disposed = true;
      clearPending();
      stopResume();
    },
  };
}
