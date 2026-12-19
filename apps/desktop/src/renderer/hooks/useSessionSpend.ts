import { useEffect, useState } from 'react';
import { isDataOwnerPushCurrent } from '@/contexts/dataOwnerGeneration';
import { getSessionFor } from '@/lib/makerTransport';
import type { RegionalMoney } from '../../shared/regionalMoney';
import { sessionAmounts } from '../../shared/sessionUsageMoney';

export function useSessionSpend(
  sessionId: string | undefined,
  initialMoney: RegionalMoney | null | undefined,
  initialCostUsd: number | null | undefined,
  initialUsdApproximate = false,
): RegionalMoney[] {
  const initial = sessionAmounts(initialMoney, initialCostUsd, initialUsdApproximate);
  const [money, setMoney] = useState(initial);

  useEffect(() => {
    setMoney(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 初值不拥有同一 session 的后续更新
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId) return undefined;
    let cancelled = false;
    let receivedCurrentEvent = false;
    const applyMoney = (
      totalMoney: unknown,
      totalCostUsd: number | null | undefined,
      usdApproximate?: boolean,
    ): void => {
      if (cancelled) return;
      setMoney(sessionAmounts(totalMoney, totalCostUsd, usdApproximate));
    };
    const unsubscribe = window.electronAPI.onUsageSessionSpendChanged((res, ownerStamp) => {
      if (!isDataOwnerPushCurrent(ownerStamp)) return;
      if (res.sessionId === sessionId) {
        receivedCurrentEvent = true;
        applyMoney(res.totalMoney, res.totalCostUsd, res.totalCostUsdIsApproximate);
      }
    });
    void getSessionFor(sessionId)
      .then((session) => {
        if (!receivedCurrentEvent) {
          applyMoney(session.totalMoney, session.totalCostUsd, session.totalCostUsdIsApproximate);
        }
      })
      .catch(() => {
      });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [sessionId]);

  return money;
}
