// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { USER_BUBBLE_PRESETS, contrastRatio, parseUserBubblePreference } from '@cindy/maker-shared';
import {
  describeHoldToTalkDiagnostic,
  isHoldToTalkDraftEmpty,
  parseHoldToTalkOutcome,
  resolveHoldToTalkGate,
  resolveHoldToTalkRecordColors,
  resolveHoldToTalkAction,
  resolveHoldToTalkSpeechLocale,
} from '@/session/composerHoldToTalk';
import type { ComposerHoldToTalk, ComposerHoldToTalkOptions } from '@/session/useComposerHoldToTalk';

const bridge = vi.hoisted(() => ({
  module: { supported: true, availability: vi.fn(async (_locale: string) => 'ready') } as
    | { supported: boolean; availability: (locale: string) => Promise<string>; ownsTouch?: () => boolean }
    | null,
  props: null as Record<string, any> | null,
  callActive: false,
  listeners: new Set<() => void>(),
  logs: [] as unknown[][],
  bubblePreference: 'default' as string,
}));

vi.mock('@/theme/userBubblePreference', () => ({
  useUserBubbleAppearance: () => ({ preference: bridge.bubblePreference }),
}));

vi.mock('@/debug/mobileDebugLog', () => ({
  mobileDebugLog: (...args: unknown[]) => { bridge.logs.push(args); },
}));

