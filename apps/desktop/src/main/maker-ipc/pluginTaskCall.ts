import { isDeepStrictEqual } from 'node:util';

import { RichAnswerStream, splitRichAnswer, type RichPluginCallResult } from '@cindy/maker-shared/rich-answer';

import { answerText } from './pluginTaskAnswers.js';
import { PluginTaskError } from './pluginTaskService.js';

export const PLUGIN_TASK_CALL_RESULT_MAX_CHARS = 262_144;

export interface PluginTaskCall {
  plugin: string;
  namespace?: string;
  tool: string;
  args?: Record<string, unknown>;
}

type Runner = (caller: string, taskId: string, call: PluginTaskCall) => Promise<RichPluginCallResult>;

let runner: Runner | null = null;

export function setPluginTaskCallRunner(next: Runner | null): void {
  runner = next;
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const computed = (value: unknown): boolean =>
  record(value) && (typeof value.ref === 'string' || typeof value.op === 'string');

export function argsFollowTemplate(template: unknown, value: unknown, depth = 0): boolean {
  if (depth > 12) return false;
  if (computed(template)) return value !== undefined;
  if (Array.isArray(template))
    return Array.isArray(value) && value.length === template.length &&
      template.every((item, index) => argsFollowTemplate(item, value[index], depth + 1));
  if (record(template)) {
    if (!record(value)) return false;
    const keys = Object.keys(template);
    return keys.length === Object.keys(value).length &&
      keys.every((key) => Object.hasOwn(value, key) && argsFollowTemplate(template[key], value[key], depth + 1));
  }
  return isDeepStrictEqual(template, value);
}

export function taskAnswersOfferCall(answers: readonly unknown[], call: PluginTaskCall): boolean {
  return answers.some((content) => splitRichAnswer(answerText(content)).some((part) => {
    if (part.kind !== 'rich') return false;
    const document = new RichAnswerStream().update(part.source, true);
    return [...document.nodes.values()].some((node) => {
      const offered = node.props.call;
      if ((node.kind !== 'button' && node.kind !== 'form') || !record(offered)) return false;
      if (offered.plugin !== call.plugin || offered.tool !== call.tool) return false;
      if ((typeof offered.namespace === 'string' ? offered.namespace : undefined) !== call.namespace) return false;
      return argsFollowTemplate(offered.args === undefined ? {} : offered.args, call.args ?? {});
    });
  }));
}

export async function runPluginTaskCall(
  answers: (taskId: string) => Promise<readonly unknown[]>,
  pluginId: string,
  taskId: string,
  call: PluginTaskCall,
): Promise<RichPluginCallResult> {
  if (!runner) throw new PluginTaskError('HOST_NOT_READY', 'Plugin buttons are not ready', true);
  if (!taskAnswersOfferCall(await answers(taskId), call))
    throw new PluginTaskError('INVALID_REQUEST', 'No answer of this task offers that button');
  let outcome: RichPluginCallResult;
  try {
    outcome = await runner(`plugin:${pluginId}`, taskId, call);
  } catch {
    return { ok: false, message: '' };
  }
  if (outcome.ok && (JSON.stringify(outcome.result)?.length ?? 0) > PLUGIN_TASK_CALL_RESULT_MAX_CHARS)
    return { ok: true, result: {} };
  return outcome;
}
