import { requireNativeView, requireOptionalNativeModule } from 'expo';
import { getLocales } from 'expo-localization';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { processColor, StyleSheet, type ViewProps } from 'react-native';
import { useTranslation } from 'react-i18next';
import { mobileDebugLog } from '@/debug/mobileDebugLog';
import { useTheme } from '@/theme';
import { useUserBubbleAppearance } from '@/theme/userBubblePreference';
import { mobileVoiceCallStore } from '@/voice-call/mobileVoiceCallStore';
import {
  describeHoldToTalkDiagnostic,
  parseHoldToTalkOutcome,
  resolveHoldToTalkAction,
  resolveHoldToTalkRecordColors,
  resolveHoldToTalkSpeechLocale,
  type HoldToTalkNotice,
} from './composerHoldToTalk';
import type { ComposerHoldToTalk, ComposerHoldToTalkOptions } from './useComposerHoldToTalk';

type NativeEvent<T> = { nativeEvent: T };

type NativeProps = ViewProps & {
  enabled: boolean;
  blockedReason: string;
  locale: string;
  strings: Record<string, string>;
  palette: Record<string, number | boolean>;
  onHoldStart(event: NativeEvent<Record<string, never>>): void;
  onOutcome(event: NativeEvent<unknown>): void;
  onDiagnostic(event: NativeEvent<unknown>): void;
};

const NOTICE_MS = 5000;

const nativeModule = requireOptionalNativeModule<{
  supported?: boolean;
  availability(locale: string): Promise<string>;
  ownsTouch?(): boolean;
}>('CindyHoldToTalk');
const NativeTarget = nativeModule?.supported === true ? requireNativeView<NativeProps>('CindyHoldToTalk') : null;
const availabilityRequests = new Map<string, Promise<boolean>>();
const availabilityResults = new Map<string, boolean>();

function requestAvailability(locale: string): Promise<boolean> {
  const cached = availabilityRequests.get(locale);
  if (cached) return cached;
  const request = (nativeModule?.availability(locale) ?? Promise.resolve('unsupported'))
    .catch((error: unknown) => {
      mobileDebugLog('warn', 'voice', 'hold-to-talk availability failed', {
        locale,
        error: error instanceof Error ? error.message : String(error),
      });
      return 'unsupported';
    })
    .then((value) => {
      const available = value !== 'unsupported';
      availabilityResults.set(locale, available);
      if (!available && availabilityRequests.get(locale) === request) availabilityRequests.delete(locale);
      mobileDebugLog(available ? 'debug' : 'info', 'voice', 'hold-to-talk availability', { locale, value });
      return available;
    });
  availabilityRequests.set(locale, request);
  return request;
}

function rememberUnsupported(locale: string): void {
  availabilityResults.set(locale, false);
  availabilityRequests.delete(locale);
}

export function holdToTalkOwnsTouch(): boolean {
  try {
    return NativeTarget != null && nativeModule?.ownsTouch?.() === true;
  } catch {
    return false;
  }
}

function voiceCallActive(): boolean {
  return mobileVoiceCallStore.isActiveOrVisible();
}

function colorValue(value: string): number | null {
  const processed = processColor(value);
  return typeof processed === 'number' ? processed : null;
}

function logDiagnostic(event: NativeEvent<unknown>): void {
  const diagnostic = describeHoldToTalkDiagnostic(event.nativeEvent);
  if (diagnostic) mobileDebugLog(diagnostic.level, 'voice', `hold-to-talk ${diagnostic.event}`, diagnostic.detail);
}

