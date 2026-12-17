import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { getSharp } from '../lazySharp.js';
import {
  attachRequestedScreenshot,
  encodeScreenshotForModel,
  requestsInlineScreenshot,
  type InlineScreenshotDeps,
} from './inlineScreenshot.js';
import { createComputerMcpServer } from './server.js';
import type { ComputerMcpDeps } from '../types.js';

function textResult(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }] };
}

function fakeDeps(): InlineScreenshotDeps & { readFile: ReturnType<typeof vi.fn> } {
  return {
    readFile: vi.fn(async () => Buffer.from('png-bytes')),
    encode: vi.fn(async () => ({ data: Buffer.from('jpeg-bytes'), mimeType: 'image/jpeg' })),
  };
}

async function noisyPng(width: number, height: number): Promise<Buffer> {
  const pixels = Buffer.alloc(width * height * 3);
  let seed = 7;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const noise = seed % 24;
      const at = (y * width + x) * 3;
      pixels[at] = (x * 255 / width + noise) % 256;
      pixels[at + 1] = (y * 255 / height + noise) % 256;
      pixels[at + 2] = ((x + y) * 128 / (width + height) + noise) % 256;
    }
  }
  return getSharp()(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

describe('requestsInlineScreenshot', () => {
  it('attaches only images the caller explicitly asked to see', () => {
    expect(requestsInlineScreenshot('get_window_state', { include_screenshot: true })).toBe(true);
    expect(requestsInlineScreenshot('get_window_state', { capture_mode: 'vision' })).toBe(true);
    expect(requestsInlineScreenshot('get_window_state', {})).toBe(false);
    expect(requestsInlineScreenshot('get_window_state', { include_screenshot: false })).toBe(false);
    expect(requestsInlineScreenshot('get_window_state', { include_screenshot: true, screenshot_out_file: '/tmp/a.png' })).toBe(false);
    expect(requestsInlineScreenshot('click', { observe: { include_screenshot: true } })).toBe(true);
    expect(requestsInlineScreenshot('click', { observe: {} })).toBe(false);
    expect(requestsInlineScreenshot('run_steps', { observe: { include_screenshot: true } })).toBe(true);
    expect(requestsInlineScreenshot('get_desktop_state', {})).toBe(true);
    expect(requestsInlineScreenshot('get_desktop_state', { include_screenshot: false })).toBe(false);
  });
});

describe('attachRequestedScreenshot', () => {
  it('returns the window screenshot in the same result and marks it inline', async () => {
    const deps = fakeDeps();
    const result = await attachRequestedScreenshot(
      textResult({ ok: true, data: { screenshot_file_path: '/shots/w.png', screenshot_mime_type: 'image/png' } }),
      'get_window_state',
      { include_screenshot: true },
      deps,
    );
    expect(deps.readFile).toHaveBeenCalledWith('/shots/w.png');
    expect(result.content[1]).toEqual({ type: 'image', data: Buffer.from('jpeg-bytes').toString('base64'), mimeType: 'image/jpeg' });
    expect(JSON.parse((result.content[0] as { text: string }).text).data.screenshot_inline).toBe(true);
  });

  it('uses the post-action observation of an action or batch', async () => {
    const deps = fakeDeps();
    const result = await attachRequestedScreenshot(
      textResult({ ok: true, data: { steps: [] }, observation: { ok: true, data: { screenshot_file_path: '/shots/o.png' } } }),
      'run_steps',
      { observe: { include_screenshot: true } },
      deps,
    );
    expect(deps.readFile).toHaveBeenCalledWith('/shots/o.png');
    expect(result.content).toHaveLength(2);
    expect(JSON.parse((result.content[0] as { text: string }).text).observation.data.screenshot_inline).toBe(true);
  });

  it('leaves the result untouched when no image was requested, the frame is invalid, reading fails or it cannot fit', async () => {
    const original = textResult({ ok: true, data: { screenshot_file_path: '/shots/w.png' } });
    const quiet = fakeDeps();
    expect(await attachRequestedScreenshot(original, 'get_window_state', {}, quiet)).toBe(original);
    expect(quiet.readFile).not.toHaveBeenCalled();

    const invalid = textResult({ ok: true, data: { screenshot_file_path: '/shots/w.png', screenshot_frame_valid: false } });
    expect(await attachRequestedScreenshot(invalid, 'get_window_state', { include_screenshot: true }, quiet)).toBe(invalid);

    const failing = fakeDeps();
    failing.readFile.mockRejectedValueOnce(new Error('gone'));
    expect(await attachRequestedScreenshot(original, 'get_window_state', { include_screenshot: true }, failing)).toBe(original);

    const tooLarge = { ...fakeDeps(), encode: vi.fn(async () => undefined) };
    expect(await attachRequestedScreenshot(original, 'get_window_state', { include_screenshot: true }, tooLarge)).toBe(original);
  });
});

describe('encodeScreenshotForModel', () => {
  it('re-encodes a large screenshot under the inline budget without changing its pixel size', async () => {
    const png = await noisyPng(320, 200);
    const encoded = await encodeScreenshotForModel(png, 'image/png', Math.floor(png.byteLength / 2));
    expect(encoded?.mimeType).toBe('image/jpeg');
    expect(encoded!.data.byteLength).toBeLessThanOrEqual(Math.floor(png.byteLength / 2));
    const meta = await getSharp()(encoded!.data).metadata();
    expect({ width: meta.width, height: meta.height }).toEqual({ width: 320, height: 200 });
  });

  it('keeps a small screenshot as is and gives up rather than exceed the budget', async () => {
    const png = await noisyPng(40, 30);
    expect(await encodeScreenshotForModel(png, 'image/png', png.byteLength)).toEqual({ data: png, mimeType: 'image/png' });
    expect(await encodeScreenshotForModel(await noisyPng(320, 200), 'image/png', 200)).toBeUndefined();
  });
});

describe('computer MCP inline screenshots', () => {
  it('attaches the requested screenshot to a real call_tool result', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cindy-inline-shot-'));
    const shot = path.join(dir, 'window.png');
    await writeFile(shot, await noisyPng(120, 80));
    const deps: ComputerMcpDeps = {
      getStatus: vi.fn(),
      callTool: vi.fn(async () => ({
        app_name: 'Demo', pid: 100, window_id: 1, tree_markdown: '- [0] AXWindow "Demo"',
        screenshot_file_path: shot, screenshot_mime_type: 'image/png', screenshot_frame_valid: true,
        screenshot_width: 120, screenshot_height: 80,
      })),
    };
    const server = createComputerMcpServer(deps, { sessionId: 'inline-shot' });
    const [clientTx, serverTx] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'inline-shot-test', version: '0.0.0' });
    await Promise.all([server.connect(serverTx), client.connect(clientTx)]);
    try {
      const withImage = await client.callTool({ name: 'call_tool', arguments: {
        name: 'get_window_state', args: { pid: 100, window_id: 1, include_screenshot: true },
      } }) as { content: Array<{ type: string; mimeType?: string }> };
      expect(withImage.content.map((block) => block.type)).toEqual(['text', 'image']);
      expect(withImage.content[1]?.mimeType).toBe('image/png');

      const textOnly = await client.callTool({ name: 'call_tool', arguments: {
        name: 'get_window_state', args: { pid: 100, window_id: 1, include_screenshot: false },
      } }) as { content: Array<{ type: string }> };
      expect(textOnly.content.map((block) => block.type)).toEqual(['text']);
    } finally {
      await client.close();
      await server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
