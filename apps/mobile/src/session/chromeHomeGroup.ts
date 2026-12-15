import type { HomeTaskRow } from './homeSections';
import type { MobileHomePresentation } from './mobileHome';
import type { RemoteSessionListItem } from './sessionList';

export const CHROME_HOME_GROUP_KEY = 'chrome';

export function isChromeHomeSession(session: object): boolean {
  return (session as { chromeChat?: unknown }).chromeChat === true;
}

export function partitionChromeItems(home: MobileHomePresentation): {
  home: MobileHomePresentation;
  chrome: RemoteSessionListItem[];
} {
  const chrome: RemoteSessionListItem[] = [];
  const chats = home.chats.filter((item) => {
    if (!isChromeHomeSession(item.session)) return true;
    chrome.push(item);
    return false;
  });
  return chrome.length > 0 ? { home: { ...home, chats }, chrome } : { home, chrome };
}

export function asChromeGroupRow(row: HomeTaskRow): HomeTaskRow {
  if (row.kind === 'session') return row;
  return {
    key: CHROME_HOME_GROUP_KEY,
    kind: 'chrome',
    project: { ...row.project, key: CHROME_HOME_GROUP_KEY },
  };
}
