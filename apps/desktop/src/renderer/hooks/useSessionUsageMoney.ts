import { useMemo } from 'react';

import type { RegionalMoney } from '../../shared/regionalMoney';
import { sessionUsageMoneyFromAmounts, type SessionUsageMoney } from '../../shared/sessionUsageMoney';
import { useSessionEstimatedAmounts } from './useSessionEstimatedValue';
import { useSessionSpend } from './useSessionSpend';

export { combineSessionUsageMoney, type SessionUsageMoney } from '../../shared/sessionUsageMoney';

export function useSessionUsageMoney(
  sessionId: string | undefined,
  initialMoney: RegionalMoney | null | undefined,
  initialCostUsd: number | null | undefined,
  initialUsdApproximate = false,
): SessionUsageMoney {
  const actualAmounts = useSessionSpend(sessionId, initialMoney, initialCostUsd, initialUsdApproximate);
  const estimates = useSessionEstimatedAmounts(sessionId, Boolean(sessionId));
  return useMemo(() => sessionUsageMoneyFromAmounts(actualAmounts, estimates), [actualAmounts, estimates]);
}
