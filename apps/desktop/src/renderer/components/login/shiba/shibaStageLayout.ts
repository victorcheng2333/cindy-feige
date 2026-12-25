import { CONSENT_ROW, LOGIN_GROUP, LOGIN_LOCAL_MODE, SPLASH_PANEL } from '../loginDesignTokens';
import { PANEL_FIXED_SCALE } from '../loginScale';

export const DOG_EARS_TOP = 0.112;
export const WORDMARK_RATIO = 145 / 423;
export const SHIBA_WIDE_MIN_WIDTH = 940;

const TOP_SAFE = 46;
const CARD_PADDING = 24;
const CARD_WIDTH = LOGIN_GROUP.width * PANEL_FIXED_SCALE + CARD_PADDING * 2;
const CARD_EDGE = 24;
const CONSENT_OVERFLOW = Math.max(
  0,
  (CONSENT_ROW.y + CONSENT_ROW.height - LOGIN_GROUP.height) * PANEL_FIXED_SCALE,
);
const CONTENT_MAX_WIDTH = 1440;
const STATUS_ROW = 64;
const SLOGAN = { width: 176, height: 50, right: 44, bottom: 30 } as const;
const STATUS_WIDE = { left: 44, bottom: 36, width: 300 } as const;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ShibaScene {
  wide: boolean;
  dog: Rect;
  wordmark: Rect | null;
  slogan: Rect | null;
}

export interface ShibaCard {
  card: Rect;
  panel: { scale: number; centerX: number; topY: number };
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export function isShibaWide(width: number): boolean {
  return width >= SHIBA_WIDE_MIN_WIDTH;
}

function wordmarkRect(centerX: number, bottom: number, width: number): Rect | null {
  const available = Math.max(0, bottom - TOP_SAFE);
  const height = Math.min(width * WORDMARK_RATIO, available);
  if (height < 28) return null;
  const fitted = height / WORDMARK_RATIO;
  return { x: centerX - fitted / 2, y: bottom - height, width: fitted, height };
}

function sloganRect(width: number, height: number): Rect {
  return {
    x: width - SLOGAN.right - SLOGAN.width,
    y: height - SLOGAN.bottom - SLOGAN.height,
    width: SLOGAN.width,
    height: SLOGAN.height,
  };
}

export function shibaCard(
  width: number,
  height: number,
  groupHeight: number,
  bottomReserve: number,
): ShibaCard {
  const cardHeight = groupHeight * PANEL_FIXED_SCALE + bottomReserve + CARD_PADDING * 2;
  const cardWidth = Math.min(CARD_WIDTH, width - 16);
  const wide = isShibaWide(width);
  const contentWidth = Math.min(width, CONTENT_MAX_WIDTH);
  const x = wide
    ? (width + contentWidth) / 2 - contentWidth * 0.08 - cardWidth
    : (width - cardWidth) / 2;
  const y = wide
    ? Math.max(CARD_EDGE, (height - cardHeight) / 2)
    : Math.max(CARD_EDGE, height - CARD_EDGE - cardHeight);
  return {
    card: { x, y, width: cardWidth, height: cardHeight },
    panel: { scale: PANEL_FIXED_SCALE, centerX: x + cardWidth / 2, topY: y + CARD_PADDING },
  };
}

export function shibaLoginCard(width: number, height: number, bottomReserve: number): ShibaCard {
  return shibaCard(width, height, LOGIN_GROUP.height, bottomReserve);
}

export function shibaSplashCard(width: number, height: number): ShibaCard {
  return shibaCard(width, height, SPLASH_PANEL.height, 0);
}

export function shibaSplashScene(width: number, height: number): ShibaScene {
  const wide = isShibaWide(width);
  const size = Math.min(height * (wide ? 0.77 : 0.68), width * (wide ? 0.52 : 0.84));
  const dog = { x: (width - size) / 2, y: height - size, width: size, height: size };
  const ears = dog.y + size * DOG_EARS_TOP;
  const wordmark = wide
    ? wordmarkRect(width / 2, ears + size * 0.07, Math.min(width * 0.64, size * 1.3))
    : wordmarkRect(width / 2, ears - STATUS_ROW, Math.min(width * 0.79, size * 1.1));
  return { wide, dog, wordmark, slogan: wide ? sloganRect(width, height) : null };
}

export function shibaCardScene(width: number, height: number, card: Rect): ShibaScene {
  const wide = isShibaWide(width);
  if (!wide) {
    const size = clamp((card.y - TOP_SAFE) / (1 - DOG_EARS_TOP), 0, Math.min(360, width * 0.7));
    return {
      wide,
      dog: { x: (width - size) / 2, y: card.y - size, width: size, height: size },
      wordmark: null,
      slogan: null,
    };
  }
  const contentWidth = Math.min(width, CONTENT_MAX_WIDTH);
  const regionLeft = (width - contentWidth) / 2 + contentWidth * 0.04;
  const region = card.x - contentWidth * 0.04 - regionLeft;
  const size = Math.min(height * 0.75, region);
  const centerX = regionLeft + region / 2;
  const dog = { x: centerX - size / 2, y: height - size, width: size, height: size };
  const slogan = sloganRect(width, height);
  return {
    wide,
    dog,
    wordmark: wordmarkRect(centerX, dog.y + size * DOG_EARS_TOP - 24, size * 0.56),
    slogan: slogan.y >= card.y + card.height + 16 ? slogan : null,
  };
}

export function shibaStatusRect(width: number, height: number): Rect & { centered: boolean } {
  const scene = shibaSplashScene(width, height);
  if (scene.wide) {
    return {
      x: STATUS_WIDE.left,
      y: height - STATUS_WIDE.bottom,
      width: Math.min(STATUS_WIDE.width, scene.dog.x + scene.dog.width * 0.1 - STATUS_WIDE.left),
      height: 0,
      centered: false,
    };
  }
  const ears = scene.dog.y + scene.dog.height * DOG_EARS_TOP;
  return { x: 24, y: ears - STATUS_ROW + 8, width: width - 48, height: STATUS_ROW - 12, centered: true };
}

export function shibaLoginReserve(hasFooter: boolean, bottomReserve: number): number {
  return hasFooter ? Math.max(bottomReserve, LOGIN_LOCAL_MODE.reservedHeight) : CONSENT_OVERFLOW;
}
