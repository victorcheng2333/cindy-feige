import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { workspaceForFile } from '../../test-related.mjs';
import { matchesAny } from '../../test-workspaces.mjs';

import {
  checkForkPreservation,
  compareFileVersions,
  formatPreservationReport,
  groupNodeTestFiles,
  isBlockingLoss,
  listForkTestFiles,
  parseArgs,
  parseNameStatus,
  planForkTests,
  resolveMergeSides,
  setupGitMergeSettings,
} from '../upstream-sync.mjs';

const SCRIPT = fileURLToPath(new URL('../upstream-sync.mjs', import.meta.url));

const PICKER_BASE = [
  'export function Picker(props) {',
  '  const remote = props.remoteAgentOptions && props.unifiedPanelActive && props.onDraftSelect',
  '    ? props.remoteAgentOptions',
  '    : undefined;',
  '  return render(remote);',
  '}',
  '',
].join('\n');

const PICKER_FORK = PICKER_BASE.replace(
  'props.remoteAgentOptions && props.unifiedPanelActive && props.onDraftSelect',
  'props.remoteAgentOptions && props.onDraftSelect',
);

const PICKER_UPSTREAM = [
  'export function Picker(props) {',
  '  const ready = useReady();',
  '  if (!ready) return null;',
  '      const remote = props.remoteAgentOptions && props.unifiedPanelActive && props.onDraftSelect',
  '        ? props.remoteAgentOptions',
  '        : undefined;',
  '      return render(remote);',
  '}',
  '',
].join('\n');

function git(cwd, args, options = {}) {
  return execFileSync(
    'git',
    ['-c', 'user.name=Fork Test', '-c', 'user.email=fork@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options },
  ).trim();
}

function write(repo, files) {
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(repo, file);
    if (content === null) {
      fs.rmSync(target, { force: true });
      continue;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}

function commitAll(repo, message) {
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '--allow-empty', '-m', message]);
  return git(repo, ['rev-parse', 'HEAD']);
}

function createForkRepo(t, { base, fork, upstream }) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-sync-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  git(repo, ['init', '-q', '-b', 'main']);
  write(repo, base);
  commitAll(repo, 'base');
  git(repo, ['checkout', '-q', '-b', 'upstream']);
  write(repo, upstream);
  commitAll(repo, 'upstream');
  git(repo, ['checkout', '-q', 'main']);
  write(repo, fork);
  commitAll(repo, 'fork');
  return repo;
}

function mergeWithResolution(repo, resolution) {
  spawnSync('git', ['-c', 'core.hooksPath=/dev/null', 'merge', '--no-ff', '--no-commit', 'upstream'], { cwd: repo });
  write(repo, resolution);
  git(repo, ['add', '-A']);
}

test('flags a fork fix that a conflict resolution replaced with the reindented upstream block', (t) => {
  const repo = createForkRepo(t, {
    base: { 'src/Picker.tsx': PICKER_BASE },
    fork: { 'src/Picker.tsx': PICKER_FORK },
    upstream: { 'src/Picker.tsx': PICKER_UPSTREAM },
  });
  mergeWithResolution(repo, { 'src/Picker.tsx': PICKER_UPSTREAM });

  const report = checkForkPreservation({ repo, ...resolveMergeSides(repo) });
  const [file] = report.files;

  assert.equal(file.path, 'src/Picker.tsx');
  assert.equal(file.kind, 'took-upstream');
  assert.equal(report.summary.blocking, 1);
});

