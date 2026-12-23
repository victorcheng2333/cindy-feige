import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import type { NativeImage } from 'electron';

import { resolveSafe } from '../cindy-media/blobStore.desktop.js';
import { sniffMediaMime } from '../cindy-media/sniffMediaMime.js';
import { taskImageRoots } from '../cindy-media/taskImageDeliveryCore.js';
import { isPathWithin } from '../cindy-media/taskImageMarkdown.js';
import { getSensitiveMediaBlocklist, isPathAllowedAgainst } from '../filePathPolicy.js';
import { getDbClient } from '../localDb/client/current.js';
import { getMessagesForHistory } from '../localDb/chatHistoryReader.js';
import { getSessionRowSnapshotStrict } from '../localDb/sessionDispatchSnapshot.js';
import { pluginTaskFilesFrom, type PluginTaskFile, type PluginTaskFileScope, type PluginTaskMediaDeps } from './pluginTaskMedia.js';

const IMAGE_WIDTHS = [1600, 1200, 900, 600];
const SNIFF_BYTES = 64 * 1024;

async function pluginTaskContents(taskId: string, role: 'assistant' | 'user'): Promise<unknown[]> {
  const page = await getMessagesForHistory({ sessionIds: [taskId], workdir: null, fromMs: null, toMs: null,
    agentKind: null, roles: [role], includeRewound: false, limit: 200, cursor: null, order: 'desc' });
  return page.items.map((item) => item.content);
}

export const pluginTaskAnswers = (taskId: string): Promise<unknown[]> => pluginTaskContents(taskId, 'assistant');
export const pluginTaskQuestions = (taskId: string): Promise<unknown[]> => pluginTaskContents(taskId, 'user');

export async function pluginTaskFiles(taskId: string): Promise<PluginTaskFile[]> {
  const rows = await getDbClient().query<{ call: string; result: string }>(
    `SELECT call.content AS call, result.content AS result
       FROM messages AS result
       JOIN messages AS call ON call.session_id = result.session_id AND call.role = 'tool_use'
        AND call.tool_use_id = result.tool_use_id AND call.rewind_at IS NULL
      WHERE result.session_id = ? AND result.role = 'tool_result' AND result.rewind_at IS NULL
        AND (instr(result.content, 'xdt_delivered_files') > 0 OR instr(result.content, 'xdt_saved_files') > 0
          OR instr(call.content, 'make_docx') > 0 OR instr(call.content, 'make_xlsx') > 0
          OR instr(call.content, 'make_pptx') > 0 OR instr(call.content, 'render_pdf') > 0)
      ORDER BY result.created_at DESC LIMIT 400`,
    [taskId],
  );
  return pluginTaskFilesFrom(rows);
}

async function withTaskFile<T>(
  source: string,
  scope: PluginTaskFileScope,
  use: (handle: fs.FileHandle, size: number) => Promise<T>,
): Promise<T> {
  if (/^[\\/]{2}|^[\\/]\?\?[\\/]/.test(source)) throw new Error('task-media: network or device path');
  const real = await fs.realpath(source);
  if (scope === 'delivered') {
    if (real !== path.resolve(source) || !isPathAllowedAgainst(real, getSensitiveMediaBlocklist()))
      throw new Error('task-media: not the delivered file');
  } else if (scope && !scope.some((root) => isPathWithin(root, real))) throw new Error('task-media: outside task');
  const handle = await fs.open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || (scope === 'delivered' && stat.nlink !== 1n)) throw new Error('task-media: not a file');
    const named = await fs.stat(await fs.realpath(source), { bigint: true });
    if (named.ino !== stat.ino || named.dev !== stat.dev) throw new Error('task-media: changed source');
    return await use(handle, Number(stat.size));
  } finally {
    await handle.close();
  }
}

async function readSlice(handle: fs.FileHandle, offset: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await handle.read(buffer, filled, length - filled, offset + filled);
    if (!bytesRead) break;
    filled += bytesRead;
  }
  return buffer.subarray(0, filled);
}

export function createPluginTaskMediaDeps(images: { createFromBuffer(buffer: Buffer): NativeImage }): PluginTaskMediaDeps {
  return {
    answers: pluginTaskAnswers,
    files: pluginTaskFiles,
    mediaPath: (url) => {
      try {
        return resolveSafe(url).absPath;
      } catch {
        return null;
      }
    },
    roots: async (taskId) => {
      const row = await getSessionRowSnapshotStrict(taskId);
      return row ? taskImageRoots({ ...row, id: taskId } as Parameters<typeof taskImageRoots>[0]) : [];
    },
    inspect: (target, scope) => withTaskFile(target, scope, async (handle, size) => ({
      size,
      mimeType: sniffMediaMime(await readSlice(handle, 0, Math.min(size, SNIFF_BYTES)), /\.mov$/i.test(target) ? 'video/quicktime' : ''),
    })),
    read: (target, scope, offset, length) => withTaskFile(target, scope, (handle) => readSlice(handle, offset, length)),
    shrink: (buffer, maxBytes) => {
      const source = images.createFromBuffer(buffer);
      if (source.isEmpty()) return null;
      for (const width of IMAGE_WIDTHS) {
        const resized = source.getSize().width > width ? source.resize({ width, quality: 'good' }) : source;
        const jpeg = resized.toJPEG(85);
        if (jpeg.length <= maxBytes) return { buffer: jpeg, mimeType: 'image/jpeg' };
      }
      return null;
    },
  };
}
