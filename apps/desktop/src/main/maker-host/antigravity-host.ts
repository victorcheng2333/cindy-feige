import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, rmSync, statSync } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import {
  AntigravityAgent,
  NATIVE_SUBSCRIPTION_ACCOUNT,
  agyClientInfo,
  agySupportsNativeLazyMcp,
  antigravityEnv,
  initializeAcpConnection,
  inspectAgyWarmupLog,
  isAntigravityOrchestratorModel,
  markAgyLogs,
  probeAntigravityCatalog,
  pruneAgyCliLogs,
  readNativeOrchestratorSettings,
  runAntigravityAccountCommand,
  seedAgyStateDir,
  startAgyAcpProcess,
  sweepOrphanedAgyProcesses,
  type AgentDeps,
  type AgyPreparedBridge,
  type AntigravityAgentDeps,
  type McpProvider,
  type AuthAdapter,
  type Capabilities,
  type OpenReadonlySqlite,
} from '@cindy/maker-core';
import { BUNDLED_CATALOG, findBaseModel, type Provider, type ProviderModelDiscoveryFailure } from '@cindy/model-providers';
import { getActiveAppSession, onAppSessionCommitted, onAppSessionInvalidated, ownerScopedUserDataPath } from '../appSessionState.js';
import { getUserDataDir } from '../userDataPath.js';
import { resolveBetterSqliteNativeBinding } from '../localDb/betterSqliteFactory.js';
import * as agySettingsStore from './antigravity-proxy-settings-store.js';
import {
  antigravityStateDir,
  antigravityWarmSlotDir,
  bindAntigravityWarmStateDir,
  retainAntigravityTaskState,
  sweepOrphanedWarmStateDirs,
  unbindAntigravityWarmStateDir,
} from './antigravity-state.js';
import {
  AGY_WARM_DEFAULT_MAX_SLOTS,
  AntigravityWarmPool,
  computeAgyWarmFingerprint,
  type AgyWarmProcessInstance,
} from './antigravity-warm-pool.js';
import { getPiExtraSpawnConfig } from '../mcp-integrations/piEnvironment.desktop.js';
import { agyMcpBridgeContext } from './agyMcpBridgeContext.js';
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
import { subscribeSleepState } from '../sleepAware.js';
import {
  createHostMemorySampler,
  evaluateMemoryPressure,
  resolveIdleResidentReclaimPolicy,
} from '../remote-agent/host/idleReclaimPolicy.js';
import { BUILTIN_AGY_ENGINE_KEY, parseAccountEngineProviderId } from '../plugin-engine-accounts/ids.js';
import { effectivePluginEnginePool } from '../plugin-engine-accounts/store.js';
import { onPluginEngineAccountsChanged } from '../plugin-engine-accounts/runtime.js';
import {
  clearPersistedObservedContextWindows,
  readPersistedObservedContextWindows,
  recordPersistedObservedContextWindows,
} from './antigravity-observed-windows.js';
import {
  agyAccountCredentialKey,
  agyAccountLaunchTarget,
  agyPoolModelsFallback,
  configureAgyAccounts,
  invalidateAgyAccountQuotas,
  recordDiscoveredAgyAccountCapabilities,
  isAgyPoolAlias,
  observeAgyAccountContextWindow,
  prepareAgyTaskAccount,
  refreshAgyAccountConnections,
  resetAgyAccountCaches,
  resolveAgyTaskAccountId,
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

function readConfiguredAutoCompactPct(): number | null {
  try {
    return typeof agySettingsStore.readAntigravityAutoCompactPctOverride === 'function'
      ? agySettingsStore.readAntigravityAutoCompactPctOverride()
      : null;
  } catch {
    return null;
  }
}

function configuredEnvironment() {
  const address = readConfiguredProxy();
  const autoCompactPct = readConfiguredAutoCompactPct();
  const inherited = {
    ...process.env,
    ...(address !== undefined ? { CINDY_AGY_PROXY: address } : {}),
    ...(autoCompactPct !== null ? { AGY_CLI_AUTO_COMPACT_OVERRIDE: `${autoCompactPct}%` } : {}),
  };
  return antigravityEnv(inherited, {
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
  invalidateAntigravityWarmPool('routing-refreshed', { rebuild: true });
  void readAntigravityConnection({ allowSideEffects: true }).catch(() => undefined);
  resetAgyAccountCaches();
  refreshAgyAccountConnections();
}
function binaryPath(): string | undefined {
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
    } catch { }
  }
  return undefined;
}

let executable: string | undefined;
let orphanSweepScheduled = false;
let warmPool: AntigravityWarmPool | undefined;
let warmPoolBootTimer: ReturnType<typeof setTimeout> | undefined;
let warmPoolLifecycleSubscribed = false;

const WARM_POOL_BOOT_DELAY_MS = 1_500;
const WARM_POOL_HANDSHAKE_TIMEOUT_MS = 25_000;
const WARM_POOL_PROBE_TIMEOUT_MS = 8_000;
const WARM_POOL_MEMORY_READ_TIMEOUT_MS = 2_000;

function createWarmPoolMemoryPressureCheck(): () => Promise<boolean> {
  const policy = resolveIdleResidentReclaimPolicy();
  const sampler = createHostMemorySampler(undefined, {
    now: () => Date.now(),
    sampleIntervalMs: policy.memorySampleIntervalMs,
    maxAgeMs: policy.memorySampleMaxAgeMs,
  });
  let pressured = false;
  return async () => {
    const sample = await sampler.sampleFresh(Date.now(), WARM_POOL_MEMORY_READ_TIMEOUT_MS).catch(() => null);
    if (!sample) return false;
    pressured = evaluateMemoryPressure(sample, pressured, policy).active;
    return pressured;
  };
}

function readDesiredWarmAgyAccounts(): string[] {
  try {
    const current = effectivePluginEnginePool(BUILTIN_AGY_ENGINE_KEY);
    return current.accounts
      .filter(account => account.keepWarm === true && !account.paused)
      .map(account => account.id);
  } catch {
    return [];
  }
}

async function computeBinaryStatKey(bin: string): Promise<string> {
  const info = await stat(bin, { bigint: true }).catch(() => null);
  if (!info) return 'missing';
  return `${info.mtimeMs}:${info.size}:${info.ino}`;
}

async function computeNativeConfigDigest(homeDir: string | undefined): Promise<string> {
  if (!homeDir) return 'none';
  const settings = await readNativeOrchestratorSettings(path.join(homeDir, '.gemini', 'config', 'config.json'))
    .catch(() => ({}));
  return createHash('sha256').update(JSON.stringify(settings)).digest('hex');
}

async function resolveWarmAccountFingerprint(
  accountId: string,
  accountEnvOverride?: NodeJS.ProcessEnv,
): Promise<string | null> {
  const bin = executable ?? binaryPath();
  if (!bin) return null;
  const ownerGeneration = getActiveAppSession().generation;
  const baseEnv = configuredEnvironment();
  const agyEnv = accountEnvOverride
    ? { ...baseEnv, ...accountEnvOverride }
    : accountId === 'default'
      ? baseEnv
      : { ...baseEnv, AGY_FILE_TOKEN_STORAGE: '1' };
  const nativeHomeDir = agyEnv.HOME ?? agyEnv.USERPROFILE;
  const [binaryStatKey, nativeConfigDigest] = await Promise.all([
    computeBinaryStatKey(bin),
    computeNativeConfigDigest(nativeHomeDir),
  ]);
  const accountCredentialKey = agyAccountCredentialKey(accountId);
  return computeAgyWarmFingerprint({
    ownerGeneration,
    accountId,
    binaryPath: bin,
    binaryStatKey,
    useG1Credits: readConfiguredUseG1Credits(),
    orchestratorExecutorModel: readConfiguredOrchestratorExecutor() ?? '',
    nativeConfigDigest: `${nativeConfigDigest}:${accountCredentialKey}`,
    env: agyEnv,
  });
}

function syncWarmPoolFromConfig(): void {
  if (!warmPool) return;
  const desired = readDesiredWarmAgyAccounts();
  warmPool.syncDesiredAccounts(desired);
  const scope = ownerScopedUserDataPath('antigravity');
  const hydrated = ensureSnapshotHydrated(scope);
  if ((desired.length > 0 || hydrated) && (!snapshot || snapshot.scope !== scope || Date.now() >= snapshot.expiresAt)) {
    void readAntigravityConnection({ allowSideEffects: true }).catch(() => undefined);
  }
}

export function invalidateAntigravityWarmPool(reason: string, options?: { rebuild?: boolean }): void {
  warmPool?.invalidateAll(reason, options);
}

export function invalidateAntigravityWarmAccount(accountId: string, reason: string, options?: { rebuild?: boolean }): void {
  warmPool?.invalidateAccount(accountId, reason, options);
}

export async function disposeAntigravityWarmPool(): Promise<void> {
  if (warmPoolBootTimer) {
    clearTimeout(warmPoolBootTimer);
    warmPoolBootTimer = undefined;
  }
  const active = warmPool;
  warmPool = undefined;
  await active?.dispose();
}

function ensureWarmPool(logger: AgentDeps['logger']): AntigravityWarmPool {
  if (!warmPool) {
    warmPool = new AntigravityWarmPool({
      maxSlots: AGY_WARM_DEFAULT_MAX_SLOTS,
      logger,
      isMemoryPressured: createWarmPoolMemoryPressureCheck(),
      getOwnerGeneration: () => getActiveAppSession().generation,
      resolveAccountFingerprint: accountId => resolveWarmAccountFingerprint(accountId),
      spawnWarmSlot: async ({ accountId, slotId, ownerGeneration, signal }): Promise<AgyWarmProcessInstance> => {
        const bin = executable ?? binaryPath();
        if (!bin) throw new Error('Agy is not installed.');
        const slotDir = antigravityWarmSlotDir(slotId);
        let endpoint: ReturnType<typeof startAgyAcpProcess> | undefined;
        let preinitialized: Awaited<ReturnType<typeof initializeAcpConnection>> | undefined;
        const cleanup = async () => {
          await preinitialized?.close().catch(() => {});
          await endpoint?.transport.close().catch(() => {});
          await rm(slotDir, { recursive: true, force: true }).catch(() => {});
        };
        try {
          await mkdir(slotDir, { recursive: true, mode: 0o700 });
          signal.throwIfAborted();
          if (ownerGeneration !== getActiveAppSession().generation) throw new Error('The Agy task owner changed.');
          const accountEnv = await prepareAgyTaskAccount(slotDir, agyAccountLaunchTarget(accountId));
          signal.throwIfAborted();
          if (ownerGeneration !== getActiveAppSession().generation) throw new Error('The Agy task owner changed.');
          const agyEnv = { ...configuredEnvironment(), ...(accountEnv ?? {}) };
          const nativeHomeDir = agyEnv.HOME ?? agyEnv.USERPROFILE;
          const orchestratorExecutorModel = readConfiguredOrchestratorExecutor();
          await seedAgyStateDir(slotDir, {
            ...(nativeHomeDir ? { homeDir: nativeHomeDir } : {}),
            ...(orchestratorExecutorModel ? { orchestratorExecutorOverride: orchestratorExecutorModel } : {}),
          });
          signal.throwIfAborted();
          const logCursor = await markAgyLogs(slotDir);
          endpoint = startAgyAcpProcess(bin, slotDir, slotDir, agyEnv, {
            useG1Credits: readConfiguredUseG1Credits(),
            processPerSession: false,
          });
          preinitialized = await initializeAcpConnection({
            transport: endpoint.transport,
            clientInfo: agyClientInfo(clientVersion),
            logger,
            requestTimeoutMs: WARM_POOL_HANDSHAKE_TIMEOUT_MS,
            signal,
          });
          await preinitialized.connection.request(
            'session/list',
            { cwd: slotDir },
            { timeoutMs: WARM_POOL_HANDSHAKE_TIMEOUT_MS, signal },
          );
          const warmupCheck = await inspectAgyWarmupLog(slotDir, logCursor);
          if (!warmupCheck.healthy) {
            throw Object.assign(
              new Error(`Agy warm slot upstream bootstrap incomplete (${warmupCheck.reason ?? 'unknown'}).`),
              ...(warmupCheck.reason ? [{ reason: warmupCheck.reason }] : []),
            );
          }
          if (signal.aborted || ownerGeneration !== getActiveAppSession().generation || endpoint.stopped()) {
            throw new Error('Agy warm slot was invalidated during startup.');
          }
          const liveEndpoint = endpoint;
          const livePreinitialized = preinitialized;
          return {
            slotId,
            stateDir: slotDir,
            endpoint: liveEndpoint,
            preinitialized: livePreinitialized,
            logCursor,
            ...(accountEnv ? { env: accountEnv } : {}),
            probe: async () => {
              if (liveEndpoint.stopped()) return false;
              try {
                await livePreinitialized.connection.request(
                  'session/list',
                  { cwd: slotDir },
                  { timeoutMs: WARM_POOL_PROBE_TIMEOUT_MS },
                );
                return !liveEndpoint.stopped();
              } catch {
                return false;
              }
            },
            closeAndClean: cleanup,
          };
        } catch (error) {
          await cleanup();
          throw error;
        }
      },
    });
  }
  if (!warmPoolLifecycleSubscribed) {
    warmPoolLifecycleSubscribed = true;
    onPluginEngineAccountsChanged((providerId, change) => {
      if (change === 'usage' || change === 'load') return;
      const parsed = parseAccountEngineProviderId(providerId);
      if (parsed?.engineKey !== BUILTIN_AGY_ENGINE_KEY) return;
      syncWarmPoolFromConfig();
    });
    subscribeSleepState(state => {
      if (state === 'awake') warmPool?.handleSystemResume();
    });
    onAppSessionInvalidated(() => {
      if (warmPoolBootTimer) {
        clearTimeout(warmPoolBootTimer);
        warmPoolBootTimer = undefined;
      }
      warmPool?.invalidateAll('owner-invalidated', { rebuild: false });
    });
    onAppSessionCommitted(() => {
      if (warmPoolBootTimer) clearTimeout(warmPoolBootTimer);
      warmPoolBootTimer = setTimeout(() => {
        warmPoolBootTimer = undefined;
        syncWarmPoolFromConfig();
      }, WARM_POOL_BOOT_DELAY_MS);
      warmPoolBootTimer.unref?.();
    });
  }
  return warmPool;
}

function scheduleOrphanedAgySweep(binary: string, logger: AgentDeps['logger']): void {
  if (orphanSweepScheduled) return;
  orphanSweepScheduled = true;
  const timer = setTimeout(() => {
    let ownersRoot: string;
    try { ownersRoot = path.join(getUserDataDir(), 'owners'); } catch { return; }
    void sweepOrphanedAgyProcesses({ binary, ownersRoot })
      .then(count => { if (count > 0) logger.info?.('Stopped agy processes left by an earlier Cindy run', { count }); })
      .catch(() => { })
      .finally(() => {
        void sweepOrphanedWarmStateDirs(warmPool?.activeSlotIds() ?? new Set())
          .then(removed => {
            if (removed > 0) logger.info?.('Removed orphaned Agy warm directories', { removed });
          })
          .catch(() => { })
          .finally(() => {
            if (warmPoolBootTimer) clearTimeout(warmPoolBootTimer);
            warmPoolBootTimer = setTimeout(() => {
              warmPoolBootTimer = undefined;
              syncWarmPoolFromConfig();
            }, WARM_POOL_BOOT_DELAY_MS);
            warmPoolBootTimer.unref?.();
          });
      });
  }, 5_000);
  timer.unref?.();
}
let clientVersion: string | undefined;
let snapshot: {
  scope: string;
  capabilities?: Capabilities;
  runtimeVerifiedContextModels?: ReadonlySet<string>;
  tierName?: string;
  email?: string;
  expiresAt: number;
  failure: ProviderModelDiscoveryFailure | null;
} | undefined;
let discovery: { scope: string; token: symbol; retainOnFailure: boolean; promise: Promise<boolean> } | undefined;
const DISCOVERY_SUCCESS_TTL_MS = 6 * 60 * 60_000;
const DISCOVERY_FAILURE_TTL_MS = 30_000;
const DISCOVERY_FAILURE_MAX_TTL_MS = 10 * 60_000;
let discoveryFailures: { scope: string; count: number } | undefined;
const QUOTA_FRESH_MS = 10 * 60_000;
const QUOTA_FORCE_MIN_AGE_MS = 30_000;
const QUOTA_RETRY_MS = 60_000;
const QUOTA_RETRY_MAX_MS = 15 * 60_000;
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
    try { listener(payload); } catch { }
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
  }
}

