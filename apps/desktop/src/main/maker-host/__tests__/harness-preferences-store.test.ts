import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../logger-adapter.js', () => ({
  desktopMakerLogger: { child: () => ({ info: vi.fn(), warn: vi.fn() }) },
}));

import { configureUserDataDir } from '../../userDataPath.js';
import {
  HarnessPreferenceError,
  onHarnessPreferencesChanged,
  readDisabledHarnesses,
  resetHarnessPreferences,
  selectableHarnesses,
  setHarnessEnabled,
} from '../harness-preferences-store.js';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-harness-preferences-'));
const file = path.join(tempRoot, 'harness-preferences.json');
configureUserDataDir(tempRoot);

const registered = ['claude-code', 'codex'] as const;

beforeEach(async () => {
  await resetHarnessPreferences();
});

afterAll(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('harness preferences', () => {
  it('hides a turned-off harness from new choices only, persists it, and notifies once per change', async () => {
    const changed = vi.fn();
    const off = onHarnessPreferencesChanged(changed);

    await setHarnessEnabled('codex', false, registered);
    expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toEqual({ disabled: ['codex'] });
    expect(selectableHarnesses(registered)).toEqual(['claude-code']);
    expect(registered).toEqual(['claude-code', 'codex']);

    await setHarnessEnabled('codex', false, registered);
    expect(changed).toHaveBeenCalledTimes(1);

    await setHarnessEnabled('codex', true, registered);
    expect(selectableHarnesses(registered)).toEqual(['claude-code', 'codex']);
    expect(changed).toHaveBeenCalledTimes(2);
    off();
  });

  it('refuses to turn off the last enabled registered harness but allows unregistered ones', async () => {
    await setHarnessEnabled('codex', false, registered);
    await expect(setHarnessEnabled('claude-code', false, registered)).rejects.toMatchObject({
      code: 'LAST_HARNESS',
    } satisfies Partial<HarnessPreferenceError>);
    expect([...readDisabledHarnesses()]).toEqual(['codex']);

    await setHarnessEnabled('pi', false, registered);
    expect([...readDisabledHarnesses()].sort()).toEqual(['codex', 'pi']);
  });

  it('keeps unknown future ids from a hand-edited file and never leaves the computer with no choice', () => {
    fs.writeFileSync(file, JSON.stringify({ disabled: ['claude-code', 'codex', 'future-harness', 'Bad Id', 42] }));
    expect([...readDisabledHarnesses()]).toEqual(['claude-code', 'codex', 'future-harness']);
    expect(selectableHarnesses(registered)).toEqual(['claude-code', 'codex']);
  });
});
