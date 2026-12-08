import { open, readdir } from 'node:fs/promises';
import path from 'node:path';

const MAX_EMAIL = 254;
const MAX_LOG_BYTES = 1024 * 1024;
const EMAIL_SHAPE = /^[^\s@<>"',;:]+@[^\s@<>"',;:]+\.[^\s@<>"',;:]+$/;
const LOG_EMAIL_PATTERNS = [
  /OAuth: authenticated successfully as (\S+)/g,
  /applyAuthResult: email=([^,\s]+)/g,
];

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
