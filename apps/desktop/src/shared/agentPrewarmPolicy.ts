import { isAgentDevicePrewarmEligible } from './agentDevicePrewarm.js';
const GIB = 1024 * 1024 * 1024;
const MID_MEMORY_MIN_BYTES = 22 * GIB;
const HIGH_MEMORY_MIN_BYTES = 44 * GIB;

export const AGENT_PREWARM_MAX_WARM = 2;
export const AGENT_PREWARM_MAX_WARM_CAP = 4;
export const AGENT_PREWARM_DWELL_DELAY_MS = 300;
export const AGENT_PREWARM_SESSION_SOURCES: ReadonlySet<string> = new Set([
  'user',
  'desktop',
  'plugin',
  'side-chat',
]);

export const AGENT_PREWARM_COMPANION_ROLES: ReadonlySet<string> = new Set(['canonical', 'thread']);

export interface AgentPrewarmSessionRow {
  status: string | null;
  source: string | null;
  workingDir: string | null;
  remoteHostId: string | null;
  agentDeviceId: string | null;
  agentKind?: string | null;
  companionRole?: string | null;
  orcaRole: string | null;
}

export function resolveAgentPrewarmMaxWarm(totalMemBytes: number): number {
  if (!Number.isFinite(totalMemBytes) || totalMemBytes <= 0) return AGENT_PREWARM_MAX_WARM;
  if (totalMemBytes >= HIGH_MEMORY_MIN_BYTES) return AGENT_PREWARM_MAX_WARM_CAP;
  if (totalMemBytes >= MID_MEMORY_MIN_BYTES) return 3;
  return AGENT_PREWARM_MAX_WARM;
}

export function isAgentPrewarmEligible(row: AgentPrewarmSessionRow | undefined): boolean {
  return (
    !!row &&
    row.status === 'active' &&
    !!row.workingDir &&
    !row.remoteHostId &&
    isAgentDevicePrewarmEligible(row.agentKind, row.agentDeviceId) &&
    row.orcaRole !== 'worker' &&
    (row.source === 'bot'
      ? !!row.companionRole && AGENT_PREWARM_COMPANION_ROLES.has(row.companionRole)
      : AGENT_PREWARM_SESSION_SOURCES.has(row.source ?? 'user'))
  );
}
