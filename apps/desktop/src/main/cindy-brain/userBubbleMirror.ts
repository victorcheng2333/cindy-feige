import { app, BrowserWindow } from 'electron';

import { parseUserBubblePreference, type UserBubblePreference } from '@cindy/maker-shared';

import { isAppContentWindow } from '../windowFocusClassifier.js';

const STORAGE_KEY = 'appearance.userBubbleColor';
const FOLLOW_UP_STORAGE_KEY = 'chat.followUpBehavior';
export type FollowUpBehaviorPreference = 'queue' | 'steer';

let current: UserBubblePreference = 'default';
let currentFollowUpBehavior: FollowUpBehaviorPreference = 'queue';
let watching = false;

export function parseFollowUpBehaviorPreference(raw: unknown): FollowUpBehaviorPreference {
  return raw === 'steer' ? 'steer' : 'queue';
}

const REFRESH_ON_READ_MS = 2000;
let refreshedOnReadAt = -Infinity;

function refreshOnRead(): void {
  const now = Date.now();
  if (!watching || now - refreshedOnReadAt < REFRESH_ON_READ_MS) return;
  refreshedOnReadAt = now;
  void refreshUserBubble(BrowserWindow.getAllWindows().find((window) => isAppContentWindow(window)));
}

export function withUserBubble<T extends { context: object }>(result: T): T {
  refreshOnRead();
  return { ...result, context: { ...result.context, userBubble: current, followUpBehavior: currentFollowUpBehavior } };
}

export async function refreshUserBubble(window: BrowserWindow | null | undefined): Promise<void> {
  if (!isAppContentWindow(window)) return;
  try {
    const raw: unknown = await window.webContents.executeJavaScript(
      `[localStorage.getItem(${JSON.stringify(STORAGE_KEY)}), localStorage.getItem(${JSON.stringify(FOLLOW_UP_STORAGE_KEY)})]`,
    );
    if (Array.isArray(raw)) {
      current = parseUserBubblePreference(raw[0]);
      currentFollowUpBehavior = parseFollowUpBehaviorPreference(raw[1]);
    }
  } catch {
  }
}

export function watchUserBubble(): void {
  if (watching) return;
  watching = true;
  app.on('browser-window-blur', (_event, window) => void refreshUserBubble(window));
  const follow = (window: BrowserWindow): void => {
    window.webContents.once('did-finish-load', () => void refreshUserBubble(window));
  };
  app.on('browser-window-created', (_event, window) => follow(window));
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue;
    if (window.webContents.isLoading()) follow(window);
    else void refreshUserBubble(window);
  }
}
