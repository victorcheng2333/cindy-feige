import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ownerScopedUserDataPath } from '../appSessionState.js';
import { createLogger } from '../logger.js';

const log = createLogger('agy-task-state');

const WARM_DIR_NAME = '_warm';
const WARM_POINTER_FILE = 'cindy-warm-pointer.json';
const WARM_SLOT_ID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const WARM_ORPHAN_MIN_AGE_MS = 60_000;

export function isValidAntigravityWarmSlotId(value: unknown): value is string {
  return typeof value === 'string' && WARM_SLOT_ID_RE.test(value);
}

export function antigravityOwnerRoot(): string {
  return ownerScopedUserDataPath('antigravity');
}

function taskRoot(sessionId: string, ownerRoot = antigravityOwnerRoot()): string {
  const key = createHash('sha256').update(sessionId).digest('hex');
  return path.join(ownerRoot, 'acp', key);
}

function defaultAntigravityStateDir(sessionId: string, workingDir: string, ownerRoot = antigravityOwnerRoot()): string {
  return path.join(taskRoot(sessionId, ownerRoot), createHash('sha256').update(workingDir).digest('hex'));
}

export function antigravityWarmRoot(ownerRoot = antigravityOwnerRoot()): string {
  return path.join(ownerRoot, 'acp', WARM_DIR_NAME);
}

export function antigravityWarmSlotDir(slotId: string, ownerRoot = antigravityOwnerRoot()): string {
  if (!isValidAntigravityWarmSlotId(slotId)) {
    throw new Error('Invalid Agy warm slot identifier.');
  }
  return path.join(antigravityWarmRoot(ownerRoot), slotId);
}

type WarmPointerRead =
  | { status: 'present'; slotId: string }
  | { status: 'missing' }
  | { status: 'unreadable' };

function isEnoentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'ENOENT';
}

function readWarmPointerState(defaultDir: string): WarmPointerRead {
  try {
    const raw = readFileSync(path.join(defaultDir, WARM_POINTER_FILE), 'utf8');
    const parsed = JSON.parse(raw) as { slotId?: unknown } | null;
    return isValidAntigravityWarmSlotId(parsed?.slotId)
      ? { status: 'present', slotId: parsed.slotId }
      : { status: 'unreadable' };
  } catch (error) {
    return isEnoentError(error) ? { status: 'missing' } : { status: 'unreadable' };
  }
}

function readWarmPointerSlotId(defaultDir: string): string | undefined {
  const result = readWarmPointerState(defaultDir);
  return result.status === 'present' ? result.slotId : undefined;
}

export function antigravityStateDir(
  sessionId: string,
  workingDir: string,
  ownerRoot = antigravityOwnerRoot(),
): string {
  const defaultDir = defaultAntigravityStateDir(sessionId, workingDir, ownerRoot);
  const slotId = readWarmPointerSlotId(defaultDir);
  return slotId ? antigravityWarmSlotDir(slotId, ownerRoot) : defaultDir;
}

