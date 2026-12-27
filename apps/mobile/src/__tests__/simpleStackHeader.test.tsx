// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ toolbars: [] as unknown[], press: () => undefined as unknown }));

vi.mock('expo-router', () => ({
  Stack: {
    Screen: () => null,
    Toolbar: Object.assign(({ children }: { children: ReactNode }) => {
      native.toolbars.push(children);
      return children;
    }, {
      Button: ({ onPress }: { onPress(): void }) => {
        native.press = onPress;
        return null;
      },
    }),
  },
}));
vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  StyleSheet: { create: (styles: unknown) => styles },
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/components/QuietSyncIndicator', () => ({ QuietSyncIndicator: () => null }));
vi.mock('@/components/AppText', () => ({ Text: () => null }));
vi.mock('@/components/MobilePrimitives', () => ({ MainWindowActionButton: () => null, ScreenHeader: () => null }));
vi.mock('@/theme', () => ({
  fontWeight: {}, typeScale: {}, useTheme: () => ({ colors: {} }), useThemedStyles: () => ({}),
}));
vi.mock('@/theme/tokens', () => ({ lineHeight: {} }));
vi.mock('@/theme/useWallpaperReadingSurface', () => ({ useWallpaperReadingSurface: () => undefined }));
vi.mock('@/theme/wallpaper', () => ({ isWallpaperActive: () => false }));
vi.mock('@/session/SessionHeaderNativeControls', () => ({ SessionHeaderNativeBlur: () => null }));
vi.mock('@/session/useOptionalHeaderHeight', () => ({ useOptionalHeaderHeight: () => 0 }));

const { SimpleStackHeader } = await import('@/platform/chrome/SimpleStackHeader');

it('keeps the native back button in place while the screen refreshes and always runs the latest handler', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.createElement('div'));
  const first = vi.fn();
  const latest = vi.fn();
  act(() => root.render(<SimpleStackHeader title="usage" onBack={first} />));
  for (let refresh = 0; refresh < 5; refresh += 1) {
    act(() => root.render(<SimpleStackHeader title="usage" onBack={() => latest(refresh)} />));
  }
  expect(native.toolbars).toHaveLength(1);
  native.press();
  expect(first).not.toHaveBeenCalled();
  expect(latest).toHaveBeenCalledExactlyOnceWith(4);
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
