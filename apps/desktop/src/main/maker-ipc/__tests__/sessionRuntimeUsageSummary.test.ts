import { expect, it, describe } from 'vitest';
import type { CurrentDbClientSnapshot } from '../../localDb/client/current.js';
import { readSessionRuntimeUsageSummary } from '../sessionRuntimeUsageSummary.js';

function createMockSnapshot(
  sessionRow: Record<string, unknown> | null,
  messageRows: Array<Record<string, unknown>> = [],
  dailyRows: Array<Record<string, unknown>> = [],
): CurrentDbClientSnapshot {
  let call = 0;
  const makeQuery = () => {
    const idx = call++;
    const chain = {
      from: () => chain,
      where: () => (idx === 2 ? Promise.resolve(messageRows) : chain),
      limit: async () => (sessionRow ? [sessionRow] : []),
      groupBy: async () => dailyRows,
    };
    return chain;
  };
  return { client: { drizzle: { select: makeQuery } } } as unknown as CurrentDbClientSnapshot;
}

describe('readSessionRuntimeUsageSummary', () => {
  it('prefers live context snapshot and counts non-rewound user turns', async () => {
    const snapshot = createMockSnapshot(
      {
        totalTokenUsage: 980_000,
        totalCostCurrency: 'USD',
        totalCostAmount: 1.5,
        totalCostIsApproximate: false,
        contextTokens: 50_000,
        contextWindow: 1_048_576,
        contextWindowRuntime: null,
        pendingModelChoice: null,
      },
      [
        { sessionId: 's1', clientId: 'u1', role: 'user', createdAt: 1, rewindAt: null, agentMeta: null },
        { sessionId: 's1', clientId: 'u2', role: 'user', createdAt: 2, rewindAt: 10, agentMeta: null },
        { sessionId: 's1', clientId: 'u3', role: 'user', createdAt: 3, rewindAt: null, agentMeta: null },
      ],
    );
    const result = await readSessionRuntimeUsageSummary('s1', {
      getCurrentDbClientSnapshot: () => snapshot,
      getSession: () => ({
        getUsageSnapshot: () => ({ contextTokens: 86_142, contextWindow: 1_048_576 }),
      }),
    });
    expect(result).toMatchObject({
      scope: 'session-total',
      tokens: 980_000,
      contextTokens: 86_142,
      contextWindow: 1_048_576,
      userTurns: 2,
      costUSD: 1.5,
      recordedCosts: {
        actual: [{ amount: 1.5, currency: 'USD', approximate: false }],
        estimated: [],
        total: { amount: 1.5, currency: 'USD', approximate: false },
      },
    });
  });

  it('falls back to persisted context snapshot when session is idle and hides context during pending model switch', async () => {
    const idleSnapshot = createMockSnapshot({
      totalTokenUsage: 42_000,
      contextTokens: 12_345,
      contextWindow: 200_000,
      contextWindowRuntime: 400_000,
      pendingModelChoice: null,
    });
    const idle = await readSessionRuntimeUsageSummary('s1', {
      getCurrentDbClientSnapshot: () => idleSnapshot,
      getSession: () => null,
    });
    expect(idle).toMatchObject({
      tokens: 42_000,
      contextTokens: 12_345,
      contextWindow: 400_000,
      userTurns: 0,
    });

    const switchingSnapshot = createMockSnapshot({
      totalTokenUsage: 42_000,
      contextTokens: 12_345,
      contextWindow: 200_000,
      pendingModelChoice: '{"model":"claude-opus-5-6"}',
    });
    const switching = await readSessionRuntimeUsageSummary('s1', {
      getCurrentDbClientSnapshot: () => switchingSnapshot,
      getSession: () => null,
    });
    expect(switching?.contextTokens).toBeUndefined();
    expect(switching?.contextWindow).toBeUndefined();
  });
});