export async function bindAntigravityWarmStateDir(
  sessionId: string,
  workingDir: string,
  slotId: string,
  ownerRoot = antigravityOwnerRoot(),
): Promise<string> {
  const targetDir = antigravityWarmSlotDir(slotId, ownerRoot);
  const defaultDir = defaultAntigravityStateDir(sessionId, workingDir, ownerRoot);
  await mkdir(defaultDir, { recursive: true, mode: 0o700 });
  const pointerPath = path.join(defaultDir, WARM_POINTER_FILE);
  const tempPath = path.join(defaultDir, `.${WARM_POINTER_FILE}.${randomUUID()}.tmp`);
  try {
    await writeFile(tempPath, `${JSON.stringify({ slotId })}\n`, { mode: 0o600 });
    await rename(tempPath, pointerPath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
  return targetDir;
}

export async function unbindAntigravityWarmStateDir(
  sessionId: string,
  workingDir: string,
  ownerRoot = antigravityOwnerRoot(),
): Promise<void> {
  const defaultDir = defaultAntigravityStateDir(sessionId, workingDir, ownerRoot);
  const slotId = readWarmPointerSlotId(defaultDir);
  await rm(path.join(defaultDir, WARM_POINTER_FILE), { force: true }).catch(() => {});
  if (slotId) {
    await rm(antigravityWarmSlotDir(slotId, ownerRoot), { recursive: true, force: true }).catch(() => {});
  }
}

async function collectWarmTargetsUnderTaskRoot(root: string, ownerRoot: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const targets: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const slotId = readWarmPointerSlotId(path.join(root, entry.name));
    if (slotId) targets.push(antigravityWarmSlotDir(slotId, ownerRoot));
  }
  return targets;
}

export async function sweepOrphanedWarmStateDirs(
  activeSlotIds: ReadonlySet<string>,
  ownerRoot = antigravityOwnerRoot(),
  options?: { minAgeMs?: number; now?: () => number },
): Promise<number> {
  const acpRoot = path.join(ownerRoot, 'acp');
  const warmRoot = antigravityWarmRoot(ownerRoot);
  let warmEntries;
  try {
    warmEntries = await readdir(warmRoot, { withFileTypes: true });
  } catch {
    return 0;
  }
  if (warmEntries.length === 0) return 0;

  const referenced = new Set<string>(activeSlotIds);
  let taskDirs;
  try {
    taskDirs = await readdir(acpRoot, { withFileTypes: true });
  } catch (error) {
    if (!isEnoentError(error)) {
      log.warn('Skipping Agy warm orphan sweep because task state root could not be read');
    }
    return 0;
  }
  for (const taskDir of taskDirs) {
    if (!taskDir.isDirectory() || taskDir.name === WARM_DIR_NAME) continue;
    let workDirs;
    try {
      workDirs = await readdir(path.join(acpRoot, taskDir.name), { withFileTypes: true });
    } catch (error) {
      if (isEnoentError(error)) continue;
      log.warn('Skipping Agy warm orphan sweep because a task directory could not be read');
      return 0;
    }
    for (const workDir of workDirs) {
      if (!workDir.isDirectory()) continue;
      const pointer = readWarmPointerState(path.join(acpRoot, taskDir.name, workDir.name));
      if (pointer.status === 'unreadable') {
        log.warn('Skipping Agy warm orphan sweep because a warm pointer file could not be read');
        return 0;
      }
      if (pointer.status === 'present') referenced.add(pointer.slotId);
    }
  }

  const minAgeMs = Math.max(0, options?.minAgeMs ?? WARM_ORPHAN_MIN_AGE_MS);
  const nowMs = (options?.now ?? Date.now)();
  let removed = 0;
  for (const entry of warmEntries) {
    if (referenced.has(entry.name)) continue;
    const targetPath = path.join(warmRoot, entry.name);
    if (minAgeMs > 0) {
      let info;
      try {
        info = await stat(targetPath);
      } catch {
        continue;
      }
      if (nowMs - info.mtimeMs < minAgeMs) continue;
    }
    await rm(targetPath, { recursive: true, force: true }).catch(() => {});
    removed += 1;
  }
  return removed;
}

interface TaskState {
  users: number;
  removeRequested: boolean;
  removing?: Promise<void>;
  removed?: { promise: Promise<void>; resolve: () => void };
  legacyRoot?: string;
  ownerRoot: string;
}

const REMOVAL_WAIT_MS = 30_000;

const tasks = new Map<string, TaskState>();

function removeWhenIdle(root: string, task: TaskState): Promise<void> | undefined {
  if (task.users > 0 || !task.removeRequested) return;
  return task.removing ??= collectWarmTargetsUnderTaskRoot(root, task.ownerRoot)
    .then(async (warmTargets) => {
      await Promise.all(warmTargets.map(target => rm(target, { recursive: true, force: true }).catch(() => {})));
      await rm(root, { recursive: true, force: true });
      if (task.legacyRoot) await rm(task.legacyRoot, { recursive: true, force: true });
    })
    .finally(() => { tasks.delete(root); task.removed?.resolve(); });
}

export function retainAntigravityTaskState(sessionId: string, ownerRoot = antigravityOwnerRoot()): () => void {
  const root = taskRoot(sessionId, ownerRoot);
  const task = tasks.get(root) ?? { users: 0, removeRequested: false, ownerRoot };
  if (task.removeRequested) throw new Error('This Agy task is being removed.');
  task.users += 1;
  tasks.set(root, task);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    task.users -= 1;
    if (task.users > 0) return;
    if (!task.removeRequested) tasks.delete(root);
    else void removeWhenIdle(root, task)?.catch(() => {
      log.warn('Agy task state cleanup failed', { sessionId });
    });
  };
}

export async function removeAntigravityTaskState(
  sessionId: string, legacyWorkingDir?: string | null, ownerRoot = antigravityOwnerRoot(),
): Promise<void> {
  const root = taskRoot(sessionId, ownerRoot);
  const task: TaskState = tasks.get(root) ?? { users: 0, removeRequested: false, ownerRoot };
  if (legacyWorkingDir) {
    const key = createHash('sha256').update(JSON.stringify([sessionId, legacyWorkingDir])).digest('hex');
    task.legacyRoot = path.join(ownerRoot, 'sessions', key);
  }
  task.removeRequested = true;
  tasks.set(root, task);
  const now = removeWhenIdle(root, task);
  if (now) { await now; return; }
  if (!task.removed) {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    task.removed = { promise, resolve };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    task.removed.promise,
    new Promise<void>(done => { timer = setTimeout(done, REMOVAL_WAIT_MS); timer.unref?.(); }),
  ]).finally(() => { if (timer) clearTimeout(timer); });
}
