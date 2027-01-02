'use strict';

const crypto = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { buildAccountEnv } = require('./account-dir.js');
const { killTree, resolveCliChoice, spawnCli } = require('./resolve-cli.js');

const execFileAsync = promisify(execFile);
const STATUS_TIMEOUT_MS = 12_000;
const LOGIN_TIMEOUT_MS = 10 * 60_000;
const LOGIN_PROGRESS_INTERVAL_MS = 10_000;
const CANCEL_KILL_GRACE_MS = 2_000;
const MAX_EMAIL = 254;
const EMAIL_RE = /^[^\s@<>"',;:]+@[^\s@<>"',;:]+\.[^\s@<>"',;:]+$/;
const LOGIN_URL_RE = /https:\/\/[^\s"'<>]+/;

let activeLogin = null;

function accountKey(accountDir) {
  return typeof accountDir === 'string' && accountDir.trim() ? accountDir.trim() : 'default';
}

function fingerprintOf(identity) {
  const raw = (identity && (identity.email || identity.name || identity.detail) || '').trim().toLowerCase();
  if (!raw) return undefined;
  return crypto.createHash('sha256').update(`grok-build:${raw}`).digest('hex').slice(0, 32);
}

function openExternalUrl(url) {
  if (typeof url !== 'string' || !/^https:\/\//.test(url)) return;
  try {
    if (process.platform === 'darwin') {
      const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
      child.unref();
    } else if (process.platform === 'win32') {
      const child = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
    } else {
      const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
      child.unref();
    }
  } catch {}
}

function parseWhoamiOutput(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') {
      const userInfo = parsed.userInfo && typeof parsed.userInfo === 'object' ? parsed.userInfo : null;
      const signedIn = parsed.isAuthenticated === true
        || parsed.status === 'authenticated'
        || parsed.loggedIn === true
        || parsed.signedIn === true
        || parsed.authenticated === true
        || Boolean(parsed.email || parsed.userEmail || (userInfo && userInfo.email) || parsed.username || parsed.user);
      const email = typeof parsed.email === 'string' ? parsed.email
        : (typeof parsed.userEmail === 'string' ? parsed.userEmail
          : (userInfo && typeof userInfo.email === 'string' ? userInfo.email : undefined));
      const fullName = userInfo
        ? [userInfo.firstName, userInfo.lastName].filter((part) => typeof part === 'string' && part.trim()).join(' ').trim()
        : '';
      const name = typeof parsed.name === 'string' ? parsed.name
        : (typeof parsed.username === 'string' ? parsed.username : (fullName || undefined));
      const plan = typeof parsed.subscriptionTier === 'string' ? parsed.subscriptionTier
        : (typeof parsed.plan === 'string' ? parsed.plan : (typeof parsed.tier === 'string' ? parsed.tier : undefined));
      return { signedIn, email, name, plan };
    }
  } catch {}
  if (/not\s+(?:logged|signed)\s+in/i.test(text)) {
    return { signedIn: false };
  }
  const emailMatch = text.match(/[^\s@<>"',;:]+@[^\s@<>"',;:]+\.[^\s@<>"',;:]+/);
  if (emailMatch && emailMatch[0].length <= MAX_EMAIL) {
    return { signedIn: true, email: emailMatch[0] };
  }
  return null;
}

async function runCliJsonCommand(cliPath, args, env, timeoutMs = STATUS_TIMEOUT_MS) {
  try {
    const { stdout, stderr } = await execFileAsync(cliPath, args, {
      env,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
      timeout: timeoutMs,
      windowsHide: true,
    });
    return { ok: true, stdout: String(stdout || ''), stderr: String(stderr || '') };
  } catch (error) {
    return {
      ok: false,
      stdout: String((error && error.stdout) || ''),
      stderr: String((error && error.stderr) || ''),
      message: String((error && error.message) || error).slice(0, 240),
    };
  }
}

