import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ClaudeRuntimeEventContext } from '@cindy/maker-core';
import { activeOwnerScopeKey, isAppSessionBoundaryPending, onAppSessionInvalidated, ownerScopedUserDataPath } from '../appSessionState.js';
import { createLogger } from '../logger.js';
import { setDiscoveredProviderModels } from './active-catalog.js';
import { readClaudeAccountRecord } from './claude-account-auth.js';
import { mapAnthropicSdkModels, probeClaudeConnectionModels, type ClaudeModelReportSource } from './model-discovery/anthropic.js';
import { isDegenerateModelListShrink } from './model-discovery/modelListShrink.js';
import { runClaudeModelProbe } from './claude-control-scheduler.js';

const log = createLogger('claude-account-models');
const probes = new Map<string, Promise<boolean>>();
const writes = new Map<string, Promise<void>>();
const lastProbe = new Map<string, number>();
const snapshots = new Map<string, { revision: string; raw: unknown[] }>();
onAppSessionInvalidated(() => { lastProbe.clear(); snapshots.clear(); });

const modelsFile = (providerId: string) => ownerScopedUserDataPath('model-discovery', `${providerId}-cli-models.json`);
const snapshotKey = (scopeKey: string, providerId: string) => `${scopeKey}:${providerId}`;
const entryModelIds = (entry: unknown) => mapAnthropicSdkModels([entry]).map(value => value.model.id);
const rawModelIds = (raw: readonly unknown[]) => new Set(mapAnthropicSdkModels(raw).map(value => value.model.id));

function keepUnreported(previous: readonly unknown[], reported: readonly unknown[]): unknown[] {
  const reportedIds = rawModelIds(reported);
  return [...reported, ...previous.filter(entry => !entryModelIds(entry).some(id => reportedIds.has(id)))];
}

function nextModelSnapshot(previous: readonly unknown[] | undefined, reported: unknown[], source: ClaudeModelReportSource) {
  if (!previous?.length) return { raw: reported, shrinkRejected: false };
  if (source === 'session') return { raw: keepUnreported(previous, reported), shrinkRejected: false };
  const shrinkRejected = isDegenerateModelListShrink(rawModelIds(previous).size, rawModelIds(reported).size);
  return { raw: shrinkRejected ? keepUnreported(previous, reported) : reported, shrinkRejected };
}

export function isManagedClaudeEventCurrent(context: ClaudeRuntimeEventContext): boolean {
  if (!context.runtime || context.runtime.scopeKey !== activeOwnerScopeKey() || isAppSessionBoundaryPending()) return false;
  try {
    const record = readClaudeAccountRecord(context.providerId);
    return record?.connected === true && !record.invalidated && record.revision === context.runtime.revision;
  } catch { return false; }
}

export function noteManagedClaudeModels(
  raw: unknown[],
  context: ClaudeRuntimeEventContext,
  source: ClaudeModelReportSource,
): Promise<void> {
  if (!isManagedClaudeEventCurrent(context)) return Promise.resolve();
  if (!mapAnthropicSdkModels(raw).length) return Promise.resolve();
  const { scopeKey, revision } = context.runtime!;
  const key = snapshotKey(scopeKey, context.providerId);
  const stored = snapshots.get(key);
  const previous = stored?.revision === revision ? stored.raw : undefined;
  const next = nextModelSnapshot(previous, raw, source);
  const models = mapAnthropicSdkModels(next.raw).map(value => value.model);
  const before = previous ? rawModelIds(previous) : new Set<string>();
  const after = new Set(models.map(model => model.id));
  snapshots.set(key, { revision, raw: next.raw });
  setDiscoveredProviderModels(context.providerId, 'claude-code', models);
  const added = [...after].filter(id => !before.has(id));
  const removed = [...before].filter(id => !after.has(id));
  if (added.length || removed.length || next.shrinkRejected) {
    log.info('claude connection models updated', {
      providerId: context.providerId, source, reported: rawModelIds(raw).size,
      previous: before.size, next: after.size, added, removed, shrinkRejected: next.shrinkRejected,
    });
  }
  const file = modelsFile(context.providerId);
  const queued = (writes.get(file) ?? Promise.resolve()).catch(() => {}).then(async () => {
    if (!isManagedClaudeEventCurrent(context)) return;
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temp, JSON.stringify({ revision, raw: next.raw }), { mode: 0o600 });
      if (isManagedClaudeEventCurrent(context)) await fs.rename(temp, file);
    } finally { await fs.rm(temp, { force: true }); }
  });
  writes.set(file, queued);
  void queued.catch(() => {}).finally(() => { if (writes.get(file) === queued) writes.delete(file); });
  return queued.catch(() => {});
}

export async function refreshManagedClaudeModels(providerId: string, options?: { force?: boolean }): Promise<boolean> {
  let record;
  try { record = readClaudeAccountRecord(providerId); } catch { return false; }
  if (!record?.connected || record.invalidated) return Promise.resolve(false);
  const scopeKey = activeOwnerScopeKey();
  const context: ClaudeRuntimeEventContext = { providerId, runtime: { scopeKey, revision: record.revision } };
  const key = `${scopeKey}:${providerId}:${record.revision}`;
  const inflight = probes.get(key);
  if (inflight) return inflight;
  if (!options?.force && Date.now() - (lastProbe.get(key) ?? 0) < 180_000) return false;
  lastProbe.set(key, Date.now());
  const promise = (async () => {
    await loadManagedClaudeModels(providerId);
    if (!isManagedClaudeEventCurrent(context)) return false;
    return runClaudeModelProbe(async () => {
      if (!isManagedClaudeEventCurrent(context)) return false;
      let written: Promise<void> = Promise.resolve();
      const applied = await probeClaudeConnectionModels(providerId, raw => { written = noteManagedClaudeModels(raw, context, 'probe'); });
      await written;
      if (!applied) lastProbe.delete(key);
      return applied;
    });
  })().finally(() => { if (probes.get(key) === promise) probes.delete(key); });
  probes.set(key, promise);
  return promise;
}

export async function loadManagedClaudeModels(providerId: string): Promise<void> {
  try {
    const record = readClaudeAccountRecord(providerId);
    if (!record?.connected || record.invalidated) return;
    const scopeKey = activeOwnerScopeKey();
    const context: ClaudeRuntimeEventContext = { providerId, runtime: { scopeKey, revision: record.revision } };
    const file = modelsFile(providerId);
    await writes.get(file)?.catch(() => {});
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > 1_048_576) return;
    const cached = JSON.parse(await fs.readFile(file, 'utf8'));
    if (cached.revision !== record.revision || !Array.isArray(cached.raw) || !isManagedClaudeEventCurrent(context)) return;
    const models = mapAnthropicSdkModels(cached.raw).map(value => value.model);
    if (!models.length) return;
    snapshots.set(snapshotKey(scopeKey, providerId), { revision: record.revision, raw: cached.raw });
    setDiscoveredProviderModels(providerId, 'claude-code', models);
  } catch { }
}
