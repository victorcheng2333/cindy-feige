// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/widgets/usageWidgetSync', () => ({
  usageWidgetCandidates: (devices: { online: boolean }[]) => devices.filter((device) => device.online),
}));
vi.mock('@/components/MobilePrimitives', () => ({
  MainWindowEmptyState: ({ title, testID }: { title: string; testID?: string }) => <div data-testid={testID}>{title}</div>,
}));
vi.mock('@/session/MobileProviderMark', () => ({
  MobileProviderMark: ({ logoKind }: { logoKind?: string }) => <u data-logo-kind={logoKind} />,
}));
vi.mock('@/platform/haptics', () => ({ playHaptic: vi.fn() }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }),
}));
vi.mock('lucide-react-native', () => ({ ChevronRight: () => null, RotateCw: () => null }));
vi.mock('react-native', () => ({
  ActivityIndicator: () => null,
  View: ({ children, testID }: { children?: ReactNode; testID?: string }) => <div data-testid={testID}>{children}</div>,
  Pressable: ({ children, onPress, testID }: { children?: ReactNode; onPress?: () => void; testID?: string }) => (
    <button type="button" data-testid={testID} onClick={onPress}>{typeof children === 'function' ? null : children}</button>
  ),
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
}));
vi.mock('@/theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: (_, token) => String(token) }), mode: 'light' }),
  useThemedStyles: () => ({}),
}));
vi.mock('@/components/AppText', () => ({ Text: ({ children }: { children?: ReactNode }) => <span>{children}</span> }));

const store = await import('@/widgets/quotaAccounts/quotaAccountsStore');
const { QuotaAccountsPanel, resetCountdown } = await import('@/widgets/quotaAccounts/QuotaAccountsPanel');

const FUTURE = Math.floor(Date.now() / 1000) + 200_000;
const claudePool = (weeklyUsed: number, updatedAt: number) => ({
  providerId: 'anthropic',
  configured: true,
  accounts: ['work@example.com', 'home@example.com'].map((identity, index) => ({
    id: `member-${index}`,
    identity,
    accountKey: `key-${index}`,
    plan: 'max',
    usage: {
      claude: {
        updatedAt,
        fiveHour: { utilization: 0 },
        sevenDay: { utilization: weeklyUsed + index, resetsAt: FUTURE },
      },
    },
  })),
});
const device = (deviceId: string, online = true) => ({ deviceId, name: deviceId, online, platform: 'darwin' });

function makeLink(devices: ReturnType<typeof device>[], weeklyUsed: Record<string, number>) {
  const failing = new Set<string>();
  const invoke = vi.fn(async (deviceId: string, channel: string, _args?: unknown[], _opts?: unknown) => {
    if (failing.has(deviceId)) throw new Error('offline');
    if (channel === 'maker:provider:list') {
      return { providers: [{ id: 'anthropic', connected: true, auth: { method: 'oauth', native: 'claude' } }] };
    }
    if (channel === 'maker:subscription-accounts') {
      const [request] = _args as [{ providerId: string }];
      return request.providerId === 'anthropic' ? claudePool(weeklyUsed[deviceId]!, 1000 + weeklyUsed[deviceId]!) : null;
    }
    throw Object.assign(new Error('[CHANNEL_NOT_ALLOWED] old'), {});
  });
  const readDeviceList = vi.fn(async () => ({ devices }));
  return { failing, invoke, readDeviceList, link: { invoke, readDeviceList } as never };
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  store.claimQuotaAccounts(null);
});

