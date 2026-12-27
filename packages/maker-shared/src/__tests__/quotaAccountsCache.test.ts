import { describe, expect, it, vi } from 'vitest';

import {
  applyAccountOrder,
  keepLastReadings,
  mergeAccountOrder,
  moveAccountId,
  parseQuotaAccountsCache,
  serializeQuotaAccountsCache,
} from '../quotaAccountsCache.js';
import { createQuotaAccountsStore, type QuotaAccountsPersistence } from '../quotaAccountsStore.js';
import type { Account } from '../subscriptionQuotaAccounts.js';

const RESET = Math.floor(Date.now() / 1000) + 200_000;
const account = (id: string, patch: Partial<Account> = {}): Account => ({
  id, service: 'Claude', name: 'Claude', plan: 'Max', identity: `${id}@example.com`,
  windows: [{ minutes: 10_080, left: 50, reset: RESET }], updated: 1, failed: false, ...patch,
});
const ids = (accounts: readonly { id: string }[]) => accounts.map(({ id }) => id);

describe('account order', () => {
  it('applies the saved order and puts accounts it has never seen last', () => {
    const order = mergeAccountOrder([account('a'), account('b'), account('c')], ['c', 'a', 'b'], []);
    expect(ids(applyAccountOrder([account('a'), account('b'), account('c'), account('new')], order)))
      .toEqual(['c', 'a', 'b', 'new']);
  });

  it('keeps the place of accounts that are away while the others are reordered', () => {
    const all = [account('a'), account('b'), account('c'), account('d')];
    const saved = mergeAccountOrder(all, ['a', 'b', 'c', 'd'], []);
    const next = mergeAccountOrder([all[0]!, all[2]!, all[3]!], ['d', 'a', 'c'], saved);
    expect(ids(applyAccountOrder(all, next))).toEqual(['d', 'a', 'b', 'c']);
  });

  it('follows an account whose id changes because another computer supplied its key', () => {
    const codex = (id: string) => account(id, { service: 'ChatGPT', identity: 'me@example.com' });
    const saved = mergeAccountOrder([account('a'), codex('codex:email:me@example.com')], ['codex:email:me@example.com', 'a'], []);
    expect(ids(applyAccountOrder([account('a'), codex('codex:key:k')], saved))).toEqual(['codex:key:k', 'a']);
    const again = mergeAccountOrder([account('a'), codex('codex:key:k')], ['codex:key:k', 'a'], saved);
    expect(again).toHaveLength(2);
  });

  it('keeps two workspaces under one email apart', () => {
    const work = account('codex:key:1', { service: 'ChatGPT', identity: 'me@example.com' });
    const home = account('codex:key:2', { service: 'ChatGPT', identity: 'me@example.com' });
    const saved = mergeAccountOrder([work, home], [home.id, work.id], []);
    expect(ids(applyAccountOrder([work, home], saved))).toEqual([home.id, work.id]);
  });

  it('moves one entry and clamps the target', () => {
    expect(moveAccountId(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveAccountId(['a', 'b', 'c'], 2, -5)).toEqual(['c', 'a', 'b']);
  });
});

describe('last readings', () => {
  it('keeps the previous windows when one account could not be read', () => {
    const [kept] = keepLastReadings([account('a')], [account('a', { windows: [], failed: true, updated: null })]);
    expect(kept).toMatchObject({ issue: 'stale-reading', failed: false, windows: [{ left: 50 }], updated: 1 });
  });

  it('does not lend them to a signed-out account or a different login in the same slot', () => {
    const empty = { windows: [], failed: true };
    expect(keepLastReadings([account('a')], [account('a', { ...empty, issue: 'signed-out' })])[0]!.windows).toEqual([]);
    expect(keepLastReadings([account('a')], [account('a', { ...empty, identity: 'other@example.com' })])[0]!.windows).toEqual([]);
  });

  it('round-trips, ignores damaged data and drops old readings without losing the order', () => {
    const now = Date.now();
    const cache = { order: [{ id: 'a', alias: 'Claude:a@example.com' }], updatedAtMs: now, devices: [{ deviceId: 'mac', accounts: [account('a')] }] };
    const text = serializeQuotaAccountsCache(cache);
    expect(parseQuotaAccountsCache(text, now)).toEqual(cache);
    expect(parseQuotaAccountsCache(text, now + 15 * 86_400_000)).toEqual({ order: cache.order, updatedAtMs: null, devices: [] });
    for (const damaged of [null, '', '{', '[]', '{"version":2}']) expect(parseQuotaAccountsCache(damaged)).toBeNull();
    expect(parseQuotaAccountsCache(JSON.stringify({ version: 1, updatedAtMs: now, order: [1], devices: [{ deviceId: 'mac', accounts: [{ id: 'x' }] }] }), now))
      .toEqual({ order: [], updatedAtMs: now, devices: [{ deviceId: 'mac', accounts: [] }] });
  });
});

function harness() {
  const disk = new Map<string, string>();
  const persistence: QuotaAccountsPersistence = {
    load: vi.fn(async (key) => disk.get(key) ?? null),
    save: vi.fn((key, value) => { disk.set(key, value); }),
  };
  const computers = { ids: ['mac'], used: 10, failing: false };
  const link = {
    listComputers: async () => ({ deviceIds: computers.ids, complete: true }),
    invoke: async (_deviceId: string, channel: string, args: unknown[]) => {
      if (computers.failing) throw new Error('unreachable');
      if (channel === 'maker:provider:list') {
        return { providers: [{ id: 'anthropic', connected: true, auth: { method: 'oauth', native: 'claude' } }] };
      }
      if (channel === 'maker:subscription-accounts' && (args[0] as { providerId: string }).providerId === 'anthropic') {
        return {
          providerId: 'anthropic', configured: true,
          accounts: ['a', 'b'].map((id) => ({
            id, identity: `${id}@example.com`, accountKey: id, plan: 'max',
            usage: { claude: { updatedAt: 1, sevenDay: { utilization: computers.used, resetsAt: RESET } } },
          })),
        };
      }
      throw Object.assign(new Error('old'), { code: 'CHANNEL_NOT_ALLOWED' });
    },
  };
  return { disk, persistence, computers, link };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('quota accounts store on disk', () => {
  it('shows the last readings and the saved order right after a restart, then replaces them', async () => {
    const { persistence, computers, link } = harness();
    const first = createQuotaAccountsStore(persistence);
    first.claim('user:1', 'user');
    await first.refreshAll(link);
    first.reorder(ids(first.read().accounts).reverse());
    const saved = ids(first.read().accounts);
    expect(saved).toEqual(['claude:email:b@example.com', 'claude:email:a@example.com']);

    const second = createQuotaAccountsStore(persistence);
    second.claim('user:9', 'user');
    await settle();
    expect(ids(second.read().accounts)).toEqual(saved);
    expect(second.read().accounts.every((item) => item.cached && item.windows[0]!.left === 90)).toBe(true);
    expect(second.read().cachedAtMs).toBe(first.read().updatedAtMs);

    computers.used = 40;
    await second.refreshAll(link);
    expect(ids(second.read().accounts)).toEqual(saved);
    expect(second.read().accounts.some((item) => item.cached)).toBe(false);
    expect(second.read()).toMatchObject({ cachedAtMs: null, accounts: [{ windows: [{ left: 60 }] }, {}] });
  });

  it('keeps showing the last readings, marked as such, when no computer can be read', async () => {
    const { persistence, computers, link } = harness();
    const store = createQuotaAccountsStore(persistence);
    store.claim('user:1', 'user');
    await store.refreshAll(link);
    const readAt = store.read().updatedAtMs;
    computers.ids = [];
    await store.refreshAll(link);
    expect(store.read()).toMatchObject({ onlineComputers: 0, cachedAtMs: readAt, updatedAtMs: readAt });
    expect(store.read().accounts).toHaveLength(2);

    const restarted = createQuotaAccountsStore(persistence);
    restarted.claim('user:2', 'user');
    computers.ids = ['mac'];
    computers.failing = true;
    await restarted.refreshAll(link);
    expect(restarted.read().accounts).toHaveLength(2);
    expect(restarted.read()).toMatchObject({ reading: false, cachedAtMs: readAt });
  });

  it('never saves over the stored order before it has been read back', async () => {
    const { disk, persistence, link } = harness();
    const first = createQuotaAccountsStore(persistence);
    first.claim('user:1', 'user');
    await first.refreshAll(link);
    first.reorder(ids(first.read().accounts).reverse());
    const second = createQuotaAccountsStore(persistence);
    second.claim('user:2', 'user');
    await second.refreshAll(link);
    expect(ids(second.read().accounts)[0]).toBe('claude:email:b@example.com');
    expect(ids(JSON.parse(disk.get('user')!).order)[0]).toBe('claude:email:b@example.com');
  });

  it('does not show one user the readings of another', async () => {
    const { persistence, link } = harness();
    const store = createQuotaAccountsStore(persistence);
    store.claim('user:1', 'user');
    await store.refreshAll(link);
    store.claim('other:2', 'other');
    await settle();
    expect(store.read()).toMatchObject({ owner: 'other:2', accounts: [], cachedAtMs: null });
  });
});
