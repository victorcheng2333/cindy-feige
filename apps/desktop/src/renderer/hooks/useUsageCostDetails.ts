import { useEffect, useState } from 'react';
import { normalizeUsageCostRows, type UsageCostRow } from '@cindy/maker-shared/usage-cost-details';
import { estimatedSessionValueFor } from '@/lib/makerTransport';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  isDataOwnerPushCurrent,
} from '@/contexts/dataOwnerGeneration';
import { getStickySessionDeviceId } from '@/features/device-link/stickySessionOrigin';
import { createOwnerScopedLruCache } from '@/lib/ownerScopedCache';
import { isDeviceLinkRemotePushCurrent } from '@/lib/remoteDataOwnerPushFence';

const RUNNING_TURN_REFRESH_MS = 10_000;

interface UsageCostDetailsSnapshot {
  key: string;
  rows: UsageCostRow[] | null;
  recordedTaskTokens?: number;
}

const usageCostDetailsCache = createOwnerScopedLruCache<string, UsageCostDetailsSnapshot>(64);

export function useUsageCostDetails(
  sessionId: string | undefined,
  visible: boolean,
  clientId?: string,
) {
  const key = `${sessionId ?? ''}/${clientId ?? ''}`;
  const ownerForCache = getDataOwnerGeneration();
  const cachedSnapshot = sessionId ? usageCostDetailsCache.get(key, ownerForCache) ?? null : null;
  const [snapshot, setSnapshot] = useState<UsageCostDetailsSnapshot | null>(() => cachedSnapshot);
  useEffect(() => {
    if (!sessionId || !visible) return;
    let cancelled = false,
      request = 0,
      turnInProgress = false;
    const owner = getDataOwnerGeneration();
    const deviceId = getStickySessionDeviceId(sessionId);
    const read = async () => {
      const version = ++request;
      try {
        const result = await estimatedSessionValueFor(sessionId, {
          includeBreakdown: true,
          ...(clientId ? { clientId } : {}),
        });
        if (!cancelled && version === request && isDataOwnerGenerationCurrent(owner)) {
          const rows = Array.isArray(result.costBreakdown)
            ? normalizeUsageCostRows(result.costBreakdown)
            : null;
          turnInProgress = !!rows?.some((row) => row.inProgress);
          const next: UsageCostDetailsSnapshot = {
            key,
            rows,
            recordedTaskTokens: result.recordedTaskTokens,
          };
          usageCostDetailsCache.set(key, next, owner);
          setSnapshot(next);
        }
      } catch {
        if (!cancelled && version === request && isDataOwnerGenerationCurrent(owner)) {
          const existing = usageCostDetailsCache.get(key, owner);
          if (!existing) setSnapshot({ key, rows: null });
        }
      }
    };
    const unsubscribe = window.electronAPI.onUsageMessageTurnCost?.((payload, ownerStamp) => {
      if (!deviceId && payload.sessionId === sessionId && isDataOwnerPushCurrent(ownerStamp))
        void read();
    });
    const unsubscribeSpend = !clientId && !deviceId
      ? window.electronAPI.maker?.usage?.onTodaySpendChanged?.((_payload, ownerStamp) => {
          if (isDataOwnerPushCurrent(ownerStamp)) void read();
        })
      : undefined;
    const unsubscribeRemote = deviceId
      ? window.electronAPI.deviceLink?.onRemotePush?.((push, stamp) => {
          if (
            push.deviceId !== deviceId ||
            push.channel !== 'usage:message-turn-cost' ||
            !isDeviceLinkRemotePushCurrent(push, stamp)
          )
            return;
          if ((push.payload as { sessionId?: string } | null)?.sessionId === sessionId) void read();
        })
      : undefined;
    void read();
    const runningRefresh = setInterval(() => {
      if (turnInProgress) void read();
    }, RUNNING_TURN_REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(runningRefresh);
      unsubscribe?.();
      unsubscribeSpend?.();
      unsubscribeRemote?.();
    };
  }, [sessionId, clientId, visible, key]);
  return snapshot?.key === key ? snapshot : (cachedSnapshot ?? undefined);
}
