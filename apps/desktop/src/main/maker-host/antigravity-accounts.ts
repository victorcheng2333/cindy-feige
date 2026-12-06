/**
 * Google accounts of the built-in Agy, in the engine account pool (2026-12-06; see
 * plugin-engine-accounts/builtinEngines.ts). The pool's original login (`default`) is agy's own
 * sign-in (the keychain); each added account lives in a Cindy-owned account folder of the pool. The
 * pool picks a task's account, keeps it there, moves a task off an account that is used up or signed
 * out, and lets an account be taken out as its own source (`antigravity-<8 chars>`), with the same
 * rules as the Claude Code, Codex and plugin engine pools.
 *
 * An added account signs in with agy's file token storage inside its folder, never the keychain.
 * Cindy only notes which files agy wrote during the sign-in and links them into each task's own Agy
 * folder (see `linkAgyAccountStore`). Sign-in is refused unless a fresh folder first proves signed
 * out, so the file storage really is apart from the keychain, and the account is kept only after a
 * task-like folder proves signed in with those links. The same Google account is never added twice.
 *
 * The account email is presentation data from agy's own run log. It is stored in the account list
 * for display and never logged. Releases before the pool made each added account its own source;
 * those accounts move into the pool once, and their tasks keep their account.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  AGY_APP_DATA_DIR_NAME,
  AGY_FILE_TOKEN_STORAGE_ENV,
  changedAgyStoreFiles,
  clearAgyAccountStore,
  isAgyStoreFileName,
  linkAgyAccountStore,
  probeAgySignedIn,
  probeAntigravityCatalog,
  pruneAgyCliLogs,
  readAgyRunEmail,
  runAntigravityAccountCommand,
  snapshotAgyStoreFiles,
  type Capabilities,
} from '@cindy/maker-core';
import { isAgyAccountProviderId } from '@cindy/maker-shared';
import type { Provider, ProviderModelDiscoveryFailure } from '@cindy/model-providers';
import { parseGhostHarnessUsage, type GhostHarnessAccountStatus, type GhostHarnessUsage } from '@cindy/plugin-protocol';
import { getActiveAppSession, ownerScopedUserDataPath } from '../appSessionState.js';
import type { PluginHarness } from '../cindy-brain/pluginHarnesses.js';
import { registerBuiltinAccountEngine, type BuiltinEngineLoginResult } from '../plugin-engine-accounts/builtinEngines.js';
import { BUILTIN_AGY_ENGINE_KEY, parseAccountEngineProviderId, pluginEngineProviderId } from '../plugin-engine-accounts/ids.js';
import { derivedPluginEngineAccountId, ensurePluginEngineAccountDir, pluginEngineAccountDir } from '../plugin-engine-accounts/paths.js';
import { listPluginEngineSeparateProviders, readPluginEngineTaskAccount } from '../plugin-engine-accounts/runtime.js';
import {
  DEFAULT_PLUGIN_ENGINE_ACCOUNT,
  effectivePluginEnginePool,
  updatePluginEnginePool,
  type PluginEnginePoolConfig,
} from '../plugin-engine-accounts/store.js';
import { atomicWriteFileSync, readAtomicFileSync } from '../utils/atomicWriteFile.js';
import { DEFAULT_ROUTE_STRATEGY } from '../../shared/routeStrategy.js';
import { matchAntigravityQuotaGroup } from '../../shared/antigravityQuota.js';
import { parseAntigravityQuota, supportsAntigravityQuota, type AntigravityQuotaSnapshot } from './antigravity-quota.js';
import type { AntigravitySubscriptionUsageRead } from '../../shared/antigravityQuota.js';
import { desktopMakerLogger } from './logger-adapter.js';

const exec = promisify(execFile);
const log = desktopMakerLogger.child('agy-accounts');

const AGY_GHOST_ID = '_builtin';
const AGY_HARNESS_ID = 'antigravity';
const AGY_SIGN_IN_METHOD = 'google';

/** What the built-in Agy host shares with its accounts (proxy, credits, CLI, its own sign-in). */
export interface AgyAccountsHost {
  binary(): string | undefined;
  /** Agy's environment with Cindy's proxy, before the file token storage switch. */
  env(): NodeJS.ProcessEnv;
  clientVersion(): string | undefined;
  cliVersion(binary: string): Promise<string | null>;
  useG1Credits(): boolean;
  enrich(capabilities: Capabilities): { capabilities: Capabilities; runtimeVerifiedContextModels: ReadonlySet<string> };
  classifyFailure(error: unknown): ProviderModelDiscoveryFailure['kind'];
  /** The Google account of agy's own sign-in (the pool's original login), when known. */
  ownEmail(): string | undefined;
  ownTier(): string | undefined;
  /** Models of agy's own sign-in. */
  ownModels(): Capabilities | undefined;
  /** Reads (and refreshes when stale) agy's own sign-in; true when it has models. */
  readOwnConnection(): Promise<boolean>;
  ownFailure(): ProviderModelDiscoveryFailure | null;
  readOwnQuota(force: boolean): Promise<AntigravityQuotaSnapshot | null>;
  invalidateOwnQuota(): void;
  /** agy's own browser sign-in (the keychain); true when signed in afterwards. */
  signInOwn(signal: AbortSignal): Promise<boolean>;
  onChanged(): void;
}

let host: AgyAccountsHost | undefined;
let unregisterEngine: (() => void) | undefined;

