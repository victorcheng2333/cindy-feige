import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Pressable, StyleSheet, View } from 'react-native';
import { List, Search, Settings, type LucideIcon } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { ClassicSwipeable, type ClassicSwipeableMethods } from '@/platform/gestureHandler';
import { iconSize, iconStroke, useTheme, useThemedStyles, type ThemeColors } from '@/theme';
import { radius, spacing } from '@/theme/tokens';
import { useWallpaper } from '@/theme/wallpaper';
import { usePaneEdgeInset } from './SessionPaneDivider';
import type { SwipeRowRegistry } from './swipeRowRegistry';

type Translation = Parameters<NonNullable<React.ComponentProps<typeof ClassicSwipeable>['renderLeftActions']>>[1];
const SIZE = 56;
const GAP = spacing.md;
const LEADING_WIDTH = SIZE * 2 + GAP * 3;
const TRAILING_WIDTH = SIZE + GAP * 2;

export const SwipeableProjectHeader = memo(function SwipeableProjectHeader({
  projectKey, registry, onOpenTasks, onSearch, onSettings, children,
}: {
  projectKey: string;
  registry: SwipeRowRegistry;
  onOpenTasks(): void;
  onSearch(): void;
  onSettings?: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const edgeInset = usePaneEdgeInset();
  const methods = useRef<ClassicSwipeableMethods | null>(null);
  const rowKey = `project:${projectKey}`;
  const { selected } = useWallpaper();
  const [swipingKey, setSwipingKey] = useState<string | null>(null);
  const surface = selected === 'none' || swipingKey === rowKey ? styles.surface : undefined;
  const close = useCallback(() => methods.current?.close(), []);
  useEffect(() => {
    methods.current?.reset();
    setSwipingKey(null);
    return () => registry.onRowClose(rowKey);
  }, [registry, rowKey]);
  const run = (action: () => void) => {
    registry.onRowClose(rowKey);
    close();
    action();
  };
  const action = (offset: Translation, Icon: LucideIcon, label: string, onPress: () => void,
    leading = false, index = 0, neutral = false) => {
    const panelWidth = leading ? LEADING_WIDTH : TRAILING_WIDTH;
    const inputRange = leading ? [0, panelWidth] : [-panelWidth, 0];
    const outputRange = leading ? [0, 1] : [1, 0];
    const progress = offset.interpolate({ inputRange, outputRange, extrapolate: 'clamp' });
    return <Animated.View style={[styles.action,
      { backgroundColor: leading || neutral ? colors.swipeActionNeutral : colors.cta },
      leading ? { left: GAP + index * (SIZE + GAP), width: SIZE } : {
        right: GAP + index * (SIZE + GAP),
        width: SIZE,
      },
      { opacity: progress.interpolate({ inputRange: [0.15, 0.7], outputRange: [0, 1], extrapolate: 'clamp' }),
        transform: [{ scale: progress.interpolate({ inputRange: [0.15, 1], outputRange: [0.5, 1], extrapolate: 'clamp' }) }] },
    ]}>
      <Pressable accessibilityLabel={label} accessibilityRole="button" onPress={onPress} style={styles.pressable}>
        <View style={styles.icon}><Icon size={iconSize.swipeAction} strokeWidth={iconStroke.regular}
          color={leading || neutral ? colors.swipeActionText : colors.ctaText} /></View>
      </Pressable>
    </Animated.View>;
  };
  return <ClassicSwipeable ref={methods} testID={`home.projectSwipe.${projectKey}`}
    containerStyle={surface} childrenContainerStyle={surface}
    hitSlop={{ left: -spacing.xl, right: -edgeInset }} overshootLeft={false}
    useNativeAnimations={false}
    onSwipeableOpenStartDrag={() => {
      if (selected !== 'none') setSwipingKey(rowKey);
      registry.onRowOpen(rowKey, close);
    }}
    onSwipeableClose={() => {
      setSwipingKey(null);
      registry.onRowClose(rowKey);
    }}
    renderLeftActions={(_progress, offset) => (
      <View style={[styles.leadingShell, { width: LEADING_WIDTH }]}>
        {action(offset, List, t('devices.list.projectActions.allTasks'), () => run(onOpenTasks), true)}
        {action(offset, Search, t('devices.list.projectActions.search'), () => run(onSearch), true, 1)}
      </View>
    )}
    renderRightActions={onSettings ? (_progress, offset) => (
      <View style={[styles.trailingShell, { width: TRAILING_WIDTH }]}>
        {action(offset, Settings, t('settings.projectInfo.title'), () => run(onSettings), false, 0, true)}
      </View>
    ) : undefined}>
    {children}
  </ClassicSwipeable>;
});

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  surface: { backgroundColor: colors.surface },
  leadingShell: { width: LEADING_WIDTH, overflow: 'visible' },
  trailingShell: { width: TRAILING_WIDTH, overflow: 'visible' },
  action: { borderRadius: radius.pill, height: SIZE, position: 'absolute', top: '50%', marginTop: -SIZE / 2, overflow: 'hidden' },
  pressable: { flex: 1 },
  icon: { position: 'absolute', top: 0, bottom: 0, left: 0, width: SIZE, alignItems: 'center', justifyContent: 'center' },
});
