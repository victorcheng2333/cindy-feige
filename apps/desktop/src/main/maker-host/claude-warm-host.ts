import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  CLAUDE_SUBSCRIPTION_ENTRYPOINT,
  claudeLongLivedTokenFile,
  claudeLongLivedTokenFileVersion,
  cleanProcessEnv,
  computeClaudeHostedWarmFingerprint,
  prepareManagedSkillPlugins,
  spawnClaudeHostedWarmSlot,
  type AgentDeps,
  type AgentRuntimeConfig,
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
import { readNativeAccount } from '../subscription-accounts/nativeCli.js';
import { onSubscriptionAccountsChanged } from '../subscription-accounts/runtime.js';
import { accountDirectory, readPool } from '../subscription-accounts/store.js';
import { subscribeSleepState } from '../sleepAware.js';
import {
  CLAUDE_WARM_DEFAULT_MAX_SLOTS,
  ClaudeHostedWarmPool,
} from './claude-warm-pool.js';

const WARM_POOL_BOOT_DELAY_MS = 2_000;
const WARM_POOL_MEMORY_READ_TIMEOUT_MS = 2_000;
const CLAUDE_WARM_MCP_TIMEOUT_MS = 120_000;
const CLAUDE_WARM_SPARES_DIR = 'claude-warm-spares';

export interface DesktopClaudeWarmHostDeps {
  getBinaryPath: () => string | undefined;
  runtimeConfig: AgentRuntimeConfig;
  logger: AgentDeps['logger'];
  getManagedSkills?: AgentDeps['getManagedSkills'];
  registerLocalAgentProcess?: AgentDeps['registerLocalAgentProcess'];
}

let warmPool: ClaudeHostedWarmPool | undefined;
let warmPoolBootTimer: ReturnType<typeof setTimeout> | undefined;
let warmPoolLifecycleSubscribed = false;
let orphanSweepScheduled = false;
let activeDeps: DesktopClaudeWarmHostDeps | undefined;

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
  try {
    const pool = readPool('anthropic');
    if (!pool || pool.disconnected) return [];
    return pool.accounts
      .filter((account) => account.keepWarm === true && !account.paused)
      .map((account) => account.id);
  } catch {
    return [];
  }
}

async function computeBinaryStatKey(bin: string): Promise<string> {
  const info = await stat(bin, { bigint: true }).catch(() => null);
  if (!info) return 'missing';
  return `${info.mtimeMs}:${info.size}:${info.ino}`;
}

function resolveAccountConfigDir(accountId: string): string | null {
  try {
    return accountDirectory('anthropic', accountId);
  } catch {
    return accountId === 'default' ? path.join(os.homedir(), '.claude') : null;
  }
}

async function buildWarmHostedClaudeEnv(
  accountId: string,
  configDir: string,
  runtimeConfig: AgentRuntimeConfig,
): Promise<Record<string, string>> {
  const env = cleanProcessEnv();
  const behaviorFlags = typeof runtimeConfig.behaviorFlags === 'function'
    ? runtimeConfig.behaviorFlags({
        credentialMode: 'oauth-bearer',
        sessionProviderId: 'anthropic',
        spawnMode: 'local',
      })
    : runtimeConfig.behaviorFlags;
  if (behaviorFlags) Object.assign(env, behaviorFlags);
  if (runtimeConfig.resolveClaudeToolSearch) {
    env.ENABLE_TOOL_SEARCH = await runtimeConfig.resolveClaudeToolSearch({
      credentialMode: 'oauth-bearer',
      sessionProviderId: 'anthropic',
      spawnMode: 'local',
    });
  }
  delete env.ANTHROPIC_BASE_URL;
  delete env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST;
  if (accountId !== 'default') {
    env.CLAUDE_CONFIG_DIR = configDir;
  }
  const subagentDefault = (runtimeConfig.subagentModelForRoute
    ? runtimeConfig.subagentModelForRoute('anthropic', 'oauth-bearer')
    : runtimeConfig.subagentModel)?.trim();
  if (subagentDefault) env.CLAUDE_CODE_SUBAGENT_MODEL = subagentDefault;
  env.CLAUDE_CODE_ENTRYPOINT = CLAUDE_SUBSCRIPTION_ENTRYPOINT;
  if (!env.MCP_TIMEOUT) env.MCP_TIMEOUT = String(CLAUDE_WARM_MCP_TIMEOUT_MS);
  return env;
}

function warmSparesRoot(): string {
  return ownerScopedUserDataPath(CLAUDE_WARM_SPARES_DIR);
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
  skills: Awaited<ReturnType<NonNullable<AgentDeps['getManagedSkills']>>>;
  signature: string;
}> {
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

async function resolveWarmAccountFingerprint(accountId: string): Promise<string | null> {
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
    buildWarmHostedClaudeEnv(accountId, configDir, deps.runtimeConfig),
    loadWarmManagedSkills(deps),
  ]);
  const tokenSource = process.platform === 'win32' ? 'settings' : 'descriptor';
  const oauthTokenVersion = claudeLongLivedTokenFileVersion(tokenSource, configDir) ?? null;
  return computeClaudeHostedWarmFingerprint({
    ownerGeneration,
    accountId,
    binaryPath: bin,
    binaryStatKey,
    configDir,
    oauthTokenVersion,
    managedSkillsSignature: managed.signature,
    env,
  });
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
      spawnWarmSlot: async ({ accountId, slotId, ownerGeneration, signal }): Promise<ClaudeHostedWarmSlotInstance> => {
        const currentDeps = activeDeps ?? deps;
        const bin = currentDeps.getBinaryPath();
        if (!bin) throw new Error('Claude Code binary is unavailable.');
        const configDir = resolveAccountConfigDir(accountId);
        if (!configDir) throw new Error('Claude account is unavailable.');
        const auth = await readNativeAccount('anthropic', configDir);
        if (!auth.authenticated) {
          throw new Error(`Claude account is not logged in (${auth.errorReason ?? 'signed_out'}).`);
        }
        signal.throwIfAborted();
        if (ownerGeneration !== getActiveAppSession().generation) {
          throw new Error('The Claude warm slot owner changed.');
        }
        const [env, managed] = await Promise.all([
          buildWarmHostedClaudeEnv(accountId, configDir, currentDeps.runtimeConfig),
          loadWarmManagedSkills(currentDeps),
        ]);
        const preparedPlugins = managed.skills.length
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

  if (!warmPoolLifecycleSubscribed) {
    warmPoolLifecycleSubscribed = true;
    onSubscriptionAccountsChanged((providerId, resetAccountId, change) => {
      if (providerId !== 'anthropic' || change === 'usage' || change === 'load') return;
      if (resetAccountId) {
        warmPool?.invalidateAccount(resetAccountId, 'account-changed');
      }
      syncWarmPoolFromConfig();
    });
    subscribeSleepState((state) => {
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
      const fingerprint = computeClaudeHostedWarmFingerprint({
        ownerGeneration,
        accountId,
        binaryPath: request.binaryPath,
        binaryStatKey,
        configDir: request.configDir,
        oauthTokenVersion: request.oauthTokenVersion,
        managedSkillsSignature: request.managedSkillsSignature ?? '',
        env: request.env,
      });
      return pool.claim({
        accountId,
        fingerprint,
        ownerGeneration,
      });
    },
    noteSessionCommitted(accountId) {
      pool.noteSessionCommitted(normalizeWarmClaudeAccountId(accountId));
    },
  };
}
