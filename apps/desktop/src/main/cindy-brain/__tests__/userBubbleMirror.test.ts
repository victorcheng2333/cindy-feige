import { describe, expect, it, vi } from 'vitest';

const windows = vi.hoisted(() => ({ all: [] as unknown[] }));
vi.mock('electron', () => ({
  app: { on: vi.fn() },
  BrowserWindow: { getAllWindows: () => windows.all },
}));
vi.mock('../../windowFocusClassifier.js', () => ({
  isAppContentWindow: () => true,
}));

import { parseFollowUpBehaviorPreference, refreshUserBubble, watchUserBubble, withUserBubble } from '../userBubbleMirror.js';

describe('userBubbleMirror', () => {
  it('parses follow-up behavior safely with queue fallback', () => {
    expect(parseFollowUpBehaviorPreference('steer')).toBe('steer');
    expect(parseFollowUpBehaviorPreference('queue')).toBe('queue');
    expect(parseFollowUpBehaviorPreference(null)).toBe('queue');
    expect(parseFollowUpBehaviorPreference('invalid')).toBe('queue');
  });

  it('mirrors userBubble and followUpBehavior into ghost app-context', async () => {
    const win = {
      webContents: {
        executeJavaScript: vi.fn(async () => ['blue', 'steer']),
      },
    } as never;
    await refreshUserBubble(win);
    expect(withUserBubble({ ok: true, context: { locale: 'zh-CN' } })).toEqual({
      ok: true,
      context: { locale: 'zh-CN', userBubble: 'blue', followUpBehavior: 'steer' },
    });
  });

  it('reads a window that was already open, and keeps up without it losing focus', async () => {
    let stored = [null, 'queue'] as unknown[];
    const loads: (() => void)[] = [];
    const page = (loading: boolean) => ({
      isDestroyed: () => false,
      webContents: {
        isLoading: () => loading,
        once: vi.fn((_event: string, run: () => void) => loads.push(run)),
        executeJavaScript: vi.fn(async () => stored),
      },
    });
    const open = page(false), opening = page(true);
    windows.all = [open, opening];
    watchUserBubble();
    await vi.waitFor(() => expect(withUserBubble({ context: {} }).context).toMatchObject({ followUpBehavior: 'queue' }));
    expect(open.webContents.executeJavaScript).toHaveBeenCalled();
    expect(opening.webContents.executeJavaScript).not.toHaveBeenCalled();
    expect(loads).toHaveLength(1);

    stored = [null, 'steer'];
    vi.useFakeTimers({ now: Date.now() + 5000 });
    try {
      withUserBubble({ context: {} });
      await vi.advanceTimersByTimeAsync(0);
      expect(withUserBubble({ context: {} }).context).toMatchObject({ followUpBehavior: 'steer' });
    } finally {
      vi.useRealTimers();
    }
  });
});