test('reports the lost line and the revived condition when other upstream lines were kept', (t) => {
  const repo = createForkRepo(t, {
    base: { 'src/Picker.tsx': PICKER_BASE },
    fork: { 'src/Picker.tsx': PICKER_FORK },
    upstream: { 'src/Picker.tsx': PICKER_UPSTREAM },
  });
  const mixed = PICKER_UPSTREAM.replace('  const ready = useReady();\n', '  const ready = useReadyState();\n');
  mergeWithResolution(repo, { 'src/Picker.tsx': mixed });

  const report = checkForkPreservation({ repo, ...resolveMergeSides(repo) });
  const [file] = report.files;

  assert.equal(file.kind, 'lines');
  assert.deepEqual(file.lost.map((entry) => entry.text), [
    'const remote = props.remoteAgentOptions && props.onDraftSelect',
  ]);
  assert.deepEqual(file.revived.map((entry) => entry.text), [
    'const remote = props.remoteAgentOptions && props.unifiedPanelActive && props.onDraftSelect',
  ]);
  assert.equal(report.summary.blocking, 2);
  assert.match(formatPreservationReport(report), /fork 新增，合并后丢失\] fork 第 2 行/);
});

test('accepts a resolution that keeps the fork fix inside the reindented upstream block', (t) => {
  const repo = createForkRepo(t, {
    base: { 'src/Picker.tsx': PICKER_BASE },
    fork: { 'src/Picker.tsx': PICKER_FORK },
    upstream: { 'src/Picker.tsx': PICKER_UPSTREAM },
  });
  mergeWithResolution(repo, {
    'src/Picker.tsx': PICKER_UPSTREAM.replace(' && props.unifiedPanelActive', ''),
  });

  const report = checkForkPreservation({ repo, ...resolveMergeSides(repo) });

  assert.deepEqual(report.files, []);
  assert.equal(report.summary.blocking, 0);
  assert.match(formatPreservationReport(report), /没有发现 fork 改动丢失/);
});

test('checks a committed merge through --merge and exits non-zero on a loss', (t) => {
  const repo = createForkRepo(t, {
    base: { 'src/Picker.tsx': PICKER_BASE, 'src/other.ts': 'export const other = 1;\n' },
    fork: { 'src/Picker.tsx': PICKER_FORK },
    upstream: { 'src/Picker.tsx': PICKER_UPSTREAM, 'src/other.ts': 'export const other = 2;\n' },
  });
  mergeWithResolution(repo, { 'src/Picker.tsx': PICKER_UPSTREAM });
  git(repo, ['commit', '-q', '--no-edit']);

  const outcome = spawnSync(process.execPath, [SCRIPT, 'preserve', '--merge', 'HEAD'], { cwd: repo, encoding: 'utf8' });

  assert.equal(outcome.status, 1);
  assert.match(outcome.stdout, /整个文件采用了上游版本/);
  assert.match(outcome.stdout, /src\/Picker\.tsx/);
});

test('treats a fork line rewritten around a fork-only identifier as advisory', (t) => {
  const base = 'const caps = pick(agentKind);\nexport default caps;\n';
  const fork = "const caps = agentKind === 'antigravity' ? antigravityCaps : pick(agentKind);\nexport default caps;\n";
  const upstream = 'const caps = pick(effectiveKind);\nexport default caps;\n';
  const result = "const caps = effectiveKind === 'antigravity'\n  ? antigravityCaps\n  : pick(effectiveKind);\nexport default caps;\n";

  const comparison = compareFileVersions({ base, fork, upstream, result });

  assert.equal(comparison.lost.length, 1);
  assert.ok(comparison.lost[0].rewrittenWith.includes('antigravityCaps'));
});

test('keeps a line both sides added as advisory instead of hiding it', () => {
  const base = 'a();\n';
  const fork = 'a();\nregisterFeature();\n';
  const upstream = 'a();\nregisterFeature();\n';

  const comparison = compareFileVersions({ base, fork, upstream, result: upstream });

  assert.equal(comparison.lost.length, 1);
  assert.equal(comparison.lost[0].sharedWithUpstream, true);
  assert.equal(isBlockingLoss(comparison.lost[0]), false);
});

