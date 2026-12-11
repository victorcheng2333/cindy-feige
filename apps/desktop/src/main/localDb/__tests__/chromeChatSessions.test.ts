import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { describe, expect, it } from 'vitest';

import { CHROME_CHAT_SESSION_SQL } from '../chromeChatSessions';
import { sessions } from '../schema';

describe('Chrome side panel sessions', () => {
  it('marks only tasks the Chrome plugin created', () => {
    const sqlite = new Database(':memory:');
    sqlite.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT);
      CREATE TABLE plugin_task_requests (id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, operation TEXT NOT NULL);
    `);
    const session = sqlite.prepare('INSERT INTO sessions (id, source) VALUES (?, ?)');
    const request = sqlite.prepare('INSERT INTO plugin_task_requests (id, plugin_id, operation) VALUES (?, ?, ?)');
    session.run('local-chrome', 'plugin');
    request.run('local-chrome', '_ns__local__my-browser', 'create');
    session.run('market-chrome', 'plugin');
    request.run('market-chrome', '_root__my-browser', 'create');
    session.run('other-plugin', 'plugin');
    request.run('other-plugin', '_root__cindy-wechat', 'create');
    session.run('chrome-page', 'plugin-page');
    request.run('chrome-page', '_ns__local__my-browser', 'createPage');
    session.run('desktop', 'desktop');
    const rows = drizzle(sqlite).select({ id: sessions.id, chromeChat: CHROME_CHAT_SESSION_SQL }).from(sessions).all();
    expect(Object.fromEntries(rows.map((row) => [row.id, row.chromeChat]))).toEqual({
      'local-chrome': 1, 'market-chrome': 1, 'other-plugin': 0, 'chrome-page': 0, desktop: 0,
    });
  });
});
