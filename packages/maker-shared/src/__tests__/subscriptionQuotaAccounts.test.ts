import { describe, expect, it } from 'vitest';
import { deduplicateAccounts, readDeviceAccounts, subtitleOf, type Account } from '../subscriptionQuotaAccounts';

const RESET = Math.floor(Date.now() / 1000) + 400_000;
const window = (usedPercent: number, resetsAt = RESET) => ({ usedPercent, windowMinutes: 10_080, resetsAt });

async function computer(deviceId: string, options: {
  identity?: string;
  masked?: { email: string; accountId: string };
  used?: number;
  resetsAt?: number;
}) {
  const primary = window(options.used ?? 13, options.resetsAt);
  const { accounts } = await readDeviceAccounts(async (channel) => {
    if (channel === 'maker:subscription-accounts' && !options.masked) {
      return {
        providerId: 'openai', configured: true,
        accounts: [{
          id: 'default', identity: options.identity, accountKey: `hash-${options.identity}`, planType: 'prolite',
          usage: { codex: { planType: 'prolite', buckets: { codex: { primary, updatedAt: Date.now() } } } },
        }],
      };
    }
    if (channel === 'maker:usage:codex-rate-limits') {
      return { providerId: 'openai', account: { ...options.masked, planType: 'prolite' }, rateLimits: { primary } };
    }
    throw Object.assign(new Error('old'), { code: 'CHANNEL_NOT_ALLOWED' });
  }, { providers: [{ id: 'openai', connected: true, auth: { method: 'oauth', native: 'codex' } }] });
  return { deviceId, online: true, remoteControlEnabled: true, accounts };
}

const names = (accounts: Account[]) => accounts.map(subtitleOf);
const masked = { email: 'bi***@example.com', accountId: '…abc123' };

describe('Codex accounts reported with a masked email', () => {
  it('joins the account whose full email and weekly reset match, even when one reading is older', async () => {
    const entries = await Promise.all([
      computer('a', { masked, used: 30 }),
      computer('b', { identity: 'bigfish@example.com', used: 13 }),
    ]);
    for (const order of [entries, [...entries].reverse()]) {
      expect(names(deduplicateAccounts(order))).toEqual(['bigfish@example.com']);
    }
  });

  it('keeps a different account separate when the email, domain or weekly reset does not match', async () => {
    const hidden = await computer('a', { masked });
    for (const other of [
      { identity: 'other@example.com' },
      { identity: 'bigfish@other.com' },
      { identity: 'bigfish@example.com', resetsAt: RESET + 86_400 },
    ]) {
      expect(deduplicateAccounts([hidden, await computer('b', other)])).toHaveLength(2);
    }
  });

  it('does not guess between two full accounts that both match', async () => {
    const accounts = deduplicateAccounts(await Promise.all([
      computer('a', { masked }),
      computer('b', { identity: 'bigfish@example.com' }),
      computer('c', { identity: 'birch@example.com' }),
    ]));
    expect(accounts).toHaveLength(3);
  });

  it('shows one card when every computer only reports the masked email', async () => {
    const accounts = deduplicateAccounts(await Promise.all([
      computer('a', { masked }), computer('b', { masked, used: 20 }),
      computer('c', { masked: { ...masked, accountId: '…zzz999' }, resetsAt: RESET + 86_400 }),
    ]));
    expect(names(accounts)).toEqual(['bi***@example.com', 'bi***@example.com']);
  });
});
