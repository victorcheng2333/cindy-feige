import { createHash } from 'node:crypto';

import { acpAllowPersists } from '@cindy/maker-shared/interaction';
import type { PluginCompanionAnswer, PluginCompanionInteractionDetail } from '../../shared/pluginCompanions.js';
import { companionInteractionDecision, companionInteractionDetail } from './pluginCompanionHost.js';
import { PluginTaskError } from './pluginTaskService.js';

export type PluginTaskAllowDetail = Extract<PluginCompanionInteractionDetail, { kind: 'permission' | 'plan' }>;

export interface PluginTaskInteractionDeps {
  run(pluginId: string, runId: string): Promise<{ taskId: string; status: string; waitingForUser?: boolean }>;
  title(pluginId: string, taskId: string): Promise<string>;
  pending(sessionId: string): ReadonlyArray<{ request: unknown }>;
  resolve(requestId: string, decision: Record<string, unknown>): boolean;
  confirmAllow(prompt: { pluginId: string; task: string; detail: PluginTaskAllowDetail }): Promise<boolean>;
  now?: () => number;
}

export const PLUGIN_TASK_ALLOW_PREVIEW_MAX_LINES = 40;
export const PLUGIN_TASK_ALLOW_RETRY_MS = 15_000;
const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g;
const MAX_QUESTIONS = 20;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const fail = (code: string, message = code): never => { throw new PluginTaskError(code, message); };
const refOf = (taskId: string, requestId: string) =>
  createHash('sha256').update(`${taskId}\n${requestId}`).digest('hex').slice(0, 32);
const clean = (text: string) => text.replace(INVISIBLE, '').replace(/\n{3,}/g, '\n\n');

function asTaskError<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    const code = record(error).code;
    return fail(typeof code === 'string' ? code : 'INVALID_PARAMS');
  }
}

const askedByAgent = (request: Record<string, unknown>) =>
  typeof request.toolUseId === 'string' && request.toolUseId !== '' && request.requestId === request.toolUseId;

export function pluginTaskInteractionDetail(request: Record<string, unknown>, ref: string): PluginCompanionInteractionDetail {
  const detail = companionInteractionDetail(request, ref);
  if (detail.kind === 'question') {
    if (!askedByAgent(request) || detail.questions.length > MAX_QUESTIONS) {
      return { ref, kind: 'other', title: detail.questions[0] ? clean(detail.questions[0].question) : null };
    }
    return {
      ...detail,
      questions: detail.questions.map(question => ({
        ...question,
        question: clean(question.question),
        header: question.header === null ? null : clean(question.header),
        options: question.options.map(option => ({ label: option.label, description: option.description === null ? null : clean(option.description) })),
      })),
    };
  }
  if (detail.kind === 'permission') {
    const preview = clean(detail.preview);
    const allowHere = detail.allowHere && preview === detail.preview && !acpAllowPersists(request.suggestions)
      && preview.split('\n').length <= PLUGIN_TASK_ALLOW_PREVIEW_MAX_LINES;
    return { ...detail, tool: clean(detail.tool), subject: detail.subject === null ? null : clean(detail.subject), preview, allowHere };
  }
  if (detail.kind === 'plan') {
    const plan = clean(detail.plan);
    return { ...detail, plan, allowHere: detail.allowHere && plan === detail.plan && plan.split('\n').length <= PLUGIN_TASK_ALLOW_PREVIEW_MAX_LINES };
  }
  return { ...detail, title: detail.title === null ? null : clean(detail.title) };
}

export function createPluginTaskInteractions(deps: PluginTaskInteractionDeps) {
  const now = deps.now ?? Date.now;
  const confirming = new Set<string>();
  const cancelledAt = new Map<string, number>();

  const waiting = async (pluginId: string, runId: string) => {
    const run = await deps.run(pluginId, runId);
    if (run.status !== 'running' || run.waitingForUser !== true) return { run, requests: [] as Record<string, unknown>[] };
    const requests = deps.pending(run.taskId).map(entry => record(entry.request)).filter(request =>
      typeof request.requestId === 'string' && request.requestId !== ''
        && !(request.kind === 'ask_user_question' && request.delivery === 'async'));
    return { run, requests };
  };

  return {
    async interaction(pluginId: string, runId: string): Promise<{ interaction: PluginCompanionInteractionDetail | null }> {
      const { run, requests } = await waiting(pluginId, runId);
      const first = requests[0];
      return { interaction: first ? pluginTaskInteractionDetail(first, refOf(run.taskId, first.requestId as string)) : null };
    },

    async answer(pluginId: string, runId: string, ref: string, answer: PluginCompanionAnswer): Promise<{ answered: boolean }> {
      const { run, requests } = await waiting(pluginId, runId);
      const found = requests.find(request => refOf(run.taskId, request.requestId as string) === ref)
        ?? fail('TARGET_UNAVAILABLE', 'The request is no longer waiting');
      const detail = pluginTaskInteractionDetail(found, ref);
      if (detail.kind === 'other') return fail('ANSWER_IN_CINDY', 'Answer this request in Cindy');
      const decision = asTaskError(() => companionInteractionDecision(found, answer));
      if (answer.kind !== 'question' && answer.decision === 'allow') {
        if (detail.kind !== 'permission' && detail.kind !== 'plan') return fail('INVALID_PARAMS');
        if (!detail.allowHere) return fail('ALLOW_IN_CINDY', 'Allow this request in Cindy');
        const key = `${pluginId}\n${ref}`;
        if (now() - (cancelledAt.get(key) ?? -Infinity) < PLUGIN_TASK_ALLOW_RETRY_MS) return fail('TASK_BUSY', 'This request was just cancelled');
        if (confirming.has(pluginId)) return fail('TASK_BUSY', 'Another confirmation is open');
        const shown = JSON.stringify(found);
        const task = await deps.title(pluginId, run.taskId);
        confirming.add(pluginId);
        let allowed: boolean;
        try {
          allowed = await deps.confirmAllow({ pluginId, task, detail });
        } finally {
          confirming.delete(pluginId);
        }
        if (!allowed) {
          cancelledAt.set(key, now());
          return { answered: false };
        }
        const again = (await waiting(pluginId, runId)).requests.find(request => request.requestId === found.requestId);
        if (!again || JSON.stringify(again) !== shown) return fail('TARGET_UNAVAILABLE', 'The request changed while it was being confirmed');
      }
      if (!deps.resolve(found.requestId as string, decision)) return fail('TARGET_UNAVAILABLE', 'The request is no longer waiting');
      return { answered: true };
    },
  };
}

export type PluginTaskInteractions = ReturnType<typeof createPluginTaskInteractions>;
