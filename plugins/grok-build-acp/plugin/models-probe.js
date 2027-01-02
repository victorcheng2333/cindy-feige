'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { buildAccountEnv, cacheFilePath, readJsonSafe, writeJsonAtomic } = require('./account-dir.js');
const { killTree, resolveCliChoice, spawnCli } = require('./resolve-cli.js');

const execFileAsync = promisify(execFile);
const PROBE_TIMEOUT_MS = 22_000;
const STEP_TIMEOUT_MS = 12_000;
const CACHE_TTL_MS = 5 * 60_000;
const MAX_MODELS = 200;
const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const MODES = ['default', 'acceptEdits', 'auto', 'plan'];
const SPEEDS = ['standard', 'fast', 'ultrafast'];

function shortText(value, max) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

function modeKey(value) {
  return String(value || '').toLowerCase().replace(/[-_\s]/g, '');
}

function inferModelGroup(id, meta) {
  if (meta && typeof meta.provider === 'string' && meta.provider.trim()) {
    return shortText(meta.provider, 200);
  }
  const lower = String(id || '').toLowerCase();
  if (lower === 'default' || lower === 'auto') return 'Recommended';
  if (lower.startsWith('grok')) return 'Grok';
  if (lower.startsWith('composer')) return 'Composer';
  if (lower.startsWith('claude')) return 'Claude';
  if (lower.startsWith('gpt') || /^o\d/.test(lower)) return 'OpenAI';
  if (lower.startsWith('gemini')) return 'Gemini';
  return 'Other';
}

function findConfigOption(configOptions, category, ids) {
  if (!Array.isArray(configOptions)) return undefined;
  return configOptions.find((entry) => entry && typeof entry === 'object' && entry.type === 'select' && entry.category === category)
    || configOptions.find((entry) => entry && typeof entry === 'object' && entry.type === 'select' && ids.includes(entry.id));
}

function extractModesFromList(list, currentId) {
  if (!Array.isArray(list)) return {};
  const modes = [];
  let defaultMode;
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rawVal = typeof item.value === 'string' ? item.value : (typeof item.id === 'string' ? item.id : '');
    if (!rawVal) continue;
    const mapped = MODES.find((candidate) => modeKey(candidate) === modeKey(rawVal));
    if (!mapped || modes.includes(mapped)) continue;
    modes.push(mapped);
    if (rawVal === currentId) defaultMode = mapped;
  }
  if (!modes.length) return {};
  return { modes, ...(defaultMode ? { defaultMode } : {}) };
}

function extractModes(configOptions, sessionModes) {
  const option = findConfigOption(configOptions, 'mode', ['mode']);
  if (option && Array.isArray(option.options)) {
    const res = extractModesFromList(option.options, option.currentValue);
    if (res.modes && res.modes.length) return res;
  }
  if (sessionModes && Array.isArray(sessionModes.availableModes)) {
    return extractModesFromList(sessionModes.availableModes, sessionModes.currentModeId);
  }
  return {};
}

function extractEfforts(configOptions) {
  const option = findConfigOption(configOptions, 'thought_level', ['thought_level', 'reasoning_effort']);
  if (!option || !Array.isArray(option.options)) return {};
  const values = option.options
    .filter((item) => item && typeof item === 'object' && typeof item.value === 'string')
    .map((item) => item.value.toLowerCase());
  const efforts = EFFORTS.filter((level) => values.includes(level));
  if (!efforts.length) return {};
  const current = typeof option.currentValue === 'string' ? option.currentValue.toLowerCase() : '';
  return { efforts, ...(efforts.includes(current) ? { defaultEffort: current } : {}) };
}

function extractSpeeds(configOptions) {
  const option = findConfigOption(configOptions, 'speed', ['speed', 'fast']);
  if (!option || !Array.isArray(option.options)) return undefined;
  if (option.id === 'fast') {
    const hasTrue = option.options.some((item) => item && String(item.value).toLowerCase() === 'true');
    return hasTrue ? ['standard', 'fast'] : undefined;
  }
  const values = option.options
    .filter((item) => item && typeof item === 'object' && typeof item.value === 'string')
    .map((item) => item.value.toLowerCase());
  const speeds = SPEEDS.filter((speed) => values.includes(speed));
  if (speeds.length <= 1 && speeds[0] === 'standard') return undefined;
  return speeds.length ? speeds : undefined;
}

