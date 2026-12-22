import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { on: vi.fn() },
}));
vi.mock('../../windowFocusClassifier.js', () => ({
  isAppContentWindow: () => true,
}));

import { parseFollowUpBehaviorPreference, refreshUserBubble, withUserBubble } from '../userBubbleMirror.js';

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
});
