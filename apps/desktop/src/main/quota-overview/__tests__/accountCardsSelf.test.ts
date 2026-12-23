import { createQuotaAccountsStore } from '@cindy/maker-shared/quota-accounts-store';
import { expect, it, vi } from 'vitest';

const execute = vi.hoisted(() => vi.fn());
const dispatch = vi.hoisted(() => vi.fn());
vi.mock('../../appCapabilities.js', () => ({ getAppCapabilities: () => ({ canUseDeviceLink: false }) }));
vi.mock('../../appSessionState.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../appSessionState.js')>(),
  getActiveAppSession: () => ({ dataOwnerId: 'owner', generation: 1 }),
}));
vi.mock('../../device-link/index.js', () => ({ remoteBackgroundInvoke: vi.fn() }));
vi.mock('../../device-link/ipc.js', () => ({ defaultDeps: vi.fn(), handleListDevices: vi.fn() }));
vi.mock('../../device-link/invoke-registry.js', () => ({ dispatchLocalInvoke: dispatch }));
vi.mock('../../menubar/remoteSubscriptions.js', () => ({ isRemoteQuotaDevice: () => true }));
vi.mock('../../subscription-accounts/service.js', () => ({ executeSubscriptionAccountCommand: execute }));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }));

const { quotaAccountsLink } = await import('../accountCards.js');

it('reads every account of this computer although the renderer-only entry rejects in-process calls', async () => {
  const resetsAt = Date.now() + 400_000_000;
  dispatch.mockImplementation(async (channel: string) => {
    if (channel === 'maker:provider:list') {
      return { providers: [{ id: 'openai', connected: true, auth: { method: 'oauth', native: 'codex' } }] };
    }
    if (channel === 'maker:usage:antigravity-subscription') {
      return { providerId: 'antigravity', connected: true, status: 'ready', identity: 'one@example.com',
        snapshot: { fetchedAtMs: 1, windows: [{ group: 'Gemini Models', minutes: 10_080, remaining: 90, resetsAtMs: resetsAt }] } };
    }
    throw new Error('PERMISSION_DENIED: untrusted sender');
  });
  execute.mockImplementation(async ({ providerId }: { providerId: string }) => providerId === 'antigravity' ? {
    providerId, configured: true, accounts: ['one@example.com', 'two@example.com'].map((identity, index) => ({
      id: index ? 'second' : 'default', identity, status: 'ready', running: 0,
      usage: { plugin: { updatedAt: 1, windows: [{ label: 'Gemini Models · 7d', windowMinutes: 10_080, remainingPercent: 90, resetsAt }] } },
    })),
  } : {
    providerId, configured: true, accounts: [{
      id: 'default', identity: 'full@example.com', accountKey: 'k', status: 'ready', running: 0,
      usage: { codex: { planType: 'pro', buckets: { codex: { updatedAt: Date.now(), primary: { usedPercent: 13, windowMinutes: 10_080, resetsAt: resetsAt / 1000 } } } } },
    }],
  });

  const store = createQuotaAccountsStore();
  store.claim('owner');
  await store.refreshAll(quotaAccountsLink);

  expect(store.read().accounts.map(account => [account.service, account.identity])).toEqual([
    ['Antigravity', 'one@example.com'], ['Antigravity', 'two@example.com'], ['ChatGPT', 'full@example.com'],
  ]);
  expect(dispatch.mock.calls.map(([channel]) => channel)).toEqual(['maker:provider:list']);
});
