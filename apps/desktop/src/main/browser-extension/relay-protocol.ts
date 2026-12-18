import { isCanonicalBase64 } from '@cindy/maker-shared';
import { parsePluginCompanionAnswer } from '../cindy-brain/pluginCompanionSlot.js';
import type { PluginCompanionAnswer } from '../../shared/pluginCompanions.js';

export const RELAY_TIMING = Object.freeze({
  model: 240_000,
  cancel: 15_000,
  queue: 30_000,
  transport: 30_000,
  resultRetention: 330_000,
  waitForUser: 1_800_000,
});

const OPERATIONS = new Set([
  'translate',
  'explain',
  'summary',
  'conversation',
  'save',
  'list',
  'remove',
  'review',
  'import',
  'preferences',
  'config',
  'task',
  'subtitles',
  'subtitle-document',
  'subtitle-cache-clear',
  'models',
  'model-favorite',
  'answer',
]);

const MODEL_OPERATIONS = new Set([
  'subtitles',
  'subtitle-document',
  'translate',
  'explain',
  'summary',
  'conversation',
  'task',
]);

const BASE_LANGUAGES = [
  'auto',
  'en',
  'zh-CN',
  'zh-TW',
  'ja',
  'ko',
  'fr',
  'de',
  'es',
  'it',
  'pt',
  'ru',
  'ar',
  'hi',
  'th',
  'vi',
];
const ISO_LANGUAGES =
  'aa ab ae af ak am an ar as av ay az ba be bg bh bi bm bn bo br bs ca ce ch co cr cs cu cv cy da de dv dz ee el en eo es et eu fa ff fi fj fo fr fy ga gd gl gn gu gv ha he hi ho hr ht hu hy hz ia id ie ig ii ik io is it iu ja jv ka kg ki kj kk kl km kn ko kr ks ku kv kw ky la lb lg li ln lo lt lu lv mg mh mi mk ml mn mr ms mt my na nb nd ne ng nl nn no nr nv ny oc oj om or os pa pi pl ps pt qu rm rn ro ru rw sa sc sd se sg si sk sl sm sn so sq sr ss st su sv sw ta te tg th ti tk tl tn to tr ts tt tw ty ug uk ur uz ve vi vo wa wo xh yi yo za zu'.split(
    ' ',
  );
const LANGUAGES = new Set([...BASE_LANGUAGES, ...ISO_LANGUAGES]);

const CUSTOM_TARGET_RE = /^custom:[\p{L}\p{M}][\p{L}\p{M}\p{N} ()’'·-]{0,79}$/u;

export interface RelaySource {
  url: string;
  title: string;
  time?: number;
}

export const RELAY_IMAGE_MAX_BASE64_CHARS = 380_000;
export const RELAY_IMAGES_MAX = 3;

export function validRelayImage(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > RELAY_IMAGE_MAX_BASE64_CHARS || !isCanonicalBase64(value)) return false;
  if (Buffer.from(value, 'base64').toString('base64') !== value) return false;
  const head = Buffer.from(value.slice(0, 24), 'base64');
  const jpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  const png = head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const webp = head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP';
  return jpeg || png || webp;
}

export interface RelayRequest {
  op: string;
  source: RelaySource;
  [key: string]: unknown;
}

function validTarget(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    ((LANGUAGES.has(value) && value !== 'auto') || CUSTOM_TARGET_RE.test(value))
  );
}

function string(value: unknown, max: number, required = false): string {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim()))
    throw new Error('INVALID_INPUT');
  return value;
}

function source(value: unknown): RelaySource {
  if (!value || typeof value !== 'object') return { url: '', title: '' };
  const raw = value as { url?: unknown; title?: unknown; time?: unknown };
  const url = string(raw.url ?? '', 8192);
  const title = string(raw.title ?? '', 500);
  if (url && !/^https?:$/.test(new URL(url).protocol)) throw new Error('INVALID_SOURCE');
  const time = raw.time;
  if (
    time !== undefined &&
    (typeof time !== 'number' || !Number.isFinite(time) || time < 0 || time > 864000)
  ) {
    throw new Error('INVALID_TIME');
  }
  return {
    url: url ? new URL(url).href : '',
    title,
    ...(time === undefined ? {} : { time: time as number }),
  };
}

const EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
const AGENTS = new Set(['cc', 'codex', 'pi', 'antigravity']);