function clearPersistedAntigravityQuota(): void {
  try {
    rmSync(quotaCachePath(), { force: true });
  } catch {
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
        const { stdout } = await exec(bin, [
          `--gemini_dir=${dir}`, '--settings', JSON.stringify({ useG1Credits: readConfiguredUseG1Credits() }),
          '--output-format', 'json', '--print-timeout', '20s', '--print', '/usage',
        ], {
          cwd: dir, env, timeout: 25_000, maxBuffer: 64 * 1024,
        });
        nextSnapshot = parseAntigravityQuota(stdout, Date.now());
      }
    } catch { }
    if (!isCurrent()) return null;
    const readAt = Date.now();
    const previous = quota?.scope === scope ? quota : undefined;
    const futureResets = nextSnapshot?.windows.flatMap(w => w.resetsAtMs && w.resetsAtMs > readAt ? [w.resetsAtMs] : []) ?? [];
    const connected = supported !== false && (!!nextSnapshot || !!previous?.connected ||
      (supported === true && currentModels().length > 0));
    const failures = nextSnapshot || supported === false ? 0 : (previous?.failures ?? 0) + 1;
    const expiresAt = nextSnapshot
      ? Math.min(readAt + QUOTA_FRESH_MS, ...futureResets)
      : readAt + (supported === false ? QUOTA_FRESH_MS : Math.min(QUOTA_RETRY_MS * 2 ** Math.max(0, failures - 1), QUOTA_RETRY_MAX_MS));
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
    void startLiveAntigravityQuotaRead(scope, bin).catch(() => undefined);
    return cached.snapshot;
  }
  return startLiveAntigravityQuotaRead(scope, bin);
}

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

