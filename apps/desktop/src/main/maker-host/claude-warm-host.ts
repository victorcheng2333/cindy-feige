import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

import {
  applyClaudeContextWindow,
  CLAUDE_SUBSCRIPTION_ENTRYPOINT,
  claudeHostedWarmFingerprintParts,
  claudeLongLivedTokenFile,
  claudeLongLivedTokenFileVersion,
  claudeSubagentModelWithContextWindow,
  cleanProcessEnv,
  computeClaudeHostedWarmFingerprint,
  prepareManagedSkillPlugins,
  spawnClaudeHostedWarmSlot,
  type AgentDeps,
  type AgentRuntimeConfig,
  type ClaudeHostedWarmFingerprintInput,
  type ClaudeHostedWarmPoolAdapter,
  type ClaudeHostedWarmSlotInstance,
} from '@cindy/maker-core';

import {
  getActiveAppSession,
  onAppSessionCommitted,
  onAppSessionInvalidated,
  ownerScopedUserDataPath,
} from '../appSessionState.js';
import {
  createHostMemorySampler,
  evaluateMemoryPressure,
  resolveIdleResidentReclaimPolicy,
} from '../remote-agent/host/idleReclaimPolicy.js';
import { computeManagedSkillsSignature, managedSkillDigest } from '../remote-agent/managedSkillDigest.js';
import {
  claudeAccountHome,
  claudeAccountState,
  listWarmClaudeAccountProviderIds,
  onClaudeAccountKeepWarmChanged,
} from './claude-account-auth.js';
import { readNativeAccount } from '../subscription-accounts/nativeCli.js';
import {
  onSubscriptionAccountsChanged,
  setClaudeWarmSlotAvailabilityCheck,
  setLegacyClaudeWarmProviderIdsReader,
} from '../subscription-accounts/runtime.js';
import { accountDirectory, readPool } from '../subscription-accounts/store.js';
import { subscribeSleepState } from '../sleepAware.js';
import {
  CLAUDE_WARM_DEFAULT_MAX_SLOTS,
  ClaudeHostedWarmPool,
} from './claude-warm-pool.js';
import { REMOTE_CLAUDE_DEFAULT_CONTEXT_WINDOW } from './sessionContextBudgetCore.js';

const WARM_POOL_BOOT_DELAY_MS = 2_000;
const WARM_POOL_MEMORY_READ_TIMEOUT_MS = 2_000;
const CLAUDE_WARM_MCP_TIMEOUT_MS = 120_000;
const CLAUDE_WARM_SPARES_DIR = 'claude-warm-spares';
const CLAUDE_WARM_MANAGED_PLUGINS_DIR = 'claude-warm-managed-plugins';
const CLAUDE_WARM_MAX_PLUGIN_SNAPSHOTS = 4;
const LEGACY_CLAUDE_ACCOUNT_PREFIX = 'claude-account:';
const SHA256_HEX = /^[0-9a-f]{64}$/;

function parseLegacyClaudeWarmAccountId(accountId: string): string | null {
  return accountId.startsWith(LEGACY_CLAUDE_ACCOUNT_PREFIX)
    ? accountId.slice(LEGACY_CLAUDE_ACCOUNT_PREFIX.length) || null
    : null;
}

export interface DesktopClaudeWarmHostDeps {
  getBinaryPath: () => string | undefined;
  runtimeConfig: AgentRuntimeConfig;
  logger: AgentDeps['logger'];
  getManagedSkills?: AgentDeps['getManagedSkills'];
  getNetworkEnv?: () => Promise<Record<string, string>>;
  resolveSubagentContextWindow?: (model: string) => number | undefined;
  registerLocalAgentProcess?: AgentDeps['registerLocalAgentProcess'];
}

let warmPool: ClaudeHostedWarmPool | undefined;
let warmPoolBootTimer: ReturnType<typeof setTimeout> | undefined;
let warmPoolLifecycleSubscribed = false;
let orphanSweepScheduled = false;
let activeDeps: DesktopClaudeWarmHostDeps | undefined;
let activeHostedPluginsSignature: string | undefined;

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

