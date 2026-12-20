import { createHash, randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { REMOTE_AGENT_MAX_PERSONAL_CACHE_DIGESTS } from '@cindy/device-link';

import { REMOTE_AGENT_SYNC_FILE_BYTES } from '../wire';

export const PERSONAL_FILE_CACHE_DIR = 'personal-cache';
export const PERSONAL_FILE_CACHE_MAX_ENTRIES = REMOTE_AGENT_MAX_PERSONAL_CACHE_DIGESTS;
export const PERSONAL_FILE_CACHE_MAX_BYTES = 32 * 1024 * 1024;
export const REMOTE_AGENT_PERSONAL_CACHE_MISS_CODE = 'REMOTE_AGENT_PERSONAL_CACHE_MISS';

const SHA256_HEX = /^[0-9a-f]{64}$/;

export function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

export function isPersonalCacheMissError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return message.includes(REMOTE_AGENT_PERSONAL_CACHE_MISS_CODE);
}

export class HostPersonalFileCache {
  private readonly dirFor: (controllerKey: string) => string;

  constructor(
    private readonly runsRoot: string,
    private readonly maxEntries = PERSONAL_FILE_CACHE_MAX_ENTRIES,
    private readonly maxBytes = PERSONAL_FILE_CACHE_MAX_BYTES,
  ) {
    this.dirFor = (controllerKey: string) => path.join(this.runsRoot, PERSONAL_FILE_CACHE_DIR, controllerKey);
  }

  async listDigests(controllerKey: string): Promise<string[]> {
    const dir = this.dirFor(controllerKey);
    let entries: string[];
    try {
      entries = await fsp.readdir(dir);
    } catch {
      return [];
    }
    const valid = entries.filter((name) => SHA256_HEX.test(name));
    if (valid.length <= this.maxEntries) return valid;
    const withMtime = await Promise.all(valid.map(async (name) => {
      try {
        const stat = await fsp.stat(path.join(dir, name));
        return stat.isFile() ? { name, mtimeMs: stat.mtimeMs } : null;
      } catch {
        return null;
      }
    }));
    return withMtime
      .filter((item): item is { name: string; mtimeMs: number } => item !== null)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, this.maxEntries)
      .map((item) => item.name);
  }

  async read(controllerKey: string, sha256: string): Promise<Buffer | null> {
    if (!SHA256_HEX.test(sha256)) return null;
    const file = path.join(this.dirFor(controllerKey), sha256);
    try {
      const stat = await fsp.stat(file);
      if (!stat.isFile() || stat.size > REMOTE_AGENT_SYNC_FILE_BYTES) return null;
      const data = await fsp.readFile(file);
      if (sha256Hex(data) !== sha256) {
        await fsp.rm(file, { force: true }).catch(() => undefined);
        return null;
      }
      const now = new Date();
      void fsp.utimes(file, now, now).catch(() => undefined);
      return data;
    } catch {
      return null;
    }
  }

  async putMany(controllerKey: string, buffers: readonly Buffer[]): Promise<void> {
    if (!buffers.length) return;
    const dir = this.dirFor(controllerKey);
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    const seen = new Set<string>();
    for (const data of buffers) {
      if (data.length > REMOTE_AGENT_SYNC_FILE_BYTES) continue;
      const digest = sha256Hex(data);
      if (seen.has(digest)) continue;
      seen.add(digest);
      const target = path.join(dir, digest);
      const existing = await fsp.stat(target).catch(() => null);
      if (existing?.isFile() && existing.size === data.length) {
        const now = new Date();
        void fsp.utimes(target, now, now).catch(() => undefined);
        continue;
      }
      const tmp = path.join(dir, `.tmp-${digest}-${randomUUID()}`);
      try {
        await fsp.writeFile(tmp, data, { mode: 0o600 });
        await fsp.rename(tmp, target);
      } catch {
        await fsp.rm(tmp, { force: true }).catch(() => undefined);
      }
    }
    await this.evict(dir);
  }

  private async evict(dir: string): Promise<void> {
    let names: string[];
    try {
      names = await fsp.readdir(dir);
    } catch {
      return;
    }
    const items: Array<{ name: string; size: number; mtimeMs: number }> = [];
    let totalBytes = 0;
    for (const name of names) {
      if (!SHA256_HEX.test(name)) {
        if (name.startsWith('.tmp-')) {
          const stat = await fsp.stat(path.join(dir, name)).catch(() => null);
          if (stat && Date.now() - stat.mtimeMs > 60_000) {
            await fsp.rm(path.join(dir, name), { force: true }).catch(() => undefined);
          }
        }
        continue;
      }
      const stat = await fsp.stat(path.join(dir, name)).catch(() => null);
      if (!stat?.isFile()) continue;
      totalBytes += stat.size;
      items.push({ name, size: stat.size, mtimeMs: stat.mtimeMs });
    }
    if (items.length <= this.maxEntries && totalBytes <= this.maxBytes) return;
    items.sort((a, b) => a.mtimeMs - b.mtimeMs);
    let remainingCount = items.length;
    for (const item of items) {
      if (remainingCount <= this.maxEntries && totalBytes <= this.maxBytes) break;
      await fsp.rm(path.join(dir, item.name), { force: true }).catch(() => undefined);
      remainingCount -= 1;
      totalBytes -= item.size;
    }
  }
}