function favorite(value: unknown, withUid: boolean): Record<string, unknown> {
  const f = value as Record<string, unknown> | null;
  if (!f || typeof f !== 'object' || Array.isArray(f) || !AGENTS.has(f.agent as string) ||
    (f.effort !== undefined && !EFFORTS.has(f.effort as string)) ||
    (f.fast !== undefined && f.fast !== true && f.fast !== 'ultrafast'))
    throw new Error('INVALID_INPUT');
  return {
    ...(withUid ? { uid: string(f.uid, 512, true) } : {}),
    providerId: string(f.providerId, 512, true),
    modelId: string(f.modelId, 512, true),
    agent: f.agent,
    ...(f.effort !== undefined ? { effort: f.effort } : {}),
    ...(f.fast !== undefined ? { fast: f.fast } : {}),
  };
}

interface SubtitleWord {
  text: string;
  start: number;
  end: number;
  breakBefore: boolean;
}

export function validateRelayRequest(input: unknown): RelayRequest {
  const raw = (input && typeof input === 'object' ? input : null) as Record<string, unknown> | null;
  if (!raw || typeof raw.op !== 'string' || !OPERATIONS.has(raw.op))
    throw new Error('INVALID_OPERATION');
  const out: RelayRequest = { op: raw.op, source: source(raw.source) };
  if (raw.view !== undefined) {
    if (typeof raw.view !== 'string' || !/^[A-Za-z0-9:_-]{1,64}$/.test(raw.view))
      throw new Error('INVALID_INPUT');
    out.view = raw.view;
  }
  if (raw.target !== undefined) {
    if (!validTarget(raw.target)) throw new Error('INVALID_LANGUAGE');
    out.target = raw.target;
  }
  if (raw.language !== undefined) {
    if (typeof raw.language !== 'string' || !LANGUAGES.has(raw.language))
      throw new Error('INVALID_LANGUAGE');
    out.language = raw.language;
  }
  const editorial = raw.op === 'subtitles' && raw.editorial === true;
  const limits: Array<[string, number]> = [
    ['text', 20000],
    ['translation', 20000],
    ['context', raw.op === 'subtitle-document' || editorial ? 8000 : 4000],
    ['query', 200],
    ['scenario', 1000],
    ['instruction', 4000],
  ];
  for (const [key, max] of limits) if (raw[key] !== undefined) out[key] = string(raw[key], max);
  const text = out.text as string | undefined;
  if (
    ['translate', 'explain', 'summary', 'conversation', 'save', 'task'].includes(out.op) &&
    !text?.trim() &&
    !raw.texts
  ) {
    throw new Error('EMPTY_TEXT');
  }
  if (raw.texts !== undefined) {
    if (
      out.op !== 'translate' ||
      !Array.isArray(raw.texts) ||
      !raw.texts.length ||
      raw.texts.length > 24
    ) {
      throw new Error('INVALID_BATCH');
    }
    const texts = raw.texts.map((x) => string(x, 4000, true));
    if (texts.join('').length > 20000) throw new Error('BATCH_TOO_LARGE');
    out.texts = texts;
  }
  if (out.op === 'subtitle-document' && !text?.trim()) throw new Error('EMPTY_TEXT');
  if (out.op === 'answer') {
    if (typeof raw.ref !== 'string' || !RELAY_INTERACTION_REF.test(raw.ref)) throw new Error('INVALID_INPUT');
    const answer = parsePluginCompanionAnswer(raw.answer);
    if (!answer) throw new Error('INVALID_INPUT');
    out.ref = raw.ref;
    out.answer = answer;
  }
  if (raw.image !== undefined) {
    if (out.op !== 'conversation' || out.scenario !== 'webpage-chat' || !validRelayImage(raw.image))
      throw new Error('INVALID_INPUT');
    out.image = raw.image;
  }
  if (raw.images !== undefined) {
    const images = raw.images;
    if (
      out.op !== 'conversation' || out.scenario !== 'webpage-chat' || out.image !== undefined || !Array.isArray(images) ||
      images.length < 2 || images.length > RELAY_IMAGES_MAX || !images.every(validRelayImage)
    )
      throw new Error('INVALID_INPUT');
    out.images = [...images];
  }
  if (out.op === 'subtitles') {
    out.editorial = editorial;
    const wordsRaw = raw.words;
    if (!Array.isArray(wordsRaw) || !wordsRaw.length || wordsRaw.length > (editorial ? 360 : 240))
      throw new Error('INVALID_BATCH');
    const words: SubtitleWord[] = wordsRaw.map(
      (w: { text?: unknown; start?: unknown; end?: unknown; breakBefore?: unknown }, i) => {
        const wordText = string(w?.text, 500, true);
        const start = w?.start;
        const end = w?.end;
        const previousEnd = (wordsRaw[i - 1] as { end?: unknown } | undefined)?.end;
        if (
          typeof start !== 'number' ||
          typeof end !== 'number' ||
          !Number.isFinite(start) ||
          !Number.isFinite(end) ||
          start < 0 ||
          end <= start ||
          end > 864000 ||
          (i > 0 && (typeof previousEnd !== 'number' || start < previousEnd - 0.001))
        ) {
          throw new Error('INVALID_TIME');
        }
        return { text: wordText, start, end, breakBefore: w?.breakBefore === true };
      },
    );
    if (words.map((w) => w.text).join('').length > 12000) throw new Error('BATCH_TOO_LARGE');
    out.words = words;
    if (raw.nextStart !== undefined) {
      const nextStart = raw.nextStart;
      if (
        typeof nextStart !== 'number' ||
        !Number.isFinite(nextStart) ||
        nextStart < words[words.length - 1].end ||
        nextStart > 864000
      ) {
        throw new Error('INVALID_TIME');
      }
      out.nextStart = nextStart;
    }
  }
  if (raw.id !== undefined) out.id = string(raw.id, 100, true);
  if (['remove', 'review', 'task'].includes(out.op) && !out.id) throw new Error('INVALID_ID');
  if (out.op === 'task' && !/^[a-f0-9-]{36}$/.test(out.id as string)) throw new Error('INVALID_ID');
  if (out.op === 'review') {
    if (!['again', 'hard', 'good', 'easy'].includes(raw.rating as string))
      throw new Error('INVALID_RATING');
    out.rating = raw.rating;
  }
  if (out.op === 'import') {
    if (!Array.isArray(raw.entries) || raw.entries.length > 500)
      throw new Error('IMPORT_TOO_LARGE');
    out.entries = raw.entries.map((entry) =>
      validateRelayRequest({ ...(entry as object), op: 'save' }),
    );
  }
  if (raw.route !== undefined) {
    const r = raw.route as Record<string, unknown> | null;
    if (out.op !== 'conversation' || out.scenario !== 'webpage-chat' || !r || typeof r !== 'object' ||
      Array.isArray(r) || r.agentDeviceId !== undefined || !AGENTS.has(r.agentKind as string) ||
      ![true, false, 'ultrafast'].includes(r.fastMode as boolean | string) ||
      (r.agentKind === 'antigravity' && r.fastMode !== false) ||
      typeof r.effort !== 'string' || (r.effort !== '' && !EFFORTS.has(r.effort)))
      throw new Error('INVALID_INPUT');
    out.route = { agentKind: r.agentKind, providerId: string(r.providerId, 200, true),
      model: string(r.model, 200, true), effort: r.effort, fastMode: r.fastMode };
  }
  if (out.op === 'model-favorite') {
    const m = raw.mutation as Record<string, unknown> | null;
    if (!m || typeof m !== 'object' || !['add', 'update', 'remove'].includes(m.kind as string))
      throw new Error('INVALID_INPUT');
    out.mutation = m.kind === 'add' ? { kind: 'add', item: favorite(m.item, false) }
      : m.kind === 'remove' ? { kind: 'remove', expected: favorite(m.expected, true) }
        : { kind: 'update', expected: favorite(m.expected, true), item: favorite(m.item, false) };
  }
  if (out.op === 'list') {
    out.offset = Number.isInteger(raw.offset) && (raw.offset as number) >= 0 ? raw.offset : 0;
    out.limit = Number.isInteger(raw.limit) ? Math.min(100, Math.max(1, raw.limit as number)) : 50;
    out.due = raw.due === true;
  }
  return out;
}

