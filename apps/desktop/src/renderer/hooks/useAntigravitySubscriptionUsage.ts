import { isAgyAccountProviderId, isBuiltinAgyProviderId } from '@cindy/maker-shared';
import type { AntigravityQuotaSnapshot, AntigravitySubscriptionUsageRead } from '../../shared/antigravityQuota';
import { createRemoteDeviceUsageMirror } from './remoteDeviceUsageMirror';
import { createSubscriptionUsageCache } from './subscriptionUsageCache';

const AGY_PROVIDER_ID = 'antigravity';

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

type QuotaRead = { snapshot: AntigravityQuotaSnapshot | null };
const local = createSubscriptionUsageCache<QuotaRead>(() => ({
  read: async () => {
    try {
      const value = await window.electronAPI?.maker?.usage?.getAntigravitySubscription?.();
      return { snapshot: decodeQuota(value) };
    } catch {
      return { snapshot: null };
    }
  },
  subscribe: listener => {
    const onChanged = window.electronAPI?.maker?.usage?.onAntigravitySubscriptionChanged;
    if (!onChanged) return () => {};
    return onChanged(value => {
      // Pushes carry agy's own sign-in only.
      if ((value as Partial<AntigravitySubscriptionUsageRead> | null)?.providerId !== AGY_PROVIDER_ID) return;
      listener({ snapshot: decodeQuota(value) });
    });
  },
}));
/**
 * A source's own account (an account taken out of Agy's pool), or the pool account one task runs on
 * (`sessionId`): one cache each, read when their quota card opens.
 */
const localAccounts = new Map<string, ReturnType<typeof createSubscriptionUsageCache<QuotaRead>>>();
function localAccountCache(providerId: string, sessionId?: string) {
  const key = sessionId ? `${providerId}\u0000${sessionId}` : providerId;
  let cache = localAccounts.get(key);
  if (!cache) {
    cache = createSubscriptionUsageCache<QuotaRead>(() => ({
      read: async () => {
        try {
          const value = await window.electronAPI?.maker?.usage?.getAntigravitySubscription?.(providerId, sessionId);
          return { snapshot: decodeQuota(value, providerId) };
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
  decodeRead: value => ({
    snapshot: decodeQuota(value, (value as Partial<AntigravitySubscriptionUsageRead> | null)?.providerId ?? AGY_PROVIDER_ID),
  }),
  clearOnReadFailure: true,
});

/**
 * `providerId`: an account taken out of Agy's pool; otherwise agy's own sign-in. With `sessionId`, a
 * task on this computer shows the pool account it runs on.
 */
export function useAntigravitySubscriptionUsage(
  enabled: boolean,
  deviceId: string | null,
  providerId?: string | null,
  sessionId?: string | null,
) {
  const account = isAgyAccountProviderId(providerId) ? providerId : undefined;
  const task = !deviceId && sessionId ? sessionId : undefined;
  const source = isBuiltinAgyProviderId(providerId) ? providerId : AGY_PROVIDER_ID;
  const localAgy = local.useSnapshot(enabled && !deviceId && !account && !task, { live: true });
  // A stable cache per account keeps the hook order fixed.
  const accountCache = localAccountCache(task ? source : account ?? AGY_PROVIDER_ID, task);
  const localAccount = accountCache.useSnapshot(enabled && !deviceId && (!!account || !!task), { live: false });
  const remoteDevice = enabled ? deviceId : null;
  // Subscribe to request state before the mirror's mount effect starts the read.
  const remoteState = remote.useReadState(remoteDevice, account);
  const remoteSnapshot = remote.useMirror(remoteDevice, account, { poll: false, live: true });
  const read = deviceId ? remoteSnapshot : account || task ? localAccount : localAgy;
  return {
    snapshot: read?.snapshot ?? null,
    waiting: enabled && !read && (!deviceId || remoteState.refreshing),
  };
}
