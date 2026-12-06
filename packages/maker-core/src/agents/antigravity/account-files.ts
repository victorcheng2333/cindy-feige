/**
 * Sign-ins of Google accounts added to the built-in Agy, kept apart from agy's global sign-in.
 *
 * agy normally keeps its sign-in in the OS keychain, shared by every `--gemini_dir`. With
 * `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` it keeps it as files in the Gemini dir's app-data folder
 * (`<gemini dir>/antigravity-cli/`) and never reads the keychain (verified with agy 1.5.25: a fresh
 * folder in this mode asks to sign in although the keychain holds a sign-in). The official
 * Antigravity plugin keeps its added accounts apart the same way.
 *
 * An added account signs in inside its own folder. Cindy never opens those files: it notes which
 * files agy wrote during the sign-in (names and file metadata only) and places links to them in
 * each task's own Agy folder, so the task runs as that account while Agy's per-task history stays
 * where Cindy's readers expect it (they refuse symlinked folders).
 *
 * A task on agy's global sign-in must never see an added account's files: agy can move a file
 * sign-in into the keychain, which would replace the global sign-in. `clearAgyAccountStore`
 * removes them before such a task starts.
 */
import { lstat, mkdir, readdir, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { AcpConnection, AcpRpcError, methodNotFound } from '../agy-acp/connection.js';
import { ACP_ERROR_AUTH_REQUIRED, ACP_PROTOCOL_VERSION, normalizeInitializeResult } from '../agy-acp/protocol.js';
import { agyClientInfo, startAgyAcpProcess } from './acp-process.js';

/** Makes agy keep the sign-in as files in the Gemini dir instead of the OS keychain. */
export const AGY_FILE_TOKEN_STORAGE_ENV = 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE';

/** agy's app-data folder inside a Gemini dir. */
export const AGY_APP_DATA_DIR_NAME = 'antigravity-cli';

/** Files agy writes in the app-data folder without a sign-in (agy 1.5.18–1.5.25), never a sign-in. */
const NON_STORE_NAMES = new Set([
  'installation_id',
  'jetski_state.pbtxt',
  'jetbox_summaries_proto.pb',
  'last_check.timestamp',
  'history.jsonl',
  'settings.json',
  'cli.log',
  'conversation_summaries.db',
  'conversation_summaries.db-wal',
  'conversation_summaries.db-shm',
  'conversation_summaries.db-journal',
  '.ds_store',
]);

/** A file name agy may use for a sign-in: a plain top-level name, never a log or Cindy's own file. */
export function isAgyStoreFileName(name: unknown): name is string {
  if (typeof name !== 'string' || !name || name.length > 128) return false;
  if (name === '.' || name === '..' || /[/\\\0]/.test(name)) return false;
  const lower = name.toLowerCase();
  return !NON_STORE_NAMES.has(lower) && !lower.endsWith('.log') && !lower.startsWith('cindy-');
}

export interface AgyStoreFileStat {
  size: string;
  mtimeNs: string;
  ctimeNs: string;
  /** Read as bigint: a 64-bit inode loses precision as a Number. */
  ino: string;
}

export function agyAppDataDir(geminiDir: string): string {
  return path.join(geminiDir, AGY_APP_DATA_DIR_NAME);
}

/**
 * Metadata of the non-empty regular files directly in a Gemini dir's app-data folder that could
 * hold a sign-in. Only `readdir` and `lstat`: no file is opened.
 */
export async function snapshotAgyStoreFiles(geminiDir: string): Promise<Map<string, AgyStoreFileStat>> {
  const files = new Map<string, AgyStoreFileStat>();
  const dir = agyAppDataDir(geminiDir);
  const names = await readdir(dir).catch(() => [] as string[]);
  await Promise.all(names.filter(isAgyStoreFileName).map(async (name) => {
    const info = await lstat(path.join(dir, name), { bigint: true }).catch(() => undefined);
    if (info?.isFile() && info.size > 0n) {
      files.set(name, {
        size: String(info.size), mtimeNs: String(info.mtimeNs), ctimeNs: String(info.ctimeNs), ino: String(info.ino),
      });
    }
  }));
  return files;
}

/** Names that appeared or changed between two snapshots, sorted. */
export function changedAgyStoreFiles(
  before: ReadonlyMap<string, AgyStoreFileStat>,
  after: ReadonlyMap<string, AgyStoreFileStat>,
): string[] {
  const changed: string[] = [];
  for (const [name, stat] of after) {
    const prev = before.get(name);
    if (!prev || prev.size !== stat.size || prev.mtimeNs !== stat.mtimeNs
      || prev.ctimeNs !== stat.ctimeNs || prev.ino !== stat.ino) changed.push(name);
  }
  return changed.sort();
}

async function removeEntry(file: string): Promise<void> {
  const info = await lstat(file, { bigint: true }).catch(() => undefined);
  if (!info) return;
  if (info.isDirectory()) throw new Error('An Agy account file name is taken by a folder.');
  await rm(file, { force: true });
}

/** agy's per-folder installation id. Linked only for accounts whose sign-in proved bound to it. */
const INSTALLATION_ID = 'installation_id';

async function removeInstallationLink(dir: string): Promise<void> {
  const file = path.join(dir, INSTALLATION_ID);
  const info = await lstat(file, { bigint: true }).catch(() => undefined);
  if (info?.isSymbolicLink()) await rm(file, { force: true });
}

/**
 * Removes the named sign-in files (or links to them) from a task's Gemini dir, and a linked
 * installation id. Run before a task on agy's global sign-in starts in a folder that may have run
 * as an added account.
 */
export async function clearAgyAccountStore(stateDir: string, names: readonly string[]): Promise<void> {
  const dir = agyAppDataDir(stateDir);
  for (const name of new Set(names)) {
    if (!isAgyStoreFileName(name)) continue;
    await removeEntry(path.join(dir, name));
  }
  await removeInstallationLink(dir);
}

async function linkFile(target: string, link: string): Promise<void> {
  const info = await lstat(target, { bigint: true }).catch(() => undefined);
  if (!info?.isFile()) throw new Error('This Agy account has no saved sign-in. Sign in to it again.');
  await removeEntry(link);
  await symlink(target, link);
}

/**
 * Makes a task's Gemini dir run as an added account: links to the account's sign-in files replace
 * whatever was there under those names. `staleNames` (other accounts' file names) are removed too.
 * `bindInstallation` also links the account folder's installation id, for an agy version whose
 * file sign-in only opens in the folder that created it.
 */
export async function linkAgyAccountStore(
  stateDir: string,
  accountGeminiDir: string,
  names: readonly string[],
  staleNames: readonly string[] = [],
  options: { bindInstallation?: boolean } = {},
): Promise<void> {
  const valid = [...new Set(names)].filter(isAgyStoreFileName);
  if (!valid.length) throw new Error('This Agy account has no saved sign-in. Sign in to it again.');
  const dir = agyAppDataDir(stateDir);
  const source = agyAppDataDir(accountGeminiDir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await clearAgyAccountStore(stateDir, staleNames.filter(name => !valid.includes(name)));
  for (const name of valid) await linkFile(path.join(source, name), path.join(dir, name));
  if (options.bindInstallation) await linkFile(path.join(source, INSTALLATION_ID), path.join(dir, INSTALLATION_ID));
}

/**
 * Whether agy, started on `geminiDir` with `env`, answers as signed in. Lists sessions, which opens
 * nothing and uses no quota. Resolves false only for agy's "authentication required" answer.
 */
export async function probeAgySignedIn(options: {
  binary: string;
  geminiDir: string;
  env: NodeJS.ProcessEnv;
  clientVersion?: string;
  signal?: AbortSignal;
}): Promise<boolean> {
  options.signal?.throwIfAborted();
  await mkdir(options.geminiDir, { recursive: true, mode: 0o700 });
  const endpoint = startAgyAcpProcess(options.binary, options.geminiDir, options.geminiDir, options.env);
  const connection = new AcpConnection(endpoint.transport, {
    onNotification() {},
    async onRequest(method) { throw methodNotFound(method); },
  });
  try {
    const result = await connection.request('initialize', {
      protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: {},
      clientInfo: agyClientInfo(options.clientVersion),
    }, { signal: options.signal, timeoutMs: 20_000 });
    const init = normalizeInitializeResult(result);
    if (init.protocolVersion !== ACP_PROTOCOL_VERSION) throw new Error('Unsupported Agy ACP version.');
    try {
      await connection.request('session/list', { cwd: options.geminiDir }, { signal: options.signal, timeoutMs: 30_000 });
      return true;
    } catch (error) {
      if (error instanceof AcpRpcError && error.code === ACP_ERROR_AUTH_REQUIRED) return false;
      throw error;
    }
  } finally {
    await connection.close();
  }
}
