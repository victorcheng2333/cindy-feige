import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AcpConnection, methodNotFound } from '../agy-acp/connection.js';
import { ACP_PROTOCOL_VERSION, asRecord, normalizeInitializeResult } from '../agy-acp/protocol.js';
import { AcpLineDecoder, type AcpLineTransport, type AcpTransportClosed } from '../agy-acp/line-transport.js';

/** Each start adds an `acp.log.<pid>` worker log; keep the newest few so restarts do not pile up. */
const KEPT_AGY_LOGS = 3;
/** Print-mode runs (`agy models`, `agy --print /usage`) each add one `cli-*.log`. */
const KEPT_AGY_CLI_LOGS = 5;

async function pruneNewest(dir: string, pattern: RegExp, keep: number): Promise<void> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const logs = await Promise.all(names.filter(name => pattern.test(name)).map(async name => ({
    name, mtime: await stat(path.join(dir, name)).then(info => info.mtimeMs, () => 0),
  })));
  logs.sort((a, b) => b.mtime - a.mtime);
  await Promise.all(logs.slice(keep).map(log => rm(path.join(dir, log.name), { force: true }).catch(() => {})));
}

async function pruneAgyLogs(stateDir: string): Promise<void> {
  await pruneNewest(stateDir, /^acp\.log\.\d+$/, KEPT_AGY_LOGS);
}

/**
 * Keeps the newest `keep` print-mode logs agy writes under `<stateDir>/antigravity-cli/log`.
 * Agy never deletes them; a quota reader that runs `agy --print /usage` adds one per read.
 * Call it only while no agy print run is writing into `stateDir`.
 */
export async function pruneAgyCliLogs(stateDir: string, keep = KEPT_AGY_CLI_LOGS): Promise<void> {
  await pruneNewest(path.join(stateDir, 'antigravity-cli', 'log'), /^cli-[\w.-]*\.log$/, keep);
}

const MAX_USER_CONFIG_BYTES = 1024 * 1024;
const ORCHESTRATOR_SETTING_KEYS = ['orchestratorModel', 'orchestratorExecutorModel'] as const;
type OrchestratorSettingKey = (typeof ORCHESTRATOR_SETTING_KEYS)[number];
type OrchestratorSettingValue = string | number;
const VALID_MODEL_SETTING_STRING = /^[A-Za-z0-9_.:-]{1,128}$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function sanitizeOrchestratorSettingValue(value: unknown): OrchestratorSettingValue | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return VALID_MODEL_SETTING_STRING.test(trimmed) ? trimmed : undefined;
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return value;
  }
  return undefined;
}

async function readJsonObjectFile(filePath: string): Promise<{ exists: boolean; data?: Record<string, unknown> }> {
  let info;
  try {
    info = await stat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { exists: false };
    return { exists: true };
  }
  if (!info.isFile() || info.size > MAX_USER_CONFIG_BYTES) return { exists: true };
  try {
    const parsed = JSON.parse(await readFile(filePath, 'utf8')) as unknown;
    return isPlainObject(parsed) ? { exists: true, data: parsed } : { exists: true };
  } catch {
    return { exists: true };
  }
}

export async function readNativeOrchestratorSettings(
  sourceConfigPath: string,
): Promise<Partial<Record<OrchestratorSettingKey, OrchestratorSettingValue>>> {
  const { data } = await readJsonObjectFile(sourceConfigPath);
  if (!data || !isPlainObject(data.userSettings)) return {};
  const result: Partial<Record<OrchestratorSettingKey, OrchestratorSettingValue>> = {};
  for (const key of ORCHESTRATOR_SETTING_KEYS) {
    const value = sanitizeOrchestratorSettingValue(data.userSettings[key]);
    if (value !== undefined) result[key] = value;
  }
  return result;
}

/**
 * Syncs `userSettings.orchestratorModel` and `userSettings.orchestratorExecutorModel`
 * from the user's native `~/.gemini/config/config.json` (plus any explicit Cindy
 * `orchestratorExecutorOverride`) into Cindy's isolated per-task `<stateDir>/config/config.json`.
 * Permissions, sandbox, plugins and sidecars stay isolated.
 */