const DISCOVERED_CATALOG_CACHE_VERSION = 1;

interface PersistedDiscoveredCatalog {
  version: number;
  capabilities: Capabilities;
  runtimeVerifiedContextModels: string[];
  tierName?: string;
  email?: string;
}

function discoveredCatalogCachePath(scope = ownerScopedUserDataPath('antigravity')): string {
  return path.join(scope, 'discovered-catalog.json');
}

function readPersistedDiscoveredCatalog(scope: string): PersistedDiscoveredCatalog | null {
  let raw: string | null = null;
  try {
    raw = readAtomicFileSync(discoveredCatalogCachePath(scope));
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedDiscoveredCatalog> | null;
    if (
      !parsed
      || parsed.version !== DISCOVERED_CATALOG_CACHE_VERSION
      || !parsed.capabilities
      || !Array.isArray(parsed.capabilities.availableModels)
      || parsed.capabilities.availableModels.length === 0
    ) {
      return null;
    }
    const verified = Array.isArray(parsed.runtimeVerifiedContextModels)
      ? parsed.runtimeVerifiedContextModels.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [];
    return {
      version: DISCOVERED_CATALOG_CACHE_VERSION,
      capabilities: parsed.capabilities,
      runtimeVerifiedContextModels: verified,
      ...(typeof parsed.tierName === 'string' && parsed.tierName ? { tierName: parsed.tierName } : {}),
      ...(typeof parsed.email === 'string' && parsed.email ? { email: parsed.email } : {}),
    };
  } catch {
    return null;
  }
}

