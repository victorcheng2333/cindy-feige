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
import {
  applyAccountOrder,
  keepLastReadings,
  markCached,
  mergeAccountOrder,
  parseQuotaAccountsCache,
  serializeQuotaAccountsCache,
  type AccountOrder,
} from './quotaAccountsCache.js';

const MAX_CONCURRENT_DEVICES = 4;
const QUOTA_VIEWER_DEVICE_PREFIX = 'quota-cat-';

export interface QuotaAccountsLink {
  listComputers(): Promise<{ deviceIds: string[]; complete: boolean }>;
  invoke(deviceId: string, channel: string, args: unknown[]): Promise<unknown>;
}

export interface QuotaAccountsPersistence {
  load(key: string): string | null | Promise<string | null>;
  save(key: string, value: string): void | Promise<void>;
}

export interface QuotaAccountsState {
  owner: string | null;
  accounts: Account[];
  onlineComputers: number | null;
  updatedAtMs: number | null;
  cachedAtMs: number | null;
  reading: boolean;
  refreshingIds: readonly string[];
}

const EMPTY: QuotaAccountsState = {
  owner: null,
  accounts: [],
  onlineComputers: null,
  updatedAtMs: null,
  cachedAtMs: null,
  reading: false,
  refreshingIds: [],
};

export function createQuotaAccountsStore(persistence?: QuotaAccountsPersistence) {
  let state = EMPTY;
  let order: AccountOrder = [];
  let cacheKey: string | null = null;
  let cachedSince: number | null = null;
  let hydration: Promise<void> | null = null;
  let entries = new Map<string, DeviceAccountsEntry>();
  let agyCaches = new Map<string, Account[]>();
  let inFlight: Promise<void> | null = null;
  const listeners = new Set<() => void>();

  function publish(patch: Partial<QuotaAccountsState>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  function accountsPatch(): Pick<QuotaAccountsState, 'accounts' | 'cachedAtMs'> {
    const accounts = applyAccountOrder(deduplicateAccounts([...entries.values()]), order);
    return { accounts, cachedAtMs: accounts.some((account) => account.cached) ? cachedSince : null };
  }

  function restore(owner: string, serialized: string | null) {
    if (state.owner !== owner) return;
    const cached = parseQuotaAccountsCache(serialized);
    if (!cached) return;
    order = cached.order;
    for (const { deviceId, accounts } of cached.devices) {
      if (entries.has(deviceId)) continue;
      entries.set(deviceId, { deviceId, online: true, remoteControlEnabled: true, accounts: markCached(accounts) });
      const agy = accounts.filter((account) =>
        account.service === 'Antigravity' && !account.failed && account.windows.length > 0);
      if (agy.length) agyCaches.set(deviceId, agy);
    }
    cachedSince = cached.updatedAtMs;
    publish({ ...accountsPatch(), updatedAtMs: cached.updatedAtMs });
  }

  function hydrate(owner: string, key: string) {
    if (!persistence) return;
    try {
      const loaded = persistence.load(key);
      if (loaded === null || typeof loaded === 'string') {
        restore(owner, loaded);
        return;
      }
      const pending = loaded.then((value) => restore(owner, value)).catch(() => undefined).then(() => {
        if (hydration === pending) hydration = null;
      });
      hydration = pending;
    } catch {
      return;
    }
  }

  function persist() {
    const key = cacheKey;
    if (!persistence || !key || hydration) return;
    const serialized = serializeQuotaAccountsCache({
      order: [...order],
      updatedAtMs: state.updatedAtMs,
      devices: [...entries.values()],
    });
    void (async () => persistence.save(key, serialized))().catch(() => undefined);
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
    await hydration;
    if (state.owner !== owner) return;
    const listed = await link.listComputers();
    if (state.owner !== owner) return;
    const targets = listed.deviceIds.filter((id) => !id.startsWith(QUOTA_VIEWER_DEVICE_PREFIX));
    if (listed.complete && targets.length > 0) {
      const online = new Set(targets);
      for (const id of [...entries.keys()]) if (!online.has(id)) entries.delete(id);
    }
    if (listed.complete && targets.length === 0) {
      if (state.cachedAtMs === null) cachedSince = state.updatedAtMs;
      for (const [id, entry] of entries) entries.set(id, { ...entry, accounts: markCached(entry.accounts) });
    }
    publish({ onlineComputers: targets.length, ...accountsPatch() });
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
              accounts: keepLastReadings(entries.get(deviceId)?.accounts ?? [], result.accounts),
            });
            answered = true;
            publish(accountsPatch());
          } catch {
            continue;
          }
        }
      }),
    );
    if (!answered || state.owner !== owner) return;
    publish({ updatedAtMs: Date.now() });
    persist();
  }

  return {
    read: (): QuotaAccountsState => state,

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    claim(owner: string | null, key: string | null = owner) {
      if (state.owner === owner) return;
      entries = new Map();
      agyCaches = new Map();
      inFlight = null;
      order = [];
      hydration = null;
      cacheKey = owner ? key : null;
      cachedSince = null;
      publish({ ...EMPTY, owner });
      if (owner && key) hydrate(owner, key);
    },

    reorder(accountIds: readonly string[]) {
      if (!state.owner || !state.accounts.length) return;
      order = mergeAccountOrder(state.accounts, accountIds, order);
      publish(accountsPatch());
      persist();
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
          entries.set(deviceId, { ...entry, accounts: keepLastReadings(entry.accounts, next) });
          publish({ ...accountsPatch(), updatedAtMs: Date.now() });
          persist();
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
