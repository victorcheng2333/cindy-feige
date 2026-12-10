import { describe, expect, it, vi } from 'vitest';

import { validPluginTaskRequest } from '../../cindy-brain/taskSlot.js';
import {
  PLUGIN_TASK_IMAGE_MAX_BYTES,
  readPluginTaskImage,
  taskAnswersShowImage,
  type PluginTaskImageDeps,
} from '../pluginTaskImage.js';

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

function deps(answers: unknown[], overrides: Partial<PluginTaskImageDeps> = {}): PluginTaskImageDeps {
  return {
    answers: async () => answers,
    mediaPath: () => '/blobs/ab/abc.png',
    roots: async () => ['/work'],
    read: async () => ({ buffer: PNG, mimeType: 'image/png' }),
    shrink: () => null,
    ...overrides,
  };
}

describe('plugin task images', () => {
  it('reads a managed picture an answer of the task shows', async () => {
    const read = vi.fn(async () => ({ buffer: PNG, mimeType: 'image/png' }));
    const url = 'cindy-media://blobs/abc.png';
    await expect(readPluginTaskImage(deps([JSON.stringify(`see ![shot](${url})`)], { read }), 't', url))
      .resolves.toEqual({ mimeType: 'image/png', data: PNG.toString('base64') });
    expect(read).toHaveBeenCalledWith('/blobs/ab/abc.png', null);
  });

  it('keeps a local picture inside the task folders', async () => {
    const read = vi.fn(async () => ({ buffer: PNG, mimeType: 'image/png' }));
    await readPluginTaskImage(deps(['![a](/work/a%20b.png)'], { read }), 't', '/work/a%20b.png');
    expect(read).toHaveBeenCalledWith('/work/a b.png', ['/work']);
  });

  it('refuses a picture no answer shows', async () => {
    const read = vi.fn();
    await expect(readPluginTaskImage(deps(['/etc/secret.png is a path'], { read }), 't', '/etc/secret.png'))
      .rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(read).not.toHaveBeenCalled();
  });

  it('refuses local pictures when the task has no readable folder', async () => {
    await expect(readPluginTaskImage(deps(['![a](/work/a.png)'], { roots: async () => [] }), 't', '/work/a.png'))
      .rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it('shrinks a large picture and refuses it when it cannot', async () => {
    const big = { buffer: Buffer.alloc(PLUGIN_TASK_IMAGE_MAX_BYTES + 1), mimeType: 'image/png' };
    const answers = ['![a](/work/a.png)'];
    await expect(readPluginTaskImage(deps(answers, { read: async () => big }), 't', '/work/a.png'))
      .rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    await expect(readPluginTaskImage(deps(answers, { read: async () => big, shrink: () => ({ buffer: PNG, mimeType: 'image/jpeg' }) }), 't', '/work/a.png'))
      .resolves.toMatchObject({ mimeType: 'image/jpeg' });
  });

  it('sees pictures named by a component block', () => {
    const answer = '```cindy-ui\n{"seq":1,"op":"create","id":"i","kind":"image","props":{"src":"/work/c.png"}}\n```';
    expect(taskAnswersShowImage([[{ type: 'text', text: answer }]], '/work/c.png')).toBe(true);
    expect(taskAnswersShowImage([answer], '/work/other.png')).toBe(false);
  });

  it('accepts only a task and a source', () => {
    const request = { type: 'tasks-request', kind: 'readImage', taskId: 't', source: '/work/a.png' };
    expect(validPluginTaskRequest(request)).toBe(true);
    expect(validPluginTaskRequest({ ...request, source: undefined })).toBe(false);
    expect(validPluginTaskRequest({ ...request, source: 'a\0b' })).toBe(false);
    expect(validPluginTaskRequest({ ...request, taskId: undefined })).toBe(false);
    expect(validPluginTaskRequest({ ...request, workingDir: '/' })).toBe(false);
  });
});