function persistDiscoveredCatalog(
  scope: string,
  capabilities: Capabilities,
  runtimeVerifiedContextModels: ReadonlySet<string> | undefined,
  tierName: string | undefined,
  email: string | undefined,
): void {
  if (!capabilities.availableModels.length) return;
  const payload: PersistedDiscoveredCatalog = {
    version: DISCOVERED_CATALOG_CACHE_VERSION,
    capabilities,
    runtimeVerifiedContextModels: [...(runtimeVerifiedContextModels ?? [])],
    ...(tierName ? { tierName } : {}),
    ...(email ? { email } : {}),
  };
  try {
    atomicWriteFileSync(discoveredCatalogCachePath(scope), JSON.stringify(payload));
  } catch { }
}

function clearPersistedDiscoveredCatalog(scope = ownerScopedUserDataPath('antigravity')): void {
  try { rmSync(discoveredCatalogCachePath(scope), { force: true }); } catch { }
}

function ensureSnapshotHydrated(scope = ownerScopedUserDataPath('antigravity')): boolean {
  if (snapshot?.scope === scope) return (snapshot.capabilities?.availableModels.length ?? 0) > 0;
  const cached = readPersistedDiscoveredCatalog(scope);
  if (!cached) return false;
  snapshot = {
    scope,
    capabilities: cached.capabilities,
    runtimeVerifiedContextModels: new Set(cached.runtimeVerifiedContextModels),
    ...(cached.tierName ? { tierName: cached.tierName } : {}),
    ...(cached.email ? { email: cached.email } : {}),
    expiresAt: 0,
    failure: null,
  };
  return true;
}

