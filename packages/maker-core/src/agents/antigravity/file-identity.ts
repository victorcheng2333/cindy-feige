import fsp from 'node:fs/promises';

export async function readPathIdentity(filePath: string): Promise<string | undefined> {
  const info = await fsp.lstat(filePath, { bigint: true }).catch(() => undefined);
  return info ? `${info.dev}:${info.ino}` : undefined;
}

export async function readHandleIdentity(handle: fsp.FileHandle): Promise<string> {
  const info = await handle.stat({ bigint: true });
  return `${info.dev}:${info.ino}`;
}
