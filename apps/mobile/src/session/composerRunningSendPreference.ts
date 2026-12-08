import { useEffect, useSyncExternalStore } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

export type ComposerRunningSendPreference = 'queue' | 'steer';

export const COMPOSER_RUNNING_SEND_OPTIONS: readonly ComposerRunningSendPreference[] = ['queue', 'steer'];

const key = 'cindy.mobile.composer.running-send.v1';
let current: ComposerRunningSendPreference = 'queue';
let loaded: Promise<void> | undefined;
let revision = 0;
let writes = Promise.resolve();
const listeners = new Set<() => void>();

function parse(raw: string | null): ComposerRunningSendPreference {
  return raw === 'steer' ? 'steer' : 'queue';
}
function notify() {
  listeners.forEach((listener) => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function load() {
  if (!loaded) {
    const initialRevision = revision;
    loaded = AsyncStorage.getItem(key)
      .then((raw) => {
        if (initialRevision === revision) {
          current = parse(raw);
          notify();
        }
      })
      .catch(() => undefined);
  }
  return loaded;
}

export function saveComposerRunningSendPreference(value: ComposerRunningSendPreference): Promise<void> {
  const next = parse(value);
  revision += 1;
  current = next;
  notify();
  const write = writes
    .catch(() => undefined)
    .then(() => (next === 'queue' ? AsyncStorage.removeItem(key) : AsyncStorage.setItem(key, next)));
  writes = write;
  return write;
}

export function useComposerRunningSendPreference() {
  const preference = useSyncExternalStore(subscribe, () => current, () => 'queue' as const);
  useEffect(() => {
    void load();
  }, []);
  return { preference, setPreference: saveComposerRunningSendPreference };
}
