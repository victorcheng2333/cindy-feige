import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';

import {
  prewarm as sdkPrewarm,
  type CanUseTool,
  type ClaimOptions,
  type HookCallback,
  type HookCallbackMatcher,
  type HookEvent,
  type HookJSONOutput,
  type McpServerConfig,
  type PermissionMode,
  type Query,
  type Settings,
  type SpareProcess,
} from '@anthropic-ai/claude-agent-sdk';

import { DEVICE_HOSTED_DISALLOWED_CLAUDE_TOOLS } from '../shared/device-hosted.js';
import {
  ClaudeProcessExitBarrier,
  spawnObservedClaudeProcess,
  type ObservedClaudeProcessExit,
} from './local-process-spawn.js';

export const CLAUDE_HOSTED_WARM_HOOK_SKELETON_VERSION = 1;
export const CLAUDE_HOSTED_WARM_DEFAULT_INIT_TIMEOUT_MS = 45_000;

const CLAIM_HOOK_GOVERNING_SETTINGS = new Set([
  'hooks',
  'disableAllHooks',
  'allowManagedHooksOnly',
  'allowedHttpHookUrls',
  'httpHookAllowedEnvVars',
]);

const CLAIM_ALLOWED_ENV_KEYS = [
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_SESSION_ACCESS_TOKEN',
  'CLAUDE_CODE_HOST_SESSION_ID',
] as const;

const WARM_FINGERPRINT_ENV_KEYS = [
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_ENTRYPOINT',
  'ENABLE_TOOL_SEARCH',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'CLAUDE_CODE_SUBAGENT_MODEL',
  'CLAUDE_CODE_MODEL_CAPABILITIES',
  'CLAUDE_CODE_DISABLE_EXPLORE_INHERIT_CAP',
  'CLAUDE_CODE_MAX_CONTEXT_TOKENS',
  'CLAUDE_CODE_AUTO_COMPACT_WINDOW',
  'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE',
  'MCP_TIMEOUT',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'all_proxy',
] as const;

const DELEGATED_HOOK_EVENTS: readonly HookEvent[] = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'ConfigChange',
  'SubagentStart',
  'SubagentStop',
  'Stop',
];

export interface ClaudeHostedWarmFingerprintInput {
  ownerGeneration: number;
  accountId: string;
  binaryPath: string;
  binaryStatKey: string;
  configDir: string;
  oauthTokenVersion: string | null;
  managedSkillsSignature?: string;
  env: Record<string, string | undefined>;
}

export function claudeHostedWarmFingerprintParts(
  input: ClaudeHostedWarmFingerprintInput,
): Record<string, string> {
  const parts: Record<string, string> = {
    skeleton: String(CLAUDE_HOSTED_WARM_HOOK_SKELETON_VERSION),
    profile: 'owner-hosted',
    ownerGeneration: String(input.ownerGeneration),
    accountId: input.accountId,
    binaryPath: input.binaryPath,
    binaryStatKey: input.binaryStatKey,
    configDir: input.configDir,
    oauthTokenVersion: input.oauthTokenVersion ?? '',
    managedSkillsSignature: input.managedSkillsSignature ?? '',
  };
  for (const key of WARM_FINGERPRINT_ENV_KEYS) {
    parts[`env.${key}`] = input.env[key] ?? '';
  }
  return parts;
}

export function diffClaudeHostedWarmFingerprintParts(
  expected: Readonly<Record<string, string>>,
  actual: Readonly<Record<string, string>>,
): string[] {
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  const changed: string[] = [];
  for (const key of keys) {
    if ((expected[key] ?? '') !== (actual[key] ?? '')) changed.push(key);
  }
  return changed.sort();
}

export function computeClaudeHostedWarmFingerprint(input: ClaudeHostedWarmFingerprintInput): string {
  const envEntries = WARM_FINGERPRINT_ENV_KEYS.map((key) => [key, input.env[key] ?? '']);
  return createHash('sha256')
    .update(JSON.stringify([
      CLAUDE_HOSTED_WARM_HOOK_SKELETON_VERSION,
      'owner-hosted',
      input.ownerGeneration,
      input.accountId,
      input.binaryPath,
      input.binaryStatKey,
      input.configDir,
      input.oauthTokenVersion ?? '',
      input.managedSkillsSignature ?? '',
      ['project', 'local'],
      [...DEVICE_HOSTED_DISALLOWED_CLAUDE_TOOLS],
      envEntries,
    ]))
    .digest('hex');
}

