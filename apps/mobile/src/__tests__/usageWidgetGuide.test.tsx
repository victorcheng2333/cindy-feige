// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import UsageScreen from '../../app/usage';
import zh from '../i18n/locales/zh-CN/devices.json';

const mock = vi.hoisted(() => ({
  platform: { OS: 'ios', Version: '18.0' },
  supported: true,
  nativeButton: false,
  reset: vi.fn(),
  navigation: {} as object,
  navListeners: new Map<string, () => void>(),
  navState: { index: 1, routes: [{ key: 'index-1', name: 'index' }, { key: 'usage-1', name: 'usage' }], routeNames: ['index', 'usage'] },

  action: undefined as { onPress(): void } | undefined,
}));

vi.mock('@/session/FileBrowserSegmentedControl', () => ({ FileBrowserSegmentedControl: () => null }));
vi.mock('@/widgets/quotaAccounts/QuotaAccountsPanel', () => ({ QuotaAccountsPanel: () => null }));
vi.mock('@/widgets/quotaAccounts/preference', () => ({ LOCAL_PREFERENCE_QUOTA_ACCOUNT_TABS: false }));
vi.mock('@/recap/RecapTicket', () => ({ RecapTicket: () => null }));
vi.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: () => ({ remove: () => {} }),
  },
  Platform: mock.platform,
  RefreshControl: () => null,
  View: ({ children, accessibilityRole, accessibilityLabel }: { children?: ReactNode; accessibilityRole?: string; accessibilityLabel?: string }) =>
    <div role={accessibilityRole === 'image' ? 'img' : undefined} aria-label={accessibilityLabel}>{children}</div>,
  StyleSheet: { create: (s: unknown) => s },
  ScrollView: () => null,
}));
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('expo-router', () => ({
  useRouter: () => ({}),
  useNavigation: () => mock.navigation,
  useLocalSearchParams: () => ({}),
  useIsFocused: () => true,
  Stack: { Toolbar: Object.assign(({ children }: { children: ReactNode }) => children, {
    Button: (props: { onPress(): void }) => { mock.nativeButton = true; mock.action = props; return null; },
  }) },
}));
vi.mock('@/auth/AuthContext', () => ({
  useAuth: () => ({ initialized: true, isAuthenticated: true, accountGeneration: 1, user: { id: 'user-a' } }),
}));
vi.mock('@/device-link/DeviceLinkContext', () => ({
  useDeviceLink: () => ({ invoke: vi.fn(), readDeviceList: vi.fn(async () => ({ devices: [] })), status: 'offline' }),
}));
vi.mock('@/utils/backGuard', async () => {
  const actual = await vi.importActual<typeof import('@/utils/backGuard')>('@/utils/backGuard');
  return { ...actual, goBackGuarded: vi.fn() };
});
vi.mock('@/theme', () => ({ useTheme: () => ({ colors: {} }), useThemedStyles: () => ({}) }));
vi.mock('@/components/AppText', () => ({ Text: ({ children }: { children: ReactNode }) => <span>{children}</span> }));
vi.mock('react-native-svg', () => ({
  default: 'svg', Circle: 'circle', Defs: 'defs', LinearGradient: 'linearGradient', Rect: 'rect', Stop: 'stop', Text: 'text',
}));
vi.mock('@/components/MobilePrimitives', () => ({
  MainWindowActionButton: ({ action }: { action: { onPress(): void; label: string } }) =>
    <button onClick={action.onPress}>{action.label}</button>,
  MainWindowEmptyState: () => null,
  MainWindowOptionButton: () => null,
}));
vi.mock('@/session/CompanionSheet', () => ({
  CompanionSheet: ({ visible, children }: { visible: boolean; children: ReactNode }) => visible ? <section>{children}</section> : null,
}));
vi.mock('@/widgets/UsageDashboard', () => ({
  AllComputersUsageDashboard: () => null,
  UsageDashboard: () => null,
  useAutomaticUsage: () => null,
  useUsageState: () => null,
  useUsageWidgetStore: () => null,
}));
vi.mock('@/widgets/usageWidgetSync', () => ({
  get usageWidgetsSupported() { return mock.supported; },
  automaticUsageState: () => null,
  usageStateForDevice: () => null,
  refreshUsageWidgets: vi.fn(async () => false),
}));
vi.mock('@/platform/chrome/AnchoredPullDownMenu', () => ({ AnchoredPullDownMenu: () => null }));
vi.mock('@/platform/chrome/NativePullDownMenu', () => ({ NativePullDownMenu: () => null, usesNativePullDownMenu: () => true }));
vi.mock('lucide-react-native', () => ({ ChevronDown: () => null }));
vi.mock('@/platform/chrome', () => ({
  SimpleStackHeader: ({ action, rightToolbar }: { action?: typeof mock.action; rightToolbar?: ReactNode }) => {
    if (rightToolbar) expect(action).toBeUndefined();
    if (action) mock.action = action;
    return rightToolbar ?? null;
  },
  simpleScrollInsetProps: {}, simpleScrollScreenSafeAreaEdges: () => undefined,
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({
  t: (key: string, values?: { picker: string }) => {
    const text = zh[key.slice('devices.'.length) as keyof typeof zh];
    return typeof text === 'string' ? text.replace('{{picker}}', values?.picker ?? '') : key;
  },
}) }));

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mock.supported = true;
  mock.nativeButton = false;
  mock.action = undefined;
  mock.reset.mockClear();
  mock.navListeners.clear();
  mock.navigation = {
    getState: () => mock.navState,
    reset: mock.reset,
    addListener: (event: string, listener: () => void) => {
      mock.navListeners.set(event, listener);
      return () => mock.navListeners.delete(event);
    },
  };
  mock.navState = { index: 1, routes: [{ key: 'index-1', name: 'index' }, { key: 'usage-1', name: 'usage' }], routeNames: ['index', 'usage'] };
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); vi.unstubAllGlobals(); });

