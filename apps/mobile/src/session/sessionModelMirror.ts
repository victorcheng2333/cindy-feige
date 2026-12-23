import { useSyncExternalStore } from 'react';

import type { AgentKind } from '@cindy/model-providers/types';

import type { MobileModelMemoryAccessors } from './draftModelMemory';

interface Slot {
  effortByModel: Record<string, string>;
  fastByModel: Record<string, boolean | 'ultrafast'>;
  effortChangedAt: Record<string, number>;
  fastChangedAt: Record<string, number>;
  effortPending: Record<string, boolean>;
  fastPending: Record<string, boolean>;
}

const MAX_MIRRORED_SESSIONS = 128;
const store = new Map<string, Map<string, Slot>>();
const snapshots = new Set<string>();

export function hasSessionModelSnapshot(sessionId: string): boolean {
  return snapshots.has(sessionId);
}

const listeners = new Set<() => void>();
let version = 0;
let writeSerial = 0;
function emit(): void {
  version++;
  for (const l of listeners) l();
}
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function getVersion(): number {
  return version;
}
export function useSessionModelMirrorVersion(): number {
  return useSyncExternalStore(subscribe, getVersion, getVersion);
}

function slotKey(agent: AgentKind, providerId: string): string {
  return `${agent}:${providerId}`;
}

function sessionSlots(sessionId: string, create: boolean) {
  let bySlot = store.get(sessionId);
  if (!bySlot) {
    if (!create) return undefined;
    bySlot = new Map();
    store.set(sessionId, bySlot);
    while (store.size > MAX_MIRRORED_SESSIONS) {
      const oldest = store.keys().next().value;
      if (oldest === undefined) break;
      store.delete(oldest);
      snapshots.delete(oldest);
    }
  } else if (create) {
    store.delete(sessionId);
    store.set(sessionId, bySlot);
  }
  return bySlot;
}

function getSlot(sessionId: string, agent: AgentKind, providerId: string, create: boolean): Slot | undefined {
  const bySlot = sessionSlots(sessionId, create);
  if (!bySlot) return undefined;
  const k = slotKey(agent, providerId);
  let slot = bySlot.get(k);
  if (!slot && create) {
    slot = { effortByModel: {}, fastByModel: {}, effortChangedAt: {}, fastChangedAt: {}, effortPending: {}, fastPending: {} };
    bySlot.set(k, slot);
  }
  return slot;
}

function setMirrorEffort(sessionId: string, agent: AgentKind, providerId: string, model: string, effort: string, pending = false): void {
  if (!sessionId || !providerId || !model || !effort) return;
  const slot = getSlot(sessionId, agent, '*', true)!;
  slot.effortChangedAt[model] = ++writeSerial;
  slot.effortPending[model] = pending;
  if (slot.effortByModel[model] === effort) return;
  slot.effortByModel[model] = effort;
  emit();
}

function setMirrorFast(sessionId: string, agent: AgentKind, providerId: string, model: string, enabled: boolean | 'ultrafast', pending = false): void {
  if (!sessionId || !providerId || !model) return;
  const slot = getSlot(sessionId, agent, '*', true)!;
  slot.fastChangedAt[model] = ++writeSerial;
  slot.fastPending[model] = pending;
  if (slot.fastByModel[model] === enabled) return;
  slot.fastByModel[model] = enabled;
  emit();
}

export function applySessionModelPrefPush(payload: unknown): void {
  if (!payload || typeof payload !== 'object') return;
  const p = payload as {
    sessionId?: unknown;
    agent?: unknown;
    providerId?: unknown;
    model?: unknown;
    effort?: unknown;
    fast?: unknown;
  };
  if (typeof p.sessionId !== 'string' || !p.sessionId) return;
  if (p.agent !== 'claude-code' && p.agent !== 'codex' && p.agent !== 'pi' &&
      p.agent !== 'antigravity') return;
  if (typeof p.providerId !== 'string' || !p.providerId) return;
  if (typeof p.model !== 'string' || !p.model) return;
  if (typeof p.effort === 'string' && p.effort.length > 0) {
    setMirrorEffort(p.sessionId, p.agent, p.providerId, p.model, p.effort);
  }
  if ((typeof p.fast === 'boolean' || p.fast === 'ultrafast')) {
    setMirrorFast(p.sessionId, p.agent, p.providerId, p.model, p.fast);
  }
}

export function clearSessionMirror(sessionId: string): void {
  snapshots.delete(sessionId);
  if (store.delete(sessionId)) emit();
}

