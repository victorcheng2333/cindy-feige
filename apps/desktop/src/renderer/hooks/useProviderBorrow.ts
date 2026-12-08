import { useRemoteProviderDisable } from '@/lib/remoteProviderDisable';
import { isBuiltinAgyProviderId } from '@cindy/maker-shared';
import { useMemo } from 'react';

import { sameRunLocationProvider, remoteInvocationModels, type ProviderView } from '@cindy/model-providers';

import { useControllableDevices } from '@/hooks/useControllableDevices';
import { useDevicesProviders } from '@/hooks/useDevicesProviders';
import { remoteProviderEntryKey } from '@/lib/remoteProviderGroups';
import {
  effectiveRunLocation,
  RUN_LOCATION_LOCAL,
  type RunLocationCandidate,
} from '@/lib/providerRunLocation';

export interface BorrowedProviderCatalog {
  provider: ProviderView;
  modelVisibilityOverrides?: Record<string, boolean>;
  loading: boolean;
}

export function useProviderBorrow(provider: ProviderView | null | undefined) {
  const devices = useControllableDevices();
  const visibility = useRemoteProviderDisable();
  const catalogs = useDevicesProviders(
    provider ? devices.map((device) => device.deviceId) : [],
    { retainDisplaySnapshot: true },
  );
  const candidates: RunLocationCandidate[] = !provider || isBuiltinAgyProviderId(provider.id) || provider.suspended || provider.agents.length === 0
    ? []
    : devices.flatMap((device) => {
      const offered = catalogs.get(device.deviceId)?.providers.find((entry) => entry.connected && !entry.suspended
        && entry.remoteInvocationEnabled === true && !(entry as { group?: unknown }).group
        && !visibility.isDisabled(device.deviceId, entry.id) && sameRunLocationProvider(provider, entry));
      return offered?.connected && !offered.suspended && offered.remoteInvocationEnabled === true
        ? [{ deviceId: device.deviceId, name: device.name, providerId: offered.id }]
        : [];
    });
  const location = provider
    ? effectiveRunLocation(provider as ProviderView & { runLocation?: string }, candidates)
    : RUN_LOCATION_LOCAL;
  const borrowed = location !== RUN_LOCATION_LOCAL
    ? candidates.find((candidate) => candidate.deviceId === location) ?? null
    : null;
  const device = candidates.find((candidate) => candidate.deviceId === location);
  const catalog = device ? catalogs.get(device.deviceId) : undefined;
  const offered = catalog?.providers.find((entry) => entry.id === device?.providerId);
  const remote = device && offered ? {
    key: remoteProviderEntryKey(device.deviceId, offered.id),
    deviceId: device.deviceId,
    deviceName: device.name,
    provider: remoteInvocationModels(offered),
    modelVisibilityOverrides: catalog?.modelVisibilityOverrides,
  } : null;
  const borrowedSnapshot = borrowed ? catalogs.get(borrowed.deviceId) : undefined;
  const borrowedOffered = borrowedSnapshot?.providers.find((entry) => entry.id === borrowed?.providerId);
  const overrides = borrowedSnapshot?.modelVisibilityOverrides;
  const loading = borrowedSnapshot?.loading ?? false;
  const borrowedCatalog = useMemo<BorrowedProviderCatalog | null>(
    () => borrowedOffered
      ? {
          provider: remoteInvocationModels(borrowedOffered),
          ...(overrides !== undefined ? { modelVisibilityOverrides: overrides } : {}),
          loading,
        }
      : null,
    [borrowedOffered, overrides, loading],
  );
  return { candidates, location, borrowed, borrowedCatalog, remote, routeProviderId: candidates.find(candidate => candidate.deviceId === location)?.providerId ?? provider?.id };
}
