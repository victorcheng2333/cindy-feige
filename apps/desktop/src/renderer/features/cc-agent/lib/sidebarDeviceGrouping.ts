import type { DeviceLinkConnectionStatus } from '@/lib/ccAgent.types';
import type { RemoteDeviceSummary } from '../../device-link/remoteProjectsStore';
import type { SwitcherDevice } from '../../device-link/switcherDevices';

export interface SidebarDeviceInfo {
  name: string;
  online: boolean;
  connected: boolean;
}

export function buildSidebarDeviceIndex(
  devices: readonly SwitcherDevice[],
  syncedDevices: readonly Pick<RemoteDeviceSummary, 'deviceId' | 'connectionStatus'>[] = [],
  bootstrapLoadingDeviceIds: ReadonlySet<string> = new Set(),
): Map<string, SidebarDeviceInfo> {
  const shardStatus = new Map<string, DeviceLinkConnectionStatus>(
    syncedDevices.map((device) => [device.deviceId, device.connectionStatus]),
  );
  const index = new Map<string, SidebarDeviceInfo>();
  for (const device of devices) {
    if (device.status === 'rejected') continue;
    const status: DeviceLinkConnectionStatus =
      device.status === 'connected'
        ? 'connected'
        : bootstrapLoadingDeviceIds.has(device.deviceId)
          ? 'connecting'
          : (shardStatus.get(device.deviceId) ?? 'connecting');
    index.set(device.deviceId, {
      name: device.name,
      online: device.presenceKnown === false ? status !== 'disconnected' : device.online,
      connected: status === 'connected',
    });
  }
  return index;
}