export function relayRequestTimeout(request: RelayRequest): number {
  if (request.op === 'answer') return RELAY_ANSWER_TIMEOUT_MS;
  if (!MODEL_OPERATIONS.has(request.op)) return RELAY_TIMING.transport;
  const attempts =
    request.op === 'subtitles' ? (request.editorial ? 2 : 3) : request.op === 'translate' ? 2 : 1;
  return (
    attempts * (2 * (RELAY_TIMING.model + RELAY_TIMING.cancel) + RELAY_TIMING.queue) +
    RELAY_TIMING.transport
  );
}

export const RELAY_PROGRESS_STAGES = [
  'accepted',
  'opening-task',
  'submitting-task',
  'stopping',
  'cache',
  'queued',
  'waiting-previous',
  'model',
  'generating',
  'validating',
  'saving',
] as const;

export const RELAY_PROGRESS_TEXT_MAX_CHARS = 32_768;
export const RELAY_INTERACTION_REF = /^[0-9a-f]{32}$/;
export const RELAY_ANSWER_TIMEOUT_MS = 180_000;
const RELAY_PERMISSION_ACTIONS = ['command', 'file-read', 'file-write', 'browser', 'plugin', 'tool'] as const;
export type RelayInteraction =
  | { ref: string; kind: 'permission'; action: (typeof RELAY_PERMISSION_ACTIONS)[number]; tool: string; subject: string | null; preview: string; allowHere: boolean }
  | { ref: string; kind: 'question'; questions: Array<{ question: string; header: string | null; options: Array<{ label: string; description: string | null }>; multiSelect: boolean }> }
  | { ref: string; kind: 'plan'; plan: string; truncated: boolean; allowHere: boolean }
  | { ref: string; kind: 'other'; title: string | null };
