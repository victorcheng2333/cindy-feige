import { requireObject, throwIpcError } from '../utils/ipcValidate.js';
import type { SlackHookStore } from './store.js';

export const IDLE_NEW_TASK_AFTER_MS = 24 * 60 * 60 * 1000;

export function idleNewTaskApplies(config: { idleNewTask?: boolean }, externalKey: string): boolean {
  return config.idleNewTask === true && externalKey.startsWith('feishu:dm:');
}

export function isIdleForNewTask(lastActivityAt: number | null | undefined, now: number): boolean {
  return typeof lastActivityAt === 'number' && lastActivityAt > 0 && now - lastActivityAt >= IDLE_NEW_TASK_AFTER_MS;
}

export function latestActivity(row: {
  createdAt?: number | null;
  userSendAt?: number | null;
  lastActivityAt?: number | null;
  lastTurnEndedAt?: number | null;
  activeTurnStartedAt?: number | null;
}): number | null {
  const latest = Math.max(row.createdAt ?? 0, row.userSendAt ?? 0, row.lastActivityAt ?? 0,
    row.lastTurnEndedAt ?? 0, row.activeTurnStartedAt ?? 0);
  return latest > 0 ? latest : null;
}

export interface FeishuIdleNewTaskState {
  enabled: boolean;
}

export function readFeishuIdleNewTask(store: Pick<SlackHookStore, 'get'>): FeishuIdleNewTaskState {
  return { enabled: store.get().feishuIdleNewTask !== false };
}

export function setFeishuIdleNewTask(
  store: Pick<SlackHookStore, 'get' | 'setFeishuIdleNewTask'>,
  payload: unknown,
): FeishuIdleNewTaskState {
  const { enabled } = requireObject(payload);
  if (typeof enabled !== 'boolean') throwIpcError('INVALID_PARAMS', 'enabled must be boolean');
  store.setFeishuIdleNewTask(enabled);
  return readFeishuIdleNewTask(store);
}