async function syncOrchestratorSettings(
  stateDir: string,
  sourceConfigPath?: string,
  orchestratorExecutorOverride?: string,
): Promise<void> {
  const desired = sourceConfigPath ? await readNativeOrchestratorSettings(sourceConfigPath) : {};
  const sanitizedOverride = typeof orchestratorExecutorOverride === 'string'
    ? sanitizeOrchestratorSettingValue(orchestratorExecutorOverride)
    : undefined;
  if (typeof sanitizedOverride === 'string') {
    desired.orchestratorExecutorModel = sanitizedOverride;
  }
  const targetConfigPath = path.join(stateDir, 'config', 'config.json');
  const existing = await readJsonObjectFile(targetConfigPath);

  if (!existing.exists && Object.keys(desired).length === 0) return;
  if (existing.exists && !existing.data) return;

  const base: Record<string, unknown> = existing.data ? { ...existing.data } : {};
  const prevUserSettings = isPlainObject(base.userSettings) ? base.userSettings : undefined;
  const nextUserSettings: Record<string, unknown> = prevUserSettings ? { ...prevUserSettings } : {};

  let changed = !existing.exists;
  for (const key of ORCHESTRATOR_SETTING_KEYS) {
    const nextValue = desired[key];
    const prevValue = prevUserSettings?.[key];
    if (nextValue === undefined) {
      if (key in nextUserSettings) {
        delete nextUserSettings[key];
        changed = true;
      }
    } else if (prevValue !== nextValue) {
      nextUserSettings[key] = nextValue;
      changed = true;
    }
  }
  if (!changed) return;

  if (Object.keys(nextUserSettings).length > 0) {
    base.userSettings = nextUserSettings;
  } else {
    delete base.userSettings;
  }

  const configDir = path.dirname(targetConfigPath);
  const tempPath = path.join(configDir, `.config.${randomUUID()}.tmp`);
  try {
    await writeFile(tempPath, `${JSON.stringify(base, null, 2)}\n`, { mode: 0o600 });
    await rename(tempPath, targetConfigPath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

export interface SeedAgyStateDirOptions {
  /** User home directory used to locate native `~/.gemini/config/config.json`. */
  homeDir?: string;
  /** Explicit override for the native Antigravity `config.json` path (primarily for tests). */
  userConfigPath?: string;
  /** Explicit Cindy override for `userSettings.orchestratorExecutorModel`. */
  orchestratorExecutorOverride?: string;
}

/**
 * A fresh `--gemini_dir` lacks the default CLI project that agy reads on every tool
 * call (it otherwise logs `missing project file` each time). Seed the same record agy
 * writes in its own data directory; never overwrite one agy already keeps.
 *
 * When `homeDir` (or `userConfigPath`) or `orchestratorExecutorOverride` is provided,
 * also syncs `orchestratorModel` / `orchestratorExecutorModel` into `<stateDir>/config/config.json`
 * while keeping all other settings isolated.
 */
export async function seedAgyStateDir(stateDir: string, options?: SeedAgyStateDirOptions): Promise<void> {
  // Called before the task's agy starts, so no pruned log is still being written.
  await pruneAgyLogs(stateDir);
  await pruneAgyCliLogs(stateDir);
  const projects = path.join(stateDir, 'config', 'projects');
  await mkdir(projects, { recursive: true, mode: 0o700 });
  const record = { id: 'default-cli-project', name: 'CLI Project', projectResources: {}, updatedAt: new Date().toISOString() };
  await writeFile(path.join(projects, 'default-cli-project.json'), JSON.stringify(record), { flag: 'wx', mode: 0o600 })
    .catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });

  const sourceConfigPath = options?.userConfigPath
    ?? (options?.homeDir?.trim() ? path.join(options.homeDir.trim(), '.gemini', 'config', 'config.json') : undefined);
  if (sourceConfigPath || options?.orchestratorExecutorOverride) {
    await syncOrchestratorSettings(stateDir, sourceConfigPath, options?.orchestratorExecutorOverride).catch(() => {});
  }
}

const MAX_STDERR_TAIL_CHARS = 4096;
// Characters that could escape or widen Agy's `read_file(<path>)` permission matcher.
// eslint-disable-next-line no-control-regex
const UNSAFE_PERMISSION_PATH_CHARS = /[()*?[\]\r\n\u0000]/;

export interface AgySettingsOptions {
  readOnlyDirs?: readonly string[];
  /** Allow Agy to overflow onto Google AI Credits when subscription quota is exhausted (default false). */
  useG1Credits?: boolean;
}

/**
 * Builds the `--settings` JSON payload for `agy acp`.
 * Read-only reference folders are granted `read_file(<path>)` so Agy's Seatbelt
 * sandbox can read them without prompting while keeping writes strictly denied.
 */
export function buildAgySettingsJson(options?: readonly string[] | AgySettingsOptions): string {
  const readOnlyDirs = Array.isArray(options) ? options : (options as AgySettingsOptions | undefined)?.readOnlyDirs;
  const useG1Credits = !Array.isArray(options) && (options as AgySettingsOptions | undefined)?.useG1Credits === true;
  const allow: string[] = [];
  const seen = new Set<string>();
  for (const raw of readOnlyDirs ?? []) {
    if (typeof raw !== 'string' || !path.isAbsolute(raw) || UNSAFE_PERMISSION_PATH_CHARS.test(raw)) continue;
    const normalized = raw.replace(/[\\/]+$/, '');
    if (!normalized || normalized === path.parse(normalized).root || seen.has(normalized)) continue;
    seen.add(normalized);
    allow.push(`read_file(${normalized})`);
  }
  return JSON.stringify(allow.length > 0 ? { useG1Credits, permissions: { allow } } : { useG1Credits });
}

/**
 * Classifies an unexpected `agy` exit from a bounded in-memory stderr tail into safe,
 * fixed diagnostics. Raw stderr is never logged or surfaced to avoid leaking account
 * or proxy details.
 */
/** Where this launch's agy logs start: the append-only front log's size and the worker logs already present. */
export interface AgyLogCursor {
  frontLogBytes: number;
  workerLogs: ReadonlySet<string>;
}

const FRONT_LOG = 'acp.log';
const WORKER_LOG = /^acp\.log\.\d+$/;
const MAX_DIAGNOSTIC_LOG_BYTES = 256 * 1024;

/** Call right before starting agy so a later diagnosis reads only what this launch wrote. */
export async function markAgyLogs(stateDir: string): Promise<AgyLogCursor> {
  const frontLogBytes = await stat(path.join(stateDir, FRONT_LOG)).then(info => info.size, () => 0);
  const names = await readdir(stateDir).catch(() => [] as string[]);
  return { frontLogBytes, workerLogs: new Set(names.filter(name => WORKER_LOG.test(name))) };
}

async function readLogSlice(file: string, from: number): Promise<string> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(file, 'r');
    const { size } = await handle.stat();
    const start = Math.max(from, size - MAX_DIAGNOSTIC_LOG_BYTES);
    if (size <= start) return '';
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    return buffer.toString('utf8');
  } catch {
    return '';
  } finally {
    await handle?.close().catch(() => {});
  }
}

