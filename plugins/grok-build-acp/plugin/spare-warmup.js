'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readJsonSafe, writeJsonAtomic } = require('./account-dir.js');
const { managedCliRoot, chosenCliFile } = require('./resolve-cli.js');

const IDLE_BEFORE_WARMUP_MS = 1_500;
const WATCH_INTERVAL_MS = 5_000;
const RELEASE_DELAY_MS = 60_000;
const LAST_PROJECT_FILE = 'last-project.json';
const ID_PREFIX = 'cindy-spare-';

function fileStamp(file) {
  try {
    const stat = fs.statSync(file);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return 'missing';
  }
}

function readLastProject(cacheDir) {
  const saved = readJsonSafe(path.join(cacheDir, LAST_PROJECT_FILE), 16 * 1024);
  const cwd = saved && typeof saved.cwd === 'string' ? saved.cwd : '';
  try {
    return path.isAbsolute(cwd) && fs.statSync(cwd).isDirectory() ? cwd : null;
  } catch {
    return null;
  }
}

function rememberProject(cacheDir, cwd) {
  if (readLastProject(cacheDir) === cwd) return;
  try { writeJsonAtomic(path.join(cacheDir, LAST_PROJECT_FILE), { cwd }); } catch {}
}

function launchStamp(grokHome) {
  return [
    path.join(grokHome, 'auth.json'),
    path.join(grokHome, 'config.toml'),
    path.join(managedCliRoot(), 'current.json'),
    chosenCliFile(),
  ].map(fileStamp).join('|');
}

function createSpareWarmup(options) {
  const { cwd, send, onStale, readStamp } = options;
  const setTimer = options.setTimer || setTimeout;
  const clearTimer = options.clearTimer || clearTimeout;
  const initializeId = `${ID_PREFIX}initialize`;
  const sessionRequestId = `${ID_PREFIX}session`;
  const connectId = `${ID_PREFIX}connect`;
  const closeId = `${ID_PREFIX}close`;
  const queued = [];
  let state = 'waiting';
  let claimed = false;
  let spareSessionId = null;
  let stamp = null;
  let watchTimer = null;
  let releaseTimer = null;

  const write = (id, method, params) => send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  const releaseLater = () => {
    if (!claimed || !spareSessionId || releaseTimer) return;
    releaseTimer = setTimer(() => write(closeId, 'session/close', { sessionId: spareSessionId }), RELEASE_DELAY_MS);
    if (releaseTimer && typeof releaseTimer.unref === 'function') releaseTimer.unref();
  };
  const flush = () => {
    for (const line of queued.splice(0)) options.forward(line);
  };
  const watch = () => {
    watchTimer = setTimer(() => {
      if (claimed) return;
      if (readStamp() !== stamp) {
        onStale();
        return;
      }
      watch();
    }, WATCH_INTERVAL_MS);
    if (watchTimer && typeof watchTimer.unref === 'function') watchTimer.unref();
  };
  const startTimer = setTimer(() => {
    if (claimed) return;
    state = 'initializing';
    write(initializeId, 'initialize', {
      protocolVersion: 1,
      clientInfo: { name: 'cindy', version: '0' },
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        subagents: {},
        elicitation: { form: {} },
      },
    });
  }, options.idleMs ?? IDLE_BEFORE_WARMUP_MS);

  return {
    fromClient(line) {
      if (!claimed) {
        claimed = true;
        clearTimer(startTimer);
        clearTimer(watchTimer);
        releaseLater();
      }
      if (state === 'initializing') {
        queued.push(line);
        return true;
      }
      return false;
    },
    fromAgent(line) {
      if (state === 'waiting') return !claimed;
      const mine = line.includes(ID_PREFIX) || (spareSessionId !== null && line.includes(spareSessionId));
      if (!mine) return !claimed;
      let message;
      try { message = JSON.parse(line); } catch { return !claimed; }
      if (message.id === initializeId) {
        state = 'initialized';
        if (message.error) {
          flush();
          return true;
        }
        if (!claimed) write(sessionRequestId, 'session/new', { cwd: cwd(), mcpServers: [] });
        flush();
        return true;
      }
      if (message.id === sessionRequestId) {
        spareSessionId = message.result && typeof message.result.sessionId === 'string' ? message.result.sessionId : null;
        if (spareSessionId && !claimed) write(connectId, '_x.ai/mcp/list', { sessionId: spareSessionId });
        releaseLater();
        state = 'ready';
        if (!claimed) {
          stamp = readStamp();
          watch();
        }
        return true;
      }
      if (message.id === connectId || message.id === closeId) return true;
      if (message.params && message.params.sessionId === spareSessionId) return true;
      return !claimed;
    },
    state: () => state,
  };
}

module.exports = { createSpareWarmup, launchStamp, readLastProject, rememberProject };