test('keeps a dropped call site blocking when the fork identifier only survives in an unchanged declaration', () => {
  const base = 'type Props = { a: number };\nrender(<View a={1} />);\n';
  const fork = 'type Props = { a: number; allowShared?: boolean };\nrender(<View a={1} allowShared={true} />);\n';
  const upstream = 'type Props = { a: number };\nrender(<View a={2} />);\n';
  const result = 'type Props = { a: number; allowShared?: boolean };\nrender(<View a={2} />);\n';

  const comparison = compareFileVersions({ base, fork, upstream, result });

  assert.equal(comparison.lost.length, 1);
  assert.equal(isBlockingLoss(comparison.lost[0]), true);
});

test('blocks a resolution that still contains conflict markers', (t) => {
  const repo = createForkRepo(t, {
    base: { 'src/Picker.tsx': PICKER_BASE },
    fork: { 'src/Picker.tsx': PICKER_FORK },
    upstream: { 'src/Picker.tsx': PICKER_UPSTREAM },
  });
  mergeWithResolution(repo, { 'src/Picker.tsx': `<<<<<<< HEAD\n${PICKER_FORK}=======\n${PICKER_UPSTREAM}>>>>>>> upstream\n` });

  const report = checkForkPreservation({ repo, ...resolveMergeSides(repo) });

  assert.deepEqual(report.files.map((file) => file.kind), ['conflict-markers']);
  assert.equal(report.summary.blocking, 1);
});

test('refuses to check while conflicts are still unresolved', (t) => {
  const repo = createForkRepo(t, {
    base: { 'src/Picker.tsx': PICKER_BASE },
    fork: { 'src/Picker.tsx': PICKER_FORK },
    upstream: { 'src/Picker.tsx': PICKER_UPSTREAM },
  });
  spawnSync('git', ['-c', 'core.hooksPath=/dev/null', 'merge', '--no-ff', '--no-commit', 'upstream'], { cwd: repo });

  assert.throws(() => checkForkPreservation({ repo, ...resolveMergeSides(repo) }), /未解决的冲突文件/);
});

test('flags a file the fork deleted that the merge brought back', (t) => {
  const repo = createForkRepo(t, {
    base: { 'src/legacy.ts': 'export const legacyValue = 1;\n' },
    fork: { 'src/legacy.ts': null },
    upstream: { 'src/legacy.ts': 'export const legacyValue = 2;\n' },
  });
  mergeWithResolution(repo, { 'src/legacy.ts': 'export const legacyValue = 2;\n' });

  const report = checkForkPreservation({ repo, ...resolveMergeSides(repo) });

  assert.deepEqual(report.files.map((file) => [file.path, file.kind]), [['src/legacy.ts', 'revived-file']]);
});

test('follows an upstream rename when looking for fork lines', (t) => {
  const body = Array.from({ length: 12 }, (_, index) => `export const value${index} = ${index};`).join('\n');
  const repo = createForkRepo(t, {
    base: { 'src/old.ts': `${body}\n` },
    fork: { 'src/old.ts': `${body}\nexport const forkFeatureFlag = true;\n` },
    upstream: { 'src/old.ts': null, 'src/new.ts': `${body}\n` },
  });
  mergeWithResolution(repo, {});

  const report = checkForkPreservation({ repo, ...resolveMergeSides(repo) });

  assert.equal(fs.readFileSync(path.join(repo, 'src/new.ts'), 'utf8').includes('forkFeatureFlag'), true);
  assert.deepEqual(report.files, []);
});

test('parses rename entries from name-status output', () => {
  assert.deepEqual(parseNameStatus('M\0a.ts\0R087\0old.ts\0new.ts\0A\0b.ts\0'), [
    { status: 'M', basePath: 'a.ts', path: 'a.ts' },
    { status: 'R', basePath: 'old.ts', path: 'new.ts' },
    { status: 'A', basePath: null, path: 'b.ts' },
  ]);
});

