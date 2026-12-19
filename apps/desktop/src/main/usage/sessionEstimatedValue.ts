import { addCompatibleRegionalMoney } from '../../shared/regionalMoney.js';
import { turnEstimateAmounts } from '../../shared/turnEstimateAmounts.js';
import { createAntigravityValueEstimator, estimateHistoricalAntigravityMessage } from './antigravitySubscriptionValue.js';

export function createSessionTurnEstimator() {
  const estimateAntigravity = createAntigravityValueEstimator();
  return (meta: Parameters<typeof turnEstimateAmounts>[0], createdAt?: number) => {
    const amounts = turnEstimateAmounts(meta);
    if (amounts.length) return amounts;
    const usage = estimateHistoricalAntigravityMessage(meta, createdAt, estimateAntigravity);
    if (!usage) return [];
    const estimate = addCompatibleRegionalMoney(
      (usage.perModelCost ?? []).filter(item => item.money.kind === 'value-estimate').map(item => item.money),
    );
    return estimate?.amount ? [estimate] : [];
  };
}