export function configureAgyAccounts(next: AgyAccountsHost): void {
  host = next;
  unregisterEngine?.();
  unregisterEngine = registerBuiltinAccountEngine({
    key: BUILTIN_AGY_ENGINE_KEY,
    describe: describeAgyEngine,
    prepare: migrateEarlierAccounts,
    readStatus: readAgyAccountStatus,
    readUsage: async (dir, options) => {
      const usage = await readAgyAccountPoolUsage(dir, options?.force === true);
      if (usage) options?.onProbeResult?.(usage);
      return usage;
    },
    invalidateUsage: (dir) => {
      const id = dir === undefined ? undefined : accountIdOfDir(dir);
      if (dir === undefined) host?.invalidateOwnQuota();
      else if (id) invalidateQuota(id);
    },
    login: loginAgyAccount,
    cancelLogin: async () => { activeSignIn?.abort(); },
    removed: async (dirs) => {
      for (const dir of dirs) {
        const id = accountIdOfDir(dir);
        if (!id) continue;
        updateAccounts(current => ({ ...current, accounts: current.accounts.filter(entry => entry.id !== id) }));
        discoveries.delete(id);
        discoveryRuns.delete(id);
        quotas.delete(id);
        quotaRuns.delete(id);
        await rm(dir, { recursive: true, force: true }).catch(() => {});
      }
      host?.onChanged();
    },
    legacyAccount: (suffix) => {
      const id = readAccountsFile().accounts.find(account => account.legacySuffix === suffix)?.id;
      return id && effectivePluginEnginePool(BUILTIN_AGY_ENGINE_KEY).accounts.some(account => account.id === id) ? id : undefined;
    },
  });
}

function describeAgyEngine(): PluginHarness | undefined {
  if (!host?.binary()) return undefined;
  return {
    key: BUILTIN_AGY_ENGINE_KEY,
    ghostId: AGY_GHOST_ID,
    harnessId: AGY_HARNESS_ID,
    name: 'Agy',
    protocol: 'acp',
    availability: { state: 'available' },
    reportsUsage: true,
    accounts: { methods: [{ id: AGY_SIGN_IN_METHOD, label: 'Google', kind: 'browser' }] },
  };
}

// ── Account records ───────────────────────────────────────────────────────────

interface AgyAccountRecord {
  /** The pool account id (`cindy-<owner>-<uuid>`). */
  id: string;
  email?: string;
  /** Files agy wrote for this account's sign-in (names only). */
  storeFiles: string[];
  /** The sign-in only opened with the account folder's installation id linked too. */
  bindInstallation?: boolean;
  addedAt: number;
  /** The source this account was before the pool (`antigravity-<suffix>`): its tasks keep it. */
  legacySuffix?: string;
}

/** An account of a release before the pool: its own source and folder. */
interface EarlierAccountRecord extends Omit<AgyAccountRecord, 'legacySuffix'> {
  id: `antigravity-${string}`;
}

interface AgyAccountsFile {
  version: 2;
  accounts: AgyAccountRecord[];
  earlier: EarlierAccountRecord[];
  /** Every sign-in file name any account used; removed from tasks on agy's own sign-in. */
  knownStoreFiles: string[];
}

const MAX_ACCOUNTS = 20;
const MAX_EMAIL = 254;
const POOL_ACCOUNT_ID = /^cindy-[a-f0-9]{12}-[a-f0-9-]{36}$/;

function accountsFilePath(): string {
  return ownerScopedUserDataPath('antigravity', 'accounts.json');
}

/** The pool account's folder (the agy `--gemini_dir` holding its sign-in). */
export function agyAccountDir(id: string): string {
  return pluginEngineAccountDir(AGY_GHOST_ID, AGY_HARNESS_ID, id);
}

function accountIdOfDir(dir: string): string | undefined {
  const id = path.basename(dir);
  try {
    return agyAccountDir(id) === dir ? id : undefined;
  } catch {
    return undefined;
  }
}

function cleanEmail(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= MAX_EMAIL && /^[^\s@]+@[^\s@]+$/.test(value) ? value : undefined;
}

function cleanNames(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter(isAgyStoreFileName))].sort() : [];
}

function parseAccountsFile(raw: string | null): AgyAccountsFile {
  const empty: AgyAccountsFile = { version: 2, accounts: [], earlier: [], knownStoreFiles: [] };
  if (!raw) return empty;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return empty; }
  if (!parsed || typeof parsed !== 'object') return empty;
  const record = parsed as { accounts?: unknown; knownStoreFiles?: unknown };
  const seen = new Set<string>();
  const accounts: AgyAccountRecord[] = [];
  const earlier: EarlierAccountRecord[] = [];
  for (const entry of Array.isArray(record.accounts) ? record.accounts : []) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const id = item.id;
    const pooled = typeof id === 'string' && POOL_ACCOUNT_ID.test(id);
    if (typeof id !== 'string' || (!pooled && !isAgyAccountProviderId(id)) || seen.has(id)) continue;
    const storeFiles = cleanNames(item.storeFiles);
    if (!storeFiles.length) continue;
    seen.add(id);
    const email = cleanEmail(item.email);
    const base = {
      ...(email ? { email } : {}),
      storeFiles,
      ...(item.bindInstallation === true ? { bindInstallation: true } : {}),
      addedAt: typeof item.addedAt === 'number' && Number.isFinite(item.addedAt) ? item.addedAt : 0,
    };
    if (pooled) {
      const suffix = typeof item.legacySuffix === 'string' && /^[a-z0-9]{8}$/.test(item.legacySuffix) ? item.legacySuffix : undefined;
      accounts.push({ id, ...base, ...(suffix ? { legacySuffix: suffix } : {}) });
    } else {
      earlier.push({ id: id as EarlierAccountRecord['id'], ...base });
    }
    if (accounts.length + earlier.length >= MAX_ACCOUNTS) break;
  }
  const knownStoreFiles = cleanNames([
    ...cleanNames(record.knownStoreFiles),
    ...accounts.flatMap(a => a.storeFiles),
    ...earlier.flatMap(a => a.storeFiles),
  ]);
  return { version: 2, accounts, earlier, knownStoreFiles };
}

let accountsCache: { file: string; value: AgyAccountsFile } | undefined;

