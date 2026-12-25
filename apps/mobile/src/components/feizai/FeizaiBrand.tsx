import { useEffect, useMemo, useRef } from 'react';
import { Animated, Easing, Image, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Text } from '@/components/AppText';
import {
  resolveFeizaiStage,
  type FeizaiBox,
  type FeizaiInsets,
} from '@/auth/feizai/feizaiStageLayout';
import {
  LOGIN_HANDOFF_EASING,
  LOGIN_HANDOFF_TIMING,
  loginHandoffMoveMs,
  loginHandoffPanelDelayMs,
  type LoginHandoffPhase,
} from '@/auth/loginHandoff';
import { useLoginHandoffOptional } from '@/auth/MobileLoginHandoffContext';
import type { LoginSurfaceLayout } from '@/auth/loginSkinLayout';
import { useAdaptiveWindow } from '@/platform/AdaptiveWindowContext';
import { fontWeight, useTheme } from '@/theme';
import { lineHeight, typeScale } from '@/theme/tokens';

const dogAsset = require('../../../assets/login/feizai/feizai.webp');
const wordmarkAsset = require('../../../assets/login/feizai/wordmark-cream.png');
const glintAsset = require('../../../assets/login/feizai/glint.png');
const backdropLightAsset = require('../../../assets/login/feizai/backdrop-light.webp');
const backdropDarkAsset = require('../../../assets/login/feizai/backdrop-dark.webp');

const NO_INSETS: FeizaiInsets = { top: 0, right: 0, bottom: 0, left: 0 };
const LENSES = [
  { x: 0.236, y: 0.409, w: 0.184, h: 0.15 },
  { x: 0.525, y: 0.407, w: 0.198, h: 0.151 },
] as const;
const GLINT_WIDTH = 0.17;
const GLINT_CYCLE_MS = 2400;

function between(progress: Animated.Value, login: FeizaiBox, splash: FeizaiBox) {
  const range = (from: number, to: number) =>
    progress.interpolate({ inputRange: [0, 1], outputRange: [from, to] });
  const ratio = splash.width / login.width;
  return {
    position: 'absolute' as const,
    left: 0,
    top: 0,
    width: login.width,
    height: login.height,
    transformOrigin: 'top left',
    transform: [
      { translateX: range(login.x, splash.x) },
      { translateY: range(login.y, splash.y) },
      { scale: range(1, ratio) },
    ],
  };
}

