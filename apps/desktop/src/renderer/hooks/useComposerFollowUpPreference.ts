import { useCallback, useEffect, useState } from 'react';

export type ComposerFollowUpBehavior = 'queue' | 'steer';

export const COMPOSER_FOLLOW_UP_STORAGE_KEY = 'chat.followUpBehavior';
const LEGACY_RUNNING_SEND_STORAGE_KEY = 'chat.runningSendPreference';
export const COMPOSER_FOLLOW_UP_HINT_DISMISSED_STORAGE_KEY = 'chat.followUpHint.dismissed';
export const DEFAULT_COMPOSER_FOLLOW_UP: ComposerFollowUpBehavior = 'queue';

function parseBehavior(raw: string | null): ComposerFollowUpBehavior | null {
  return raw === 'steer' || raw === 'queue' ? raw : null;
}

let memoryValue: ComposerFollowUpBehavior | null = null;
const listeners = new Set<() => void>();

export function getComposerFollowUpBehavior(): ComposerFollowUpBehavior {
  if (memoryValue !== null) return memoryValue;
  try {
    const parsed = parseBehavior(localStorage.getItem(COMPOSER_FOLLOW_UP_STORAGE_KEY));
    const legacy = localStorage.getItem(LEGACY_RUNNING_SEND_STORAGE_KEY);
    const effective = parsed ?? parseBehavior(legacy);
    if (effective) memoryValue = effective;
    if (legacy !== null) {
      if (!parsed && effective === 'steer') {
        localStorage.setItem(COMPOSER_FOLLOW_UP_STORAGE_KEY, effective);
      }
      localStorage.removeItem(LEGACY_RUNNING_SEND_STORAGE_KEY);
    }
  } catch {
  }
  return memoryValue ?? DEFAULT_COMPOSER_FOLLOW_UP;
}

export function useComposerFollowUpPreference(): {
  preference: ComposerFollowUpBehavior;
  isCustomized: boolean;
  setPreference: (next: ComposerFollowUpBehavior) => void;
} {
  const [preference, setState] = useState<ComposerFollowUpBehavior>(getComposerFollowUpBehavior);

  const setPreference = useCallback((next: ComposerFollowUpBehavior) => {
    memoryValue = next;
    setState(next);
    try {
      if (next === DEFAULT_COMPOSER_FOLLOW_UP) {
        localStorage.removeItem(COMPOSER_FOLLOW_UP_STORAGE_KEY);
      } else {
        localStorage.setItem(COMPOSER_FOLLOW_UP_STORAGE_KEY, next);
      }
    } catch {
    }
    listeners.forEach((fn) => fn());
  }, []);

  useEffect(() => {
    const sync = () => setState(getComposerFollowUpBehavior());
    listeners.add(sync);
    const onStorage = (event: StorageEvent) => {
      if (event.key !== COMPOSER_FOLLOW_UP_STORAGE_KEY) return;
      memoryValue = parseBehavior(event.newValue) ?? DEFAULT_COMPOSER_FOLLOW_UP;
      listeners.forEach((fn) => fn());
    };
    window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  return {
    preference,
    isCustomized: preference !== DEFAULT_COMPOSER_FOLLOW_UP,
    setPreference,
  };
}

export function _resetComposerFollowUpPreferenceForTests(): void {
  memoryValue = null;
  listeners.clear();
}
