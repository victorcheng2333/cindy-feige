import { describe, expect, it } from 'vitest';
import {
  classifyPartnerTaskList,
  type PartnerTaskSessionLike,
  type PartnerTaskSignals,
} from '@cindy/maker-shared/partner-workspace-tasks';

import { aggregateDeviceLamps } from '../../sidebar/deviceChips';
import {
  isTaskShownWithPartner,
  omitTasksShownWithPartner,
  partnerShownTaskKeys,
} from '../partnerShownTasks';

const NOW = Date.parse('2026-12-10T08:00:00.000Z');

type Task = PartnerTaskSessionLike & {
  orcaRemoteLead?: import('../../../../../shared/orcaRemoteWorker').OrcaRemoteLead | null;
  orcaRole?: 'lead' | 'worker' | null;
  id: string;
  status: string;
  pinnedAt?: string | null;
  workspaceKind?: 'project' | 'dialogue';
};

function task(id: string, extra: Partial<Task> = {}): Task {
  return { id, status: 'active', ...extra };
}

const IDLE: PartnerTaskSignals = {
  hasPendingInteraction: false,
  hasError: false,
  isRunning: false,
  hasUnreadCompletion: false,
};

function partnerSummary(entries: readonly { session: Task; signals?: Partial<PartnerTaskSignals> }[]) {
  return classifyPartnerTaskList(
    entries.map(({ session, signals }) => ({
      session,
      signals: { ...IDLE, ...signals },
      activityAtMs: NOW,
    })),
    NOW,
  );
}

function ids(sessions: readonly { id: string }[]): string[] {
  return sessions.map((session) => session.id).sort();
}

describe('partnerShownTaskKeys', () => {
  it('only names the tasks the partner row actually lists, not every task the partner created', () => {
    const silentIdle = task('silent-idle');
    const snoozed = task('snoozed', { snoozedUntil: '2026-12-11T00:00:00.000Z' });
    const unread = task('unread');
    const running = task('running', { deviceLinkDeviceId: 'mbp' });
    const summary = partnerSummary([
      { session: silentIdle, signals: { turnInboxPolicy: 'silent' } },
      { session: snoozed },
      { session: unread, signals: { hasUnreadCompletion: true } },
      { session: running, signals: { isRunning: true } },
    ]);

    expect(ids(summary.allTasks.map((item) => item.session))).toEqual(
      ['running', 'silent-idle', 'snoozed', 'unread'],
    );
    expect(partnerShownTaskKeys([summary])).toEqual([':unread', 'mbp:running']);
  });

  it('keeps pinned tasks out so they stay in their pinned slot', () => {
    const pinned = task('pinned', { pinnedAt: '2026-12-09T00:00:00.000Z' });
    const summary = partnerSummary([{ session: pinned, signals: { hasUnreadCompletion: true } }]);

    expect(summary.sidebarTasks).toHaveLength(1);
    expect(partnerShownTaskKeys([summary])).toEqual([]);
  });

  it('merges partner and group rows into one sorted list', () => {
    const partner = partnerSummary([{ session: task('b'), signals: { hasUnreadCompletion: true } }]);
    const group = partnerSummary([{ session: task('a', { deviceLinkDeviceId: 'studio' }), signals: { isRunning: true } }]);

    expect(partnerShownTaskKeys([partner, group])).toEqual([':b', 'studio:a']);
  });
});

describe('omitTasksShownWithPartner', () => {
  it('keeps read and idle partner tasks in their project while dropping the ones the partner row shows', () => {
    const silentIdle = task('silent-idle');
    const snoozed = task('snoozed', { snoozedUntil: '2026-12-11T00:00:00.000Z' });
    const unread = task('unread');
    const own = task('own');
    const summary = partnerSummary([
      { session: silentIdle, signals: { turnInboxPolicy: 'silent' } },
      { session: snoozed },
      { session: unread, signals: { hasUnreadCompletion: true } },
    ]);
    const shown = new Set(partnerShownTaskKeys([summary]));

    expect(ids(omitTasksShownWithPartner([silentIdle, snoozed, unread, own], shown))).toEqual(
      ['own', 'silent-idle', 'snoozed'],
    );
  });

  it('matches by device so a same-id task on another computer stays listed', () => {
    const shown = new Set(['mbp:t1']);

    expect(isTaskShownWithPartner(task('t1', { deviceLinkDeviceId: 'mbp' }), shown)).toBe(true);
    expect(isTaskShownWithPartner(task('t1'), shown)).toBe(false);
    expect(isTaskShownWithPartner(task('t1', { deviceLinkDeviceId: 'mbp', status: 'archived' }), shown)).toBe(false);
  });

  it('keeps partner tasks that belong to a project in the project list when asked', () => {
    const projectTask = task('project-task', { workspaceKind: 'project' });
    const partnerChat = task('partner-chat', { workspaceKind: 'dialogue' });
    const summary = partnerSummary([
      { session: projectTask, signals: { hasUnreadCompletion: true } },
      { session: partnerChat, signals: { isRunning: true } },
    ]);
    const shown = new Set(partnerShownTaskKeys([summary]));

    expect(ids(omitTasksShownWithPartner([projectTask, partnerChat], shown, { keepProjectTasks: true })))
      .toEqual(['project-task']);
    expect(ids(omitTasksShownWithPartner([projectTask, partnerChat], shown))).toEqual([]);
  });

  it('returns the same array when only project tasks match so memoized lists stay stable', () => {
    const list = [task('a', { workspaceKind: 'project' })];

    expect(omitTasksShownWithPartner(list, new Set([':a']), { keepProjectTasks: true })).toBe(list);
  });

  it('returns the same array when nothing is hidden so memoized lists stay stable', () => {
    const list = [task('a'), task('b')];

    expect(omitTasksShownWithPartner(list, new Set())).toBe(list);
    expect(omitTasksShownWithPartner(list, new Set([':other']))).toBe(list);
  });
});

describe('device lamps follow the visible task list', () => {
  it('lights a device only for unread tasks the user can open from that list', () => {
    const silentDone = task('silent-done');
    const partnerRowDone = task('partner-row-done', { deviceLinkDeviceId: 'mbp' });
    const ownIdle = task('own-idle', { deviceLinkDeviceId: 'mbp' });
    const summary = partnerSummary([
      { session: silentDone, signals: { turnInboxPolicy: 'silent' } },
      { session: partnerRowDone, signals: { hasUnreadCompletion: true } },
    ]);
    const shown = new Set(partnerShownTaskKeys([summary]));
    const notifications = new Set(['silent-done', 'partner-row-done']);

    const listed = omitTasksShownWithPartner([silentDone, partnerRowDone, ownIdle], shown);
    const lamps = aggregateDeviceLamps(listed, {
      runningSessionIds: new Set(),
      notifications,
      attentionKinds: new Map([
        ['silent-done', 'done'],
        ['partner-row-done', 'done'],
      ]),
      urgentSessionIds: new Set(),
    });

    expect(ids(listed)).toEqual(['own-idle', 'silent-done']);
    expect(Object.fromEntries(lamps)).toEqual({
      local: { running: false, dotTone: 'done' },
      mbp: { running: false, dotTone: null },
    });
    for (const [device, lamp] of lamps) {
      const visibleUnread = listed.some(
        (session) => (session.deviceLinkDeviceId || 'local') === device && notifications.has(session.id),
      );
      expect(lamp.dotTone !== null).toBe(visibleUnread);
    }
  });
});
