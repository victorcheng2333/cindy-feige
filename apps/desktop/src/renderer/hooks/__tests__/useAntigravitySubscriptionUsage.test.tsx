// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AntigravitySubscriptionUsageRead } from '../../../shared/antigravityQuota';
import {
  requestAntigravitySubscriptionRefresh,
  useAntigravitySubscriptionUsage,
} from '../useAntigravitySubscriptionUsage';

describe('useAntigravitySubscriptionUsage', () => {
  let listeners: Set<(payload: AntigravitySubscriptionUsageRead) => void>;
  let getAntigravitySubscription: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    listeners = new Set();
    getAntigravitySubscription = vi.fn();
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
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
});
