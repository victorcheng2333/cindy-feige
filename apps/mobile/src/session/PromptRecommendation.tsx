import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import { ArrowDownRight } from 'lucide-react-native';
import Animated, { Easing, cancelAnimation, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { Text } from '@/components/AppText';
import { useReduceMotionEnabled } from '@/hooks/useReduceMotion';
import { Gesture, GestureDetector } from '@/platform/gestureHandler';
import type { ComposerDraftSource } from '@/session/composerDraftSource';
import { composerDocumentQuotes } from '@/session/composerDocument';
import { useTheme, useThemedStyles, type ThemeColors } from '@/theme';
import { fontWeight, iconSize, iconStroke, lineHeight, motionDuration, motionEasing, radius, spacing, typeScale } from '@/theme/tokens';

export function PromptRecommendation({ prompt, onAccept, onDismiss, inline = false, relatedNumber }: {
  inline?: boolean;
  relatedNumber?: string;
  prompt: string;
  onAccept(): void;
  onDismiss(): void;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const reduceMotion = useReduceMotionEnabled();
  const { width } = useWindowDimensions();
  const translation = useSharedValue(0);
  const origin = useSharedValue(0);
  const dismissing = useSharedValue(false);
  useEffect(() => () => cancelAnimation(translation), [translation]);
  const gesture = useMemo(() => Gesture.Pan()
    .activeOffsetX([-8, 8])
    .failOffsetY([-8, 8])
    .onStart(() => {
      if (dismissing.value) return;
      cancelAnimation(translation);
      origin.value = translation.value;
    })
    .onUpdate((event) => {
      if (!dismissing.value) translation.value = origin.value + event.translationX;
    })
    .onEnd((event, successful) => {
      if (!successful || dismissing.value) return;
      const distance = translation.value;
      const dismiss = Math.abs(distance) > Math.min(90, width * 0.25)
        || (Math.abs(distance) > 24 && Math.abs(event.velocityX) > 550 && distance * event.velocityX > 0);
      if (dismiss) {
        dismissing.value = true;
        translation.value = withTiming(Math.sign(distance) * width, {
          duration: reduceMotion === false ? motionDuration.fast : 0,
          easing: Easing.bezier(...motionEasing.in),
        }, () => { scheduleOnRN(onDismiss); });
      }
    })
    .onFinalize(() => {
      if (!dismissing.value) translation.value = withTiming(0, {
        duration: reduceMotion === false ? motionDuration.base : 0,
        easing: Easing.bezier(...motionEasing.out),
      });
    }), [dismissing, onDismiss, origin, reduceMotion, translation, width]);
  const animatedStyle = useAnimatedStyle(() => ({ transform: [{ translateX: translation.value }] }));
  const suffix = inline && relatedNumber ? /\s+(?:PR|MR)\s*([#!]\d+)\s*$/i.exec(prompt) : null;
  const preview = suffix && suffix[1] === relatedNumber ? prompt.slice(0, suffix.index) || prompt : prompt;
  const content = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={prompt}
      accessibilityActions={[{ name: 'dismiss', label: t('session.common.dismissRecommendation') }]}
      onAccessibilityAction={({ nativeEvent }) => { if (nativeEvent.actionName === 'dismiss') onDismiss(); }}
      onAccessibilityEscape={onDismiss}
      onPress={() => { if (!dismissing.value) onAccept(); }}
      hitSlop={inline ? undefined : spacing.xs}
      style={({ pressed }) => [inline ? styles.inlineAction : styles.streamChip, pressed && styles.pressed]}
      testID="session.promptRecommendationAction"
    >
      <ArrowDownRight color={colors.textSecondary} size={inline ? iconSize.md : iconSize.sm} strokeWidth={iconStroke.regular} />
      <Text numberOfLines={1} ellipsizeMode="tail" style={inline ? styles.inlineText : styles.streamText}>{preview}</Text>
    </Pressable>
  );
  if (inline) {
    return (
      <GestureDetector gesture={gesture}>
        <Animated.View style={[styles.inline, animatedStyle]} testID="session.promptRecommendation">
          {content}
        </Animated.View>
      </GestureDetector>
    );
  }
  return (
    <View style={styles.streamTrack}>
      <GestureDetector gesture={gesture}>
        <Animated.View style={[styles.streamChipWrap, animatedStyle]} testID="session.promptRecommendation">
          {content}
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

export function MessageTailPromptRecommendation({ prompt, source, leadingInset = 0, onAccept, onDismiss }: {
  prompt: string | null;
  source: ComposerDraftSource;
  leadingInset?: number;
  onAccept(prompt: string): void;
  onDismiss(): void;
}) {
  const styles = useThemedStyles(makeStyles);
  const hasComposerContent = useSyncExternalStore(source.subscribe, () => {
    const snapshot = source.getSnapshot();
    return snapshot.draft.length > 0 || composerDocumentQuotes(snapshot.document).length > 0;
  });
  if (!prompt || hasComposerContent) return null;
  return (
    <View
      style={[styles.tailHost, leadingInset > 0 && { paddingLeft: leadingInset }]}
      testID="session.messageTailPromptRecommendation"
    >
      <PromptRecommendation
        key={prompt}
        prompt={prompt}
        onAccept={() => onAccept(prompt)}
        onDismiss={onDismiss}
      />
    </View>
  );
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  inline: { flex: 1, minWidth: 0, overflow: 'hidden' },
  inlineAction: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingStart: spacing.sm,
    paddingEnd: 0,
    paddingVertical: 0,
  },
  inlineText: {
    flex: 1,
    minWidth: 0,
    color: colors.textPrimary,
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
  },
  tailHost: { marginTop: spacing.sm, width: '100%' },
  streamTrack: { width: '100%', overflow: 'hidden', alignItems: 'flex-start' },
  streamChipWrap: { maxWidth: '100%' },
  streamChip: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    minHeight: 34,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceChip,
  },
  pressed: { opacity: 0.72 },
  streamText: {
    flexShrink: 1,
    minWidth: 0,
    color: colors.textSecondary,
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
  },
});
