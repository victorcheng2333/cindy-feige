import { describe, expect, it, vi } from 'vitest';

import { validPluginTaskRequest } from '../../cindy-brain/taskSlot.js';
import {
  PLUGIN_TASK_IMAGE_MAX_BYTES,
  PLUGIN_TASK_MEDIA_CHUNK_BYTES,
  pluginTaskFilesFrom,
  readPluginTaskMedia,
  taskAnswersShowMedia,
  type PluginTaskMediaDeps,
} from '../pluginTaskMedia.js';

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

function deps(answers: unknown[], overrides: Partial<PluginTaskMediaDeps> = {}): PluginTaskMediaDeps {
  return {
    answers: async () => answers,
    mediaPath: () => '/blobs/ab/abc.png',
    roots: async () => ['/work'],
    inspect: async () => ({ size: PNG.length, mimeType: 'image/png' }),
    read: async () => PNG,
    shrink: () => null,
    ...overrides,
  };
}

describe('plugin task media', () => {
  it('reads a managed picture an answer of the task shows', async () => {
    const read = vi.fn(async () => PNG);
    const url = 'cindy-media://blobs/abc.png';
    await expect(readPluginTaskMedia(deps([JSON.stringify(`see ![shot](${url})`)], { read }), 't', url))
      .resolves.toEqual({ mimeType: 'image/png', data: PNG.toString('base64'), size: PNG.length });
    expect(read).toHaveBeenCalledWith('/blobs/ab/abc.png', null, 0, PNG.length);
  });

  it('reads a managed picture sent with a question only where questions are offered', async () => {
    const url = 'cindy-media://blobs/abc.png';
    const question = JSON.stringify({ text: 'look', images: [{ url, mimeType: 'image/png' }] });
    await expect(readPluginTaskMedia(deps([], { questions: async () => [question] }), 't', url))
      .resolves.toMatchObject({ mimeType: 'image/png' });
    await expect(readPluginTaskMedia(deps([]), 't', url)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    for (const content of [`see ${url}`, JSON.stringify({ text: url }), JSON.stringify({ images: [{ url: '/work/a.png' }] })]) {
      await expect(readPluginTaskMedia(deps([], { questions: async () => [content] }), 't', content.includes('/work') ? '/work/a.png' : url))
        .rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    }
  });

  it('keeps a local picture inside the task folders', async () => {
    const read = vi.fn(async () => PNG);
    await readPluginTaskMedia(deps(['![a](/work/a%20b.png)'], { read }), 't', '/work/a%20b.png');
    expect(read).toHaveBeenCalledWith('/work/a b.png', ['/work'], 0, PNG.length);
  });

  it('refuses a file no answer shows', async () => {
    const inspect = vi.fn();
    await expect(readPluginTaskMedia(deps(['/etc/secret.png is a path'], { inspect }), 't', '/etc/secret.png'))
      .rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(inspect).not.toHaveBeenCalled();
  });

  it('refuses local files when the task has no readable folder', async () => {
    await expect(readPluginTaskMedia(deps(['![a](/work/a.png)'], { roots: async () => [] }), 't', '/work/a.png'))
      .rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it('hands out a video in pieces', async () => {
    const size = PLUGIN_TASK_MEDIA_CHUNK_BYTES + 5;
    const video = deps(['[clip](/work/a.mp4)'], {
      inspect: async () => ({ size, mimeType: 'video/mp4' }),
      read: async (_path, _roots, _offset, length) => Buffer.alloc(length, 1),
    });
    const first = await readPluginTaskMedia(video, 't', '/work/a.mp4');
    expect(first.nextOffset).toBe(PLUGIN_TASK_MEDIA_CHUNK_BYTES);
    const last = await readPluginTaskMedia(video, 't', '/work/a.mp4', first.nextOffset);
    expect(Buffer.from(last.data, 'base64')).toHaveLength(5);
    expect(last.nextOffset).toBeUndefined();
    await expect(readPluginTaskMedia(video, 't', '/work/a.mp4', size)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it('refuses anything that is not a picture, video or sound', async () => {
    await expect(readPluginTaskMedia(deps(['[k](/work/key.pem)'], { inspect: async () => ({ size: 10, mimeType: null }) }), 't', '/work/key.pem'))
      .rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it('shrinks a large picture and refuses it when it cannot', async () => {
    const big = {
      inspect: async () => ({ size: PLUGIN_TASK_IMAGE_MAX_BYTES + 1, mimeType: 'image/png' }),
      read: async () => Buffer.alloc(PLUGIN_TASK_IMAGE_MAX_BYTES + 1),
    };
    const answers = ['![a](/work/a.png)'];
    await expect(readPluginTaskMedia(deps(answers, big), 't', '/work/a.png')).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    await expect(readPluginTaskMedia(deps(answers, { ...big, shrink: () => ({ buffer: PNG, mimeType: 'image/jpeg' }) }), 't', '/work/a.png'))
      .resolves.toMatchObject({ mimeType: 'image/jpeg' });
  });

  it('sees files named by a component block', () => {
    const answer = '```cindy-ui\n{"seq":1,"op":"create","id":"i","kind":"video","props":{"src":"/work/c.mp4"}}\n```';
    expect(taskAnswersShowMedia([[{ type: 'text', text: answer }]], '/work/c.mp4')).toBe(true);
    expect(taskAnswersShowMedia([answer], '/work/other.mp4')).toBe(false);
  });

  it('accepts only a task, a source and a position', () => {
    const request = { type: 'tasks-request', kind: 'readMedia', taskId: 't', source: '/work/a.png' };
    expect(validPluginTaskRequest(request)).toBe(true);
    expect(validPluginTaskRequest({ ...request, offset: 10 })).toBe(true);
    expect(validPluginTaskRequest({ ...request, offset: -1 })).toBe(false);
    expect(validPluginTaskRequest({ ...request, source: undefined })).toBe(false);
    expect(validPluginTaskRequest({ ...request, source: 'a\0b' })).toBe(false);
    expect(validPluginTaskRequest({ ...request, taskId: undefined })).toBe(false);
    expect(validPluginTaskRequest({ ...request, workingDir: '/' })).toBe(false);
  });

  describe('files the task handed over', () => {
    const source = 'xdt-file://open?path=%2Freports%2Fweekly.html';
    const file = { source, path: '/reports/weekly.html', delivered: true };

    it('reads a delivered file byte for byte, wherever it was delivered from', async () => {
      const inspect = vi.fn(async () => ({ size: 5, mimeType: null }));
      const read = vi.fn(async () => Buffer.from('<p>hi'));
      const roots = vi.fn(async () => ['/work']);
      await expect(readPluginTaskMedia(deps([], { files: async () => [file], inspect, read, roots }), 't', source, 0, true))
        .resolves.toEqual({ mimeType: 'application/octet-stream', data: Buffer.from('<p>hi').toString('base64'), size: 5 });
      expect(inspect).toHaveBeenCalledWith('/reports/weekly.html', 'delivered');
      expect(roots).not.toHaveBeenCalled();
    });

    it('does not shrink a picture read as a file, and still does when it is shown', async () => {
      const big = Buffer.alloc(PLUGIN_TASK_IMAGE_MAX_BYTES + 1, 1);
      const shrink = vi.fn(() => ({ buffer: PNG, mimeType: 'image/png' }));
      const options = { files: async () => [file], shrink, inspect: async () => ({ size: big.length, mimeType: 'image/png' }),
        read: async (_path: string, _scope: unknown, offset: number, length: number) => big.subarray(offset, offset + length) };
      const first = await readPluginTaskMedia(deps([], options), 't', source, 0, true);
      expect(first).toMatchObject({ size: big.length, nextOffset: PLUGIN_TASK_MEDIA_CHUNK_BYTES });
      expect(shrink).not.toHaveBeenCalled();
      await expect(readPluginTaskMedia(deps([], options), 't', source)).resolves.toMatchObject({ size: PNG.length });
    });

    it('keeps a file that was only saved inside the task folders', async () => {
      const inspect = vi.fn(async () => ({ size: 5, mimeType: null }));
      await readPluginTaskMedia(deps([], { files: async () => [{ ...file, delivered: false }], inspect, read: async () => Buffer.alloc(5) }), 't', source, 0, true);
      expect(inspect).toHaveBeenCalledWith('/reports/weekly.html', ['/work']);
    });

    it('never reads as a file what an answer merely shows or the task did not hand over', async () => {
      const inspect = vi.fn();
      const shown = deps(['![a](/work/a.png)', `[report](${source})`], { files: async () => [], inspect });
      for (const url of ['/work/a.png', source, '/reports/weekly.html'])
        await expect(readPluginTaskMedia(shown, 't', url, 0, true)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
      await expect(readPluginTaskMedia(deps([]), 't', source, 0, true)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
      expect(inspect).not.toHaveBeenCalled();
    });

    it('takes files only from the results of the tools that hand them over', () => {
      const receipt = (url: string) => JSON.stringify({ ok: true, xdt_delivered_files: [{ url, size: 5 }] });
      const call = (toolName: string) => JSON.stringify({ toolUseId: 'x', toolName, input: {} });
      expect(pluginTaskFilesFrom([
        { call: call('mcp__cindy__deliver_files'), result: receipt(source) },
        { call: call('Read'), result: receipt('xdt-file://open?path=%2Fetc%2Fpasswd') },
        { call: call('mcp__other__deliver_files'), result: receipt('xdt-file://open?path=%2Fetc%2Fhosts') },
        { call: call('mcp__cindy__deliver_files'), result: receipt('xdt-file://open?path=%2Fr%2Fa.txt&sessionId=s&remoteHostId=h&workdir=%2Fr') },
        { call: call('mcp__cindy__deliver_files'), result: JSON.stringify({ ok: false, xdt_delivered_files: [{ url: 'xdt-file://open?path=%2Fr%2Fb.txt' }] }) },
        { call: call('mcp__cindy__ghost_call'), result: JSON.stringify({ ok: true, xdt_saved_files: [{ url: 'xdt-file://open?path=%2Fwork%2Fc.csv', size: 1 }] }) },
      ])).toEqual([file, { source: 'xdt-file://open?path=%2Fwork%2Fc.csv', path: '/work/c.csv', delivered: false }]);
    });

    it('accepts the file flag only as true', () => {
      const request = { type: 'tasks-request', kind: 'readMedia', taskId: 't', source };
      expect(validPluginTaskRequest({ ...request, file: true })).toBe(true);
      for (const value of [false, 'true', 1, null]) expect(validPluginTaskRequest({ ...request, file: value })).toBe(false);
    });
  });
});
