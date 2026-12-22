import path from 'node:path';

import { getUserDataDir } from '../userDataPath.js';
import { desktopMakerLogger } from './logger-adapter.js';
import {
  createOverrideSettingsFile,
  type OverrideSettingsState,
} from './override-settings-file.js';

const log = desktopMakerLogger.child('harness-preferences-store');

export interface HarnessPreferences {
  disabled: string[];
}

const HARNESS_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_DISABLED = 32;
const DEFAULTS: HarnessPreferences = { disabled: [] };

export type HarnessPreferenceErrorCode = 'LAST_HARNESS' | 'INVALID_HARNESS';

export class HarnessPreferenceError extends Error {
  constructor(readonly code: HarnessPreferenceErrorCode, message: string) {
    super(message);
    this.name = 'HarnessPreferenceError';
  }
}

function normalize(raw: unknown): HarnessPreferences {
  const record = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const list = Array.isArray(record.disabled) ? record.disabled : [];
  const disabled = [...new Set(list.filter((id): id is string => typeof id === 'string' && HARNESS_ID.test(id)))]
    .slice(0, MAX_DISABLED);
  return { disabled };
}

const store = createOverrideSettingsFile<HarnessPreferences>({
  filePath: () => path.join(getUserDataDir(), 'harness-preferences.json'),
  defaults: DEFAULTS,
  normalize,
  log,
  label: 'harness preferences',
  maxBytes: 16 * 1024,
});

const listeners = new Set<() => void>();

let registeredHarnessSource: () => readonly string[] = () => [];

export function setRegisteredHarnessSource(source: () => readonly string[]): void {
  registeredHarnessSource = source;
}

export function listRegisteredHarnesses(): readonly string[] {
  return registeredHarnessSource();
}

export function readDisabledHarnesses(): ReadonlySet<string> {
  try {
    store.invalidateIfChanged();
    return new Set(store.read().disabled);
  } catch (error) {
    log.warn('harness preferences unavailable; treating all harnesses as enabled', {
      error: error instanceof Error ? error.message : String(error),
    });
    return new Set();
  }
}

export function readHarnessPreferencesState(): OverrideSettingsState<HarnessPreferences> {
  store.invalidateIfChanged();
  return store.readState();
}

export function selectableHarnesses<T extends string>(
  registered: readonly T[],
  disabled: ReadonlySet<string> = readDisabledHarnesses(),
): T[] {
  const kept = registered.filter((kind) => !disabled.has(kind));
  return kept.length > 0 ? kept : [...registered];
}

export function nextDisabledHarnesses(
  current: readonly string[],
  kind: string,
  enabled: boolean,
  registered: readonly string[],
): string[] {
  if (!HARNESS_ID.test(kind)) throw new HarnessPreferenceError('INVALID_HARNESS', `Unknown harness: ${kind}`);
  const next = enabled ? current.filter((id) => id !== kind) : [...new Set([...current, kind])];
  assertKeepsOneSelectable(next, registered);
  return next.slice(0, MAX_DISABLED);
}

function assertKeepsOneSelectable(disabled: readonly string[], registered: readonly string[]): void {
  const off = new Set(disabled);
  if (registered.length > 0 && registered.every((kind) => off.has(kind))) {
    throw new HarnessPreferenceError('LAST_HARNESS', 'At least one harness must stay enabled');
  }
}

export async function setHarnessEnabled(
  kind: string,
  enabled: boolean,
  registered: readonly string[],
): Promise<HarnessPreferences> {
  const before = store.read().disabled;
  const value = await store.updateAtomic((state) => ({
    disabled: nextDisabledHarnesses(state.value.disabled, kind, enabled, registered),
  }));
  log.info('harness preference written', { kind, enabled });
  notifyIfChanged(before, value.disabled);
  return value;
}

export async function writeDisabledHarnesses(
  disabled: readonly string[],
  registered: readonly string[],
): Promise<HarnessPreferences> {
  const normalized = normalize({ disabled }).disabled;
  if (normalized.length !== new Set(disabled).size) {
    throw new HarnessPreferenceError('INVALID_HARNESS', 'Harness ids must be lowercase letters, digits or hyphens');
  }
  assertKeepsOneSelectable(normalized, registered);
  const before = store.read().disabled;
  const value = await store.updateAtomic(() => ({ disabled: normalized }));
  log.info('harness preferences written', { disabled: value.disabled });
  notifyIfChanged(before, value.disabled);
  return value;
}

export async function resetHarnessPreferences(): Promise<HarnessPreferences> {
  const before = store.read().disabled;
  const value = await store.resetAtomic();
  notifyIfChanged(before, value.disabled);
  return value;
}

export function onHarnessPreferencesChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notifyIfChanged(before: readonly string[], after: readonly string[]): void {
  const a = new Set(before);
  if (a.size === after.length && after.every((id) => a.has(id))) return;
  for (const listener of listeners) {
    try {
      listener();
    } catch (error) {
      log.warn('harness preference listener failed', { error: error instanceof Error ? error.message : String(error) });
    }
  }
}

export const __testing = { normalize };
