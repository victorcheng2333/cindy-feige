import { describe, it, expect, vi } from 'vitest';
import { UsageService } from './service';
import { composeViewerName, poolPercent, parseAccount, parseDevices, currentQuota, missingResetText, providerRows, withAccountLabels, accountLabel, validateCommand, visibleAccounts, type Device } from './model';
import { createProof, loginSso } from './sso';
import { trayWindowPosition } from './windowPosition';
import { CindyAuthClient, AuthApiError, type AuthTokenPair } from '../../../packages/auth-client/src/index';
import { DEVICE_LINK_CAPABILITY_BACKGROUND_LINK_V1 } from '../../../packages/device-link/src/index';
import type { SavedView } from './storage';

const tokens: AuthTokenPair = { accessToken: 'fake-access', refreshToken: 'fake-refresh', membership: {
  id: 'fake-member', kind: 'personal', role: 'owner', displayName: 'Test', email: null, orgId: null, orgName: null,
} };
const device = (id: string) => ({ deviceId: id, name: id, online: true, remoteControlEnabled: true, platform: 'darwin' });
const provider = (id = 'anthropic') => ({ id, name: '工作账号', connected: true, auth: { native: 'claude', method: 'oauth' } });
const quota = { providerId: 'anthropic', fiveHour: { utilization: 32, resetsAt: 4_000_000_000 }, sevenDay: { utilization: 64, resetsAt: 4_000_000_000 } };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
function harness(saved: AuthTokenPair | null = tokens) {
  let value = saved;
  let view: SavedView | null = null;
  const store = { load: vi.fn(async () => value), save: vi.fn(async (next: AuthTokenPair | null) => { value = next; if (!next) view = null; }),
    loadView: vi.fn(async () => view), saveView: vi.fn(async (next: SavedView) => { view = next; }) };
  const auth = { refresh: vi.fn(async () => tokens), requestCode: vi.fn(async () => {}),
    verifyCode: vi.fn(async () => ({ status: 'ok' as const, ...tokens })) };
  const link = { start: vi.fn(), stop: vi.fn(), waitUntilOnline: vi.fn(async () => {}),
    openLink: vi.fn(async (_id: string) => ({ capabilities: [DEVICE_LINK_CAPABILITY_BACKGROUND_LINK_V1] })), closeLink: vi.fn(),
    invoke: vi.fn(async (_id: string, request: { channel: string; args: unknown[] }): Promise<{ ok: true; result: unknown }> => ({ ok: true as const,
      result: request.channel === 'maker:provider:list' ? { providers: [provider()] } : quota })) };
  const fetcher = vi.fn(async () => ({ ok: true, json: async () => ({ devices: [device('a'), device('b')] }) }));
  const service = new UsageService({ deviceId: 'self', store, auth: auth as unknown as CindyAuthClient,
    fetch: fetcher as unknown as typeof fetch, createLink: () => link as never, open: vi.fn(), publish: vi.fn() });
  return { service, store, auth, link, fetcher, stored: () => value };
}
describe('standalone remote quota service', () => {
  it('remembers multiple chosen devices or All across restarts, scoped to its account', async () => {
    const h = harness(); await h.service.restore(); await h.service.refresh();
    await h.service.command({ kind: 'select-devices', deviceIds: ['a', 'b'] });
    const next = harness(); next.store.loadView.mockResolvedValueOnce(await h.store.loadView());
    await next.service.restore(); await next.service.refresh();
    expect(next.service.snapshot().selectedDeviceIds).toEqual(['a', 'b']);
    await next.service.command({ kind: 'select-devices', deviceIds: [] });
    expect(await next.store.loadView()).toMatchObject({ deviceIds: [] });
    const other = harness({ ...tokens, membership: { ...tokens.membership, id: 'other' } });
    other.store.loadView.mockResolvedValue(await h.store.loadView()); await other.service.restore();
    expect(other.service.snapshot().selectedDeviceIds).toEqual([]);
    h.service.dispose(); next.service.dispose(); other.service.dispose();
  });
  it('persists drag order without losing a concurrent selection change', async () => {
    const h = harness(); await h.service.restore(); await h.service.refresh();
    await Promise.all([
      h.service.command({ kind: 'select-devices', deviceIds: ['a', 'b'] }),
      h.service.command({ kind: 'reorder-devices', deviceIds: ['b', 'a'] }),
    ]);
    const next = harness(); next.store.loadView.mockResolvedValueOnce(await h.store.loadView());
    await next.service.restore(); await next.service.refresh();
    expect(next.service.snapshot()).toMatchObject({ selectedDeviceIds: ['a', 'b'], deviceOrder: ['b', 'a'] });
    await next.service.command({ kind: 'select-devices', deviceIds: [] });
    expect(await next.store.loadView()).toMatchObject({ deviceIds: [], deviceOrder: ['b', 'a'] });
    h.service.dispose(); next.service.dispose();
  });
  it('does not restore removed selections when an earlier reorder save finishes', async () => {
    const h = harness(); await h.service.restore(); await h.service.refresh();
    await h.service.command({ kind: 'select-devices', deviceIds: ['a'] });
    const saving = deferred<void>(), started = deferred<void>();
    h.store.saveView.mockImplementationOnce(async () => { started.resolve(); await saving.promise; });
    const reorder = h.service.command({ kind: 'reorder-devices', deviceIds: ['b', 'a'] });
    await started.promise;
    h.fetcher.mockResolvedValueOnce({ ok: true, json: async () => ({ devices: [device('b')] }) });
    await h.service.refresh();
    expect(h.service.snapshot().selectedDeviceIds).toEqual([]);
    saving.resolve(); await reorder;
    expect(h.service.snapshot().selectedDeviceIds).toEqual([]);
    h.service.dispose();
  });
  it('keeps an offline device selected but falls back to All when the device is removed', async () => {
    const h = harness(); h.store.loadView.mockResolvedValue({ ownerId: tokens.membership.id, deviceIds: ['a', 'b'], deviceOrder: ['b', 'a'] });
    h.fetcher.mockResolvedValueOnce({ ok: true, json: async () => ({ devices: [{ ...device('a'), online: false }] }) });
    await h.service.restore(); await h.service.refresh(); expect(h.service.snapshot().selectedDeviceIds).toEqual(['a']);
    h.fetcher.mockResolvedValueOnce({ ok: true, json: async () => ({ devices: [] }) });
    await h.service.refresh(); expect(h.service.snapshot().selectedDeviceIds).toEqual([]); h.service.dispose();
  });
  it('restores a saved login and reads each peer through only the fixed quota channels', async () => {
    const h = harness(); await h.service.restore(); expect(h.service.snapshot().signedIn).toBe(true);
    await h.service.refresh();
    expect(h.service.snapshot().devices.map(d => d.accounts[0].windows[0].remaining)).toEqual([68, 68]);
    expect(new Set(h.link.invoke.mock.calls.map(c => c[1].channel))).toEqual(new Set(['maker:provider:list', 'maker:usage:claude-subscription', 'maker:usage:antigravity-subscription']));
    expect(JSON.stringify(h.service.snapshot())).not.toContain('fake-access'); h.service.dispose();
  });
  it.each([
    ['anthropic', 'claude', ['anthropic', false, 'default-subscription-account']],
    ['openai', 'codex', ['openai', 'default-subscription-account']],
    ['claude-second', 'claude', ['claude-second']],
    ['openai-second', 'codex', ['openai-second']],
  ] as const)('reads %s quota independently of account-pool scheduling', async (id, native, args) => {
    const h = harness();
    h.link.invoke.mockImplementation(async (_device, request) => {
      if (request.channel === 'maker:provider:list') return { ok: true, result: {
        providers: [{ ...provider(id), auth: { method: 'oauth', native } }],
      } };
      const scoped = JSON.stringify(request.args) === JSON.stringify(args);
      const payload = native === 'claude' ? { ...quota, providerId: id } : {
        providerId: id, rateLimits: { primary: { usedPercent: 32, windowMinutes: 300, resetsAt: 4_000_000_000 } },
      };
      return { ok: true, result: scoped ? payload : null };
    });
    try {
      await h.service.restore(); await h.service.refresh();
      const account = h.service.snapshot().devices[0].accounts[0];
      expect(account).toMatchObject({ id, failed: false });
      expect(account.windows[0]).toMatchObject({ remaining: 68, minutes: 300, resetsAt: 4_000_000_000 });
    } finally { h.service.dispose(); }
  });
  it('keeps saved login on a transient refresh error, but clears a revoked login', async () => {
    const h = harness(); await h.service.restore(); h.auth.refresh.mockRejectedValueOnce(Error('offline'));
    await h.service.refresh(); expect(h.service.snapshot().signedIn).toBe(true); expect(h.stored()).toEqual(tokens);
    h.auth.refresh.mockRejectedValueOnce(new AuthApiError('INVALID_REFRESH_TOKEN', 401, 'fake'));
    await h.service.refresh(); expect(h.service.snapshot().signedIn).toBe(false); expect(h.stored()).toBeNull();
  });
  it('does not resurrect credentials when a token refresh finishes after logout', async () => {
    const h = harness(), pending = deferred<AuthTokenPair>(); await h.service.restore();
    h.auth.refresh.mockReturnValueOnce(pending.promise);
    const read = h.service.refresh(); await h.service.logout(); pending.resolve(tokens); await read;
    expect(h.stored()).toBeNull(); expect(h.service.snapshot().signedIn).toBe(false); expect(h.service.snapshot().devices).toEqual([]);
  });
  it('does not restore a cancelled login after code verification returns late', async () => {
    const h = harness(null), pending = deferred<{ status: 'ok' } & AuthTokenPair>();
    await h.service.command({ kind: 'send-code', identifier: 'test@example.invalid' });
    h.auth.verifyCode.mockReturnValueOnce(pending.promise);
    const login = h.service.command({ kind: 'verify-code', identifier: 'test@example.invalid', code: 'fake' });
    await h.service.command({ kind: 'cancel' }); pending.resolve({ status: 'ok', ...tokens }); await login;
    expect(h.stored()).toBeNull(); expect(h.service.snapshot().signedIn).toBe(false);
  });
  it('retains a successful login across a new service instance', async () => {
    const h = harness(null); await h.service.command({ kind: 'send-code', identifier: 'test@example.invalid' });
    await h.service.command({ kind: 'verify-code', identifier: 'test@example.invalid', code: 'fake' });
    const restarted = harness(h.stored()); await restarted.service.restore();
    expect(restarted.service.snapshot().signedIn).toBe(true); h.service.dispose(); restarted.service.dispose();
  });
  it('isolates one failed peer and leaves offline devices in the overview', async () => {
    const h = harness(); await h.service.restore();
    h.fetcher.mockResolvedValue({ ok: true, json: async () => ({ devices: [device('a'), device('b'), { ...device('c'), online: false }] }) });
    h.link.openLink.mockImplementation(async id => { if (id === 'b') throw Error('unreachable'); return { capabilities: [DEVICE_LINK_CAPABILITY_BACKGROUND_LINK_V1] }; });
    await h.service.refresh();
    const result = h.service.snapshot(); expect(result.devices[0].accounts).toHaveLength(1);
    expect(result.devices[1].error).toBeTruthy(); expect(result.devices[2].online).toBe(false);
    expect(h.link.stop).not.toHaveBeenCalled(); h.service.dispose();
  });
  it('closes an old peer that cannot confirm background capability without reading its quota', async () => {
    const h = harness(); await h.service.restore(); h.link.openLink.mockResolvedValue({ capabilities: [] });
    await h.service.refresh(); expect(h.link.invoke).not.toHaveBeenCalled(); expect(h.link.closeLink).toHaveBeenCalled();
    expect(h.service.snapshot().devices[0].error).toContain('更新'); h.service.dispose();
  });
  it('discard late quota after logout without repainting the former account', async () => {
    const h = harness(), pending = deferred<{ ok: true; result: typeof quota }>(); await h.service.restore();
    const entered = deferred<void>();
    h.link.invoke.mockImplementation(async (_id, r) => {
      if (r.channel === 'maker:provider:list') return { ok: true, result: { providers: [provider()] } };
      entered.resolve(); return pending.promise;
    });
    const reading = h.service.refresh(); await entered.promise; await h.service.logout(); pending.resolve({ ok: true, result: quota }); await reading;
    expect(h.service.snapshot().devices).toEqual([]); expect(h.service.snapshot().signedIn).toBe(false);
  });
});
describe('quota and local command boundaries', () => {
  it.each([0, 32])('preserves a missing reset at %i%% used instead of inventing a five-hour deadline', utilization => {
    const window = parseAccount(provider(), { fiveHour: { utilization, resetsAt: null } }).windows[0];
    expect(window.resetsAt).toBeNull();
    expect(missingResetText(window)).toBe(utilization === 0 ? '当前未使用 · 来源未返回重置时间' : '来源未返回重置时间');
  });
  it.each([17, 18])('positions a window under a %ipx tray using integer native coordinates', width => {
    const [x, y] = trayWindowPosition({ x: 1000, y: 0, width, height: 24 },
      { x: 0, y: 24, width: 1920, height: 1056 }, [468, 728]);
    expect(x).toBe(775); expect(y).toBe(32);
    expect(Number.isInteger(x) && Number.isInteger(y)).toBe(true);
  });
  it('keeps the tray window in a secondary display with negative coordinates', () => {
    expect(trayWindowPosition({ x: -10, y: 0, width: 17, height: 24 },
      { x: -1280, y: 24, width: 1280, height: 696 }, [468, 728])).toEqual([-468, 24]);
  });
  it('omits other Quota Cat viewers without hiding disabled hosts or hosts named 猫猫 Mac', () => {
    const list = parseDevices({ devices: [
      device('self'), { ...device('quota-cat-viewer'), name: '猫猫 Mac', remoteControlEnabled: false },
      { ...device('quota-cat-renamed'), name: 'Renamed viewer', online: false },
      { ...device('host-a'), name: '猫猫 Mac', remoteControlEnabled: false },
      { ...device('host-b'), online: false }, { ...device('phone'), platform: 'ios' },
    ] }, 'self');
    expect(list.map(d => d.deviceId)).toEqual(['host-a', 'host-b']);
    expect(list[0].remoteControlEnabled).toBe(false);
    expect(list[1].online).toBe(false);
  });
  it('refuses a named account response without its matching id', () => {
    expect(() => parseAccount(provider('second'), quota)).toThrow('独立账号');
    expect(parseAccount(provider('second'), { ...quota, providerId: 'second' }).windows[0].remaining).toBe(68);
  });
  it('keeps missing/non-finite quota unknown and expired windows out of current values', () => {
    expect(parseAccount(provider(), { fiveHour: { utilization: NaN } }).windows).toEqual([]);
    const q = parseAccount(provider(), quota).windows[0]; expect(currentQuota(q, q.resetsAt! * 1000)).toBe(false);
  });
  it('chooses generic Codex limits ahead of model promotional buckets', () => {
    const p = { ...provider('openai'), auth: { native: 'codex', method: 'oauth' } };
    const a = parseAccount(p, { rateLimitsByLimitId: { spark: { limitId: 'spark', primary: { usedPercent: 99 } },
      codex: { limitId: 'codex', primary: { usedPercent: 20, windowMinutes: 300 } } } });
    expect(a.windows[0]).toMatchObject({ remaining: 80, minutes: 300 });
  });
  it.each([{ kind: 'invoke', channel: 'maker:send' }, { kind: 'refresh', deviceId: 'other' }, { kind: 'sso', org: '' }, { kind: 'select-devices', deviceIds: 'a' }, { kind: 'reorder-devices', deviceIds: [null] }])('rejects arbitrary privileged commands: %j', value => {
    expect(() => validateCommand(value)).toThrow();
  });
  it('does not put verifier or polling secret into the authorization URL', () => {
    const proof = createProof(); expect(proof.verifier).not.toBe(proof.pollSecret);
    const auth = new CindyAuthClient({ baseUrl: 'https://example.invalid', region: 'cn', deviceId: 'fake', clientType: 'desktop', fetch: vi.fn() });
    const url = auth.buildAuthorizeUrl({ kind: 'sso', providerOrConnectionId: 'fake', redirectUri: 'https://example.invalid/callback', codeChallenge: proof.challenge, state: proof.state });
    expect(url).not.toContain(proof.verifier); expect(url).not.toContain(proof.pollSecret);
  });
  it('waits for browser authorization after the macOS open call resolves', async () => {
    const auth = { buildAuthorizeUrl: () => 'https://example.invalid/authorize', pollDesktopAuthorization: vi.fn(async () => ({ status: 'ok', code: 'fake' })),
      exchangeAuthorizationCode: vi.fn(async () => ({ status: 'ok', ...tokens })) };
    const result = await loginSso(auth as unknown as CindyAuthClient, 'fake', new AbortController().signal, async () => {});
    expect(result.status).toBe('ok');
  });
});

