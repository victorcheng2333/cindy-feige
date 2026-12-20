// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AntigravitySubscriptionUsageRead } from '../../../shared/antigravityQuota';
import {
  requestAntigravitySubscriptionRefresh,
  resetRemoteAntigravityUsageForTest,
  useAntigravitySubscriptionUsage,
} from '../useAntigravitySubscriptionUsage';

describe('useAntigravitySubscriptionUsage', () => {
  let listeners: Set<(payload: AntigravitySubscriptionUsageRead) => void>;
  let getAntigravitySubscription: ReturnType<typeof vi.fn>;
  let invoke: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    listeners = new Set();
    getAntigravitySubscription = vi.fn();
    invoke = vi.fn();
    resetRemoteAntigravityUsageForTest();
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        deviceLink: {
          invoke,
        },
        maker: {
          usage: {
            getAntigravitySubscription,
            onAntigravitySubscriptionChanged: (cb: (payload: AntigravitySubscriptionUsageRead) => void) => {
              listeners.add(cb);
              return () => {
                listeners.delete(cb);
              };
            },
          },
        },
      },
    });
  });

  afterEach(() => {
    cleanup();
    resetRemoteAntigravityUsageForTest();
    vi.clearAllMocks();
  });

  it('refreshes task-scoped antigravity quota when a subscription update broadcasts and cleans up on unmount', async () => {
    const first: AntigravitySubscriptionUsageRead = {
      providerId: 'antigravity',
      connected: true,
      status: 'ready',
      snapshot: {
        fetchedAtMs: 1_000,
        windows: [{ group: 'Gemini Models', minutes: 300, remaining: 90, resetsAtMs: 500_000 }],
      },
    };
    const second: AntigravitySubscriptionUsageRead = {
      providerId: 'antigravity',
      connected: true,
      status: 'ready',
      snapshot: {
        fetchedAtMs: 2_000,
        windows: [{ group: 'Gemini Models', minutes: 300, remaining: 84, resetsAtMs: 500_000 }],
      },
    };
    getAntigravitySubscription.mockResolvedValueOnce(first).mockResolvedValueOnce(second);

    const { result, unmount } = renderHook(() =>
      useAntigravitySubscriptionUsage(true, null, 'antigravity', 'session-live-1'),
    );

    await waitFor(() => {
      expect(result.current.snapshot?.windows[0]?.remaining).toBe(90);
    });
    const activeListeners = listeners.size;
    expect(activeListeners).toBeGreaterThanOrEqual(1);

    await act(async () => {
      for (const listener of listeners) listener(second);
    });

    await waitFor(() => {
      expect(result.current.snapshot?.windows[0]?.remaining).toBe(84);
    });

    const third: AntigravitySubscriptionUsageRead = {
      ...second,
      snapshot: {
        fetchedAtMs: 3_000,
        windows: [{ group: 'Gemini Models', minutes: 300, remaining: 100, resetsAtMs: 900_000 }],
      },
    };
    getAntigravitySubscription.mockResolvedValueOnce(third);
    await act(async () => {
      requestAntigravitySubscriptionRefresh(null, 'antigravity', 'session-live-1');
    });
    await waitFor(() => {
      expect(result.current.snapshot?.windows[0]?.remaining).toBe(100);
    });

    unmount();
    expect(listeners.size).toBe(activeListeners - 1);
  });

  it('queries remote task-scoped antigravity quota and returns bound account identity', async () => {
    const first: AntigravitySubscriptionUsageRead = {
      providerId: 'antigravity',
      connected: true,
      status: 'ready',
      identity: 'bigeifei@gmail.com',
      snapshot: {
        fetchedAtMs: 1_000,
        windows: [{ group: 'Gemini Models', minutes: 300, remaining: 99, resetsAtMs: 500_000 }],
      },
    };
    const refreshed: AntigravitySubscriptionUsageRead = {
      ...first,
      snapshot: {
        fetchedAtMs: 2_000,
        windows: [{ group: 'Gemini Models', minutes: 300, remaining: 95, resetsAtMs: 500_000 }],
      },
    };
    invoke.mockResolvedValueOnce(first).mockResolvedValueOnce(refreshed);

    const { result } = renderHook(() =>
      useAntigravitySubscriptionUsage(true, 'm5-pro', 'antigravity', 'session-remote-1'),
    );

    await waitFor(() => {
      expect(result.current.snapshot?.windows[0]?.remaining).toBe(99);
    });
    expect(result.current.identity).toBe('bigeifei@gmail.com');
    expect(invoke).toHaveBeenCalledWith(
      'm5-pro',
      'maker:usage:antigravity-subscription',
      ['antigravity', 'session-remote-1'],
    );
    expect(getAntigravitySubscription).not.toHaveBeenCalled();

    await act(async () => {
      requestAntigravitySubscriptionRefresh('m5-pro', 'antigravity', 'session-remote-1');
    });
    await waitFor(() => {
      expect(result.current.snapshot?.windows[0]?.remaining).toBe(95);
    });
  });

  it('falls back to legacy no-session remote query when an older peer rejects task-scoped args', async () => {
    const legacyReply: AntigravitySubscriptionUsageRead = {
      providerId: 'antigravity',
      connected: true,
      status: 'ready',
      snapshot: {
        fetchedAtMs: 3_000,
        windows: [{ group: 'Gemini Models', minutes: 300, remaining: 88, resetsAtMs: 500_000 }],
      },
    };
    invoke
      .mockRejectedValueOnce(new Error('[INVALID_PARAMS] agy quota takes an optional Agy account'))
      .mockResolvedValueOnce(legacyReply);

    const { result } = renderHook(() =>
      useAntigravitySubscriptionUsage(true, 'older-mac', 'antigravity', 'session-remote-legacy'),
    );

    await waitFor(() => {
      expect(result.current.snapshot?.windows[0]?.remaining).toBe(88);
    });
    expect(result.current.identity).toBeNull();
    expect(invoke).toHaveBeenNthCalledWith(
      1,
      'older-mac',
      'maker:usage:antigravity-subscription',
      ['antigravity', 'session-remote-legacy'],
    );
    expect(invoke).toHaveBeenNthCalledWith(
      2,
      'older-mac',
      'maker:usage:antigravity-subscription',
      [],
    );
  });
});
