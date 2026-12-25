import { describe, expect, it } from 'vitest';
import { resolveLoginSurface } from '@/auth/loginSkinLayout';
import {
  FEIZAI_BODY,
  FEIZAI_EARS_TOP,
  resolveFeizaiStage,
  type FeizaiBox,
} from '../feizaiStageLayout';

const WINDOWS = [
  ['iPhone 17 Pro', 402, 874, { top: 62, right: 0, bottom: 34, left: 0 }],
  ['iPhone SE', 375, 667, { top: 20, right: 0, bottom: 0, left: 0 }],
  ['iPhone Pro Max', 440, 956, { top: 62, right: 0, bottom: 34, left: 0 }],
  ['iPhone landscape', 874, 402, { top: 0, right: 62, bottom: 21, left: 62 }],
  ['iPad portrait', 820, 1180, { top: 24, right: 0, bottom: 20, left: 0 }],
  ['iPad landscape', 1180, 820, { top: 24, right: 0, bottom: 20, left: 0 }],
] as const;

const body = (dog: FeizaiBox): FeizaiBox => ({
  x: dog.x + dog.width * FEIZAI_BODY.left,
  y: dog.y + dog.height * FEIZAI_EARS_TOP,
  width: dog.width * FEIZAI_BODY.width,
  height: dog.height * (1 - FEIZAI_EARS_TOP),
});
const overlaps = (a: FeizaiBox, b: FeizaiBox) =>
  a.x < b.x + b.width - 0.5 &&
  b.x < a.x + a.width - 0.5 &&
  a.y < b.y + b.height - 0.5 &&
  b.y < a.y + a.height - 0.5;

describe('Feizai is never covered or cropped', () => {
  it.each(WINDOWS)('%s', (_name, width, height, insets) => {
    const surface = resolveLoginSurface(width, height);
    const { card, login, splash } = resolveFeizaiStage(surface, insets);
    for (const { dog, wordmark } of [login, splash]) {
      const visible = body(dog);
      expect(visible.width).toBeGreaterThan(80);
      expect(visible.x).toBeGreaterThanOrEqual(0);
      expect(visible.x + visible.width).toBeLessThanOrEqual(width);
      expect(visible.y).toBeGreaterThanOrEqual(insets.top);
      expect(dog.y + dog.height).toBeLessThanOrEqual(height + 0.5);
      if (wordmark) {
        expect(wordmark.y).toBeGreaterThanOrEqual(insets.top);
        expect(wordmark.y + wordmark.height).toBeLessThanOrEqual(visible.y + dog.height * 0.071);
      }
    }
    expect(overlaps(body(login.dog), card)).toBe(false);
    expect(overlaps(body(splash.dog), splash.status)).toBe(false);
  });

  it.each([60, 170, 240])('stays whole when the keyboard lifts the phone card by %i', (shift) => {
    const surface = resolveLoginSurface(402, 874);
    const { login, card, sceneShift } = resolveFeizaiStage(surface, WINDOWS[0][3], shift);
    const visible = body(login.dog);
    expect(sceneShift).toBe(shift);
    expect(visible.y - shift).toBeGreaterThanOrEqual(62);
    expect(login.dog.y + login.dog.height).toBeCloseTo(card.y);
    expect(login.wordmark).toBeNull();
  });
});
