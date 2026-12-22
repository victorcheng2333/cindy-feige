import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { BUNDLED_CATALOG, parseCatalog } from '../catalog.js';
import { withForkRegistrySupplement } from '../forkRegistrySupplement.js';
import type { ModelRegistry } from '../modelAccessBean.js';
import { compareModelRegistryRevisions, resolveModelReferencePrice } from '../modelRegistry.js';

const at = '2026-12-22';
const registryFile = readFileSync(new URL('../../catalog/model-registry.json', import.meta.url), 'utf8');
const published = () => JSON.parse(registryFile) as ModelRegistry;
const publishedCatalog = (modelRegistry: ModelRegistry) =>
  parseCatalog(JSON.stringify({ ...BUNDLED_CATALOG, modelRegistry }));

const expected = [
  ['claude-opus-5-6', { inputPerMtok: 4, outputPerMtok: 20, cacheReadPerMtok: 0.2, cacheWritePerMtok: 5, cacheWrite1hPerMtok: 8 }],
  ['claude-sonnet-5-6', { inputPerMtok: 2, outputPerMtok: 10, cacheReadPerMtok: 0.1, cacheWritePerMtok: 2.5, cacheWrite1hPerMtok: 4 }],
] as const;

describe('fork registry supplement', () => {
  it.each(expected)('prices %s in the bundled catalog and in a newer server catalog without it', (modelId, price) => {
    const newer = { ...published(), updatedAt: '2027-01-01T00:00:00.000Z' };
    for (const catalog of [BUNDLED_CATALOG, publishedCatalog(newer)]) {
      expect(resolveModelReferencePrice(catalog.modelRegistry, 'anthropic', modelId, { at, officialOnly: true })?.price)
        .toMatchObject({ currency: 'USD', variant: 'standard', ...price });
    }
  });

  it('yields to an official entry', () => {
    const official = withForkRegistrySupplement(published());
    const price = official.baseModels!.find((entry) => entry.id === 'anthropic/claude-opus-5-6')!
      .referencePriceGroups![0]!.prices[0]!;
    price.inputPerMtok = 3;
    expect(withForkRegistrySupplement(official)).toBe(official);
    expect(resolveModelReferencePrice(publishedCatalog(official).modelRegistry, 'anthropic', 'claude-opus-5-6', { at })?.price.inputPerMtok).toBe(3);
  });

  it('keeps the same server revision equal to itself after a cached round trip', () => {
    const first = publishedCatalog(published());
    const cached = parseCatalog(JSON.stringify(first));
    expect(compareModelRegistryRevisions(publishedCatalog(published()).modelRegistry!, cached.modelRegistry!)).toBe('same');
  });
});