export function hasUnsupportedClaimHookSettings(settings: Settings): boolean {
  const record = settings as Record<string, unknown>;
  for (const key of CLAIM_HOOK_GOVERNING_SETTINGS) {
    if (record[key] !== undefined) return true;
  }
  return false;
}

export interface ClaudeWarmDelegateBinding {
  canUseTool: CanUseTool;
  hooks: Partial<Record<HookEvent, HookCallbackMatcher[]>>;
  onStderr?: (line: string) => void;
  onExit?: (details: ObservedClaudeProcessExit) => void;
}

function matchesHookTool(matcher: string | undefined, input: unknown): boolean {
  if (!matcher || matcher === '*') return true;
  const toolName = (input as { tool_name?: unknown } | null)?.tool_name;
  if (typeof toolName !== 'string') return false;
  if (toolName === matcher) return true;
  try {
    return new RegExp(matcher).test(toolName);
  } catch {
    return false;
  }
}

function isBlockingHookResult(event: HookEvent, result: HookJSONOutput): boolean {
  if ('continue' in result && result.continue === false) return true;
  if ('decision' in result && result.decision === 'block') return true;
  if (event === 'PreToolUse' && 'hookSpecificOutput' in result && result.hookSpecificOutput) {
    const specific = result.hookSpecificOutput as { permissionDecision?: unknown };
    if (specific.permissionDecision === 'deny' || specific.permissionDecision === 'ask') return true;
  }
  return false;
}

export function createClaudeWarmSlotDelegate() {
  let binding: ClaudeWarmDelegateBinding | null = null;

  const sdkCanUseTool: CanUseTool = async (toolName, input, options) => {
    if (!binding) {
      return { behavior: 'deny', message: 'Warm Claude spare is not bound to an active session.' };
    }
    return binding.canUseTool(toolName, input, options);
  };

  const makeHookForwarder = (event: HookEvent): HookCallback => async (input, toolUseId, options) => {
    const active = binding;
    if (!active) {
      if (event === 'PreToolUse') {
        return {
          continue: true,
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: 'Warm Claude spare is not bound to an active session.',
          },
        };
      }
      if (event === 'ConfigChange') {
        return { decision: 'block', reason: 'Warm Claude spare is not bound to an active session.' };
      }
      return { continue: true };
    }
    const matchers = active.hooks[event] ?? [];
    let lastResult: HookJSONOutput = { continue: true };
    for (const matcher of matchers) {
      if (!matchesHookTool(matcher.matcher, input)) continue;
      for (const hook of matcher.hooks) {
        const result = await hook(input, toolUseId, options);
        lastResult = result;
        if (isBlockingHookResult(event, result)) return result;
      }
    }
    return lastResult;
  };

  const sdkHooks: Partial<Record<HookEvent, HookCallbackMatcher[]>> = {};
  for (const event of DELEGATED_HOOK_EVENTS) {
    sdkHooks[event] = [{ hooks: [makeHookForwarder(event)] }];
  }

  return {
    sdkCanUseTool,
    sdkHooks,
    bind(next: ClaudeWarmDelegateBinding) {
      binding = next;
    },
    unbind() {
      binding = null;
    },
    onStderr(chunk: string) {
      binding?.onStderr?.(chunk);
    },
    onExit(details: ObservedClaudeProcessExit) {
      binding?.onExit?.(details);
    },
  };
}

export interface ClaudeHostedWarmSlotInstance {
  readonly slotId: string;
  readonly accountId: string;
  readonly parkingDir: string;
  readonly spare: SpareProcess;
  readonly oauthTokenVersion: string | null;
  readonly env: Record<string, string | undefined>;
  isAlive(): boolean;
  bindDelegate(binding: ClaudeWarmDelegateBinding): void;
  unbindDelegate(): void;
  cleanResources(): Promise<void>;
  closeAndClean(): Promise<void>;
}

export interface SpawnClaudeHostedWarmSlotInput {
  slotId: string;
  accountId: string;
  parkingDir: string;
  binaryPath: string;
  env: Record<string, string | undefined>;
  plugins?: string[];
  oauthTokenFile?: string;
  initializeTimeoutMs?: number;
  registerProcess?: (pid: number) => void | (() => void);
  onDispose?: () => Promise<void>;
  signal?: AbortSignal;
}