export function resetAntigravityDiscoveryCacheForTest(): void {
  snapshot = undefined;
  discovery = undefined;
  discoveryFailures = undefined;
}

export function recordDiscoveredAntigravityCapabilities(
  providerId: string,
  rawCapabilities: Capabilities,
  accountId?: string,
): void {
  if (!rawCapabilities.availableModels.length) return;
  if (accountId && accountId !== 'default') {
    recordDiscoveredAgyAccountCapabilities(accountId, rawCapabilities);
    return;
  }
  if (providerId !== 'antigravity' && !isAgyPoolAlias(providerId)) return;
  const scope = ownerScopedUserDataPath('antigravity');
  const enriched = enrichAntigravityCapabilities(rawCapabilities);
  const previous = snapshot?.scope === scope ? snapshot : undefined;
  const now = Date.now();
  const prevIds = previous?.capabilities?.availableModels.map(model => model.id).join('\n') ?? '';
  const nextIds = enriched.capabilities.availableModels.map(model => model.id).join('\n');
  snapshot = {
    scope,
    capabilities: enriched.capabilities,
    runtimeVerifiedContextModels: enriched.runtimeVerifiedContextModels,
    ...(previous?.tierName ? { tierName: previous.tierName } : {}),
    ...(previous?.email ? { email: previous.email } : {}),
    expiresAt: now + DISCOVERY_SUCCESS_TTL_MS,
    failure: null,
  };
  discoveryFailures = undefined;
  persistDiscoveredCatalog(
    scope,
    enriched.capabilities,
    enriched.runtimeVerifiedContextModels,
    previous?.tierName,
    previous?.email,
  );
  if (prevIds !== nextIds || previous?.failure) {
    activeCatalog.notifyLocalHarnessProviderChanged();
  }
}