function readDesiredWarmClaudeAccounts(): string[] {
  const desired: string[] = [];
  try {
    const pool = readPool('anthropic');
    if (pool && !pool.disconnected) {
      for (const account of pool.accounts) {
        if (account.keepWarm === true && !account.paused) desired.push(account.id);
      }
    }
  } catch {
  }
  for (const providerId of listWarmClaudeAccountProviderIds()) {
    desired.push(`${LEGACY_CLAUDE_ACCOUNT_PREFIX}${providerId}`);
  }
  return desired;
}

async function computeBinaryStatKey(bin: string): Promise<string> {
  const info = await stat(bin, { bigint: true }).catch(() => null);
  if (!info) return 'missing';
  return `${info.mtimeMs}:${info.size}:${info.ino}`;
}

function resolveAccountConfigDir(accountId: string): string | null {
  const legacyProviderId = parseLegacyClaudeWarmAccountId(accountId);
  if (legacyProviderId) {
    try {
      return claudeAccountHome(legacyProviderId);
    } catch {
      return null;
    }
  }
  try {
    return accountDirectory('anthropic', accountId);
  } catch {
    return accountId === 'default' ? path.join(os.homedir(), '.claude') : null;
  }
}

export async function buildWarmHostedClaudeEnv(
  accountId: string,
  configDir: string,
  runtimeConfig: AgentRuntimeConfig,
  deps?: Pick<DesktopClaudeWarmHostDeps, 'getNetworkEnv' | 'resolveSubagentContextWindow'>,
): Promise<Record<string, string>> {
  const legacyProviderId = parseLegacyClaudeWarmAccountId(accountId);
  const sessionProviderId = legacyProviderId ?? 'anthropic';
  const env = cleanProcessEnv();
  const behaviorFlags = typeof runtimeConfig.behaviorFlags === 'function'
    ? runtimeConfig.behaviorFlags({
        credentialMode: 'oauth-bearer',
        sessionProviderId,
        spawnMode: 'local',
      })
    : runtimeConfig.behaviorFlags;
  if (behaviorFlags) Object.assign(env, behaviorFlags);
  if (runtimeConfig.resolveClaudeToolSearch) {
    env.ENABLE_TOOL_SEARCH = await runtimeConfig.resolveClaudeToolSearch({
      credentialMode: 'oauth-bearer',
      sessionProviderId,
      spawnMode: 'local',
    });
  }
  delete env.ANTHROPIC_BASE_URL;
  if (deps?.getNetworkEnv) {
    Object.assign(env, await deps.getNetworkEnv().catch(() => ({})));
  }
  delete env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST;
  if (legacyProviderId || accountId !== 'default') {
    env.CLAUDE_CONFIG_DIR = configDir;
  }
  const subagentDefault = (runtimeConfig.subagentModelForRoute
    ? runtimeConfig.subagentModelForRoute(sessionProviderId, 'oauth-bearer')
    : runtimeConfig.subagentModel)?.trim();
  if (subagentDefault) {
    env.CLAUDE_CODE_SUBAGENT_MODEL = claudeSubagentModelWithContextWindow(
      subagentDefault,
      deps?.resolveSubagentContextWindow?.(subagentDefault),
    );
  }
  applyClaudeContextWindow(env, REMOTE_CLAUDE_DEFAULT_CONTEXT_WINDOW, runtimeConfig.autoCompactThresholdPct);
  env.CLAUDE_CODE_ENTRYPOINT = CLAUDE_SUBSCRIPTION_ENTRYPOINT;
  env.CLAUDE_CODE_DISABLE_CRON = '1';
  if (env.DISABLE_ERROR_REPORTING === undefined) env.DISABLE_ERROR_REPORTING = '1';
  if (env.OTEL_SDK_DISABLED === undefined) env.OTEL_SDK_DISABLED = 'true';
  if (env.PYTHONUTF8 === undefined) env.PYTHONUTF8 = '1';
  if (env.PYTHONIOENCODING === undefined) env.PYTHONIOENCODING = 'utf-8';
  if (env.CLAUDE_ENABLE_STREAM_WATCHDOG === undefined) env.CLAUDE_ENABLE_STREAM_WATCHDOG = 'true';
  if (env.CLAUDE_STREAM_IDLE_TIMEOUT_MS === undefined) env.CLAUDE_STREAM_IDLE_TIMEOUT_MS = '300000';
  if (env.API_TIMEOUT_MS === undefined) env.API_TIMEOUT_MS = '900000';
  if (!env.MCP_TIMEOUT) env.MCP_TIMEOUT = String(CLAUDE_WARM_MCP_TIMEOUT_MS);
  return env;
}

