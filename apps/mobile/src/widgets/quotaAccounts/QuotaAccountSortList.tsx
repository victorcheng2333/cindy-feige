import { useCallback, useEffect, useMemo, useRef } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { GripVertical } from 'lucide-react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Easing,
  ReduceMotion,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useTranslation } from 'react-i18next';
import { moveAccountId } from '@cindy/maker-shared/quota-accounts-cache';
import { brandTitle, subtitleOf, type Account } from '@cindy/maker-shared/subscription-quota-accounts';
import { Text } from '@/components/AppText';
import { playHaptic } from '@/platform/haptics';
import { MobileProviderMark } from '@/session/MobileProviderMark';
import { useTheme, useThemedStyles, type ThemeColors } from '@/theme';
import { fontWeight, iconSize, motionDuration, motionEasing, radius, spacing, textStyles } from '@/theme/tokens';
import { GrokMark } from '@/session/GrokMark';
import { isGrokEngine } from '@/session/pluginEngineBrand';
import { QUOTA_ACCOUNT_LOGO } from './accountLogo';

const ROW_GAP = spacing.sm;

function SortRow({ account, index, count, rowHeight, dragFrom, dragY, onLift, onDrop, onStep }: {
  account: Account;
  index: number;
  count: number;
  rowHeight: number;
  dragFrom: SharedValue<number>;
  dragY: SharedValue<number>;
  onLift(): void;
  onDrop(from: number, to: number): void;
  onStep(index: number, delta: number): void;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const s = useThemedStyles(styles);
  const step = rowHeight + ROW_GAP;
  const title = brandTitle(account.service, account);
  const identity = subtitleOf(account);
  const gesture = useMemo(() => Gesture.Pan()
    .minDistance(1)
    .shouldCancelWhenOutside(false)
    .onStart(() => {
      dragY.value = 0;
      dragFrom.value = index;
      runOnJS(onLift)();
    })
    .onUpdate((event) => {
      dragY.value = event.translationY;
    })
    .onFinalize((_event, success) => {
      if (dragFrom.value !== index) return;
      const to = success ? Math.max(0, Math.min(count - 1, index + Math.round(dragY.value / step))) : index;
      runOnJS(onDrop)(index, to);
    }), [count, dragFrom, dragY, index, onDrop, onLift, step]);
  const animated = useAnimatedStyle(() => {
    const from = dragFrom.value;
    if (from < 0) return { transform: [{ translateY: 0 }], zIndex: 0 };
    const offset = Math.max(-from * step, Math.min((count - 1 - from) * step, dragY.value));
    if (from === index) return { transform: [{ translateY: offset }], zIndex: 1 };
    const to = from + Math.round(offset / step);
    const shift = from < index && index <= to ? -step : to <= index && index < from ? step : 0;
    return {
      transform: [{
        translateY: withTiming(shift, {
          duration: motionDuration.fast,
          easing: Easing.bezier(...motionEasing.move),
          reduceMotion: ReduceMotion.System,
        }),
      }],
      zIndex: 0,
    };
  });
  return (
    <Animated.View style={[s.row, { height: rowHeight }, animated]} testID={`usage.account.sort.${account.id}`}>
      {isGrokEngine(account) ? (
        <GrokMark color={colors.textPrimary} size={iconSize.md} />
      ) : (
        <MobileProviderMark name={title} color={colors.textPrimary} logoKind={QUOTA_ACCOUNT_LOGO[account.service]} />
      )}
      <View style={s.copy}>
        <View style={s.titleRow}>
          <Text style={s.title} numberOfLines={1}>{title}</Text>
          {account.plan ? <Text style={s.meta} numberOfLines={1}>{account.plan}</Text> : null}
        </View>
        {identity ? <Text style={s.meta} numberOfLines={1} ellipsizeMode="middle">{identity}</Text> : null}
      </View>
      <GestureDetector gesture={gesture}>
        <View
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={t('taskTags.reorderLabel', { name: [title, identity].filter(Boolean).join(' ') })}
          accessibilityHint={t('taskTags.reorderHint')}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={(event) => onStep(index, event.nativeEvent.actionName === 'increment' ? 1 : -1)}
          style={s.handle}
        >
          <GripVertical size={iconSize.md} color={colors.textSecondary} />
        </View>
      </GestureDetector>
    </Animated.View>
  );
}

interface SortListProps {
  accounts: readonly Account[];
  onReorder(ids: string[]): void;
  onDragging(dragging: boolean): void;
}

export function QuotaAccountSortList(props: SortListProps) {
  return <SortRows key={props.accounts.map((account) => account.id).join('\n')} {...props} />;
}

function SortRows({ accounts, onReorder, onDragging }: SortListProps) {
  const { fontScale } = useWindowDimensions();
  const s = useThemedStyles(styles);
  const rowHeight = Math.round(56 * Math.max(1, fontScale));
  const dragFrom = useSharedValue(-1);
  const dragY = useSharedValue(0);
  const latest = useRef({ ids: [] as string[], onReorder, onDragging });
  const ids = accounts.map((account) => account.id);
  latest.current = { ids, onReorder, onDragging };
  useEffect(() => () => latest.current.onDragging(false), []);

  const move = useCallback((from: number, to: number) => {
    const current = latest.current;
    if (from === to || to < 0 || to >= current.ids.length) return false;
    playHaptic('selection');
    current.onReorder(moveAccountId(current.ids, from, to));
    return true;
  }, []);
  const lift = useCallback(() => {
    playHaptic('selection');
    latest.current.onDragging(true);
  }, []);
  const drop = useCallback((from: number, to: number) => {
    if (!move(from, to)) dragFrom.value = -1;
    latest.current.onDragging(false);
  }, [dragFrom, move]);
  const step = useCallback((index: number, delta: number) => {
    move(index, index + delta);
  }, [move]);

  return (
    <View style={s.list} testID="usage.accounts.sortList">
      {accounts.map((account, index) => (
        <SortRow
          key={account.id}
          account={account}
          index={index}
          count={accounts.length}
          rowHeight={rowHeight}
          dragFrom={dragFrom}
          dragY={dragY}
          onLift={lift}
          onDrop={drop}
          onStep={step}
        />
      ))}
    </View>
  );
}

const styles = (c: ThemeColors) => StyleSheet.create({
  list: { gap: ROW_GAP },
  row: {
    alignItems: 'center',
    backgroundColor: c.surfaceElevated,
    borderColor: c.borderTranslucent,
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    gap: spacing.sm,
    paddingLeft: spacing.lg,
  },
  copy: { flex: 1, minWidth: 0 },
  titleRow: { alignItems: 'baseline', flexDirection: 'row', gap: spacing.sm },
  title: { ...textStyles.bodySmall, color: c.textPrimary, flexShrink: 0, fontWeight: fontWeight.semibold },
  meta: { ...textStyles.footnote, color: c.textSecondary, flexShrink: 1 },
  handle: { alignItems: 'center', alignSelf: 'stretch', justifyContent: 'center', width: 52 },
});