function currentModels() {
  return currentCapabilities()?.availableModels ?? [];
}

function currentCapabilities(): Capabilities | undefined {
  const scope = ownerScopedUserDataPath('antigravity');
  ensureSnapshotHydrated(scope);
  return snapshot?.scope === scope ? snapshot.capabilities : undefined;
}

function currentTierName(): string | undefined {
  const scope = ownerScopedUserDataPath('antigravity');
  ensureSnapshotHydrated(scope);
  return snapshot?.scope === scope ? snapshot.tierName : undefined;
}

export function antigravityAccountEmail(): string | undefined {
  const scope = ownerScopedUserDataPath('antigravity');
  ensureSnapshotHydrated(scope);
  return snapshot?.scope === scope ? snapshot.email : undefined;
}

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

function observedContextWindowsCachePath(): string {
  return ownerScopedUserDataPath('antigravity', 'observed-context-windows.json');
}

export function enrichAntigravityCapabilities(capabilities: Capabilities): {
  capabilities: Capabilities;
  runtimeVerifiedContextModels: ReadonlySet<string>;
} {
  const runtimeVerifiedContextModels = new Set<string>();
  const registry = readActiveModelRegistry();
  const cachePath = observedContextWindowsCachePath();
  const persistedObserved = readPersistedObservedContextWindows(cachePath, MAX_REPORTED_CONTEXT_WINDOW);
  const liveObserved: Array<{ modelId: string; contextWindow: number }> = [];
  const availableModels = capabilities.availableModels.map(model => {
    if (model.contextWindow > 0) {
      runtimeVerifiedContextModels.add(model.id);
      liveObserved.push({ modelId: model.id, contextWindow: model.contextWindow });
      return model;
    }
    const observed = persistedObserved[model.id]?.contextWindow;
    if (observed && Number.isSafeInteger(observed) && observed > 0) {
      runtimeVerifiedContextModels.add(model.id);
      return { ...model, contextWindow: observed };
    }
    const baseWindow = findBaseModel(registry, model.id)?.defaults.contextWindow;
    return baseWindow && Number.isSafeInteger(baseWindow) && baseWindow > 0
      ? { ...model, contextWindow: baseWindow }
      : model;
  });
  if (liveObserved.length > 0) {
    recordPersistedObservedContextWindows(cachePath, liveObserved, MAX_REPORTED_CONTEXT_WINDOW);
  }
  return {
    capabilities: { ...capabilities, availableModels },
    runtimeVerifiedContextModels,
  };
}

const MAX_REPORTED_CONTEXT_WINDOW = 4_000_000;

export function observeAntigravityContextWindow(providerId: string, modelId: string, size: number): void {
  if (!modelId || !Number.isSafeInteger(size) || size <= 0 || size > MAX_REPORTED_CONTEXT_WINDOW) return;
  recordPersistedObservedContextWindows(
    observedContextWindowsCachePath(),
    [{ modelId, contextWindow: size }],
    MAX_REPORTED_CONTEXT_WINDOW,
  );
  let mainChanged = false;
  if (providerId === 'antigravity' || isAgyPoolAlias(providerId)) {
    const scope = ownerScopedUserDataPath('antigravity');
    const models = snapshot?.scope === scope ? snapshot.capabilities?.availableModels : undefined;
    if (snapshot?.scope === scope && snapshot.capabilities && models?.length) {
      const index = models.findIndex(model => model.id === modelId);
      if (index >= 0 && (models[index]!.contextWindow !== size || snapshot.runtimeVerifiedContextModels?.has(modelId) !== true)) {
        const nextVerified = new Set(snapshot.runtimeVerifiedContextModels);
        nextVerified.add(modelId);
        snapshot = {
          ...snapshot,
          capabilities: {
            ...snapshot.capabilities,
            availableModels: models.map((model, i) => (i === index ? { ...model, contextWindow: size } : model)),
          },
          runtimeVerifiedContextModels: nextVerified,
        };
        mainChanged = true;
      }
    }
  }
  const accountChanged = observeAgyAccountContextWindow(providerId, modelId, size);
  if (mainChanged && !accountChanged) activeCatalog.notifyLocalHarnessProviderChanged();
}

