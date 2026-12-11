import { describe, expect, it } from 'vitest';

import type { Session } from '@/lib/ccAgent.types';
import {
  buildMainListEntries,
  dialogueGroupActionSessions,
  getMainListEntrySessions,
} from '../features/cc-agent/lib/mainListModel';
import type { ProjectNode } from '../features/cc-agent/lib/projectGrouping';

let seq = 0;
function session(overrides: Partial<Session> = {}): Session {
  seq += 1;
  return {
    id: `s${seq}`, userId: 'u', title: `session ${seq}`, workingDir: null, workspaceKind: 'dialogue', model: 'm',
    effort: 'high', permissionMode: 'ask', providerId: null, sdkSessionId: null, totalTokenUsage: 0, totalCostUsd: 0,
    contextTokens: 0, contextWindow: 0, fastMode: false, clearedAt: null, pinnedAt: null, userSendAt: null,
    status: 'active', agentKind: 'cc', createdAt: '2026-12-10T00:00:00Z', updatedAt: `2026-12-10T00:00:${String(seq).padStart(2, '0')}Z`,
    ...overrides,
  } as Session;
}

function project(key: string, sessions: Session[]): ProjectNode {
  return {
    projectKey: `local:${key}`, workingDir: key, displayName: key, scope: 'local', sessions,
    latestActivityAt: sessions[0]?.updatedAt ?? null,
  } as unknown as ProjectNode;
}

const build = (input: { dialogues: Session[]; projects?: ProjectNode[]; groupChrome?: boolean; groupBy?: 'project' | 'flat' }) =>
  buildMainListEntries({
    projects: input.projects ?? [], dialogues: input.dialogues, groupBy: input.groupBy ?? 'project', groupDialogue: true,
    groupChrome: input.groupChrome, sortBy: 'recency', manualProjectOrder: [],
  });

describe('Chrome sidebar group', () => {
  it('moves side panel chats without a project out of Chats into their own group', () => {
    const own = session();
    const chrome = session({ source: 'plugin', chromeChat: true });
    const entries = build({ dialogues: [own, chrome], groupChrome: true });
    const group = entries.find((entry) => entry.kind === 'chrome-group');
    expect(group && getMainListEntrySessions(group).map((s) => s.id)).toEqual([chrome.id]);
    const dialogues = entries.filter((entry) => entry.kind === 'dialogue-group').flatMap(getMainListEntrySessions);
    expect(dialogues.map((s) => s.id)).toEqual([own.id]);
  });

  it('keeps side panel chats that run in a project under that project', () => {
    const inProject = session({ source: 'plugin', chromeChat: true, workspaceKind: 'project', workingDir: '/repo' });
    const entries = build({ dialogues: [], projects: [project('/repo', [inProject])], groupChrome: true });
    expect(entries.some((entry) => entry.kind === 'chrome-group')).toBe(false);
    expect(entries.flatMap(getMainListEntrySessions).map((s) => s.id)).toEqual([inProject.id]);
  });

  it('leaves them in Chats when the group is turned off', () => {
    const chrome = session({ source: 'plugin', chromeChat: true });
    const entries = build({ dialogues: [chrome], groupChrome: false });
    expect(entries.some((entry) => entry.kind === 'chrome-group')).toBe(false);
    expect(entries.flatMap(getMainListEntrySessions).map((s) => s.id)).toEqual([chrome.id]);
  });

  it('groups them in the flat view too, and adds no empty group', () => {
    const chrome = session({ source: 'plugin', chromeChat: true });
    expect(build({ dialogues: [chrome], groupChrome: true, groupBy: 'flat' }).map((entry) => entry.kind)).toContain('chrome-group');
    expect(build({ dialogues: [session()], groupChrome: true }).some((entry) => entry.kind === 'chrome-group')).toBe(false);
  });

  it('keeps them out of the actions on Chats while grouped', () => {
    const own = session();
    const chrome = session({ source: 'plugin', chromeChat: true });
    expect(dialogueGroupActionSessions([own, chrome], { groupChrome: true }).map((s) => s.id)).toEqual([own.id]);
    expect(dialogueGroupActionSessions([own, chrome]).map((s) => s.id)).toEqual([own.id, chrome.id]);
  });
});
