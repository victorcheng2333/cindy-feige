import { afterEach, describe, expect, it, vi } from 'vitest';

import { validPluginTaskRequest } from '../../cindy-brain/taskSlot.js';
import { runPluginTaskCall, setPluginTaskCallRunner, taskAnswersOfferCall } from '../pluginTaskCall.js';

const answer = [
  '```cindy-ui',
  '{"version":1,"seq":1,"op":"create","id":"b","kind":"button","props":{"label":"Send","call":{"plugin":"mail","tool":"send","args":{"to":"team","body":{"ref":"note"}}}}}',
  '```',
].join('\n');
const call = { plugin: 'mail', tool: 'send', args: { to: 'team', body: 'hello' } };

afterEach(() => setPluginTaskCallRunner(null));

describe('plugin buttons from the side panel', () => {
  it('matches only a button the answer offers, with its fixed arguments unchanged', () => {
    expect(taskAnswersOfferCall([answer], call)).toBe(true);
    expect(taskAnswersOfferCall([answer], { ...call, args: { to: 'everyone', body: 'hello' } })).toBe(false);
    expect(taskAnswersOfferCall([answer], { ...call, args: { to: 'team', body: 'hello', cc: 'x' } })).toBe(false);
    expect(taskAnswersOfferCall([answer], { ...call, tool: 'delete' })).toBe(false);
    expect(taskAnswersOfferCall([answer], { ...call, namespace: 'other' })).toBe(false);
    expect(taskAnswersOfferCall(['no buttons here'], call)).toBe(false);
  });

  it('runs an offered button through the app\'s own call path', async () => {
    const runner = vi.fn(async () => ({ ok: true as const, result: { id: 1 } }));
    setPluginTaskCallRunner(runner);
    await expect(runPluginTaskCall(async () => [answer], 'chrome', 't', call)).resolves.toEqual({ ok: true, result: { id: 1 } });
    expect(runner).toHaveBeenCalledWith('plugin:chrome', 't', call);
  });

  it('never runs a button no answer offers', async () => {
    const runner = vi.fn();
    setPluginTaskCallRunner(runner);
    await expect(runPluginTaskCall(async () => [], 'chrome', 't', call)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(runner).not.toHaveBeenCalled();
  });

  it('reports a failed run without its internal error', async () => {
    setPluginTaskCallRunner(async () => { throw new Error('ANSWER_CALL_REMOTE_UNSUPPORTED'); });
    await expect(runPluginTaskCall(async () => [answer], 'chrome', 't', call)).resolves.toEqual({ ok: false, message: '' });
  });

  it('accepts only a well formed call', () => {
    const request = { type: 'tasks-request', kind: 'callPlugin', taskId: 't', call };
    expect(validPluginTaskRequest(request)).toBe(true);
    expect(validPluginTaskRequest({ ...request, call: { tool: 'send' } })).toBe(false);
    expect(validPluginTaskRequest({ ...request, call: { ...call, extra: 1 } })).toBe(false);
    expect(validPluginTaskRequest({ ...request, call: undefined })).toBe(false);
    expect(validPluginTaskRequest({ ...request, taskId: undefined })).toBe(false);
  });
});
