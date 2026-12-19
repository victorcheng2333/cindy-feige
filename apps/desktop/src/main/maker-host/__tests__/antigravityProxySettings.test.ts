import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  normalizeAntigravityAutoCompactPct,
  normalizeAntigravityOrchestratorExecutor,
  normalizeAntigravityProxy,
  readAntigravityAutoCompactPctOverride,
  readAntigravityOrchestratorExecutorOverride,
  readAntigravityProxy,
  readAntigravityUseG1Credits,
  readAntigravityUseG1CreditsOverride,
  writeAntigravityAutoCompactPctOverride,
  writeAntigravityOrchestratorExecutorOverride,
  writeAntigravityProxy,
  writeAntigravityUseG1Credits,
} from '../antigravity-proxy-settings-store';
import { antigravityStateDir, removeAntigravityTaskState, retainAntigravityTaskState } from '../antigravity-state';

const mock = vi.hoisted(() => ({ root: '', owner: 'a' }));
vi.mock('../../appSessionState.js', () => ({
  ownerScopedUserDataPath: (...parts: string[]) => path.join(mock.root, mock.owner, ...parts),
}));

describe('Antigravity owner-scoped state', () => {
  beforeEach(() => { mock.root = mkdtempSync(path.join(tmpdir(), 'agy-proxy-test-')); mock.owner = 'a'; });
  afterEach(() => rmSync(mock.root, { recursive: true, force: true }));

  it('saves, replaces and clears the override for the current owner', () => {
    expect(readAntigravityProxy()).toBeUndefined();
    writeAntigravityProxy('http://proxy.example:7890');
    expect(readAntigravityProxy()).toBe('http://proxy.example:7890');
    mock.owner = 'b';
    expect(readAntigravityProxy()).toBeUndefined();
    mock.owner = 'a';
    writeAntigravityProxy('socks5://proxy.example:1080');
    expect(readAntigravityProxy()).toBe('socks5://proxy.example:1080');
    writeAntigravityProxy('');
    expect(readAntigravityProxy()).toBe('');
  });

  it('clears a deleted task only after its process exits and keeps the captured owner', async () => {
    const original = antigravityStateDir('task', 'project');
    mkdirSync(original, { recursive: true });
    const release = retainAntigravityTaskState('task');
    const removal = removeAntigravityTaskState('task');
    expect(existsSync(original)).toBe(true);
    mock.owner = 'b';
    const other = antigravityStateDir('task', 'project');
    mkdirSync(other, { recursive: true });
    release();
    await removal;
    expect(existsSync(original)).toBe(false);
    expect(existsSync(other)).toBe(true);
  });

  it('admits supported addresses but refuses credentials and non-proxy schemes', () => {
    expect(normalizeAntigravityProxy('  http://127.0.0.1:7890  ')).toBe('http://127.0.0.1:7890');
    expect(normalizeAntigravityProxy(' ')).toBe('');
    for (const invalid of ['http://person:secret@proxy.example', 'file:///tmp/proxy', 'https://proxy.example/config']) {
      expect(normalizeAntigravityProxy(invalid)).toBeUndefined();
    }
  });

  it('stores useG1Credits as a sparse owner-scoped override and removes it when reset to default', () => {
    vi.stubEnv('CINDY_AGY_USE_G1_CREDITS', '');
    try {
      expect(readAntigravityUseG1CreditsOverride()).toBeUndefined();
      expect(readAntigravityUseG1Credits()).toBe(false);

      writeAntigravityUseG1Credits(true);
      expect(readAntigravityUseG1CreditsOverride()).toBe(true);
      expect(readAntigravityUseG1Credits()).toBe(true);

      mock.owner = 'b';
      expect(readAntigravityUseG1CreditsOverride()).toBeUndefined();
      expect(readAntigravityUseG1Credits()).toBe(false);
      mock.owner = 'a';

      writeAntigravityUseG1Credits(false);
      expect(readAntigravityUseG1CreditsOverride()).toBeUndefined();
      expect(existsSync(path.join(mock.root, 'a', 'antigravity', 'settings.json'))).toBe(false);

      vi.stubEnv('CINDY_AGY_USE_G1_CREDITS', '1');
      expect(readAntigravityUseG1Credits()).toBe(true);
      writeAntigravityUseG1Credits(false);
      expect(readAntigravityUseG1CreditsOverride()).toBe(false);
      expect(readAntigravityUseG1Credits()).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('coexists orchestratorExecutorModel and useG1Credits as sparse overrides in settings.json', () => {
    expect(readAntigravityOrchestratorExecutorOverride()).toBeUndefined();
    expect(normalizeAntigravityOrchestratorExecutor(' bad id ')).toBeUndefined();
    expect(normalizeAntigravityOrchestratorExecutor('  ')).toBe('');

    writeAntigravityUseG1Credits(true);
    writeAntigravityOrchestratorExecutorOverride('gemini-4-hydrogen-medium');
    expect(readAntigravityUseG1CreditsOverride()).toBe(true);
    expect(readAntigravityOrchestratorExecutorOverride()).toBe('gemini-4-hydrogen-medium');

    writeAntigravityUseG1Credits(false);
    expect(readAntigravityOrchestratorExecutorOverride()).toBe('gemini-4-hydrogen-medium');
    expect(existsSync(path.join(mock.root, 'a', 'antigravity', 'settings.json'))).toBe(true);

    writeAntigravityOrchestratorExecutorOverride('');
    expect(readAntigravityOrchestratorExecutorOverride()).toBeUndefined();
    expect(existsSync(path.join(mock.root, 'a', 'antigravity', 'settings.json'))).toBe(false);
  });

  it('stores autoCompactPct as a sparse owner-scoped override within 50-95 and removes it on reset', () => {
    expect(readAntigravityAutoCompactPctOverride()).toBeNull();
    expect(normalizeAntigravityAutoCompactPct(49)).toBeUndefined();
    expect(normalizeAntigravityAutoCompactPct(96)).toBeUndefined();
    expect(normalizeAntigravityAutoCompactPct(80.5)).toBeUndefined();
    expect(normalizeAntigravityAutoCompactPct('80')).toBeUndefined();
    expect(normalizeAntigravityAutoCompactPct(null)).toBeNull();
    expect(normalizeAntigravityAutoCompactPct('')).toBeNull();
    expect(normalizeAntigravityAutoCompactPct(80)).toBe(80);

    writeAntigravityAutoCompactPctOverride(80);
    expect(readAntigravityAutoCompactPctOverride()).toBe(80);

    mock.owner = 'b';
    expect(readAntigravityAutoCompactPctOverride()).toBeNull();
    mock.owner = 'a';

    writeAntigravityAutoCompactPctOverride(null);
    expect(readAntigravityAutoCompactPctOverride()).toBeNull();
    expect(existsSync(path.join(mock.root, 'a', 'antigravity', 'settings.json'))).toBe(false);
  });
});
