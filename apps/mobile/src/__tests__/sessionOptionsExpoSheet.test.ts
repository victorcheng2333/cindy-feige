// @vitest-environment jsdom
vi.mock('@/session/SessionProjectMoveSheet', () => ({
  sessionAllowsProjectMove: () => false,
  useSessionProjectMoveSheet: () => ({ open: vi.fn(), parentClosed: vi.fn(), sheet: null }),
}));
vi.mock('@/session/messageActions', () => ({
  writeClipboardText: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/session/SessionContextHeader', () => ({
  SessionContextHeader: () => null,
}));
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
vi.mock('@/session/TaskTags', () => ({ TaskMenuHeading: () => null, TaskTagsPanel: () => null }));
vi.mock('@/session/ComposerSheet', () => import('@/session/ComposerSheet.ios'));
vi.mock('@/session/ComposerNativeRow', () => import('@/session/ComposerNativeRow.ios'));
vi.mock('@/session/ComposerNativeSection', () => import('@/session/ComposerNativeSection.ios'));
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * iOS 左滑「选项」Sheet 的关闭时序(回归锚点)。
 *
 * 删除 / 重命名的后续弹窗都挂在 onClosed 上等 Sheet 真正卸载后再 present
 * (useSessionListActions 的 pendingSheetActionRef)。通用 `@expo/ui` BottomSheet 的
 * onDismiss 只由原生 onIsPresentedChange 派生,而原生只在**用户**下拉 / 点背板时派发它
 * (BottomSheetView.swift 的防回环 guard:props.isPresented == newIsPresented 就 return);
 * 点菜单项后由 JS 把 isPresented 置 false 属于程序化关闭,不会回调,存好的删除确认
 * 永远不弹 —— 用户看到「删除按钮没反应」。
 *
 * 因此 iOS 必须用 swift-ui BottomSheet,它把两个信号分开暴露:
 *   - onIsPresentedChange(false) = 用户主动关闭   → onClose
 *   - onDismiss(SwiftUI .sheet(onDismiss:)) = 已完全消失(两种关闭都触发) → onClosed
 *
 * 在 React server renderer 内展开组件，断言真实 BottomSheet props 与关闭回调。
 * 原生视图被替换为标记；标签面板独立测试，不加载设备连接原生模块。
 */

const platform = vi.hoisted(() => ({ os: 'ios' }));

// 原生视图在测试环境下 requireNativeView 会抛,全部替换成可识别的标记或轻量 DOM 宿主。
// 通用封装与 swift-ui 用不同标记,才能断言「没退回通用 BottomSheet」。
vi.mock('react-native', async () => {
  const { createElement: h } = await import('react');
  return {
    useWindowDimensions: () => ({ width: 390, height: 844 }),
    View: ({ children }: { children?: ReactNode }) => h('div', null, children),
    ScrollView: ({ children }: { children?: ReactNode }) => h('div', null, children),
    Pressable: ({
      children,
      onPress,
      testID,
      accessibilityLabel,
    }: {
      children?: ReactNode;
      onPress?: () => void;
      testID?: string;
      accessibilityLabel?: string;
    }) =>
      h(
        'button',
        {
          type: 'button',
          'data-testid': testID,
          'aria-label': accessibilityLabel,
          onClick: onPress,
        },
        children,
      ),
    StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 },
    Platform: {
      get OS() {
        return platform.os;
      },
    },
  };
});
vi.mock('@/components/AppText', async () => {
  const { createElement: h } = await import('react');
  return {
    Text: ({ children }: { children?: ReactNode }) => h('span', null, children),
  };
});
vi.mock('@/session/BlurBackdrop', () => ({ BlurBackdrop: () => null }));
vi.mock('@/session/SessionActionSheetFrame', async () => {
  const { createElement: h } = await import('react');
  return {
    SessionActionSheetFrame: ({
      children,
      visible,
    }: {
      children?: ReactNode;
      visible: boolean;
    }) =>
      visible ? h('section', { 'data-testid': 'android.sessionActionSheetFrame' }, children) : null,
  };
});
vi.mock('lucide-react-native', () =>
  Object.fromEntries(
    ['Archive', 'ArchiveRestore', 'Clock', 'Folder', 'GitFork', 'Link2', 'Pencil', 'Pin', 'PinOff', 'Sparkles', 'Trash2'].map(
      (name) => [name, () => null],
    ),
  ),
);
vi.mock('@expo/ui', () => ({
  BottomSheet: 'UniversalBottomSheet',
  Column: 'Column',
  Host: 'Host',
  List: 'List',
  ListItem: 'ListItem',
  Text: 'Text',
}));
vi.mock('@expo/ui/swift-ui', () => ({
  BottomSheet: 'SwiftUIBottomSheet',
  Group: 'Group',
  RNHostView: 'RNHostView',
  Form: 'Form',
  Button: 'Button',
  HStack: 'HStack',
  Image: 'Image',
  Spacer: 'Spacer',
  Text: 'Text',
  VStack: 'VStack',
  Section: 'Section',
  Rectangle: 'Rectangle',
  ZStack: 'ZStack',
}));
vi.mock('@expo/ui/swift-ui/modifiers', () => ({
  ...Object.fromEntries(
    [
      'accessibilityAddTraits',
      'accessibilityLabel',
      'contentShape',
      'containerRelativeFrame',
      'buttonStyle',
      'disabled',
      'environment',
      'font',
      'foregroundStyle',
      'onGeometryChange',
      'listRowInsets',
      'listRowBackground',
      'presentationDetents',
      'interactiveDismissDisabled',
      'scrollContentBackground',
      'scrollDismissesKeyboard',
    ].map((name) => [name, (params: unknown) => ({ modifier: name, params })]),
  ),
  shapes: { rectangle: () => ({ shape: 'rectangle' }) },
  frame: (params: unknown) => ({ modifier: 'frame', params }),
  padding: (params: unknown) => ({ modifier: 'padding', params }),
  presentationDragIndicator: (visibility: unknown) => ({
    modifier: 'presentationDragIndicator',
    visibility,
  }),
}));
vi.mock('@/theme', () => {
  const colors = {
    destructive: '#ff0000',
    textPrimary: '#111111',
    sheetActionSurface: '#ffffff',
    sheetActionBorder: '#dddddd',
    surfaceChip: '#eeeeee',
  };
  return {
    iconSize: { lg: 24 },
    iconStroke: { regular: 1.75 },
    useTheme: () => ({ colors }),
    useThemedStyles: <T,>(make: (c: typeof colors) => T) => make(colors),
  };
});

