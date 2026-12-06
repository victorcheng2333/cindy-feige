import { execFile } from 'node:child_process';
import { accessSync, constants, rmSync, statSync } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import { AntigravityAgent, NATIVE_SUBSCRIPTION_ACCOUNT, antigravityEnv, isAntigravityOrchestratorModel, probeAntigravityCatalog, pruneAgyCliLogs, readNativeOrchestratorSettings, runAntigravityAccountCommand, sweepOrphanedAgyProcesses, type AgentDeps, type AntigravityAgentDeps, type McpProvider, type AuthAdapter, type Capabilities, type OpenReadonlySqlite } from '@cindy/maker-core';
import { BUNDLED_CATALOG, findBaseModel, type Provider, type ProviderModelDiscoveryFailure } from '@cindy/model-providers';
import { getActiveAppSession, ownerScopedUserDataPath } from '../appSessionState.js';
import { getUserDataDir } from '../userDataPath.js';
import { resolveBetterSqliteNativeBinding } from '../localDb/betterSqliteFactory.js';
import * as agySettingsStore from './antigravity-proxy-settings-store.js';
import { antigravityStateDir, retainAntigravityTaskState } from './antigravity-state.js';
import { getPiExtraSpawnConfig } from '../mcp-integrations/piEnvironment.desktop.js';
import hostSystemPrompt from './host-system-prompt.md?raw';
import antigravitySystemPrompt from './antigravity-system-prompt.md?raw';
import { readUserPrompt } from './user-prompt-settings-store.js';
import { isBinaryVersionNotOlder, normalizeBinaryVersion, parseBinaryVersionOutput } from '../agent-binaries/binary-version-probe.js';
import type { AntigravityCliState } from '../../shared/antigravityCli.js';
import { createOutboundTransport } from './outbound-fetch.js';
import { createMakerLogger } from './logger-adapter.js';
import * as activeCatalog from './active-catalog.js';
import { parseAntigravityQuota, sanitizeAntigravityQuotaSnapshot, supportsAntigravityQuota, type AntigravityQuotaSnapshot } from './antigravity-quota.js';
import { atomicWriteFileSync, readAtomicFileSync } from '../utils/atomicWriteFile.js';
import { getRipgrepBinaryPath } from './runtime-configs.js';
import {
  agyPoolModelsFallback,
  configureAgyAccounts,
  invalidateAgyAccountQuotas,
  prepareAgyTaskAccount,
  refreshAgyAccountConnections,
  resetAgyAccountCaches,
} from './antigravity-accounts.js';

const exec = promisify(execFile);

function readConfiguredProxy(): string | undefined {
  try {
    return typeof agySettingsStore.readAntigravityProxy === 'function'
      ? agySettingsStore.readAntigravityProxy()
      : undefined;
  } catch {
    return undefined;
  }
}

function readConfiguredUseG1Credits(): boolean {
  try {
    return typeof agySettingsStore.readAntigravityUseG1Credits === 'function'
      ? agySettingsStore.readAntigravityUseG1Credits()
      : false;
  } catch {
    return false;
  }
}

function readConfiguredOrchestratorExecutor(): string | undefined {
  try {
    return typeof agySettingsStore.readAntigravityOrchestratorExecutorOverride === 'function'
      ? agySettingsStore.readAntigravityOrchestratorExecutorOverride()
      : undefined;
  } catch {
    return undefined;
  }
}

function configuredEnvironment() {
  const address = readConfiguredProxy();
  return antigravityEnv(address === undefined ? process.env : { ...process.env, CINDY_AGY_PROXY: address }, {
    // Agy's terminal sandbox cannot execute anything under Cindy's user data, where the
    // other rg copies live; the app bundle's rg is executable there.
    pathPrepends: [path.dirname(getRipgrepBinaryPath())],
  });
}

