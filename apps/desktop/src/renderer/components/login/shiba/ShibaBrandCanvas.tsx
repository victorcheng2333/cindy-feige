import type { CSSProperties, ReactNode } from 'react';
import { BRAND_NAME } from '@cindy/maker-shared/branding';

import { LOGIN_HANDOFF_TIMINGS, useLoginHandoff } from '@/contexts/LoginHandoffContext';
import dog from '@/assets/login/shiba/feizai.webp';
import dog2x from '@/assets/login/shiba/feizai@2x.webp';
import lensMask from '@/assets/login/shiba/feizai-lens-mask.svg';
import backdropDark from '@/assets/login/shiba/backdrop-dark.webp';
import backdropLight from '@/assets/login/shiba/backdrop-light.webp';
import wordmark from '@/assets/login/shiba/wordmark-cream@2x.png';

import { useViewportSize } from '../LoginStage';
import {
  shibaCardScene,
  shibaLoginCard,
  shibaLoginReserve,
  shibaSplashCard,
  shibaSplashScene,
  type Rect,
} from './shibaStageLayout';
import { useLoginReserve, useSplashCardOpen } from './splashCardState';
import './shibaStage.css';

const BASE = 1000;

function place(rect: Rect | null, transition: string | undefined): CSSProperties {
  if (!rect) return { width: BASE, opacity: 0, visibility: 'hidden' };
  return {
    width: BASE,
    height: (BASE * rect.height) / rect.width,
    transform: `translate(${rect.x}px, ${rect.y}px) scale(${rect.width / BASE})`,
    transition,
  };
}

export function ShibaBrandCanvas({
  isDark,
  sloganSrc,
  signature,
  assetRef,
  onAssetSettled,
}: {
  isDark: boolean;
  sloganSrc: string;
  signature: ReactNode;
  assetRef: (key: string) => (el: HTMLImageElement | null) => void;
  onAssetSettled: (key: string) => void;
}) {
  const handoff = useLoginHandoff();
  const { width, height } = useViewportSize();
  const cardOpen = useSplashCardOpen();
  const loginReserve = useLoginReserve();
  const makingRoomForLogin =
    handoff.branch === 'unauthenticated' &&
    handoff.startSignals.splashExitCompleted &&
    (handoff.phase === 'shift' ||
      handoff.phase === 'awaiting-splash-exit' ||
      handoff.phase === 'awaiting-panel');
  const inSplash = handoff.brandLayout === 'splash' && !makingRoomForLogin;
  const scene = !inSplash
    ? shibaCardScene(
        width,
        height,
        shibaLoginCard(width, height, loginReserve ?? shibaLoginReserve(true, 0)).card,
      )
    : cardOpen
      ? shibaCardScene(width, height, shibaSplashCard(width, height).card)
      : shibaSplashScene(width, height);
  const moving = (handoff.isPlaying && !inSplash) || (inSplash && cardOpen);
  const transition = moving
    ? `transform ${LOGIN_HANDOFF_TIMINGS.panelMs}ms ${LOGIN_HANDOFF_TIMINGS.panelEasing}`
    : undefined;
  const settle = (key: string) => ({
    ref: assetRef(key),
    onLoad: () => onAssetSettled(key),
    onError: () => onAssetSettled(key),
  });
  const item = 'shiba-stage-item pointer-events-none absolute left-0 top-0 select-none';

  return (
    <div data-testid="login-brand-canvas" data-scene={inSplash && !cardOpen ? 'splash' : 'card'} className="absolute inset-0">
      <img
        alt=""
        aria-hidden
        draggable={false}
        className="pointer-events-none absolute inset-0 h-full w-full select-none object-cover"
        src={isDark ? backdropDark : backdropLight}
      />
      {signature ? (
        <div className={item} style={place(scene.wordmark, transition)}>
          {signature}
        </div>
      ) : (
        <img
          alt={BRAND_NAME}
          draggable={false}
          data-testid="login-brand-wordmark"
          {...settle('wordmark')}
          className={item}
          src={wordmark}
          style={place(scene.wordmark, transition)}
        />
      )}
      <img
        alt=""
        aria-hidden
        draggable={false}
        data-testid="login-slogan"
        {...settle('slogan')}
        className={`${item} object-contain`}
        src={sloganSrc}
        style={place(scene.slogan, undefined)}
      />
      <div data-testid="shiba-dog" className={item} style={place(scene.dog, transition)}>
        <img
          alt=""
          aria-hidden
          draggable={false}
          data-testid="login-brand-hero"
          {...settle('hero')}
          className="block h-full w-full"
          src={dog}
          srcSet={`${dog} 924w, ${dog2x} 1848w`}
          sizes={`${Math.ceil(scene.dog.width)}px`}
        />
        {inSplash && !cardOpen && !handoff.brandExiting && (
          <div
            data-testid="shiba-lens"
            className="shiba-lens"
            style={{ maskImage: `url("${lensMask}")`, WebkitMaskImage: `url("${lensMask}")` }}
          >
            <span className="shiba-lens-glint" />
          </div>
        )}
      </div>
    </div>
  );
}