export interface AgyStartupDiagnosis {
  message: string;
  reason: string;
}

// agy logs "You are not logged into Antigravity" on every boot until the saved login loads, so a
// sign-in diagnosis also needs the login to never have applied in this launch.
const AGY_NOT_SIGNED_IN = /You are not logged into Antigravity/;
const AGY_SIGNED_IN = /applyAuthResult:/;
const AGY_REGION_BLOCKED = /User location is not supported/i;
const AGY_GOOGLE_UNREACHABLE =
  /googleapis\.com\S*"?:? (?:unexpected EOF|EOF|dial tcp \S+: i\/o timeout|context deadline exceeded|proxyconnect|dial tcp \S+: connect: connection refused|tls: |x509: )|dial tcp: lookup \S*googleapis\.com/;

/**
 * Explains a failed Agy start from what agy itself logged during this launch, as one of a few
 * fixed messages. Log text never reaches the user or Cindy's logs: it can hold account and proxy data.
 */
export async function diagnoseAgyStartup(stateDir: string, cursor: AgyLogCursor): Promise<AgyStartupDiagnosis | undefined> {
  const names = await readdir(stateDir).catch(() => [] as string[]);
  const parts = await Promise.all([
    readLogSlice(path.join(stateDir, FRONT_LOG), cursor.frontLogBytes),
    ...names.filter(name => WORKER_LOG.test(name) && !cursor.workerLogs.has(name))
      .map(name => readLogSlice(path.join(stateDir, name), 0)),
  ]);
  const text = parts.join('\n');
  if (!text) return undefined;
  if (AGY_REGION_BLOCKED.test(text)) {
    return { message: 'Agy is unavailable from this network location. Check the Agy proxy.', reason: 'agy-region-blocked' };
  }
  if (AGY_GOOGLE_UNREACHABLE.test(text)) {
    return {
      message: "Agy could not reach Google's servers. Check your network or the Agy proxy in Settings, then try again.",
      reason: 'agy-network-unreachable',
    };
  }
  if (AGY_NOT_SIGNED_IN.test(text) && !AGY_SIGNED_IN.test(text)) {
    // Cindy checks the Agy sign-in before starting agy, and agy logs this line on every boot until
    // the saved login loads (2026-12-01, this Mac: 414 launches logged it, 46 then loaded the
    // login). A start that failed before the login loaded is more often a stalled connection
    // than a signed-out account, so the message names both instead of claiming either.
    return {
      message: "Agy could not load its sign-in. Check your network or the Agy proxy in Settings; if they're fine, sign in to Agy again.",
      reason: 'agy-sign-in-not-loaded',
    };
  }
  return undefined;
}

