import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import {
  findClaudeSessionJsonl,
  isClaudeProjectKeyExact,
  normalizedExistingPath,
  resolveClaudeProjectsRoot,
  sanitizeClaudeProjectKey,
} from './claude-projects-fs.js';

export async function relocateClaudeSessionHome(options: {
  sdkSessionId: string; workingDir: string; sourceHome: string; targetHome: string;
  assertCurrent?: () => void;
}): Promise<void> {
  const { sdkSessionId, workingDir, sourceHome, targetHome } = options;
  if (!/^[a-f0-9-]{36}$/i.test(sdkSessionId)) throw new Error('Invalid Claude history identity');
  options.assertCurrent?.();
  if (path.resolve(sourceHome) === path.resolve(targetHome)) return;
  const cwd = await normalizedExistingPath(workingDir);
  if (!isClaudeProjectKeyExact(cwd)) throw new Error('Claude target project path cannot be resolved');
  const source = await findClaudeSessionJsonl(sdkSessionId, cwd, path.join(sourceHome, 'projects'));
  if (!source) throw new Error('Claude source history is missing');
  if (!(await fs.lstat(source)).isFile()) throw new Error('Invalid Claude source history');
  const ensureDir = async (dir: string): Promise<void> => {
    options.assertCurrent?.();
    const relative = path.relative(targetHome, dir);
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
      throw new Error('Invalid Claude history destination');
    if (relative) await ensureDir(path.dirname(dir));
    await fs.mkdir(dir, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
    if (!(await fs.lstat(dir)).isDirectory()) throw new Error('Invalid Claude history destination');
  };
  const copyFile = async (from: string, to: string) => {
    await ensureDir(path.dirname(to));
    const temp = `${to}.${randomUUID()}.tmp`;
    try {
      options.assertCurrent?.();
      await fs.copyFile(from, temp);
      await fs.chmod(temp, 0o600);
      options.assertCurrent?.();
      await fs.rename(temp, to);
    } finally { await fs.rm(temp, { force: true }); }
  };
  const dir = path.join(targetHome, 'projects', sanitizeClaudeProjectKey(cwd));
  const target = path.join(dir, `${sdkSessionId}.jsonl`);
  const copySidecar = async (from: string, to: string): Promise<void> => {
    options.assertCurrent?.();
    const stat = await fs.lstat(from).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (!stat || stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      await ensureDir(to);
      for (const item of await fs.readdir(from)) await copySidecar(path.join(from, item), path.join(to, item));
    } else if (stat.isFile()) await copyFile(from, to);
  };
  await copySidecar(source.slice(0, -'.jsonl'.length), path.join(dir, sdkSessionId));
  await copySidecar(path.join(sourceHome, 'file-history', sdkSessionId), path.join(targetHome, 'file-history', sdkSessionId));
  await copyFile(source, target);
}

export interface RelocateClaudeTranscriptsOptions {
  sdkSessionIds: string[];
  oldWorkingDir: string;
  newWorkingDir: string;
  projectsRoot?: string;
}

export interface RelocateClaudeTranscriptsResult {
  copied: string[];
  replaced: string[];
  skipped: string[];
  missing: string[];
  targetKeyInexact: boolean;
}

export async function relocateClaudeSessionTranscripts(
  options: RelocateClaudeTranscriptsOptions,
): Promise<RelocateClaudeTranscriptsResult> {
  const projectsRoot = options.projectsRoot ?? resolveClaudeProjectsRoot();
  const result: RelocateClaudeTranscriptsResult = {
    copied: [],
    replaced: [],
    skipped: [],
    missing: [],
    targetKeyInexact: false,
  };

  const uniqueIds = [...new Set(options.sdkSessionIds)].filter(
    (id) => typeof id === 'string' && id.trim().length > 0,
  );
  if (uniqueIds.length === 0) return result;

  const newNormalized = await normalizedExistingPath(options.newWorkingDir);
  if (!isClaudeProjectKeyExact(newNormalized)) {
    result.targetKeyInexact = true;
    return result;
  }
  const targetDir = path.join(projectsRoot, sanitizeClaudeProjectKey(newNormalized));

  let targetDirEnsured = false;
  for (const sdkSessionId of uniqueIds) {
    const sourceFile = await findClaudeSessionJsonl(sdkSessionId, options.oldWorkingDir, projectsRoot);
    if (!sourceFile) {
      result.missing.push(sdkSessionId);
      continue;
    }
    const targetFile = path.join(targetDir, `${sdkSessionId}.jsonl`);
    if (sourceFile === targetFile) {
      result.skipped.push(sdkSessionId);
      continue;
    }
    if (!targetDirEnsured) {
      await fs.mkdir(targetDir, { recursive: true });
      targetDirEnsured = true;
    }
    const targetStat = await fs.stat(targetFile).catch(() => null);
    if (!targetStat) {
      await fs.copyFile(sourceFile, targetFile);
      result.copied.push(sdkSessionId);
      continue;
    }
    const sourceStat = await fs.stat(sourceFile);
    if (sourceStat.mtimeMs > targetStat.mtimeMs) {
      await fs.copyFile(sourceFile, targetFile);
      result.replaced.push(sdkSessionId);
    } else {
      result.skipped.push(sdkSessionId);
    }
  }

  return result;
}

export type EnsureClaudeTranscriptOutcome =
  | 'in-place'
  | 'restored'
  | 'missing'
  | 'target-key-inexact';

export interface EnsureClaudeTranscriptOptions {
  sdkSessionId: string;
  workingDir: string;
  projectsRoot?: string;
}

export async function ensureClaudeTranscriptInWorkingDir(
  options: EnsureClaudeTranscriptOptions,
): Promise<EnsureClaudeTranscriptOutcome> {
  const projectsRoot = options.projectsRoot ?? resolveClaudeProjectsRoot();
  const normalized = await normalizedExistingPath(options.workingDir);
  if (!isClaudeProjectKeyExact(normalized)) return 'target-key-inexact';
  const targetFile = path.join(
    projectsRoot,
    sanitizeClaudeProjectKey(normalized),
    `${options.sdkSessionId}.jsonl`,
  );

  const newestFile = await findClaudeSessionJsonl(options.sdkSessionId, undefined, projectsRoot);
  if (!newestFile) return 'missing';
  if (newestFile === targetFile) return 'in-place';

  const targetStat = await fs.stat(targetFile).catch(() => null);
  if (targetStat) {
    const newestStat = await fs.stat(newestFile);
    if (newestStat.mtimeMs <= targetStat.mtimeMs) return 'in-place';
  }
  await fs.mkdir(path.dirname(targetFile), { recursive: true });
  await fs.copyFile(newestFile, targetFile);
  return 'restored';
}
