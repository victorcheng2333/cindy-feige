import { performance } from 'node:perf_hooks';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  AgentStartupCleanupPendingError,
  AgentStartupStoppedError,
  BaseAgent,
  TurnPermissionPolicyUnsupportedError,
  isolatedBotProfile,
  type AgentDeps,
  type AgentSessionHandle,
  type SendOptions,
  type StartSessionOptions,
} from '../base-agent.js';
import type { Capabilities } from '../../types/capabilities.js';
import type { Effort, PermissionMode } from '../../types/common.js';
import { isTerminalAgentErrorEvent, type AgentEvent } from '../../types/events.js';
import type { AgentBuiltinCommand, ListAgentSkillsOptions, ListAgentSkillsResult } from '../../types/palette.js';
import { ANTIGRAVITY_AGENT_COMMANDS } from './commands.js';
import {
  collectPluginEngineSkillNames,
  formatPluginEngineSkillList,
  type PluginEngineBriefingSkill,
} from '../acp/briefing.js';
import { expandPluginEngineSkillInvocation } from '../acp/skill-invocation.js';
import {
  appendAutoReviewUserIntent,
  createAutoReviewActionContext,
  createAutoReviewAgentTextTracker,
  isAutoReviewNewUserInput,
  normalizeAutoReviewUserIntent,
  resolveAutoReviewDecision,
  withAutoReviewContext,
  type AutoReviewDecision,
  type AutoReviewUserIntent,
} from '../shared/auto-review-decision.js';
import type { ReviewableAction } from '../shared/auto-review.js';
import { deviceHostedGhostRoster } from '../shared/device-hosted.js';
import { normalizeAcpToolForAutoReview } from '../agy-acp/auto-review-policy.js';
import { openAcpSession, type AcpSession, type PreinitializedAcpConnection } from '../agy-acp/session.js';
import { AcpConnectionClosedError, AcpRequestTimeoutError } from '../agy-acp/connection.js';
import { asRecord, type AcpAntigravityTier, type AcpMcpServer } from '../agy-acp/protocol.js';
import { agyClientInfo, diagnoseAgyStartup, markAgyLogs, seedAgyStateDir, startAgyAcpProcess, type AgyAcpProcessHandle, type AgyLogCursor } from './acp-process.js';
import { readAgyRunEmail } from './account-identity.js';
import { ANTIGRAVITY_PROVIDER_ID, isBuiltinAgyProviderId } from '@cindy/maker-shared';
import { describeAntigravityCatalog, resolveAntigravityModel } from './models.js';
import {
  classifyAntigravityErrorText,
  readAntigravityBackgroundState,
  readAntigravityCheckpointSteps,
  watchAntigravityPromptOutcome,
  type OpenReadonlySqlite,
} from './native-state.js';
import { createAntigravitySubagentRunsReader } from './subagent-runs.js';
import {
  ANTIGRAVITY_REMOTE_HOOKS_NOT_LOADED_MESSAGE,
  ANTIGRAVITY_REMOTE_WORKSPACE_MIN_VERSION,
  buildAntigravityHostedMcpServers,
  buildAntigravityRemoteInstructions,
  createAntigravityRemoteWorkspaceGuard,
  isAntigravityRemoteWorkspaceVersionSupported,
  prepareAntigravityRemoteWorkspaceDir,
} from './remote-workspace.js';
import { warmMcpServers, type McpWarmup } from './mcp-warmup.js';
import { loadMemoryContext } from '../../memory/context.js';
import { resolveMemoryScopeKey } from '../../memory/scope-resolver.js';

const execFileAsync = promisify(execFile);

const supported = { supported: true } as const;
const unavailable = { supported: false, reason: 'not-implemented' } as const;
const defaultMode = { id: 'default', displayName: 'Default' } as const;
const autoMode = { id: 'auto', displayName: 'Auto' } as const;
const fullAccess = { id: 'bypassPermissions', displayName: 'Full access' } as const;

export const ANTIGRAVITY_CAPABILITIES: Capabilities = {
  switchModel: supported,
  availableModels: [],
  hasFastMode: false,
  effort: unavailable,
  effortLevels: [],
  reasoningDisplay: ['full'],
  permissionModes: [defaultMode, autoMode, fullAccess],
  setPermissionModeMidSession: supported,
  turnPermissionPolicy: {
    supported: unavailable,
    unsupportedPermissionModes: ['default', 'ask', 'auto', 'acceptEdits', 'plan', 'bypassPermissions'],
  },
  planMode: unavailable,
  multimodal: { text: supported, image: unavailable, file: supported },
  fork: unavailable,
  rewind: unavailable,
  abort: supported,
  sameTurnSteer: unavailable,
  memory: { supported },
  extraDirs: unavailable,
  writableDirs: unavailable,
};

export function isAntigravityPermissionMode(mode: unknown): boolean {
  return mode === 'default' || mode === 'acceptEdits' || mode === 'auto' || mode === 'bypassPermissions';
}

export interface AgyPrewarmedSession {
  readonly endpoint: AgyAcpProcessHandle;
  readonly preinitialized: PreinitializedAcpConnection;
  readonly logCursor: AgyLogCursor;
}