export function refreshAntigravityProxyRouting(): void {
  snapshot = undefined;
  discovery = undefined;
  discoveryFailures = undefined;
  quota = undefined;
  quotaRead = undefined;
  if (quotaRefreshTimer) {
    clearTimeout(quotaRefreshTimer);
    quotaRefreshTimer = undefined;
  }
  clearPersistedAntigravityQuota();
  notifyAntigravityQuotaChanged({ connected: false, snapshot: null });
  void readAntigravityConnection({ allowSideEffects: true }).catch(() => undefined);
  // Added accounts share the proxy and CLI.
  resetAgyAccountCaches();
  refreshAgyAccountConnections();
}
function binaryPath(): string | undefined {
  // Process groups provide task-scoped stop/kill on macOS.
  if (process.platform !== 'darwin') return undefined;
  const configured = process.env.CINDY_AGY_BIN?.trim();
  const candidates = configured ? [configured] : [
    path.join(homedir(), '.local/bin/agy'),
    path.join(homedir(), '.gemini/bin/agy'),
    ...(process.env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute).map(dir => path.join(dir, 'agy')),
  ];
  for (const candidate of candidates) {
    try {
      if (!path.isAbsolute(candidate) || !statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch { /* Continue searching the local executable path. */ }
  }
  return undefined;
}

let executable: string | undefined;
let orphanSweepScheduled = false;

/**
 * Agy runs in its own process group so a stop can reach its worker and commands; if Cindy crashed
 * or was force-quit, those groups outlive it and keep using the task's state. Once per app run,
 * shortly after startup, stop the ones Cindy started (see `sweepOrphanedAgyProcesses`).
 */
function scheduleOrphanedAgySweep(binary: string, logger: AgentDeps['logger']): void {
  if (orphanSweepScheduled) return;
  orphanSweepScheduled = true;
  const timer = setTimeout(() => {
    let ownersRoot: string;
    try { ownersRoot = path.join(getUserDataDir(), 'owners'); } catch { return; }
    void sweepOrphanedAgyProcesses({ binary, ownersRoot })
      .then(count => { if (count > 0) logger.info?.('Stopped agy processes left by an earlier Cindy run', { count }); })
      .catch(() => { /* Best effort: a failed listing leaves processes as they are. */ });
  }, 5_000);
  timer.unref?.();
}
/** Cindy's version for ACP `clientInfo`; set when the agent is built at startup. */
let clientVersion: string | undefined;
let snapshot: {
  scope: string;
  capabilities?: Capabilities;
  /** Runtime-reported context windows (`usage_update.size`) before registry fallback enrichment. */
  runtimeVerifiedContextModels?: ReadonlySet<string>;
  /** Sanitized subscription plan label from `_meta.antigravity.tier.name`, e.g. `Google AI Ultra`. */
  tierName?: string;
  /** Signed-in Google account from the probe's own agy log. Presentation only: never logged. */
  email?: string;
  expiresAt: number;
  failure: ProviderModelDiscoveryFailure | null;
} | undefined;
let discovery: { scope: string; token: symbol; retainOnFailure: boolean; promise: Promise<boolean> } | undefined;
// Each probe starts an Agy process and a native session. Proxy, sign-in and CLI
// changes clear the cache, so a good catalog can live for hours and failures back off.
const DISCOVERY_SUCCESS_TTL_MS = 6 * 60 * 60_000;
const DISCOVERY_FAILURE_TTL_MS = 30_000;
const DISCOVERY_FAILURE_MAX_TTL_MS = 10 * 60_000;
let discoveryFailures: { scope: string; count: number } | undefined;
// Each quota read starts a full agy process (about 5 s) and the overview rebuilds on every
// task run/idle change, so a short cache started roughly 600 processes a day. Quota only moves
// when Agy is used: a finished Agy turn marks the cache stale, and otherwise a read stays good
// until the next quota window resets. Failures back off instead of retrying every rebuild.
const QUOTA_FRESH_MS = 10 * 60_000;
const QUOTA_FORCE_MIN_AGE_MS = 30_000;
const QUOTA_RETRY_MS = 60_000;
const QUOTA_RETRY_MAX_MS = 15 * 60_000;
/** Each `--print /usage` run leaves a `cli-*.log` in the quota state dir. */
const KEPT_QUOTA_CLI_LOGS = 5;
let quota: {
  scope: string;
  readAt: number;
  expiresAt: number;
  failures: number;
  connected: boolean;
  snapshot: AntigravityQuotaSnapshot | null;
} | undefined;
let quotaRead: { scope: string; token: symbol; promise: Promise<AntigravityQuotaSnapshot | null> } | undefined;
/** Bumped when an Agy turn ends; a read that started earlier may predate that turn's usage. */
let quotaGeneration = 0;

export function antigravityQuotaAvailable(): boolean {
  return quota?.scope === quotaScope() && quota.connected;
}

const AGY_CLI_UPDATER_ORIGIN = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app';
const AGY_CLI_MANIFEST_TIMEOUT_MS = 8_000;

async function resolveAntigravityOutboundProxy(url: string): Promise<string | null | undefined> {
  const configured = readConfiguredProxy();
  if (configured) return configured;
  if (configured === undefined) {
    const envProxy = process.env.CINDY_AGY_PROXY?.trim();
    if (envProxy) return envProxy;
  }
  const { resolveDesktopOutboundProxy } = await import('./outbound-proxy-resolver.js');
  return resolveDesktopOutboundProxy(url);
}

let agyOutboundFetch: typeof globalThis.fetch | undefined;
function getAgyOutboundFetch(): typeof globalThis.fetch {
  agyOutboundFetch ??= createOutboundTransport(
    resolveAntigravityOutboundProxy,
    createMakerLogger('antigravity-cli-update'),
  ).outboundFetch;
  return agyOutboundFetch;
}

export function antigravityCliManifestUrl(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | null {
  if (platform !== 'darwin') return null;
  const goArch = arch === 'arm64' ? 'arm64' : arch === 'x64' ? 'amd64' : null;
  if (!goArch) return null;
  return `${AGY_CLI_UPDATER_ORIGIN}/manifests/${platform}_${goArch}.json`;
}

export function parseAntigravityCliManifest(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const version = (raw as { version?: unknown }).version;
  return typeof version === 'string' ? normalizeBinaryVersion(version) : null;
}

function isAntigravityCliUpdateAvailable(current: string | null, latest: string | null): boolean {
  if (!current || !latest) return false;
  const normalizedCurrent = normalizeBinaryVersion(current);
  const normalizedLatest = normalizeBinaryVersion(latest);
  return !!normalizedCurrent && !!normalizedLatest && !isBinaryVersionNotOlder(normalizedCurrent, normalizedLatest);
}

let cliLatestCache: { latestVersion: string | null; checkedAt: number | null; checkFailed: boolean } = {
  latestVersion: null,
  checkedAt: null,
  checkFailed: false,
};
let cliLatestCheck: Promise<void> | undefined;
let cliVersionCache: {
  bin: string;
  mtimeMs: number;
  size: number;
  ino: number;
  version: string;
} | undefined;

export function resetAntigravityQuotaCacheForTest(): void {
  quota = undefined;
  quotaRead = undefined;
  quotaGeneration = 0;
  if (quotaRefreshTimer) clearTimeout(quotaRefreshTimer);
  quotaRefreshTimer = undefined;
  lastBackgroundQuotaRefreshAt = 0;
  clearPersistedAntigravityQuota();
}

export function resetAntigravityCliUpdateCacheForTest(): void {
  cliLatestCache = { latestVersion: null, checkedAt: null, checkFailed: false };
  cliLatestCheck = undefined;
  cliVersionCache = undefined;
}

async function checkLatestAntigravityCliVersion(fetchImpl?: typeof globalThis.fetch): Promise<void> {
  if (cliLatestCheck && !fetchImpl) return cliLatestCheck;
  const url = antigravityCliManifestUrl();
  if (!url) {
    cliLatestCache = { ...cliLatestCache, checkFailed: true };
    return;
  }
  const run = (async () => {
    try {
      const fetcher = fetchImpl ?? getAgyOutboundFetch();
      const response = await fetcher(url, {
        signal: AbortSignal.timeout(AGY_CLI_MANIFEST_TIMEOUT_MS),
        redirect: 'error',
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const latestVersion = parseAntigravityCliManifest(await response.json());
      if (!latestVersion) throw new Error('Invalid Agy CLI manifest');
      cliLatestCache = { latestVersion, checkedAt: Date.now(), checkFailed: false };
    } catch {
      // Keep the last known version and check time so the menu still shows what
      // we last saw, while checkFailed disables update until a check succeeds.
      cliLatestCache = { ...cliLatestCache, checkFailed: true };
    }
  })();
  if (fetchImpl) {
    await run;
    return;
  }
  cliLatestCheck = run;
  try { await run; }
  finally { if (cliLatestCheck === run) cliLatestCheck = undefined; }
}

export async function readAntigravityCliVersion(bin = executable ?? binaryPath()): Promise<string | null> {
  if (!bin) return null;
  const fileStat = await stat(bin).catch(() => null);
  const statKey = fileStat
    && Number.isFinite(fileStat.mtimeMs)
    && Number.isFinite(fileStat.size)
    && Number.isFinite(fileStat.ino)
    ? { mtimeMs: fileStat.mtimeMs, size: fileStat.size, ino: fileStat.ino }
    : null;
  if (
    statKey
    && cliVersionCache
    && cliVersionCache.bin === bin
    && cliVersionCache.mtimeMs === statKey.mtimeMs
    && cliVersionCache.size === statKey.size
    && cliVersionCache.ino === statKey.ino
  ) {
    return cliVersionCache.version;
  }
  try {
    const { stdout, stderr } = await exec(bin, ['--version'], {
      env: { ...configuredEnvironment(), AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
      timeout: 5_000, maxBuffer: 4096,
    });
    const version = parseBinaryVersionOutput(stdout, stderr);
    if (version && statKey) {
      cliVersionCache = { bin, ...statKey, version };
    }
    return version;
  } catch {
    return null;
  }
}

export async function readAntigravityCliState(
  options: { checkLatest?: boolean; fetchImpl?: typeof globalThis.fetch } = {},
): Promise<AntigravityCliState> {
  const bin = executable ?? binaryPath();
  if (!bin) {
    return { version: null, latestVersion: null, updateAvailable: false, checkedAt: null, checkFailed: false };
  }
  if (!options.checkLatest) {
    const version = await readAntigravityCliVersion(bin);
    return {
      version,
      latestVersion: cliLatestCache.latestVersion,
      updateAvailable: !cliLatestCache.checkFailed && isAntigravityCliUpdateAvailable(version, cliLatestCache.latestVersion),
      checkedAt: cliLatestCache.checkedAt,
      checkFailed: cliLatestCache.checkFailed,
    };
  }
  const [version] = await Promise.all([
    readAntigravityCliVersion(bin),
    checkLatestAntigravityCliVersion(options.fetchImpl),
  ]);
  return {
    version,
    latestVersion: cliLatestCache.latestVersion,
    updateAvailable: !cliLatestCache.checkFailed && isAntigravityCliUpdateAvailable(version, cliLatestCache.latestVersion),
    checkedAt: cliLatestCache.checkedAt,
    checkFailed: cliLatestCache.checkFailed,
  };
}

let cliUpdate: Promise<string> | undefined;
export async function updateAntigravityCli(): Promise<string> {
  if (cliUpdate) return cliUpdate;
  const bin = executable ?? binaryPath();
  if (!bin) throw new Error('agy is not installed');
  cliUpdate = (async () => {
    await exec(bin, ['update'], { env: configuredEnvironment(), timeout: 120_000, maxBuffer: 64 * 1024 });
    cliVersionCache = undefined;
    const version = await readAntigravityCliVersion(bin);
    if (!version) throw new Error('Updated agy version unavailable');
    refreshAntigravityProxyRouting();
    return version;
  })();
  try { return await cliUpdate; }
  finally { cliUpdate = undefined; }
}

function quotaScope() {
  return JSON.stringify([getActiveAppSession().generation, ownerScopedUserDataPath('antigravity'), executable]);
}

function invalidateOwnAntigravityQuota(): void {
  quotaGeneration += 1;
  if (quota) quota = { ...quota, expiresAt: 0 };
}

/** Marks the cached quota stale so the next read reflects usage from a turn that just ended. */
export function invalidateAntigravityQuota(): void {
  invalidateOwnAntigravityQuota();
  invalidateAgyAccountQuotas();
}

export interface AntigravityQuotaChangePayload {
  connected: boolean;
  snapshot: AntigravityQuotaSnapshot | null;
}

const QUOTA_SWR_MAX_AGE_MS = 24 * 60 * 60_000;
const QUOTA_REFRESH_DEBOUNCE_MS = 2_000;
const QUOTA_REFRESH_COOLDOWN_MS = 15_000;
const quotaListeners = new Set<(payload: AntigravityQuotaChangePayload) => void>();
let quotaRefreshTimer: ReturnType<typeof setTimeout> | undefined;
let lastBackgroundQuotaRefreshAt = 0;

export function subscribeAntigravityQuotaChanged(
  listener: (payload: AntigravityQuotaChangePayload) => void,
): () => void {
  quotaListeners.add(listener);
  return () => { quotaListeners.delete(listener); };
}

function notifyAntigravityQuotaChanged(payload: AntigravityQuotaChangePayload): void {
  for (const listener of quotaListeners) {
    try { listener(payload); } catch { /* ignore listener errors */ }
  }
}

function quotaCachePath(): string {
  return ownerScopedUserDataPath('antigravity', 'quota-cache.json');
}

function readPersistedAntigravityQuota(): AntigravityQuotaSnapshot | null {
  try {
    const raw = readAtomicFileSync(quotaCachePath());
    if (!raw) return null;
    return sanitizeAntigravityQuotaSnapshot(JSON.parse(raw), Date.now(), QUOTA_SWR_MAX_AGE_MS);
  } catch {
    return null;
  }
}

function persistAntigravityQuota(snapshot: AntigravityQuotaSnapshot): void {
  try {
    atomicWriteFileSync(quotaCachePath(), JSON.stringify(snapshot));
  } catch {
    /* Non-fatal: disk SWR cache is best-effort. */
  }
}

function clearPersistedAntigravityQuota(): void {
  try {
    rmSync(quotaCachePath(), { force: true });
  } catch {
    /* ignore */
  }
}

function startLiveAntigravityQuotaRead(scope: string, bin: string): Promise<AntigravityQuotaSnapshot | null> {
  if (quotaRead?.scope === scope) return quotaRead.promise;
  const token = Symbol();
  const isCurrent = () => quotaRead?.token === token && quotaScope() === scope;
  const startedGeneration = quotaGeneration;
  const dir = ownerScopedUserDataPath('antigravity', 'quota');
  const promise = (async () => {
    let nextSnapshot: AntigravityQuotaSnapshot | null = null;
    let supported: boolean | undefined;
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      if (!isCurrent()) return null;
      await pruneAgyCliLogs(dir, KEPT_QUOTA_CLI_LOGS);
      const env = { ...configuredEnvironment(), AGY_CLI_DISABLE_AUTO_UPDATE: 'true', NO_COLOR: '1', LC_ALL: 'en_US.UTF-8' };
      const version = await readAntigravityCliVersion(bin);
      if (version) supported = supportsAntigravityQuota(version);
      if (supported && isCurrent()) {
        // A cold /usage read can take about 20s. Leave shutdown headroom
        // within the existing 30s device-link deadline, including the version check.
        const { stdout } = await exec(bin, [
          `--gemini_dir=${dir}`, '--settings', JSON.stringify({ useG1Credits: readConfiguredUseG1Credits() }),
          '--output-format', 'json', '--print-timeout', '20s', '--print', '/usage',
        ], {
          cwd: dir, env, timeout: 25_000, maxBuffer: 64 * 1024,
        });
        nextSnapshot = parseAntigravityQuota(stdout, Date.now());
      }
    } catch { /* Raw CLI output may contain account or proxy diagnostics. */ }
    if (!isCurrent()) return null;
    const readAt = Date.now();
    const previous = quota?.scope === scope ? quota : undefined;
    const futureResets = nextSnapshot?.windows.flatMap(w => w.resetsAtMs && w.resetsAtMs > readAt ? [w.resetsAtMs] : []) ?? [];
    const connected = supported !== false && (!!nextSnapshot || !!previous?.connected ||
      (supported === true && currentModels().length > 0));
    // An older CLI without /usage is not a failure to retry soon.
    const failures = nextSnapshot || supported === false ? 0 : (previous?.failures ?? 0) + 1;
    const expiresAt = nextSnapshot
      ? Math.min(readAt + QUOTA_FRESH_MS, ...futureResets)
      : readAt + (supported === false ? QUOTA_FRESH_MS : Math.min(QUOTA_RETRY_MS * 2 ** Math.max(0, failures - 1), QUOTA_RETRY_MAX_MS));
    // A turn ended while this read ran: keep the reading, but read again next time.
    quota = {
      scope,
      readAt,
      expiresAt: startedGeneration === quotaGeneration ? expiresAt : 0,
      failures,
      connected,
      snapshot: nextSnapshot,
    };
    if (nextSnapshot) {
      persistAntigravityQuota(nextSnapshot);
      notifyAntigravityQuotaChanged({ connected: true, snapshot: nextSnapshot });
    } else if (!connected) {
      clearPersistedAntigravityQuota();
      notifyAntigravityQuotaChanged({ connected: false, snapshot: null });
    }
    return nextSnapshot;
  })();
  quotaRead = { scope, token, promise };
  void promise.finally(() => { if (quotaRead?.token === token) quotaRead = undefined; });
  return promise;
}

/**
 * Cached `agy /usage` snapshot. `force` (an explicit refresh in the quota overview) skips the
 * cache unless the last read is under 30 s old, so repeated clicks do not start more processes.
 * A reading persisted by an earlier run is returned at once on the first read of this run while
 * a live read refreshes it in the background; after that the cache rules above apply.
 */
export async function readAntigravityQuota(options: { force?: boolean } = {}): Promise<AntigravityQuotaSnapshot | null> {
  const bin = executable;
  if (!bin) return null;
  const scope = quotaScope();
  if (quota?.scope !== scope) {
    const persisted = readPersistedAntigravityQuota();
    if (persisted) {
      quota = { scope, readAt: 0, expiresAt: 0, failures: 0, connected: true, snapshot: persisted };
    }
  }
  const cached = quota?.scope === scope ? quota : undefined;
  const now = Date.now();
  if (cached && now < cached.expiresAt && !(options.force && now - cached.readAt >= QUOTA_FORCE_MIN_AGE_MS)) {
    return cached.snapshot;
  }
  if (!options.force && cached?.snapshot && cached.connected && cached.readAt === 0) {
    // SWR: return persisted/stale snapshot immediately while coalescing a live refresh in the background.
    void startLiveAntigravityQuotaRead(scope, bin).catch(() => undefined);
    return cached.snapshot;
  }
  return startLiveAntigravityQuotaRead(scope, bin);
}

/** Schedules a debounced background `/usage` refresh after an Agy turn settles. */
export function scheduleAntigravityQuotaRefresh(): void {
  const bin = executable;
  if (!bin || quotaRefreshTimer) return;
  const delayMs = Math.max(
    QUOTA_REFRESH_DEBOUNCE_MS,
    QUOTA_REFRESH_COOLDOWN_MS - (Date.now() - lastBackgroundQuotaRefreshAt),
  );
  quotaRefreshTimer = setTimeout(() => {
    quotaRefreshTimer = undefined;
    if (!executable) return;
    lastBackgroundQuotaRefreshAt = Date.now();
    void readAntigravityQuota({ force: true }).catch(() => undefined);
  }, delayMs);
  quotaRefreshTimer.unref?.();
}

function currentModels() {
  return currentCapabilities()?.availableModels ?? [];
}

function currentCapabilities(): Capabilities | undefined {
  return snapshot?.scope === ownerScopedUserDataPath('antigravity') ? snapshot.capabilities : undefined;
}

function currentTierName(): string | undefined {
  return snapshot?.scope === ownerScopedUserDataPath('antigravity') ? snapshot.tierName : undefined;
}

/** The Google account of agy's global sign-in, when the last model check found it. */
export function antigravityAccountEmail(): string | undefined {
  return snapshot?.scope === ownerScopedUserDataPath('antigravity') ? snapshot.email : undefined;
}

/** The plan of agy's global sign-in, e.g. `Google AI Ultra`. */
export function antigravityTierName(): string | undefined {
  return currentTierName();
}

function readActiveModelRegistry() {
  try {
    return typeof activeCatalog.getActiveModelRegistry === 'function'
      ? activeCatalog.getActiveModelRegistry()
      : BUNDLED_CATALOG.modelRegistry;
  } catch {
    return BUNDLED_CATALOG.modelRegistry;
  }
}

export function enrichAntigravityCapabilities(capabilities: Capabilities): {
  capabilities: Capabilities;
  runtimeVerifiedContextModels: ReadonlySet<string>;
} {
  const runtimeVerifiedContextModels = new Set<string>();
  const registry = readActiveModelRegistry();
  const availableModels = capabilities.availableModels.map(model => {
    if (model.contextWindow > 0) {
      runtimeVerifiedContextModels.add(model.id);
      return model;
    }
    const baseWindow = findBaseModel(registry, model.id)?.defaults.contextWindow;
    return baseWindow && Number.isSafeInteger(baseWindow) && baseWindow > 0
      ? { ...model, contextWindow: baseWindow }
      : model;
  });
  return {
    capabilities: { ...capabilities, availableModels },
    runtimeVerifiedContextModels,
  };
}

export function antigravityModelDiscoveryFailure(): ProviderModelDiscoveryFailure | null {
  return snapshot?.scope === ownerScopedUserDataPath('antigravity') ? snapshot.failure : null;
}

function discoveryFailureKind(error: unknown): ProviderModelDiscoveryFailure['kind'] {
  if (!error || typeof error !== 'object') return 'upstream';
  const failure = error as { message?: string; name?: string; stdout?: string; stderr?: string; code?: string | number; killed?: boolean; signal?: string };
  // Match CLI diagnostics here and publish only the category. The original output
  // can contain private account or proxy information.
  const output = `${failure.stderr ?? ''}\n${failure.stdout ?? ''}\n${failure.message ?? ''}`;
  if (failure.name === 'AcpAuthRequiredError' || /please sign in to view available models|authentication expired/i.test(output)) return 'unauthorized';
  if (/user location is not supported/i.test(output)) return 'regionBlocked';
  if ((failure.killed && failure.signal === 'SIGTERM') || /deadline exceeded|timed out/i.test(output)) return 'timeout';
  if (/proxyconnect|no such host|connection refused|network is unreachable|eligibility check failed:.*EOF/i.test(output) ||
      failure.code === 'ECONNREFUSED' || failure.code === 'ENETUNREACH') return 'network';
  return 'upstream';
}

export async function readAntigravityConnection(options: { allowSideEffects?: boolean; waitForDiscovery?: boolean; force?: boolean } = {}) {
  const bin = executable;
  if (!bin) return false;
  const scope = ownerScopedUserDataPath('antigravity');
  if (!options.force && snapshot?.scope === scope && Date.now() < snapshot.expiresAt) return currentModels().length > 0;
  if (!options.allowSideEffects) return currentModels().length > 0;
  if (discovery?.scope === scope) {
    if (options.force) discovery.retainOnFailure = true;
    return options.waitForDiscovery ? discovery.promise : currentModels().length > 0;
  }
  const token = Symbol();
  const promise = (async () => {
    let capabilities: Capabilities | undefined;
    let runtimeVerifiedContextModels: ReadonlySet<string> | undefined;
    let discoveredTier: string | undefined;
    let discoveredEmail: string | undefined;
    let failureKind: ProviderModelDiscoveryFailure['kind'] | null = null;
    try {
      const probe = path.join(scope, 'discovery');
      await mkdir(probe, { recursive: true, mode: 0o700 });
      // Discovery must not trigger a background CLI self-update mid-probe.
      const env = { ...configuredEnvironment(), AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
      const rawCapabilities = await probeAntigravityCatalog(bin, probe, env, {
        onMeta: ({ tier, email }) => { discoveredTier = tier?.name; discoveredEmail = email; },
        clientVersion,
      });
      const enriched = enrichAntigravityCapabilities(rawCapabilities);
      capabilities = enriched.capabilities;
      runtimeVerifiedContextModels = enriched.runtimeVerifiedContextModels;
      if (!capabilities.availableModels.length) {
        // An empty ACP catalog has no reason attached. Only then ask the CLI for
        // the sign-in or network diagnostic; the model list and controls use ACP.
        if (discovery?.token !== token || scope !== ownerScopedUserDataPath('antigravity')) return false;
        await exec(bin, [`--gemini_dir=${probe}`, 'models'], {
          cwd: probe, env, timeout: 10_000, maxBuffer: 512 * 1024,
        });
        failureKind = 'empty';
      }
    } catch (error) {
      failureKind = discoveryFailureKind(error);
    }
    if (discovery?.token !== token || scope !== ownerScopedUserDataPath('antigravity')) return false;
    const now = Date.now();
    const failure = failureKind ? { kind: failureKind, at: new Date(now).toISOString() } : null;
    // Last known models remain useful after a failed manual refresh, except when
    // the CLI explicitly reports that it cannot use the saved sign-in.
    const retainPrevious = !!(failure && failure.kind !== 'unauthorized' && discovery.retainOnFailure && snapshot?.scope === scope);
    const retainedCapabilities = retainPrevious ? snapshot?.capabilities : failure ? undefined : capabilities;
    const retainedVerified = retainPrevious ? snapshot?.runtimeVerifiedContextModels : failure ? undefined : runtimeVerifiedContextModels;
    const retainedTier = retainPrevious ? snapshot?.tierName : failure ? undefined : discoveredTier;
    const retainedEmail = retainPrevious ? snapshot?.email : failure ? undefined : discoveredEmail;
    const failures = failure ? (discoveryFailures?.scope === scope ? discoveryFailures.count : 0) + 1 : 0;
    discoveryFailures = failures ? { scope, count: failures } : undefined;
    const ttl = failure
      ? Math.min(DISCOVERY_FAILURE_TTL_MS * 2 ** (failures - 1), DISCOVERY_FAILURE_MAX_TTL_MS)
      : DISCOVERY_SUCCESS_TTL_MS;
    snapshot = {
      scope,
      capabilities: retainedCapabilities,
      runtimeVerifiedContextModels: retainedVerified,
      tierName: retainedTier,
      ...(retainedEmail ? { email: retainedEmail } : {}),
      expiresAt: now + ttl,
      failure,
    };
    activeCatalog.notifyLocalHarnessProviderChanged();
    return !failure && !!capabilities?.availableModels.length;
  })();
  discovery = { scope, token, retainOnFailure: options.force === true, promise };
  void promise.finally(() => { if (discovery?.promise === promise) discovery = undefined; });
  return options.waitForDiscovery ? promise : currentModels().length > 0;
}

/** Models of the "Agy" source: agy's own sign-in, or an added account of the pool while it has none. */
function poolCapabilities(): Capabilities | undefined {
  const own = currentCapabilities();
  return own?.availableModels.length ? own : agyPoolModelsFallback()?.capabilities ?? own;
}

export function antigravityProvider(): Provider | undefined {
  if (!executable) return undefined;
  const scope = ownerScopedUserDataPath('antigravity');
  const own = currentModels().length > 0;
  const verifiedModels = own
    ? snapshot?.scope === scope ? snapshot.runtimeVerifiedContextModels : undefined
    : agyPoolModelsFallback()?.runtimeVerifiedContextModels;
  return {
    id: 'antigravity',
    name: 'Agy',
    source: 'builtin',
    agents: ['antigravity'],
    auth: { method: 'oauth' },
    routing: { antigravity: { upstream: 'https://antigravity.google', authStrategy: 'none' } },
    models: { antigravity: (poolCapabilities()?.availableModels ?? []).map(({ id, displayName, contextWindow, efforts, defaultEffort, defaultEnabled, effortsUnknown }) => ({
      id, name: displayName, contextWindow,
      ...(contextWindow > 0 ? { contextWindowVerified: verifiedModels?.has(id) === true } : {}),
      efforts: [...(efforts ?? [])], defaultEffort,
      ...(effortsUnknown ? { effortsUnknown } : {}),
      ...(defaultEnabled === undefined ? {} : { defaultEnabled }),
    })) },
  };
}

let activeLogin: AbortController | undefined;

async function changeAgyAccount(action: 'authenticate' | 'logout', signal?: AbortSignal): Promise<void> {
  const binary = executable ?? binaryPath();
  if (!binary) throw new Error('Agy is not installed.');
  const owner = getActiveAppSession().generation;
  const directory = ownerScopedUserDataPath('antigravity', 'account');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  signal?.throwIfAborted();
  if (owner !== getActiveAppSession().generation) throw new Error('The Agy task owner changed.');
  await runAntigravityAccountCommand({ binary, directory, env: configuredEnvironment(), action, signal, clientVersion });
  if (owner !== getActiveAppSession().generation) throw new Error('The Agy task owner changed.');
  refreshAntigravityProxyRouting();
}

const auth: AuthAdapter = {
  async getState() {
    const authenticated = await readAntigravityConnection({ allowSideEffects: true, waitForDiscovery: true });
    const identity = authenticated ? currentTierName() : undefined;
    return authenticated
      ? { authenticated, ...(identity ? { identity } : {}) }
      : {
          authenticated, errorReason: 'Run agy in your terminal to sign in and check CINDY_AGY_PROXY if needed.',
        };
  },
  async triggerLogin() {
    activeLogin?.abort();
    const controller = new AbortController();
    activeLogin = controller;
    try {
      await changeAgyAccount('authenticate', controller.signal);
      const state = await auth.getState();
      controller.signal.throwIfAborted();
      return state;
    } catch {
      return { authenticated: false, errorReason: controller.signal.aborted ? 'login_cancelled' : 'Agy sign-in failed.' };
    } finally {
      if (activeLogin === controller) activeLogin = undefined;
    }
  },
  cancelLogin() { activeLogin?.abort(); },
  async logout() {
    activeLogin?.abort();
    try { await changeAgyAccount('logout'); }
    catch { throw new Error('Could not sign out of Agy.'); }
  },
  async getAuthEnv() { return {}; },
};

const openReadonlyAgySqlite: OpenReadonlySqlite = (filePath) => {
  const nativeBinding = resolveBetterSqliteNativeBinding();
  return new Database(filePath, {
    readonly: true,
    fileMustExist: true,
    timeout: 100,
    ...(nativeBinding ? { nativeBinding } : {}),
  });
};

function formatEffortTitle(effort: string): string {
  if (effort.toLowerCase() === 'xhigh') return 'XHigh';
  return effort.charAt(0).toUpperCase() + effort.slice(1).toLowerCase();
}

export interface AntigravityOrchestratorExecutorState {
  override: string;
  nativeValue: string | number | null;
  options: Array<{ id: string; label: string }>;
}

/**
 * Returns Cindy's sparse `orchestratorExecutorModel` override, the native Antigravity App
 * setting from `~/.gemini/config/config.json`, and discovered non-orchestrator executor options.
 */
export async function readAntigravityOrchestratorExecutorState(): Promise<AntigravityOrchestratorExecutorState> {
  const override = readConfiguredOrchestratorExecutor() ?? '';
  const nativeConfigPath = path.join(homedir(), '.gemini', 'config', 'config.json');
  const nativeSettings = await readNativeOrchestratorSettings(nativeConfigPath).catch(() => undefined);
  const nativeValue = nativeSettings?.orchestratorExecutorModel ?? null;

  const options: Array<{ id: string; label: string }> = [];
  const seen = new Set<string>();
  for (const model of currentModels()) {
    if (isAntigravityOrchestratorModel(model.id, model.displayName)) continue;
    const efforts = model.efforts ?? [];
    if (efforts.length > 0) {
      for (const effort of efforts) {
        const id = `${model.id}-${effort}`;
        if (seen.has(id)) continue;
        seen.add(id);
        options.push({ id, label: `${model.displayName} (${formatEffortTitle(effort)})` });
      }
    } else if (!seen.has(model.id)) {
      seen.add(model.id);
      options.push({ id: model.id, label: model.displayName });
    }
  }
  if (override && !seen.has(override)) {
    options.unshift({ id: override, label: override });
  }
  return { override, nativeValue, options };
}

export function buildAntigravityAgent(
  logger: AgentDeps['logger'], providers: McpProvider[] = [], makerMemory?: AgentDeps['makerMemory'],
  /** Cindy Auto-review for permission requests Agy escalates while the task is in Auto. */
  reviewAutoPermissionAction?: AgentDeps['reviewAutoPermissionAction'],
  /** Shared/project/managed Skill list matching Pi's discovery and Cindy's enable switches. */
  listSessionSkills?: AntigravityAgentDeps['listSessionSkills'],
  /** Cindy's app version, reported to Agy as ACP `clientInfo.version`. */
  appVersion?: string,
  /** Host capture behind the "files changed in this turn" card and its Undo. */
  turnChangeCapture?: AgentDeps['turnChangeCapture'],
) {
  clientVersion = appVersion;
  executable = binaryPath();
  if (!executable) return null;
  scheduleOrphanedAgySweep(executable, logger);
  configureAgyAccounts({
    binary: () => executable,
    env: configuredEnvironment,
    clientVersion: () => clientVersion,
    cliVersion: bin => readAntigravityCliVersion(bin),
    useG1Credits: readConfiguredUseG1Credits,
    enrich: enrichAntigravityCapabilities,
    classifyFailure: discoveryFailureKind,
    ownEmail: antigravityAccountEmail,
    ownTier: currentTierName,
    ownModels: currentCapabilities,
    readOwnConnection: () => readAntigravityConnection({ allowSideEffects: true, waitForDiscovery: true }),
    ownFailure: antigravityModelDiscoveryFailure,
    readOwnQuota: force => readAntigravityQuota({ force }),
    invalidateOwnQuota: invalidateOwnAntigravityQuota,
    signInOwn: async (signal) => {
      await changeAgyAccount('authenticate', signal);
      return readAntigravityConnection({ allowSideEffects: true, waitForDiscovery: true, force: true });
    },
    onChanged: () => activeCatalog.notifyLocalHarnessProviderChanged(),
  });
  return new AntigravityAgent({
    binaryPath: executable,
    ...(appVersion ? { clientVersion: appVersion } : {}),
    onTurnSettled: invalidateAntigravityQuota,
    ...(turnChangeCapture ? { turnChangeCapture } : {}),
    auth,
    logger,
    makerMemory,
    reviewAutoPermissionAction,
    ...(listSessionSkills ? { listSessionSkills } : {}),
    openReadonlySqlite: openReadonlyAgySqlite,
    runtimeConfig: {
      systemPrompt: hostSystemPrompt,
      get makerMemoryEnabled() { return makerMemory?.isEnabled() ?? false; },
      get userPrompt() { return readUserPrompt(); },
    },
    getEnv: configuredEnvironment,
    localSystemPrompt: antigravitySystemPrompt,
    getDiscoveredCapabilities: poolCapabilities,
    getCliVersion: () => readAntigravityCliVersion(executable),
    getSettings: () => ({
      useG1Credits: readConfiguredUseG1Credits(),
      orchestratorExecutorModel: readConfiguredOrchestratorExecutor(),
    }),
    async prepareAcp(opts, memory) {
      if (!opts.sessionId) throw new Error('Antigravity requires a saved task.');
      const owner = getActiveAppSession().generation;
      const stateDir = antigravityStateDir(opts.sessionId, opts.workingDir);
      const release = retainAntigravityTaskState(opts.sessionId);
      try {
        await mkdir(stateDir, { mode: 0o700, recursive: true });
        if (owner !== getActiveAppSession().generation) throw new Error('The Agy task owner changed during startup.');
        // The Google account the pool chose: links to an added account's sign-in, or none for agy's own.
        const account = opts[NATIVE_SUBSCRIPTION_ACCOUNT];
        account?.assertCurrent?.();
        const accountEnv = await prepareAgyTaskAccount(stateDir, account);
        if (owner !== getActiveAppSession().generation) throw new Error('The Agy task owner changed during startup.');
        const env = accountEnv ? { env: accountEnv } : {};
        if (opts.deviceHosted) {
          // Device-hosted tasks reach the task computer's MCP servers (`cindy_exec`, etc.)
          // through the task's loopback tunnel; never expose this computer's local MCP bridge.
          return { stateDir, dispose: release, servers: [], ...env };
        }
        const bridge = await getPiExtraSpawnConfig(providers, logger, {
          agentKind: 'antigravity',
          sessionId: opts.sessionId,
          sessionInstanceId: opts.sessionInstanceId,
          workingDir: opts.workingDir,
          vendorOptions: opts.vendorOptions,
          memoryEnabled: memory.enabled,
          memoryScopeKey: memory.scopeKey,
          // cindy_computer: without it a local Agy task can only drive the desktop through the
          // raw cua-driver CLI, which skips Cindy's Computer Use switch, guards and Locked use
          // (docs/product-rules/locked-use.md). Every call still passes Cindy's Computer Use
          // switch; device-hosted tasks return above and never get this computer's tools.
          allowedServerNames: memory.enabled
            ? ['cindy_helper', 'cindy', 'cindy_computer', 'cindy_memory']
            : ['cindy_helper', 'cindy', 'cindy_computer'],
          mcpCallerKind: 'unknown',
          mcpCallerAttested: false,
        });
        if (owner !== getActiveAppSession().generation) {
          bridge?.disposeSessionCtx?.();
          throw new Error('The Antigravity task owner changed during ACP setup.');
        }
        const transport = bridge?.mcpBridge;
        return {
          stateDir,
          ...env,
          dispose() {
            try { bridge?.disposeSessionCtx?.(); }
            finally { release(); }
          },
          servers: transport ? transport.servers.filter(server => !server.remote).map(server => ({
            type: 'http' as const, name: server.name, url: server.url,
            headers: [{ name: 'Authorization', value: `Bearer ${transport.token}` }],
          })) : [],
        };
      } catch (error) {
        release();
        throw error;
      }
    },
  });
}
