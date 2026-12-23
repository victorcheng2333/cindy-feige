import { and, eq, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import { DESKTOP_TASK_LIST_SESSION_SOURCES } from '../../shared/sessionSource.js';
import type { DbClient } from './client/DbClient.js';
import { remoteVisibleSessionSql } from './ipc/botRemoteVisibility.js';
import { botSessionLinks, sessions } from './schema.js';

export function ordinaryTaskSourceFilter(): SQL | undefined {
  return or(inArray(sessions.source, DESKTOP_TASK_LIST_SESSION_SOURCES),
    and(eq(sessions.source, 'side-chat'), eq(sessions.sideChatPromoted, true)));
}

export function taskInboxListedFilter(): SQL | undefined {
  return and(
    isNull(sessions.hiddenAt),
    or(
      and(ordinaryTaskSourceFilter(), ne(sessions.source, 'plugin-page')),
      eq(sessions.source, 'bot'),
    ),
    or(isNull(sessions.orcaRole), ne(sessions.orcaRole, 'worker')),
    isNull(sessions.orcaRemoteLead),
    sql.raw(remoteVisibleSessionSql('sessions')),
  );
}

export function pluginObservableSessionFilter(): SQL | undefined {
  return and(
    inArray(sessions.status, ['active', 'archived']),
    isNull(sessions.hiddenAt),
    isNull(botSessionLinks.sessionId),
    ne(sessions.source, 'bot'),
    ne(sessions.source, 'review'),
    ne(sessions.source, 'plugin-page'),
    or(isNull(sessions.orcaRole), ne(sessions.orcaRole, 'worker')),
    isNull(sessions.orcaRemoteLead),
  );
}

export function pluginSessionStatusFilter(ids: string[]): SQL | undefined {
  return and(inArray(sessions.id, ids), pluginObservableSessionFilter(), ordinaryTaskSourceFilter());
}

export function selectVisiblePluginSessionStatusIds(db: DbClient['drizzle'], ids: string[]) {
  return db.select({ id: sessions.id }).from(sessions)
    .leftJoin(botSessionLinks, eq(botSessionLinks.sessionId, sessions.id))
    .where(pluginSessionStatusFilter(ids));
}
