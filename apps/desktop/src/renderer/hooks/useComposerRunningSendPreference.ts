import { useCallback, useEffect, useState } from 'react';

export type ComposerRunningSendPreference = 'queue' | 'steer';

export const COMPOSER_RUNNING_SEND_STORAGE_KEY = 'chat.runningSendPreference';
export const DEFAULT_COMPOSER_RUNNING_SEND: ComposerRunningSendPreference = 'queue';

function parsePreference(raw: string | null): ComposerRunningSendPreference | null {
  return raw === 'steer' ? raw : null;
}

let memoryValue: ComposerRunningSendPreference | null = null;

const listeners = new Set<() => void>();

export function getComposerRunningSendPreference(): ComposerRunningSendPreference {
  if (memoryValue !== null) return memoryValue;
  try {
    const parsed = parsePreference(localStorage.getItem(COMPOSER_RUNNING_SEND_STORAGE_KEY));
    if (parsed) return (memoryValue = parsed);
  } catch {
  }
  return DEFAULT_COMPOSER_RUNNING_SEND;
}

export function useComposerRunningSendPreference(): {
  preference: ComposerRunningSendPreference;
  isCustomized: boolean;
  setPreference: (next: ComposerRunningSendPreference) => void;
} {
  const [preference, setState] = useState<ComposerRunningSendPreference>(
    getComposerRunningSendPreference,
  );

  const setPreference = useCallback((next: ComposerRunningSendPreference) => {
    memoryValue = next;
    setState(next);
    try {
      if (next === DEFAULT_COMPOSER_RUNNING_SEND) {
        localStorage.removeItem(COMPOSER_RUNNING_SEND_STORAGE_KEY);
      } else {
        localStorage.setItem(COMPOSER_RUNNING_SEND_STORAGE_KEY, next);
      }
    } catch {
    }
    listeners.forEach((fn) => fn());
  }, []);

  useEffect(() => {
    const sync = () => setState(getComposerRunningSendPreference());
    listeners.add(sync);
    const onStorage = (event: StorageEvent) => {
      if (event.key !== COMPOSER_RUNNING_SEND_STORAGE_KEY) return;
      memoryValue = parsePreference(event.newValue) ?? DEFAULT_COMPOSER_RUNNING_SEND;
      sync();
    };
    window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  return {
    preference,
    isCustomized: preference !== DEFAULT_COMPOSER_RUNNING_SEND,
    setPreference,
  };
}
