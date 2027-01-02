'use strict';

const fs = require('node:fs');
const { spawn, spawnSync } = require('node:child_process');
const { context, readJsonSafe, storeRoot, writeJsonAtomic } = require('./account-dir.js');

const VERSION_TIMEOUT_MS = 10_000;
const MAX_CAPTURE_BYTES = 64 * 1024;
const CHOSEN_FILE = 'cli-path.json';
const MAX_CHOSEN_PATH = 1024;
const MANAGED_ID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const MIN_UNIFIED_MAJOR = 2;
const INSTALL_COMMAND = 'curl -fsSL https://x.ai/cli/unified/install.sh | bash';

const MESSAGES = Object.freeze({
  'not-installed': Object.freeze({
    'zh-CN': '未安装 Grok Build 2.x CLI。请在插件设置中点击自动安装，或手动指定已安装的 2.x 可执行文件。',
    en: 'Grok Build 2.x CLI was not found. Install it from plugin settings or choose a 2.x executable path.',
  }),
  'not-runnable': Object.freeze({
    'zh-CN': '找到了 Grok Build CLI，但无法运行或版本低于 2.0。请在插件设置中重新安装。',
    en: 'Grok Build CLI was found but could not run or is older than 2.0. Reinstall it from plugin settings.',
  }),
  'chosen-unavailable': Object.freeze({
    'zh-CN': '你在插件设置里指定的 Grok Build CLI 现在不可用（或低于 2.0）。请重新指定或恢复自动查找。',
    en: 'The Grok Build CLI chosen in plugin settings is unavailable or older than 2.0. Choose another path or switch back to automatic search.',
  }),
});

function pickLocale(locale, map) {
  if (typeof locale === 'string' && map[locale]) return locale;
  if (typeof locale === 'string' && locale.startsWith('zh') && map['zh-CN']) return 'zh-CN';
  return 'en';
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function isExecutable(file, win) {
  if (!isFile(file)) return false;
  if (win) return true;
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function chosenCliFile(options) {
  const ctx = context(options);
  return ctx.p.join(storeRoot(options), CHOSEN_FILE);
}

function managedCliRoot(options) {
  const ctx = context(options);
  return ctx.p.join(storeRoot(options), 'cli');
}

function readManagedCli(options) {
  const ctx = context(options);
  const root = managedCliRoot(options);
  const saved = readJsonSafe(ctx.p.join(root, 'current.json'), 16 * 1024);
  const id = saved && typeof saved.id === 'string' ? saved.id : '';
  if (!MANAGED_ID_RE.test(id)) return null;
  const candidate = ctx.p.join(root, id, ctx.win ? 'agent-host.exe' : 'agent-host');
  return isExecutable(candidate, ctx.win) ? candidate : null;
}

function readChosenCli(options) {
  const ctx = context(options);
  const saved = readJsonSafe(chosenCliFile(options), 16 * 1024);
  const chosen = saved && typeof saved.path === 'string' ? saved.path : '';
  return chosen && chosen.length <= MAX_CHOSEN_PATH && ctx.p.isAbsolute(chosen) ? chosen : null;
}

function parseVersion(text) {
  const raw = String(text || '');
  const match = /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/.exec(raw);
  return match ? match[1] : null;
}

function isUnifiedVersion(version) {
  if (typeof version !== 'string') return false;
  const major = Number(version.split('.')[0]);
  return Number.isSafeInteger(major) && major >= MIN_UNIFIED_MAJOR;
}

function compareVersions(a, b) {
  const pattern = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/;
  const left = typeof a === 'string' ? pattern.exec(a.split('+')[0]) : null;
  const right = typeof b === 'string' ? pattern.exec(b.split('+')[0]) : null;
  if (!left || !right) return null;
  for (let i = 1; i <= 3; i++) {
    if (left[i] !== right[i]) return Number(left[i]) > Number(right[i]) ? 1 : -1;
  }
  if (!left[4] || !right[4]) return Number(!left[4]) - Number(!right[4]);
  if (left[4] === right[4]) return 0;
  return left[4] > right[4] ? 1 : -1;
}

function killTree(child, signal = 'SIGTERM') {
  if (!child || typeof child.pid !== 'number') return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, timeout: 3000 });
    } catch {}
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    try { child.kill(signal); } catch {}
  }
}

function spawnCli(executable, args, options) {
  const spawnOpts = Object.assign(
    {
      windowsHide: true,
      detached: process.platform !== 'win32',
    },
    options || {},
  );
  return spawn(executable, args, spawnOpts);
}

function probeVersion(executable, options) {
  const timeoutMs = (options && options.timeoutMs) || VERSION_TIMEOUT_MS;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnCli(executable, ['--version'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: Object.assign({}, process.env, { GROK_DISABLE_AUTOUPDATER: '1' }),
      });
    } catch (error) {
      resolve({ ok: false, detail: String((error && error.message) || error).slice(0, 300) });
      return;
    }
    if (options && typeof options.onSpawn === 'function') options.onSpawn(child);
    let settled = false;
    const chunks = [];
    const errChunks = [];
    let size = 0;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      killTree(child, 'SIGKILL');
      finish({ ok: false, detail: 'cli --version timed out' });
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      if (size < MAX_CAPTURE_BYTES) {
        chunks.push(chunk);
        size += chunk.length;
      }
    });
    child.stderr.on('data', (chunk) => {
      if (errChunks.length < 16) errChunks.push(chunk);
    });
    child.on('error', (error) => {
      finish({ ok: false, detail: String((error && error.message) || error).slice(0, 300) });
    });
    child.on('close', (code) => {
      const stdout = Buffer.concat(chunks).toString('utf8').trim();
      const stderr = Buffer.concat(errChunks).toString('utf8').trim();
      if (code !== 0) {
        finish({ ok: false, detail: (stderr || stdout || `exit code ${code}`).slice(0, 300) });
        return;
      }
      const version = parseVersion(stdout || stderr);
      if (!version) {
        finish({ ok: false, detail: `unexpected --version output: ${(stdout || stderr).slice(0, 120)}` });
        return;
      }
      if (!isUnifiedVersion(version)) {
        finish({ ok: false, version, tooOld: true, detail: `found Grok CLI ${version}, requires >= 2.0.0` });
        return;
      }
      finish({ ok: true, version });
    });
  });
}

