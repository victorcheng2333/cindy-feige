import { isolatedBotProfile, type PiExtraSpawnConfigContext, type StartSessionOptions } from '@cindy/maker-core';

export function agyMcpBridgeContext(
  opts: Pick<StartSessionOptions, 'sessionId' | 'sessionInstanceId' | 'workingDir' | 'vendorOptions' | 'botRuntimeProfile'>,
  memory: { enabled: boolean; scopeKey?: string },
): PiExtraSpawnConfigContext {
  const botMcpPolicy = isolatedBotProfile(opts.botRuntimeProfile)?.mcpPolicy;
  return {
    agentKind: 'antigravity',
    sessionId: opts.sessionId,
    sessionInstanceId: opts.sessionInstanceId,
    workingDir: opts.workingDir,
    vendorOptions: opts.vendorOptions,
    memoryEnabled: memory.enabled,
    memoryScopeKey: memory.scopeKey,
    ...(botMcpPolicy ? { botMcpPolicy } : {}),
    mcpCallerKind: 'unknown',
    mcpCallerAttested: false,
  };
}