export type RelayAnswer = PluginCompanionAnswer;

const limited = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' && Array.from(value).length <= max ? value : undefined;
const limitedOrNull = (value: unknown, max: number): string | null | undefined =>
  value === null ? null : limited(value, max);

export function parseRelayInteraction(value: unknown): RelayInteraction | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const item = value as Record<string, unknown>;
  if (typeof item.ref !== 'string' || !RELAY_INTERACTION_REF.test(item.ref)) return undefined;
  const ref = item.ref;
  if (item.kind === 'permission') {
    const tool = limited(item.tool, 400), subject = limitedOrNull(item.subject, 400), preview = limited(item.preview, 4000);
    if (!(RELAY_PERMISSION_ACTIONS as readonly unknown[]).includes(item.action) || tool === undefined || subject === undefined
      || preview === undefined || typeof item.allowHere !== 'boolean') return undefined;
    return { ref, kind: 'permission', action: item.action as (typeof RELAY_PERMISSION_ACTIONS)[number], tool, subject, preview, allowHere: item.allowHere };
  }
  if (item.kind === 'question') {
    if (!Array.isArray(item.questions) || !item.questions.length || item.questions.length > 20) return undefined;
    const questions: Array<{ question: string; header: string | null; options: Array<{ label: string; description: string | null }>; multiSelect: boolean }> = [];
    for (const raw of item.questions) {
      const q = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      const question = limited(q.question, 2000), header = limitedOrNull(q.header, 400);
      if (question === undefined || header === undefined || typeof q.multiSelect !== 'boolean' || !Array.isArray(q.options) || q.options.length > 20) return undefined;
      const options: Array<{ label: string; description: string | null }> = [];
      for (const rawOption of q.options) {
        const o = (rawOption && typeof rawOption === 'object' ? rawOption : {}) as Record<string, unknown>;
        const label = limited(o.label, 400), description = limitedOrNull(o.description, 1000);
        if (!label || description === undefined) return undefined;
        options.push({ label, description });
      }
      questions.push({ question, header, options, multiSelect: q.multiSelect });
    }
    return { ref, kind: 'question', questions };
  }
  if (item.kind === 'plan') {
    const plan = limited(item.plan, 4000);
    if (plan === undefined || typeof item.truncated !== 'boolean' || typeof item.allowHere !== 'boolean') return undefined;
    return { ref, kind: 'plan', plan, truncated: item.truncated, allowHere: item.allowHere };
  }
  if (item.kind === 'other') {
    const title = limitedOrNull(item.title, 400);
    return title === undefined ? undefined : { ref, kind: 'other', title };
  }
  return undefined;
}

export const RELAY_PROGRESS_STEP_KINDS = ['search', 'fetch', 'run', 'read', 'find', 'edit', 'browse', 'agent', 'tool'] as const;
export const RELAY_PROGRESS_MAX_STEPS = 40;
export const RELAY_PROGRESS_STEP_DETAIL_MAX_CHARS = 240;
export type RelayProgressStep = { kind: (typeof RELAY_PROGRESS_STEP_KINDS)[number]; detail: string };

export const RELAY_PROGRESS_TIMELINE_KINDS = [
  ...RELAY_PROGRESS_STEP_KINDS,
  'page', 'click', 'type', 'key', 'choose', 'hover', 'drag', 'scroll', 'open', 'tabs', 'shot', 'wait', 'close', 'upload',
] as const;
export const RELAY_PROGRESS_MAX_TIMELINE = 81;
const RELAY_TIMELINE_TEXT_MAX_CHARS = 600;
const RELAY_TIMELINE_TEXT_TOTAL_CHARS = 4_096;
const RELAY_TIMELINE_MORE_MAX = 9_999;
const RELAY_TIMELINE_ERROR_MAX_CHARS = 160;
const RELAY_TIMELINE_STATES = ['running', 'done', 'failed', 'skipped', 'waiting', 'unknown'] as const;
export type RelayTimelineItem =
  | { type: 'text'; text: string }
  | {
      type: 'step';
      kind: (typeof RELAY_PROGRESS_TIMELINE_KINDS)[number];
      detail: string;
      label?: string;
      status: (typeof RELAY_TIMELINE_STATES)[number];
      empty?: true;
      ms?: number;
      error?: string;
    }
  | { type: 'think'; ms: number; text?: string }
  | { type: 'more'; count: number };

