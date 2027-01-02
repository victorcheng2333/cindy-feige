import { describe, expect, it, vi } from 'vitest';

import type { ModelPriceQuote } from '../../../shared/regionalMoney';
import {
  formatModelPricePair,
  modelPriceDiscountLabelValues,
  modelPriceDetailRows,
  modelPricePresentation,
} from '../modelPriceFormat';

function quote(overrides: Partial<ModelPriceQuote> = {}): ModelPriceQuote {
  return {
    providerId: 'xd',
    modelId: 'claude-sonnet-4',
    currency: 'CNY',
    source: 'gateway',
    approximate: false,
    inputPerMtok: 3,
    outputPerMtok: 15,
    ...overrides,
  };
}

describe('modelPriceFormat', () => {
  it('formats gateway CNY input/output as a compact pair', () => {
    expect(formatModelPricePair(quote())).toBe('¥3 / ¥15');
  });

  it('renders approximate quotes without an approximate marker', () => {
    expect(
      formatModelPricePair(
        quote({
          source: 'subscription-reference',
          approximate: true,
          inputPerMtok: 20.1,
          outputPerMtok: 100.5,
        }),
      ),
    ).toBe('¥20.1 / ¥100.5');
  });

  it('includes configured cache prices in details', () => {
    expect(
      modelPriceDetailRows(quote({ cacheReadPerMtok: 0.3, cacheCreatePerMtok: 3.75 })),
    ).toEqual([
      { kind: 'input', value: '¥3' },
      { kind: 'output', value: '¥15' },
      { kind: 'cacheRead', value: '¥0.3' },
      { kind: 'cacheCreate', value: '¥3.75' },
    ]);
  });

  it('uses the effective price while retaining the original for a 50% discount', () => {
    const original = quote({ inputPerMtok: 12, outputPerMtok: 36 });
    expect(modelPricePresentation(original, { input: 6, output: 18 })).toEqual({
      kind: 'priced',
      current: quote({ inputPerMtok: 6, outputPerMtok: 18 }),
      original,
      discount: 0.5,
    });
    expect(modelPriceDiscountLabelValues(0.5)).toEqual({
      percent: '50',
      rate: '5',
    });
    expect(modelPriceDiscountLabelValues(0.2)).toEqual({
      percent: '20',
      rate: '8',
    });
    expect(
      modelPriceDetailRows(
        quote({ inputPerMtok: 6, outputPerMtok: 18, cacheReadPerMtok: 0.3 }),
        original,
      ),
    ).toEqual([
      { kind: 'input', value: '¥6', originalValue: '¥12' },
      { kind: 'output', value: '¥18', originalValue: '¥36' },
      { kind: 'cacheRead', value: '¥0.3' },
    ]);
  });

  it('uses the effective Gateway price across Qwen cache dimensions', () => {
    const standard = quote({
      modelId: 'qwen/qwen3.7-max',
      inputPerMtok: 12,
      outputPerMtok: 36,
      cacheReadPerMtok: 2.4,
      cacheCreatePerMtok: 15,
    });
    const presentation = modelPricePresentation(standard, {
      input: 6,
      output: 18,
      cacheRead: 1.2,
      cacheWrite: 7.5,
    });

    expect(presentation).toEqual({
      kind: 'priced',
      current: quote({
        modelId: 'qwen/qwen3.7-max',
        inputPerMtok: 6,
        outputPerMtok: 18,
        cacheReadPerMtok: 1.2,
        cacheCreatePerMtok: 7.5,
      }),
      original: standard,
      discount: 0.5,
    });
    expect(
      presentation?.kind === 'priced'
        ? modelPriceDetailRows(presentation.current, presentation.original)
        : [],
    ).toEqual([
      { kind: 'input', value: '¥6', originalValue: '¥12' },
      { kind: 'output', value: '¥18', originalValue: '¥36' },
      { kind: 'cacheRead', value: '¥1.2', originalValue: '¥2.4' },
      { kind: 'cacheCreate', value: '¥7.5', originalValue: '¥15' },
    ]);
  });

  it('falls back to the standard price when a cache dimension cannot confirm the effective price', () => {
    const standard = quote({
      inputPerMtok: 12,
      outputPerMtok: 36,
      cacheReadPerMtok: 2.4,
      cacheCreatePerMtok: 15,
    });

    expect(
      modelPricePresentation(standard, {
        input: 6,
        output: 18,
        cacheRead: 1.2,
      }),
    ).toEqual({ kind: 'priced', current: standard });
    expect(
      modelPricePresentation(standard, {
        input: 6,
        output: 18,
        cacheRead: 2.4,
        cacheWrite: 7.5,
      }),
    ).toEqual({ kind: 'priced', current: standard });
  });

  it('marks only an explicit double-zero model price with a confirmed missing quote as free', () => {
    expect(modelPricePresentation(null, { input: 0, output: 0 })).toEqual({
      kind: 'free',
    });
    expect(modelPricePresentation(undefined, { input: 0, output: 0 })).toBeNull();
  });

  it('keeps double-zero effective prices as a 100% discount when the quote is nonzero', () => {
    const original = quote({ inputPerMtok: 12, outputPerMtok: 36 });
    expect(modelPricePresentation(original, { input: 0, output: 0 })).toEqual({
      kind: 'priced',
      current: quote({ inputPerMtok: 0, outputPerMtok: 0 }),
      original,
      discount: 1,
    });
  });

  it('preserves the standard price when there is no discount', () => {
    const standard = quote({ inputPerMtok: 12, outputPerMtok: 36 });
    expect(modelPricePresentation(standard, { input: 12, output: 36 })).toEqual({
      kind: 'priced',
      current: standard,
    });
  });

  it('ignores sub-threshold floating-point price noise', () => {
    const standard = quote({ inputPerMtok: 12, outputPerMtok: 36 });
    expect(
      modelPricePresentation(standard, {
        input: 12 * (1 - 1e-12),
        output: 36 * (1 - 1e-12),
      }),
    ).toEqual({
      kind: 'priced',
      current: standard,
    });
  });

  it('keeps missing or inconsistent display costs on the existing fallback path', () => {
    const standard = quote({ inputPerMtok: 12, outputPerMtok: 36 });
    expect(modelPricePresentation(standard, { input: 6 })).toEqual({
      kind: 'priced',
      current: standard,
    });
    expect(modelPricePresentation(undefined, { input: 0 })).toBeNull();
    expect(modelPricePresentation(standard, { input: 6, output: 30 })).toEqual({
      kind: 'priced',
      current: standard,
    });
  });

  it('marks explicit zero-cost reference quotes without effectiveCost as free while preserving user overrides', () => {
    const freeReference = quote({
      providerId: 'iflytek-maas',
      modelId: 'spark-x2.6-4b',
      source: 'provider-reference',
      inputPerMtok: 0,
      outputPerMtok: 0,
    });
    expect(modelPricePresentation(freeReference, undefined)).toEqual({ kind: 'free' });
    expect(
      modelPricePresentation({ ...freeReference, cacheReadPerMtok: 0 }, undefined),
    ).toEqual({ kind: 'free' });
    expect(
      modelPricePresentation({ ...freeReference, cacheReadPerMtok: 0.1 }, undefined),
    ).toEqual({
      kind: 'priced',
      current: { ...freeReference, cacheReadPerMtok: 0.1 },
    });
    expect(
      modelPricePresentation({ ...freeReference, cacheCreate1hPerMtok: 0.5 }, undefined),
    ).toEqual({
      kind: 'priced',
      current: { ...freeReference, cacheCreate1hPerMtok: 0.5 },
    });
    const tieredPaidQuote = {
      ...freeReference,
      inputTokenPriceBands: [{ minInputTokens: 128001, inputPerMtok: 1, outputPerMtok: 2 }],
    };
    expect(modelPricePresentation(tieredPaidQuote, undefined)).toEqual({
      kind: 'priced',
      current: tieredPaidQuote,
    });
    expect(
      modelPricePresentation(
        {
          ...freeReference,
          inputTokenPriceBands: [{ minInputTokens: 128001, inputPerMtok: 0, outputPerMtok: 0 }],
        },
        undefined,
      ),
    ).toEqual({ kind: 'free' });

    const userOverrideZero = quote({
      providerId: 'iflytek-maas',
      modelId: 'spark-x2.6-4b',
      source: 'user-override',
      inputPerMtok: 0,
      outputPerMtok: 0,
    });
    expect(modelPricePresentation(userOverrideZero, undefined)).toEqual({
      kind: 'priced',
      current: userOverrideZero,
    });
  });
});

