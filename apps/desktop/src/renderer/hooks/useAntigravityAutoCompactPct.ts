import { useEffect, useState, useSyncExternalStore } from 'react';
import { isScopedPeer } from '@cindy/device-link';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { subscribeDeviceProviders } from '@/hooks/useDeviceProviders';
import { parseModelCatalogKey } from '../../shared/controlledModelCatalog';
import { isProviderShareAgentDeviceId } from '../../shared/providerShare';

export const AGY_AUTO_COMPACT_PRESETS = [60, 70, 80, 90, 95] as const;

type Listener = (pct: number | null) => void;

const MAX_REMOTE_CACHE_ENTRIES = 64;
const listeners = new Set<Listener>();
let cached: { owner: ReturnType<typeof getDataOwnerGeneration>; pct: number | null } | null = null;
const remoteCache = new Map<string, number | null>();

function normalizePct(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

function remoteCacheKey(
  owner: ReturnType<typeof getDataOwnerGeneration>,
  deviceId: string,
): string {
  return `${owner.dataOwnerId ?? ''}:${owner.generation}:${deviceId}`;
}

function readCached(
  owner: ReturnType<typeof getDataOwnerGeneration>,
  deviceId?: string,
): number | null {
  if (deviceId) {
    return remoteCache.get(remoteCacheKey(owner, deviceId)) ?? null;
  }
  if (cached && cached.owner === owner) return cached.pct;
  return null;
}

function writeRemoteCache(key: string, pct: number | null): void {
  if (!remoteCache.has(key) && remoteCache.size >= MAX_REMOTE_CACHE_ENTRIES) {
    const oldest = remoteCache.keys().next().value;
    if (oldest !== undefined) remoteCache.delete(oldest);
  }
  remoteCache.set(key, pct);
}

function canReadRemoteDevice(
  owner: ReturnType<typeof getDataOwnerGeneration>,
  deviceId: string,
): boolean {
  return Boolean(
    owner.dataOwnerId
    && !parseModelCatalogKey(deviceId)
    && !isScopedPeer(deviceId)
    && !isProviderShareAgentDeviceId(deviceId),
  );
}

function extractRemoteAutoCompactPct(view: unknown): number | null {
  if (!view || typeof view !== 'object') return null;
  const compaction = (view as { compaction?: unknown }).compaction;
  if (!compaction || typeof compaction !== 'object') return null;
  const { pct, isCustomized } = compaction as { pct?: unknown; isCustomized?: unknown };
  if (isCustomized !== true) return null;
  return normalizePct(pct);
}

export function notifyAntigravityAutoCompactPctChanged(pct: number | null): void {
  const normalized = normalizePct(pct);
  cached = { owner: getDataOwnerGeneration(), pct: normalized };
  for (const listener of listeners) {
    listener(normalized);
  }
}

export function resetAntigravityAutoCompactPctCacheForTest(): void {
  cached = null;
  remoteCache.clear();
}

export function useAntigravityAutoCompactPct(
  enabled: boolean,
  refreshKey?: number | string,
  options?: { deviceId?: string; modelId?: string },
): number | null {
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const deviceId = options?.deviceId;
  const modelId = options?.modelId;
  const [pct, setPct] = useState<number | null>(() => (enabled ? readCached(owner, deviceId) : null));

  useEffect(() => {
    if (!enabled) {
      setPct(null);
      return;
    }
    if (deviceId) {
      if (!canReadRemoteDevice(owner, deviceId)) {
        setPct(null);
        return;
      }
      let active = true;
      let revision = 0;
      const cacheKey = remoteCacheKey(owner, deviceId);
      setPct(remoteCache.get(cacheKey) ?? null);
      const refresh = () => {
        const requestRevision = ++revision;
        const invoke = window.electronAPI?.deviceLink?.invoke;
        if (typeof invoke !== 'function') return;
        void invoke(deviceId, 'maker:model-context-limit:get', [{
          agent: 'antigravity',
          providerId: 'antigravity',
          modelId: modelId || 'antigravity',
        }])
          .then((view) => {
            if (!active || revision !== requestRevision || !isDataOwnerGenerationCurrent(owner)) return;
            const normalized = extractRemoteAutoCompactPct(view);
            writeRemoteCache(cacheKey, normalized);
            setPct(normalized);
          })
          .catch(() => {});
      };
      const unsubscribe = subscribeDeviceProviders(deviceId, (event) => {
        if (event.status === 'ready') refresh();
      });
      refresh();
      return () => {
        active = false;
        unsubscribe();
      };
    }
    let active = true;
    setPct(cached && cached.owner === owner ? cached.pct : null);
    const onChanged: Listener = (next) => {
      if (active) setPct(next);
    };
    listeners.add(onChanged);
    const reader = window.electronAPI?.maker?.auth?.getAgyAutoCompactPct;
    if (typeof reader === 'function') {
      void reader()
        .then((value) => {
          if (!active || !isDataOwnerGenerationCurrent(owner)) return;
          const normalized = normalizePct(value);
          cached = { owner, pct: normalized };
          setPct(normalized);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
      listeners.delete(onChanged);
    };
  }, [enabled, refreshKey, deviceId, modelId, owner]);

  return pct;
}