export async function spawnClaudeHostedWarmSlot(
  input: SpawnClaudeHostedWarmSlotInput,
): Promise<ClaudeHostedWarmSlotInstance> {
  await fsp.mkdir(input.parkingDir, { recursive: true, mode: 0o700 });
  input.signal?.throwIfAborted();

  const delegate = createClaudeWarmSlotDelegate();
  const processExits = new ClaudeProcessExitBarrier();
  const abortController = new AbortController();
  const onAbort = () => abortController.abort(input.signal?.reason);
  input.signal?.addEventListener('abort', onAbort, { once: true });

  let oauthTokenVersion: string | null = null;
  let exited = false;
  let cleaned = false;

  const cleanParkingDir = async () => {
    await fsp.rm(input.parkingDir, { recursive: true, force: true }).catch(() => undefined);
    await input.onDispose?.().catch(() => undefined);
  };

  let spare: SpareProcess;
  try {
    spare = await sdkPrewarm({
      options: {
        abortController,
        cwd: input.parkingDir,
        ...(input.plugins?.length
          ? { plugins: input.plugins.map((pluginPath) => ({ type: 'local' as const, path: pluginPath })) }
          : {}),
        permissionMode: 'default',
        allowDangerouslySkipPermissions: true,
        pathToClaudeCodeExecutable: input.binaryPath,
        env: input.env,
        settingSources: ['project', 'local'],
        strictMcpConfig: true,
        disallowedTools: [...DEVICE_HOSTED_DISALLOWED_CLAUDE_TOOLS],
        systemPrompt: { type: 'preset', preset: 'claude_code' },
        mcpServers: {},
        hooks: delegate.sdkHooks,
        canUseTool: delegate.sdkCanUseTool,
        spawnClaudeCodeProcess: (spawnOptions) => processExits.track(spawnObservedClaudeProcess({
          spawnOptions,
          ...(input.oauthTokenFile ? { oauthTokenFile: input.oauthTokenFile } : {}),
          onOAuthTokenVersion: (version) => { oauthTokenVersion = version; },
          registerProcess: input.registerProcess,
          onStderr: (chunk) => delegate.onStderr(chunk),
          onExit: (details) => {
            exited = true;
            delegate.onExit(details);
          },
        })),
      },
      initializeTimeoutMs: input.initializeTimeoutMs ?? CLAUDE_HOSTED_WARM_DEFAULT_INIT_TIMEOUT_MS,
    });
  } catch (error) {
    input.signal?.removeEventListener('abort', onAbort);
    abortController.abort();
    await cleanParkingDir();
    throw error;
  }

  input.signal?.removeEventListener('abort', onAbort);
  void spare.exited.then(() => {
    exited = true;
  });

  if (input.signal?.aborted || exited) {
    delegate.unbind();
    spare.close();
    await Promise.race([spare.exited, new Promise((resolve) => setTimeout(resolve, 2_000))]);
    await cleanParkingDir();
    throw new Error('Claude warm slot was invalidated during startup.');
  }

  return {
    slotId: input.slotId,
    accountId: input.accountId,
    parkingDir: input.parkingDir,
    spare,
    oauthTokenVersion,
    env: { ...input.env },
    isAlive: () => !exited && !cleaned,
    bindDelegate: (binding) => delegate.bind(binding),
    unbindDelegate: () => delegate.unbind(),
    cleanResources: cleanParkingDir,
    async closeAndClean() {
      if (cleaned) return;
      cleaned = true;
      delegate.unbind();
      try {
        spare.close();
      } catch {
      }
      await Promise.race([spare.exited, new Promise((resolve) => setTimeout(resolve, 2_000))]);
      await cleanParkingDir();
    },
  };
}

export interface ClaimClaudeHostedWarmSlotParams {
  cwd: string;
  additionalDirectories?: string[];
  model: string;
  permissionMode: PermissionMode;
  settings?: Settings;
  appendSystemPrompt?: string;
  env?: Record<string, string | undefined>;
  mcpServers?: Record<string, McpServerConfig>;
  prompt: AsyncIterable<unknown>;
  binding: ClaudeWarmDelegateBinding;
}

export type ClaimClaudeHostedWarmSlotOutcome =
  | {
      claimed: true;
      query: Query;
      sessionId: string;
      parkedMs?: number;
      optionWarning?: string;
    }
  | {
      claimed: false;
      fallbackAllowed: true;
      reason: string;
    };

