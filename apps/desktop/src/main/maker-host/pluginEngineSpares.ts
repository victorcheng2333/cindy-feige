import type { NodeWorkerProcess } from '../cindy-brain/nodeRuntimeBroker.js';
import type { PluginHarness, PluginHarnessSpawnOptions } from '../cindy-brain/pluginHarnesses.js';

export const SPARE_ENGINE_STARTUP_DELAY_MS = 4_000;
export const SPARE_ENGINE_REPLENISH_DELAY_MS = 2_000;
export const SPARE_ENGINE_MAX_AGE_MS = 45 * 60_000;
export const SPARE_ENGINE_SETTLED_MS = 30_000;
export const SPARE_ENGINE_RETRY_MS = [5_000, 30_000, 120_000, 600_000] as const;

const SPARE_ENGINE_KEY = /^(?:_ns__local__)?grok-build-acp:grok-build$/;

type SpawnEngine = (key: string, options?: PluginHarnessSpawnOptions) => Promise<NodeWorkerProcess>;

interface PluginEngineSparesDeps {
  spawn: SpawnEngine;
  logger: { info(message: string, meta?: Record<string, unknown>): void; warn(message: string, meta?: Record<string, unknown>): void };
  now?: () => number;
}

interface Target {
  key: string;
  accountDir?: string;
}

interface Spare extends Target {
  proc: NodeWorkerProcess;
  startedAt: number;
  taken: boolean;
  expiry: NodeJS.Timeout;
}

export interface PluginEngineSpares {
  acquire: SpawnEngine;
  sync(list: readonly Pick<PluginHarness, 'key' | 'availability'>[]): void;
  dispose(): void;
}

const sameTarget = (a: Target, b: Target): boolean => a.key === b.key && a.accountDir === b.accountDir;

function spareTarget(key: string, options: PluginHarnessSpawnOptions | undefined): Target | null {
  if (!SPARE_ENGINE_KEY.test(key)) return null;
  const { accountDir, workingDir: _workingDir, ...restricted } = options ?? {};
  if (Object.values(restricted).some((value) => value !== undefined && value !== false)) return null;
  return { key, ...(accountDir !== undefined ? { accountDir } : {}) };
}

export function createPluginEngineSpares(deps: PluginEngineSparesDeps): PluginEngineSpares {
  const now = deps.now ?? Date.now;
  const setTimer = (run: () => void, ms: number): NodeJS.Timeout => {
    const timer: NodeJS.Timeout = setTimeout(run, ms);
    timer.unref?.();
    return timer;
  };
  let target: Target | null = null;
  let spare: Spare | null = null;
  let pending: NodeJS.Timeout | null = null;
  let generation = 0;
  let starting = false;
  let failures = 0;
  let disposed = false;

  const cancelPending = (): void => {
    if (pending) clearTimeout(pending);
    pending = null;
  };
  const discard = (): void => {
    const current = spare;
    spare = null;
    if (!current) return;
    clearTimeout(current.expiry);
    current.taken = true;
    try {
      current.proc.kill('SIGTERM');
    } catch {
    }
  };
  const schedule = (ms: number): void => {
    cancelPending();
    if (disposed || !target) return;
    pending = setTimer(() => {
      pending = null;
      void fill();
    }, ms);
  };
  const retry = (reason: string): void => {
    const delay = SPARE_ENGINE_RETRY_MS[failures];
    failures += 1;
    deps.logger.warn('plugin engine spare unavailable', { reason: reason.slice(0, 200), retryMs: delay ?? null });
    if (delay !== undefined) schedule(delay);
  };
  const fill = async (): Promise<void> => {
    const wanted = target;
    if (disposed || !wanted || spare || starting) return;
    const startedGeneration = generation;
    starting = true;
    let proc: NodeWorkerProcess;
    try {
      proc = await deps.spawn(wanted.key, wanted.accountDir !== undefined ? { accountDir: wanted.accountDir } : undefined);
    } catch (error) {
      starting = false;
      if (startedGeneration === generation) retry(error instanceof Error ? error.message : String(error));
      else schedule(SPARE_ENGINE_REPLENISH_DELAY_MS);
      return;
    }
    starting = false;
    if (disposed || startedGeneration !== generation) {
      try {
        proc.kill('SIGTERM');
      } catch {
      }
      schedule(SPARE_ENGINE_REPLENISH_DELAY_MS);
      return;
    }
    const entry: Spare = {
      ...wanted, proc, startedAt: now(), taken: false,
      expiry: setTimer(() => {
        if (spare !== entry) return;
        discard();
        schedule(SPARE_ENGINE_REPLENISH_DELAY_MS);
      }, SPARE_ENGINE_MAX_AGE_MS),
    };
    spare = entry;
    proc.once('exit', (code) => {
      if (entry.taken || spare !== entry) return;
      spare = null;
      clearTimeout(entry.expiry);
      if (now() - entry.startedAt >= SPARE_ENGINE_SETTLED_MS) {
        failures = 0;
        schedule(SPARE_ENGINE_REPLENISH_DELAY_MS);
      } else {
        retry(`exited early (${code ?? 'signal'})`);
      }
    });
    deps.logger.info('plugin engine spare started', { key: wanted.key, pid: proc.pid });
  };
  const retarget = (next: Target | null): void => {
    if (target && next && sameTarget(target, next)) return;
    target = next;
    generation += 1;
    failures = 0;
    cancelPending();
    discard();
  };

  return {
    async acquire(key, options) {
      const wanted = disposed ? null : spareTarget(key, options);
      if (!wanted) return options ? deps.spawn(key, options) : deps.spawn(key);
      const ready = spare && sameTarget(spare, wanted) && !spare.proc.killed ? spare : null;
      if (ready) {
        ready.taken = true;
        clearTimeout(ready.expiry);
        spare = null;
        failures = 0;
        deps.logger.info('plugin engine spare used', { key, pid: ready.proc.pid, ageMs: now() - ready.startedAt });
        schedule(SPARE_ENGINE_REPLENISH_DELAY_MS);
        return ready.proc;
      }
      retarget(wanted);
      const proc = await (options ? deps.spawn(key, options) : deps.spawn(key));
      if (target && sameTarget(target, wanted)) {
        failures = 0;
        schedule(SPARE_ENGINE_REPLENISH_DELAY_MS);
      }
      return proc;
    },
    sync(list) {
      const engine = list.find((item) => SPARE_ENGINE_KEY.test(item.key) && item.availability.state === 'available');
      if (!engine) {
        retarget(null);
        return;
      }
      if (target?.key === engine.key) {
        if (!spare && !pending && !starting) schedule(SPARE_ENGINE_STARTUP_DELAY_MS);
        return;
      }
      retarget({ key: engine.key });
      schedule(SPARE_ENGINE_STARTUP_DELAY_MS);
    },
    dispose() {
      disposed = true;
      retarget(null);
    },
  };
}