function warmSparesRoot(): string {
  return ownerScopedUserDataPath(CLAUDE_WARM_SPARES_DIR);
}

function warmManagedPluginsRoot(): string {
  return ownerScopedUserDataPath(CLAUDE_WARM_MANAGED_PLUGINS_DIR);
}

async function readCachedHostedManagedPlugins(): Promise<{ signature: string; roots: string[] } | null> {
  let root: string;
  try {
    root = warmManagedPluginsRoot();
  } catch {
    return null;
  }
  let signature = activeHostedPluginsSignature;
  if (!signature) {
    try {
      const raw = JSON.parse(await readFile(path.join(root, 'active-signature.json'), 'utf8')) as { signature?: unknown };
      if (typeof raw?.signature === 'string' && SHA256_HEX.test(raw.signature)) {
        signature = raw.signature;
        activeHostedPluginsSignature = signature;
      }
    } catch {
      return null;
    }
  }
  if (!signature || !SHA256_HEX.test(signature)) return null;
  const snapshotDir = path.join(root, signature);
  let entries: string[];
  try {
    entries = await readdir(snapshotDir);
  } catch {
    return null;
  }
  const roots: string[] = [];
  for (const name of entries.sort()) {
    if (name.startsWith('.')) continue;
    const candidate = path.join(snapshotDir, name);
    const info = await stat(candidate, { bigint: true }).catch(() => null);
    if (info?.isDirectory()) roots.push(candidate);
  }
  return roots.length ? { signature, roots } : null;
}

export async function rememberHostedClaudeManagedPlugins(
  signature: string,
  pluginRoots: readonly string[],
): Promise<void> {
  if (!SHA256_HEX.test(signature) || !pluginRoots.length) return;
  let root: string;
  try {
    root = warmManagedPluginsRoot();
  } catch {
    return;
  }
  const targetDir = path.join(root, signature);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const existing = await stat(targetDir, { bigint: true }).catch(() => null);
  if (!existing?.isDirectory()) {
    const tmpDir = path.join(root, `.tmp-${signature}-${randomUUID()}`);
    try {
      await mkdir(tmpDir, { recursive: true, mode: 0o700 });
      for (const sourceRoot of pluginRoots) {
        const pluginName = path.basename(sourceRoot);
        if (!pluginName || pluginName === '.' || pluginName === '..' || pluginName.startsWith('.')) continue;
        await cp(sourceRoot, path.join(tmpDir, pluginName), { recursive: true, dereference: true });
      }
      await rename(tmpDir, targetDir).catch(async () => {
        await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
      });
    } catch {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
      return;
    }
  }
  let previous = activeHostedPluginsSignature;
  if (!previous) {
    try {
      const raw = JSON.parse(await readFile(path.join(root, 'active-signature.json'), 'utf8')) as { signature?: unknown };
      if (typeof raw?.signature === 'string' && SHA256_HEX.test(raw.signature)) previous = raw.signature;
    } catch {
      previous = undefined;
    }
  }
  activeHostedPluginsSignature = signature;
  await writeFile(
    path.join(root, 'active-signature.json'),
    JSON.stringify({ signature, updatedAt: Date.now() }),
    { mode: 0o600 },
  ).catch(() => undefined);
  const entries = await readdir(root).catch(() => [] as string[]);
  const snapshots: Array<{ name: string; mtimeMs: number }> = [];
  for (const name of entries) {
    if (!SHA256_HEX.test(name) || name === signature) continue;
    const info = await stat(path.join(root, name), { bigint: true }).catch(() => null);
    if (info?.isDirectory()) snapshots.push({ name, mtimeMs: Number(info.mtimeMs) });
  }
  if (snapshots.length >= CLAUDE_WARM_MAX_PLUGIN_SNAPSHOTS) {
    snapshots.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const stale of snapshots.slice(0, snapshots.length - (CLAUDE_WARM_MAX_PLUGIN_SNAPSHOTS - 1))) {
      await rm(path.join(root, stale.name), { recursive: true, force: true }).catch(() => undefined);
    }
  }
  if (previous !== signature) {
    warmPool?.invalidateAll('managed-skills-signature-updated');
  }
}

