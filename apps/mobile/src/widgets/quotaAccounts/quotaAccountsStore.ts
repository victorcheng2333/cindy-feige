import {
  deduplicateAccounts,
  readDeviceAccounts,
  refreshCandidates,
  refreshDeviceAccount,
  type Account,
  type DeviceAccountsEntry,
  type QuotaRead,
} from '@cindy/maker-shared/subscription-quota-accounts';
import type { DeviceLinkContextValue } from '@/device-link/DeviceLinkContext';
import { usageWidgetCandidates } from '../usageWidgetSync';

const MAX_CONCURRENT_DEVICES = 4;
const QUOTA_VIEWER_DEVICE_PREFIX = 'quota-cat-';

export type QuotaAccountsLink = Pick<DeviceLinkContextValue, 'invoke' | 'readDeviceList'>;

export interface QuotaAccountsState {
  owner: string | null;
  accounts: Account[];
  onlineComputers: number | null;
  updatedAtMs: number | null;
  reading: boolean;
  refreshingIds: readonly string[];
}

const EMPTY: QuotaAccountsState = {
  owner: null,
  accounts: [],
  onlineComputers: null,
  updatedAtMs: null,
  reading: false,
  refreshingIds: [],
};

let state = EMPTY;
let entries = new Map<string, DeviceAccountsEntry>();
let agyCaches = new Map<string, Account[]>();
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function publish(patch: Partial<QuotaAccountsState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export function readQuotaAccounts(): QuotaAccountsState {
  return state;
}

export function subscribeQuotaAccounts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function claimQuotaAccounts(owner: string | null) {
  if (state.owner === owner) return;
  entries = new Map();
  agyCaches = new Map();
  inFlight = null;
  publish({ ...EMPTY, owner });
}

function reader(link: QuotaAccountsLink, deviceId: string, owner: string): QuotaRead {
  return async (channel, args = []) => {
    if (state.owner !== owner) throw new Error('Quota read expired');
    try {
      return await link.invoke(deviceId, channel, args, { background: true });
    } catch (error) {
      if (String(error).includes('CHANNEL_NOT_ALLOWED')) {
        throw Object.assign(new Error('Channel not allowed'), { code: 'CHANNEL_NOT_ALLOWED' });
      }
      throw error;
    }
  };
}

async function readAll(link: QuotaAccountsLink, owner: string) {
  const { devices, stale, partial } = await link.readDeviceList();
  if (state.owner !== owner) return;
  const targets = usageWidgetCandidates(devices).filter(
    (device) => !device.deviceId.startsWith(QUOTA_VIEWER_DEVICE_PREFIX),
  );
  if (!stale && !partial) {
    const online = new Set(targets.map((device) => device.deviceId));
    for (const id of [...entries.keys()]) if (!online.has(id)) entries.delete(id);
  }
  publish({ onlineComputers: targets.length, accounts: deduplicateAccounts([...entries.values()]) });
  let cursor = 0;
  let answered = false;
  await Promise.all(
    Array.from({ length: Math.min(MAX_CONCURRENT_DEVICES, targets.length) }, async () => {
      while (cursor < targets.length && state.owner === owner) {
        const { deviceId } = targets[cursor++]!;
        try {
          const read = reader(link, deviceId, owner);
          const catalog = await read('maker:provider:list');
          const result = await readDeviceAccounts(read, catalog, agyCaches.get(deviceId));
          if (state.owner !== owner) return;
          if (result.agyCache) agyCaches.set(deviceId, result.agyCache);
          else agyCaches.delete(deviceId);
          entries.set(deviceId, {
            deviceId,
            online: true,
            remoteControlEnabled: true,
            accounts: result.accounts,
          });
          answered = true;
          publish({ accounts: deduplicateAccounts([...entries.values()]) });
        } catch {
          continue;
        }
      }
    }),
  );
  if (answered && state.owner === owner) publish({ updatedAtMs: Date.now() });
}

export function refreshQuotaAccounts(link: QuotaAccountsLink): Promise<void> {
  const { owner } = state;
  if (!owner) return Promise.resolve();
  if (inFlight) return inFlight;
  publish({ reading: true });
  const run = readAll(link, owner)
    .catch(() => undefined)
    .finally(() => {
      if (inFlight !== run) return;
      inFlight = null;
      publish({ reading: false });
    });
  inFlight = run;
  return run;
}

export async function refreshQuotaAccount(link: QuotaAccountsLink, accountId: string): Promise<void> {
  const { owner } = state;
  if (!owner || state.refreshingIds.includes(accountId)) return;
  publish({ refreshingIds: [...state.refreshingIds, accountId] });
  try {
    for (const { deviceId, account } of refreshCandidates([...entries.values()], accountId)) {
      const next = await refreshDeviceAccount(
        reader(link, deviceId, owner),
        account,
        entries.get(deviceId)?.accounts ?? [],
      );
      if (state.owner !== owner) return;
      const entry = entries.get(deviceId);
      if (!next || !entry) continue;
      entries.set(deviceId, { ...entry, accounts: next });
      publish({ accounts: deduplicateAccounts([...entries.values()]), updatedAtMs: Date.now() });
      return;
    }
  } finally {
    if (state.owner === owner) {
      publish({ refreshingIds: state.refreshingIds.filter((id) => id !== accountId) });
    }
  }
}
