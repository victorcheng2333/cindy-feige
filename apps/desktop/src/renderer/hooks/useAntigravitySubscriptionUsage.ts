import { useEffect } from 'react';
import { isAgyAccountProviderId, isBuiltinAgyProviderId } from '@cindy/maker-shared';
import type { AntigravityQuotaSnapshot, AntigravitySubscriptionUsageRead } from '../../shared/antigravityQuota';
import { extractIpcError } from '@/utils/ipcError';
import { createRemoteDeviceUsageMirror } from './remoteDeviceUsageMirror';
import { createSubscriptionUsageCache } from './subscriptionUsageCache';

const AGY_PROVIDER_ID = 'antigravity';
const MAX_REMOTE_TASK_MIRRORS = 64;

function decodeQuota(value: unknown, providerId: string = AGY_PROVIDER_ID): AntigravityQuotaSnapshot | null {
  const result = value as Partial<AntigravitySubscriptionUsageRead> | null | undefined;
  const snapshot = result?.snapshot;
  if (result?.providerId !== providerId || result.status !== 'ready' ||
      result.connected !== true || !snapshot || !Number.isFinite(snapshot.fetchedAtMs) ||
      !Array.isArray(snapshot.windows) || snapshot.windows.length > 32) return null;
  const windows = snapshot.windows.filter(row =>
    row && typeof row.group === 'string' && row.group.length > 0 && row.group.length <= 80 &&
    (row.minutes === 300 || row.minutes === 10080) && Number.isFinite(row.remaining) &&
    row.remaining >= 0 && row.remaining <= 100 &&
    (row.resetsAtMs === null || Number.isFinite(row.resetsAtMs)));
  return windows.length ? { ...snapshot, windows } : null;
}

function decodeIdentity(value: unknown, providerId: string = AGY_PROVIDER_ID): string | undefined {
  const result = value as Partial<AntigravitySubscriptionUsageRead> | null | undefined;
  if (result?.providerId !== providerId) return undefined;
  const raw = typeof result.identity === 'string' ? result.identity.trim() : '';
  return raw && raw.length <= 320 ? raw : undefined;
}

function decodeQuotaRead(value: unknown, providerId: string = AGY_PROVIDER_ID): QuotaRead {
  const identity = decodeIdentity(value, providerId);
  return {
    snapshot: decodeQuota(value, providerId),
    ...(identity ? { identity } : {}),
  };
}

function isLegacyTaskQuotaParamRejection(error: unknown): boolean {
  if (extractIpcError(error)?.code === 'INVALID_PARAMS') return true;
  return error instanceof Error && /\[INVALID_PARAMS\]/.test(error.message);
}

type QuotaRead = { snapshot: AntigravityQuotaSnapshot | null; identity?: string };
const local = createSubscriptionUsageCache<QuotaRead>(() => ({
  read: async () => {
    try {
      const value = await window.electronAPI?.maker?.usage?.getAntigravitySubscription?.();
      return decodeQuotaRead(value);
    } catch {
      return { snapshot: null };
    }
  },
  subscribe: listener => {
    const onChanged = window.electronAPI?.maker?.usage?.onAntigravitySubscriptionChanged;
    if (!onChanged) return () => {};
    return onChanged(value => {
      if ((value as Partial<AntigravitySubscriptionUsageRead> | null)?.providerId !== AGY_PROVIDER_ID) return;
      listener(decodeQuotaRead(value));
    });
  },
}));
const localAccounts = new Map<string, ReturnType<typeof createSubscriptionUsageCache<QuotaRead>>>();
function localAccountCache(providerId: string, sessionId?: string) {
  const key = sessionId ? `${providerId}\u0000${sessionId}` : providerId;
  let cache = localAccounts.get(key);
  if (!cache) {
    cache = createSubscriptionUsageCache<QuotaRead>(() => ({
      read: async () => {
        try {
          const value = await window.electronAPI?.maker?.usage?.getAntigravitySubscription?.(providerId, sessionId);
          return decodeQuotaRead(value, providerId);
        } catch {
          return { snapshot: null };
        }
      },
    }));
    localAccounts.set(key, cache);
  }
  return cache;
}
const remote = createRemoteDeviceUsageMirror<QuotaRead>({
  invokeChannel: 'maker:usage:antigravity-subscription',
  invokeArgs: [],
  pushChannel: null,
  defaultProviderId: AGY_PROVIDER_ID,
  decodeRead: value => decodeQuotaRead(
    value,
    (value as Partial<AntigravitySubscriptionUsageRead> | null)?.providerId ?? AGY_PROVIDER_ID,
  ),
  clearOnReadFailure: true,
});
const remoteTasks = new Map<string, ReturnType<typeof createRemoteDeviceUsageMirror<QuotaRead>>>();
function remoteTaskMirror(source: string, sessionId: string) {
  const key = `${source}\u0000${sessionId}`;
  let mirror = remoteTasks.get(key);
  if (!mirror) {
    if (remoteTasks.size >= MAX_REMOTE_TASK_MIRRORS) {
      const oldest = remoteTasks.keys().next().value;
      if (oldest !== undefined) remoteTasks.delete(oldest);
    }
    mirror = createRemoteDeviceUsageMirror<QuotaRead>({
      invokeChannel: 'maker:usage:antigravity-subscription',
      pushChannel: null,
      defaultProviderId: source,
      read: async (deviceId, _providerId, scheduling) => {
        const invoke = window.electronAPI.deviceLink.invoke;
        try {
          return scheduling
            ? await invoke(deviceId, 'maker:usage:antigravity-subscription', [source, sessionId], scheduling)
            : await invoke(deviceId, 'maker:usage:antigravity-subscription', [source, sessionId]);
        } catch (error) {
          if (!isLegacyTaskQuotaParamRejection(error)) throw error;
          const legacyArgs = isAgyAccountProviderId(source) ? [source] : [];
          return scheduling
            ? await invoke(deviceId, 'maker:usage:antigravity-subscription', legacyArgs, scheduling)
            : await invoke(deviceId, 'maker:usage:antigravity-subscription', legacyArgs);
        }
      },
      decodeRead: value => decodeQuotaRead(
        value,
        (value as Partial<AntigravitySubscriptionUsageRead> | null)?.providerId ?? source,
      ),
      clearOnReadFailure: true,
    });
    remoteTasks.set(key, mirror);
  }
  return mirror;
}

