import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createPluginTaskMediaDeps } from '../pluginTaskMedia.desktop.js';

const deps = createPluginTaskMediaDeps({ createFromBuffer: () => { throw new Error('unused'); } });
let dir = '';

beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'plugin-task-files-')));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('reading a file the task delivered', () => {
  it('reads exactly that file, in slices', async () => {
    const file = path.join(dir, 'report.html');
    await fs.writeFile(file, '<p>hello');
    await expect(deps.inspect(file, 'delivered')).resolves.toMatchObject({ size: 8 });
    await expect(deps.read(file, 'delivered', 3, 5)).resolves.toEqual(Buffer.from('hello'));
  });

  it('refuses a path that now leads somewhere else', async () => {
    const file = path.join(dir, 'report.html');
    await fs.writeFile(path.join(dir, 'other.txt'), 'other');
    await fs.symlink(path.join(dir, 'other.txt'), file);
    await expect(deps.inspect(file, 'delivered')).rejects.toThrow('not the delivered file');
    await fs.rm(file);
    await fs.link(path.join(dir, 'other.txt'), file);
    await expect(deps.read(file, 'delivered', 0, 5)).rejects.toThrow('not a file');
  });

  it('refuses sensitive places and folders', async () => {
    const key = path.join(process.env.HOME ?? dir, '.ssh');
    await expect(deps.inspect(key, 'delivered')).rejects.toThrow();
    await expect(deps.inspect(dir, 'delivered')).rejects.toThrow('not a file');
  });
});