export async function claimClaudeHostedWarmSlot(
  slot: ClaudeHostedWarmSlotInstance,
  params: ClaimClaudeHostedWarmSlotParams,
): Promise<ClaimClaudeHostedWarmSlotOutcome> {
  if (!slot.isAlive()) {
    return { claimed: false, fallbackAllowed: true, reason: 'spare-not-alive' };
  }
  if (params.settings && hasUnsupportedClaimHookSettings(params.settings)) {
    return { claimed: false, fallbackAllowed: true, reason: 'unsupported-hook-settings' };
  }

  const claimEnv: Record<string, string> = {};
  if (params.env) {
    for (const key of CLAIM_ALLOWED_ENV_KEYS) {
      const next = params.env[key];
      if (typeof next === 'string' && next !== slot.env[key]) {
        claimEnv[key] = next;
      }
    }
  }

  let releasePrompt!: () => void;
  const promptGate = new Promise<void>((resolve) => { releasePrompt = resolve; });
  const gatedPrompt = (async function* () {
    await promptGate;
    yield* params.prompt;
  })();

  slot.bindDelegate(params.binding);

  const claimOptions: ClaimOptions = {
    cwd: params.cwd,
    model: params.model,
    permissionMode: params.permissionMode,
    ...(params.additionalDirectories?.length ? { additionalDirectories: params.additionalDirectories } : {}),
    ...(params.settings ? { settings: params.settings } : {}),
    ...(params.appendSystemPrompt !== undefined ? { appendSystemPrompt: params.appendSystemPrompt } : {}),
    ...(Object.keys(claimEnv).length ? { env: claimEnv } : {}),
  };

  let query: Query;
  try {
    query = slot.spare.claim({
      prompt: gatedPrompt as unknown as Parameters<SpareProcess['claim']>[0]['prompt'],
      options: claimOptions,
    });
  } catch (error) {
    releasePrompt();
    await slot.closeAndClean();
    return {
      claimed: false,
      fallbackAllowed: true,
      reason: error instanceof Error ? error.message : String(error),
    };
  }

  let sessionId = '';
  let parkedMs: number | undefined;
  let optionWarning: string | undefined;
  try {
    const settled = await slot.spare.claimed;
    sessionId = settled.sessionId;
    parkedMs = settled.parkedMs;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const claimMeta = (error as { claim?: { sessionId?: string; parkedMs?: number } } | null)?.claim;
    if (message.startsWith('option_not_applied') && claimMeta?.sessionId) {
      sessionId = claimMeta.sessionId;
      parkedMs = claimMeta.parkedMs;
      optionWarning = message;
    } else {
      releasePrompt();
      await slot.closeAndClean();
      return { claimed: false, fallbackAllowed: true, reason: message };
    }
  }

  if (params.mcpServers && Object.keys(params.mcpServers).length > 0) {
    try {
      await query.setMcpServers(params.mcpServers);
    } catch (error) {
      releasePrompt();
      await slot.closeAndClean();
      return {
        claimed: false,
        fallbackAllowed: true,
        reason: `set_mcp_failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  const originalClose = query.close.bind(query);
  query.close = () => {
    try {
      return originalClose();
    } finally {
      slot.unbindDelegate();
      void slot.cleanResources().catch(() => undefined);
    }
  };

  releasePrompt();
  return {
    claimed: true,
    query,
    sessionId,
    ...(parkedMs !== undefined ? { parkedMs } : {}),
    ...(optionWarning ? { optionWarning } : {}),
  };
}

export interface ClaudeHostedWarmPoolClaimRequest {
  accountId: string;
  configDir: string;
  binaryPath: string;
  env: Record<string, string | undefined>;
  oauthTokenVersion: string | null;
  managedSkillsSignature?: string;
}

export interface ClaudeHostedWarmPoolClaimResult {
  hit: true;
  reason: 'ready' | 'warming-joined';
  slot: ClaudeHostedWarmSlotInstance;
}

export interface ClaudeHostedWarmPoolMissResult {
  hit: false;
  reason: string;
}

export interface ClaudeHostedWarmPoolAdapter {
  claim(request: ClaudeHostedWarmPoolClaimRequest): Promise<ClaudeHostedWarmPoolClaimResult | ClaudeHostedWarmPoolMissResult>;
  noteSessionCommitted?(accountId: string): void;
}
