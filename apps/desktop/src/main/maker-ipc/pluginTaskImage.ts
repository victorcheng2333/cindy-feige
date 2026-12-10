import { localTaskImagePath, taskImageReferences } from '../cindy-media/taskImageMarkdown.js';
import { PluginTaskError } from './pluginTaskService.js';

export const PLUGIN_TASK_IMAGE_MAX_BYTES = 1_500_000;

export interface PluginTaskImage {
  mimeType: string;
  data: string;
}

export interface PluginTaskImageDeps {
  answers(taskId: string): Promise<readonly unknown[]>;
  mediaPath(url: string): string | null;
  roots(taskId: string): Promise<readonly string[]>;
  read(path: string, roots: readonly string[] | null): Promise<{ buffer: Buffer; mimeType: string }>;
  shrink(buffer: Buffer, maxBytes: number): { buffer: Buffer; mimeType: string } | null;
}

function answerText(content: unknown): string {
  if (Array.isArray(content))
    return content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('');
  if (content && typeof content === 'object') {
    const value = (content as { text?: unknown }).text;
    return typeof value === 'string' ? value : '';
  }
  if (typeof content !== 'string') return '';
  try {
    const parsed: unknown = JSON.parse(content);
    return typeof parsed === 'string' || (parsed && typeof parsed === 'object') ? answerText(parsed) : content;
  } catch {
    return content;
  }
}

function decoded(url: string): string {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}

export function taskAnswersShowImage(answers: readonly unknown[], source: string): boolean {
  return answers.some((content) => {
    const text = answerText(content);
    if (text.includes('cindy-ui') && text.includes(`"src":${JSON.stringify(source)}`)) return true;
    return taskImageReferences(text).some((ref) => ref.url === source || decoded(ref.url) === decoded(source));
  });
}

const unavailable = () => new PluginTaskError('INVALID_REQUEST', 'Image is unavailable');

export async function readPluginTaskImage(
  deps: PluginTaskImageDeps,
  taskId: string,
  source: string,
): Promise<PluginTaskImage> {
  if (!taskAnswersShowImage(await deps.answers(taskId), source)) throw unavailable();
  const managed = source.startsWith('cindy-media://') ? deps.mediaPath(source) : null;
  const local = managed ? null : localTaskImagePath(source.startsWith('/') ? decoded(source) : source);
  const roots = managed ? null : await deps.roots(taskId);
  const target = managed ?? local;
  if (!target || (roots && !roots.length)) throw unavailable();
  let image: { buffer: Buffer; mimeType: string } | null;
  try {
    image = await deps.read(target, roots);
  } catch {
    throw unavailable();
  }
  if (image.buffer.length > PLUGIN_TASK_IMAGE_MAX_BYTES)
    image = deps.shrink(image.buffer, PLUGIN_TASK_IMAGE_MAX_BYTES);
  if (!image || !/^image\/(png|jpeg|gif|webp)$/.test(image.mimeType)) throw unavailable();
  return { mimeType: image.mimeType, data: image.buffer.toString('base64') };
}