export interface AgyPreparedBridge {
  stateDir: string;
  servers: AcpMcpServer[];
  dispose(): void;
  accountId?: string;
  env?: NodeJS.ProcessEnv;
  prewarmed?: AgyPrewarmedSession;
  warmOutcome?: { hit: boolean; reason: string };
  fallbackColdPrepare?: () => Promise<AgyPreparedBridge>;
  discardPrewarmed?: () => Promise<void>;
  onSessionStarted?: () => void;
}

export interface AntigravityAgentDeps extends AgentDeps {
  prepareAcp(options: StartSessionOptions, memory: { enabled: boolean; scopeKey?: string }):
    Promise<AgyPreparedBridge>;
  getEnv(): NodeJS.ProcessEnv;
  localSystemPrompt?: string;
  getDiscoveredCapabilities(): Capabilities | undefined;
  getCliVersion?(): Promise<string | null>;
  clientVersion?: string;
  onTurnSettled?: () => void;
  getSettings?(): { useG1Credits?: boolean; orchestratorExecutorModel?: string };
  openReadonlySqlite?: OpenReadonlySqlite;
  listSessionSkills?: (ctx: { workingDir?: string }) => Promise<readonly PluginEngineBriefingSkill[]>;
  observeContextWindow?: (providerId: string, modelId: string, size: number) => void;
  onCapabilitiesDiscovered?: (providerId: string, capabilities: Capabilities, accountId?: string) => void;
}

function antigravityPermissionModes(
  modes: Capabilities['permissionModes'],
  includeCindyAuto: boolean,
): Capabilities['permissionModes'] {
  const nativeModes = modes.filter(mode => isAntigravityPermissionMode(mode.id));
  const result = nativeModes.some(mode => mode.id === 'default') ? [...nativeModes] : [defaultMode, ...nativeModes];
  if (includeCindyAuto && !result.some(mode => mode.id === 'auto')) {
    const fullAccessIdx = result.findIndex(mode => mode.id === 'bypassPermissions');
    if (fullAccessIdx >= 0) result.splice(fullAccessIdx, 0, autoMode);
    else result.push(autoMode);
  }
  return result;
}

function antigravityCapabilities(session: AcpSession, options?: { includeCindyAuto?: boolean }): Capabilities {
  const { capabilities } = session;
  return {
    ...ANTIGRAVITY_CAPABILITIES,
    ...capabilities,
    permissionModes: antigravityPermissionModes(capabilities.permissionModes, options?.includeCindyAuto ?? true),
    availableModels: describeAntigravityCatalog(capabilities.availableModels, session.modelVariantIds),
    memory: ANTIGRAVITY_CAPABILITIES.memory,
    extraDirs: supported,
    sameTurnSteer: supported,
    writableDirs: session.initializeResult.agentCapabilities.sessionCapabilities.additionalDirectories
      ? supported : unavailable,
  };
}

export interface ProbeAntigravityCatalogOptions {
  onMeta?: (meta: { tier?: AcpAntigravityTier; email?: string }) => void;
  initialUpdateSettleMs?: number;
  clientVersion?: string;
  prepareStateDir?: (directory: string) => Promise<void>;
}

export async function probeAntigravityCatalog(
  binary: string,
  root: string,
  env: NodeJS.ProcessEnv,
  options?: ProbeAntigravityCatalogOptions,
): Promise<Capabilities> {
  const directory = await mkdtemp(path.join(root, 'catalog-'));
  let endpoint: ReturnType<typeof startAgyAcpProcess> | undefined;
  try {
    await seedAgyStateDir(directory);
    await options?.prepareStateDir?.(directory);
    endpoint = startAgyAcpProcess(binary, directory, directory, env);
    const session = await openAcpSession({
      agentKind: 'antigravity', transport: endpoint.transport, cwd: directory,
      clientInfo: agyClientInfo(options?.clientVersion), requestTimeoutMs: 15_000,
      nativeCompactCommand: true,
    });
    try {
      await session.waitForInitialUpdates(options?.initialUpdateSettleMs ?? 150);
      if (options?.onMeta) {
        const email = await readAgyRunEmail(directory);
        options.onMeta({ tier: session.antigravityTier, ...(email ? { email } : {}) });
      }
      return antigravityCapabilities(session);
    } finally {
      await session.close();
    }
  } finally {
    const cleanup = () => rm(directory, { recursive: true, force: true }).catch(() => {});
    if (!endpoint || endpoint.stopped()) await cleanup();
    else void endpoint.whenStopped.then(cleanup);
  }
}

