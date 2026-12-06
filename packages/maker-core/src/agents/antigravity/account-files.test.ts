import { lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  agyAppDataDir,
  changedAgyStoreFiles,
  clearAgyAccountStore,
  isAgyStoreFileName,
  linkAgyAccountStore,
  snapshotAgyStoreFiles,
} from './account-files.js';

// Unit: an added Agy account's sign-in reaches a task only through links, and a task on agy's
// global sign-in must never keep an added account's files (agy could move them into the keychain).
let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), 'agy-accounts-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function writeStore(geminiDir: string, files: Record<string, string>) {
  const dir = agyAppDataDir(geminiDir);
  await mkdir(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) await writeFile(path.join(dir, name), content);
}

describe('sign-in file names', () => {
  it('excludes agy state, logs and Cindy files', () => {
    expect(isAgyStoreFileName('oauth_token')).toBe(true);
    for (const name of ['installation_id', 'settings.json', 'cli.log', 'worker.log', 'cindy-isolation-unverified',
      'conversation_summaries.db-wal', '../token', 'a/b', '', '.', 42]) {
      expect(isAgyStoreFileName(name)).toBe(false);
    }
  });
});

describe('snapshot diff', () => {
  it('names only files the sign-in wrote or changed', async () => {
    const account = path.join(root, 'account');
    await writeStore(account, { installation_id: 'id', untouched: 'same' });
    const before = await snapshotAgyStoreFiles(account);
    await writeStore(account, { token: 'secret', settings: 'x' });
    await rm(path.join(agyAppDataDir(account), 'settings'));
    const after = await snapshotAgyStoreFiles(account);
    expect(changedAgyStoreFiles(before, after)).toEqual(['token']);
  });

  it('skips empty files and links', async () => {
    const account = path.join(root, 'account');
    await writeStore(account, { empty: '' });
    await symlink(path.join(root, 'elsewhere'), path.join(agyAppDataDir(account), 'link'));
    expect([...(await snapshotAgyStoreFiles(account)).keys()]).toEqual([]);
  });
});

describe('task folders', () => {
  it('links an account into a task and removes another account left there', async () => {
    const account = path.join(root, 'account');
    const task = path.join(root, 'task');
    await writeStore(account, { token: 'account', installation_id: 'account-install' });
    await writeStore(task, { other_token: 'previous account', installation_id: 'task-install' });

    await linkAgyAccountStore(task, account, ['token'], ['token', 'other_token']);

    const link = path.join(agyAppDataDir(task), 'token');
    expect(await readlink(link)).toBe(path.join(agyAppDataDir(account), 'token'));
    expect(await readFile(link, 'utf8')).toBe('account');
    await expect(lstat(path.join(agyAppDataDir(task), 'other_token'))).rejects.toThrow();
    // The task keeps its own installation unless the account needs it.
    expect(await readFile(path.join(agyAppDataDir(task), 'installation_id'), 'utf8')).toBe('task-install');
  });

  it('links the installation id only when asked, and clearing removes only that link', async () => {
    const account = path.join(root, 'account');
    const task = path.join(root, 'task');
    await writeStore(account, { token: 'account', installation_id: 'account-install' });
    await linkAgyAccountStore(task, account, ['token'], [], { bindInstallation: true });
    expect(await readFile(path.join(agyAppDataDir(task), 'installation_id'), 'utf8')).toBe('account-install');

    await clearAgyAccountStore(task, ['token']);
    await expect(lstat(path.join(agyAppDataDir(task), 'token'))).rejects.toThrow();
    await expect(lstat(path.join(agyAppDataDir(task), 'installation_id'))).rejects.toThrow();
  });

  it('removes a real sign-in file a task wrote, keeping its own installation id', async () => {
    const task = path.join(root, 'task');
    await writeStore(task, { token: 'refreshed copy', installation_id: 'task-install' });
    await clearAgyAccountStore(task, ['token']);
    await expect(lstat(path.join(agyAppDataDir(task), 'token'))).rejects.toThrow();
    expect(await readFile(path.join(agyAppDataDir(task), 'installation_id'), 'utf8')).toBe('task-install');
  });

  it('refuses an account without a saved sign-in', async () => {
    const account = path.join(root, 'account');
    await writeStore(account, {});
    await expect(linkAgyAccountStore(path.join(root, 'task'), account, ['token'])).rejects.toThrow(/Sign in to it again/);
    await expect(linkAgyAccountStore(path.join(root, 'task'), account, [])).rejects.toThrow(/Sign in to it again/);
  });
});
