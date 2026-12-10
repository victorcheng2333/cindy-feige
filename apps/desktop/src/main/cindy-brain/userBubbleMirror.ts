import { app, type BrowserWindow } from 'electron';

import { parseUserBubblePreference, type UserBubblePreference } from '@cindy/maker-shared';

import { isAppContentWindow } from '../windowFocusClassifier.js';

const STORAGE_KEY = 'cindy.desktop.user-bubble.v1';
let current: UserBubblePreference = 'default';
let watching = false;

export function withUserBubble<T extends { context: object }>(result: T): T {
  return { ...result, context: { ...result.context, userBubble: current } };
}

export async function refreshUserBubble(window: BrowserWindow | null | undefined): Promise<void> {
  if (!isAppContentWindow(window)) return;
  try {
    const raw: unknown = await window.webContents.executeJavaScript(`localStorage.getItem(${JSON.stringify(STORAGE_KEY)})`);
    current = parseUserBubblePreference(raw);
  } catch {
  }
}

export function watchUserBubble(): void {
  if (watching) return;
  watching = true;
  app.on('browser-window-blur', (_event, window) => void refreshUserBubble(window));
  app.on('browser-window-created', (_event, window) => {
    window.webContents.once('did-finish-load', () => void refreshUserBubble(window));
  });
}