function extractEffortsFromMeta(meta) {
  if (!meta || !Array.isArray(meta.reasoningEfforts)) return {};
  const rawValues = meta.reasoningEfforts
    .map((entry) => (typeof entry === 'string' ? entry : (entry && (entry.value || entry.id))))
    .filter((value) => typeof value === 'string')
    .map((value) => value.toLowerCase());
  const efforts = EFFORTS.filter((level) => rawValues.includes(level));
  if (!efforts.length) return {};
  const defaultEntry = meta.reasoningEfforts.find((entry) => entry && entry.default === true);
  const rawDefault = (typeof meta.reasoningEffort === 'string' && meta.reasoningEffort)
    || (defaultEntry && (defaultEntry.value || defaultEntry.id))
    || '';
  const defaultEffort = rawDefault.toLowerCase();
  return { efforts, ...(efforts.includes(defaultEffort) ? { defaultEffort } : {}) };
}

function extractSpeedsFromMeta(meta) {
  if (!meta || !Array.isArray(meta.modelOptions)) return undefined;
  const fastOption = meta.modelOptions.find((entry) => entry && entry.id === 'fast');
  if (!fastOption || !Array.isArray(fastOption.values)) return undefined;
  const hasTrue = fastOption.values.some((entry) => entry && String(entry.value).toLowerCase() === 'true');
  return hasTrue ? ['standard', 'fast'] : undefined;
}

function extractModelsFromModelState(modelState) {
  const list = modelState && Array.isArray(modelState.availableModels) ? modelState.availableModels : [];
  const models = [];
  const seen = new Set();
  for (const item of list) {
    if (!item || typeof item !== 'object' || models.length >= MAX_MODELS) continue;
    const id = shortText(item.modelId || item.id, 256);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const meta = item._meta && typeof item._meta === 'object' ? item._meta : null;
    const name = shortText(item.name, 200) || id;
    const description = shortText(item.description, 200);
    const group = shortText(item.group, 200) || inferModelGroup(id, meta);
    const effort = extractEffortsFromMeta(meta);
    const speeds = extractSpeedsFromMeta(meta);
    models.push({
      id,
      name,
      ...(description ? { description } : {}),
      ...(group ? { group } : {}),
      ...(effort.efforts ? { efforts: effort.efforts } : {}),
      ...(effort.defaultEffort ? { defaultEffort: effort.defaultEffort } : {}),
      ...(speeds ? { speeds } : {}),
    });
  }
  return models;
}

function extractModelsFromConfigOptions(configOptions) {
  const option = findConfigOption(configOptions, 'model', ['model']);
  if (!option || !Array.isArray(option.options)) return { option: null, models: [] };
  const models = [];
  const seen = new Set();
  const addItem = (item, groupName) => {
    if (!item || typeof item !== 'object' || models.length >= MAX_MODELS) return;
    const id = shortText(item.value, 256);
    if (!id || seen.has(id)) return;
    seen.add(id);
    const name = shortText(item.name, 200) || id;
    const description = shortText(item.description, 200);
    const group = shortText(groupName || item.group, 200) || inferModelGroup(id, null);
    models.push({
      id,
      name,
      ...(description ? { description } : {}),
      ...(group ? { group } : {}),
    });
  };
  for (const entry of option.options) {
    if (entry && typeof entry === 'object' && Array.isArray(entry.options)) {
      const groupName = shortText(entry.name || entry.group, 200);
      for (const nested of entry.options) addItem(nested, groupName);
    } else {
      addItem(entry, undefined);
    }
  }
  return { option, models };
}

function parseCliModelsOutput(text) {
  const lines = String(text || '').split(/\r?\n/);
  const models = [];
  const seen = new Set();
  for (const raw of lines) {
    const line = raw.trim();
    const match = /^(?:[-*]\s+)([A-Za-z0-9._:/-]+)(?:\s+\(([^)]+)\))?(?:\s+-\s+(.+))?$/.exec(line);
    if (!match) continue;
    const id = match[1];
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = id === 'default' ? 'Auto' : id;
    const description = shortText(match[3], 200);
    models.push({ id, name, group: inferModelGroup(id, null), ...(description ? { description } : {}) });
    if (models.length >= MAX_MODELS) break;
  }
  return models;
}

function createRpcClient(child) {
  let nextId = 1;
  const pending = new Map();
  let buf = '';

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).replace(/\r$/, '');
      buf = buf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg && msg.id !== undefined && !msg.method && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) entry.reject(Object.assign(new Error(msg.error.message || 'RPC error'), { rpcError: msg.error }));
        else entry.resolve(msg.result);
      }
    }
  });

  const failAll = (reason) => {
    for (const [id, entry] of pending.entries()) {
      pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
  };
  child.on('exit', (code) => failAll(`ACP probe exited (${code ?? 'signal'})`));
  child.on('error', (error) => failAll(String((error && error.message) || error)));

  return {
    request(method, params, timeoutMs = STEP_TIMEOUT_MS) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`${method} timed out`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        try {
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        } catch (error) {
          pending.delete(id);
          clearTimeout(timer);
          reject(error);
        }
      });
    },
  };
}

