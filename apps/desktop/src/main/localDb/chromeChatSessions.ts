import { sql } from 'drizzle-orm';

export const CHROME_CHAT_PLUGIN_SUFFIX = '__my-browser';

export const CHROME_CHAT_SESSION_SQL = sql<number>`CASE WHEN ${sql.identifier('sessions')}.${sql.identifier('source')} = 'plugin' AND EXISTS (
  SELECT 1 FROM plugin_task_requests r
  WHERE r.id = ${sql.identifier('sessions')}.${sql.identifier('id')} AND r.operation = 'create'
    AND substr(r.plugin_id, -${sql.raw(String(CHROME_CHAT_PLUGIN_SUFFIX.length))}) = ${CHROME_CHAT_PLUGIN_SUFFIX}
) THEN 1 ELSE 0 END`.as('chrome_chat');
