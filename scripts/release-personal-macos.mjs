#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const REPOSITORY = 'victorcheng2333/cindy-feige';
const OWNER = REPOSITORY.split('/')[0];
const IDENTITY = 'Developer ID Application: Tools UG (KQY8A3BNVG)';
const TEAM = 'KQY8A3BNVG';
const ARCHS = ['arm64', 'x64'];
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DESKTOP = path.join(ROOT, 'apps', 'desktop');
const ARTIFACTS = path.join(DESKTOP, 'release', 'artifacts', 'cn', 'unversioned');
const TAG_PREFIX = 'personal-cn-';
const UPSTREAM_MERGE_RE = /^Merge upstream\/main \(([^)]+)\) into /;
const CONVENTIONAL_RE = /^(feat|fix|perf|refactor|docs|style|test|build|ci|chore|revert)(?:\(([^)]+)\))?(!)?:\s*(.+)$/;
const UPSTREAM_FEATURE_PREVIEW_LIMIT = 10;

export function parseArgs(argv) {
  const options = {
    tag: null,
    since: null,
    highlights: null,
    reuse: false,
    prepareOnly: false,
    notesOnly: false,
    allowDirty: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--tag') options.tag = argv[++i];
    else if (arg === '--since') options.since = argv[++i];
    else if (arg === '--highlights') options.highlights = argv[++i];
    else if (arg === '--reuse-artifacts') options.reuse = true;
    else if (arg === '--prepare-only') options.prepareOnly = true;
    else if (arg === '--notes-only') options.notesOnly = true;
    else if (arg === '--allow-dirty') options.allowDirty = true;
    else if (arg === '--help') options.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!options.help) {
    const validExplicitTag = /^personal-cn-[A-Za-z0-9][A-Za-z0-9_-]*$/.test(options.tag ?? '');
    if (options.tag !== 'auto' && !validExplicitTag) {
      throw new Error('Provide --tag personal-cn-YYYY-MM-DD (or --tag auto).');
    }
    if (options.since !== null && (!options.since || /[\s\r\n]/.test(options.since))) {
      throw new Error('Invalid --since reference.');
    }
    if (options.highlights !== null && !options.highlights) {
      throw new Error('Provide a file path for --highlights.');
    }
  }
  return options;
}

