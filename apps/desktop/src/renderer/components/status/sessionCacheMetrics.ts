import { useEffect, useMemo, useState } from 'react';
import { useChatDisplaySnapshot } from '@/components/chat/ChatDisplaySnapshotContext';
import { makerChatStore, type ChatMessage } from '@/lib/makerChatStore';
import { aggregateAssistantTurnUsageDetails } from '@/lib/userTurnUsage';

export interface SessionCacheStats {
  lastTurnHitRate: number | null;
  lastTurnCacheRead: number;
  lastTurnCacheCreate: number;
  sessionHitRate: number | null;
}

/** Computes latest-turn and cumulative session prompt cache hit rates from persisted turn usage details. */
export function computeSessionCacheStats(messages: readonly ChatMessage[]): SessionCacheStats | null {
  let latestDetails = null as ReturnType<typeof aggregateAssistantTurnUsageDetails>;
  let totalInput = 0;
  let totalRead = 0;
  let totalCreate = 0;
  let hasAny = false;

  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role !== 'assistant' || !msg.turnUsageDetails) continue;
    hasAny = true;
    if (!latestDetails) {
      latestDetails = aggregateAssistantTurnUsageDetails([...messages], msg.clientId) ?? msg.turnUsageDetails;
    }
    const d = msg.turnUsageDetails;
    totalInput += Math.max(0, d.inputTokens);
    totalRead += Math.max(0, d.cacheReadTokens);
    totalCreate += Math.max(0, d.cacheCreateTokens);
  }

  if (!hasAny || !latestDetails) return null;
  const sessionDenominator = totalInput + totalRead + totalCreate;
  const sessionHitRate = sessionDenominator > 0 ? totalRead / sessionDenominator : null;
  const lastTurnHitRate = latestDetails.cacheHitRate;
  if (lastTurnHitRate === null && sessionHitRate === null) return null;

  return {
    lastTurnHitRate,
    lastTurnCacheRead: Math.max(0, latestDetails.cacheReadTokens),
    lastTurnCacheCreate: Math.max(0, latestDetails.cacheCreateTokens),
    sessionHitRate,
  };
}

/** Subscribes to latest-turn and cumulative prompt cache hit metrics for the active session. */
export function useSessionCacheStats(sessionId: string | undefined): SessionCacheStats | null {
  const displaySnapshot = useChatDisplaySnapshot(sessionId);
  const snapshotStats = useMemo(
    () => (displaySnapshot ? computeSessionCacheStats(displaySnapshot.messages) : null),
    [displaySnapshot],
  );
  const [liveStats, setLiveStats] = useState<SessionCacheStats | null>(() => {
    if (!sessionId) return null;
    return computeSessionCacheStats(makerChatStore.getSnapshot(sessionId).messages);
  });

  useEffect(() => {
    if (displaySnapshot) return undefined;
    if (!sessionId) {
      setLiveStats(null);
      return undefined;
    }
    const update = () => {
      setLiveStats(computeSessionCacheStats(makerChatStore.getSnapshot(sessionId).messages));
    };
    update();
    return makerChatStore.subscribe(sessionId, update);
  }, [displaySnapshot, sessionId]);

  return displaySnapshot ? snapshotStats : liveStats;
}
