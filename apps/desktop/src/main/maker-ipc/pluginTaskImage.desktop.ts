import type { NativeImage } from 'electron';

import { resolveSafe } from '../cindy-media/blobStore.desktop.js';
import { readTaskImage, taskImageRoots } from '../cindy-media/taskImageDeliveryCore.js';
import { getMessagesForHistory } from '../localDb/chatHistoryReader.js';
import { getSessionRowSnapshotStrict } from '../localDb/sessionDispatchSnapshot.js';
import type { PluginTaskImageDeps } from './pluginTaskImage.js';

const IMAGE_WIDTHS = [1600, 1200, 900, 600];

export function createPluginTaskImageDeps(images: { createFromBuffer(buffer: Buffer): NativeImage }): PluginTaskImageDeps {
  return {
    answers: async (taskId) => {
      const page = await getMessagesForHistory({ sessionIds: [taskId], workdir: null, fromMs: null, toMs: null,
        agentKind: null, roles: ['assistant'], includeRewound: false, limit: 200, cursor: null, order: 'desc' });
      return page.items.map((item) => item.content);
    },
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
    read: (path, roots) => readTaskImage(path, roots),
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
