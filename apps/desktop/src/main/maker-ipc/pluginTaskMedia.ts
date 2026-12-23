import { parseMessageToolUse } from '@cindy/maker-shared/message-normalize';
import { extractTurnFiles } from '@cindy/maker-shared/payload-summary';

import { localTaskImagePath, taskImageReferences } from '../cindy-media/taskImageMarkdown.js';
import { answerText } from './pluginTaskAnswers.js';
import { PluginTaskError } from './pluginTaskService.js';

export const PLUGIN_TASK_IMAGE_MAX_BYTES = 1_500_000;
export const PLUGIN_TASK_MEDIA_CHUNK_BYTES = 786_432;
export const PLUGIN_TASK_MEDIA_MAX_BYTES = 200 * 1024 * 1024;

export interface PluginTaskMedia {
  mimeType: string;
  data: string;
  size: number;
  nextOffset?: number;
}

export interface PluginTaskFile {
  source: string;
  path: string;
  delivered: boolean;
}

export type PluginTaskFileScope = readonly string[] | 'delivered' | null;

export interface PluginTaskMediaDeps {
  answers(taskId: string): Promise<readonly unknown[]>;
  questions?(taskId: string): Promise<readonly unknown[]>;
  files?(taskId: string): Promise<readonly PluginTaskFile[]>;
  mediaPath(url: string): string | null;
  roots(taskId: string): Promise<readonly string[]>;
  inspect(path: string, scope: PluginTaskFileScope): Promise<{ size: number; mimeType: string | null }>;
  read(path: string, scope: PluginTaskFileScope, offset: number, length: number): Promise<Buffer>;
  shrink(buffer: Buffer, maxBytes: number): { buffer: Buffer; mimeType: string } | null;
}

const IMAGE_MIME = /^image\/(png|jpeg|gif|webp)$/;
const PLAYABLE_MIME = /^(video|audio)\/[a-z0-9.+-]+$/;
const IMAGE_READ_MAX_BYTES = 20 * 1024 * 1024;

function decoded(url: string): string {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}

function parsed(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    return content;
  }
}

export function pluginTaskFilesFrom(rows: readonly { call: string; result: string }[]): PluginTaskFile[] {
  const files = new Map<string, PluginTaskFile>();
  for (const row of rows) {
    const tool = parseMessageToolUse({ role: 'tool_use', content: parsed(row.call) });
    const result = parsed(row.result);
    const text = typeof result === 'string' ? result : JSON.stringify(result);
    for (const file of extractTurnFiles(tool.mcpToolName ?? tool.toolName, text)) {
      if (new URL(file.url).searchParams.has('remoteHostId')) continue;
      const delivered = file.delivery === 'explicit' || files.get(file.url)?.delivered === true;
      files.set(file.url, { source: file.url, path: file.path, delivered });
    }
  }
  return [...files.values()];
}

export function taskAnswersShowMedia(answers: readonly unknown[], source: string): boolean {
  return answers.some((content) => {
    const text = answerText(content);
    if (text.includes('cindy-ui') && text.includes(`"src":${JSON.stringify(source)}`)) return true;
    if (text.includes(`](${source})`) || text.includes(`](<${source}>)`)) return true;
    return taskImageReferences(text).some((ref) => ref.url === source || decoded(ref.url) === decoded(source));
  });
}

export function taskQuestionsShowMedia(questions: readonly unknown[], source: string): boolean {
  if (!source.startsWith('cindy-media://')) return false;
  return questions.some((content) => {
    let value = content;
    if (typeof value === 'string') {
      if (!value.includes(source)) return false;
      try {
        value = JSON.parse(value);
      } catch {
        return false;
      }
    }
    const images = (value as { images?: unknown } | null)?.images;
    return Array.isArray(images) && images.some((image) => (image as { url?: unknown } | null)?.url === source);
  });
}

export function pluginTaskMediaPath(source: string): string | null {
  const local = source.replace(/^(xdt-video|xdt-audio):\/\/\//, 'xdt-file:///');
  return localTaskImagePath(local.startsWith('/') ? decoded(local) : local);
}

const unavailable = () => new PluginTaskError('INVALID_REQUEST', 'Media is unavailable');

export async function readPluginTaskMedia(
  deps: PluginTaskMediaDeps,
  taskId: string,
  source: string,
  offset = 0,
  asFile = false,
): Promise<PluginTaskMedia> {
  const shown = !asFile && (taskAnswersShowMedia(await deps.answers(taskId), source) ||
    (!!deps.questions && taskQuestionsShowMedia(await deps.questions(taskId), source)));
  const file = shown ? undefined : (await deps.files?.(taskId))?.find((item) => item.source === source);
  if (!shown && !file) throw unavailable();
  const managed = !file && source.startsWith('cindy-media://') ? deps.mediaPath(source) : null;
  const target = file?.path ?? managed ?? pluginTaskMediaPath(source);
  const scope = managed ? null : file?.delivered ? 'delivered' : await deps.roots(taskId);
  if (!target || scope?.length === 0) throw unavailable();
  try {
    const inspected = await deps.inspect(target, scope);
    const { size } = inspected;
    const mimeType = inspected.mimeType ?? (asFile ? 'application/octet-stream' : null);
    if (!mimeType || size <= 0 || offset < 0 || offset >= size) throw unavailable();
    if (!asFile && IMAGE_MIME.test(mimeType)) {
      if (offset || size > IMAGE_READ_MAX_BYTES) throw unavailable();
      let image: { buffer: Buffer; mimeType: string } | null = { buffer: await deps.read(target, scope, 0, size), mimeType };
      if (image.buffer.length > PLUGIN_TASK_IMAGE_MAX_BYTES)
        image = deps.shrink(image.buffer, PLUGIN_TASK_IMAGE_MAX_BYTES);
      if (!image || !IMAGE_MIME.test(image.mimeType)) throw unavailable();
      return { mimeType: image.mimeType, data: image.buffer.toString('base64'), size: image.buffer.length };
    }
    if ((!asFile && !PLAYABLE_MIME.test(mimeType)) || size > PLUGIN_TASK_MEDIA_MAX_BYTES) throw unavailable();
    const length = Math.min(PLUGIN_TASK_MEDIA_CHUNK_BYTES, size - offset);
    const chunk = await deps.read(target, scope, offset, length);
    if (chunk.length !== length) throw unavailable();
    const nextOffset = offset + length;
    return { mimeType, data: chunk.toString('base64'), size, ...(nextOffset < size ? { nextOffset } : {}) };
  } catch (error) {
    throw error instanceof PluginTaskError ? error : unavailable();
  }
}
