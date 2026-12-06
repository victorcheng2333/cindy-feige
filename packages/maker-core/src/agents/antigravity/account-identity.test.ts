import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { emailFromAgyLog, readAgyLogEmail, readAgyRunEmail } from './account-identity.js';

// Unit: the Agy account email shown in settings and the model picker comes only from agy's own
// run log. A changed log format must read as "no identity", never as a wrong one.
describe('emailFromAgyLog', () => {
  it('reads the signed-in account from either log line', () => {
    expect(emailFromAgyLog('I1205 OAuth: authenticated successfully as person@example.com\n')).toBe('person@example.com');
    expect(emailFromAgyLog('applyAuthResult: email=person@example.com, tier=ultra')).toBe('person@example.com');
  });

  it('uses the last sign-in of the run', () => {
    const log = [
      'OAuth: authenticated successfully as first@example.com',
      'OAuth: authenticated successfully as second@example.com',
    ].join('\n');
    expect(emailFromAgyLog(log)).toBe('second@example.com');
  });

  it('ignores text that is not a plain email address', () => {
    expect(emailFromAgyLog('OAuth: authenticated successfully as <redacted>')).toBeUndefined();
    expect(emailFromAgyLog('OAuth: authenticated successfully as user@localhost')).toBeUndefined();
    expect(emailFromAgyLog(`OAuth: authenticated successfully as ${'a'.repeat(250)}@example.com`)).toBeUndefined();
    expect(emailFromAgyLog('no sign-in here')).toBeUndefined();
    expect(emailFromAgyLog(undefined)).toBeUndefined();
  });
});

describe('readAgyLogEmail', () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('reads a run log and treats a missing log as no identity', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'agy-log-'));
    const file = path.join(dir, 'acp.log');
    await writeFile(file, 'startup\nOAuth: authenticated successfully as person@example.com\n');
    await expect(readAgyLogEmail(file, { attempts: 1 })).resolves.toBe('person@example.com');
    await expect(readAgyLogEmail(path.join(dir, 'missing.log'), { attempts: 1 })).resolves.toBeUndefined();
  });
});

describe('readAgyRunEmail', () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  // Regression: with --process-per-session the sign-in line is only in the session worker's log
  // (acp.log.<pid>), so reading the main log alone never found the email (agy 1.5.25).
  it('finds the sign-in in a session worker log next to the main log', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'agy-run-'));
    await writeFile(path.join(dir, 'acp.log'), 'main process started\n');
    await writeFile(path.join(dir, 'acp.log.15658'), 'worker\nOAuth: authenticated successfully as person@example.com\n');
    await writeFile(path.join(dir, 'other.log'), 'OAuth: authenticated successfully as other@example.com\n');
    await expect(readAgyRunEmail(dir, { attempts: 1 })).resolves.toBe('person@example.com');
  });

  it('ignores unrelated logs and missing folders', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'agy-run-'));
    await writeFile(path.join(dir, 'cli-1.log'), 'OAuth: authenticated successfully as other@example.com\n');
    await expect(readAgyRunEmail(dir, { attempts: 1 })).resolves.toBeUndefined();
    await expect(readAgyRunEmail(path.join(dir, 'missing'), { attempts: 1 })).resolves.toBeUndefined();
  });
});
