import { disableShareAvailability } from './providerShareAvailabilityTransport.js';
import { createAvailabilityPolicy } from './providerShareAvailabilityPolicyCore.js';
import { disableAgentNetPoolShare } from './agentNetPoolDisabler.js';
const policy = createAvailabilityPolicy(disableShareAvailability, { disableAgentNetPool: id => disableAgentNetPoolShare(id) });

export function withAvailabilityPolicyLock<T>(work: () => Promise<T>): Promise<T> {
  return policy.withAvailabilityPolicyLock(work);
}

export function rememberAvailabilityShare(shareId: string, providerId: string, transport?: 'agent-net'): Promise<void> {
  return policy.rememberAvailabilityShare(shareId, providerId, transport);
}

export function withAvailabilityPolicyMutation<T>(providerId: string | undefined, work: () => Promise<T>): Promise<T> {
  return policy.withAvailabilityPolicyMutation(providerId, work);
}

export function hasAgentNetPoolRegistration(shareId: string): boolean {
  return policy.hasAgentNetPoolRegistration(shareId);
}
