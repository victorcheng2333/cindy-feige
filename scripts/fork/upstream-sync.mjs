import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

export const GIT_MERGE_SETTINGS = Object.freeze([
  ['merge.conflictStyle', 'zdiff3'],
  ['rerere.enabled', 'true'],
  ['rerere.autoUpdate', 'false'],
]);

export const MIN_SIGNAL_LENGTH = 6;

const IGNORED_PATHS = new Set(['pnpm-lock.yaml']);
const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.icns', '.pdf', '.zip', '.gz', '.tgz',
  '.woff', '.woff2', '.ttf', '.otf', '.mp3', '.mp4', '.mov', '.wav', '.webm', '.node',
  '.dylib', '.so', '.dll', '.exe', '.wasm', '.car', '.jar', '.keystore', '.p12', '.sqlite',
]);

function runGit(repo, args, options = {}) {
  return execFileSync('git', args, {
    cwd: repo,
    encoding: options.binary ? null : 'utf8',
    input: options.input,
    maxBuffer: 1 << 30,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function tryGit(repo, args) {
  try {
    return runGit(repo, args).trim();
  } catch {
    return null;
  }
}

export function normalizeLine(line) {
  return line.replace(/\s+/g, '');
}

export function isSignalLine(key) {
  return key.length >= MIN_SIGNAL_LENGTH && /[\p{L}\p{N}]/u.test(key);
}

export function isCheckedPath(file) {
  if (IGNORED_PATHS.has(path.posix.basename(file))) return false;
  return !BINARY_EXTENSIONS.has(path.posix.extname(file).toLowerCase());
}

function countLines(text) {
  const counts = new Map();
  const firstLine = new Map();
  if (text == null) return { counts, firstLine };
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    const key = normalizeLine(line);
    if (!isSignalLine(key)) return;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (!firstLine.has(key)) firstLine.set(key, { number: index + 1, text: line.trim() });
  });
  return { counts, firstLine };
}

export function compareFileVersions({ base, fork, upstream, result }) {
  const b = countLines(base);
  const f = countLines(fork);
  const u = countLines(upstream);
  const r = countLines(result);
  const lost = [];
  const revived = [];
  for (const [key, forkCount] of f.counts) {
    const baseCount = b.counts.get(key) ?? 0;
    if (forkCount <= baseCount) continue;
    const expected = forkCount - baseCount + Math.min(u.counts.get(key) ?? 0, baseCount);
    const missing = expected - (r.counts.get(key) ?? 0);
    if (missing > 0) lost.push({ key, missing, ...f.firstLine.get(key) });
  }
  for (const [key, baseCount] of b.counts) {
    const forkCount = f.counts.get(key) ?? 0;
    if (forkCount >= baseCount) continue;
    const expected = Math.max(0, forkCount + (u.counts.get(key) ?? 0) - baseCount);
    const extra = (r.counts.get(key) ?? 0) - expected;
    if (extra > 0) revived.push({ key, extra, ...(r.firstLine.get(key) ?? b.firstLine.get(key)) });
  }
  const forkOnlyIdentifiers = new Set();
  const baseIdentifiers = collectIdentifiers(base);
  for (const identifier of collectIdentifiers(fork)) {
    if (!baseIdentifiers.has(identifier)) forkOnlyIdentifiers.add(identifier);
  }
  const resultIdentifiers = collectIdentifiers(result);
  for (const entry of lost) {
    const kept = [...collectIdentifiers(entry.text)].filter(
      (identifier) => forkOnlyIdentifiers.has(identifier) && resultIdentifiers.has(identifier),
    );
    if (kept.length > 0) entry.rewrittenWith = kept.slice(0, 3);
  }
  const byLine = (a, z) => a.number - z.number;
  return { lost: lost.sort(byLine), revived: revived.sort(byLine) };
}

const IDENTIFIER_PATTERN = /[A-Za-z_$][\w$]{3,}/g;

function collectIdentifiers(text) {
  return new Set(text == null ? [] : text.match(IDENTIFIER_PATTERN) ?? []);
}

export function parseNameStatus(output) {
  const tokens = output.split('\0');
  const changes = [];
  for (let index = 0; index < tokens.length; ) {
    const status = tokens[index];
    if (!status) {
      index += 1;
      continue;
    }
    if (status.startsWith('R') || status.startsWith('C')) {
      changes.push({ status: status[0], basePath: tokens[index + 1], path: tokens[index + 2] });
      index += 3;
    } else {
      const file = tokens[index + 1];
      changes.push({ status: status[0], basePath: status[0] === 'A' ? null : file, path: file });
      index += 2;
    }
  }
  return changes;
}

function nameStatus(repo, from, to) {
  return parseNameStatus(runGit(repo, ['diff', '--name-status', '-z', '-M', '--no-color', from, to]));
}

function listTree(repo, rev) {
  const tree = new Map();
  const output = runGit(repo, ['ls-tree', '-r', '-z', '--full-tree', rev]);
  for (const entry of output.split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    const [, type, oid] = entry.slice(0, tab).split(' ');
    if (type === 'blob') tree.set(entry.slice(tab + 1), oid);
  }
  return tree;
}

function readBlobs(repo, oids) {
  const unique = [...new Set(oids.filter(Boolean))];
  const blobs = new Map();
  if (unique.length === 0) return blobs;
  const output = runGit(repo, ['cat-file', '--batch'], { input: `${unique.join('\n')}\n`, binary: true });
  let offset = 0;
  while (offset < output.length) {
    const headerEnd = output.indexOf(0x0a, offset);
    const header = output.subarray(offset, headerEnd).toString('utf8').split(' ');
    offset = headerEnd + 1;
    if (header[1] === 'missing') continue;
    const size = Number(header[2]);
    const body = output.subarray(offset, offset + size);
    offset += size + 1;
    blobs.set(header[0], body.includes(0) ? null : body.toString('utf8'));
  }
  return blobs;
}

function createResultReader(repo, resultRev) {
  if (resultRev) {
    const tree = listTree(repo, resultRev);
    return {
      label: resultRev,
      tree,
      has: (file) => tree.has(file),
      files: () => [...tree.keys()],
      read: (file, blobs) => (tree.has(file) ? blobs.get(tree.get(file)) ?? null : null),
      oid: (file) => tree.get(file),
    };
  }
  const read = (file) => {
    try {
      const buffer = fs.readFileSync(path.join(repo, file));
      return buffer.includes(0) ? null : buffer.toString('utf8');
    } catch {
      return null;
    }
  };
  return {
    label: 'working tree',
    tree: null,
    has: (file) => fs.existsSync(path.join(repo, file)),
    files: () => runGit(repo, ['ls-files', '-z']).split('\0').filter(Boolean),
    read: (file) => read(file),
    oid: () => null,
  };
}

export function resolveMergeSides(repo, { merge } = {}) {
  if (merge) {
    const commit = runGit(repo, ['rev-parse', '--verify', `${merge}^{commit}`]).trim();
    const parents = runGit(repo, ['rev-list', '--parents', '-n', '1', commit]).trim().split(' ').slice(1);
    if (parents.length !== 2) throw new Error(`${merge} 不是双亲合并提交`);
    return { fork: parents[0], upstream: parents[1], result: commit };
  }
  const mergeHead = tryGit(repo, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
  if (mergeHead) {
    return { fork: runGit(repo, ['rev-parse', 'HEAD']).trim(), upstream: mergeHead, result: null };
  }
  return resolveMergeSides(repo, { merge: 'HEAD' });
}

export function checkForkPreservation({ repo, fork, upstream, result }) {
  const base = runGit(repo, ['merge-base', fork, upstream]).trim();
  const forkChanges = nameStatus(repo, base, fork).filter((change) => isCheckedPath(change.path));
  const upstreamByBase = new Map();
  for (const change of nameStatus(repo, base, upstream)) {
    upstreamByBase.set(change.basePath ?? change.path, change);
  }
  const baseTree = listTree(repo, base);
  const forkTree = listTree(repo, fork);
  const upstreamTree = listTree(repo, upstream);
  const resultReader = createResultReader(repo, result);

  const plans = forkChanges.map((change) => {
    const upstreamChange = upstreamByBase.get(change.basePath ?? change.path);
    const upstreamPath = upstreamChange
      ? upstreamChange.status === 'D' ? null : upstreamChange.path
      : change.basePath ?? change.path;
    let resultPath = change.path;
    if (change.status === 'D') {
      resultPath = upstreamPath;
    } else if (upstreamChange?.status === 'R' && change.status !== 'R' && !resultReader.has(change.path)) {
      resultPath = upstreamChange.path;
    }
    return { change, upstreamPath, resultPath };
  });

  const oids = [];
  for (const { change, upstreamPath, resultPath } of plans) {
    if (change.basePath) oids.push(baseTree.get(change.basePath));
    if (change.status !== 'D') oids.push(forkTree.get(change.path));
    if (upstreamPath) oids.push(upstreamTree.get(upstreamPath));
    if (resultPath && resultReader.tree) oids.push(resultReader.oid(resultPath));
  }
  const blobs = readBlobs(repo, oids);
  const blobText = (tree, file) => (file && tree.has(file) ? blobs.get(tree.get(file)) ?? null : null);

  const files = [];
  let differing = 0;
  for (const { change, upstreamPath, resultPath } of plans) {
    if (change.status === 'D') {
      if (resultPath && resultReader.has(resultPath)) {
        files.push({ path: resultPath, kind: 'revived-file', lost: [], revived: [] });
      }
      continue;
    }
    const forkText = blobText(forkTree, change.path);
    if (forkText == null) continue;
    const resultText = resultPath ? resultReader.read(resultPath, blobs) : null;
    if (resultText === forkText) continue;
    differing += 1;
    const baseText = blobText(baseTree, change.basePath);
    const upstreamText = blobText(upstreamTree, upstreamPath);
    if (resultText != null && upstreamText != null && resultText === upstreamText && baseText != null) {
      files.push({ path: resultPath, kind: 'took-upstream', lost: [], revived: [] });
      continue;
    }
    if (resultText == null && !resultReader.has(change.path)) {
      const { lost } = compareFileVersions({ base: baseText, fork: forkText, upstream: upstreamText, result: null });
      if (lost.length > 0) files.push({ path: change.path, kind: 'missing-file', lost, revived: [] });
      continue;
    }
    const { lost, revived } = compareFileVersions({
      base: baseText,
      fork: forkText,
      upstream: upstreamText,
      result: resultText,
    });
    if (lost.length > 0 || revived.length > 0) {
      files.push({ path: resultPath ?? change.path, forkPath: change.path, kind: 'lines', lost, revived });
    }
  }

  annotateMovedLines({ repo, files, resultReader, upstreamChanges: [...upstreamByBase.values()] });

  return {
    base,
    fork,
    upstream,
    result: result ?? null,
    checkedFiles: forkChanges.length,
    differingFiles: differing,
    files,
    summary: summarize(files),
  };
}

function annotateMovedLines({ repo, files, resultReader, upstreamChanges }) {
  const pending = files.filter((file) => file.lost.length > 0);
  if (pending.length === 0) return;
  const candidates = new Set(
    upstreamChanges.filter((change) => change.status !== 'D').map((change) => change.path),
  );
  for (const file of files) candidates.add(file.path);
  const candidateList = [...candidates].filter((file) => isCheckedPath(file) && resultReader.has(file));
  const blobs = resultReader.tree ? readBlobs(repo, candidateList.map((file) => resultReader.oid(file))) : null;
  const locations = new Map();
  for (const candidate of candidateList) {
    const text = resultReader.read(candidate, blobs);
    if (text == null) continue;
    text.split(/\r?\n/).forEach((line, index) => {
      const key = normalizeLine(line);
      if (!isSignalLine(key)) return;
      if (!locations.has(key)) locations.set(key, []);
      const list = locations.get(key);
      if (list.length < 3) list.push({ path: candidate, number: index + 1 });
    });
  }
  for (const file of pending) {
    for (const entry of file.lost) {
      const elsewhere = (locations.get(entry.key) ?? []).filter((location) => location.path !== file.path);
      if (elsewhere.length > 0) entry.movedTo = elsewhere;
    }
  }
}

export function isBlockingLoss(entry) {
  return !entry.movedTo && !entry.rewrittenWith;
}

function summarize(files) {
  let blocking = 0;
  let advisory = 0;
  const blockingFiles = new Set();
  for (const file of files) {
    let fileBlocking = file.kind === 'revived-file' || file.kind === 'took-upstream' ? 1 : 0;
    for (const entry of file.lost) {
      if (isBlockingLoss(entry)) fileBlocking += 1;
      else advisory += 1;
    }
    fileBlocking += file.revived.length;
    if (fileBlocking > 0) blockingFiles.add(file.path);
    blocking += fileBlocking;
  }
  return { blocking, advisory, blockingFiles: blockingFiles.size };
}

const short = (rev) => (rev ? rev.slice(0, 10) : '工作区');

export function formatPreservationReport(report) {
  const { summary } = report;
  const lines = [
    `fork 改动保留检查：基线 ${short(report.base)}，fork ${short(report.fork)}，上游 ${short(report.upstream)}，结果 ${short(report.result)}`,
    `fork 改过 ${report.checkedFiles} 个文件，其中 ${report.differingFiles} 个的合并结果和 fork 版本不同。`,
  ];
  if (summary.blocking === 0 && summary.advisory === 0) {
    lines.push('没有发现 fork 改动丢失。');
    return lines.join('\n');
  }
  lines.push(
    `必须逐条说明：${summary.blocking} 处，分布在 ${summary.blockingFiles} 个文件；仅供参考（看起来已改写或移走）：${summary.advisory} 处。`,
  );
  if (summary.blocking > 0) {
    lines.push('必须说明的每一处：要么写明为什么有意放弃，要么把 fork 的写法恢复回来。');
  }
  const advisoryLines = [];
  for (const file of report.files) {
    const fileLines = [];
    if (file.kind === 'revived-file') fileLines.push('  [fork 删掉的文件，合并后又回来了]');
    if (file.kind === 'took-upstream') fileLines.push('  [整个文件采用了上游版本，fork 在这个文件里的改动全部放弃]');
    if (file.kind === 'missing-file') fileLines.push('  [fork 改过的文件在合并结果里不见了]');
    for (const entry of file.lost.filter(isBlockingLoss)) {
      fileLines.push(`  [fork 新增，合并后丢失] fork 第 ${entry.number} 行：${entry.text}`);
    }
    for (const entry of file.revived) {
      fileLines.push(`  [fork 删掉的写法，合并后又出现] 结果第 ${entry.number} 行：${entry.text}`);
    }
    if (fileLines.length > 0) lines.push('', `== ${file.path}`, ...fileLines);
    for (const entry of file.lost.filter((item) => !isBlockingLoss(item))) {
      const hint = entry.movedTo
        ? `可能移到 ${entry.movedTo.map((location) => `${location.path}:${location.number}`).join(', ')}`
        : `fork 专有名称仍在：${entry.rewrittenWith.join(', ')}`;
      advisoryLines.push(`  ${file.path} fork 第 ${entry.number} 行（${hint}）：${entry.text}`);
    }
  }
  if (advisoryLines.length > 0) {
    lines.push('', '-- 仅供参考：这些 fork 行原样不在了，但看起来是被改写或移走，抽查即可', ...advisoryLines);
  }
  return lines.join('\n');
}

export function setupGitMergeSettings(repo) {
  const applied = [];
  for (const [key, value] of GIT_MERGE_SETTINGS) {
    const current = tryGit(repo, ['config', '--local', '--get', key]);
    if (current !== value) runGit(repo, ['config', '--local', key, value]);
    applied.push({ key, value, changed: current !== value });
  }
  return applied;
}

export function listForkTestFiles(repo, againstRef, isTestFile) {
  const output = runGit(repo, ['diff', '--name-only', '-z', '--diff-filter=AMR', againstRef]);
  return output
    .split('\0')
    .filter(Boolean)
    .filter((file) => isTestFile(file) && fs.existsSync(path.join(repo, file)))
    .sort();
}

export const NODE_TEST_GROUPS = Object.freeze([
  {
    name: 'apps/host',
    cwd: 'apps/host',
    args: ['--import', './src/loaders/test-region.mjs', '--import', 'tsx', '--import', './src/loaders/register-raw.mjs', '--test'],
  },
  { name: 'plugins/cindy-chrome', cwd: 'plugins/cindy-chrome', args: ['--test'] },
  { name: '仓库根脚本', cwd: '', args: ['--experimental-strip-types', '--test'] },
]);

export function groupNodeTestFiles(files) {
  const groups = new Map();
  for (const file of files) {
    const group = NODE_TEST_GROUPS.find((item) =>
      item.cwd ? file.startsWith(`${item.cwd}/`) : !/^(apps|packages|plugins)\//.test(file),
    );
    if (!group) continue;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(group.cwd ? file.slice(group.cwd.length + 1) : file);
  }
  return groups;
}

function defaultTestBaseRef(repo) {
  return tryGit(repo, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']) ? 'MERGE_HEAD' : 'upstream/main';
}

async function runForkTests({ list, against }) {
  const related = await import('../test-related.mjs');
  const workspacesModule = await import('../test-workspaces.mjs');
  const manifest = (await import('../test-workspaces.config.mjs')).default;
  const ref = against ?? defaultTestBaseRef(SCRIPT_ROOT);
  const files = listForkTestFiles(SCRIPT_ROOT, ref, related.isTestFile);
  const plan = related.planRelatedUnitTests({
    changedFiles: files,
    workspaces: manifest.workspaces,
    packageJsonByCwd: related.readWorkspacePackages(SCRIPT_ROOT, manifest.workspaces),
  });
  const runs = plan.mode === 'related' ? plan.runs : [];
  const covered = new Set(runs.flatMap((run) => run.relatedFiles ?? []));
  const nodeGroups = groupNodeTestFiles(files.filter((file) => !covered.has(file)));
  const nodeCovered = new Set(
    [...nodeGroups].flatMap(([group, groupFiles]) => groupFiles.map((file) => (group.cwd ? `${group.cwd}/${file}` : file))),
  );
  const uncovered = files.filter((file) => !covered.has(file) && !nodeCovered.has(file));
  console.log(`fork 自有测试：对比 ${ref}，共 ${files.length} 个测试文件`);
  if (plan.mode !== 'related') console.log(`  测试计划：${plan.mode}（${plan.reason}）`);
  for (const run of runs) console.log(`  ${run.cwd}: ${run.relatedFiles?.length ?? '整个包'} 个`);
  for (const [group, groupFiles] of nodeGroups) console.log(`  ${group.name}（node:test）: ${groupFiles.length} 个`);
  if (uncovered.length > 0) {
    console.log(`  没有可用的运行方式，跳过 ${uncovered.length} 个：`);
    for (const file of uncovered) console.log(`    ${file}`);
  }
  if (list) {
    for (const file of files) console.log(file);
    return 0;
  }
  const failures = [];
  for (const [group, groupFiles] of nodeGroups) {
    console.log(`\n== ${group.name}（node:test，${groupFiles.length} 个文件）`);
    const outcome = spawnSync(process.execPath, [...group.args, ...groupFiles], {
      cwd: path.join(SCRIPT_ROOT, group.cwd),
      stdio: 'inherit',
    });
    if (outcome.status !== 0) failures.push(group.name);
  }
  if (runs.length > 0) {
    const issues = workspacesModule.findDependencyInstallIssues(SCRIPT_ROOT, process.env, {
      needsElectron: workspacesModule.selectionNeedsElectron(manifest.workspaces, {
        workspaces: runs.map((run) => run.cwd),
        excludeWorkspaces: [],
      }),
    });
    if (issues.length > 0) {
      for (const issue of issues) console.error(`DEPENDENCY_SETUP_INCOMPLETE ${issue}`);
      return 1;
    }
    const results = await workspacesModule.runPlannedTests({
      root: SCRIPT_ROOT,
      manifest,
      tier: 'unit',
      workspaces: runs.map((run) => run.cwd),
      relatedFilesByWorkspace: Object.fromEntries(runs.map((run) => [run.cwd, run.relatedFiles])),
      reporter: workspacesModule.createWorkspaceRunReporter(),
    });
    workspacesModule.printSummary(results, manifest);
    for (const result of results) {
      if (result.exitCode !== 0) failures.push(result.workspace?.cwd ?? result.name ?? 'workspace');
    }
  }
  console.log(failures.length > 0 ? `\nfork 自有测试未通过：${failures.join('、')}` : '\nfork 自有测试全部通过');
  return failures.length > 0 ? 1 : 0;
}

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = { command };
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (arg === '--json' || arg === '--list') {
      options[arg.slice(2)] = true;
    } else if (arg === '--merge' || arg === '--against' || arg === '--repo') {
      const value = rest[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`${arg} 需要一个参数`);
      options[arg.slice(2)] = value;
      index += 1;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return options;
}

const USAGE = `用法：
  node scripts/fork/upstream-sync.mjs setup              开启 zdiff3 冲突样式和 rerere（只改本仓库 git 配置）
  node scripts/fork/upstream-sync.mjs preserve [--merge <提交>] [--json]
                                                         检查合并是否冲掉了 fork 的改动；合并进行中时检查工作区
  node scripts/fork/upstream-sync.mjs tests [--list] [--against <ref>]
                                                         跑 fork 新增或改过的全部测试（默认对比 MERGE_HEAD 或 upstream/main）`;

async function main(argv) {
  const options = parseArgs(argv);
  const repo = options.repo ? path.resolve(options.repo) : runGit(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
  if (options.command === 'setup') {
    for (const item of setupGitMergeSettings(repo)) {
      console.log(`${item.key} = ${item.value}${item.changed ? '（已设置）' : '（已是此值）'}`);
    }
    return 0;
  }
  if (options.command === 'preserve') {
    const sides = resolveMergeSides(repo, { merge: options.merge });
    const report = checkForkPreservation({ repo, ...sides });
    console.log(options.json ? JSON.stringify(report, null, 2) : formatPreservationReport(report));
    return report.summary.blocking > 0 ? 1 : 0;
  }
  if (options.command === 'tests') return runForkTests(options);
  console.log(USAGE);
  return options.command ? 2 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error?.message ?? error);
      process.exitCode = 2;
    },
  );
}