const relayDuration = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 3_600_000 ? value : undefined;

function parseRelayTimelineItem(value: unknown): RelayTimelineItem | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const item = value as Record<string, unknown>;
  if (item.type === 'text')
    return typeof item.text === 'string' && item.text.trim() && item.text.length <= RELAY_TIMELINE_TEXT_MAX_CHARS ? { type: 'text', text: item.text } : undefined;
  if (item.type === 'think') {
    const ms = relayDuration(item.ms);
    if (ms === undefined) return undefined;
    if (item.text === undefined) return { type: 'think', ms };
    return typeof item.text === 'string' && item.text.trim() && item.text.length <= RELAY_TIMELINE_TEXT_MAX_CHARS
      ? { type: 'think', ms, text: item.text } : undefined;
  }
  if (item.type === 'more')
    return Number.isSafeInteger(item.count) && (item.count as number) > 0 && (item.count as number) <= RELAY_TIMELINE_MORE_MAX
      ? { type: 'more', count: item.count as number } : undefined;
  if (item.type !== 'step') return undefined;
  if (!(RELAY_PROGRESS_TIMELINE_KINDS as readonly unknown[]).includes(item.kind)) return undefined;
  if (!(RELAY_TIMELINE_STATES as readonly unknown[]).includes(item.status)) return undefined;
  if (typeof item.detail !== 'string' || item.detail.length > RELAY_PROGRESS_STEP_DETAIL_MAX_CHARS) return undefined;
  if (item.label !== undefined && (typeof item.label !== 'string' || !item.label.trim() || item.label.length > RELAY_PROGRESS_STEP_DETAIL_MAX_CHARS)) return undefined;
  if (item.empty !== undefined && (item.empty !== true || item.status !== 'done')) return undefined;
  if (item.ms !== undefined && relayDuration(item.ms) === undefined) return undefined;
  const errorAllowed = item.status === 'failed' || (item.status === 'skipped' && item.error === 'REVIEW_REQUIRED') || (item.status === 'unknown' && item.error === 'STEP_HALTED');
  if (item.error !== undefined && (!errorAllowed || typeof item.error !== 'string' || item.error.length > RELAY_TIMELINE_ERROR_MAX_CHARS)) return undefined;
  return {
    type: 'step',
    kind: item.kind as (typeof RELAY_PROGRESS_TIMELINE_KINDS)[number],
    detail: item.detail,
    ...(item.label !== undefined ? { label: item.label } : {}),
    status: item.status as (typeof RELAY_TIMELINE_STATES)[number],
    ...(item.empty === true ? { empty: true as const } : {}),
    ...(item.ms !== undefined ? { ms: item.ms as number } : {}),
    ...(item.error !== undefined ? { error: item.error as string } : {}),
  };
}

export function parseRelayProgressTimeline(value: unknown): RelayTimelineItem[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > RELAY_PROGRESS_MAX_TIMELINE) return undefined;
  const items: RelayTimelineItem[] = [];
  let text = 0;
  for (const entry of value) {
    const item = parseRelayTimelineItem(entry);
    if (!item || (item.type === 'more' && items.length > 0)) return undefined;
    if ((item.type === 'text' || item.type === 'think') && (text += item.text?.length ?? 0) > RELAY_TIMELINE_TEXT_TOTAL_CHARS) return undefined;
    items.push(item);
  }
  return items;
}

export function parseRelayProgressSteps(value: unknown): RelayProgressStep[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > RELAY_PROGRESS_MAX_STEPS) return undefined;
  const steps: RelayProgressStep[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') return undefined;
    const { kind, detail } = item as { kind?: unknown; detail?: unknown };
    if (!(RELAY_PROGRESS_STEP_KINDS as readonly unknown[]).includes(kind)) return undefined;
    if (typeof detail !== 'string' || detail.length > RELAY_PROGRESS_STEP_DETAIL_MAX_CHARS) return undefined;
    steps.push({ kind: kind as RelayProgressStep['kind'], detail });
  }
  return steps;
}
