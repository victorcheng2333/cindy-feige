import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  createQuotaAccountsStore,
  type QuotaAccountsLink as SharedLink,
} from '@cindy/maker-shared/quota-accounts-store';
import type { DeviceLinkContextValue } from '@/device-link/DeviceLinkContext';
import { usageWidgetCandidates } from '../usageWidgetSync';

export type { QuotaAccountsState } from '@cindy/maker-shared/quota-accounts-store';
export type QuotaAccountsLink = Pick<DeviceLinkContextValue, 'invoke' | 'readDeviceList'>;

const STORAGE_PREFIX = 'xdt.quotaAccounts.v1.';
let storageTail: Promise<unknown> = Promise.resolve();

function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const next = storageTail.then(operation, operation);
  storageTail = next.catch(() => undefined);
  return next;
}

const store = createQuotaAccountsStore({
  load: (userId) => enqueue(() => AsyncStorage.getItem(STORAGE_PREFIX + userId)),
  save: (userId, value) => enqueue(() => AsyncStorage.setItem(STORAGE_PREFIX + userId, value)),
});

function adapt(link: QuotaAccountsLink): SharedLink {
  return {
    async listComputers() {
      const { devices, stale, partial } = await link.readDeviceList();
      return {
        deviceIds: usageWidgetCandidates(devices).map((device) => device.deviceId),
        complete: !stale && !partial,
      };
    },
    invoke: (deviceId, channel, args) => link.invoke(deviceId, channel, args, { background: true }),
  };
}

export const readQuotaAccounts = store.read;
export const subscribeQuotaAccounts = store.subscribe;
export const claimQuotaAccounts = store.claim;
export const reorderQuotaAccounts = store.reorder;
export function clearQuotaAccountsCache(): Promise<void> {
  store.claim(null);
  return enqueue(async () => {
    const keys = (await AsyncStorage.getAllKeys()).filter((key) => key.startsWith(STORAGE_PREFIX));
    if (keys.length) await AsyncStorage.multiRemove(keys);
  });
}
export const refreshQuotaAccounts = (link: QuotaAccountsLink) => store.refreshAll(adapt(link));
export const refreshQuotaAccount = (link: QuotaAccountsLink, accountId: string) =>
  store.refreshOne(adapt(link), accountId);
