import { describe, expect, it } from 'vitest';
import { brandTitle, deduplicateAccounts, formatPercent, readDeviceAccounts, subtitleOf, type Account } from '../subscriptionQuotaAccounts';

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

describe('Plugin engine accounts in quota cards', () => {
  it('reads plugin engine pool quotas, formats title and decimal percent, and deduplicates across computers', async () => {
    const now = Date.now();
    const readFor = async (deviceId: string, key: string, remaining: number, updatedAt: number) => {
      const providerId = `acp-plugin:${key}`;
      const { accounts } = await readDeviceAccounts(async (channel, args) => {
        if (channel === 'maker:list-plugin-engines') {
          return [{
            key,
            providerId,
            name: 'Grok',
            reportsUsage: true,
            availability: { state: 'available' },
            accounts: { methods: [{ id: 'grok-build-browser', kind: 'browser' }] },
          }];
        }
        if (channel === 'maker:subscription-accounts' && (args?.[0] as { providerId?: string })?.providerId === providerId) {
          return {
            providerId,
            configured: true,
            accounts: [{
              id: 'default',
              status: 'ready',
              identity: 'user@example.com',
              plan: 'Ultra',
              usage: {
                plugin: {
                  updatedAt,
                  windows: [{ label: 'Weekly', remainingPercent: remaining, windowMinutes: 10_080, resetsAt: now + 3_600_000 }],
                },
              },
            }],
          };
        }
        throw Object.assign(new Error('unsupported'), { code: 'CHANNEL_NOT_ALLOWED' });
      }, { providers: [] });
      return { deviceId, online: true, remoteControlEnabled: true, accounts };
    };

    const [macA, macB] = await Promise.all([
      readFor('mac-a', '_ns__local__grok-build-acp:grok-build', 99.4, now),
      readFor('mac-b', 'grok-build-acp:grok-build', 99.0, now - 60_000),
    ]);
    const merged = deduplicateAccounts([macA, macB], now);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.service).toBe('Plugin');
    expect(brandTitle(merged[0]!.service, merged[0])).toBe('Grok');
    expect(merged[0]!.plan).toBe('Ultra');
    expect(merged[0]!.windows[0]!.minutes).toBe(10_080);
    expect(merged[0]!.windows[0]!.label).toBeUndefined();
    expect(formatPercent(merged[0]!, merged[0]!.windows[0]!.left)).toBe('99.4%');
  });

  it('merges a reading without an identity into the identified plugin account on another computer', () => {
    const now = Date.now();
    const on = (deviceId: string, identity?: string) => ({
      deviceId, online: true, remoteControlEnabled: true,
      accounts: [{
        id: 'acp-plugin:grok-build-acp:grok-build', providerId: 'acp-plugin:grok-build-acp:grok-build', name: 'Grok',
        service: 'Plugin' as const, plan: 'Ultra', windows: [{ minutes: 10_080, left: 99, reset: RESET }],
        updated: now, failed: false, ...(identity ? { identity } : {}),
      }],
    });
    expect(deduplicateAccounts([on('mac-a', 'user@example.com'), on('mac-b')], now).map((a) => a.identity)).toEqual(['user@example.com']);
  });
});
