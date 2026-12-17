// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const markSessionsRead = vi.fn();
const toastSuccess = vi.fn();
const toastError = vi.fn();

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) => `${key}:${options?.count ?? ''}`,
  }),
}));
vi.mock('@/lib/toast', () => ({
  toast: { success: (...args: unknown[]) => toastSuccess(...args), error: (...args: unknown[]) => toastError(...args) },
}));
vi.mock('../useMarkSessionsRead', () => ({
  useMarkSessionsRead: () => markSessionsRead,
}));

import {
  chunkMarkAllReadIds,
  groupMarkAllReadTargetsByDevice,
  useMarkAllTasksRead,
} from '../useMarkAllTasksRead';

describe('groupMarkAllReadTargetsByDevice', () => {
  it('groups local and remote tasks by computer and drops duplicate rows', () => {
    const groups = groupMarkAllReadTargetsByDevice([
      { id: 'a', deviceLinkDeviceId: undefined },
      { id: 'b', deviceLinkDeviceId: 'mac-2' },
      { id: 'a', deviceLinkDeviceId: undefined },
      { id: 'a', deviceLinkDeviceId: 'mac-2' },
      { id: 'c' },
    ]);
    expect([...groups]).toEqual([
      [undefined, ['a', 'c']],
      ['mac-2', ['b', 'a']],
    ]);
  });

  it('splits large batches to stay within the per-call limit', () => {
    const ids = Array.from({ length: 1201 }, (_, index) => `s${index}`);
    expect(chunkMarkAllReadIds(ids).map((chunk) => chunk.length)).toEqual([500, 500, 201]);
  });
});

describe('useMarkAllTasksRead', () => {
  beforeEach(() => {
    markSessionsRead.mockReset();
    toastSuccess.mockReset();
    toastError.mockReset();
  });

  it('marks every computer silently and shows one summary toast', async () => {
    markSessionsRead.mockResolvedValue(true);
    const { result } = renderHook(() => useMarkAllTasksRead());
    await act(() => result.current([
      { id: 'a', deviceLinkDeviceId: undefined },
      { id: 'b', deviceLinkDeviceId: 'mac-2' },
      { id: 'c', deviceLinkDeviceId: 'mac-2' },
    ]));
    expect(markSessionsRead).toHaveBeenCalledWith(['a'], undefined, { announce: false, silent: true });
    expect(markSessionsRead).toHaveBeenCalledWith(['b', 'c'], 'mac-2', { announce: false, silent: true });
    expect(toastSuccess).toHaveBeenCalledTimes(1);
    expect(toastSuccess).toHaveBeenCalledWith('ccAgent.sidebar.markAllTasksRead.done:3');
    expect(toastError).not.toHaveBeenCalled();
  });

  it('reports the computers that failed instead of claiming success', async () => {
    markSessionsRead.mockImplementation(async (_ids: string[], deviceId?: string) => {
      if (deviceId === 'offline-mac') throw new Error('offline');
      return deviceId !== 'flaky-mac';
    });
    const { result } = renderHook(() => useMarkAllTasksRead());
    await act(() => result.current([
      { id: 'a', deviceLinkDeviceId: undefined },
      { id: 'b', deviceLinkDeviceId: 'offline-mac' },
      { id: 'c', deviceLinkDeviceId: 'flaky-mac' },
    ]));
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith('ccAgent.sidebar.markAllTasksRead.failed:2');
  });

  it('does nothing when no task is unread', async () => {
    const { result } = renderHook(() => useMarkAllTasksRead());
    await act(() => result.current([]));
    expect(markSessionsRead).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
  });
});