async function sweepOrphanedClaudeWarmDirs(activeSlotIds: ReadonlySet<string>): Promise<number> {
  const root = warmSparesRoot();
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of entries) {
    if (activeSlotIds.has(name)) continue;
    await rm(path.join(root, name), { recursive: true, force: true }).catch(() => undefined);
    removed += 1;
  }
  return removed;
}

async function loadWarmManagedSkills(
  deps: DesktopClaudeWarmHostDeps,
): Promise<{
  cachedRoots?: string[];
  skills: Awaited<ReturnType<NonNullable<AgentDeps['getManagedSkills']>>>;
  signature: string;
}> {
  const cached = await readCachedHostedManagedPlugins();
  if (cached) {
    return { cachedRoots: cached.roots, skills: [], signature: cached.signature };
  }
  if (!deps.getManagedSkills) return { skills: [], signature: '' };
  try {
    const skills = await deps.getManagedSkills();
    const entries: Array<[string, string]> = [];
    for (const skill of skills) {
      if (!skill.path || !skill.claudeCommandName) continue;
      const digest = await managedSkillDigest(path.dirname(skill.path));
      if (digest) entries.push([skill.claudeCommandName, digest]);
    }
    return { skills, signature: computeManagedSkillsSignature(entries) };
  } catch {
    return { skills: [], signature: '' };
  }
}

async function resolveWarmAccountFingerprintInput(
  accountId: string,
): Promise<ClaudeHostedWarmFingerprintInput | null> {
  const deps = activeDeps;
  if (!deps) return null;
  let bin: string | undefined;
  try {
    bin = deps.getBinaryPath();
  } catch {
    return null;
  }
  if (!bin) return null;
  const configDir = resolveAccountConfigDir(accountId);
  if (!configDir) return null;
  const ownerGeneration = getActiveAppSession().generation;
  const [binaryStatKey, env, managed] = await Promise.all([
    computeBinaryStatKey(bin),
    buildWarmHostedClaudeEnv(accountId, configDir, deps.runtimeConfig, deps),
    loadWarmManagedSkills(deps),
  ]);
  const tokenSource = process.platform === 'win32' ? 'settings' : 'descriptor';
  const oauthTokenVersion = claudeLongLivedTokenFileVersion(tokenSource, configDir) ?? null;
  return {
    ownerGeneration,
    accountId,
    binaryPath: bin,
    binaryStatKey,
    configDir,
    oauthTokenVersion,
    managedSkillsSignature: managed.signature,
    env,
  };
}

async function resolveWarmAccountFingerprint(accountId: string): Promise<string | null> {
  const input = await resolveWarmAccountFingerprintInput(accountId);
  return input ? computeClaudeHostedWarmFingerprint(input) : null;
}

async function resolveWarmAccountFingerprintParts(accountId: string): Promise<Record<string, string> | null> {
  const input = await resolveWarmAccountFingerprintInput(accountId);
  return input ? claudeHostedWarmFingerprintParts(input) : null;
}

