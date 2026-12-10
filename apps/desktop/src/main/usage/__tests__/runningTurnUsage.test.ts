import { afterEach, describe, expect, it } from 'vitest';
import type { ModelPriceQuote } from '../../../shared/regionalMoney.js';
import {
  forgetRunningTurnUsage,
  observeRunningTurnUsage,
  runningTurnCostRows,
  runningTurnTokens,
} from '../runningTurnUsage.js';

const SESSION = 'session-running-turn';

function metering(epoch: string, models: Array<[string, number, number, number, number]>) {
  return {
    epoch,
    models: models.map(([model, inputTokens, outputTokens, cacheReadTokens, cacheCreateTokens]) => ({
      model, inputTokens, outputTokens, cacheReadTokens, cacheCreateTokens,
    })),
  };
}

const status = (isRunning: boolean, requestUsage?: unknown) =>
  observeRunningTurnUsage(SESSION, { type: 'status', data: { isRunning, ...(requestUsage ? { requestUsage } : {}) } }, false);
const done = (requestUsage?: unknown) =>
  observeRunningTurnUsage(SESSION, { type: 'done', data: requestUsage ? { requestUsage } : {} }, false);

const quote = (source: ModelPriceQuote['source']): ModelPriceQuote => ({
  providerId: 'anthropic',
  modelId: 'claude-opus-5-5',
  currency: 'USD',
  source,
  approximate: false,
  inputPerMtok: 5,
  outputPerMtok: 25,
  cacheReadPerMtok: 0.5,
  cacheCreatePerMtok: 6.25,
});

afterEach(() => forgetRunningTurnUsage(SESSION));

describe('running turn usage', () => {
  it('counts only what the current turn used since the previous turn finished', () => {
    done(metering('e1', [['opus', 100, 50, 1000, 200]]));
    expect(runningTurnTokens(SESSION)).toBeNull();
    status(true, metering('e1', [['opus', 100, 50, 1000, 200]]));
    status(true, metering('e1', [['opus', 130, 250, 61_000, 4_200], ['haiku', 10, 20, 0, 0]]));
    expect(runningTurnTokens(SESSION)).toEqual([
      { model: 'opus', inputTokens: 30, outputTokens: 200, cacheReadTokens: 60_000, cacheCreateTokens: 4_000 },
      { model: 'haiku', inputTokens: 10, outputTokens: 20, cacheReadTokens: 0, cacheCreateTokens: 0 },
    ]);
  });

  it('starts from the first running status when the previous turn was never observed', () => {
    status(true, metering('e1', [['opus', 500, 500, 500, 500]]));
    status(true, metering('e1', [['opus', 510, 600, 900, 500]]));
    expect(runningTurnTokens(SESSION)).toEqual([
      { model: 'opus', inputTokens: 10, outputTokens: 100, cacheReadTokens: 400, cacheCreateTokens: 0 },
    ]);
  });

  it('keeps the turn usage across a paused status and a metering restart', () => {
    done(metering('e1', [['opus', 0, 0, 0, 0]]));
    status(true, metering('e1', [['opus', 10, 10, 10, 10]]));
    status(false);
    expect(runningTurnTokens(SESSION)).toBeNull();
    status(true, metering('e1', [['opus', 20, 20, 20, 20]]));
    status(true, metering('e2', [['opus', 5, 5, 5, 5]]));
    expect(runningTurnTokens(SESSION)).toEqual([
      { model: 'opus', inputTokens: 25, outputTokens: 25, cacheReadTokens: 25, cacheCreateTokens: 25 },
    ]);
  });

  it('stops estimating once the turn finishes or fails', () => {
    status(true, metering('e1', [['opus', 0, 0, 0, 0]]));
    status(true, metering('e1', [['opus', 10, 10, 0, 0]]));
    done(metering('e1', [['opus', 12, 12, 0, 0]]));
    expect(runningTurnTokens(SESSION)).toBeNull();
    status(true, metering('e1', [['opus', 12, 12, 0, 0]]));
    status(true, metering('e1', [['opus', 20, 20, 0, 0]]));
    expect(runningTurnTokens(SESSION)).toEqual([
      { model: 'opus', inputTokens: 8, outputTokens: 8, cacheReadTokens: 0, cacheCreateTokens: 0 },
    ]);
    observeRunningTurnUsage(SESSION, { type: 'error', data: {} }, true);
    expect(runningTurnTokens(SESSION)).toBeNull();
  });

  it('prices each model as an approximate in-progress row with its billing source', () => {
    const tokens = [
      { model: 'opus', inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 0, cacheCreateTokens: 0 },
      { model: 'unpriced', inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheCreateTokens: 0 },
    ];
    const rows = runningTurnCostRows(tokens, (model) => (model === 'opus' ? quote('subscription-reference') : undefined), {});
    expect(rows).toEqual([{
      billingSource: 'subscription',
      model: 'opus',
      category: 'conversation',
      inProgress: true,
      money: { amount: 30, currency: 'USD', approximate: true, kind: 'value-estimate' },
    }]);
    const settled = runningTurnCostRows(tokens.slice(0, 1), () => quote('subscription-reference'), {
      providerId: 'anthropic', providerName: 'Claude-Silicon', billingSource: 'subscription',
    });
    expect(settled[0]).toMatchObject({ providerId: 'anthropic', providerName: 'Claude-Silicon', billingSource: 'subscription' });
  });
});