export function classifyAgyProcessExit(exit: {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
}): Pick<AcpTransportClosed, 'detail' | 'userMessage' | 'errorReason'> {
  const stderr = exit.stderr;
  if (/user location is not supported/i.test(stderr)) {
    return {
      detail: 'region-blocked',
      userMessage: 'Agy is unavailable from this network location. Check the Agy proxy.',
      errorReason: 'agy-region-blocked',
    };
  }
  if (/please sign in|authentication expired|unauthenticated|invalid_grant/i.test(stderr)) {
    return {
      detail: 'auth-required',
      userMessage: 'The agent needs you to sign in again.',
      errorReason: 'acp-auth-required',
    };
  }
  if (/proxyconnect|no such host|connection refused|network is unreachable|tls:|x509:/i.test(stderr)) {
    return {
      detail: 'network-or-proxy',
      userMessage: 'Agy exited due to a network or proxy connection error. Check the Agy proxy and retry.',
    };
  }
  if (/unknown flag|flag provided but not defined|unrecognized option/i.test(stderr)) {
    return {
      detail: 'unsupported-cli-flags',
      userMessage: 'Your installed Agy CLI version is incompatible with this launch option. Update Agy and retry.',
    };
  }
  if (exit.signal && /^SIG[A-Z0-9]+$/.test(exit.signal)) {
    return { detail: `signal ${exit.signal}` };
  }
  if (typeof exit.code === 'number' && exit.code !== 0) {
    return { detail: `exit code ${exit.code}` };
  }
  return {};
}

export interface AgyProcessRow {
  pid: number;
  ppid: number;
  pgid: number;
  command: string;
}

/** Parses `ps -axo pid=,ppid=,pgid=,command=`. */
export function parseAgyPsRows(stdout: string): AgyProcessRow[] {
  return stdout.split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), command: match[4]! }] : [];
  });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * agy processes Cindy started and then lost: reparented to launchd (ppid 1) after Cindy crashed
 * or was force-quit, running Cindy's own agy binary, with a `--gemini_dir` inside one of Cindy's
 * owner-scoped Agy folders (`<ownersRoot>/<owner>/antigravity/...`). Anything else is left alone.
 */
export function findOrphanedAgyProcesses(
  rows: readonly AgyProcessRow[],
  options: { binary: string; ownersRoot: string },
): AgyProcessRow[] {
  // Owner folders are storage keys (`[A-Za-z0-9_-]`); `..` or other segments never match.
  const stateDir = new RegExp(`--gemini_dir=${escapeRegExp(options.ownersRoot.replace(/[\\/]+$/, ''))}/[A-Za-z0-9_-]+/antigravity/`);
  return rows.filter(row => row.ppid === 1
    && row.pid > 1
    && (row.command === options.binary || row.command.startsWith(`${options.binary} `))
    && stateDir.test(row.command));
}

/**
 * Stops orphaned agy process groups (see `findOrphanedAgyProcesses`): SIGTERM, then SIGKILL after
 * 2 s for what is still alive. Returns how many were found. Best effort: failures are ignored.
 */
