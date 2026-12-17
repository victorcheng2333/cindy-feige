import { useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import type { Session } from '@/lib/ccAgent.types';
import { toast } from '@/lib/toast';
import { useMarkSessionsRead } from './useMarkSessionsRead';

type MarkAllReadTarget = Pick<Session, 'id' | 'deviceLinkDeviceId'>;

const MARK_READ_BATCH_SIZE = 500;

export function chunkMarkAllReadIds(ids: readonly string[], size = MARK_READ_BATCH_SIZE): string[][] {
  const chunks: string[][] = [];
  for (let index = 0; index < ids.length; index += size) chunks.push(ids.slice(index, index + size));
  return chunks;
}

export function groupMarkAllReadTargetsByDevice(
  sessions: readonly MarkAllReadTarget[],
): Map<string | undefined, string[]> {
  const groups = new Map<string | undefined, string[]>();
  const seen = new Set<string>();
  for (const session of sessions) {
    const deviceId = session.deviceLinkDeviceId || undefined;
    const rowKey = `${deviceId ?? ''}:${session.id}`;
    if (seen.has(rowKey)) continue;
    seen.add(rowKey);
    const ids = groups.get(deviceId);
    if (ids) ids.push(session.id);
    else groups.set(deviceId, [session.id]);
  }
  return groups;
}

export function useMarkAllTasksRead() {
  const { t } = useTranslation();
  const markSessionsRead = useMarkSessionsRead();
  const inFlightRef = useRef(false);
  return useCallback(
    async (sessions: readonly MarkAllReadTarget[]) => {
      if (inFlightRef.current) return;
      const groups = groupMarkAllReadTargetsByDevice(sessions);
      if (groups.size === 0) return;
      inFlightRef.current = true;
      try {
        const results = await Promise.allSettled(
          [...groups].map(async ([deviceId, ids]) => {
            let succeeded = true;
            for (const chunk of chunkMarkAllReadIds(ids)) {
              if (!(await markSessionsRead(chunk, deviceId, { announce: false, silent: true }))) {
                succeeded = false;
              }
            }
            return succeeded;
          }),
        );
        const failedDevices = results.filter(
          (result) => result.status === 'rejected' || result.value === false,
        ).length;
        const total = [...groups.values()].reduce((sum, ids) => sum + ids.length, 0);
        if (failedDevices === 0) {
          toast.success(t('ccAgent.sidebar.markAllTasksRead.done', { count: total }));
        } else {
          toast.error(t('ccAgent.sidebar.markAllTasksRead.failed', { count: failedDevices }));
        }
      } finally {
        inFlightRef.current = false;
      }
    },
    [markSessionsRead, t],
  );
}
