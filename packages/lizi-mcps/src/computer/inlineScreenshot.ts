import { getSharp } from '../lazySharp.js';
import { INLINE_IMAGE_TARGET_BYTES } from '../types.js';

export const INLINE_SCREENSHOT_MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const INLINE_SCREENSHOT_JPEG_QUALITIES = [80, 70, 60, 50, 40] as const;

type TextBlock = { type: 'text'; text: string };
type ImageBlock = { type: 'image'; data: string; mimeType: string };

export type ScreenshotToolResult = {
  content: Array<TextBlock>;
  isError?: true;
};

export type InlineScreenshotToolResult = {
  content: Array<TextBlock | ImageBlock>;
  isError?: true;
};

export interface EncodedScreenshot {
  data: Buffer;
  mimeType: string;
}

export interface InlineScreenshotDeps {
  readFile(path: string): Promise<Buffer>;
  encode(source: Buffer, mimeType: string): Promise<EncodedScreenshot | undefined>;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function requestsInlineScreenshot(name: string, args: Record<string, unknown>): boolean {
  if (typeof args.screenshot_out_file === 'string') return false;
  if (name === 'get_window_state') {
    return args.include_screenshot === true || args.capture_mode === 'vision' || args.capture_mode === 'som';
  }
  if (name === 'get_desktop_state') return args.include_screenshot !== false;
  return asRecord(args.observe)?.include_screenshot === true;
}

function screenshotHolder(result: Record<string, unknown>): Record<string, unknown> | undefined {
  const holders = [asRecord(asRecord(result.observation)?.data), asRecord(result.data)];
  return holders.find((holder) => holder
    && typeof holder.screenshot_file_path === 'string'
    && holder.screenshot_file_path.length > 0
    && holder.screenshot_frame_valid !== false);
}

export async function encodeScreenshotForModel(
  source: Buffer,
  mimeType: string,
  targetBytes = INLINE_IMAGE_TARGET_BYTES,
): Promise<EncodedScreenshot | undefined> {
  if (source.byteLength <= targetBytes) return { data: source, mimeType };
  try {
    const flattened = getSharp()(source, { failOn: 'none' }).flatten({ background: '#ffffff' });
    for (const quality of INLINE_SCREENSHOT_JPEG_QUALITIES) {
      const jpeg = await flattened.clone().jpeg({ quality }).toBuffer();
      if (jpeg.byteLength <= targetBytes) return { data: jpeg, mimeType: 'image/jpeg' };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export async function attachRequestedScreenshot(
  result: InlineScreenshotToolResult,
  name: string,
  args: Record<string, unknown>,
  deps: InlineScreenshotDeps,
): Promise<InlineScreenshotToolResult> {
  if (!requestsInlineScreenshot(name, args) || result.content.some(block => block.type === 'image')) return result;
  const [first, ...rest] = result.content;
  if (!first || first.type !== 'text') return result;
  let parsed: unknown;
  try {
    parsed = JSON.parse(first.text);
  } catch {
    return result;
  }
  const record = asRecord(parsed);
  const holder = record ? screenshotHolder(record) : undefined;
  if (!record || !holder) return result;
  try {
    const source = await deps.readFile(holder.screenshot_file_path as string);
    if (source.byteLength === 0 || source.byteLength > INLINE_SCREENSHOT_MAX_SOURCE_BYTES) return result;
    const sourceMime = typeof holder.screenshot_mime_type === 'string' ? holder.screenshot_mime_type : 'image/png';
    const image = await deps.encode(source, sourceMime);
    if (!image) return result;
    holder.screenshot_inline = true;
    return {
      ...result,
      content: [
        { type: 'text', text: JSON.stringify(record) },
        { type: 'image', data: image.data.toString('base64'), mimeType: image.mimeType },
        ...rest,
      ],
    };
  } catch {
    return result;
  }
}