export async function sweepOrphanedAgyProcesses(options: {
  binary: string;
  ownersRoot: string;
  listProcesses?: () => Promise<string>;
  kill?: (pid: number, signal: NodeJS.Signals | 0) => void;
  wait?: (ms: number) => Promise<void>;
}): Promise<number> {
  const list = options.listProcesses ?? (() => new Promise<string>((resolve, reject) => {
    execFile('ps', ['-axo', 'pid=,ppid=,pgid=,command='], { maxBuffer: 8 * 1024 * 1024, timeout: 5_000 }, (error, stdout) => {
      if (error) reject(error); else resolve(stdout);
    });
  }));
  const kill = options.kill ?? ((pid: number, signal: NodeJS.Signals | 0) => { process.kill(pid, signal); });
  const wait = options.wait ?? ((ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms).unref?.(); }));
  const orphans = findOrphanedAgyProcesses(parseAgyPsRows(await list()), options);
  if (orphans.length === 0) return 0;
  // A detached agy front process leads its own group: stop the whole group (worker, task commands).
  const target = (row: AgyProcessRow) => (row.pgid === row.pid ? -row.pid : row.pid);
  const send = (row: AgyProcessRow, signal: NodeJS.Signals) => {
    try { kill(target(row), signal); } catch { /* Already gone or not ours to signal. */ }
  };
  for (const row of orphans) send(row, 'SIGTERM');
  await wait(2_000);
  for (const row of orphans) {
    let alive = true;
    try { kill(row.pid, 0); } catch { alive = false; }
    if (alive) send(row, 'SIGKILL');
  }
  return orphans.length;
}

export function startAgyAcpProcess(
  binary: string,
  cwd: string,
  stateDir: string,
  env: NodeJS.ProcessEnv,
  options?: { agent?: string; readOnlyDirs?: readonly string[]; useG1Credits?: boolean },
) {
  const child = spawn(binary, [
    '--settings', buildAgySettingsJson({ readOnlyDirs: options?.readOnlyDirs, useG1Credits: options?.useG1Credits }),
    'acp', '--process-per-session', '--disable-telemetry', `--gemini_dir=${stateDir}`,
    `--log-file=${path.join(stateDir, 'acp.log')}`,
    ...(options?.agent ? ['--agent', options.agent] : []),
  ], { cwd, env: { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }, detached: true });
  // Drain stderr into a bounded in-memory tail for fixed-category crash classification only.
  // Never log or surface raw stderr, as native diagnostics can contain account/proxy data.
  let stderrTail = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    if (!chunk || stopped) return;
    stderrTail = stderrTail.length + chunk.length <= MAX_STDERR_TAIL_CHARS
      ? stderrTail + chunk
      : (stderrTail + chunk).slice(-MAX_STDERR_TAIL_CHARS);
  });
  let closed: AcpTransportClosed | undefined;
  let closeRequested = false;
  let stopped = false;
  let closing: Promise<void> | undefined;
  const lineListeners = new Set<(line: string) => void>();
  const closeListeners = new Set<(info: AcpTransportClosed) => void>();
  const publishClose = (info: AcpTransportClosed) => {
    if (closed) return;
    closed = info;
    for (const listener of closeListeners) listener(info);
  };
  const signal = (name: NodeJS.Signals) => {
    if (!child.pid) return;
    try { process.kill(-child.pid, name); } catch { /* Already gone or the OS denied the signal. */ }
  };
  const whenStopped = new Promise<void>(resolve => {
    child.once('close', (code, exitSignal) => {
      stopped = true;
      const rawStderr = stderrTail;
      stderrTail = '';
      // A task command may still be in the process group.
      signal('SIGKILL');
      if (closeRequested) {
        publishClose({ reason: 'closed-by-client' });
      } else {
        const diagnostic = classifyAgyProcessExit({ code, signal: exitSignal, stderr: rawStderr });
        publishClose({ reason: 'peer-exited', ...diagnostic });
      }
      resolve();
    });
  });
  const close = (): Promise<void> => {
    if (stopped) return whenStopped;
    if (closing) return closing;
    closeRequested = true;
    child.stdin.end();
    const term = setTimeout(() => signal('SIGTERM'), 500);
    const kill = setTimeout(() => signal('SIGKILL'), 2_500);
    closing = new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error('Could not confirm agy ACP process exit')), 4_000);
      void whenStopped.then(() => {
        clearTimeout(deadline);
        resolve();
      });
    }).finally(() => {
      clearTimeout(term);
      clearTimeout(kill);
      closing = undefined;
    });
    return closing;
  };
  const unusable = () => {
    publishClose({ reason: 'protocol-error' });
    void close().catch(() => {});
  };
  const decoder = new AcpLineDecoder(line => {
    for (const listener of lineListeners) listener(line);
  });
  child.stdout.on('data', chunk => {
    if (closed) return;
    try { decoder.push(chunk); } catch { unusable(); }
  });
  child.stdin.on('error', unusable);
  child.once('error', unusable);
  const transport: AcpLineTransport = {
    write(line) {
      if (closed || closeRequested) throw new Error('agy ACP process is closed');
      child.stdin.write(line + '\n', error => { if (error) unusable(); });
    },
    onLine(listener) {
      lineListeners.add(listener);
      return () => lineListeners.delete(listener);
    },
    onClose(listener) {
      if (closed) queueMicrotask(() => listener(closed!));
      closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    close,
  };
  /**
   * Whether the endpoint's process group still runs anything besides agy itself (front and
   * worker share the binary). Commands Agy left running in the background live here, and a
   * close would kill them with the group, so idle reclamation must treat them as busy.
   * A failed listing counts as busy.
   */
  const hasForeignProcesses = (): Promise<boolean> => new Promise(resolve => {
    const groupId = child.pid;
    if (!groupId || stopped) { resolve(false); return; }
    execFile('ps', ['-g', String(groupId), '-o', 'pgid=,comm='], { maxBuffer: 256 * 1024, timeout: 5_000 }, (error, stdout, stderr) => {
      if (error) {
        // BSD/macOS `ps -g <pgid>` exits with status 1 and empty output when no
        // processes remain in the group. Real errors (ENOENT/EPERM/timeout) stay fail-closed.
        const err = error as { code?: string | number; killed?: boolean };
        if (err.code === 1 && !err.killed && !stdout.trim() && !stderr.trim()) {
          resolve(false);
          return;
        }
        resolve(true);
        return;
      }
      const agy = path.basename(binary);
      resolve(stdout.split('\n').some(line => {
        const match = /^\s*(\d+)\s+(.+)$/.exec(line);
        return !!match && Number(match[1]) === groupId && path.basename(match[2]!.trim()) !== agy;
      }));
    });
  });
  return { transport, whenStopped, stopped: () => stopped, hasForeignProcesses };
}


