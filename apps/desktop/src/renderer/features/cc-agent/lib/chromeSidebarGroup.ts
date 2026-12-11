import type { Session } from '@/lib/ccAgent.types';

export const CHROME_GROUP_KEY = 'chrome';
export const GROUP_CHROME_KEY = 'cc-agent.sidebar.filter.groupChrome';

export function isChromeSidebarSession(session: Pick<Session, 'chromeChat'>): boolean {
  return session.chromeChat === true;
}

export function partitionChromeSessions({ dialogues, unclassified }: {
  dialogues: readonly Session[];
  unclassified: readonly Session[];
}): { dialogues: Session[]; unclassified: Session[]; chrome: Session[] } {
  const chrome: Session[] = [];
  const regular = (sessions: readonly Session[]) => sessions.filter((session) => {
    if (!isChromeSidebarSession(session)) return true;
    chrome.push(session);
    return false;
  });
  return { dialogues: regular(dialogues), unclassified: regular(unclassified), chrome };
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadGroupChrome(): boolean {
  try {
    return storage()?.getItem(GROUP_CHROME_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function persistGroupChrome(groupChrome: boolean): void {
  try {
    storage()?.setItem(GROUP_CHROME_KEY, String(groupChrome));
  } catch {
  }
}