function readAccountsFile(): AgyAccountsFile {
  const file = accountsFilePath();
  if (accountsCache?.file === file) return accountsCache.value;
  let raw: string | null = null;
  try { raw = readAtomicFileSync(file); } catch { /* Unreadable list: no accounts. */ }
  const value = parseAccountsFile(raw);
  accountsCache = { file, value };
  return value;
}

function updateAccounts(change: (current: AgyAccountsFile) => AgyAccountsFile): void {
  const next = change(readAccountsFile());
  const value: AgyAccountsFile = {
    version: 2,
    accounts: next.accounts,
    earlier: next.earlier,
    knownStoreFiles: cleanNames([...next.knownStoreFiles, ...next.accounts.flatMap(a => a.storeFiles), ...next.earlier.flatMap(a => a.storeFiles)]),
  };
  const file = accountsFilePath();
  atomicWriteFileSync(file, JSON.stringify({
    version: 2,
    accounts: [...value.accounts, ...value.earlier],
    knownStoreFiles: value.knownStoreFiles,
  }));
  accountsCache = { file, value };
}

function pool(): PluginEnginePoolConfig {
  return effectivePluginEnginePool(BUILTIN_AGY_ENGINE_KEY);
}

/**
 * An added account's sign-in record. The pool asks about an account it is still adding too, so this
 * does not require pool membership; sources use the pool's own list.
 */
function findAccount(id: string): AgyAccountRecord | undefined {
  return readAccountsFile().accounts.find(account => account.id === id);
}