import { saveMoneyDisplayPreferences } from '../moneyDisplayPreferences';
import { formatTurnCostMoney } from '../usageFormat';
import { normalizeMoneyDisplay } from '@cindy/maker-shared/money-display';

it('converts historical costs and quotes with the selected rate, then restores original units', () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  const money = { amount: 9.11, currency: 'CNY' as const, kind: 'actual-cost' as const, approximate: false };
  try {
    saveMoneyDisplayPreferences({ currency: 'USD', usdToCny: 6.7 });
    expect(formatTurnCostMoney(money)).toBe('≈ $1.36');
    expect(formatModelPricePair(quote({ inputPerMtok: 6.7, outputPerMtok: 13.4 }))).toBe('≈ $1 / ≈ $2');
    expect(money.amount).toBe(9.11);
    expect(money.currency).toBe('CNY');
    saveMoneyDisplayPreferences({ currency: 'USD', usdToCny: 7 });
    expect(formatTurnCostMoney(money)).toBe('≈ $1.30');
    saveMoneyDisplayPreferences({ currency: 'CNY', usdToCny: 7 });
    expect(formatTurnCostMoney({ ...money, amount: 1, currency: 'USD' })).toBe('≈ ¥7.00');
    saveMoneyDisplayPreferences({ currency: 'original', usdToCny: 6.7 });
    expect(formatTurnCostMoney(money)).toBe('¥9.11');
    expect(storage.size).toBe(0);
  } finally {
    saveMoneyDisplayPreferences({ currency: 'original', usdToCny: 6.7 });
    vi.unstubAllGlobals();
  }
});

it.each([0, -1, Infinity, NaN])('recovers a valid display rate from invalid persisted input %s', usdToCny => {
  expect(normalizeMoneyDisplay({ currency: 'USD', usdToCny })).toEqual({ currency: 'USD', usdToCny: 6.7 });
});
