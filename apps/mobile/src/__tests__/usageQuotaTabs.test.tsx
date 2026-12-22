// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const route = vi.hoisted(() => ({ params: {} as { view?: string; deviceId?: string; viewRequestKey?: string } }));
const box = vi.hoisted(() => ({ children }: { children?: ReactNode }) => <div>{children}</div>);
vi.mock('expo-router', () => ({
  useNavigation: () => ({ getState: () => undefined, reset: vi.fn() }),
  useLocalSearchParams: () => route.params,
  useRouter: () => ({}),
  useIsFocused: () => true,
  Stack: { Toolbar: Object.assign(() => null, { Button: () => null }) },
}));
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: 'ios', Version: '18.0' },
  Pressable: box,
  RefreshControl: () => null,
  ScrollView: box,
  View: box,
  StyleSheet: { create: (styles: unknown) => styles },
}));
vi.mock('lucide-react-native', () => ({ ChevronDown: () => null }));
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: box }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/auth/AuthContext', () => ({
  useAuth: () => ({ initialized: true, isAuthenticated: true, accountGeneration: 1, user: { id: 'user' } }),
}));
vi.mock('@/recap/RecapTicket', () => ({ RecapTicket: () => <i>recap</i> }));
vi.mock('@/device-link/DeviceLinkContext', () => ({ useDeviceLink: () => ({ status: 'online' }) }));
vi.mock('@/widgets/UsageDashboard', () => ({
  AllComputersUsageDashboard: () => null,
  UsageDashboard: () => null,
  useUsageWidgetStore: () => null,
}));
vi.mock('@/widgets/allComputersUsage', () => ({ buildAllComputersUsageView: () => null }));
vi.mock('@/widgets/usageWidgetSync', () => ({
  refreshUsageWidgets: vi.fn(async () => true),
  usageStateForDevice: () => null,
  usageWidgetsSupported: false,
}));
vi.mock('@/widgets/UsageWidgetGuide', () => ({ UsageWidgetGuide: () => null }));
vi.mock('@/widgets/quotaAccounts/QuotaAccountsPanel', () => ({ QuotaAccountsPanel: () => <i>accounts</i> }));
vi.mock('@/widgets/quotaAccounts/useQuotaAccounts', () => ({
  useQuotaAccounts: () => ({ state: null, refreshAll: vi.fn(async () => {}), refreshOne: vi.fn() }),
}));
vi.mock('@/session/FileBrowserSegmentedControl', () => ({
  FileBrowserSegmentedControl: ({ value, onChange }: { value: string; onChange(next: string): void }) => (
    <button type="button" onClick={() => onChange('quota')}>{value}</button>
  ),
}));
vi.mock('@/components/AppText', () => ({ Text: box }));
vi.mock('@/components/MobilePrimitives', () => ({ MainWindowEmptyState: () => null }));
vi.mock('@/platform/chrome/AnchoredPullDownMenu', () => ({ AnchoredPullDownMenu: box }));
vi.mock('@/platform/chrome/NativePullDownMenu', () => ({ NativePullDownMenu: box, usesNativePullDownMenu: () => true }));
vi.mock('@/platform/chrome', () => ({
  SimpleStackHeader: () => null,
  simpleScrollInsetProps: {},
  simpleScrollScreenSafeAreaEdges: () => [],
}));
vi.mock('@/theme', () => ({ useTheme: () => ({ colors: {} }) }));

const { default: UsageScreen } = await import('../../app/usage');

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  root = createRoot(container);
});
afterEach(() => act(() => root.unmount()));

it('opens account limits by default and follows the widget that was tapped, even when already open', () => {
  const show = (params: typeof route.params) => {
    route.params = params;
    act(() => root.render(<UsageScreen />));
    return container.textContent;
  };
  expect(show({})).toBe('quotaaccounts');
  expect(show({ view: 'usage', deviceId: 'mac-1', viewRequestKey: '1' })).toBe('usagerecap');
  act(() => container.querySelector('button')!.click());
  expect(container.textContent).toBe('quotaaccounts');
  expect(show({ view: 'usage', deviceId: 'mac-1', viewRequestKey: '2' })).toBe('usagerecap');
  expect(show({ view: 'quota' })).toBe('quotaaccounts');
});
