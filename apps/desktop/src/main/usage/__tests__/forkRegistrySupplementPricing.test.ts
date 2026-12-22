import { expect, it } from 'vitest';

import { getClaudeSubscriptionValuePrice, getReferenceModelPricing } from '../referenceModelPricingCore.js';

it.each([
  ['claude-opus-5-6', 4, 20, 0.2, 5, 8],
  ['claude-sonnet-5-6', 2, 10, 0.1, 2.5, 4],
])('values %s subscription usage, and keeps the 1h cache tier under a manual price', (modelId, input, output, read, write, write1h) => {
  const at = '2026-12-22';
  const price = {
    currency: 'USD', inputPerMtok: input, outputPerMtok: output,
    cacheReadPerMtok: read, cacheCreatePerMtok: write, cacheCreate1hPerMtok: write1h,
  };
  expect(getClaudeSubscriptionValuePrice(modelId, getReferenceModelPricing({ at, overrides: {} }), at, {})).toMatchObject(price);
  const overrides = {
    [JSON.stringify(['anthropic', 'claude-code', modelId])]: {
      providerId: 'anthropic', agent: 'claude-code' as const, modelId, baseReference: null, updatedAt: '',
      values: { currency: 'USD' as const, inputPerMtok: input, outputPerMtok: output, cacheReadPerMtok: read, cacheCreatePerMtok: write },
    },
  };
  expect(getClaudeSubscriptionValuePrice(modelId, getReferenceModelPricing({ at, overrides }), at, overrides))
    .toMatchObject({ ...price, source: 'user-override' });
});
