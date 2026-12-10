import type { ProviderView } from '@cindy/model-providers';

import { readProviderGroupSummary, type ProviderGroupConfig } from './providerGroup.js';

export function remoteProviderEntryKey(agentDeviceId: string, providerId: string): string {
  return `${agentDeviceId}\n${providerId}`;
}

export function remoteProviderGroupOf(provider: ProviderView): ProviderGroupConfig | null {
  return readProviderGroupSummary((provider as { group?: unknown }).group, provider.id);
}

export interface RemoteProviderGroupEntry {
  deviceId: string | null;
  providerId: string;
}

export interface RemoteProviderGroups {
  hidden: ReadonlySet<string>;
  groups: ReadonlyMap<string, ProviderGroupConfig>;
  memberOf: ReadonlyMap<string, RemoteProviderGroupEntry>;
}

export interface CollectRemoteProviderGroupsOptions {
  includeDisabledGroups?: boolean;
}

export function collectRemoteProviderGroups(
  catalogs: Iterable<{ deviceId: string; providers: readonly ProviderView[] }>,
  _localGroups: Readonly<Record<string, ProviderGroupConfig>> = {},
  options: CollectRemoteProviderGroupsOptions = {},
): RemoteProviderGroups {
  const groups = new Map<string, ProviderGroupConfig>();
  for (const { deviceId, providers } of catalogs) {
    for (const provider of providers) {
      const config = remoteProviderGroupOf(provider);
      if (!config) continue;
      if (provider.remoteInvocationEnabled !== true && !options.includeDisabledGroups) continue;
      groups.set(remoteProviderEntryKey(deviceId, provider.id), config);
    }
  }
  return { hidden: new Set(), groups, memberOf: new Map() };
}

export interface ProviderGroupTaskRoute {
  agentDeviceId: string | null;
  providerId: string;
}

export function providerGroupMemberOfRoute(
  config: ProviderGroupConfig,
  ownerDeviceId: string | null,
  route: ProviderGroupTaskRoute,
  taskDeviceId: string | null,
): ProviderGroupTaskRoute | undefined {
  const atTask = (deviceId: string | null) => (deviceId && deviceId === taskDeviceId ? null : deviceId);
  const routeDeviceId = atTask(route.agentDeviceId);
  for (const member of config.members) {
    const location = member.kind === 'local' ? ownerDeviceId : atTask(member.agentDeviceId);
    if (location === routeDeviceId && member.providerId === route.providerId) {
      return { agentDeviceId: location, providerId: member.providerId };
    }
  }
  return undefined;
}