async function probeViaAcp(cliPath, accountDir) {
  const { env } = buildAccountEnv(accountDir);
  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-gb-probe-'));
  let child;
  const hardTimer = setTimeout(() => {
    if (child) killTree(child, 'SIGKILL');
  }, PROBE_TIMEOUT_MS);
  try {
    child = spawnCli(cliPath, ['agent', '--no-leader', 'stdio'], {
      cwd: probeDir,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const rpc = createRpcClient(child);
    const init = await rpc.request('initialize', {
      protocolVersion: 1,
      clientInfo: { name: 'cindy-grok-probe', version: '0.1.0' },
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    }, STEP_TIMEOUT_MS);

    let session;
    try {
      session = await rpc.request('session/new', { cwd: probeDir, mcpServers: [] }, STEP_TIMEOUT_MS);
    } catch (error) {
      const code = error && error.rpcError && error.rpcError.code;
      const msg = String((error && error.message) || '').toLowerCase();
      if (code === -32000 || /auth|sign\s*in|logged\s*in/.test(msg)) {
        return { supported: true, signedOut: true, models: [] };
      }
      throw error;
    }

    const configOptions = Array.isArray(session && session.configOptions) ? session.configOptions : [];
    const richModels = extractModelsFromModelState(session && session.models);
    const optionModels = extractModelsFromConfigOptions(configOptions).models;
    const initModels = extractModelsFromModelState(init && init._meta && init._meta.modelState);
    const models = richModels.length ? richModels : (optionModels.length ? optionModels : initModels);
    const { modes, defaultMode } = extractModes(configOptions, session && session.modes);

    return {
      supported: true,
      signedOut: false,
      models,
      ...(modes ? { modes } : {}),
      ...(defaultMode ? { defaultMode } : {}),
    };
  } finally {
    clearTimeout(hardTimer);
    if (child) killTree(child, 'SIGKILL');
    try { fs.rmSync(probeDir, { recursive: true, force: true }); } catch {}
  }
}

async function listModels(params) {
  const accountDir = params && typeof params.accountDir === 'string' ? params.accountDir : undefined;
  const force = Boolean(params && params.force);
  const cachePath = cacheFilePath(accountDir, 'models-cache.json');
  if (!force) {
    const cached = readJsonSafe(cachePath);
    if (cached && typeof cached.updatedAt === 'number' && Date.now() - cached.updatedAt < CACHE_TTL_MS && Array.isArray(cached.models) && cached.models.length > 0) {
      return Object.assign({ supported: true, cached: true }, cached);
    }
  }

  const choice = await resolveCliChoice();
  if (!choice.path) return { supported: false, reason: 'not-installed' };

  try {
    const acp = await probeViaAcp(choice.path, accountDir);
    if (acp.signedOut) {
      return { supported: true, signedOut: true, models: [] };
    }
    let models = acp.models;
    if (!models.length) {
      const { env } = buildAccountEnv(accountDir);
      try {
        const { stdout } = await execFileAsync(choice.path, ['models'], { env, encoding: 'utf8', timeout: 10_000, windowsHide: true });
        models = parseCliModelsOutput(stdout);
      } catch {}
    }
    const payload = {
      updatedAt: Date.now(),
      models,
      ...(acp.modes ? { modes: acp.modes } : {}),
      ...(acp.defaultMode ? { defaultMode: acp.defaultMode } : {}),
    };
    if (models.length > 0) writeJsonAtomic(cachePath, payload);
    return Object.assign({ supported: true, signedOut: false }, payload);
  } catch (error) {
    const cached = readJsonSafe(cachePath);
    if (cached && Array.isArray(cached.models) && cached.models.length > 0) {
      return Object.assign({ supported: true, stale: true }, cached);
    }
    return { supported: false, reason: String((error && error.message) || error).slice(0, 200) };
  }
}

module.exports = {
  extractEfforts,
  extractEffortsFromMeta,
  extractModelsFromConfigOptions,
  extractModelsFromModelState,
  extractModes,
  extractSpeeds,
  extractSpeedsFromMeta,
  inferModelGroup,
  listModels,
  parseCliModelsOutput,
};