import { i18n } from '@/i18n';
import { SessionOptionsPresenter } from '@/session/SessionOptionsExpoSheet';
import { writeClipboardText } from '@/session/messageActions';
import type { SessionSwipeAction } from '@/session/swipeRowRegistry';

interface Element {
  type: unknown;
  props: Record<string, unknown> & { children?: unknown };
}

/** 用 React 执行函数组件，保留 hooks，再遍历宿主元素树。 */
function renderTree(element: unknown): unknown {
  let current = element;
  while (isElement(current) && typeof current.type === 'function') {
    const element = current;
    // Render inside React so stateful sheets retain real hook semantics.
    renderToStaticMarkup(
      createElement(function Capture() {
        current = (element.type as (p: unknown) => unknown)(element.props);
        return null;
      }),
    );
  }
  return current;
}

function isElement(value: unknown): value is Element {
  return typeof value === 'object' && value !== null && 'type' in value && 'props' in value;
}

/** 深度优先找第一个 type 命中的元素(children 可能是数组 / 嵌套数组)。 */
function findByType(node: unknown, type: string): Element | null {
  const expanded = renderTree(node);
  if (Array.isArray(expanded)) {
    for (const child of expanded) {
      const hit = findByType(child, type);
      if (hit) return hit;
    }
    return null;
  }
  if (!isElement(expanded)) return null;
  if (expanded.type === type) return expanded;
  return findByType(expanded.props.children, type);
}

function collectByType(node: unknown, type: string, out: Element[] = []): Element[] {
  const expanded = renderTree(node);
  if (Array.isArray(expanded)) {
    for (const child of expanded) collectByType(child, type, out);
    return out;
  }
  if (!isElement(expanded)) return out;
  if (expanded.type === type) out.push(expanded);
  collectByType(expanded.props.children, type, out);
  return out;
}

function makeProps(overrides: Record<string, unknown> = {}) {
  return {
    onAction: vi.fn(),
    onClose: vi.fn(),
    onClosed: vi.fn(),
    pinnedAt: null,
    status: 'active',
    visible: true,
    ...overrides,
  };
}

