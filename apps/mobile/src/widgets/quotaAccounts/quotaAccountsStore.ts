import {
  createQuotaAccountsStore,
  type QuotaAccountsLink as SharedLink,
} from '@cindy/maker-shared/quota-accounts-store';
import type { DeviceLinkContextValue } from '@/device-link/DeviceLinkContext';
import { usageWidgetCandidates } from '../usageWidgetSync';

export type { QuotaAccountsState } from '@cindy/maker-shared/quota-accounts-store';
export type QuotaAccountsLink = Pick<DeviceLinkContextValue, 'invoke' | 'readDeviceList'>;

const store = createQuotaAccountsStore();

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
export const refreshQuotaAccounts = (link: QuotaAccountsLink) => store.refreshAll(adapt(link));
export const refreshQuotaAccount = (link: QuotaAccountsLink, accountId: string) =>
  store.refreshOne(adapt(link), accountId);
