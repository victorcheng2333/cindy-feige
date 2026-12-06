/**
 * The Google account an Agy run is signed in as, read from that run's own logs.
 *
 * Agy reports no account identity over ACP (only `_meta.antigravity.tier`). Once a request used
 * the sign-in, the run's logs hold "OAuth: authenticated successfully as <email>" and no token
 * (verified with agy 1.5.18 and 1.5.25). With `--process-per-session` that line is in the session
 * worker's log (`<--log-file>.<pid>`), not the main log (agy 1.5.25, 2026-12-06). The official
 * Antigravity plugin reads the identity the same way. Cindy never opens Agy's credential store
 * (keychain or token file) for this.
 *
 * Anything that is not a plain email address is ignored, so a changed log format means "no
 * identity", never a wrong one. The email is presentation data: callers must not log it.
 */
import { open, readdir } from 'node:fs/promises';
import path from 'node:path';

const MAX_EMAIL = 254;
/** The sign-in line comes with the first request of a run; the start of the log is enough. */
const MAX_LOG_BYTES = 1024 * 1024;
const EMAIL_SHAPE = /^[^\s@<>"',;:]+@[^\s@<>"',;:]+\.[^\s@<>"',;:]+$/;
const LOG_EMAIL_PATTERNS = [
  /OAuth: authenticated successfully as (\S+)/g,
  /applyAuthResult: email=([^,\s]+)/g,
];

/** The last signed-in email mentioned in Agy log text, or undefined. */
export function emailFromAgyLog(text: unknown): string | undefined {
  if (typeof text !== 'string') return undefined;
  for (const pattern of LOG_EMAIL_PATTERNS) {
    let found: string | undefined;
    for (const match of text.matchAll(pattern)) found = match[1];
    if (found && found.length <= MAX_EMAIL && EMAIL_SHAPE.test(found)) return found;
  }
  return undefined;
}

async function readLogHead(file: string): Promise<string | undefined> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(file, 'r');
    const size = Math.min((await handle.stat()).size, MAX_LOG_BYTES);
    const buffer = Buffer.alloc(size);
    await handle.read(buffer, 0, size, 0);
    return buffer.toString('utf8');
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => {});
  }
}

const RUN_LOG = /^acp\.log(?:\.\d+)?$/;

/**
 * The signed-in email from the logs of the Agy run that used `directory` as its Gemini dir and
 * `<directory>/acp.log` as its log file: the main log and its session workers' logs. Agy writes
 * the logs itself, so the line may land a moment after the request that used the sign-in.
 */
export async function readAgyRunEmail(
  directory: string,
  options: { attempts?: number; delayMs?: number } = {},
): Promise<string | undefined> {
  const attempts = Math.max(1, options.attempts ?? 8);
  const delayMs = options.delayMs ?? 150;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const names = (await readdir(directory).catch(() => [] as string[])).filter(name => RUN_LOG.test(name)).sort();
    for (const name of names) {
      const email = emailFromAgyLog(await readLogHead(path.join(directory, name)));
      if (email) return email;
    }
    if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, delayMs));
  }
  return undefined;
}

/**
 * The signed-in email from one Agy log file. Agy writes the log itself, not the reply, so the
 * line may reach the file a moment after the request that used the sign-in returned.
 */
export async function readAgyLogEmail(
  file: string,
  options: { attempts?: number; delayMs?: number } = {},
): Promise<string | undefined> {
  const attempts = Math.max(1, options.attempts ?? 4);
  const delayMs = options.delayMs ?? 100;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const email = emailFromAgyLog(await readLogHead(file));
    if (email) return email;
    if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, delayMs));
  }
  return undefined;
}
