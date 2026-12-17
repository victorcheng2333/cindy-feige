import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('lucide-react-native', () => ({ CheckCheck: () => null, ListChecks: () => null }));
import { i18n } from '@/i18n';
import type { NativePullDownAction } from '@/platform/chrome';
import { buildHomeDisplayPullDownActions, homeDisplayActionPatch, type HomeDisplayMenuState } from '@/session/homeChromeMenus';
import { buildHomeSections, isFolderHomeRow } from '@/session/homeSections';
import { __testing as listCache } from '@/session/mobileHomeListCache';
import type { MobileHomePresentation, MobileHomeProjectGroup } from '@/session/mobileHome';
import type { RemoteSessionListItem } from '@/session/sessionList';

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN');
});

function listItem(id: string, lastActivityAt: string, session: Record<string, unknown> = {}): RemoteSessionListItem {
  return { session: { id, ...session }, lastActivityAt, pendingInteractionCount: 0 } as unknown as RemoteSessionListItem;
}

function projectGroup(key: string, sessions: RemoteSessionListItem[]): MobileHomeProjectGroup {
  return { key, latestActivityAt: sessions[0]?.lastActivityAt ?? '', sessions, sessionCount: sessions.length } as unknown as MobileHomeProjectGroup;
}

function presentation(over: Partial<MobileHomePresentation>): MobileHomePresentation {
  return { pinned: [], chats: [], projects: [], deviceFilters: [], ...over } as unknown as MobileHomePresentation;
}

function rowSummary(home: MobileHomePresentation, options: Parameters<typeof buildHomeSections>[3]) {
  const rows = buildHomeSections(home, true, false, options)[0]?.data ?? [];
  return rows.map(row => [row.kind, row.key, isFolderHomeRow(row)
    ? row.project.sessions.map(item => item.session.id)
    : [row.item.session.id]]);
}

describe('Chrome home group', () => {
  const sidePanel = listItem('side-panel', '2026-12-14T10:00:00Z', { source: 'plugin', chromeChat: true });
  const ordinary = listItem('ordinary', '2026-12-14T09:00:00Z', { source: 'desktop' });
  const inProject = listItem('side-panel-project', '2026-12-14T08:00:00Z', { source: 'plugin', chromeChat: true, workspaceKind: 'project' });
  const home = presentation({ chats: [sidePanel, ordinary], projects: [projectGroup('repo', [inProject])] });

  it('moves Chrome side panel chats into their own folder and keeps project chats under the project', () => {
    expect(rowSummary(home, { groupChrome: true, chromeTitle: 'Chrome' })).toEqual([
      ['chrome', 'chrome', ['side-panel']],
      ['session', 'chat:ordinary', ['ordinary']],
      ['project', 'repo', ['side-panel-project']],
    ]);
    const folder = buildHomeSections(home, true, false, { groupChrome: true })[0]!.data[0]!;
    expect(isFolderHomeRow(folder) && folder.project.title).toBe('Chrome');
  });

  it('leaves Chrome side panel chats among ordinary chats when the group is off', () => {
    expect(rowSummary(home, { groupChrome: false, groupDialogue: true }).map(([kind, key]) => [kind, key])).toEqual([
      ['dialogue', 'dialogue'],
      ['project', 'repo'],
    ]);
  });

  it('scopes the folder key per computer', () => {
    const chats = ['mac-a', 'mac-b'].map(deviceId =>
      listItem(`chat-${deviceId}`, '2026-12-14T10:00:00Z', { chromeChat: true, deviceLinkDeviceId: deviceId }));
    const sections = buildHomeSections(presentation({ chats }), true, false, { groupDevice: true, groupChrome: true });
    expect(sections.map(section => section.data[0]?.key)).toEqual(['device:mac-a:chrome', 'device:mac-b:chrome']);
  });

  it('keeps the Chrome marker in the cold-start list cache', () => {
    const base = { createdAt: '2026-12-14T10:00:00Z', status: 'active' };
    expect(listCache.coerceCachedSession({ ...base, id: 'side-panel', chromeChat: true })?.chromeChat).toBe(true);
    expect(listCache.coerceCachedSession({ ...base, id: 'ordinary' })).not.toHaveProperty('chromeChat');
  });

  it('offers a Chrome toggle in the grouping menu', () => {
    const state: HomeDisplayMenuState = {
      groupByProject: true,
      groupDialogue: true,
      groupChrome: true,
      lastActivityFilter: 'all',
      projectFilter: 'all',
      projectOrder: 'activity',
      sortBy: 'recency',
      statusFilter: 'active',
      taskInfoFields: ['time'],
      vendorFilter: 'all',
      viewMode: 'list',
    };
    const actions = buildHomeDisplayPullDownActions({ dialogueCount: 0, projects: [], state, t: (key: string) => key });
    const find = (list: readonly NativePullDownAction[]): NativePullDownAction | undefined =>
      list.find(action => action.id === 'group.chrome') ?? list.map(action => find(action.subactions ?? [])).find(Boolean);
    expect(find(actions)).toMatchObject({ state: 'on', subtitle: 'devices.list.menu.groupHint.chrome' });
    expect(homeDisplayActionPatch('group.chrome', state)).toEqual({ groupChrome: false });
  });
});
