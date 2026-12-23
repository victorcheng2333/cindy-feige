import { describe, expect, it, vi } from 'vitest';
import { handlePluginTaskRequest, validPluginTaskRequest } from '../taskSlot.js';
import type { InstalledGhost } from '../../../shared/ghost.js';

const ghost = { enabled: true, taskCapabilityApproved: true, approval: { state: 'approved', revision: 'r' }, manifest: { agent: { tasks: true } } } as InstalledGhost;
const send = { type: 'tasks-request', kind: 'send', taskId: 'task', requestKey: 'send', expectedRevision: 1, text: 'Compare them' };

describe('plugin task quotes', () => {
  it('advertises quoted messages and forwards the flag from an approved plugin', async () => {
    const handler = vi.fn(async () => ({ runId: 'r' }));
    const deps = { getGhost: () => ghost, handler, isCurrent: () => true };
    expect(await handlePluginTaskRequest('p', { type: 'tasks-request', kind: 'capabilities' }, deps))
      .toMatchObject({ ok: true, data: { messageQuotes: true, messageQuotesInline: true, messageContext: true } });
    expect(await handlePluginTaskRequest('p', { ...send, quotesEncoded: true }, deps)).toEqual({ ok: true, data: { runId: 'r' } });
    expect(handler).toHaveBeenLastCalledWith('p', { ...send, quotesEncoded: true });
  });

  it('only accepts a bounded source title on send and advertises support', async () => {
    const handler = vi.fn(async () => ({ runId: 'r' }));
    const deps = { getGhost: () => ghost, handler, isCurrent: () => true };
    expect(await handlePluginTaskRequest('p', { type: 'tasks-request', kind: 'capabilities' }, deps))
      .toMatchObject({ ok: true, data: { sourceTitle: true } });
    const request = { ...send, sourceTitle: 'x'.repeat(80) };
    await handlePluginTaskRequest('p', request, deps);
    expect(handler).toHaveBeenCalledWith('p', request);
    for (const sourceTitle of [' ', null, 3, {}, 'x'.repeat(81)]) {
      expect(validPluginTaskRequest({ ...send, sourceTitle })).toBe(false);
    }
    expect(validPluginTaskRequest({ type: 'tasks-request', kind: 'create', requestKey: 'c', title: 't', sourceTitle: 'x' })).toBe(false);
  });

  it('accepts only a true flag on tasks.send', () => {
    expect(validPluginTaskRequest({ ...send, quotesEncoded: true })).toBe(true);
    expect(validPluginTaskRequest(send)).toBe(true);
    for (const quotesEncoded of [false, 'true', 1, null]) {
      expect(validPluginTaskRequest({ ...send, quotesEncoded })).toBe(false);
    }
    expect(validPluginTaskRequest({ type: 'tasks-request', kind: 'create', requestKey: 'c', title: 't', quotesEncoded: true })).toBe(false);
  });

  it('refuses the flag from a plugin without task approval', async () => {
    const handler = vi.fn(async () => ({ runId: 'r' }));
    const unapproved = { ...ghost, taskCapabilityApproved: undefined } as InstalledGhost;
    const result = await handlePluginTaskRequest('p', { ...send, quotesEncoded: true }, { getGhost: () => unapproved, handler, isCurrent: () => true });
    expect(result).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(handler).not.toHaveBeenCalled();
  });
});