function renderSheet(overrides: Record<string, unknown> = {}) {
  const props = makeProps(overrides);
  const tree = createElement(SessionOptionsPresenter, props as never);
  return { props, tree };
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;

function mountSheet(overrides: Record<string, unknown> = {}) {
  if (!container) {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  }
  const props = makeProps(overrides);
  act(() => {
    root!.render(createElement(SessionOptionsPresenter, props as never));
  });
  return {
    props,
    rerender(nextOverrides: Record<string, unknown>) {
      const nextProps = makeProps(nextOverrides);
      act(() => {
        root!.render(createElement(SessionOptionsPresenter, nextProps as never));
      });
      return nextProps;
    },
    byTestId(id: string): HTMLButtonElement | null {
      return container!.querySelector(`[data-testid="${id}"]`);
    },
    actionIds(): string[] {
      return Array.from(container!.querySelectorAll<HTMLElement>('[data-testid^="home.sessionActions."]'))
        .map((el) => el.getAttribute('data-testid')!);
    },
  };
}

beforeEach(() => {
  platform.os = 'ios';
  vi.mocked(writeClipboardText).mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  if (root) {
    act(() => {
      root!.unmount();
    });
    root = null;
  }
  if (container) {
    container.remove();
    container = null;
  }
});

describe('SessionOptionsExpoSheet 关闭生命周期', () => {
  it('用 swift-ui BottomSheet,而不是回调语义不同的通用 @expo/ui 封装', () => {
    const { tree } = renderSheet();
    expect(findByType(tree, 'SwiftUIBottomSheet')).not.toBeNull();
    expect(findByType(tree, 'UniversalBottomSheet')).toBeNull();
  });

  it('onDismiss(已完全消失)只触发 onClosed —— 延迟的删除确认据此才能弹出', () => {
    const { props, tree } = renderSheet();
    const sheet = findByType(tree, 'SwiftUIBottomSheet');
    expect(sheet).not.toBeNull();

    (sheet!.props.onDismiss as () => void)();

    expect(props.onClosed).toHaveBeenCalledTimes(1);
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it('onIsPresentedChange(false)(用户下拉 / 点背板)只触发 onClose', () => {
    const { props, tree } = renderSheet();
    const sheet = findByType(tree, 'SwiftUIBottomSheet');

    (sheet!.props.onIsPresentedChange as (p: boolean) => void)(false);

    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(props.onClosed).not.toHaveBeenCalled();
  });

  it('onIsPresentedChange(true)(打开)不触发任何关闭回调', () => {
    const { props, tree } = renderSheet();
    const sheet = findByType(tree, 'SwiftUIBottomSheet');

    (sheet!.props.onIsPresentedChange as (p: boolean) => void)(true);

    expect(props.onClose).not.toHaveBeenCalled();
    expect(props.onClosed).not.toHaveBeenCalled();
  });

  it('程序化关闭(visible=false)后 onDismiss 仍然触发 onClosed', () => {
    // 点菜单项的真实序列:调用方先置 visible=false,再由原生报告已消失。
    const { props, tree } = renderSheet({ visible: false });
    const sheet = findByType(tree, 'SwiftUIBottomSheet');
    expect(sheet!.props.isPresented).toBe(false);

    (sheet!.props.onDismiss as () => void)();

    expect(props.onClosed).toHaveBeenCalledTimes(1);
  });

  it('visible 直接驱动 isPresented', () => {
    expect(
      findByType(renderSheet({ visible: true }).tree, 'SwiftUIBottomSheet')!.props.isPresented,
    ).toBe(true);
  });
});

describe('SessionOptionsExpoSheet 菜单接线', () => {
  // Unit regression: a task on another computer must be copyable from the row sheet.
  // The detail menu's link tests do not exercise this entry point or its clipboard action.
  it('copies the selected task link from the action row after pin', async () => {
    const { tree } = renderSheet({
      session: { id: 'task-1', title: 'Task', deviceLinkDeviceId: 'computer-1' },
    });
    const items = collectByType(tree, 'Button');
    const copyIndex = items.findIndex((item) => item.props.testID === 'home.sessionActions.copyLink');
    expect(copyIndex).toBeGreaterThan(0);
    expect(items[copyIndex - 1].props.testID).toBe('home.sessionActions.pin');
    expect(items.some((item) => item.props.testID === 'home.sessionActions.move')).toBe(false);

    await (items[copyIndex].props.onPress as () => Promise<void>)();
    expect(writeClipboardText).toHaveBeenCalledWith('cindy://session/task-1?device=computer-1');
  });

  // Unit: the shared model alone cannot detect an action dropped by either native presenter.
  it.each([['ios', 'Button'], ['android', 'button']])('%s renders and dispatches the fork row only when available', (os, type) => {
    platform.os = os;
    const button = (tree: unknown) => collectByType(tree, type!).find(
      row => (os === 'ios' ? row.props.testID : row.props['data-testid']) === 'home.sessionActions.fork',
    );
    const enabled = renderSheet({ allowFork: true });
    const fork = button(enabled.tree);
    expect(fork).toBeDefined();
    ((os === 'ios' ? fork!.props.onPress : fork!.props.onClick) as () => void)();
    expect(enabled.props.onAction).toHaveBeenCalledExactlyOnceWith('fork');
    expect(button(renderSheet({ allowFork: false }).tree)).toBeUndefined();
    expect(button(renderSheet({ allowFork: true, sharingOnly: true }).tree)).toBeUndefined();
  });
  it('每个菜单项把自己的 action 透传给 onAction(含删除)', () => {
    const { props, tree } = renderSheet();
    const items = collectByType(tree, 'Button').filter((item) =>
      String(item.props.testID).startsWith('home.sessionActions.'),
    );
    const actions = items.map((item) =>
      String(item.props.testID).replace('home.sessionActions.', ''),
    );

    expect(actions).toContain('delete');
    expect(actions).toContain('rename');

    const deleteItem = items.find((item) => item.props.testID === 'home.sessionActions.delete');
    (deleteItem!.props.onPress as () => void)();
    expect(props.onAction).toHaveBeenCalledWith<[SessionSwipeAction]>('delete');
  });
});

describe('SessionOptionsPresenter 平台分流与 Android 复制链接', () => {
  it('非 iOS 走 Android 自绘 SessionActionSheet', () => {
    platform.os = 'android';
    const { tree } = renderSheet();
    expect(findByType(tree, 'section')?.props['data-testid']).toBe('android.sessionActionSheetFrame');
    expect(findByType(tree, 'SwiftUIBottomSheet')).toBeNull();
  });

  // Unit regression: exercises the real Android SessionActionSheet copyLink row and clipboard
  // success/failure/reset state transitions that iOS static-markup assertions do not cover.
  it('renders copyLink after pin on Android and reflects clipboard success, failure, and reset', async () => {
    platform.os = 'android';
    const session = { id: 'task-1', title: 'Task', deviceLinkDeviceId: 'computer-1' };
    const sheet = mountSheet({ session });

    const ids = sheet.actionIds();
    const copyIndex = ids.indexOf('home.sessionActions.copyLink');
    expect(copyIndex).toBeGreaterThan(0);
    expect(ids[copyIndex - 1]).toBe('home.sessionActions.pin');
    expect(ids).not.toContain('home.sessionActions.move');

    const copyBtn = sheet.byTestId('home.sessionActions.copyLink')!;
    expect(copyBtn.textContent).toBe(i18n.t('session.menu.copyLinkAction'));

    await act(async () => {
      copyBtn.click();
    });
    expect(writeClipboardText).toHaveBeenCalledWith('cindy://session/task-1?device=computer-1');
    expect(sheet.byTestId('home.sessionActions.copyLink')?.textContent).toBe(
      i18n.t('session.menu.linkCopied'),
    );

    vi.mocked(writeClipboardText).mockRejectedValueOnce(new Error('clipboard unavailable'));
    await act(async () => {
      sheet.byTestId('home.sessionActions.copyLink')!.click();
    });
    expect(sheet.byTestId('home.sessionActions.copyLink')?.textContent).toBe(
      i18n.t('session.menu.copyFailed'),
    );

    sheet.rerender({
      session: { id: 'task-2', title: 'Other Task', deviceLinkDeviceId: 'computer-1' },
    });
    expect(sheet.byTestId('home.sessionActions.copyLink')?.textContent).toBe(
      i18n.t('session.menu.copyLinkAction'),
    );
  });

  // Unit regression: an in-flight clipboard write from a previous session must not overwrite
  // copy feedback after switching to another session.
  it('ignores stale clipboard completions after switching sessions', async () => {
    platform.os = 'android';
    let rejectFirst!: (err: Error) => void;
    vi.mocked(writeClipboardText).mockImplementationOnce(
      () => new Promise<void>((_resolve, reject) => { rejectFirst = reject; }),
    );

    const sheet = mountSheet({
      session: { id: 'task-1', title: 'Task 1', deviceLinkDeviceId: 'computer-1' },
    });

    await act(async () => {
      sheet.byTestId('home.sessionActions.copyLink')!.click();
    });
    sheet.rerender({
      session: { id: 'task-2', title: 'Task 2', deviceLinkDeviceId: 'computer-1' },
    });

    await act(async () => {
      rejectFirst(new Error('late failure'));
      await Promise.resolve();
    });
    expect(sheet.byTestId('home.sessionActions.copyLink')?.textContent).toBe(
      i18n.t('session.menu.copyLinkAction'),
    );
  });
});