export function resolveNextTag(existingTags, now = new Date()) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const base = `${TAG_PREFIX}${year}-${month}-${day}`;
  const taken = new Set(existingTags);
  if (!taken.has(base)) return base;
  for (let suffix = 2; suffix < 1000; suffix++) {
    const candidate = `${base}-${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error(`Too many release tags for ${base}`);
}

export function resolveOfficialNodeBin(searchRoots, arch = process.arch) {
  const suffix = `-darwin-${arch}`;
  for (const rootDir of searchRoots) {
    if (!rootDir) continue;
    const base = path.join(rootDir, 'tmp', 'official-node');
    if (!fs.existsSync(base)) continue;
    const entries = fs.readdirSync(base, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('node-v22.') && entry.name.endsWith(suffix))
      .map((entry) => entry.name)
      .sort()
      .reverse();
    for (const dirName of entries) {
      const binDir = path.join(base, dirName, 'bin');
      if (fs.existsSync(path.join(binDir, 'node'))) return binDir;
    }
  }
  return null;
}

export function buildPackageEnv(env = process.env, searchRoots = [ROOT], arch = process.arch) {
  const next = { ...env };
  const nodeBin = resolveOfficialNodeBin(searchRoots, arch);
  if (nodeBin) {
    const currentPath = next.PATH ?? '';
    const segments = currentPath.split(path.delimiter).filter(Boolean);
    if (segments[0] !== nodeBin) {
      next.PATH = [nodeBin, ...segments.filter((segment) => segment !== nodeBin)].join(path.delimiter);
    }
  }
  for (const targetArch of ARCHS) {
    if (targetArch === arch) continue;
    const key = `CINDY_REMOTE_DAEMON_${targetArch.toUpperCase()}_NODE`;
    if (!next[key]?.trim()) {
      const targetBin = resolveOfficialNodeBin(searchRoots, targetArch);
      if (targetBin) next[key] = path.join(targetBin, 'node');
    }
  }
  const existingNodeOptions = (next.NODE_OPTIONS ?? '').trim();
  if (!/--max[-_]old[-_]space[-_]size(?:=|\s+)/.test(existingNodeOptions)) {
    next.NODE_OPTIONS = existingNodeOptions
      ? `${existingNodeOptions} --max-old-space-size=12288`
      : '--max-old-space-size=12288';
  }
  return next;
}

export function classifyCommitSubject(subject) {
  const trimmed = String(subject ?? '').trim();
  const match = CONVENTIONAL_RE.exec(trimmed);
  if (!match) {
    return { bucket: 'improvements', scope: null, description: trimmed };
  }
  const [, rawType, scope, , description] = match;
  const bucket = rawType === 'feat'
    ? 'features'
    : rawType === 'fix'
      ? 'fixes'
      : (rawType === 'perf' || rawType === 'refactor' || rawType === 'revert')
        ? 'improvements'
        : 'internal';
  return { bucket, scope: scope?.trim() || null, description: description.trim() };
}

const INTERNAL_UPSTREAM_RE = /(?:休眠|未注册|未启用|生产行为不变|主干休眠|已组装未启用)/;
const USER_FACING_SCOPE_RE = /^(?:desktop|voice|agy|antigravity|claude|codex|pi|plugin|settings|chat|search|usage|remote-desktop|provider-group|im|feishu)/i;

function pickUpstreamFeatureHighlights(features, limit = UPSTREAM_FEATURE_PREVIEW_LIMIT) {
  const visible = features.filter((item) => !INTERNAL_UPSTREAM_RE.test(item.description));
  const prioritized = [
    ...visible.filter((item) => item.scope && USER_FACING_SCOPE_RE.test(item.scope)),
    ...visible.filter((item) => !(item.scope && USER_FACING_SCOPE_RE.test(item.scope))),
  ];
  return (prioritized.length > 0 ? prioritized : features).slice(0, limit);
}
function formatCommitBullet(entry) {
  const shortSha = entry.sha.slice(0, 10);
  const prefix = entry.scope ? `**${entry.scope}**: ` : '';
  return `- ${prefix}${entry.description} (\`${shortSha}\`)`;
}

function formatSizeMiB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export function buildReleaseNotes({
  tag,
  source,
  previousTag,
  highlights,
  dirty,
  infos,
  changelog,
}) {
  const lines = [];
  const headingSuffix = previousTag ? `（相对 \`${previousTag}\`）` : '';
  lines.push(`## 更新内容${headingSuffix}`);
  lines.push('');

  if (highlights?.trim()) {
    lines.push(highlights.trim());
    lines.push('');
  }

  const upstreamFeatures = changelog.upstreamSyncs.flatMap((sync) => sync.features);
  const upstreamFixes = changelog.upstreamSyncs.flatMap((sync) => sync.fixes);
  const upstreamTotal = changelog.upstreamSyncs.reduce((sum, sync) => sum + sync.totalCount, 0);

  if (changelog.fork.features.length > 0 || upstreamFeatures.length > 0) {
    lines.push('### ✨ 新增功能');
    for (const item of changelog.fork.features) {
      lines.push(formatCommitBullet(item));
    }
    if (upstreamFeatures.length > 0) {
      const preview = pickUpstreamFeatureHighlights(upstreamFeatures);
      if (changelog.fork.features.length > 0) {
        lines.push('');
        lines.push(`同步上游重点功能（共 ${upstreamFeatures.length} 项，节选 ${preview.length} 项）：`);
      }
      for (const item of preview) {
        lines.push(formatCommitBullet(item));
      }
      if (upstreamFeatures.length > preview.length) {
        lines.push('');
        lines.push('<details>');
        lines.push(`<summary>展开查看全部 ${upstreamFeatures.length} 项上游新增功能</summary>`);
        lines.push('');
        for (const item of upstreamFeatures) {
          lines.push(formatCommitBullet(item));
        }
        lines.push('');
        lines.push('</details>');
      }
    }
    lines.push('');
  }

  if (changelog.fork.fixes.length > 0) {
    lines.push('### 🐛 问题修复');
    for (const item of changelog.fork.fixes) {
      lines.push(formatCommitBullet(item));
    }
    lines.push('');
  }

  if (changelog.fork.improvements.length > 0) {
    lines.push('### 🔧 优化与其他');
    for (const item of changelog.fork.improvements) {
      lines.push(formatCommitBullet(item));
    }
    lines.push('');
  }

  if (changelog.upstreamSyncs.length > 0) {
    lines.push('### 🔄 同步上游');
    for (const sync of changelog.upstreamSyncs) {
      lines.push(`- 合入 \`upstream/main\` 至 \`${sync.upstreamRef}\`（含 ${sync.totalCount} 条上游提交：${sync.features.length} 项新功能、${sync.fixes.length} 项修复）`);
    }
    if (upstreamFixes.length > 0) {
      lines.push('');
      lines.push('<details>');
      lines.push(`<summary>展开查看 ${upstreamFixes.length} 项上游问题修复</summary>`);
      lines.push('');
      for (const item of upstreamFixes) {
        lines.push(formatCommitBullet(item));
      }
      lines.push('');
      lines.push('</details>');
    }
    lines.push('');
  }

  if (
    changelog.fork.features.length === 0 &&
    changelog.fork.fixes.length === 0 &&
    changelog.fork.improvements.length === 0 &&
    changelog.upstreamSyncs.length === 0 &&
    !highlights?.trim()
  ) {
    lines.push(
      changelog.fork.internal.length > 0
        ? `- 本次包含 ${changelog.fork.internal.length} 项工程维护与测试更新，详见变更对比链接。`
        : '- 本次为个人版例行构建，详见下方源码提交与变更对比链接。',
    );
    lines.push('');
  }

  lines.push('### 📦 下载与校验');
  lines.push('');
  if (infos && infos.length > 0) {
    lines.push('| 架构 | 适用机型 | 安装包 | 大小 | SHA256 |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const info of infos) {
      const label = info.arch === 'arm64' ? 'Apple Silicon (M 系列)' : 'Intel Mac';
      lines.push(`| \`${info.arch}\` | ${label} | \`${info.file}\` | ${formatSizeMiB(info.size)} | \`${info.sha256.slice(0, 16)}…\` |`);
    }
    lines.push('');
  }
  lines.push(`- **适用范围**：Cindy 中国大陆版个人构建（\`${REPOSITORY}\`），解压后得到 \`Cindy.app\`。`);
  lines.push(`- **签名与版本**：Developer ID 签名（\`${IDENTITY}\`），未做 Apple 公证；版本为 \`0.0.0\`，不参与自动更新，后续请手动下载替换。`);
  const compareLink = previousTag
    ? `（[完整变更对比](https://github.com/${REPOSITORY}/compare/${previousTag}...${tag})）`
    : '';
  lines.push(`- **源码提交**：\`${source}\`${compareLink}`);
  if (upstreamTotal > 0) {
    lines.push(`- **包含上游提交数**：${upstreamTotal} 条（已通过合并提交同步至本 fork）。`);
  }
  if (dirty) {
    lines.push('- **工作区提示**：构建时存在本地未提交改动，标签源码不能完整表示未提交内容。');
  }
  lines.push('- **校验说明**：已校验双架构 ZIP 完整性、SHA256、解压后严格深层签名、证书、架构、国内版 bundle ID（`com.xd.cindycn`）与源码标识。');
  lines.push('');
  return `${lines.join('\n')}`;
}

function run(command, args, capture = false, env = process.env) {
  return execFileSync(command, args, {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    maxBuffer: 16 * 1024 * 1024,
  })?.trim();
}

function gitSearchRoots() {
  const roots = [ROOT];
  try {
    const commonDir = run('git', ['rev-parse', '--git-common-dir'], true);
    if (commonDir) {
      const mainCheckout = path.resolve(ROOT, commonDir, '..');
      if (mainCheckout !== ROOT) roots.push(mainCheckout);
    }
  } catch { }
  return roots;
}

export function githubEnv(readToken, env = process.env) {
  let token = '';
  try { token = readToken(OWNER)?.trim() ?? ''; } catch { }
  if (!token) {
    throw new Error(`gh has no ${OWNER} account; add it with \`gh auth login\` (it need not be active).`);
  }
  return { ...env, GH_TOKEN: token };
}

function json(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function sha256(file) { return createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function artifactDir(arch) { return path.join(ARTIFACTS, `darwin-${arch}`); }
function zipName(arch) { return `cindy-cn-unversioned-${arch}-developer-id.zip`; }
function metadataPath(arch) { return path.join(artifactDir(arch), zipName(arch).replace(/\.zip$/, '.json')); }

export function validateMetadata(info, arch) {
  if (info.region !== 'cn' || info.arch !== arch || info.version !== '0.0.0'
    || info.bundleIdentifier !== 'com.xd.cindycn' || info.notarized !== false
    || info.signingIdentity !== IDENTITY || info.file !== zipName(arch)
    || !/^[a-f0-9]{40}$/.test(info.sourceCommit ?? '')) {
    throw new Error(`Invalid CN Developer ID metadata for ${arch}`);
  }
}

export function commonSource(infos) {
  if (infos.length !== 2 || infos[0].arch !== 'arm64' || infos[1].arch !== 'x64'
    || infos[0].sourceCommit !== infos[1].sourceCommit) {
    throw new Error('Both architectures must come from the same source commit.');
  }
  return infos[0].sourceCommit;
}

export function validateOrigin(url) {
  if (![`git@github.com:${REPOSITORY}.git`, `https://github.com/${REPOSITORY}.git`, `https://github.com/${REPOSITORY}`].includes(url)) {
    throw new Error(`origin must point to ${REPOSITORY}`);
  }
}

function listRemotePersonalTags() {
  const out = run('git', ['ls-remote', '--tags', 'origin', `refs/tags/${TAG_PREFIX}*`], true);
  if (!out) return [];
  return out
    .split('\n')
    .map((line) => line.split('\t')[1] ?? '')
    .filter((ref) => ref.startsWith('refs/tags/') && !ref.endsWith('^{}'))
    .map((ref) => ref.slice('refs/tags/'.length));
}

function listLocalPersonalTags(mergedInto = null) {
  const args = ['tag', '-l', `${TAG_PREFIX}*`, '--sort=-creatordate'];
  if (mergedInto) args.push('--merged', mergedInto);
  const out = run('git', args, true);
  return out ? out.split('\n').map((line) => line.trim()).filter(Boolean) : [];
}

function findPreviousReleaseTag(source, currentTag, explicitSince) {
  if (explicitSince) return explicitSince;
  const tags = listLocalPersonalTags(source);
  for (const candidate of tags) {
    if (candidate === currentTag) continue;
    try {
      const candidateSha = run('git', ['rev-list', '-n', '1', candidate], true);
      if (candidateSha && candidateSha !== source) return candidate;
    } catch { }
  }
  return null;
}

function collectChangelog(previousTag, source) {
  const fork = { features: [], fixes: [], improvements: [], internal: [] };
  const upstreamSyncs = [];
  const range = previousTag ? `${previousTag}..${source}` : `${source}~20..${source}`;
  let raw = '';
  try {
    raw = run('git', ['log', '--first-parent', '--format=%H%x1f%P%x1f%s', range], true);
  } catch {
    raw = run('git', ['log', '--first-parent', '-n', '20', '--format=%H%x1f%P%x1f%s', source], true);
  }
  if (!raw) return { fork, upstreamSyncs };

  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const [sha, parentsRaw, subject] = line.split('\x1f');
    const parents = (parentsRaw ?? '').trim().split(/\s+/).filter(Boolean);
    const mergeMatch = parents.length >= 2 ? UPSTREAM_MERGE_RE.exec(subject ?? '') : null;
    if (mergeMatch) {
      const upstreamRef = mergeMatch[1];
      const upstreamRaw = run(
        'git',
        ['log', '--no-merges', '--format=%H%x1f%s', `${parents[0]}..${parents[1]}`],
        true,
      );
      const features = [];
      const fixes = [];
      let totalCount = 0;
      for (const upstreamLine of (upstreamRaw ? upstreamRaw.split('\n') : [])) {
        if (!upstreamLine.trim()) continue;
        totalCount += 1;
        const [uSha, uSubject] = upstreamLine.split('\x1f');
        const parsed = classifyCommitSubject(uSubject);
        if (parsed.bucket === 'features') features.push({ sha: uSha, ...parsed });
        else if (parsed.bucket === 'fixes') fixes.push({ sha: uSha, ...parsed });
      }
      upstreamSyncs.push({ mergeSha: sha, upstreamRef, totalCount, features, fixes });
      continue;
    }
    const parsed = classifyCommitSubject(subject);
    fork[parsed.bucket].push({ sha, ...parsed });
  }
  return { fork, upstreamSyncs };
}

function inspectApp(app, arch, source) {
  run('codesign', ['--verify', '--deep', '--strict', app]);
  const certificateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-release-cert-'));
  try {
    const prefix = path.join(certificateDir, 'cert');
    run('codesign', ['-d', `--extract-certificates=${prefix}`, app]);
    const subject = run('openssl', ['x509', '-inform', 'DER', '-in', `${prefix}0`, '-noout', '-subject'], true);
    if (!subject.includes(IDENTITY) || !subject.includes(TEAM)) throw new Error('Wrong signing certificate');
  } finally { fs.rmSync(certificateDir, { recursive: true, force: true }); }
  const plist = path.join(app, 'Contents', 'Info.plist');
  const bundle = run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', plist], true);
  const version = run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', plist], true);
  const binaryArch = run('lipo', ['-archs', path.join(app, 'Contents', 'MacOS', 'Cindy')], true);
  const packagedSource = json(path.join(app, 'Contents', 'Resources', 'cindy-source.json'));
  if (bundle !== 'com.xd.cindycn' || version !== '0.0.0'
    || binaryArch !== (arch === 'x64' ? 'x86_64' : 'arm64')
    || packagedSource.sourceCommit !== source) throw new Error(`Wrong bundle identity for ${arch}`);
}

function verifyArchive(arch, scratch) {
  const info = json(metadataPath(arch));
  validateMetadata(info, arch);
  const zip = path.join(artifactDir(arch), info.file);
  if (fs.statSync(zip).size !== info.size || sha256(zip) !== info.sha256) throw new Error(`ZIP hash mismatch: ${arch}`);
  run('unzip', ['-tq', zip]);
  const extracted = path.join(scratch, arch);
  run('ditto', ['-x', '-k', zip, extracted]);
  inspectApp(path.join(extracted, 'Cindy.app'), arch, info.sourceCommit);
  fs.rmSync(extracted, { recursive: true, force: true });
  return info;
}

async function buildSignedArchives(allowDirty) {
  if (/["`$\\\n\r]/.test(ROOT)) throw new Error('Checkout path is unsupported by the shared signing helper.');
  const dirty = Boolean(run('git', ['status', '--porcelain'], true));
  if (dirty && !allowDirty) {
    throw new Error('Working tree has uncommitted changes. Commit first, build from a clean worktree, or pass --allow-dirty.');
  }
  const { signMacAppWithIdentity } = await import('../apps/desktop/scripts/ci/lib.mjs');
  const source = run('git', ['rev-parse', 'HEAD'], true);
  const identities = run('security', ['find-identity', '-v', '-p', 'codesigning'], true);
  if (!identities.includes(IDENTITY)) throw new Error(`Missing signing identity: ${IDENTITY}`);
  const pkgEnv = buildPackageEnv(process.env, gitSearchRoots(), process.arch);
  for (const arch of ARCHS) {
    run('pnpm', ['package', '--', '--region', 'cn', '--arch', arch], false, pkgEnv);
    const app = path.join(DESKTOP, 'out', `Cindy-darwin-${arch}`, 'Cindy.app');
    const build = json(path.join(artifactDir(arch), 'build-info.json'));
    if (build.commitSha !== source || build.region !== 'cn' || build.arch !== arch || !build.versionless) {
      throw new Error(`Unexpected build metadata: ${arch}`);
    }
    signMacAppWithIdentity(app,
      path.join(DESKTOP, 'release', 'build-helper.entitlements'),
      path.join(DESKTOP, 'release', 'build-main.entitlements'),
      { signIdentity: IDENTITY, teamId: TEAM }, { arch });
    inspectApp(app, arch, source);
    const zip = path.join(artifactDir(arch), zipName(arch));
    const partial = `${zip}.partial`;
    try {
      run('ditto', ['-c', '-k', '--keepParent', app, partial]);
      fs.renameSync(partial, zip);
    } finally { fs.rmSync(partial, { force: true }); }
    fs.writeFileSync(metadataPath(arch), JSON.stringify({
      file: zipName(arch), size: fs.statSync(zip).size, sha256: sha256(zip),
      sourceCommit: source, region: 'cn', bundleIdentifier: 'com.xd.cindycn', arch,
      version: '0.0.0', signingIdentity: IDENTITY, notarized: false, buildTime: build.buildTime,
      dirty,
    }, null, 2) + '\n');
  }
}

export async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log('node scripts/release-personal-macos.mjs --tag <personal-cn-YYYY-MM-DD|auto> [--since <ref>] [--highlights <file>] [--prepare-only] [--reuse-artifacts] [--notes-only] [--allow-dirty]\n'
      + 'Build/sign/verify CN arm64+x64, generate feature/fix release notes, and publish a prerelease to victorcheng2333/cindy-feige.\n'
      + '--tag auto: pick the next personal-cn-YYYY-MM-DD[-N] tag automatically.\n'
      + '--prepare-only: local build and verification only; --reuse-artifacts: verify existing signed ZIPs.\n'
      + '--notes-only: preview and write release-notes.md without building or publishing.\n'
      + '--allow-dirty: allow building from a dirty working tree.\n'
      + 'No Apple notarization, automatic updates, branch pushes or source commits.');
    return;
  }
  if (!options.notesOnly && process.platform !== 'darwin') {
    throw new Error('Run on macOS with Xcode and a Developer ID certificate.');
  }

  let ghEnv = process.env;
  let resolvedTag = options.tag;
  const offline = options.prepareOnly || options.notesOnly;

  if (!offline) {
    validateOrigin(run('git', ['remote', 'get-url', 'origin'], true));
    validateOrigin(run('git', ['remote', 'get-url', '--push', '--all', 'origin'], true));
    ghEnv = githubEnv((owner) => run('gh', ['auth', 'token', '-u', owner], true));
    const repo = JSON.parse(run('gh', ['api', `repos/${REPOSITORY}`], true, ghEnv));
    if (repo.full_name !== REPOSITORY) throw new Error('Unexpected GitHub repository');
    if (repo.permissions?.push !== true) throw new Error(`${OWNER} cannot push to ${REPOSITORY}`);
    const remoteTags = listRemotePersonalTags();
    if (resolvedTag === 'auto') {
      resolvedTag = resolveNextTag([...remoteTags, ...listLocalPersonalTags()]);
    } else if (remoteTags.includes(resolvedTag)) {
      throw new Error(`Tag already exists: ${resolvedTag}. Use a new tag or --tag auto.`);
    }
  } else if (resolvedTag === 'auto') {
    resolvedTag = resolveNextTag(listLocalPersonalTags());
  }

  const highlightsText = options.highlights ? fs.readFileSync(path.resolve(ROOT, options.highlights), 'utf8') : '';

  if (options.notesOnly) {
    const source = run('git', ['rev-parse', 'HEAD'], true);
    const previousTag = findPreviousReleaseTag(source, resolvedTag, options.since);
    const changelog = collectChangelog(previousTag, source);
    const dirty = Boolean(run('git', ['status', '--porcelain'], true));
    const notesContent = buildReleaseNotes({
      tag: resolvedTag,
      source,
      previousTag,
      highlights: highlightsText,
      dirty,
      infos: [],
      changelog,
    });
    const output = path.join(ARTIFACTS, resolvedTag);
    fs.mkdirSync(output, { recursive: true });
    const notes = path.join(output, 'release-notes.md');
    fs.writeFileSync(notes, notesContent);
    console.log(notesContent);
    console.log(`Notes written to: ${notes}`);
    return;
  }

  if (!options.reuse) await buildSignedArchives(options.allowDirty);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-personal-release-'));
  try {
    const infos = ARCHS.map((arch) => verifyArchive(arch, scratch));
    const source = commonSource(infos);
    const previousTag = findPreviousReleaseTag(source, resolvedTag, options.since);
    const changelog = collectChangelog(previousTag, source);
    const dirty = infos.some((info) => info.dirty === true);
    const output = path.join(ARTIFACTS, resolvedTag);
    fs.mkdirSync(output, { recursive: true });
    const sums = path.join(output, 'SHA256SUMS.txt');
    fs.writeFileSync(sums, infos.map((info) => `${info.sha256}  ${info.file}\n`).join(''));
    const notes = path.join(output, 'release-notes.md');
    const notesContent = buildReleaseNotes({
      tag: resolvedTag,
      source,
      previousTag,
      highlights: highlightsText,
      dirty,
      infos,
      changelog,
    });
    fs.writeFileSync(notes, notesContent);
    if (options.prepareOnly) {
      console.log(notesContent);
      console.log(`Verified artifacts: ${ARTIFACTS}`);
      return;
    }
    run('git', ['cat-file', '-e', `${source}^{commit}`]);
    run('git', ['push', 'origin', `${source}:refs/tags/${resolvedTag}`]);
    const assets = ARCHS.flatMap((arch) => [path.join(artifactDir(arch), zipName(arch)), metadataPath(arch)]);
    run('gh', ['release', 'create', resolvedTag, ...assets, sums,
      '--repo', REPOSITORY, '--verify-tag', '--prerelease', '--latest=false',
      '--title', `Cindy 中国大陆版 · macOS arm64 / x64 · ${resolvedTag}`,
      '--notes-file', notes], false, ghEnv);
    const remote = JSON.parse(run('gh', ['api', `repos/${REPOSITORY}/releases/tags/${resolvedTag}`], true, ghEnv));
    if (remote.draft || !remote.prerelease) throw new Error('Release was not published as a prerelease');
    for (const assetPath of [...assets, sums]) {
      const asset = remote.assets.find((item) => item.name === path.basename(assetPath));
      if (!asset || asset.state !== 'uploaded' || asset.size !== fs.statSync(assetPath).size
        || asset.digest !== `sha256:${sha256(assetPath)}`) throw new Error(`Remote asset verification failed: ${assetPath}`);
    }
    console.log(`Published and verified: ${remote.html_url}`);
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