function syncWarmPoolFromConfig(): void {
  if (!warmPool) return;
  warmPool.syncDesiredAccounts(readDesiredWarmClaudeAccounts());
}

export function invalidateClaudeWarmPool(reason: string, options?: { rebuild?: boolean }): void {
  warmPool?.invalidateAll(reason, options);
}

export function invalidateClaudeWarmAccount(accountId: string, reason: string, options?: { rebuild?: boolean }): void {
  warmPool?.invalidateAccount(accountId, reason, options);
}

export async function disposeClaudeWarmPool(): Promise<void> {
  if (warmPoolBootTimer) {
    clearTimeout(warmPoolBootTimer);
    warmPoolBootTimer = undefined;
  }
  setClaudeWarmSlotAvailabilityCheck(undefined);
  setLegacyClaudeWarmProviderIdsReader(undefined);
  const active = warmPool;
  warmPool = undefined;
  await active?.dispose();
}

function ensureWarmPool(deps: DesktopClaudeWarmHostDeps): ClaudeHostedWarmPool {
  activeDeps = deps;
  if (!warmPool) {
    warmPool = new ClaudeHostedWarmPool({
      maxSlots: CLAUDE_WARM_DEFAULT_MAX_SLOTS,
      logger: deps.logger,
      isMemoryPressured: createWarmPoolMemoryPressureCheck(),
      getOwnerGeneration: () => getActiveAppSession().generation,
      resolveAccountFingerprint: (accountId) => resolveWarmAccountFingerprint(accountId),
      resolveAccountFingerprintParts: (accountId) => resolveWarmAccountFingerprintParts(accountId),
      spawnWarmSlot: async ({ accountId, slotId, ownerGeneration, signal }): Promise<ClaudeHostedWarmSlotInstance> => {
        const currentDeps = activeDeps ?? deps;
        const bin = currentDeps.getBinaryPath();
        if (!bin) throw new Error('Claude Code binary is unavailable.');
        const configDir = resolveAccountConfigDir(accountId);
        if (!configDir) throw new Error('Claude account is unavailable.');
        const legacyProviderId = parseLegacyClaudeWarmAccountId(accountId);
        if (legacyProviderId) {
          const auth = claudeAccountState(legacyProviderId);
          if (!auth.authenticated) {
            const reason = 'errorReason' in auth ? auth.errorReason : undefined;
            throw new Error(`Claude account is not logged in (${reason ?? 'signed_out'}).`);
          }
        } else {
          const auth = await readNativeAccount('anthropic', configDir);
          if (!auth.authenticated) {
            throw new Error(`Claude account is not logged in (${auth.errorReason ?? 'signed_out'}).`);
          }
        }
        signal.throwIfAborted();
        if (ownerGeneration !== getActiveAppSession().generation) {
          throw new Error('The Claude warm slot owner changed.');
        }
        const [env, managed] = await Promise.all([
          buildWarmHostedClaudeEnv(accountId, configDir, currentDeps.runtimeConfig, currentDeps),
          loadWarmManagedSkills(currentDeps),
        ]);
        const preparedPlugins = managed.cachedRoots?.length
          ? { roots: managed.cachedRoots, dispose: async () => {} }
          : managed.skills.length
            ? await prepareManagedSkillPlugins(managed.skills)
            : undefined;
        const parkingDir = path.join(warmSparesRoot(), slotId);
        await mkdir(parkingDir, { recursive: true, mode: 0o700 });
        signal.throwIfAborted();
        try {
          return await spawnClaudeHostedWarmSlot({
            slotId,
            accountId,
            parkingDir,
            binaryPath: bin,
            env,
            ...(preparedPlugins?.roots.length ? { plugins: preparedPlugins.roots } : {}),
            oauthTokenFile: claudeLongLivedTokenFile(configDir),
            registerProcess: (pid) =>
              currentDeps.registerLocalAgentProcess?.({
                pid,
                kind: 'claude',
                role: 'control-plane-service',
                sessionId: null,
              }),
            ...(preparedPlugins ? { onDispose: () => preparedPlugins.dispose() } : {}),
            signal,
          });
        } catch (error) {
          await preparedPlugins?.dispose().catch(() => undefined);
          throw error;
        }
      },
    });
  }

  setClaudeWarmSlotAvailabilityCheck((accountId) => warmPool?.hasReadySlot(accountId) ?? false);
  setLegacyClaudeWarmProviderIdsReader(listWarmClaudeAccountProviderIds);

  if (!warmPoolLifecycleSubscribed) {
    warmPoolLifecycleSubscribed = true;
    onSubscriptionAccountsChanged((providerId, resetAccountId, change) => {
      if (providerId !== 'anthropic' || change === 'usage' || change === 'load') return;
      if (resetAccountId) {
        warmPool?.invalidateAccount(resetAccountId, 'account-changed');
      }
      syncWarmPoolFromConfig();
    });
    onClaudeAccountKeepWarmChanged((providerId) => {
      warmPool?.invalidateAccount(`${LEGACY_CLAUDE_ACCOUNT_PREFIX}${providerId}`, 'account-changed');
      syncWarmPoolFromConfig();
    });
    subscribeSleepState((state) => {
      if (state === 'awake') warmPool?.handleSystemResume();
    });
    onAppSessionInvalidated(() => {
      activeHostedPluginsSignature = undefined;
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

  if (!orphanSweepScheduled) {
    orphanSweepScheduled = true;
    const timer = setTimeout(() => {
      void sweepOrphanedClaudeWarmDirs(warmPool?.activeSlotIds() ?? new Set())
        .then((removed) => {
          if (removed > 0) {
            deps.logger.info('Removed orphaned Claude warm directories', { removed });
          }
        })
        .catch(() => undefined)
        .finally(() => {
          if (warmPoolBootTimer) clearTimeout(warmPoolBootTimer);
          warmPoolBootTimer = setTimeout(() => {
            warmPoolBootTimer = undefined;
            syncWarmPoolFromConfig();
          }, WARM_POOL_BOOT_DELAY_MS);
          warmPoolBootTimer.unref?.();
        });
    }, 5_000);
    timer.unref?.();
  }

  return warmPool;
}

const SCOPED_CLAUDE_ACCOUNT_ID = /^[a-f0-9]{12}:anthropic:(.+)$/;

export function normalizeWarmClaudeAccountId(rawAccountId: string): string {
  const match = SCOPED_CLAUDE_ACCOUNT_ID.exec(rawAccountId);
  return match ? match[1] : rawAccountId;
}

export function createDesktopClaudeHostedWarmPoolAdapter(
  deps: DesktopClaudeWarmHostDeps,
): ClaudeHostedWarmPoolAdapter {
  const pool = ensureWarmPool(deps);
  return {
    async claim(request) {
      const accountId = normalizeWarmClaudeAccountId(request.accountId);
      const ownerGeneration = getActiveAppSession().generation;
      const binaryStatKey = await computeBinaryStatKey(request.binaryPath);
      const fingerprintInput: ClaudeHostedWarmFingerprintInput = {
        ownerGeneration,
        accountId,
        binaryPath: request.binaryPath,
        binaryStatKey,
        configDir: request.configDir,
        oauthTokenVersion: request.oauthTokenVersion,
        managedSkillsSignature: request.managedSkillsSignature ?? '',
        env: request.env,
      };
      return pool.claim({
        accountId,
        fingerprint: computeClaudeHostedWarmFingerprint(fingerprintInput),
        fingerprintParts: claudeHostedWarmFingerprintParts(fingerprintInput),
        ownerGeneration,
      });
    },
    noteSessionCommitted(accountId) {
      pool.noteSessionCommitted(normalizeWarmClaudeAccountId(accountId));
    },
  };
}
