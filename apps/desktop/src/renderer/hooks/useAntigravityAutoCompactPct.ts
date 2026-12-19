import { useEffect, useState } from 'react';
import { getDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';

export const AGY_AUTO_COMPACT_PRESETS = [60, 70, 80, 90, 95] as const;

type Listener = (pct: number | null) => void;

const listeners = new Set<Listener>();
let cached: { owner: ReturnType<typeof getDataOwnerGeneration>; pct: number | null } | null = null;

function readCached(): number | null {
  const owner = getDataOwnerGeneration();
  if (cached && cached.owner === owner) return cached.pct;
  return null;
}

export function notifyAntigravityAutoCompactPctChanged(pct: number | null): void {
  const normalized = typeof pct === 'number' && Number.isInteger(pct) && pct > 0 ? pct : null;
  cached = { owner: getDataOwnerGeneration(), pct: normalized };
  for (const listener of listeners) {
    listener(normalized);
  }
}

export function resetAntigravityAutoCompactPctCacheForTest(): void {
  cached = null;
}

export function useAntigravityAutoCompactPct(
  enabled: boolean,
  refreshKey?: number | string,
): number | null {
  const [pct, setPct] = useState<number | null>(() => (enabled ? readCached() : null));

  useEffect(() => {
    if (!enabled) {
      setPct(null);
      return;
    }
    let active = true;
    const owner = getDataOwnerGeneration();
    setPct(cached && cached.owner === owner ? cached.pct : null);
    const onChanged: Listener = (next) => {
      if (active) setPct(next);
    };
    listeners.add(onChanged);
    const reader = window.electronAPI?.maker?.auth?.getAgyAutoCompactPct;
    if (typeof reader === 'function') {
      void reader()
        .then((value) => {
          if (!active || getDataOwnerGeneration() !== owner) return;
          const normalized = typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
          cached = { owner, pct: normalized };
          setPct(normalized);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
      listeners.delete(onChanged);
    };
  }, [enabled, refreshKey]);

  return pct;
}