function isAllowedBinaryName(filePath, ctx) {
  const base = ctx.p.basename(filePath).toLowerCase();
  return base === 'agent-host'
    || base === 'agent-host.exe'
    || base === 'grok'
    || base === 'grok.exe'
    || /^agent-host-\d+\.\d+\.\d+/.test(base);
}

async function resolveCliChoice(options) {
  const ctx = context(options);
  const chosen = readChosenCli(options);
  if (chosen) {
    if (!isExecutable(chosen, ctx.win)) {
      return { path: null, source: 'chosen', chosen, reason: 'not-runnable', detail: 'File not found or not executable' };
    }
    const probe = await probeVersion(chosen, options);
    if (probe.ok) return { path: chosen, source: 'chosen', version: probe.version };
    return { path: null, source: 'chosen', chosen, reason: 'not-runnable', detail: probe.detail };
  }
  const managed = readManagedCli(options);
  if (managed) {
    const probe = await probeVersion(managed, options);
    if (probe.ok) return { path: managed, source: 'managed', version: probe.version };
    return { path: null, source: 'managed', failedPath: managed, reason: 'not-runnable', detail: probe.detail };
  }
  const systemCandidates = [];
  const home = ctx.env.HOME || '';
  if (!ctx.win && home) {
    systemCandidates.push(ctx.p.join(home, '.grok', 'bin', 'agent-host'));
    systemCandidates.push(ctx.p.join(home, '.local', 'bin', 'agent-host'));
    systemCandidates.push(ctx.p.join(home, '.grok', 'bin', 'grok'));
  }
  for (const candidate of systemCandidates) {
    if (!isExecutable(candidate, ctx.win)) continue;
    const probe = await probeVersion(candidate, options);
    if (probe.ok) return { path: candidate, source: 'system', version: probe.version };
  }
  return { path: null, source: 'auto', reason: 'not-installed' };
}

async function detectCli(options) {
  const locale = options && typeof options.locale === 'string' ? options.locale : 'en';
  const choice = await resolveCliChoice(options);
  if (choice.path) {
    return { available: true, source: choice.source, path: choice.path, version: choice.version };
  }
  const key = choice.source === 'chosen' ? 'chosen-unavailable' : (choice.reason === 'not-installed' ? 'not-installed' : 'not-runnable');
  const msgs = MESSAGES[key];
  return {
    available: false,
    source: choice.source,
    ...(choice.chosen ? { path: choice.chosen } : {}),
    ...(choice.failedPath ? { path: choice.failedPath } : {}),
    reason: choice.reason === 'not-installed' ? 'not-installed' : 'not-runnable',
    message: msgs[pickLocale(locale, msgs)],
    messages: msgs,
    ...(choice.detail ? { detail: choice.detail } : {}),
  };
}

async function chooseCli(input, options) {
  const ctx = context(options);
  const raw = typeof input === 'string' ? input.trim().replace(/^"(.*)"$/, '$1') : '';
  if (!raw || raw.length > MAX_CHOSEN_PATH || !ctx.p.isAbsolute(raw)) {
    return { ok: false, error: 'invalid-path' };
  }
  if (!isAllowedBinaryName(raw, ctx)) {
    return { ok: false, error: 'not-grok-build', path: raw };
  }
  if (!isFile(raw)) {
    return { ok: false, error: 'not-found', path: raw };
  }
  if (!isExecutable(raw, ctx.win)) {
    return { ok: false, error: 'not-executable', path: raw };
  }
  const probe = await probeVersion(raw, options);
  if (!probe.ok) {
    return { ok: false, error: probe.tooOld ? 'version-too-old' : 'not-runnable', path: raw, detail: probe.detail };
  }
  try {
    writeJsonAtomic(chosenCliFile(options), { path: raw });
  } catch (error) {
    return { ok: false, error: 'store-failed', detail: String((error && error.message) || error).slice(0, 300) };
  }
  return { ok: true, path: raw, version: probe.version };
}

function clearChosenCli(options) {
  try {
    fs.rmSync(chosenCliFile(options), { force: true });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: 'store-failed', detail: String((error && error.message) || error).slice(0, 300) };
  }
}

module.exports = {
  INSTALL_COMMAND,
  MESSAGES,
  MIN_UNIFIED_MAJOR,
  chooseCli,
  chosenCliFile,
  clearChosenCli,
  compareVersions,
  detectCli,
  isAllowedBinaryName,
  isUnifiedVersion,
  killTree,
  managedCliRoot,
  parseVersion,
  probeVersion,
  readChosenCli,
  readManagedCli,
  resolveCliChoice,
  spawnCli,
};