export function resetRemoteAntigravityUsageForTest(): void {
  remote.resetForTest();
  for (const mirror of remoteTasks.values()) mirror.resetForTest();
  remoteTasks.clear();
}

export function requestAntigravitySubscriptionRefresh(
  deviceId: string | null = null,
  providerId?: string | null,
  sessionId?: string | null,
): void {
  const account = isAgyAccountProviderId(providerId) ? providerId : undefined;
  const task = sessionId || undefined;
  const source = isBuiltinAgyProviderId(providerId) ? providerId : AGY_PROVIDER_ID;
  if (deviceId) {
    if (task) {
      remoteTaskMirror(source, task).request(deviceId, source);
    } else {
      remote.request(deviceId, account);
    }
    return;
  }
  if (!account && !task) {
    local.refresh(true);
    return;
  }
  localAccountCache(task ? source : account ?? AGY_PROVIDER_ID, task).refresh(true);
}

export function useAntigravitySubscriptionUsage(
  enabled: boolean,
  deviceId: string | null,
  providerId?: string | null,
  sessionId?: string | null,
) {
  const account = isAgyAccountProviderId(providerId) ? providerId : undefined;
  const task = sessionId || undefined;
  const localTask = !deviceId ? task : undefined;
  const source = isBuiltinAgyProviderId(providerId) ? providerId : AGY_PROVIDER_ID;
  const accountProviderId = localTask ? source : account ?? AGY_PROVIDER_ID;
  const localAgy = local.useSnapshot(enabled && !deviceId && !account && !localTask, { live: true });
  const accountCache = localAccountCache(accountProviderId, localTask);
  const localAccount = accountCache.useSnapshot(enabled && !deviceId && (!!account || !!localTask), { live: true });
  useEffect(() => {
    if (!enabled || deviceId || (!account && !localTask)) return;
    const onChanged = window.electronAPI?.maker?.usage?.onAntigravitySubscriptionChanged;
    if (!onChanged) return;
    return onChanged(value => {
      const incoming = (value as Partial<AntigravitySubscriptionUsageRead> | null)?.providerId;
      if (incoming !== accountProviderId && incoming !== AGY_PROVIDER_ID) return;
      accountCache.refresh(true);
    });
  }, [enabled, deviceId, account, localTask, accountProviderId, accountCache]);
  const remoteMirror = task ? remoteTaskMirror(source, task) : remote;
  const remoteProvider = task ? source : account;
  const remoteDevice = enabled ? deviceId : null;
  const remoteState = remoteMirror.useReadState(remoteDevice, remoteProvider);
  const remoteSnapshot = remoteMirror.useMirror(remoteDevice, remoteProvider, { poll: false, live: true });
  const read = deviceId ? remoteSnapshot : account || localTask ? localAccount : localAgy;
  return {
    snapshot: read?.snapshot ?? null,
    identity: read?.identity ?? null,
    waiting: enabled && !read && (!deviceId || remoteState.refreshing),
  };
}