async function accountStatus(params) {
  const accountDir = params && typeof params.accountDir === 'string' ? params.accountDir : undefined;
  const choice = await resolveCliChoice();
  if (!choice.path) return null;

  const { env } = buildAccountEnv(accountDir);
  const about = await runCliJsonCommand(choice.path, ['about', '--json'], env);
  let email;
  let plan;
  let name;
  let signedIn = false;

  if (about.ok) {
    try {
      const parsed = JSON.parse(about.stdout.trim());
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.userEmail === 'string' && EMAIL_RE.test(parsed.userEmail.trim())) {
          email = parsed.userEmail.trim();
          signedIn = true;
        }
        if (typeof parsed.subscriptionTier === 'string' && parsed.subscriptionTier.trim()) {
          plan = parsed.subscriptionTier.trim();
          signedIn = true;
        }
      }
    } catch {}
  }

  if (!signedIn || !email) {
    const whoami = await runCliJsonCommand(choice.path, ['whoami', '--format', 'json'], env);
    const parsed = parseWhoamiOutput(whoami.stdout || whoami.stderr);
    if (parsed) {
      if (parsed.signedIn) signedIn = true;
      if (!email && parsed.email && EMAIL_RE.test(parsed.email.trim())) email = parsed.email.trim();
      if (!name && parsed.name && parsed.name.trim()) name = parsed.name.trim();
      if (!plan && parsed.plan && parsed.plan.trim()) plan = parsed.plan.trim();
    }
  }

  if (!signedIn) {
    return { state: 'signed-out' };
  }

  const identity = {};
  if (email) identity.email = email;
  if (name) identity.name = name;
  if (!email && !name) identity.detail = 'Grok Build';
  const fingerprint = fingerprintOf(identity);
  return {
    state: 'signed-in',
    identity,
    ...(plan ? { plan } : {}),
    ...(fingerprint ? { fingerprint } : {}),
  };
}

function stopLoginChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  killTree(child, 'SIGTERM');
  const timer = setTimeout(() => killTree(child, 'SIGKILL'), CANCEL_KILL_GRACE_MS);
  if (typeof timer.unref === 'function') timer.unref();
  child.once('exit', () => clearTimeout(timer));
}

async function accountLogin(params, notify) {
  const accountDir = params && typeof params.accountDir === 'string' ? params.accountDir : undefined;
  const emit = typeof notify === 'function' ? notify : () => {};
  const key = accountKey(accountDir);
  if (activeLogin) {
    return { ok: false, error: 'busy', message: 'Another Grok Build sign-in is already in progress.' };
  }

  const choice = await resolveCliChoice();
  if (!choice.path) {
    return { ok: false, error: 'failed', message: 'Grok Build 2.x CLI is not installed.' };
  }

  const { env } = buildAccountEnv(accountDir);
  let child;
  try {
    child = spawnCli(choice.path, ['login', '--oauth'], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    return { ok: false, error: 'failed', message: String((error && error.message) || error).slice(0, 200) };
  }

  const state = { key, child, cancelled: false, authUrl: null, browserOpened: false };
  activeLogin = state;

  return new Promise((resolve) => {
    let settled = false;
    let outputTail = '';
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearInterval(progressTimer);
      if (activeLogin === state) activeLogin = null;
      resolve(result);
    };

    const inspectChunk = (chunk) => {
      const text = String(chunk || '');
      outputTail = (outputTail + text).slice(-4096);
      if (!state.authUrl) {
        const match = LOGIN_URL_RE.exec(outputTail);
        if (match) {
          state.authUrl = match[0];
          if (!state.browserOpened) {
            state.browserOpened = true;
            openExternalUrl(state.authUrl);
          }
          emit('login-url', { accountKey: key, url: state.authUrl });
          emit('progress', { stage: 'waiting-for-browser', url: state.authUrl });
        }
      }
    };

    child.stdout.on('data', inspectChunk);
    child.stderr.on('data', inspectChunk);

    const progressTimer = setInterval(() => {
      emit('progress', {
        stage: 'waiting-for-browser',
        ...(state.authUrl ? { url: state.authUrl } : {}),
      });
    }, LOGIN_PROGRESS_INTERVAL_MS);

    const timeoutTimer = setTimeout(() => {
      stopLoginChild(child);
      finish({ ok: false, error: 'timeout', message: 'Sign-in timed out before completing in the browser.' });
    }, LOGIN_TIMEOUT_MS);

    child.on('error', (error) => {
      finish({ ok: false, error: 'failed', message: String((error && error.message) || error).slice(0, 200) });
    });

    child.on('close', async (code) => {
      if (state.cancelled) {
        finish({ ok: false, error: 'cancelled' });
        return;
      }
      if (code === 0) {
        const verified = await accountStatus({ accountDir }).catch(() => null);
        if (verified && verified.state === 'signed-in') {
          emit('account-ready', { accountDir: accountDir || null, status: verified });
          finish({ ok: true });
          return;
        }
      }
      const line = outputTail.replace(/\s+/g, ' ').trim().slice(-200);
      finish({
        ok: false,
        error: 'failed',
        message: line || `Grok Build sign-in exited with code ${code ?? 'unknown'}`,
      });
    });
  });
}

function accountLoginCancel(params) {
  const accountDir = params && typeof params.accountDir === 'string' ? params.accountDir : undefined;
  const key = accountKey(accountDir);
  if (activeLogin && (!accountDir || activeLogin.key === key)) {
    activeLogin.cancelled = true;
    stopLoginChild(activeLogin.child);
  }
  return { ok: true };
}

module.exports = {
  accountLogin,
  accountLoginCancel,
  accountStatus,
  fingerprintOf,
  parseWhoamiOutput,
};
