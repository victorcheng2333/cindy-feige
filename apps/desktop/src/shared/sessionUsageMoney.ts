import {
  addCompatibleRegionalMoney,
  DEFAULT_USAGE_CURRENCY,
  legacyUsdMoney,
  normalizeRegionalMoney,
  type RegionalMoney,
} from './regionalMoney.js';

export function sessionAmounts(totalMoney: unknown, totalCostUsd: number | null | undefined, usdApproximate = false): RegionalMoney[] {
  const current = normalizeRegionalMoney(totalMoney);
  const usd = typeof totalCostUsd === 'number' && totalCostUsd > 0 ? { ...legacyUsdMoney(totalCostUsd), approximate: usdApproximate } : null;
  if (!current?.amount) return usd ? [usd] : [];
  return current.currency === 'CNY' && usd ? [current, usd] : [current];
}

export interface SessionUsageMoney {
  actualMoney: RegionalMoney | null;
  estimatedValueMoney: RegionalMoney | null;
  totalMoney: RegionalMoney | null;
  actualAmounts?: RegionalMoney[];
  estimatedAmounts?: RegionalMoney[];
}

export function combineSessionUsageMoney(
  actualMoney: RegionalMoney | null,
  estimatedValueMoney: RegionalMoney | null,
): SessionUsageMoney {
  const legacyCurrency = actualMoney?.currency ?? DEFAULT_USAGE_CURRENCY;
  const displayedEstimate =
    estimatedValueMoney?.estimateReasons?.includes('legacy-usd') &&
    estimatedValueMoney.currency !== legacyCurrency
      ? null
      : estimatedValueMoney;
  const values = [actualMoney, displayedEstimate].filter((money): money is RegionalMoney =>
    Boolean(money && money.amount > 0),
  );
  const currency = values[0]?.currency;
  return {
    actualMoney,
    estimatedValueMoney: displayedEstimate,
    totalMoney:
      currency && values.every((money) => money.currency === currency)
        ? addCompatibleRegionalMoney(values, currency)
        : null,
  };
}

export function sessionUsageMoneyFromAmounts(actualAmounts: RegionalMoney[], estimates: RegionalMoney[]) {
  const actual = actualAmounts[0] ?? null;
  const estimatedAmounts = estimates.filter(money => combineSessionUsageMoney(actual, money).estimatedValueMoney);
  const result = combineSessionUsageMoney(actual, estimatedAmounts[0] ?? null);
  return {
    ...result,
    actualAmounts,
    estimatedAmounts,
    totalMoney: actualAmounts.length > 1 || estimatedAmounts.length > 1 ? null : result.totalMoney,
  };
}
