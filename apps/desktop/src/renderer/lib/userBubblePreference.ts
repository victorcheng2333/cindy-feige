import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  parseUserBubblePreference,
  resolveUserBubbleColors,
  userBubbleChipColors,
  type UserBubblePreference,
} from '@cindy/maker-shared';

import { useIsDarkMode } from '@/components/markdown/useIsDarkMode';
import { themeService } from '@/themes/theme-service';

export const USER_BUBBLE_STORAGE_KEY = 'cindy.desktop.user-bubble.v1';
const DEFAULT_PREFERENCE: UserBubblePreference = 'default';
const TEXT_ROLE_IDS = [
  'text-primary',
  'text-secondary-mid',
  'text-tertiary',
] as const;

function parsePreference(raw: string | null): UserBubblePreference | null {
  if (raw == null) return null;
  const parsed = parseUserBubblePreference(raw);
  return parsed === 'default' && raw !== 'default' ? null : parsed;
}

function clearDefaultOverride(): void {
  try {
    localStorage.removeItem(USER_BUBBLE_STORAGE_KEY);
  } catch {
  }
}

let memoryValue: UserBubblePreference | null = null;

export function getUserBubblePreference(): UserBubblePreference {
  if (memoryValue !== null) return memoryValue;
  try {
    const parsed = parsePreference(localStorage.getItem(USER_BUBBLE_STORAGE_KEY));
    if (parsed === DEFAULT_PREFERENCE) {
      clearDefaultOverride();
      return (memoryValue = DEFAULT_PREFERENCE);
    }
    if (parsed) return (memoryValue = parsed);
  } catch {
  }
  return DEFAULT_PREFERENCE;
}

const listeners = new Set<() => void>();
let storageSubscribed = false;

function notifyListeners(): void {
  listeners.forEach((fn) => fn());
}

function onStorage(e: StorageEvent): void {
  if (e.key !== USER_BUBBLE_STORAGE_KEY) return;
  const parsed = parsePreference(e.newValue);
  if (parsed === DEFAULT_PREFERENCE) clearDefaultOverride();
  memoryValue = parsed ?? DEFAULT_PREFERENCE;
  notifyListeners();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!storageSubscribed) {
    window.addEventListener('storage', onStorage);
    storageSubscribed = true;
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && storageSubscribed) {
      window.removeEventListener('storage', onStorage);
      storageSubscribed = false;
    }
  };
}

function toHexChannel(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0');
}

export function cssColorToHex(value: string, backdrop: number): string | null {
  const raw = value.trim();
  if (/^#[\da-f]{6}$/i.test(raw)) return raw.toLowerCase();
  if (/^#[\da-f]{3}$/i.test(raw)) {
    const [r, g, b] = raw.slice(1);
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  const rgba = raw.match(
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i,
  );
  if (!rgba) return null;
  const alpha = rgba[4] === undefined ? 1 : Number(rgba[4]);
  const mix = (channel: string) => Number(channel) * alpha + backdrop * (1 - alpha);
  return `#${toHexChannel(mix(rgba[1]))}${toHexChannel(mix(rgba[2]))}${toHexChannel(mix(rgba[3]))}`;
}

function themeTextRoles(dark: boolean): string[] {
  const backdrop = dark ? 27 : 255;
  return TEXT_ROLE_IDS.flatMap((id) => {
    const value = themeService.getColor(id);
    return typeof value === 'string' ? cssColorToHex(value, backdrop) ?? [] : [];
  });
}

export function resolveDesktopUserBubbleColors(
  preference: UserBubblePreference,
  dark: boolean,
) {
  return resolveUserBubbleColors(
    preference,
    dark ? 'dark' : 'light',
    themeTextRoles(dark),
  );
}

export function userBubbleSurfaceStyle(
  colors: { background: string; border: string } | null,
): CSSProperties | undefined {
  if (!colors) return undefined;
  const chip = userBubbleChipColors(colors);
  return {
    '--msg-user-bg': colors.background,
    '--msg-user-border': colors.border,
    '--user-bubble-chip-bg': chip.background,
    '--user-bubble-chip-hover': chip.pressed,
    '--user-bubble-chip-border': chip.border,
  } as CSSProperties;
}

export function useUserBubbleAppearance() {
  const dark = useIsDarkMode();
  const [preference, setState] = useState<UserBubblePreference>(getUserBubblePreference);
  const [themeEpoch, setThemeEpoch] = useState(0);

  const setPreference = useCallback((next: UserBubblePreference) => {
    const parsed = parseUserBubblePreference(next);
    memoryValue = parsed;
    setState(parsed);
    try {
      if (parsed === DEFAULT_PREFERENCE) localStorage.removeItem(USER_BUBBLE_STORAGE_KEY);
      else localStorage.setItem(USER_BUBBLE_STORAGE_KEY, parsed);
    } catch {
    }
    notifyListeners();
  }, []);

  useEffect(() => subscribe(() => setState(getUserBubblePreference())), []);
  useEffect(() => themeService.onDidChangeTheme(() => setThemeEpoch((n) => n + 1)), []);

  const colors = useMemo(
    () => resolveDesktopUserBubbleColors(preference, dark),
    [dark, preference, themeEpoch],
  );

  return {
    preference,
    isCustomized: preference !== DEFAULT_PREFERENCE,
    setPreference,
    colors,
    dark,
  };
}

export function _resetUserBubblePreferenceForTests(): void {
  memoryValue = null;
  listeners.clear();
  if (storageSubscribed) {
    window.removeEventListener('storage', onStorage);
    storageSubscribed = false;
  }
}