describe('quota accounts store', () => {
  it('shows one entry per account across computers with the latest reading and skips quota viewers', async () => {
    const { link, invoke } = makeLink([device('mac-a'), device('mac-b'), device('quota-cat-x')], { 'mac-a': 10, 'mac-b': 40 });
    store.claimQuotaAccounts('user:1');
    await store.refreshQuotaAccounts(link);
    const { accounts, onlineComputers, reading, updatedAtMs } = store.readQuotaAccounts();
    expect(accounts.map((account) => account.identity)).toEqual(['home@example.com', 'work@example.com']);
    expect(accounts[1]!.windows.map((window) => window.left)).toEqual([100, 60]);
    expect({ onlineComputers, reading }).toEqual({ onlineComputers: 2, reading: false });
    expect(updatedAtMs).not.toBeNull();
    expect(invoke.mock.calls.some(([id]) => id === 'quota-cat-x')).toBe(false);
  });

  it('keeps the previous reading when a computer stops answering and drops it once the computer is offline', async () => {
    const devices = [device('mac-a')];
    const { link, failing } = makeLink(devices, { 'mac-a': 10 });
    store.claimQuotaAccounts('user:1');
    await store.refreshQuotaAccounts(link);
    failing.add('mac-a');
    await store.refreshQuotaAccounts(link);
    expect(store.readQuotaAccounts().accounts).toHaveLength(2);
    devices[0]!.online = false;
    await store.refreshQuotaAccounts(link);
    expect(store.readQuotaAccounts()).toMatchObject({ accounts: [], onlineComputers: 0 });
  });

  it('never publishes a late reading into another signed-in account', async () => {
    const { link, invoke } = makeLink([device('mac-a')], { 'mac-a': 10 });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const original = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (...args) => { await gate; return original(...args); });
    store.claimQuotaAccounts('user:1');
    const pending = store.refreshQuotaAccounts(link);
    await Promise.resolve();
    store.claimQuotaAccounts('other:2');
    release();
    await pending;
    expect(store.readQuotaAccounts()).toMatchObject({ owner: 'other:2', accounts: [], reading: false });
  });

  it('asks the computer to refresh only the tapped account', async () => {
    const { link, invoke } = makeLink([device('mac-a')], { 'mac-a': 10 });
    store.claimQuotaAccounts('user:1');
    await store.refreshQuotaAccounts(link);
    invoke.mockClear();
    await store.refreshQuotaAccount(link, store.readQuotaAccounts().accounts[1]!.id);
    expect(invoke.mock.calls.map(([, , args]) => args)).toEqual([
      [{ action: 'read', providerId: 'anthropic', refreshUsageAccountId: 'member-0' }],
    ]);
    expect(store.readQuotaAccounts().refreshingIds).toEqual([]);
  });
});

describe('QuotaAccountsPanel', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('lists every window with email and keeps other sources folded until opened', async () => {
    const { link } = makeLink([device('mac-a')], { 'mac-a': 10 });
    store.claimQuotaAccounts('user:1');
    await store.refreshQuotaAccounts(link);
    act(() => root.render(
      <QuotaAccountsPanel state={store.readQuotaAccounts()} onRefreshAccount={vi.fn()}><i>legacy</i></QuotaAccountsPanel>,
    ));
    expect(container.textContent).toContain('work@example.com');
    expect(container.textContent).toContain('5h100%');
    expect(container.textContent).toContain('90%');
    expect(container.textContent).not.toContain('legacy');
    act(() => container.querySelector<HTMLElement>('[data-testid="usage.accounts.others"]')!.click());
    expect(container.textContent).toContain('legacy');
  });

  it('tells apart reading, no online computer and nothing to show', () => {
    const base = { ...store.readQuotaAccounts(), owner: 'user:1' };
    const render = (patch: object) => act(() => root.render(
      <QuotaAccountsPanel state={{ ...base, ...patch }} onRefreshAccount={vi.fn()} />,
    ));
    render({ reading: true });
    expect(container.querySelector('[data-testid="usage.accounts.reading"]')).not.toBeNull();
    render({ onlineComputers: 0 });
    expect(container.querySelector('[data-testid="usage.accounts.offline"]')).not.toBeNull();
    render({ onlineComputers: 1 });
    expect(container.querySelector('[data-testid="usage.accounts.empty"]')).not.toBeNull();
  });

  it('counts down in the two largest units', () => {
    const at = (minutes: number) => resetCountdown({ minutes: 300, left: 1, reset: minutes * 60 }, 0);
    expect([at(0.5), at(186), at(120), at(3060), at(2880)]).toEqual(['1m', '3h 6m', '2h', '2d 3h', '2d']);
  });
});