test('setup enables zdiff3 and rerere without auto staging', (t) => {
  const repo = createForkRepo(t, { base: { 'a.txt': 'a\n' }, fork: {}, upstream: {} });

  setupGitMergeSettings(repo);
  const again = setupGitMergeSettings(repo);

  assert.equal(git(repo, ['config', '--local', '--get', 'merge.conflictStyle']), 'zdiff3');
  assert.equal(git(repo, ['config', '--local', '--get', 'rerere.enabled']), 'true');
  assert.equal(git(repo, ['config', '--local', '--get', 'rerere.autoUpdate']), 'false');
  assert.ok(again.every((item) => item.changed === false));
});

test('lists test files the fork added or changed relative to the upstream ref', (t) => {
  const repo = createForkRepo(t, {
    base: { 'src/a.test.ts': 'base\n', 'src/b.test.ts': 'base\n', 'src/c.ts': 'base\n' },
    fork: { 'src/a.test.ts': 'fork\n', 'src/new.test.tsx': 'fork\n', 'src/c.ts': 'fork\n' },
    upstream: {},
  });

  const files = listForkTestFiles(repo, 'upstream', (file) => /\.test\.[jt]sx?$/.test(file));

  assert.deepEqual(files, ['src/a.test.ts', 'src/new.test.tsx']);
});

test('rejects unknown arguments and options without values', () => {
  assert.throws(() => parseArgs(['preserve', '--bogus']), /未知参数/);
  assert.throws(() => parseArgs(['preserve', '--merge']), /需要一个参数/);
  assert.deepEqual(parseArgs(['tests', '--list', '--against', 'upstream/main']), {
    command: 'tests',
    list: true,
    against: 'upstream/main',
  });
});

test('routes host, Cindy Chrome and root script tests to their node:test commands', () => {
  const groups = groupNodeTestFiles([
    'apps/host/src/sessions.test.mjs',
    'plugins/cindy-chrome/tests/engine.test.mjs',
    'scripts/fork/__tests__/upstream-sync.test.mjs',
    'apps/desktop/src/a.test.ts',
  ]);

  assert.deepEqual(
    [...groups].map(([group, files]) => [group.name, files]),
    [
      ['apps/host', ['src/sessions.test.mjs']],
      ['plugins/cindy-chrome', ['tests/engine.test.mjs']],
      ['仓库根脚本', ['scripts/fork/__tests__/upstream-sync.test.mjs']],
    ],
  );
});

test('routes fork tests to the tier that owns them and lists the rest as unrun', () => {
  const workspaces = [
    {
      cwd: 'apps/desktop',
      tiers: {
        unit: { status: 'required', exclude: ['**/*.e2e.test.ts', 'src/main/localDb/**', '**/*.guard.test.ts'] },
        guard: { status: 'required', include: ['**/*.guard.test.ts'] },
        db: { status: 'manual', include: ['src/main/localDb/**/*.test.ts'] },
        e2e: { status: 'manual', include: ['**/*.e2e.test.ts'] },
      },
    },
    { cwd: 'apps/host', tiers: { unit: { status: 'notApplicable' } } },
  ];

  const plan = planForkTests({
    files: [
      'apps/desktop/src/a.test.ts',
      'apps/desktop/src/b.guard.test.ts',
      'apps/desktop/src/main/localDb/__tests__/c.test.ts',
      'apps/desktop/src/d.e2e.test.ts',
      'apps/host/src/sessions.test.mjs',
    ],
    workspaces,
    workspaceForFile,
    matchesAny,
  });

  assert.deepEqual(
    [...plan.vitestPlans].map(([tier, byCwd]) => [tier, Object.fromEntries(byCwd)]),
    [
      ['unit', { 'apps/desktop': ['apps/desktop/src/a.test.ts'] }],
      ['guard', { 'apps/desktop': ['apps/desktop/src/b.guard.test.ts'] }],
      ['db', { 'apps/desktop': ['apps/desktop/src/main/localDb/__tests__/c.test.ts'] }],
    ],
  );
  assert.deepEqual([...plan.nodeGroups].map(([group, files]) => [group.name, files]), [['apps/host', ['src/sessions.test.mjs']]]);
  assert.deepEqual(plan.unrun, ['apps/desktop/src/d.e2e.test.ts']);
});
