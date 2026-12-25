import { describe, expect, it } from 'vitest';

import {
  DOG_EARS_TOP,
  shibaCardScene,
  shibaLoginCard,
  shibaLoginReserve,
  shibaSplashCard,
  shibaSplashScene,
  shibaStatusRect,
  type Rect,
} from '../shibaStageLayout';

const SIZES = [
  [600, 640],
  [760, 720],
  [939, 700],
  [940, 700],
  [1280, 800],
  [1728, 1050],
  [2560, 1300],
] as const;

function body(dog: Rect): Rect {
  return {
    x: dog.x + dog.width * 0.11,
    y: dog.y + dog.height * DOG_EARS_TOP,
    width: dog.width * 0.76,
    height: dog.height * (1 - DOG_EARS_TOP),
  };
}

function overlaps(a: Rect, b: Rect): boolean {
  const slack = 0.01;
  return (
    a.x < b.x + b.width - slack &&
    b.x < a.x + a.width - slack &&
    a.y < b.y + b.height - slack &&
    b.y < a.y + a.height - slack
  );
}

function expectWholeDog(dog: Rect, width: number, height: number) {
  const visible = body(dog);
  expect(visible.width).toBeGreaterThanOrEqual(72);
  expect(visible.x).toBeGreaterThanOrEqual(0);
  expect(visible.x + visible.width).toBeLessThanOrEqual(width);
  expect(visible.y).toBeGreaterThanOrEqual(0);
  expect(dog.y + dog.height).toBeLessThanOrEqual(height + 0.01);
}

describe('shiba stage keeps the whole dog in view', () => {
  it.each(SIZES)('startup at %ix%i leaves the status and slogan off the dog', (width, height) => {
    const scene = shibaSplashScene(width, height);
    expectWholeDog(scene.dog, width, height);
    const status = shibaStatusRect(width, height);
    const statusBox = status.centered ? status : { ...status, y: status.y - 72, height: 72 };
    expect(overlaps(body(scene.dog), statusBox)).toBe(false);
    if (scene.slogan) expect(overlaps(body(scene.dog), scene.slogan)).toBe(false);
  });

  it.each(SIZES)('only the ear tips may reach the wordmark at %ix%i', (width, height) => {
    const { dog, wordmark } = shibaSplashScene(width, height);
    expect(wordmark).not.toBeNull();
    expect(wordmark!.y).toBeGreaterThanOrEqual(46);
    expect(wordmark!.y + wordmark!.height).toBeLessThanOrEqual(
      dog.y + dog.height * (DOG_EARS_TOP + 0.071),
    );
  });

  it.each(SIZES)('login and recovery cards never cover the dog at %ix%i', (width, height) => {
    for (const { card } of [
      shibaLoginCard(width, height, shibaLoginReserve(true, 124)),
      shibaLoginCard(width, height, shibaLoginReserve(false, 124)),
      shibaSplashCard(width, height),
    ]) {
      const scene = shibaCardScene(width, height, card);
      expectWholeDog(scene.dog, width, height);
      expect(overlaps(body(scene.dog), card)).toBe(false);
      if (scene.slogan) expect(overlaps(scene.slogan, card)).toBe(false);
      expect(card.x).toBeGreaterThanOrEqual(0);
      expect(card.x + card.width).toBeLessThanOrEqual(width);
      expect(card.y + card.height).toBeLessThanOrEqual(height);
    }
  });
});
