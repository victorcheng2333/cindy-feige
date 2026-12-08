import {
  hasWorkingBackgroundCommand,
  noteClaudeSessionBackgroundCommandWork,
  registerClaudeBackgroundActivityCleanup,
} from './claude-session-background-activity.js';

const LIVE_WORK_POLL_INTERVAL_MS = 4_000;
const LIVE_WORK_POLL_MAX_PROBES = 150;

interface LiveWorkWatch {
  generation: number;
  timer: ReturnType<typeof setTimeout> | null;
  probes: number;
}

const liveWorkWatches = new Map<string, LiveWorkWatch>();
let nextWatchGeneration = 0;

export function clearBackgroundCommandWorkWatch(sessionId?: string): void {
  if (sessionId === undefined) {
    for (const watch of liveWorkWatches.values()) {
      if (watch.timer) clearTimeout(watch.timer);
    }
    liveWorkWatches.clear();
    return;
  }
  const watch = liveWorkWatches.get(sessionId);
  if (!watch) return;
  if (watch.timer) clearTimeout(watch.timer);
  liveWorkWatches.delete(sessionId);
}

if (typeof registerClaudeBackgroundActivityCleanup === 'function') {
  registerClaudeBackgroundActivityCleanup(clearBackgroundCommandWorkWatch);
}

export interface BackgroundCommandWorkSession {
  readonly id: string;
  readonly agentKind?: string;
  readonly remoteHostId?: string | null;
  readonly agentDeviceId?: string | null;
  listBackgroundTasks?: () => ReadonlyArray<{
    taskType?: string;
    backgroundCommandKind?: 'work' | 'service';
  }>;
  hasLiveBackgroundWork?: () => Promise<boolean>;
}

function startAntigravityLiveWorkWatch(
  session: BackgroundCommandWorkSession & { hasLiveBackgroundWork: () => Promise<boolean> },
): void {
  clearBackgroundCommandWorkWatch(session.id);
  const generation = ++nextWatchGeneration;
  const watch: LiveWorkWatch = { generation, timer: null, probes: 0 };
  liveWorkWatches.set(session.id, watch);

  const probe = (): void => {
    Promise.resolve()
      .then(() => session.hasLiveBackgroundWork())
      .then((live) => {
        const current = liveWorkWatches.get(session.id);
        if (!current || current.generation !== generation) return;
        if (!live || current.probes >= LIVE_WORK_POLL_MAX_PROBES) {
          liveWorkWatches.delete(session.id);
          noteClaudeSessionBackgroundCommandWork(session.id, false);
          return;
        }
        noteClaudeSessionBackgroundCommandWork(session.id, true);
        current.probes += 1;
        current.timer = setTimeout(() => {
          current.timer = null;
          probe();
        }, LIVE_WORK_POLL_INTERVAL_MS);
      })
      .catch(() => {
        const current = liveWorkWatches.get(session.id);
        if (!current || current.generation !== generation) return;
        liveWorkWatches.delete(session.id);
        noteClaudeSessionBackgroundCommandWork(session.id, false);
      });
  };

  probe();
}

export function syncBackgroundCommandWork(session: BackgroundCommandWorkSession): void {
  if (session.remoteHostId || session.agentDeviceId) return;
  let hasTaskWork = false;
  const hasTaskSnapshot = typeof session.listBackgroundTasks === 'function';
  if (hasTaskSnapshot) {
    try {
      hasTaskWork = hasWorkingBackgroundCommand(session.listBackgroundTasks!());
    } catch {
      return;
    }
  }
  if (hasTaskWork) {
    clearBackgroundCommandWorkWatch(session.id);
    noteClaudeSessionBackgroundCommandWork(session.id, true);
    return;
  }
  if (
    session.agentKind === 'antigravity' &&
    typeof session.hasLiveBackgroundWork === 'function'
  ) {
    startAntigravityLiveWorkWatch(
      session as BackgroundCommandWorkSession & { hasLiveBackgroundWork: () => Promise<boolean> },
    );
    return;
  }
  if (hasTaskSnapshot) {
    noteClaudeSessionBackgroundCommandWork(session.id, false);
  }
}
