import { readFileSync } from 'node:fs';

import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

/**
 * Runtime behaviour of the `SESSION_DISCARD_PROVISIONAL` handler (not a source-text assertion).
 *
 * Basis (2026-12-01, this fork's Agy review): Agy drafts are prewarmed, so typing in a new task
 * already starts agy and creates its per-task state folder. Clearing the input discarded the row
 * but left the folder: on one Mac 18 such folders (68 MB) had no task row, and nothing could ever
 * open or remove them. The controller draft path already removed the folder; this one did not.
 * Coverage gap: no test ran this handler. Minimal failing input: discard of a prewarmed draft.
 * Tier: unit. The handler is closed over inside `registerMakerIpc`; like
 * `orcaWorkerResumeCleanup.test.ts`, this slices its real source and runs it with injected
 * dependencies.
 */
describe('discarding an unsent draft', () => {
  const source = readFileSync(new URL('../register.ts', import.meta.url), 'utf8');
  const start = source.indexOf('    MAKER_INVOKE.SESSION_DISCARD_PROVISIONAL,');
  const handlerSource = source.slice(
    source.indexOf('async', start),
    source.indexOf('  ipcMain.handle(\n    MAKER_INVOKE.SESSION_COMMIT_PROVISIONAL,', start),
  ).trim().replace(/,\s*\);$/, '');

  function createHandler(options: { discarded?: boolean; ownerChanges?: boolean } = {}) {
    const { discarded = true, ownerChanges = false } = options;
    let owner = { id: 'owner-a' };
    const closeIfIdle = vi.fn(async () => { live = undefined; });
    let live: { isTurnRunning: () => boolean; closeIfIdle: typeof closeIfIdle } | undefined = {
      isTurnRunning: () => false,
      closeIfIdle,
    };
    const removeAntigravityTaskState = vi.fn(async () => undefined);
    const discardProvisionalSessionRow = vi.fn(async (_sessionId: string) => {
      if (ownerChanges) owner = { id: 'owner-b' };
      return discarded;
    });
    let provisional = true;
    const bindings = {
      requireSessionId: (value: unknown) => value as string,
      assertTrustedAppRendererEvent: () => undefined,
      isProvisionalSession: () => provisional,
      getCurrentDbClientSnapshot: () => owner,
      withSendToSessionLock: async (_id: string, run: () => Promise<boolean>) => run(),
      agentPrewarmer: { markUsed: vi.fn() },
      maker: { getSession: () => live },
      discardProvisionalSessionRow: vi.fn(async (sid: string) => {
        const result = await discardProvisionalSessionRow(sid);
        if (result) provisional = false;
        return result;
      }),
      removeAntigravityTaskState,
      log: { warn: vi.fn(), info: vi.fn() },
    };
    const js = ts.transpileModule(`return (${handlerSource});`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const handler = new Function(...Object.keys(bindings), js)(...Object.values(bindings)) as (
      event: unknown, sessionId: unknown,
    ) => Promise<{ discarded: boolean; remaining: boolean }>;
    return { handler, closeIfIdle, removeAntigravityTaskState };
  }

  it('removes the agy state a prewarmed draft created', async () => {
    const { handler, closeIfIdle, removeAntigravityTaskState } = createHandler();
    await expect(handler({}, 'draft-1')).resolves.toEqual({ discarded: true, remaining: false });
    expect(closeIfIdle).toHaveBeenCalled();
    expect(removeAntigravityTaskState).toHaveBeenCalledWith('draft-1');
  });

  it('keeps the state when the draft was sent meanwhile, or the account changed', async () => {
    const sent = createHandler({ discarded: false });
    await sent.handler({}, 'draft-1');
    expect(sent.removeAntigravityTaskState).not.toHaveBeenCalled();
    const switched = createHandler({ ownerChanges: true });
    await switched.handler({}, 'draft-1');
    expect(switched.removeAntigravityTaskState).not.toHaveBeenCalled();
  });
});
