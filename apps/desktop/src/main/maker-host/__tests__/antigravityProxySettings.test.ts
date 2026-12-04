import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  normalizeAntigravityOrchestratorExecutor,
  normalizeAntigravityProxy,
  readAntigravityOrchestratorExecutorOverride,
  readAntigravityProxy,
  readAntigravityUseG1Credits,
  readAntigravityUseG1CreditsOverride,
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

  // Unit: a saved or deliberately cleared proxy must survive reads, without
  // sharing the value between Cindy accounts.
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

  // Unit: removing a live task before its native subprocess exits can lose state or recreate the directory.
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

  // Tier: unit. Production entries: `readAntigravityUseG1Credits*` / `writeAntigravityUseG1Credits`.
  // Gap: sparse override semantics (default false, owner isolation, delete file on reset, env fallback).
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

      // Resetting back to default removes the override file cleanly.
      writeAntigravityUseG1Credits(false);
      expect(readAntigravityUseG1CreditsOverride()).toBeUndefined();
      expect(existsSync(path.join(mock.root, 'a', 'antigravity', 'settings.json'))).toBe(false);

      // Env fallback applies when uncustomized, and explicit false overrides env.
      vi.stubEnv('CINDY_AGY_USE_G1_CREDITS', '1');
      expect(readAntigravityUseG1Credits()).toBe(true);
      writeAntigravityUseG1Credits(false);
      expect(readAntigravityUseG1CreditsOverride()).toBe(false);
      expect(readAntigravityUseG1Credits()).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // 测试价值
  // - 生产入口与可观察结果：writeAntigravityOrchestratorExecutorOverride / writeAntigravityUseG1Credits；
  //   验证两个设置项共享 settings.json 时互不覆盖，清空其中一项保留另一项，全部清空时删除文件。
  // - Bug／规则依据：configuration-and-overrides.md §2 稀疏 override 契约。
  // - 现有覆盖缺口：原测试仅覆盖单键 useG1Credits。
  // - 最小失败输入：先设 useG1Credits=true 再写 orchestratorExecutorModel，若覆写整文件会丢掉前者。
  // - tier：unit（临时目录隔离存储）。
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
});