it('discovers agy by quota read and keeps model groups and periods independent', async () => {
  const h = harness();
  h.link.invoke.mockImplementation(async (_id, request) => {
    if (request.channel === 'maker:provider:list') return { ok: true, result: { providers: [] } } as never;
    if (request.channel === 'maker:usage:antigravity-subscription') {
      return { ok: true, result: { providerId: 'antigravity', connected: true, status: 'ready', snapshot: {
        fetchedAtMs: 1793750400000, windows: [
          { group: 'Gemini Models', minutes: 300, remaining: 0, resetsAtMs: 4102444800000 },
          { group: 'Gemini Models', minutes: 10080, remaining: 72.5, resetsAtMs: null },
          { group: 'Claude and GPT models', minutes: 10080, remaining: 100, resetsAtMs: null },
        ],
      } } } as never;
    }
    return { ok: false, error: { code: 'CHANNEL_NOT_ALLOWED', message: 'old host' } } as never;
  });
  await h.service.restore(); await h.service.refresh();
  expect(h.service.snapshot().devices[0].accounts).toEqual([expect.objectContaining({ service: 'Antigravity', windows: [
    { label: 'Gemini Models', minutes: 300, remaining: 0, resetsAt: 4102444800 },
    { label: 'Gemini Models', minutes: 10080, remaining: 72.5, resetsAt: null },
    { label: 'Claude and GPT models', minutes: 10080, remaining: 100, resetsAt: null },
  ] })]);
  h.service.dispose();
});

