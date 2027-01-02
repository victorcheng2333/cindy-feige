'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ACCOUNT_DIR_ARG = '--cindy-account-dir';
const DEFAULT_CONFIG_TOML = [
  '[cli]',
  'auto_update = false',
  '',
].join('\n');

function context(options) {
  const env = (options && options.env) || process.env;
  const platform = (options && options.platform) || process.platform;
  const win = platform === 'win32';
  return { env, platform, win, p: win ? path.win32 : path.posix };
}

function envGet(env, name, win) {
  if (!win) return typeof env[name] === 'string' ? env[name] : undefined;
  const upper = name.toUpperCase();
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === upper && typeof env[key] === 'string') return env[key];
  }
  return undefined;
}

function hostHomeDir(ctx) {
  if (ctx.win) {
    const profile = envGet(ctx.env, 'USERPROFILE', true);
    if (profile) return profile;
    const drive = envGet(ctx.env, 'HOMEDRIVE', true);
    const homePath = envGet(ctx.env, 'HOMEPATH', true);
    return drive && homePath ? drive + homePath : os.homedir();
  }
  return envGet(ctx.env, 'HOME', false) || os.homedir();
}

function storeRoot(options) {
  const ctx = context(options);
  const home = hostHomeDir(ctx);
  if (ctx.win) {
    const local = envGet(ctx.env, 'LOCALAPPDATA', true) || ctx.p.join(home, 'AppData', 'Local');
    return ctx.p.join(local, 'cindy-grok-build');
  }
  return ctx.p.join(home, '.local', 'share', 'cindy-grok-build');
}

function defaultAccountDir(options) {
  const ctx = context(options);
  return ctx.p.join(storeRoot(options), 'accounts', 'default');
}

function parseAccountDirArg(argv) {
  const list = Array.isArray(argv) ? argv : process.argv;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === ACCOUNT_DIR_ARG && typeof list[i + 1] === 'string' && list[i + 1].trim()) {
      return list[i + 1].trim();
    }
  }
  return undefined;
}

function resolveAccountRoot(accountDir, options) {
  if (typeof accountDir === 'string' && accountDir.trim()) {
    const raw = accountDir.trim();
    if (!path.isAbsolute(raw)) {
      throw new Error(`Invalid account directory (must be absolute): ${raw}`);
    }
    return path.resolve(raw);
  }
  return defaultAccountDir(options);
}

function accountSubdirs(accountDir, options) {
  const root = resolveAccountRoot(accountDir, options);
  const home = path.join(root, 'home');
  const grokHome = path.join(root, 'grok');
  const cacheDir = path.join(root, 'cache');
  const isDefault = !(typeof accountDir === 'string' && accountDir.trim());
  return { root, home, grokHome, cacheDir, isDefault };
}

function ensureAccountLayout(accountDir, options) {
  const dirs = accountSubdirs(accountDir, options);
  fs.mkdirSync(dirs.root, { recursive: true, mode: 0o700 });
  fs.mkdirSync(dirs.home, { recursive: true, mode: 0o700 });
  fs.mkdirSync(dirs.grokHome, { recursive: true, mode: 0o700 });
  fs.mkdirSync(dirs.cacheDir, { recursive: true, mode: 0o700 });
  const configPath = path.join(dirs.grokHome, 'config.toml');
  if (!fs.existsSync(configPath)) {
    fs.writeFileSync(configPath, DEFAULT_CONFIG_TOML, { encoding: 'utf8', mode: 0o600 });
  }
  return dirs;
}

function buildAccountEnv(accountDir, options) {
  const dirs = ensureAccountLayout(accountDir, options);
  const base = Object.assign({}, (options && options.env) || process.env);
  delete base.XAI_API_KEY;
  delete base.CURSOR_API_KEY;
  delete base.CURSOR_AUTH_TOKEN;
  delete base.GROK_API_KEY;
  base.HOME = dirs.home;
  base.GROK_HOME = dirs.grokHome;
  base.GROK_DISABLE_AUTOUPDATER = '1';
  if ((options && options.platform || process.platform) === 'win32') {
    base.USERPROFILE = dirs.home;
  }
  return { env: base, dirs };
}

function cacheFilePath(accountDir, filename, options) {
  const dirs = ensureAccountLayout(accountDir, options);
  return path.join(dirs.cacheDir, filename);
}

function writeJsonAtomic(filePath, value) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.${path.basename(filePath)}-${crypto.randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw error;
  }
}

function readJsonSafe(filePath, maxBytes = 256 * 1024) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

module.exports = {
  ACCOUNT_DIR_ARG,
  accountSubdirs,
  buildAccountEnv,
  cacheFilePath,
  context,
  defaultAccountDir,
  ensureAccountLayout,
  envGet,
  hostHomeDir,
  parseAccountDirArg,
  readJsonSafe,
  resolveAccountRoot,
  storeRoot,
  writeJsonAtomic,
};