async function readAcpIdentity(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

function classifyAgyWarning(text: string) {
  return classifyAntigravityErrorText(text, { requireWarningPrefix: true });
}

const AGY_PROMPT_INACTIVITY_TIMEOUT_MS = 15 * 60_000;
const AGY_BACKGROUND_HOLD_MAX_MS = 30 * 60_000;
const AGY_HANDSHAKE_TIMEOUT_MS = 30_000;
const AGY_RESTORE_TIMEOUT_MS = 120_000;

const AGY_END_TURN_COVERS_BACKGROUND = [1, 5, 19] as const;
const AGY_NATIVE_LAZY_MCP_MIN_VERSION = [1, 5, 26] as const;

function isAgyVersionAtLeast(
  version: string | null | undefined,
  required: readonly [number, number, number],
): boolean {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(version ?? '');
  if (!match) return false;
  for (let i = 0; i < 3; i += 1) {
    const part = Number(match[i + 1]);
    const minPart = required[i]!;
    if (part !== minPart) return part > minPart;
  }
  return true;
}

export function agyEndTurnCoversBackgroundWork(version: string | undefined): boolean {
  return isAgyVersionAtLeast(version, AGY_END_TURN_COVERS_BACKGROUND);
}

export function agySupportsNativeLazyMcp(version: string | null | undefined): boolean {
  return isAgyVersionAtLeast(version, AGY_NATIVE_LAZY_MCP_MIN_VERSION);
}

async function explainAgyStartupFailure(error: unknown, stateDir: string, cursor: AgyLogCursor): Promise<unknown> {
  const timedOut = error instanceof AcpRequestTimeoutError;
  const ended = error instanceof AcpConnectionClosedError && error.info.reason !== 'closed-by-client';
  if (!timedOut && !ended) return error;
  if (ended && error.info.userMessage) return new Error(error.info.userMessage, { cause: error });
  const diagnosis = await diagnoseAgyStartup(stateDir, cursor).catch(() => undefined);
  if (diagnosis) return Object.assign(new Error(diagnosis.message, { cause: error }), { reason: diagnosis.reason });
  if (timedOut) {
    return new Error(
      `Agy did not finish starting within ${Math.round(error.timeoutMs / 1000)} seconds. Check your network or the Agy proxy, then try again.`,
      { cause: error },
    );
  }
  return error;
}

export class AntigravityAgent extends BaseAgent {
  readonly kind = 'antigravity' as const;

  constructor(private readonly agyDeps: AntigravityAgentDeps) {
    super(agyDeps);
  }

  override listAgentCommands(): AgentBuiltinCommand[] {
    return ANTIGRAVITY_AGENT_COMMANDS;
  }

  override async listAgentSkills(opts: ListAgentSkillsOptions): Promise<ListAgentSkillsResult> {
    if (opts.remoteHostId || !this.agyDeps.listSessionSkills) return { skills: [] };
    const skills = await this.agyDeps.listSessionSkills({ workingDir: opts.workingDir });
    return {
      skills: skills.flatMap((skill) => skill.path ? [{
        kind: 'agent-skill' as const,
        name: skill.name,
        ...(skill.description ? { description: skill.description } : {}),
        source: 'skill' as const,
        path: skill.path,
        scope: skill.scope ?? 'user',
        enabled: true,
      }] : []),
    };
  }

  private async readSessionSkills(workingDir: string, logger: AgentDeps['logger']): Promise<readonly PluginEngineBriefingSkill[]> {
    try {
      return await this.agyDeps.listSessionSkills?.({ workingDir }) ?? [];
    } catch (error) {
      logger.warn('antigravity: Skill list unavailable; starting without it', {
        message: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  private builtCapabilities?: { source: Capabilities; additions: unknown; built: Capabilities };

  get capabilities(): Capabilities {
    const source = this.agyDeps.getDiscoveredCapabilities() ?? ANTIGRAVITY_CAPABILITIES;
    const additions = this.deps.capabilityAdditions;
    const cached = this.builtCapabilities;
    if (cached?.source === source && cached.additions === additions) return cached.built;
    const built = this.buildCapabilities(source);
    this.builtCapabilities = { source, additions, built };
    return built;
  }

  private async readCliVersion(): Promise<string | null> {
    if (this.agyDeps.getCliVersion) return this.agyDeps.getCliVersion();
    try {
      const { stdout, stderr } = await execFileAsync(this.deps.binaryPath, ['--version'], {
        env: { ...this.agyDeps.getEnv(), AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
        timeout: 5_000,
        maxBuffer: 4096,
      });
      const text = `${stdout}\n${stderr}`.trim();
      const match = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(text);
      return match ? match[1]! : null;
    } catch {
      return null;
    }
  }

  async startSession(opts: StartSessionOptions): Promise<AgentSessionHandle> {
    const startAt = performance.now();
    let bridge: AgyPreparedBridge | undefined;
    let remoteWorkspace: Awaited<ReturnType<typeof prepareAntigravityRemoteWorkspaceDir>> | undefined;
    let warmup: McpWarmup | undefined;
    const startMcpWarmup = (servers: AcpMcpServer[]) =>
      warmMcpServers(servers, { log: text => this.agyDeps.logger.info(`antigravity: ${text}`) });
    let endpoint: AgyAcpProcessHandle | undefined;
    let releaseStoppedResources: Promise<void> | undefined;
    let sessionCommitted = false;
    let mode: PermissionMode = opts.permissionMode === 'plan' || opts.permissionMode === 'ask'
      ? 'default' : opts.permissionMode ?? 'auto';
    try {
      const hosted = opts.deviceHosted;
      if (opts.remoteHostId || opts.reviewMode || opts.vendorOptions?.orcaRole) {
        throw new Error('Agy requires an ordinary desktop task.');
      }
      if (opts.readOnlyTools) throw new Error('Agy cannot open a project read-only.');
      if (hosted?.guest) {
        throw new Error('Agy remote execution is available for your own computers only.');
      }
      if (opts.providerId && !isBuiltinAgyProviderId(opts.providerId)) throw new Error('Agy requires its own model source.');
      const sessionProviderId = opts.providerId || ANTIGRAVITY_PROVIDER_ID;
      if (!isAntigravityPermissionMode(mode)) throw new Error('Unsupported Agy permission mode.');
      let hostedCliVersion: string | null = null;
      if (hosted) {
        hostedCliVersion = await this.readCliVersion();
        if (!isAntigravityRemoteWorkspaceVersionSupported(hostedCliVersion)) {
          throw new Error(
            `Antigravity ${hostedCliVersion ?? '(unknown version)'} cannot run a task whose files are on another computer; `
            + `update agy to ${ANTIGRAVITY_REMOTE_WORKSPACE_MIN_VERSION.join('.')} or later.`,
          );
        }
      }
      const cwd = await realpath(opts.workingDir);
      const hostedMcp = hosted ? buildAntigravityHostedMcpServers(hosted) : undefined;
      if (hostedMcp) {
        warmup = startMcpWarmup(hostedMcp.servers);
      }
      const manager = this.agyDeps.makerMemory;
      const memoryEnabled = hosted
        ? opts.makerMemoryEnabled === true
        : !!manager && (opts.makerMemoryEnabled ?? this.agyDeps.runtimeConfig.makerMemoryEnabled ?? false);
      const scopeKey = memoryEnabled
        ? (hosted ? opts.makerMemoryScopeKey : opts.makerMemoryScopeKey ?? await resolveMemoryScopeKey(cwd))
        : undefined;
      const isolatedBot = isolatedBotProfile(opts.botRuntimeProfile);

      const hasProjectMemoryDir = Boolean(
        opts.makerMemoryProjectDir
        ?? (!hosted && scopeKey ? manager?.getProjectMemoryDirectory?.(scopeKey) : undefined),
      );
      const prepareBegin = performance.now();
      const [memoryOutcome, bridgeOutcome, skillsOutcome] = await Promise.allSettled([
        memoryEnabled && scopeKey && manager
          ? loadMemoryContext({
              manager,
              scopeKey,
              snapshot: hosted ? (opts.makerMemoryIndexSnapshot ?? '') : opts.makerMemoryIndexSnapshot,
              projectDirectory: opts.makerMemoryProjectDir,
            })
          : Promise.resolve(undefined),
        this.agyDeps.prepareAcp(opts, {
          enabled: !hosted && memoryEnabled && !hasProjectMemoryDir,
          scopeKey,
        }),
        !hosted && !opts.resumeSessionId && !isolatedBot
          ? this.readSessionSkills(cwd, this.agyDeps.logger)
          : Promise.resolve(undefined),
      ]);
      const prepareMs = Math.round(performance.now() - prepareBegin);
      if (bridgeOutcome.status === 'fulfilled') bridge = bridgeOutcome.value;
      if (memoryOutcome.status === 'rejected') {
        if (bridge?.prewarmed) {
          await bridge.prewarmed.preinitialized.close().catch(() => {});
          await bridge.prewarmed.endpoint.transport.close().catch(() => {});
        }
        throw memoryOutcome.reason;
      }
      if (bridgeOutcome.status === 'rejected') throw bridgeOutcome.reason;
      if (skillsOutcome.status === 'rejected') {
        if (bridge?.prewarmed) {
          await bridge.prewarmed.preinitialized.close().catch(() => {});
          await bridge.prewarmed.endpoint.transport.close().catch(() => {});
        }
        throw skillsOutcome.reason;
      }
      const memory = memoryOutcome.value;
      const prefetchedSkills = skillsOutcome.value;
      bridge = bridgeOutcome.value;

      const hostedRoster = hosted && !isolatedBot ? deviceHostedGhostRoster(hosted, opts.ghostRosterSnapshot, () => '') : '';
      const systemPromptAppend = [
        opts.botProfilePrompt,
        isolatedBot ? undefined : this.agyDeps.runtimeConfig.systemPrompt,
        hosted && hostedMcp
          ? buildAntigravityRemoteInstructions(hosted, hostedMcp.serverNames, cwd)
          : this.agyDeps.localSystemPrompt,
        opts.botProfileContextPrompt,
        memory?.rules,
        memory?.index,
        hostedRoster,
        opts.botUserProfilePrompt,
        isolatedBot ? undefined : opts.userPrompt ?? (hosted ? undefined : this.agyDeps.runtimeConfig.userPrompt),
      ].map(part => part?.trim()).filter(Boolean).join('\n\n');

      let extraDirs = [...(opts.extraDirs ?? [])];
      let writableDirs = [...(opts.writableDirs ?? [])];
      let sessionRef: AcpSession | undefined;
      let currentIntent: AutoReviewUserIntent = '';
      let intentInitialized = false;
      const actionContext = createAutoReviewActionContext();
      const agentText = createAutoReviewAgentTextTracker();
      const decisionCache = new Map<string, Promise<AutoReviewDecision>>();
      const reviewDelegate = this.deps.reviewAutoPermissionAction;
      const reviewAutoAction = (action: ReviewableAction): Promise<AutoReviewDecision> => {
        const agentContext = agentText.snapshot();
        const request = {
          ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
          agentKind: this.kind,
          providerId: this.kind,
          model: sessionRef?.model ?? opts.model,
          userIntent: currentIntent,
          precedingBlockedActions: actionContext.precedingBlockedActions,
          ...(agentContext ? { agentContext } : {}),
          action,
          workspaceRoots: [cwd, ...extraDirs, ...writableDirs],
          writableRoots: [cwd, ...writableDirs],
          platform: process.platform,
        };
        let cacheKey: string | undefined;
        return withAutoReviewContext(request, reviewDelegate, (prepared) => {
          if (request.userIntent !== currentIntent) {
            return Promise.resolve({ verdict: 'block', reason: 'User instructions changed; retry against the current request.' });
          }
          cacheKey = JSON.stringify(prepared);
          let pending = decisionCache.get(cacheKey);
          if (!pending) {
            pending = resolveAutoReviewDecision(prepared, reviewDelegate);
            decisionCache.set(cacheKey, pending);
          }
          return pending;
        }, (decision) => {
          if (request.userIntent !== currentIntent) {
            return { verdict: 'block', reason: 'User instructions changed; retry against the latest authorization.' };
          }
          actionContext.record(action, decision);
          return decision;
        });
      };
      const acceptUserInput = (content: Parameters<typeof appendAutoReviewUserIntent>[1], options: SendOptions) => {
        const next = appendAutoReviewUserIntent(intentInitialized ? currentIntent : undefined, content, options);
        actionContext.advance(typeof next !== 'string');
        if (isAutoReviewNewUserInput(options)) agentText.beginUserInput();
        currentIntent = normalizeAutoReviewUserIntent(next);
        intentInitialized = true;
        decisionCache.clear();
      };
      const onTurnSettled = this.agyDeps.onTurnSettled;
      async function* observeAgentText(source: AsyncIterable<AgentEvent>): AsyncGenerator<AgentEvent> {
        for await (const event of source) {
          agentText.observe(event);
          if (onTurnSettled && (event.type === 'done' || isTerminalAgentErrorEvent(event))) {
            try { onTurnSettled(); } catch { }
          }
          yield event;
        }
      }

      let readOnlySandboxDirs: string[] | undefined;
      if (!hosted && extraDirs.length > 0) {
        const canonicalizeDir = async (dir: string) => realpath(dir).catch(() => path.resolve(dir));
        const resolvedWritable = await Promise.all(writableDirs.map(canonicalizeDir));
        const writableRootSet = new Set([cwd, ...resolvedWritable]);
        const resolvedExtra = await Promise.all(extraDirs.map(canonicalizeDir));
        readOnlySandboxDirs = resolvedExtra.filter(dir => !writableRootSet.has(dir));
      }

      const agySettings = this.agyDeps.getSettings?.();
      const useG1Credits = agySettings?.useG1Credits === true;
      const remoteGuard = hostedMcp ? createAntigravityRemoteWorkspaceGuard(hostedMcp.serverNames) : undefined;
      const expandSlashInvocation = hosted || isolatedBot || !this.agyDeps.listSessionSkills
        ? undefined
        : (text: string) => expandPluginEngineSkillInvocation(
            text,
            () => this.readSessionSkills(cwd, this.agyDeps.logger),
            (message) => this.agyDeps.logger.warn('antigravity: Skill invocation left unexpanded', { message }),
          );

      const openBegin = performance.now();
      let activeBridge = bridge;
      let warmHit = false;
      let warmReason = activeBridge.warmOutcome?.reason ?? 'none';
      let fallbackCold = false;

      const launchWithBridge = async (
        currentBridge: AgyPreparedBridge,
        allowPrewarmed: boolean,
      ): Promise<{
        session: AcpSession;
        endpoint: AgyAcpProcessHandle;
        marker: string;
        resumeSessionId: string | undefined;
        usedPrewarmed: boolean;
      }> => {
        const { stateDir } = currentBridge;
        const marker = path.join(stateDir, 'cindy-acp-session-id');
        const saved = opts.resumeSessionId ? await readAcpIdentity(marker) : undefined;
        const resumeSessionId = saved === opts.resumeSessionId ? saved : undefined;
        const sessionSkills = !hosted && !resumeSessionId && !isolatedBot
          ? (prefetchedSkills ?? await this.readSessionSkills(cwd, this.agyDeps.logger))
          : [];
        const skillBriefing = formatPluginEngineSkillList(sessionSkills);
        const skillCommandNames = collectPluginEngineSkillNames(sessionSkills);

        const canAdoptPrewarmed = allowPrewarmed
          && !!currentBridge.prewarmed
          && !resumeSessionId
          && !(readOnlySandboxDirs && readOnlySandboxDirs.length > 0);

        if (currentBridge.prewarmed && !canAdoptPrewarmed) {
          await currentBridge.prewarmed.preinitialized.close().catch(() => {});
          await currentBridge.prewarmed.endpoint.transport.close().catch(() => {});
          warmReason = readOnlySandboxDirs?.length ? 'readonly-dirs' : resumeSessionId ? 'resume' : 'ineligible';
        }

        let launchEndpoint: AgyAcpProcessHandle;
        let logCursor: AgyLogCursor;
        let preinitialized: PreinitializedAcpConnection | undefined;

        if (canAdoptPrewarmed && currentBridge.prewarmed) {
          launchEndpoint = currentBridge.prewarmed.endpoint;
          preinitialized = currentBridge.prewarmed.preinitialized;
          logCursor = currentBridge.prewarmed.logCursor;
          if (hostedMcp) {
            remoteWorkspace = await prepareAntigravityRemoteWorkspaceDir(stateDir, hostedMcp.serverNames);
          }
        } else {
          const agyEnv = { ...this.agyDeps.getEnv(), ...(currentBridge.env ?? {}) };
          const nativeHomeDir = agyEnv.HOME ?? agyEnv.USERPROFILE;
          await seedAgyStateDir(stateDir, {
            ...(nativeHomeDir ? { homeDir: nativeHomeDir } : {}),
            ...(agySettings?.orchestratorExecutorModel ? { orchestratorExecutorOverride: agySettings.orchestratorExecutorModel } : {}),
          });
          if (hostedMcp) {
            remoteWorkspace = await prepareAntigravityRemoteWorkspaceDir(stateDir, hostedMcp.serverNames);
          }
          const launchCwd = remoteWorkspace ? remoteWorkspace.dir : cwd;
          logCursor = await markAgyLogs(stateDir);
          launchEndpoint = startAgyAcpProcess(
            this.deps.binaryPath,
            launchCwd,
            stateDir,
            agyEnv,
            hosted ? { useG1Credits } : { readOnlyDirs: readOnlySandboxDirs, useG1Credits },
          );
        }

        const launchCwd = remoteWorkspace ? remoteWorkspace.dir : cwd;
        const subagentReader = createAntigravitySubagentRunsReader(stateDir);
        const cleanupWorkspace = remoteWorkspace;
        const liveWarmup = warmup;
        endpoint = launchEndpoint;
        releaseStoppedResources = launchEndpoint.whenStopped.then(async () => {
          subagentReader.clearCache();
          await liveWarmup?.close();
          await cleanupWorkspace?.cleanup();
          currentBridge.dispose();
        }).catch(() => {
          this.agyDeps.logger.warn('Could not release the Agy MCP bridge');
        });

        const opened = await openAcpSession({
          agentKind: this.kind,
          transport: launchEndpoint.transport,
          ...(preinitialized ? { preinitialized } : {}),
          cwd: launchCwd,
          clientInfo: agyClientInfo(this.agyDeps.clientVersion),
          mcpServers: hostedMcp ? hostedMcp.servers : currentBridge.servers,
          ...(liveWarmup ? {
            resolveMcpServers: async (accepted) => {
              const warmed = new Map((await liveWarmup.ready).map(server => [server.name, server]));
              return accepted.map(server => warmed.get(server.name) ?? server);
            },
          } : {}),
          ...(cleanupWorkspace ? {
            verifyFirstModelOutput: () => (cleanupWorkspace.hooksLoaded() ? undefined : ANTIGRAVITY_REMOTE_HOOKS_NOT_LOADED_MESSAGE),
          } : {}),
          resumeSessionId,
          logger: this.agyDeps.logger,
          requestTimeoutMs: AGY_HANDSHAKE_TIMEOUT_MS,
          restoreTimeoutMs: AGY_RESTORE_TIMEOUT_MS,
          endTurnCoversBackgroundWork: init => agyEndTurnCoversBackgroundWork(init.agentInfo?.version),
          ...(!hosted && opts.sessionId && this.deps.turnChangeCapture
            ? { captureSessionId: opts.sessionId, turnChangeCapture: this.deps.turnChangeCapture }
            : {}),
          cancelGraceMs: 5_000,
          classifyWarning: classifyAgyWarning,
          classifyRefusal: () => ({
            error: 'You have reached your Antigravity quota for this period.',
            reason: 'agy-rate-limited',
            sdkError: 'rate_limit',
          }),
          additionalDirectories: hosted ? undefined : writableDirs,
          nativeCompactCommand: true,
          embedTextAttachments: !hosted,
          ...(skillBriefing ? { briefing: skillBriefing } : {}),
          ...(skillCommandNames.length > 0 ? { skillCommandNames } : {}),
          ...(expandSlashInvocation ? { expandSlashInvocation } : {}),
          steerByPrompt: true,
          continueWhileToolsPending: true,
          promptInactivityTimeoutMs: AGY_PROMPT_INACTIVITY_TIMEOUT_MS,
          backgroundCommandHoldMaxMs: AGY_BACKGROUND_HOLD_MAX_MS,
          replyEndsWithUsageUpdate: true,
          watchPromptOutcome: (sessionId) => watchAntigravityPromptOutcome({
            stateDir,
            sessionId,
            openSqlite: this.agyDeps.openReadonlySqlite,
          }),
          readNativeCompactions: (sessionId, afterIndex) => readAntigravityCheckpointSteps({
            stateDir,
            sessionId,
            afterIndex,
            openSqlite: this.agyDeps.openReadonlySqlite,
          }),
          checkBackgroundActivity: (sessionId) => readAntigravityBackgroundState(stateDir, sessionId),
          pollSubagentRuns: (sessionId, extraChildIds) =>
            subagentReader.readRuns(sessionId, { extraChildIds }),
          onSessionBroken: async () => {
            await rm(marker, { force: true }).catch(() => {});
          },
          ...(this.agyDeps.observeContextWindow ? {
            observeContextWindow: (modelId: string, size: number) => {
              this.agyDeps.observeContextWindow?.(sessionProviderId, modelId, size);
            },
          } : {}),
          ...(hosted
            ? { interceptToolCall: remoteGuard!.inspect }
            : { reviewPermission: toolCall => reviewAutoAction(normalizeAcpToolForAutoReview(toolCall)) }),
          sessionMetadata(init) {
            const antigravity: Record<string, unknown> = {};
            if (systemPromptAppend) {
              const agy = asRecord(init.agentMetadata.antigravity);
              if (asRecord(agy.systemPrompt).append !== true) {
                throw new Error('Update Agy to use Cindy instructions through ACP.');
              }
              antigravity.systemPrompt = { append: systemPromptAppend };
            }
            if (hostedMcp && hostedMcp.serverNames.length > 0 && agySupportsNativeLazyMcp(init.agentInfo?.version ?? hostedCliVersion)) {
              antigravity.eagerMcpServers = hostedMcp.serverNames;
            }
            return Object.keys(antigravity).length > 0 ? { antigravity } : undefined;
          },
        }).catch(async (error: unknown) => { throw await explainAgyStartupFailure(error, stateDir, logCursor); });

        return {
          session: opened,
          endpoint: launchEndpoint,
          marker,
          resumeSessionId,
          usedPrewarmed: canAdoptPrewarmed,
        };
      };

      let launched: Awaited<ReturnType<typeof launchWithBridge>>;
      try {
        launched = await launchWithBridge(activeBridge, true);
        warmHit = launched.usedPrewarmed;
      } catch (firstError) {
        const retryableWarmError = !!activeBridge.prewarmed
          && !!activeBridge.fallbackColdPrepare
          && (firstError instanceof AcpConnectionClosedError
            || firstError instanceof AcpRequestTimeoutError
            || (firstError instanceof Error && (firstError.cause instanceof AcpConnectionClosedError
              || firstError.cause instanceof AcpRequestTimeoutError)));
        if (!retryableWarmError) throw firstError;
        this.agyDeps.logger.warn('antigravity: prewarmed slot failed during session open; falling back to cold startup', {
          message: firstError instanceof Error ? firstError.message : String(firstError),
        });
        if (endpoint) {
          await endpoint.transport.close().catch(() => {});
          await releaseStoppedResources;
          endpoint = undefined;
          releaseStoppedResources = undefined;
        } else {
          activeBridge.dispose();
        }
        if (hostedMcp) warmup = startMcpWarmup(hostedMcp.servers);
        activeBridge = await activeBridge.fallbackColdPrepare!();
        bridge = activeBridge;
        fallbackCold = true;
        warmHit = false;
        warmReason = 'fallback-after-warm-failure';
        launched = await launchWithBridge(activeBridge, false);
      }

      const openSessionMs = Math.round(performance.now() - openBegin);
      const { session, marker, resumeSessionId } = launched;
      sessionRef = session;
      const liveEndpoint = launched.endpoint;
      if (session.droppedMcpServers.length > 0) throw new Error('Agy did not advertise support for the Cindy MCP bridge. Update Agy and try again.');
      if (!session.model) throw new Error('Agy did not return a model catalog. Check Agy sign-in and the configured proxy.');
      const configureBegin = performance.now();
      await session.waitForInitialUpdates(150);
      const capOptions = { includeCindyAuto: !hosted };
      const negotiatedCap = antigravityCapabilities(session, capOptions);
      if (!hosted && negotiatedCap.availableModels.length > 0 && this.agyDeps.onCapabilitiesDiscovered) {
        try { this.agyDeps.onCapabilitiesDiscovered(sessionProviderId, negotiatedCap, activeBridge.accountId); } catch { }
      }
      if (!negotiatedCap.permissionModes.some(option => option.id === mode)) {
        mode = 'default';
      }
      const initialPermissionMode = mode;
      const setModel = async (model: string, effort?: Effort) => {
        const offered = session.capabilities.availableModels;
        const selection = resolveAntigravityModel(model, offered);
        if (offered.length > 0 && !offered.some(entry => entry.id === selection.model)) {
          throw Object.assign(
            new Error(`Agy no longer offers the model "${model}". Choose another Agy model, then send again.`),
            { reason: 'agy-model-unavailable' },
          );
        }
        await session.setModel(selection.model);
        const requestedEffort = effort ?? selection.effort;
        if (requestedEffort && session.capabilities.effortLevels?.some(level => level.id === requestedEffort)) {
          await session.setEffort(requestedEffort);
        }
      };
      session.setPermissionModeAfterPlan(mode);
      const wantsPlan = (opts.planMode ?? opts.permissionMode === 'plan') && !!session.capabilities.planMode?.supported;
      if ((opts.planMode ?? opts.permissionMode === 'plan') && !wantsPlan) session.reportPlanModeOff();
      await session.setPermissionMode(wantsPlan ? 'plan' : mode);
      await setModel(opts.model, opts.effort);
      if (!resumeSessionId) await writeFile(marker, session.nativeId, { mode: 0o600 });
      sessionCommitted = true;
      activeBridge.onSessionStarted?.();
      const configureMs = Math.round(performance.now() - configureBegin);
      this.agyDeps.logger.info('antigravity: session startup timing', {
        hosted: !!hosted,
        warmHit,
        warmReason,
        fallbackCold,
        totalMs: Math.round(performance.now() - startAt),
        prepareMs,
        openSessionMs,
        configureMs,
      });
      let liveCapabilities = this.buildCapabilities(antigravityCapabilities(session, capOptions));
      session.onCapabilitiesChange(() => { liveCapabilities = this.buildCapabilities(antigravityCapabilities(session, capOptions)); });

      const validate = (options: SendOptions) => {
        if (options.turnPermissionPolicy || options.toolsDisabled) {
          throw new TurnPermissionPolicyUnsupportedError(this.kind, mode);
        }
      };
      const setPlanMode = async (enabled: boolean) => {
        if (enabled === session.planMode) return;
        if (session.isTurnRunning()) throw new Error('Wait for the current turn to finish before changing Plan mode.');
        await session.setPermissionMode(enabled ? 'plan' : mode);
      };
      return {
        get id() { return session.id; },
        agentKind: this.kind,
        get model() { return session.model; },
        get negotiatedCapabilities() { return liveCapabilities; },
        initialPermissionMode,
        send: async (message, options = {}) => {
          validate(options);
          if (options.planMode !== undefined && options.planMode !== session.planMode) {
            await setPlanMode(options.planMode);
          }
          acceptUserInput(message.content, options);
          await session.send(message, options);
        },
        steer: async (message, options = {}) => {
          validate(options);
          if (!session.isTurnRunning()) throw new Error('No active turn to steer');
          acceptUserInput(message.content, options);
          await session.steer(message, options);
        },
        isTurnRunning: () => session.isTurnRunning(),
        yieldBackgroundTurnForQueuedInput: () => session.yieldBackgroundTurnForQueuedInput(),
        abort: () => session.abort(),
        close: () => session.close(),
        compactSession: instructions => session.compact(instructions),
        requiresModelSwitchRebuild: (_model, switchOptions) =>
          isBuiltinAgyProviderId(switchOptions?.providerId) && switchOptions.providerId !== sessionProviderId,
        setModel: async (model, settings) => {
          if (settings?.providerId && !isBuiltinAgyProviderId(settings.providerId)) throw new Error('Agy requires its own model source.');
          if (settings?.providerId && settings.providerId !== sessionProviderId) {
            throw new Error('Switching the Agy account restarts this task; send the next message to continue.');
          }
          await setModel(model, settings?.effort);
        },
        setEffort: effort => session.setEffort(effort),
        setPermissionMode: async (requested: PermissionMode) => {
          const permission: PermissionMode = requested === 'ask' ? 'default' : requested;
          if (!isAntigravityPermissionMode(permission)) throw new Error('Unsupported Agy permission mode.');
          if (!liveCapabilities.permissionModes.some(option => option.id === permission)) {
            throw new Error('The ACP agent does not offer the selected permission mode.');
          }
          if (!session.planMode) await session.setPermissionMode(permission);
          mode = permission;
          session.setPermissionModeAfterPlan(mode);
        },
        setPlanMode,
        getPlanMode: () => session.planMode,
        validateSendOptions: validate,
        events: () => observeAgentText(session.events()),
        reviewAutoPermissionAction: reviewAutoAction,
        hasLiveBackgroundWork: async () => session.isTurnRunning() || await liveEndpoint.hasForeignProcesses(),
        setExtraDirs: async (dirs) => { extraDirs = [...dirs]; decisionCache.clear(); },
        setWritableDirs: async (dirs) => { writableDirs = [...dirs]; decisionCache.clear(); },
        getUsageSnapshot: () => session.getUsageSnapshot(),
        getPluginEngineCommandNames: () => session.getPluginEngineCommandNames(),
        setInteractionResolver: resolver => session.setInteractionResolver(resolver),
      };
    } catch (error) {
      if (endpoint) {
        await endpoint.transport.close().catch(() => {});
        if (!endpoint.stopped()) {
          throw new AgentStartupCleanupPendingError('Agy ACP is still stopping', {
            cause: error, whenStopped: endpoint.whenStopped, retryCleanup: endpoint.transport.close,
          });
        }
        await releaseStoppedResources;
        if (!sessionCommitted && bridge?.prewarmed) {
          await bridge.discardPrewarmed?.().catch(() => {});
        }
      } else {
        await warmup?.close();
        await remoteWorkspace?.cleanup();
        if (!sessionCommitted && bridge?.prewarmed) {
          await bridge.prewarmed.preinitialized.close().catch(() => {});
          await bridge.prewarmed.endpoint.transport.close().catch(() => {});
          await bridge.discardPrewarmed?.().catch(() => {});
        }
        bridge?.dispose();
      }
      throw new AgentStartupStoppedError(error);
    }
  }
}