vi.mock('expo', () => ({
  requireOptionalNativeModule: () => bridge.module,
  requireNativeView: () => (props: Record<string, any>) => {
    bridge.props = props;
    return null;
  },
}));
vi.mock('expo-localization', () => ({
  getLocales: () => [{ languageTag: 'zh-Hans-CN' }],
}));
vi.mock('react-native', () => ({
  processColor: (value: string) => (value.startsWith('#') ? Number.parseInt(value.slice(1), 16) : null),
  StyleSheet: { absoluteFill: {} },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string>) => (options?.seconds ? `${key}:${options.seconds}` : key),
    i18n: { language: 'zh-CN' },
  }),
}));
vi.mock('@/theme', () => ({
  useTheme: () => ({
    mode: 'dark',
    colors: {
      surface: '#121212',
      surfaceElevated: '#1E1E1E',
      textPrimary: '#EDEDED',
      textSecondary: '#BDBDBD',
      textTertiary: '#999999',
      border: 'rgba(56, 56, 56, 0.62)',
      cta: '#EDEDED',
      ctaText: '#121212',
      destructive: '#F43D3F',
    },
  }),
}));
vi.mock('@/voice-call/mobileVoiceCallStore', () => ({
  mobileVoiceCallStore: {
    subscribe: (listener: () => void) => {
      bridge.listeners.add(listener);
      return () => bridge.listeners.delete(listener);
    },
    isActiveOrVisible: () => bridge.callActive,
  },
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const cleanups: Array<() => void> = [];

const readyGate = { enabled: true, blockedReason: null };

beforeEach(() => {
  bridge.props = null;
  bridge.logs = [];
  bridge.bubblePreference = 'default';
  bridge.callActive = false;
  bridge.module = { supported: true, availability: vi.fn(async () => 'ready') };
});

afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.useRealTimers();
});

async function mountHook(options: Partial<ComposerHoldToTalkOptions> = {}) {
  const { useComposerHoldToTalk } = await import('@/session/useComposerHoldToTalk.ios');
  const onAction = vi.fn();
  const state: { current: ComposerHoldToTalk | null } = { current: null };
  function Probe() {
    state.current = useComposerHoldToTalk({ gate: readyGate, onAction, ...options });
    return state.current.element as never;
  }
  const root = createRoot(document.createElement('div'));
  await act(async () => { root.render(createElement(Probe)); });
  cleanups.push(() => act(() => root.unmount()));
  return { state, onAction };
}

function emitOutcome(payload: unknown) {
  act(() => bridge.props!.onOutcome({ nativeEvent: payload }));
}

it('sends, edits and restores recognised words through the page callback', async () => {
  const { onAction } = await mountHook();
  emitOutcome({ kind: 'send', text: '  帮我整理周报  ' });
  emitOutcome({ kind: 'edit', text: '把华东区补上' });
  emitOutcome({ kind: 'interrupted', text: '说到一半' });
  emitOutcome({ kind: 'cancelled' });
  expect(onAction.mock.calls.map(([action]) => action)).toEqual([
    { type: 'send', text: '帮我整理周报' },
    { type: 'edit', text: '把华东区补上' },
    { type: 'restore', text: '说到一半' },
  ]);
});

it('keeps the hold active until its result reaches the composer and releases on cancel and teardown', async () => {
  const events: string[] = [];
  await mountHook({
    onHoldActiveChange: active => events.push(active ? 'hold' : 'release'),
    onAction: action => events.push(action.text),
  });
  const start = () => act(() => bridge.props!.onHoldStart({ nativeEvent: {} }));
  start();
  emitOutcome({ kind: 'edit', text: 'dictated' });
  start();
  emitOutcome({ kind: 'cancelled' });
  start();
  emitOutcome({ kind: 'failed', reason: 'micDenied' });
  start();
  bridge.callActive = true;
  act(() => bridge.listeners.forEach(listener => listener()));
  expect(events).toEqual(['hold', 'dictated', 'release', 'hold', 'release', 'hold', 'release', 'hold', 'release']);
});

it('shows a short notice when nothing was heard and clears it on the next hold', async () => {
  vi.useFakeTimers();
  const { state, onAction } = await mountHook();
  emitOutcome({ kind: 'empty' });
  expect(state.current?.noticeText).toBe('composer.holdToTalk.notice.notHeard');
  act(() => bridge.props!.onHoldStart({ nativeEvent: {} }));
  expect(state.current?.notice).toBeNull();
  emitOutcome({ kind: 'failed', reason: 'micDenied' });
  expect(state.current?.notice).toBe('micDenied');
  act(() => { vi.advanceTimersByTime(5000); });
  expect(state.current?.notice).toBeNull();
  expect(onAction).not.toHaveBeenCalled();
});

it('hands the native view the theme, the speech locale and seconds placeholders it can fill in', async () => {
  await mountHook({ gate: { enabled: false, blockedReason: 'sending' } });
  expect(bridge.props).toMatchObject({
    enabled: false,
    blockedReason: 'sending',
    locale: 'zh-CN',
    pointerEvents: 'none',
    strings: {
      releaseToSend: 'composer.holdToTalk.releaseToSend',
      secondsLeft: 'composer.holdToTalk.secondsLeft:{count}',
      tapLimitReached: 'composer.holdToTalk.tapLimitReached:{count}',
    },
    palette: { dark: true, background: 0x121212, text: 0xEDEDED, onAccent: 0x121212, danger: 0xF43D3F, record: 0x0F7F47, onRecord: 0xFFFFFF },
  });
});

it('stays hidden on builds without the native module, on unsupported devices and during a voice call', async () => {
  bridge.module = null;
  // reset-modules: the native module is looked up once when the app process loads the composer
  vi.resetModules();
  const legacy = await mountHook();
  expect(legacy.state.current?.available).toBe(false);
  expect(bridge.props).toBeNull();

  bridge.module = { supported: true, availability: vi.fn(async () => 'unsupported') };
  // reset-modules: a fresh app launch on a device without on-device speech, so no cached availability
  vi.resetModules();
  const unsupported = await mountHook();
  expect(unsupported.state.current?.available).toBe(false);
  expect(bridge.props).toBeNull();

  bridge.module = { supported: true, availability: vi.fn(async () => 'needsDownload') };
  // reset-modules: a fresh app launch whose speech model still needs downloading
  vi.resetModules();
  const calling = await mountHook();
  expect(calling.state.current?.available).toBe(true);
  bridge.callActive = true;
  act(() => bridge.listeners.forEach((listener) => listener()));
  expect(calling.state.current?.available).toBe(false);
  expect(calling.state.current?.element).toBeNull();
});

it('hides itself once the device turns out unable to recognise speech, keeping the notice visible', async () => {
  bridge.module = { supported: true, availability: vi.fn(async () => 'needsDownload') };
  // reset-modules: a fresh app launch where the speech model still looked downloadable
  vi.resetModules();
  const { state } = await mountHook();
  expect(state.current?.available).toBe(true);
  emitOutcome({ kind: 'failed', reason: 'unsupported' });
  expect(state.current?.available).toBe(false);
  expect(state.current?.element).toBeNull();
  expect(state.current?.noticeText).toBe('composer.holdToTalk.notice.unsupported');
});

it('names why the composer cannot take a hold, so native code can wait, refuse or step aside', () => {
  const idle = { editable: true, draftEmpty: true, voiceBusy: false, voiceStartPending: false, sending: false };
  expect(resolveHoldToTalkGate(idle)).toEqual({ enabled: true, blockedReason: null });
  expect(resolveHoldToTalkGate({ ...idle, editable: false, sending: true })).toEqual({ enabled: false, blockedReason: 'notEditable' });
  expect(resolveHoldToTalkGate({ ...idle, sending: true, draftEmpty: false })).toEqual({ enabled: false, blockedReason: 'sending' });
  expect(resolveHoldToTalkGate({ ...idle, draftEmpty: false, voiceBusy: true })).toEqual({ enabled: false, blockedReason: 'draftNotEmpty' });
  expect(resolveHoldToTalkGate({ ...idle, voiceBusy: true, voiceStartPending: true })).toEqual({ enabled: false, blockedReason: 'voiceBusy' });
  expect(resolveHoldToTalkGate({ ...idle, voiceStartPending: true })).toEqual({ enabled: false, blockedReason: 'voiceStarting' });
});

it('treats a draft of only spaces or line breaks as empty, but not one holding quotes', () => {
  expect(isHoldToTalkDraftEmpty('', 0)).toBe(true);
  expect(isHoldToTalkDraftEmpty(' \n\t', 0)).toBe(true);
  expect(isHoldToTalkDraftEmpty(' 你好 ', 0)).toBe(false);
  expect(isHoldToTalkDraftEmpty('', 1)).toBe(false);
});

it('keeps the native wait and refuse reasons in step with the reasons the screens send', () => {
  const swift = readFileSync(resolve(process.cwd(), 'modules/cindy-hold-to-talk/ios/CindyHoldToTalkModule.swift'), 'utf8');
  const reasons = (name: string) => {
    const match = new RegExp(`static let ${name}: Set<String> = \\[([^\\]]*)\\]`).exec(swift);
    return (match?.[1].match(/"([^"]+)"/g) ?? []).map((item) => item.slice(1, -1)).sort();
  };
  expect(reasons('waitingReasons')).toEqual(['sending', 'voiceStarting']);
  expect(reasons('decliningReasons')).toEqual(['draftNotEmpty', 'notEditable']);
  const idle = { editable: true, draftEmpty: true, voiceBusy: false, voiceStartPending: false, sending: false };
  const sent = [
    resolveHoldToTalkGate({ ...idle, editable: false }),
    resolveHoldToTalkGate({ ...idle, sending: true }),
    resolveHoldToTalkGate({ ...idle, draftEmpty: false }),
    resolveHoldToTalkGate({ ...idle, voiceBusy: true }),
    resolveHoldToTalkGate({ ...idle, voiceStartPending: true }),
  ].map((gate) => gate.blockedReason);
  const known = new Set([...reasons('waitingReasons'), ...reasons('decliningReasons'), 'voiceBusy']);
  expect(sent.filter((reason) => !known.has(reason!))).toEqual([]);
});

it('turns a refused hold into a short busy notice instead of doing nothing', async () => {
  vi.useFakeTimers();
  const { state, onAction } = await mountHook();
  emitOutcome({ kind: 'blocked', reason: 'waitTimedOut' });
  expect(state.current?.notice).toBe('busy');
  expect(state.current?.noticeText).toBe('composer.holdToTalk.notice.busy');
  expect(onAction).not.toHaveBeenCalled();
  act(() => { vi.advanceTimersByTime(5000); });
  expect(state.current?.notice).toBeNull();
});

it('writes every native wait, refusal and missed hold to the phone diagnostics log', async () => {
  await mountHook();
  act(() => bridge.props!.onDiagnostic({ nativeEvent: { event: 'refused', reason: 'waitTimedOut', waitedFor: 'sending', enabled: false } }));
  act(() => bridge.props!.onDiagnostic({ nativeEvent: { event: 'missed', reason: 'movedTooFar', distance: 31 } }));
  act(() => bridge.props!.onDiagnostic({ nativeEvent: { event: 'declined', reason: 'draftNotEmpty' } }));
  act(() => bridge.props!.onDiagnostic({ nativeEvent: { reason: 'noEvent' } }));
  const holdLogs = bridge.logs.filter(([, , message]) => String(message).startsWith('hold-to-talk ') && message !== 'hold-to-talk target'
    && message !== 'hold-to-talk availability');
  expect(holdLogs).toEqual([
    ['warn', 'voice', 'hold-to-talk refused', { reason: 'waitTimedOut', waitedFor: 'sending', enabled: false }],
    ['info', 'voice', 'hold-to-talk missed', { reason: 'movedTooFar', distance: 31 }],
    ['debug', 'voice', 'hold-to-talk declined', { reason: 'draftNotEmpty' }],
  ]);
});

it('describes native diagnostics safely, trimming long text and dropping odd values', () => {
  expect(describeHoldToTalkDiagnostic(null)).toBeNull();
  expect(describeHoldToTalkDiagnostic({ event: '' })).toBeNull();
  expect(describeHoldToTalkDiagnostic({ event: 'waiting', reason: 'x'.repeat(200), nested: { a: 1 }, ms: Number.NaN, target: 3298, timeStamp: 12 })).toEqual({
    level: 'info',
    event: 'waiting',
    detail: { reason: 'x'.repeat(80) },
  });
  expect(describeHoldToTalkDiagnostic({ event: 'missed', reason: 'releasedEarly' })?.level).toBe('debug');
});

it('asks again whether speech works on the next visit after the device said no', async () => {
  const availability = vi.fn(async () => 'unsupported');
  bridge.module = { supported: true, availability };
  // reset-modules: a fresh app launch whose first availability check came back negative
  vi.resetModules();
  const first = await mountHook();
  expect(first.state.current?.available).toBe(false);
  availability.mockImplementation(async () => 'ready');
  cleanups.splice(0).forEach((cleanup) => cleanup());
  const second = await mountHook();
  await act(async () => { await Promise.resolve(); });
  expect(availability).toHaveBeenCalledTimes(2);
  expect(second.state.current?.available).toBe(true);
});

it('tells the old composer long press when the native hold already owns the finger', async () => {
  const ownsTouch = vi.fn(() => true);
  bridge.module = { supported: true, availability: vi.fn(async () => 'ready'), ownsTouch };
  // reset-modules: the native module is looked up once when the app process loads the composer
  vi.resetModules();
  const { holdToTalkOwnsTouch } = await import('@/session/useComposerHoldToTalk.ios');
  expect(holdToTalkOwnsTouch()).toBe(true);
  ownsTouch.mockImplementation(() => false);
  expect(holdToTalkOwnsTouch()).toBe(false);
  ownsTouch.mockImplementation(() => { throw new Error('bridge gone'); });
  expect(holdToTalkOwnsTouch()).toBe(false);

  bridge.module = { supported: true, availability: vi.fn(async () => 'ready') };
  // reset-modules: an older native build without the ownsTouch function
  vi.resetModules();
  const legacy = await import('@/session/useComposerHoldToTalk.ios');
  expect(legacy.holdToTalkOwnsTouch()).toBe(false);
  const fallback = await import('@/session/useComposerHoldToTalk');
  expect(fallback.holdToTalkOwnsTouch()).toBe(false);
});

it('records in green by default and follows the chosen bubble color otherwise', async () => {
  expect(resolveHoldToTalkRecordColors('default', 'light')).toEqual({ record: '#07c160', onRecord: '#111111' });
  expect(resolveHoldToTalkRecordColors('default', 'dark')).toEqual({ record: '#0f7f47', onRecord: '#ffffff' });
  for (const mode of ['light', 'dark'] as const) {
    expect(resolveHoldToTalkRecordColors(parseUserBubblePreference('wechat'), mode)).toEqual(resolveHoldToTalkRecordColors('default', mode));
  }
  expect(resolveHoldToTalkRecordColors('#07C160', 'dark')).toEqual({ record: '#0f7f47', onRecord: '#ffffff' });
  for (const mode of ['light', 'dark'] as const) {
    for (const preference of [...USER_BUBBLE_PRESETS, '#000000', '#ffffff', '#ffff00', '#0000ff'] as const) {
      const colors = resolveHoldToTalkRecordColors(preference, mode);
      expect(contrastRatio(colors.record, colors.onRecord)).toBeGreaterThanOrEqual(4.5);
    }
  }
  expect(resolveHoldToTalkRecordColors('blue', 'light').record).not.toBe('#07c160');
  bridge.bubblePreference = 'blue';
  await mountHook();
  const blue = resolveHoldToTalkRecordColors('blue', 'dark');
  expect(bridge.props!.palette.record).toBe(Number.parseInt(blue.record.slice(1), 16));
});

it('maps native failures and malformed payloads to safe outcomes', () => {
  expect(parseHoldToTalkOutcome({ kind: 'failed', reason: 'somethingNew' })).toEqual({ kind: 'failed', reason: 'recognition' });
  expect(parseHoldToTalkOutcome({ kind: 'sideways' })).toBeNull();
  expect(parseHoldToTalkOutcome(null)).toBeNull();
  expect(resolveHoldToTalkAction({ kind: 'send', text: '   ' })).toEqual({ type: 'notice', notice: 'notHeard' });
  expect(resolveHoldToTalkAction({ kind: 'interrupted', text: '' })).toEqual({ type: 'none' });
  expect(resolveHoldToTalkAction({ kind: 'failed', reason: 'unsupported' })).toEqual({ type: 'notice', notice: 'unsupported' });
  expect(resolveHoldToTalkAction({ kind: 'failed', reason: 'micUnavailable' })).toEqual({ type: 'notice', notice: 'failed' });
});

it('listens in the app language, keeping the device region when it speaks the same language', () => {
  expect(resolveHoldToTalkSpeechLocale('zh-Hans-x-lzh', 'zh-Hans-CN')).toBe('zh-CN');
  expect(resolveHoldToTalkSpeechLocale('zh-TW', 'zh-Hant-HK')).toBe('zh-TW');
  expect(resolveHoldToTalkSpeechLocale('en', 'en-GB')).toBe('en-GB');
  expect(resolveHoldToTalkSpeechLocale('en', 'zh-Hans-CN')).toBe('en-US');
  expect(resolveHoldToTalkSpeechLocale('pt-PT', null)).toBe('pt-PT');
});
