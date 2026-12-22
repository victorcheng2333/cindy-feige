import type { ModelRegistry } from './modelAccessBean.js';

const PRICING_SOURCE = {
  kind: 'provider-official' as const,
  url: 'https://platform.claude.com/docs/en/about-claude/pricing',
  verifiedAt: '2026-12-22',
};

const SUPPLEMENTS = [
  {
    predecessor: 'claude-opus-5-5',
    modelId: 'claude-opus-5-6',
    name: 'Opus 5.6',
    price: { inputPerMtok: 4, outputPerMtok: 20, cacheReadPerMtok: 0.2, cacheWritePerMtok: 5, cacheWrite1hPerMtok: 8 },
  },
  {
    predecessor: 'claude-sonnet-5-5',
    modelId: 'claude-sonnet-5-6',
    name: 'Sonnet 5.6',
    price: { inputPerMtok: 2, outputPerMtok: 10, cacheReadPerMtok: 0.1, cacheWritePerMtok: 2.5, cacheWrite1hPerMtok: 4 },
  },
];

function insertBefore<T extends { id: string }>(entries: T[], predecessorId: string, entry: T): T[] {
  const index = entries.findIndex((candidate) => candidate.id === predecessorId);
  return [...entries.slice(0, index), entry, ...entries.slice(index)];
}

export function withForkRegistrySupplement(registry: ModelRegistry): ModelRegistry {
  let result = registry;
  for (const { predecessor, modelId, name, price } of SUPPLEMENTS) {
    const id = `anthropic/${modelId}`;
    const predecessorId = `anthropic/${predecessor}`;
    const known = result.models.some((entry) => entry.id === id ||
      entry.routes.some((route) => route.providerId === 'anthropic' && route.modelId === modelId)) ||
      result.baseModels?.some((entry) => entry.id === id || entry.aliases?.includes(modelId));
    const model = result.models.find((entry) => entry.id === predecessorId);
    const base = result.baseModels?.find((entry) => entry.id === predecessorId);
    if (known || !model || !base || !result.baseModels) continue;
    result = {
      ...result,
      models: insertBefore(result.models, predecessorId, {
        ...model,
        id,
        name,
        modelRef: id,
        routes: model.routes
          .filter((route) => route.providerId === 'anthropic' && route.modelId === predecessor)
          .map((route) => ({ ...route, modelId })),
      }),
      baseModels: insertBefore(result.baseModels, predecessorId, {
        ...base,
        id,
        aliases: [modelId],
        defaults: { ...base.defaults, name },
        referencePriceGroups: [{
          id: 'global',
          prices: [{ currency: 'USD', variant: 'standard', ...price, effectiveFrom: '2026-12-22', source: PRICING_SOURCE }],
        }],
      }),
    };
  }
  return result;
}
