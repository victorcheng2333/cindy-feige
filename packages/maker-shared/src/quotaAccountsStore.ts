import {
  deduplicateAccounts,
  readDeviceAccounts,
  refreshCandidates,
  refreshDeviceAccount,
  resolveAccountGroups,
  type Account,
  type DeviceAccountsEntry,
  type QuotaRead,
} from './subscriptionQuotaAccounts.js';

const MAX_CONCURRENT_DEVICES = 4;
const QUOTA_VIEWER_DEVICE_PREFIX = 'quota-cat-';

export interface QuotaAccountsLink {
  listComputers(): Promise<{ deviceIds: string[]; complete: boolean }>;
  invoke(deviceId: string, channel: string, args: unknown[]): Promise<unknown>;
}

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

export function createQuotaAccountsStore() {
  let state = EMPTY;
  let entries = new Map<string, DeviceAccountsEntry>();
  let agyCaches = new Map<string, Account[]>();
  let inFlight: Promise<void> | null = null;
  const listeners = new Set<() => void>();

  function publish(patch: Partial<QuotaAccountsState>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  function reader(link: QuotaAccountsLink, deviceId: string, owner: string): QuotaRead {
    return async (channel, args = []) => {
      if (state.owner !== owner) throw new Error('Quota read expired');
      try {
        return await link.invoke(deviceId, channel, args);
      } catch (error) {
        const code = String((error as { code?: unknown } | null)?.code ?? '');
        if (`${code} ${String(error)}`.includes('CHANNEL_NOT_ALLOWED')) {
          throw Object.assign(new Error('Channel not allowed'), { code: 'CHANNEL_NOT_ALLOWED' });
        }
        throw error;
      }
    };
  }

  async function readAll(link: QuotaAccountsLink, owner: string) {
    const listed = await link.listComputers();
    if (state.owner !== owner) return;
    const targets = listed.deviceIds.filter((id) => !id.startsWith(QUOTA_VIEWER_DEVICE_PREFIX));
    if (listed.complete) {
      const online = new Set(targets);
      for (const id of [...entries.keys()]) if (!online.has(id)) entries.delete(id);
    }
    publish({ onlineComputers: targets.length, accounts: deduplicateAccounts([...entries.values()]) });
    let cursor = 0;
    let answered = false;
    await Promise.all(
      Array.from({ length: Math.min(MAX_CONCURRENT_DEVICES, targets.length) }, async () => {
        while (cursor < targets.length && state.owner === owner) {
          const deviceId = targets[cursor++]!;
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

  return {
    read: (): QuotaAccountsState => state,

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    claim(owner: string | null) {
      if (state.owner === owner) return;
      entries = new Map();
      agyCaches = new Map();
      inFlight = null;
      publish({ ...EMPTY, owner });
    },

    members(): Map<string, Array<{ deviceId: string; account: Account }>> {
      return resolveAccountGroups([...entries.values()]);
    },

    refreshAll(link: QuotaAccountsLink): Promise<void> {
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
    },

    async refreshOne(link: QuotaAccountsLink, accountId: string): Promise<void> {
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
    },
  };
}
