import { isProviderShareAgentDeviceId } from './providerShare.js';

const OWN_DEVICE_PREWARM_AGENT_KINDS: ReadonlySet<string> = new Set([
  'antigravity',
  'claude-code',
  'cc',
  'codex',
]);

export function isAgentDevicePrewarmEligible(agentKind: unknown, agentDeviceId: unknown): boolean {
  if (!agentDeviceId) return true;
  return typeof agentDeviceId === 'string' &&
    typeof agentKind === 'string' &&
    OWN_DEVICE_PREWARM_AGENT_KINDS.has(agentKind) &&
    !isProviderShareAgentDeviceId(agentDeviceId);
}