export function useComposerHoldToTalk({ gate, onAction, onHoldStart, onHoldActiveChange, testID }: ComposerHoldToTalkOptions): ComposerHoldToTalk {
  const { t, i18n } = useTranslation();
  const { colors, mode } = useTheme();
  const { preference: bubblePreference } = useUserBubbleAppearance();
  const locale = useMemo(
    () => resolveHoldToTalkSpeechLocale(i18n.language, getLocales()[0]?.languageTag),
    [i18n.language],
  );
  const [available, setAvailable] = useState(() => NativeTarget != null && availabilityResults.get(locale) === true);
  const callActive = useSyncExternalStore(mobileVoiceCallStore.subscribe, voiceCallActive, voiceCallActive);
  const [notice, setNotice] = useState<HoldToTalkNotice | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onActionRef = useRef(onAction);
  onActionRef.current = onAction;
  const onHoldStartRef = useRef(onHoldStart);
  onHoldStartRef.current = onHoldStart;

  useEffect(() => {
    if (!NativeTarget) return undefined;
    let live = true;
    void requestAvailability(locale).then((value) => {
      if (live) setAvailable(value);
    });
    return () => { live = false; };
  }, [locale]);

  useEffect(() => () => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
  }, []);

  const clearNotice = useCallback(() => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = null;
    setNotice(null);
  }, []);

  const showNotice = useCallback((next: HoldToTalkNotice) => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    setNotice(next);
    noticeTimer.current = setTimeout(() => {
      noticeTimer.current = null;
      setNotice(null);
    }, NOTICE_MS);
  }, []);

  const strings = useMemo(() => ({
    releaseToSend: t('composer.holdToTalk.releaseToSend'),
    releaseToCancel: t('composer.holdToTalk.releaseToCancel'),
    releaseToEdit: t('composer.holdToTalk.releaseToEdit'),
    secondsLeft: t('composer.holdToTalk.secondsLeft', { seconds: '{count}' }),
    tapToSend: t('composer.holdToTalk.tapToSend'),
    tapLimitReached: t('composer.holdToTalk.tapLimitReached', { seconds: '{count}' }),
    cancel: t('composer.holdToTalk.cancel'),
    edit: t('composer.holdToTalk.edit'),
    send: t('composer.holdToTalk.send'),
    listening: t('composer.holdToTalk.listening'),
    preparing: t('composer.holdToTalk.preparing'),
    accessibilityAction: t('composer.holdToTalk.accessibilityAction'),
  }), [t, i18n.language]);

  const palette = useMemo(() => {
    const entries: Array<[string, string]> = [
      ['background', colors.surface],
      ['raised', colors.surfaceElevated],
      ['text', colors.textPrimary],
      ['secondary', colors.textSecondary],
      ['tertiary', colors.textTertiary],
      ['border', colors.border],
      ['accent', colors.cta],
      ['onAccent', colors.ctaText],
      ['danger', colors.destructive],
    ];
    const recordColors = resolveHoldToTalkRecordColors(bubblePreference, mode);
    entries.push(['record', recordColors.record], ['onRecord', recordColors.onRecord]);
    const result: Record<string, number | boolean> = { dark: mode === 'dark' };
    for (const [key, value] of entries) {
      const color = colorValue(value);
      if (color != null) result[key] = color;
    }
    return result;
  }, [bubblePreference, colors, mode]);

  const activeHold = useRef<ComposerHoldToTalkOptions['onHoldActiveChange']>(undefined);
  const endHold = useCallback(() => {
    const notify = activeHold.current;
    activeHold.current = undefined;
    notify?.(false);
  }, []);
  const handleHoldStart = useCallback(() => {
    activeHold.current = onHoldActiveChange;
    onHoldActiveChange?.(true);
    clearNotice();
    onHoldStartRef.current?.();
  }, [clearNotice, onHoldActiveChange]);

  const handleOutcome = useCallback((event: NativeEvent<unknown>) => {
    try {
      const outcome = parseHoldToTalkOutcome(event.nativeEvent);
      if (!outcome) return;
      if (outcome.kind === 'failed' && outcome.reason === 'unsupported') {
        rememberUnsupported(locale);
        setAvailable(false);
      }
      const action = resolveHoldToTalkAction(outcome);
      if (action.type === 'notice') showNotice(action.notice);
      else if (action.type !== 'none') onActionRef.current(action);
    } finally {
      endHold();
    }
  }, [endHold, locale, showNotice]);

  const usable = NativeTarget != null && available && !callActive;
  const hiddenReason = NativeTarget == null ? 'unsupported' : !available ? 'unavailable' : callActive ? 'voiceCall' : null;
  useEffect(() => {
    mobileDebugLog('debug', 'voice', 'hold-to-talk target', { mounted: hiddenReason === null, reason: hiddenReason ?? '', locale });
  }, [hiddenReason, locale]);
  useEffect(() => usable ? endHold : undefined, [usable, endHold]);
  const element = NativeTarget && usable ? (
    <NativeTarget
      blockedReason={gate.blockedReason ?? ''}
      enabled={gate.enabled}
      locale={locale}
      onDiagnostic={logDiagnostic}
      onHoldStart={handleHoldStart}
      onOutcome={handleOutcome}
      palette={palette}
      pointerEvents="none"
      strings={strings}
      style={StyleSheet.absoluteFill}
      testID={testID}
    />
  ) : null;

  return {
    available: usable,
    element,
    notice,
    noticeText: notice ? t(`composer.holdToTalk.notice.${notice}`) : null,
    clearNotice,
  };
}