it('keeps sub-percent usage visible without claiming a full or empty window', () => {
  expect(poolPercent(99.6)).toBe('99.6');
  expect(poolPercent(0.4)).toBe('0.4');
  expect(poolPercent(99.98)).toBe('>99.9');
  expect(poolPercent(0.02)).toBe('<0.1');
  expect(poolPercent(100)).toBe('100');
  expect(poolPercent(0)).toBe('0');
});

it('reports the viewer with its computer name within the device name cap', () => {
  expect(composeViewerName('M5-Mac (2313)')).toBe('猫猫 · M5-Mac (2313)');
  expect(composeViewerName('  M1Max\n')).toBe('猫猫 · M1Max');
  expect(composeViewerName(' ')).toBe('猫猫 Mac');
  expect(composeViewerName(null)).toBe('猫猫 Mac');
  expect(composeViewerName('界'.repeat(100))).toHaveLength(64);
  const emoji = composeViewerName('😺'.repeat(40));
  expect(emoji.length).toBeLessThanOrEqual(64);
  expect(emoji.endsWith('😺')).toBe(true);
});

describe('provider switches', () => {
  const openai = { id: 'openai', name: 'ChatGPT', connected: true, auth: { native: 'codex', method: 'oauth' } };
  it('stops reading a switched-off provider, remembers it, and reads it again when switched back on', async () => {
    const h = harness();
    h.link.invoke.mockImplementation(async (_id, request) => ({ ok: true as const,
      result: request.channel === 'maker:provider:list' ? { providers: [provider(), openai] }
        : request.channel === 'maker:usage:codex-rate-limits' ? { providerId: 'openai', rateLimits: { primary: { usedPercent: 20, windowMinutes: 300 } } } : quota }));
    await h.service.restore(); await h.service.refresh();
    await h.service.command({ kind: 'set-provider-enabled', providerId: 'openai', enabled: false });
    expect(h.service.snapshot().devices[0].accounts.map(a => a.service)).toEqual(['Claude']);
    expect(await h.store.loadView()).toMatchObject({ disabledProviders: ['openai'] });
    h.link.invoke.mockClear(); await h.service.refresh();
    const channels = h.link.invoke.mock.calls.map(c => c[1].channel);
    expect(channels).not.toContain('maker:usage:codex-rate-limits');
    expect(h.service.snapshot().devices[0].providers.map(p => p.id)).toEqual(['anthropic', 'openai']);
    await h.service.command({ kind: 'set-provider-enabled', providerId: 'anthropic', enabled: false });
    expect(h.service.snapshot().disabledProviders).toEqual(['openai']);
    const next = harness(); next.store.loadView.mockResolvedValueOnce(await h.store.loadView());
    await next.service.restore(); expect(next.service.snapshot().disabledProviders).toEqual(['openai']);
    await h.service.command({ kind: 'set-provider-enabled', providerId: 'openai', enabled: true }); await h.service.refresh();
    expect(h.service.snapshot().devices[0].accounts.map(a => a.service)).toEqual(['Claude', 'ChatGPT']);
    h.service.dispose(); next.service.dispose();
  });
  it('lists each provider once across computers and keeps at least one switched on', () => {
    const base = { online: true, remoteControlEnabled: true, platform: 'darwin', accounts: [], error: null, checkedAt: null };
    const devices: Device[] = [
      { ...base, deviceId: 'a', name: 'M5', providers: [{ id: 'openai', name: 'ChatGPT', service: 'ChatGPT' }, { id: 'anthropic', name: 'Claude', service: 'Claude', accounts: ['a@x.com · max'] }] },
      { ...base, deviceId: 'b', name: 'Studio', providers: [{ id: 'anthropic', name: 'Claude', service: 'Claude', accounts: ['a@x.com · max', 'b@x.com'] }] },
    ];
    expect(providerRows({ devices, disabledProviders: ['openai', 'antigravity', 'gone-custom'] })).toEqual([
      { id: 'anthropic', name: 'Claude', service: 'Claude', accounts: ['a@x.com · max', 'b@x.com'], deviceNames: ['M5', 'Studio'], enabled: true, locked: true },
      { id: 'openai', name: 'ChatGPT', service: 'ChatGPT', accounts: [], deviceNames: ['M5'], enabled: false, locked: false },
      { id: 'antigravity', name: 'Agy', service: 'Antigravity', accounts: [], deviceNames: [], enabled: false, locked: false },
    ]);
    expect(providerRows({ devices, disabledProviders: [] }).every(row => !row.locked)).toBe(true);
    const pool = { id: 'anthropic:acct-2', providerId: 'anthropic', name: 'Claude · b', service: 'Claude' as const, plan: '', windows: [], updatedAt: null, failed: false };
    expect(visibleAccounts({ ...devices[0], accounts: [pool] }, ['anthropic'])).toEqual([]);
  });
  it('names each account of a provider, keeping the last known accounts while it is switched off', () => {
    const account = (providerId: string, name: string, plan = '') => ({ id: `${providerId}:${name}`, providerId, name, service: 'Claude' as const, plan, windows: [], updatedAt: null, failed: false });
    const entries = [{ id: 'anthropic', name: 'Claude', service: 'Claude' as const }, { id: 'work', name: '工作账号', service: 'Claude' as const }, { id: 'openai', name: 'ChatGPT', service: 'ChatGPT' as const }];
    const previous = [{ id: 'openai', name: 'ChatGPT', service: 'ChatGPT' as const, accounts: ['me@x.com · pro'] }];
    expect(withAccountLabels(entries, [
      account('anthropic', 'Claude · a@x.com', 'max'), account('anthropic', 'Claude · 工作号'), account('anthropic', 'Claude · a@x.com', 'max'),
      account('work', '工作账号', 'Pro'),
    ], previous).map(entry => entry.accounts)).toEqual([['a@x.com · max', '工作号'], ['Pro'], ['me@x.com · pro']]);
  });
  it('shows the email of a single account and the plan name Cindy shows', () => {
    expect(accountLabel({ name: 'Claude-UG' }, { name: 'Claude-UG', plan: 'Ultra', identity: 'ug@example.com' })).toBe('ug@example.com · Ultra');
    expect(accountLabel({ name: 'Claude' }, { name: 'Claude · ug@example.com', plan: '', identity: 'ug@example.com' })).toBe('ug@example.com');
    expect(parseAccount(provider('anthropic'), { ...quota, subscriptionType: 'max', planTier: 'max_20x' }).plan).toBe('Max 20×');
    expect(parseAccount(provider('anthropic'), { ...quota, subscriptionType: 'max', planDisplayName: 'Ultra' }).plan).toBe('Ultra');
  });
  it('accepts only a provider id with an explicit on or off state', () => {
    expect(validateCommand({ kind: 'set-provider-enabled', providerId: 'openai', enabled: false })).toEqual({ kind: 'set-provider-enabled', providerId: 'openai', enabled: false });
    expect(() => validateCommand({ kind: 'set-provider-enabled', providerId: 'openai' })).toThrow();
    expect(() => validateCommand({ kind: 'set-provider-enabled', providerId: 'openai', enabled: 'false' })).toThrow();
    expect(() => validateCommand({ kind: 'set-provider-enabled', providerId: ' ', enabled: true })).toThrow();
  });
  it('skips unselected computers, reuses healthy peer links, and reopens once on stale link error', async () => {
    const h = harness();
    h.store.loadView.mockResolvedValue({ ownerId: tokens.membership.id, deviceIds: ['a'], deviceOrder: [], disabledProviders: [] });
    await h.service.restore();
    await h.service.refresh();
    expect(h.link.openLink).toHaveBeenCalledTimes(1);
    expect(h.link.openLink).toHaveBeenCalledWith('a', expect.anything(), 15000);
    expect(h.service.snapshot().devices[1].checkedAt).toBeNull();

    await h.service.refresh();
    expect(h.link.openLink).toHaveBeenCalledTimes(1);

    h.link.invoke.mockResolvedValueOnce({ ok: false, error: { code: 'LINK_NOT_OPEN', message: 'closed' } } as never);
    await h.service.refresh();
    expect(h.link.closeLink).toHaveBeenCalledWith('a', 'user');
    expect(h.link.openLink).toHaveBeenCalledTimes(2);
    expect(h.service.snapshot().devices[0].error).toBeNull();

    await h.service.command({ kind: 'select-devices', deviceIds: ['a', 'b'] });
    await vi.waitFor(() => expect(h.service.snapshot().devices[1].checkedAt).not.toBeNull());
    h.service.dispose();
  });
});