export function makeSessionMirrorAccessors(
  sessionId: string,
  onWrite: (
    agent: AgentKind,
    providerId: string,
    model: string,
    patch: { effort?: string; fast?: boolean | 'ultrafast' },
  ) => void,
) {
  const clear = (agent: AgentKind, providerId: string, model: string, field: 'effort' | 'fast') => {
    for (const id of new Set(['*', providerId])) {
      const slot = getSlot(sessionId, agent, id, true)!;
      delete slot[field === 'effort' ? 'effortByModel' : 'fastByModel'][model];
      slot[field === 'effort' ? 'effortChangedAt' : 'fastChangedAt'][model] = ++writeSerial;
      delete slot[field === 'effort' ? 'effortPending' : 'fastPending'][model];
    }
    emit();
  };
  const accessors: MobileModelMemoryAccessors = {
    clearEffort(agent, provider, model) {
      if (agent !== 'acp') clear(agent, provider, model, 'effort');
    },
    clearFast(agent, provider, model) {
      if (agent !== 'acp') clear(agent, provider, model, 'fast');
    },
    getEffort: (agent, providerId, model) =>
      agent === 'acp' ? undefined : getSlot(sessionId, agent, '*', false)?.effortByModel[model]
        ?? getSlot(sessionId, agent, providerId, false)?.effortByModel[model],
    getFast: (agent, providerId, model) =>
      agent === 'acp' ? undefined : getSlot(sessionId, agent, '*', false)?.fastByModel[model]
        ?? getSlot(sessionId, agent, providerId, false)?.fastByModel[model],
    setEffort: (agent, providerId, model, effort) => {
      if (agent === 'acp') return;
      setMirrorEffort(sessionId, agent, providerId, model, effort, true);
      onWrite(agent, providerId, model, { effort });
    },
    setFast: (agent, providerId, model, enabled) => {
      if (agent === 'acp') return;
      setMirrorFast(sessionId, agent, providerId, model, enabled, true);
      onWrite(agent, providerId, model, { fast: enabled });
    },
  };
  return accessors;
}

export function __resetForTest(): void {
  store.clear();
  snapshots.clear();
  version = 0;
  writeSerial = 0;
}

export function refreshSessionModelMirror(
  sessionId: string,
  readDefaults: () => Promise<unknown>,
): () => void {
  let cancelled = false;
  const started = writeSerial;
  void readDefaults().then(defaults => {
    if (cancelled || !record(defaults) || !record(defaults.providerModelMemory)) return;
    const snapshot = defaults.providerModelMemory;
    const slots = sessionSlots(sessionId, true)!;
    const firstSnapshot = !snapshots.has(sessionId);
    snapshots.add(sessionId);
    const keys = new Set([...Object.keys(snapshot), ...slots.keys()]);
    let changed = firstSnapshot;
    for (const key of keys) {
      const split = key.indexOf(':');
      const agent = key.slice(0, split);
      const provider = key.slice(split + 1);
      if (!provider || !['claude-code', 'codex', 'pi', 'antigravity'].includes(agent)) continue;
      const raw = Object.hasOwn(snapshot, key) && record(snapshot[key]) ? snapshot[key] : {};
      const slot = getSlot(sessionId, agent as AgentKind, provider, true)!;
      for (const field of ['effortByModel', 'fastByModel'] as const) {
        const incoming = record(raw[field]) ? raw[field] : {};
        const current: Record<string, string | boolean> = slot[field];
        const revisions = field === 'effortByModel' ? slot.effortChangedAt : slot.fastChangedAt;
        const pending = field === 'effortByModel' ? slot.effortPending : slot.fastPending;
        for (const model of new Set([...Object.keys(current), ...Object.keys(incoming)])) {
          if ((revisions[model] ?? 0) > started) continue;
          const value = Object.hasOwn(incoming, model) ? incoming[model] : undefined;
          if (pending[model] && current[model] !== value) continue;
          delete pending[model];
          const valid = field === 'effortByModel'
            ? typeof value === 'string' && value.length > 0
            : typeof value === 'boolean' || value === 'ultrafast';
          if (valid && current[model] !== value) {
            current[model] = value as string | boolean;
            changed = true;
          } else if (!valid && Object.hasOwn(current, model)) {
            delete current[model];
            changed = true;
          }
        }
      }
    }
    if (changed) emit();
  }).catch(() => undefined);
  return () => { cancelled = true; };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