function fileTokenEnv(): NodeJS.ProcessEnv {
  if (!host) throw new Error('Agy is not ready.');
  return { ...host.env(), [AGY_FILE_TOKEN_STORAGE_ENV]: '1', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
}

// ── Accounts of earlier releases ────────────────────────────────────────────────

let migration: { scope: string; promise: Promise<void> } | undefined;

/**
 * Moves accounts of releases before the pool into it, once per Cindy account: the same pool id
 * every time, the sign-in folder moved into the pool's account folder, and the earlier source kept
 * as an empty alias so its tasks keep reaching their account.
 */
function migrateEarlierAccounts(): Promise<void> {
  if (!getActiveAppSession().dataOwnerId) return Promise.resolve();
  const scope = ownerScopedUserDataPath('antigravity');
  if (migration?.scope === scope) return migration.promise;
  const promise = (async () => {
    // A sign-in record whose account never joined the pool (the sign-in was not confirmed) and whose
    // folder is gone is dropped; one still signing in keeps its folder.
    const members = new Set(pool().accounts.map(account => account.id));
    const orphans = readAccountsFile().accounts.filter(account => !members.has(account.id) && !existsSync(agyAccountDir(account.id)));
    if (orphans.length) {
      const drop = new Set(orphans.map(account => account.id));
      updateAccounts(current => ({ ...current, accounts: current.accounts.filter(account => !drop.has(account.id)) }));
    }
    const { earlier } = readAccountsFile();
    if (!earlier.length) return;
    const moves = earlier.map(account => ({
      account,
      id: derivedPluginEngineAccountId(`agy-account:${account.id}`),
      suffix: account.id.slice('antigravity-'.length),
    }));
    await updatePluginEnginePool(BUILTIN_AGY_ENGINE_KEY, current => {
      const known = new Set(current.accounts.map(account => account.id));
      const providers = { ...current.providers };
      for (const move of moves) providers[move.suffix] ??= { strategy: DEFAULT_ROUTE_STRATEGY };
      return {
        ...current,
        accounts: [
          ...current.accounts,
          ...moves.filter(move => !known.has(move.id)).map(move => ({
            ...DEFAULT_PLUGIN_ENGINE_ACCOUNT,
            id: move.id,
            ...(move.account.email ? { lastConfirmedIdentity: move.account.email } : {}),
          })),
        ],
        providers,
      };
    });
    for (const move of moves) {
      const from = ownerScopedUserDataPath('antigravity', 'accounts', move.account.id);
      const to = agyAccountDir(move.id);
      if (!existsSync(path.join(from, AGY_APP_DATA_DIR_NAME)) || existsSync(path.join(to, AGY_APP_DATA_DIR_NAME))) continue;
      await ensurePluginEngineAccountDir(to);
      await rename(path.join(from, AGY_APP_DATA_DIR_NAME), path.join(to, AGY_APP_DATA_DIR_NAME));
    }
    updateAccounts(current => ({
      ...current,
      accounts: [
        ...current.accounts.filter(account => !moves.some(move => move.id === account.id)),
        ...moves.map(({ account, id, suffix }) => ({ ...account, id, legacySuffix: suffix })),
      ],
      earlier: [],
    }));
    await rm(ownerScopedUserDataPath('antigravity', 'accounts'), { recursive: true, force: true }).catch(() => {});
    discoveries.clear();
    quotas.clear();
    host?.onChanged();
  })();
  migration = { scope, promise };
  promise.catch((error: unknown) => {
    if (migration?.promise === promise) migration = undefined;
    log.warn('agy accounts: moving earlier accounts into the pool failed', { error: error instanceof Error ? error.name : typeof error });
  });
  return promise;
}

// ── Task folders ──────────────────────────────────────────────────────────────

/**
 * Prepares a task's Agy folder for the account the pool chose. An added account gets links to its
 * sign-in and the file token storage switch; agy's own sign-in gets every account file removed, so
 * agy cannot move an added account into the keychain.
 */
export async function prepareAgyTaskAccount(
  stateDir: string,
  account: { configDir: string; defaultProfile?: boolean } | undefined,
): Promise<NodeJS.ProcessEnv | undefined> {
  const { knownStoreFiles } = readAccountsFile();
  if (account && !account.defaultProfile && account.configDir) {
    const id = accountIdOfDir(account.configDir);
    const record = id ? findAccount(id) : undefined;
    if (!id || !record) throw new Error('This Agy account was removed from Cindy. Choose another model source.');
    await linkAgyAccountStore(stateDir, account.configDir, record.storeFiles, knownStoreFiles, {
      bindInstallation: record.bindInstallation === true,
    });
    return { [AGY_FILE_TOKEN_STORAGE_ENV]: '1' };
  }
  await clearAgyAccountStore(stateDir, knownStoreFiles);
  return undefined;
}

// ── Models and identity ───────────────────────────────────────────────────────

interface AccountDiscovery {
  scope: string;
  capabilities?: Capabilities;
  runtimeVerifiedContextModels?: ReadonlySet<string>;
  tierName?: string;
  email?: string;
  expiresAt: number;
  failure: ProviderModelDiscoveryFailure | null;
  failures: number;
}

const DISCOVERY_SUCCESS_TTL_MS = 6 * 60 * 60_000;
const DISCOVERY_FAILURE_TTL_MS = 30_000;
const DISCOVERY_FAILURE_MAX_TTL_MS = 10 * 60_000;
const discoveries = new Map<string, AccountDiscovery>();
const discoveryRuns = new Map<string, { scope: string; token: symbol; promise: Promise<boolean> }>();

function accountScope(id: string): string {
  return JSON.stringify([getActiveAppSession().generation, agyAccountDir(id), host?.binary() ?? null]);
}

function currentDiscovery(id: string): AccountDiscovery | undefined {
  const entry = discoveries.get(id);
  if (!entry || !findAccount(id)) return undefined;
  try {
    return entry.scope === accountScope(id) ? entry : undefined;
  } catch {
    return undefined;
  }
}

/** Discovered models of an added account; agy's own sign-in models are not borrowed. */
export function agyAccountCapabilities(id: string): Capabilities | undefined {
  return currentDiscovery(id)?.capabilities;
}

/** Reads (and when allowed, refreshes) an added account's models. True when it has models. */
export async function readAgyAccountConnection(
  id: string,
  options: { allowSideEffects?: boolean; waitForDiscovery?: boolean; force?: boolean } = {},
): Promise<boolean> {
  const binary = host?.binary();
  const account = findAccount(id);
  if (!binary || !account || !host) return false;
  const scope = accountScope(id);
  const cached = currentDiscovery(id);
  const hasModels = () => (currentDiscovery(id)?.capabilities?.availableModels.length ?? 0) > 0;
  if (!options.force && cached && Date.now() < cached.expiresAt) return hasModels();
  if (!options.allowSideEffects) return hasModels();
  const running = discoveryRuns.get(id);
  if (running?.scope === scope) return options.waitForDiscovery ? running.promise : hasModels();
  const token = Symbol();
  const isCurrent = () => discoveryRuns.get(id)?.token === token && accountScope(id) === scope && !!findAccount(id);
  const shared = host;
  const promise = (async () => {
    let capabilities: Capabilities | undefined;
    let verified: ReadonlySet<string> | undefined;
    let tierName: string | undefined;
    let email: string | undefined;
    let failureKind: ProviderModelDiscoveryFailure['kind'] | null = null;
    try {
      const root = path.join(agyAccountDir(id), 'discovery');
      await mkdir(root, { recursive: true, mode: 0o700 });
      // A task-like folder: links to the account's sign-in in a fresh folder.
      const raw = await probeAntigravityCatalog(binary, root, fileTokenEnv(), {
        clientVersion: shared.clientVersion(),
        prepareStateDir: dir => linkAgyAccountStore(dir, agyAccountDir(id), account.storeFiles, [], {
          bindInstallation: account.bindInstallation === true,
        }),
        onMeta: meta => { tierName = meta.tier?.name; email = meta.email; },
      });
      const enriched = shared.enrich(raw);
      capabilities = enriched.capabilities;
      verified = enriched.runtimeVerifiedContextModels;
      if (!capabilities.availableModels.length) failureKind = 'empty';
      // The links must reach the account that signed in, never another sign-in.
      if (email && account.email && email.toLowerCase() !== account.email.toLowerCase()) failureKind = 'unauthorized';
    } catch (error) {
      failureKind = shared.classifyFailure(error);
    }
    if (!isCurrent()) return false;
    const now = Date.now();
    const previous = currentDiscovery(id);
    const failure = failureKind ? { kind: failureKind, at: new Date(now).toISOString() } : null;
    const failures = failure ? (previous?.failures ?? 0) + 1 : 0;
    const keepPrevious = !!(failure && failure.kind !== 'unauthorized' && options.force && previous?.capabilities);
    discoveries.set(id, {
      scope,
      capabilities: keepPrevious ? previous?.capabilities : failure ? undefined : capabilities,
      runtimeVerifiedContextModels: keepPrevious ? previous?.runtimeVerifiedContextModels : failure ? undefined : verified,
      tierName: keepPrevious ? previous?.tierName : failure ? undefined : tierName,
      email: account.email ?? email,
      expiresAt: now + (failure
        ? Math.min(DISCOVERY_FAILURE_TTL_MS * 2 ** (failures - 1), DISCOVERY_FAILURE_MAX_TTL_MS)
        : DISCOVERY_SUCCESS_TTL_MS),
      failure,
      failures,
    });
    if (!failure && email && !account.email) {
      updateAccounts(current => ({
        ...current,
        accounts: current.accounts.map(entry => (entry.id === id ? { ...entry, email } : entry)),
      }));
    }
    shared.onChanged();
    return !failure && !!capabilities?.availableModels.length;
  })();
  discoveryRuns.set(id, { scope, token, promise });
  void promise.finally(() => { if (discoveryRuns.get(id)?.token === token) discoveryRuns.delete(id); });
  return options.waitForDiscovery ? promise : hasModels();
}

/** Starts model discovery for every added account that has none yet. */
export function refreshAgyAccountConnections(options: { force?: boolean } = {}): void {
  void migrateEarlierAccounts().catch(() => {}).then(() => {
    for (const account of poolAccountRecords()) {
      void readAgyAccountConnection(account.id, { allowSideEffects: true, force: options.force }).catch(() => false);
    }
  });
}

/** Clears every added account's cached models and usage, e.g. after the proxy changed. */
export function resetAgyAccountCaches(): void {
  discoveries.clear();
  discoveryRuns.clear();
  quotas.clear();
  quotaRuns.clear();
}

export function agyAccountEmail(id: string): string | undefined {
  return findAccount(id)?.email ?? currentDiscovery(id)?.email;
}

/** Added accounts the pool uses, in pool order. */
function poolAccountRecords(): AgyAccountRecord[] {
  const records = new Map(readAccountsFile().accounts.map(account => [account.id, account]));
  return pool().accounts.flatMap(account => records.get(account.id) ?? []);
}

/** What the pool asks about one account: agy's own sign-in (no folder) or an added account. */
async function readAgyAccountStatus(dir: string | undefined): Promise<GhostHarnessAccountStatus | null> {
  if (!host?.binary()) return null;
  if (dir === undefined) {
    const connected = await host.readOwnConnection().catch(() => false);
    if (connected) return signedIn(host.ownEmail(), host.ownTier());
    // Only agy's own "sign in" answer says signed out; anything else is not known.
    return host.ownFailure()?.kind === 'unauthorized' ? { state: 'signed-out' } : null;
  }
  const id = accountIdOfDir(dir);
  const record = id ? findAccount(id) : undefined;
  if (!id || !record) return null;
  const connected = await readAgyAccountConnection(id, { allowSideEffects: true, waitForDiscovery: true }).catch(() => false);
  if (connected) return signedIn(record.email ?? currentDiscovery(id)?.email, currentDiscovery(id)?.tierName);
  return currentDiscovery(id)?.failure?.kind === 'unauthorized' ? { state: 'signed-out' } : null;
}

function signedIn(email: string | undefined, tier: string | undefined): GhostHarnessAccountStatus {
  return {
    state: 'signed-in',
    ...(email ? { identity: { email } } : {}),
    ...(tier ? { plan: tier } : {}),
    // The same Google account in two places counts once (never shown).
    ...(email ? { fingerprint: createHash('sha256').update(`agy-google:${email.toLowerCase()}`).digest('hex').slice(0, 32) } : {}),
  };
}

// ── Sources ─────────────────────────────────────────────────────────────────────

function providerModels(capabilities: Capabilities | undefined, verifiedModels: ReadonlySet<string> | undefined): Provider['models'] {
  return {
    antigravity: (capabilities?.availableModels ?? []).map(({ id, displayName, contextWindow, efforts, defaultEffort, defaultEnabled, effortsUnknown }) => ({
      id, name: displayName, contextWindow,
      ...(contextWindow > 0 ? { contextWindowVerified: verifiedModels?.has(id) === true } : {}),
      efforts: [...(efforts ?? [])], defaultEffort,
      ...(effortsUnknown ? { effortsUnknown } : {}),
      ...(defaultEnabled === undefined ? {} : { defaultEnabled }),
    })),
  };
}

/** Taken-out sources merged back (or earlier per-account sources): no accounts, kept for old tasks. */
function aliasSuffixes(current: PluginEnginePoolConfig): string[] {
  const placed = new Set(Object.values(current.placement ?? {}));
  return Object.keys(current.providers ?? {}).filter(suffix => !placed.has(suffix));
}

/** A merged Agy source: it runs on the pool it was merged into, with that pool's connection. */
export function isAgyPoolAlias(providerId: string): boolean {
  const ref = parseAccountEngineProviderId(providerId);
  return !!ref?.builtin && ref.suffix !== null && aliasSuffixes(pool()).includes(ref.suffix);
}

/**
 * Pool accounts that serve one Agy source (`antigravity` or a taken-out `antigravity-<suffix>`). A
 * merged source has none of its own: its tasks run on the pool it was merged into.
 */
function sourceAccountIds(providerId: string): string[] {
  const ref = parseAccountEngineProviderId(providerId);
  if (!ref?.builtin) return [];
  const current = pool();
  const suffix = ref.suffix !== null && aliasSuffixes(current).includes(ref.suffix) ? null : ref.suffix;
  return current.accounts
    .filter(account => (current.placement?.[account.id] ?? null) === suffix)
    .map(account => account.id);
}

/** The first added account of a source that has models (a source's model list). */
function sourceDiscovery(providerId: string): AccountDiscovery | undefined {
  for (const id of sourceAccountIds(providerId)) {
    const discovery = id === 'default' ? undefined : currentDiscovery(id);
    if (discovery?.capabilities?.availableModels.length) return discovery;
  }
  return undefined;
}

/** Models of the pool source `antigravity` when agy's own sign-in has none (signed out, removed). */
export function agyPoolModelsFallback(): { capabilities: Capabilities; runtimeVerifiedContextModels?: ReadonlySet<string> } | undefined {
  const discovery = sourceDiscovery('antigravity');
  return discovery?.capabilities ? { capabilities: discovery.capabilities, runtimeVerifiedContextModels: discovery.runtimeVerifiedContextModels } : undefined;
}

/**
 * Sources of accounts taken out of the pool, each listed like a source of its own, and merged ones
 * (including the per-account sources of the release before the pool) as aliases of the pool: hidden
 * in the picker, kept so their old tasks still resolve, with the pool's models (`main`).
 */
export function agyAccountProviders(main?: Provider): Provider[] {
  if (!host?.binary()) return [];
  const base = {
    name: 'Agy',
    source: 'builtin',
    agents: ['antigravity'],
    auth: { method: 'oauth' },
    routing: { antigravity: { upstream: 'https://antigravity.google', authStrategy: 'none' } },
  } satisfies Omit<Provider, 'id' | 'models'>;
  const separate = listPluginEngineSeparateProviders(BUILTIN_AGY_ENGINE_KEY).map(({ suffix }) => {
    const id = pluginEngineProviderId(BUILTIN_AGY_ENGINE_KEY, suffix);
    const discovery = sourceDiscovery(id);
    return { ...base, id, models: providerModels(discovery?.capabilities, discovery?.runtimeVerifiedContextModels) } satisfies Provider;
  });
  // Marked as aliases where views are projected (`isAgyPoolAlias`).
  const aliases = main ? aliasSuffixes(pool()).map(suffix => ({
    ...base,
    id: pluginEngineProviderId(BUILTIN_AGY_ENGINE_KEY, suffix),
    models: main.models,
  } satisfies Provider)) : [];
  return [...separate, ...aliases];
}

/** Whether a source has an account with models; refreshes them when allowed. */
export async function readAgyAccountSourceConnection(
  providerId: string,
  options: { allowSideEffects?: boolean; waitForDiscovery?: boolean; force?: boolean } = {},
): Promise<boolean> {
  // The first source read after an update moves earlier accounts into the pool, so the picker
  // shows them in it from the start.
  if (options.allowSideEffects) await migrateEarlierAccounts().catch(() => {});
  const ids = sourceAccountIds(providerId).filter(id => id !== 'default');
  const results = await Promise.all(ids.map(id => readAgyAccountConnection(id, options).catch(() => false)));
  return results.some(Boolean);
}

export function agyAccountSourceModelDiscoveryFailure(providerId: string): ProviderModelDiscoveryFailure | null {
  const ids = sourceAccountIds(providerId).filter(id => id !== 'default');
  if (ids.some(id => (currentDiscovery(id)?.capabilities?.availableModels.length ?? 0) > 0)) return null;
  return ids.map(id => currentDiscovery(id)?.failure).find(Boolean) ?? null;
}

/**
 * The Google account a source stands for, when it is exactly one: a taken-out account, or the pool
 * while it holds only agy's own sign-in. A pool of several accounts names none.
 */
export function agySourceIdentity(providerId: string): string | undefined {
  const ids = sourceAccountIds(providerId);
  if (ids.length !== 1) return undefined;
  return ids[0] === 'default' ? host?.ownEmail() : agyAccountEmail(ids[0]!);
}

// ── Usage ────────────────────────────────────────────────────────────────────

const QUOTA_FRESH_MS = 10 * 60_000;
const QUOTA_FORCE_MIN_AGE_MS = 30_000;
const QUOTA_RETRY_MS = 60_000;
const QUOTA_RETRY_MAX_MS = 15 * 60_000;
const KEPT_QUOTA_CLI_LOGS = 5;
const quotas = new Map<string, { scope: string; readAt: number; expiresAt: number; failures: number; snapshot: AntigravityQuotaSnapshot | null }>();
const quotaRuns = new Map<string, { scope: string; promise: Promise<AntigravityQuotaSnapshot | null> }>();

function invalidateQuota(id: string): void {
  const entry = quotas.get(id);
  if (entry) quotas.set(id, { ...entry, expiresAt: 0 });
}

/** Marks every added account's usage stale after an Agy turn ended. */
export function invalidateAgyAccountQuotas(): void {
  for (const id of quotas.keys()) invalidateQuota(id);
}

/** `agy /usage` for an added account, cached like agy's own sign-in's usage. */
export async function readAgyAccountQuota(id: string, options: { force?: boolean } = {}): Promise<AntigravityQuotaSnapshot | null> {
  const binary = host?.binary();
  const account = findAccount(id);
  if (!binary || !account || !host) return null;
  const scope = accountScope(id);
  const cached = quotas.get(id);
  const now = Date.now();
  if (cached?.scope === scope && now < cached.expiresAt && !(options.force && now - cached.readAt >= QUOTA_FORCE_MIN_AGE_MS)) {
    return cached.snapshot;
  }
  const running = quotaRuns.get(id);
  if (running?.scope === scope) return running.promise;
  const shared = host;
  const promise = (async () => {
    let snapshot: AntigravityQuotaSnapshot | null = null;
    let supported: boolean | undefined;
    try {
      const dir = path.join(agyAccountDir(id), 'quota');
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await pruneAgyCliLogs(dir, KEPT_QUOTA_CLI_LOGS);
      await linkAgyAccountStore(dir, agyAccountDir(id), account.storeFiles, [], {
        bindInstallation: account.bindInstallation === true,
      });
      const version = await shared.cliVersion(binary);
      if (version) supported = supportsAntigravityQuota(version);
      if (supported) {
        const { stdout } = await exec(binary, [
          `--gemini_dir=${dir}`, '--settings', JSON.stringify({ useG1Credits: shared.useG1Credits() }),
          '--output-format', 'json', '--print-timeout', '20s', '--print', '/usage',
        ], { cwd: dir, env: { ...fileTokenEnv(), NO_COLOR: '1', LC_ALL: 'en_US.UTF-8' }, timeout: 25_000, maxBuffer: 64 * 1024 });
        snapshot = parseAntigravityQuota(stdout, Date.now());
      }
    } catch { /* Raw CLI output may contain account or proxy diagnostics. */ }
    if (accountScope(id) !== scope || !findAccount(id)) return null;
    const readAt = Date.now();
    const previous = quotas.get(id)?.scope === scope ? quotas.get(id) : undefined;
    const failures = snapshot || supported === false ? 0 : (previous?.failures ?? 0) + 1;
    const futureResets = snapshot?.windows.flatMap(w => w.resetsAtMs && w.resetsAtMs > readAt ? [w.resetsAtMs] : []) ?? [];
    quotas.set(id, {
      scope,
      readAt,
      expiresAt: snapshot
        ? Math.min(readAt + QUOTA_FRESH_MS, ...futureResets)
        : readAt + (supported === false ? QUOTA_FRESH_MS : Math.min(QUOTA_RETRY_MS * 2 ** Math.max(0, failures - 1), QUOTA_RETRY_MAX_MS)),
      failures,
      snapshot: snapshot ?? previous?.snapshot ?? null,
    });
    return snapshot ?? previous?.snapshot ?? null;
  })();
  quotaRuns.set(id, { scope, promise });
  void promise.finally(() => { if (quotaRuns.get(id)?.promise === promise) quotaRuns.delete(id); });
  return promise;
}

/**
 * Agy's usage windows for the pool: each model group's 5-hour and weekly window, limiting the models
 * of that group (a group none of the account's models belong to limits nothing).
 */
export function agyQuotaPoolUsage(snapshot: AntigravityQuotaSnapshot | null, modelIds: readonly string[]): GhostHarnessUsage | null {
  if (!snapshot?.windows.length) return null;
  return parseGhostHarnessUsage({
    updatedAt: Math.max(1, Math.round(snapshot.fetchedAtMs)),
    windows: snapshot.windows.map(window => ({
      label: `${window.group} · ${window.minutes === 300 ? '5h' : '7d'}`,
      remainingPercent: window.remaining,
      ...(window.resetsAtMs ? { resetsAt: window.resetsAtMs } : {}),
      windowMinutes: window.minutes,
      models: modelIds.filter(id => matchAntigravityQuotaGroup(window.group, id)),
    })),
  }) ?? null;
}

async function readAgyAccountPoolUsage(dir: string | undefined, force: boolean): Promise<GhostHarnessUsage | null> {
  if (!host) return null;
  if (dir === undefined) {
    const snapshot = await host.readOwnQuota(force).catch(() => null);
    return agyQuotaPoolUsage(snapshot, (host.ownModels()?.availableModels ?? []).map(model => model.id));
  }
  const id = accountIdOfDir(dir);
  if (!id) return null;
  const snapshot = await readAgyAccountQuota(id, { force }).catch(() => null);
  const models = agyAccountCapabilities(id) ?? host.ownModels();
  return agyQuotaPoolUsage(snapshot, (models?.availableModels ?? []).map(model => model.id));
}

/**
 * The quota a source shows: the task's account when a task is named, otherwise the source's first
 * account (agy's own sign-in for the pool while it is in it).
 */
export async function readAgySourceQuota(
  providerId: string,
  options: { force?: boolean; sessionId?: string } = {},
): Promise<AntigravityQuotaSnapshot | null> {
  const ids = sourceAccountIds(providerId);
  const bound = options.sessionId ? readPluginEngineTaskAccount(BUILTIN_AGY_ENGINE_KEY, options.sessionId)?.accountId : undefined;
  const id = bound && (bound === 'default' || findAccount(bound)) ? bound : ids[0];
  if (!id) return null;
  if (id === 'default') return host?.readOwnQuota(options.force === true).catch(() => null) ?? null;
  return readAgyAccountQuota(id, { force: options.force });
}

/**
 * Each unpaused account of a source with its quota, for the menu bar (one entry per Google account).
 * Null when the source is not one of Agy's.
 */
export async function readAgyPoolQuotas(
  providerId: string,
  options: { force?: boolean } = {},
): Promise<Array<{ accountId: string; identity?: string; snapshot: AntigravityQuotaSnapshot | null; usage: GhostHarnessUsage | null }> | null> {
  if (!parseAccountEngineProviderId(providerId)?.builtin || !host) return null;
  const current = pool();
  const ids = sourceAccountIds(providerId).filter(id => !current.accounts.find(account => account.id === id)?.paused);
  const shared = host;
  return Promise.all(ids.map(async (accountId) => {
    const identity = accountId === 'default'
      ? shared.ownEmail() ?? current.accounts.find(account => account.id === accountId)?.lastConfirmedIdentity
      : agyAccountEmail(accountId);
    const snapshot = accountId === 'default'
      ? await shared.readOwnQuota(options.force === true).catch(() => null)
      : await readAgyAccountQuota(accountId, { force: options.force }).catch(() => null);
    const models = (accountId === 'default' ? undefined : agyAccountCapabilities(accountId)) ?? shared.ownModels() ?? agyPoolModelsFallback()?.capabilities;
    const usage = agyQuotaPoolUsage(snapshot, (models?.availableModels ?? []).map(model => model.id));
    return { accountId, ...(identity ? { identity } : {}), snapshot, usage };
  }));
}

/** The source and pool account a task runs on (an unassigned task: its source only). */
export function agyTaskAccount(sessionId: string, providerId: string | null | undefined): { sourceId: string; accountId?: string } {
  const accountId = readPluginEngineTaskAccount(BUILTIN_AGY_ENGINE_KEY, sessionId)?.accountId;
  const current = pool();
  const ref = parseAccountEngineProviderId(providerId);
  const suffix = accountId && current.accounts.some(account => account.id === accountId)
    ? current.placement?.[accountId] ?? null
    : ref?.builtin && ref.suffix !== null && !aliasSuffixes(current).includes(ref.suffix) ? ref.suffix : null;
  return { sourceId: pluginEngineProviderId(BUILTIN_AGY_ENGINE_KEY, suffix), ...(accountId ? { accountId } : {}) };
}

/** The quota card of a task: the pool account it runs on (none yet: the source's first account). */
export async function readAgyTaskUsage(providerId: string, sessionId: string): Promise<AntigravitySubscriptionUsageRead> {
  const snapshot = await readAgySourceQuota(providerId, { sessionId }).catch(() => null);
  return { providerId, connected: !!snapshot, status: snapshot ? 'ready' : 'unavailable', snapshot };
}

/** The usage read the Agy quota card and paired computers receive for a taken-out source. */
export async function readAgyAccountUsage(providerId: string): Promise<AntigravitySubscriptionUsageRead> {
  const snapshot = isAgyAccountProviderId(providerId) ? await readAgySourceQuota(providerId) : null;
  const connected = !!snapshot;
  return { providerId, connected, status: connected ? 'ready' : 'unavailable', snapshot: connected ? snapshot : null };
}

// ── Sign-in ────────────────────────────────────────────────────────────────────

let activeSignIn: AbortController | undefined;

async function verifyTaskLink(
  binary: string,
  root: string,
  accountDir: string,
  storeFiles: readonly string[],
  bindInstallation: boolean,
  signal: AbortSignal,
): Promise<boolean> {
  const probeRoot = path.join(root, '.verify');
  await mkdir(probeRoot, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(path.join(probeRoot, 'task-'));
  try {
    await linkAgyAccountStore(dir, accountDir, storeFiles, [], { bindInstallation });
    return await probeAgySignedIn({ binary, geminiDir: dir, env: fileTokenEnv(), clientVersion: host?.clientVersion(), signal });
  } catch (error) {
    if (signal.aborted) throw error;
    return false;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    // Only removed when empty: another sign-in may be verifying in it.
    await rmdir(probeRoot).catch(() => {});
  }
}

/** Google accounts already in the pool (other than `exceptId`), lower-cased. */
function poolEmails(exceptId: string | undefined): Set<string> {
  const records = new Map(readAccountsFile().accounts.map(account => [account.id, account]));
  const emails = new Set<string>();
  for (const account of pool().accounts) {
    if (account.id === exceptId) continue;
    const email = account.id === 'default' ? host?.ownEmail() : records.get(account.id)?.email ?? account.lastConfirmedIdentity;
    if (email) emails.add(email.toLowerCase());
  }
  return emails;
}

/**
 * Signs a pool account in through agy's own browser sign-in: agy's own sign-in for `default` (no
 * folder), or an added account into its folder. An added account is kept only after a fresh folder
 * proved apart from agy's own sign-in and a task-like folder proved signed in through links; a
 * Google account already in the pool is refused.
 */
async function loginAgyAccount(dir: string | undefined, methodId: string): Promise<BuiltinEngineLoginResult> {
  const binary = host?.binary();
  if (!binary || !host) return { ok: false, error: 'unsupported' };
  if (methodId !== AGY_SIGN_IN_METHOD) return { ok: false, error: 'unsupported' };
  activeSignIn?.abort();
  const controller = new AbortController();
  activeSignIn = controller;
  const signal = controller.signal;
  if (dir === undefined) {
    try {
      return (await host.signInOwn(signal)) ? { ok: true } : { ok: false, error: 'failed' };
    } catch {
      return { ok: false, error: signal.aborted ? 'cancelled' : 'failed' };
    } finally {
      if (activeSignIn === controller) activeSignIn = undefined;
    }
  }
  const accountId = accountIdOfDir(dir);
  if (!accountId) return { ok: false, error: 'failed' };
  const generation = getActiveAppSession().generation;
  const root = path.dirname(dir);
  let staging: string | undefined;
  try {
    await mkdir(root, { recursive: true, mode: 0o700 });
    staging = await mkdtemp(path.join(root, '.signin-'));
    const env = fileTokenEnv();
    // The new folder must start signed out: otherwise agy is not keeping this sign-in apart from
    // its own one, and signing in here could replace it.
    if (await probeAgySignedIn({ binary, geminiDir: staging, env, clientVersion: host.clientVersion(), signal })) {
      return { ok: false, error: 'failed' };
    }
    const before = await snapshotAgyStoreFiles(staging);
    await runAntigravityAccountCommand({
      binary, directory: staging, env, action: 'authenticate', authMethod: 'oauth-personal', signal,
      clientVersion: host.clientVersion(),
    });
    signal.throwIfAborted();
    const storeFiles = changedAgyStoreFiles(before, await snapshotAgyStoreFiles(staging));
    if (!storeFiles.length) return { ok: false, error: 'failed' };
    const email = await readAgyRunEmail(staging, { attempts: 10, delayMs: 200 });
    // One Google account is one pool member: a second folder of it would only repeat it.
    if (email && poolEmails(accountId).has(email.toLowerCase())) return { ok: false, error: 'duplicate' };
    let bindInstallation = false;
    if (!(await verifyTaskLink(binary, root, staging, storeFiles, false, signal))) {
      bindInstallation = true;
      if (!(await verifyTaskLink(binary, root, staging, storeFiles, true, signal))) return { ok: false, error: 'failed' };
    }
    if (generation !== getActiveAppSession().generation) return { ok: false, error: 'failed' };
    // The account folder stays (the pool created and protected it); its sign-in is replaced. Running
    // tasks link by path, so they reach the new sign-in under the same folder.
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await rm(path.join(dir, AGY_APP_DATA_DIR_NAME), { recursive: true, force: true });
    await rename(path.join(staging, AGY_APP_DATA_DIR_NAME), path.join(dir, AGY_APP_DATA_DIR_NAME));
    updateAccounts((current) => {
      const existing = current.accounts.find(entry => entry.id === accountId);
      const record: AgyAccountRecord = {
        id: accountId,
        ...(email ? { email } : {}),
        storeFiles,
        ...(bindInstallation ? { bindInstallation: true } : {}),
        addedAt: existing?.addedAt ?? Date.now(),
        ...(existing?.legacySuffix ? { legacySuffix: existing.legacySuffix } : {}),
      };
      return {
        ...current,
        accounts: existing
          ? current.accounts.map(entry => (entry.id === accountId ? record : entry))
          : [...current.accounts, record],
      };
    });
    discoveries.delete(accountId);
    quotas.delete(accountId);
    host.onChanged();
    return { ok: true };
  } catch {
    return { ok: false, error: signal.aborted ? 'cancelled' : 'failed' };
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true }).catch(() => {});
    if (activeSignIn === controller) activeSignIn = undefined;
  }
}

export function resetAgyAccountsForTest(): void {
  accountsCache = undefined;
  migration = undefined;
  resetAgyAccountCaches();
  activeSignIn = undefined;
}
