import { isBuiltinAgyProviderId } from '@cindy/maker-shared';
import type { ProviderView } from '@cindy/model-providers';

export function isLocalAgyRouteOffered(
  providers: readonly Pick<ProviderView, 'id' | 'connected' | 'suspended' | 'models'>[],
  route: { providerId: string | null; model: string; agentDeviceId?: string | null },
): boolean {
  if (route.agentDeviceId || !isBuiltinAgyProviderId(route.providerId)) return false;
  const provider = providers.find(candidate => candidate.id === route.providerId);
  return !!provider?.connected && !provider.suspended
    && (provider.models.antigravity ?? []).some(model => model.id === route.model && model.disabled !== true);
}