/**
 * ACP `clientInfo` for every Agy handshake. ACP asks clients to report their real
 * implementation version (it ends up in Agy's logs and diagnostics); hosts that do not
 * know it keep the previous placeholder.
 */
export function agyClientInfo(version?: string): { name: string; title: string; version: string } {
  return { name: 'cindy', title: 'Cindy', version: version?.trim() || '1.0.0' };
}

export async function runAntigravityAccountCommand(options: {
  binary: string;
  directory: string;
  env: NodeJS.ProcessEnv;
  action: 'authenticate' | 'logout';
  authMethod?: 'oauth-personal' | 'oauth-business';
  signal?: AbortSignal;
  /** Cindy's own version, reported as ACP `clientInfo.version`. */
  clientVersion?: string;
}): Promise<void> {
  options.signal?.throwIfAborted();
  // Sign-in and sign-out reuse one directory; each run adds a worker log there.
  await pruneAgyLogs(options.directory);
  const endpoint = startAgyAcpProcess(options.binary, options.directory, options.directory, options.env);
  const connection = new AcpConnection(endpoint.transport, {
    onNotification() {},
    async onRequest(method) { throw methodNotFound(method); },
  });
  try {
    const result = await connection.request('initialize', {
      protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: {},
      clientInfo: agyClientInfo(options.clientVersion),
    }, { signal: options.signal });
    const init = normalizeInitializeResult(result);
    if (init.protocolVersion !== ACP_PROTOCOL_VERSION) throw new Error('Unsupported Agy ACP version.');
    if (options.action === 'authenticate') {
      const requested = options.authMethod;
      const methodId = requested
        ? (init.authMethods.some(method => method.id === requested) ? requested : undefined)
        : (init.authMethods.find(method => method.id === 'oauth-personal')?.id
          ?? init.authMethods.find(method => method.id === 'oauth-business')?.id);
      if (!methodId) throw new Error('Agy does not offer Google sign-in.');
      await connection.request('authenticate', { methodId }, { timeoutMs: 300_000, signal: options.signal });
    } else {
      const auth = asRecord(asRecord(result.agentCapabilities).auth);
      if (!auth.logout) throw new Error('This Agy version does not support sign-out from Cindy.');
      await connection.request('logout', {});
    }
  } finally {
    await connection.close();
  }
}
