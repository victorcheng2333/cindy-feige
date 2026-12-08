import { useCallback, useMemo, useSyncExternalStore } from 'react';

import type { HarnessPreferencesView } from '../../shared/harnessPreferences';

interface HarnessPreferenceApi {
  getHarnessPreferences: () => Promise<HarnessPreferencesView>;
  setHarnessEnabled: (kind: string, enabled: boolean) => Promise<HarnessPreferencesView>;
  onAgentsChanged: (cb: () => void) => () => void;
}

function getApi(): HarnessPreferenceApi | null {
  const maker = (window as unknown as { electronAPI?: { maker?: Partial<HarnessPreferenceApi> } }).electronAPI?.maker;
  return maker?.getHarnessPreferences && maker.setHarnessEnabled && maker.onAgentsChanged
    ? maker as HarnessPreferenceApi
    : null;
}

let snapshot: HarnessPreferencesView | null = null;
const listeners = new Set<() => void>();
let pushInstalled = false;
let sequence = 0;

function publish(next: HarnessPreferencesView, seq: number): void {
  if (seq !== sequence) return;
  snapshot = next;
  for (const listener of listeners) listener();
}

function refresh(): void {
  const api = getApi();
  if (!api) return;
  const seq = ++sequence;
  api.getHarnessPreferences().then((next) => publish(next, seq), () => undefined);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!pushInstalled) {
    const api = getApi();
    if (api) {
      pushInstalled = true;
      api.onAgentsChanged(refresh);
    }
  }
  if (!snapshot) refresh();
  return () => {
    listeners.delete(listener);
  };
}

const getSnapshot = () => snapshot;

const NO_DISABLED: ReadonlySet<string> = new Set();

export function useLocalDisabledHarnesses(): ReadonlySet<string> {
  const view = useSyncExternalStore(subscribe, getSnapshot);
  return useMemo(() => {
    if (!view) return NO_DISABLED;
    const disabled = view.harnesses.filter((item) => !item.enabled).map((item) => item.kind);
    return disabled.length > 0 ? new Set(disabled) : NO_DISABLED;
  }, [view]);
}

export interface HarnessPreferenceState {
  loaded: boolean;
  enabled: boolean;
  isLastEnabled: boolean;
  setEnabled: (enabled: boolean) => Promise<void>;
}

export function useHarnessPreference(kind: string): HarnessPreferenceState {
  const view = useSyncExternalStore(subscribe, getSnapshot);
  const entry = view?.harnesses.find((item) => item.kind === kind);
  const enabledRegistered = view?.harnesses.filter((item) => item.registered && item.enabled).length ?? 0;
  const setEnabled = useCallback(async (enabled: boolean) => {
    const api = getApi();
    if (!api) throw new Error('Harness preferences unavailable');
    const seq = ++sequence;
    try {
      publish(await api.setHarnessEnabled(kind, enabled), seq);
    } catch (error) {
      refresh();
      throw error;
    }
  }, [kind]);
  return {
    loaded: view != null,
    enabled: entry?.enabled ?? true,
    isLastEnabled: !!entry?.enabled && !!entry.registered && enabledRegistered <= 1,
    setEnabled,
  };
}