export function FeizaiBrand({
  surface,
  phase,
  dark,
  keyboardShiftPx,
}: {
  surface: LoginSurfaceLayout;
  phase: LoginHandoffPhase;
  dark: boolean;
  keyboardShiftPx: number;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const window = useAdaptiveWindow();
  const reducedMotion = useLoginHandoffOptional()?.state.reducedMotion ?? false;
  const insets = window.insets ?? NO_INSETS;
  const layout = useMemo(
    () => resolveFeizaiStage(surface, insets, keyboardShiftPx),
    [surface, insets, keyboardShiftPx],
  );
  const progress = useRef(new Animated.Value(phase === 'done' ? 0 : 1)).current;
  const cardIn = useRef(new Animated.Value(phase === 'done' ? 1 : 0)).current;
  const glint = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (phase !== 'handoff') {
      progress.setValue(phase === 'done' ? 0 : 1);
      cardIn.setValue(phase === 'done' ? 1 : 0);
      return;
    }
    const moveMs = loginHandoffMoveMs(surface.mode);
    const animation = Animated.parallel([
      Animated.timing(progress, {
        toValue: 0,
        delay: moveMs > 0 ? LOGIN_HANDOFF_TIMING.brandMoveDelayMs : 0,
        duration: moveMs > 0 ? moveMs : LOGIN_HANDOFF_TIMING.brandMoveDelayMs,
        easing: Easing.bezier(...LOGIN_HANDOFF_EASING.brandMove),
        useNativeDriver: true,
      }),
      Animated.timing(cardIn, {
        toValue: 1,
        delay: Math.max(0, loginHandoffPanelDelayMs(surface.mode) - 120),
        duration: LOGIN_HANDOFF_TIMING.panelInMs,
        easing: Easing.bezier(...LOGIN_HANDOFF_EASING.panelIn),
        useNativeDriver: true,
      }),
    ]);
    animation.start();
    return () => animation.stop();
  }, [phase, surface.mode, progress, cardIn]);

  useEffect(() => {
    if (phase !== 'splash' || reducedMotion) return;
    const loop = Animated.loop(
      Animated.timing(glint, {
        toValue: 1,
        duration: GLINT_CYCLE_MS,
        easing: Easing.inOut(Easing.quad),
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => {
      loop.stop();
      glint.setValue(0);
    };
  }, [phase, reducedMotion, glint]);

  const { card, login, splash } = layout;
  const size = login.dog.width;
  const loginWord = login.wordmark ?? splash.wordmark;

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Image
        accessibilityIgnoresInvertColors
        resizeMode="cover"
        source={dark ? backdropDarkAsset : backdropLightAsset}
        style={styles.backdrop}
      />
      <View
        style={[StyleSheet.absoluteFill, { transform: [{ translateY: -layout.sceneShift }] }]}
      >
        {loginWord && splash.wordmark ? (
          <Animated.View
            style={[
              between(progress, loginWord, splash.wordmark),
              login.wordmark ? null : { opacity: progress },
            ]}
          >
            <Image
              accessibilityIgnoresInvertColors
              resizeMode="contain"
              source={wordmarkAsset}
              style={styles.fill}
            />
          </Animated.View>
        ) : null}
        <Animated.View testID="feizai.dog" style={between(progress, login.dog, splash.dog)}>
          <Image
            accessibilityIgnoresInvertColors
            resizeMode="contain"
            source={dogAsset}
            style={styles.fill}
          />
          {phase === 'splash' && !reducedMotion
            ? LENSES.map((lens) => (
                <View
                  key={lens.x}
                  style={{
                    position: 'absolute',
                    overflow: 'hidden',
                    left: lens.x * size,
                    top: lens.y * size,
                    width: lens.w * size,
                    height: lens.h * size,
                    borderTopLeftRadius: size * 0.018,
                    borderTopRightRadius: size * 0.018,
                    borderBottomLeftRadius: size * 0.07,
                    borderBottomRightRadius: size * 0.07,
                  }}
                >
                  <Animated.Image
                    accessibilityIgnoresInvertColors
                    resizeMode="stretch"
                    source={glintAsset}
                    style={{
                      width: GLINT_WIDTH * size,
                      height: lens.h * size,
                      transform: [
                        {
                          translateX: glint.interpolate({
                            inputRange: [0, 0.12, 0.72, 1],
                            outputRange: [0.04, 0.04, 0.78, 0.78].map(
                              (at) => (at - lens.x) * size,
                            ),
                          }),
                        },
                      ],
                    }}
                  />
                </View>
              ))
            : null}
        </Animated.View>
        <Animated.View
          testID="feizai.card"
          style={{
            position: 'absolute',
            left: card.x,
            top: card.y - (keyboardShiftPx - layout.sceneShift),
            width: card.width,
            height: card.height + (card.sheet ? keyboardShiftPx : 0),
            backgroundColor: colors.login.panelBg,
            borderTopLeftRadius: card.cornerRadius,
            borderTopRightRadius: card.cornerRadius,
            borderBottomLeftRadius: card.sheet ? 0 : card.cornerRadius,
            borderBottomRightRadius: card.sheet ? 0 : card.cornerRadius,
            opacity: cardIn,
          }}
        />
        <Animated.View
          style={{
            position: 'absolute',
            left: splash.status.x,
            top: splash.status.y,
            width: splash.status.width,
            height: splash.status.height,
            opacity: progress,
          }}
        >
          <Text
            numberOfLines={2}
            style={{
              color: colors.textPrimary,
              fontSize: typeScale.body,
              fontWeight: fontWeight.medium,
              lineHeight: lineHeight.body,
              textAlign: splash.status.centered ? 'center' : 'left',
            }}
          >
            {t('startup.feizaiWaking')}
          </Text>
        </Animated.View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { height: '100%', position: 'absolute', width: '100%' },
  fill: { height: '100%', width: '100%' },
});