export function antigravityModelDiscoveryFailure(): ProviderModelDiscoveryFailure | null {
  return snapshot?.scope === ownerScopedUserDataPath('antigravity') ? snapshot.failure : null;
}

function discoveryFailureKind(error: unknown): ProviderModelDiscoveryFailure['kind'] {
  if (!error || typeof error !== 'object') return 'upstream';
  const failure = error as { message?: string; name?: string; stdout?: string; stderr?: string; code?: string | number; killed?: boolean; signal?: string };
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
  ensureSnapshotHydrated(scope);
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
      const env = { ...configuredEnvironment(), AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
      const rawCapabilities = await probeAntigravityCatalog(bin, probe, env, {
        onMeta: ({ tier, email }) => { discoveredTier = tier?.name; discoveredEmail = email; },
        clientVersion,
      });
      const enriched = enrichAntigravityCapabilities(rawCapabilities);
      capabilities = enriched.capabilities;
      runtimeVerifiedContextModels = enriched.runtimeVerifiedContextModels;
      if (!capabilities.availableModels.length) {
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
    const hasPreviousModels = snapshot?.scope === scope && (snapshot.capabilities?.availableModels.length ?? 0) > 0;
    const retainPrevious = !!(
      failure
      && failure.kind !== 'unauthorized'
      && (discovery.retainOnFailure || hasPreviousModels)
      && snapshot?.scope === scope
    );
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
    if (!failure && capabilities?.availableModels.length) {
      persistDiscoveredCatalog(scope, capabilities, runtimeVerifiedContextModels, discoveredTier, discoveredEmail);
    } else if (failure?.kind === 'unauthorized') {
      clearPersistedDiscoveredCatalog(scope);
    }
    activeCatalog.notifyLocalHarnessProviderChanged();
    return (!failure && !!capabilities?.availableModels.length) || (retainPrevious && !!retainedCapabilities?.availableModels.length);
  })();
  discovery = { scope, token, retainOnFailure: options.force === true, promise };
  void promise.finally(() => { if (discovery?.promise === promise) discovery = undefined; });
  return options.waitForDiscovery ? promise : currentModels().length > 0;
}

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
    try {
      clearPersistedObservedContextWindows(observedContextWindowsCachePath());
      clearPersistedDiscoveredCatalog();
      await changeAgyAccount('logout');
    }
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
  reviewAutoPermissionAction?: AgentDeps['reviewAutoPermissionAction'],
  listSessionSkills?: AntigravityAgentDeps['listSessionSkills'],
  appVersion?: string,
  turnChangeCapture?: AgentDeps['turnChangeCapture'],
) {
  clientVersion = appVersion;
  executable = binaryPath();
  if (!executable) return null;
  const pool = ensureWarmPool(logger);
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
    onAccountInvalidated: (accountId, reason) => {
      pool.invalidateAccount(accountId, reason, { rebuild: reason === 'account-login' });
    },
  });
  return new AntigravityAgent({
    binaryPath: executable,
    ...(appVersion ? { clientVersion: appVersion } : {}),
    onTurnSettled: invalidateAntigravityQuota,
    observeContextWindow: observeAntigravityContextWindow,
    onCapabilitiesDiscovered: recordDiscoveredAntigravityCapabilities,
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
    async prepareAcp(opts, memory): Promise<AgyPreparedBridge> {
      if (!opts.sessionId) throw new Error('Antigravity requires a saved task.');
      const sessionId = opts.sessionId;
      const owner = getActiveAppSession().generation;
      const account = opts[NATIVE_SUBSCRIPTION_ACCOUNT];
      account?.assertCurrent?.();
      const accountId = resolveAgyTaskAccountId(account);

      const createMcpBridge = async () => {
        const cliVersion = await readAntigravityCliVersion(executable);
        return getPiExtraSpawnConfig(
          providers,
          logger,
          agyMcpBridgeContext(opts, memory, { nativeLazyMcp: agySupportsNativeLazyMcp(cliVersion) }),
        );
      };
      let sharedMcpBridgePromise: ReturnType<typeof createMcpBridge> | undefined = opts.deviceHosted
        ? undefined
        : createMcpBridge();
      const takeMcpBridge = () => {
        const pending = sharedMcpBridgePromise;
        sharedMcpBridgePromise = undefined;
        return pending ?? createMcpBridge();
      };
      const disposePendingBridge = async (pending: ReturnType<typeof createMcpBridge> | undefined) => {
        if (!pending) return;
        const resolved = await pending.catch(() => undefined);
        resolved?.disposeSessionCtx?.();
      };

      const prepareCold = async (warmReason: string): Promise<AgyPreparedBridge> => {
        const stateDir = antigravityStateDir(sessionId, opts.workingDir);
        const release = retainAntigravityTaskState(sessionId);
        const bridgePromise = opts.deviceHosted ? undefined : takeMcpBridge();
        try {
          const [accountEnv, bridge] = await Promise.all([
            (async () => {
              await mkdir(stateDir, { mode: 0o700, recursive: true });
              if (owner !== getActiveAppSession().generation) throw new Error('The Agy task owner changed during startup.');
              account?.assertCurrent?.();
              return prepareAgyTaskAccount(stateDir, account);
            })(),
            bridgePromise ?? Promise.resolve(undefined),
          ]);
          if (owner !== getActiveAppSession().generation) {
            throw new Error('The Agy task owner changed during startup.');
          }
          const env = accountEnv ? { env: accountEnv } : {};
          if (opts.deviceHosted) {
            return {
              stateDir,
              accountId,
              dispose: release,
              servers: [],
              warmOutcome: { hit: false, reason: warmReason },
              onSessionStarted: () => pool.noteTaskSuccess(accountId),
              ...env,
            };
          }
          const transport = bridge?.mcpBridge;
          return {
            stateDir,
            accountId,
            ...env,
            warmOutcome: { hit: false, reason: warmReason },
            onSessionStarted: () => pool.noteTaskSuccess(accountId),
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
          await disposePendingBridge(bridgePromise);
          release();
          throw error;
        }
      };

      const warmEligible = !opts.deviceHosted
        && !opts.resumeSessionId
        && !(opts.extraDirs && opts.extraDirs.length > 0);
      if (!warmEligible) {
        const reason = opts.deviceHosted ? 'hosted' : opts.resumeSessionId ? 'resume' : 'extra-dirs';
        return prepareCold(reason);
      }

      let claimed: Awaited<ReturnType<typeof pool.claim>>;
      try {
        const fingerprint = await resolveWarmAccountFingerprint(accountId);
        if (!fingerprint) return prepareCold('no-fingerprint');
        claimed = await pool.claim({ accountId, fingerprint, ownerGeneration: owner });
      } catch (error) {
        await disposePendingBridge(sharedMcpBridgePromise);
        sharedMcpBridgePromise = undefined;
        throw error;
      }
      if (!claimed.hit) return prepareCold(claimed.reason);

      const release = retainAntigravityTaskState(sessionId);
      const bridgePromise = takeMcpBridge();
      try {
        if (owner !== getActiveAppSession().generation) {
          throw new Error('The Agy task owner changed during startup.');
        }
        account?.assertCurrent?.();
        const [stateDir, bridge] = await Promise.all([
          bindAntigravityWarmStateDir(sessionId, opts.workingDir, claimed.slot.slotId),
          bridgePromise,
        ]);
        if (owner !== getActiveAppSession().generation) {
          throw new Error('The Antigravity task owner changed during ACP setup.');
        }
        const transport = bridge?.mcpBridge;
        return {
          stateDir,
          accountId,
          ...(claimed.slot.env ? { env: claimed.slot.env } : {}),
          prewarmed: {
            endpoint: claimed.slot.endpoint,
            preinitialized: claimed.slot.preinitialized,
            logCursor: claimed.slot.logCursor,
          },
          warmOutcome: { hit: true, reason: claimed.reason },
          onSessionStarted: () => pool.noteTaskSuccess(accountId),
          discardPrewarmed: async () => {
            await unbindAntigravityWarmStateDir(sessionId, opts.workingDir);
          },
          fallbackColdPrepare: async () => {
            await unbindAntigravityWarmStateDir(sessionId, opts.workingDir);
            return prepareCold('fallback-after-warm-failure');
          },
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
        await disposePendingBridge(bridgePromise);
        await claimed.slot.preinitialized.close().catch(() => {});
        await claimed.slot.endpoint.transport.close().catch(() => {});
        await unbindAntigravityWarmStateDir(sessionId, opts.workingDir).catch(() => {});
        await rm(claimed.slot.stateDir, { recursive: true, force: true }).catch(() => {});
        release();
        throw error;
      }
    },
  });
}
