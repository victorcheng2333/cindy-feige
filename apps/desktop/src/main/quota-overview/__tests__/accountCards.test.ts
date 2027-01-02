import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createQuotaAccountsStore } from '@cindy/maker-shared/quota-accounts-store';
import { describe, expect, it, vi } from 'vitest';

import { accountCardsPersistence, buildMenubarAccounts, SELF_COMPUTER } from '../accountCardsCore.js';

const LOGOS = { Claude: 'claude', Antigravity: 'agy', ChatGPT: 'codex', Plugin: 'plugin' };
const RESET = Math.floor(Date.now() / 1000) + 200_000;

function claudePool(used: number) {
  return {
    providerId: 'anthropic',
    configured: true,
    accounts: [{
      id: 'default', identity: 'work@example.com', accountKey: 'key-a', plan: 'max',
      usage: { claude: { updatedAt: used, fiveHour: { utilization: 100 }, sevenDay: { utilization: used, resetsAt: RESET } } },
    }, {
      id: 'second', identity: 'home@example.com', accountKey: 'key-b', plan: 'max', status: 'signed-out',
    }],
  };
}

const agyPool = {
  providerId: 'antigravity',
  configured: true,
  accounts: [{
    id: 'one', identity: 'me@example.com', plan: 'AI Ultra',
    usage: { plugin: { updatedAt: 1, windows: [
      { label: 'Gemini Models · 7d', windowMinutes: 10_080, remainingPercent: 91, resetsAt: RESET * 1000 },
    ] } },
  }, {
    id: 'two', identity: 'you@example.com',
    usage: { plugin: { updatedAt: 1, windows: [
      { label: 'Gemini Models · 7d', windowMinutes: 10_080, remainingPercent: 15, resetsAt: RESET * 1000 },
    ] } },
  }],
};

function link(remoteAgy = true) {
  const invoke = vi.fn(async (deviceId: string, channel: string, args: unknown[]) => {
    if (channel === 'maker:provider:list') {
      return { providers: [{ id: 'anthropic', connected: true, auth: { method: 'oauth', native: 'claude' } }] };
    }
    const providerId = (args[0] as { providerId?: string } | undefined)?.providerId;
    if (channel === 'maker:subscription-accounts' && providerId === 'anthropic') return claudePool(deviceId === SELF_COMPUTER ? 10 : 40);
    if (channel === 'maker:subscription-accounts' && deviceId === 'mac-b' && remoteAgy) return agyPool;
    throw Object.assign(new Error('old'), { code: 'CHANNEL_NOT_ALLOWED' });
  });
  return { invoke, listComputers: async () => ({ deviceIds: [SELF_COMPUTER, 'mac-b', 'quota-cat-viewer'], complete: true }) };
}

describe('menu bar account cards', () => {
  it('lists each account once across computers with full email, including Antigravity accounts signed in elsewhere', async () => {
    const store = createQuotaAccountsStore();
    store.claim('owner');
    const source = link();
    await store.refreshAll(source);
    const { cards, reading } = buildMenubarAccounts(store.read(), store.members(), {
      anthropic: {}, 'remote:mac-b:anthropic': {}, 'remote:mac-b:antigravity:account:two': {},
    }, LOGOS);

    expect(reading).toBe(false);
    expect(cards.map(card => [card.title, card.identity])).toEqual([
      ['Claude', 'home@example.com'],
      ['Claude', 'work@example.com'],
      ['Antigravity', 'me@example.com'],
      ['Antigravity', 'you@example.com'],
    ]);
    expect(cards[0]).toMatchObject({ notice: 'signed-out', windows: [] });
    expect(cards[1]!.windows).toEqual([
      { label: '5h', percent: '0%', fill: 0, level: 'error', resetsAtMs: null },
      { label: '7d', percent: '60%', fill: 0.6, level: 'normal', resetsAtMs: RESET * 1000 },
    ]);
    expect(cards[3]!.windows[0]).toMatchObject({ label: 'Gemini · 7d', level: 'warn' });
    expect(cards.map(card => card.detailId)).toEqual([undefined, 'anthropic', undefined, 'remote:mac-b:antigravity:account:two']);
    expect(source.invoke.mock.calls.some(([id]) => id === 'quota-cat-viewer')).toBe(false);
  });

  it('shows accounts from the computers that answered while another one fails', async () => {
    const store = createQuotaAccountsStore();
    store.claim('owner');
    const source = link();
    const original = source.invoke.getMockImplementation()!;
    source.invoke.mockImplementation(async (deviceId, channel, args) => {
      if (deviceId === 'mac-b') throw new Error('offline');
      return original(deviceId, channel, args);
    });
    await store.refreshAll(source);
    const { cards } = buildMenubarAccounts(store.read(), store.members(), {}, LOGOS);
    expect(cards.map(card => card.identity)).toEqual(['home@example.com', 'work@example.com']);
  });

  it('reopens with the last readings in the saved order before any computer answers', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'account-cards-'));
    try {
      const file = path.join(directory, 'owner', 'quota-accounts.json');
      const store = createQuotaAccountsStore(accountCardsPersistence);
      store.claim('owner:1', file);
      await store.refreshAll(link());
      store.reorder(['claude:email:work@example.com']);
      if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);

      const reopened = createQuotaAccountsStore(accountCardsPersistence);
      reopened.claim('owner:2', file);
      const { cards, cachedAtMs, reading } = buildMenubarAccounts(reopened.read(), reopened.members(), {}, LOGOS);
      expect(cards.map(card => card.identity)).toEqual(['work@example.com', 'home@example.com', 'me@example.com', 'you@example.com']);
      expect(cards.every(card => card.cached)).toBe(true);
      expect({ cachedAtMs, reading }).toEqual({ cachedAtMs: store.read().updatedAtMs, reading: true });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