it.each([
  ['ios', '17.6', '点+'],
  ['ios', '18.1', '「编辑」→「添加小组件」'],
  ['android', '35', '拖到桌面'],
])('opens the applicable %s %s guide even without a usage snapshot', (OS, Version, expected) => {
  Object.assign(mock.platform, { OS, Version });
  act(() => root.render(<UsageScreen />));
  expect(host.querySelector('section')).toBeNull();
  expect(mock.nativeButton).toBe(OS === 'ios');
  act(() => mock.action!.onPress());
  const guide = host.querySelector('section')!;
  for (const text of [zh.widgetGuideIntro, '订阅余量', '每日用量', expected]) {
    expect(guide.textContent).toContain(text);
  }
  expect(guide.querySelector('[role=img]')?.getAttribute('aria-label')).toBe(zh.widgetGuideExample);
  for (const text of [zh.widgetGuideLock, zh.widgetGuideLockIOS]) {
    expect(guide.textContent?.includes(text)).toBe(OS === 'ios');
  }
  expect(guide.textContent?.includes('安卓小部件')).toBe(OS === 'android');
  if (OS === 'android') {
    expect(guide.textContent).toMatch(/找不到 Cindy.*全部.*安卓小部件.*订阅余量.*每日用量.*拖到桌面/);
  }
  expect(guide.querySelectorAll('svg')).toHaveLength(OS === 'ios' ? 2 : 1);
  act(() => guide.querySelector('button')!.click());
  expect(host.querySelector('section')).toBeNull();
});

it.each([
  ['ios', '16.7', true],
  ['ios', '18.1', false],
  ['web', '0', true],
])('omits the guide on unsupported builds (%s %s, module %s)', (OS, Version, supported) => {
  Object.assign(mock.platform, { OS, Version });
  mock.supported = supported;
  act(() => root.render(<UsageScreen />));
  expect(mock.action).toBeUndefined();
});

it('seeds index underneath usage on cold start so swipe-back returns to home', () => {
  mock.navState = { index: 0, routes: [{ key: 'usage-cold', name: 'usage' }], routeNames: ['index', 'usage'] };
  act(() => root.render(<UsageScreen />));
  expect(mock.reset).toHaveBeenCalledWith(expect.objectContaining({
    stale: false,
    index: 1,
    routes: [{ name: 'index' }, { key: 'usage-cold', name: 'usage' }],
  }));
});

it('puts home back underneath when the stack later collapses to the usage page alone', () => {
  Object.assign(mock.platform, { OS: 'ios', Version: '18.1' });
  act(() => root.render(<UsageScreen />));
  expect(mock.reset).not.toHaveBeenCalled();
  mock.navState = { index: 0, routes: [{ key: 'usage-1', name: 'usage' }], routeNames: ['index', 'usage'] };
  act(() => mock.navListeners.get('state')!());
  expect(mock.reset).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    index: 1, routes: [{ name: 'index' }, { key: 'usage-1', name: 'usage' }],
  }));
});
