'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { buildAccountEnv, cacheFilePath, readJsonSafe, writeJsonAtomic } = require('./account-dir.js');
const { resolveCliChoice } = require('./resolve-cli.js');

const execFileAsync = promisify(execFile);
const ACTIVE_TTL_MS = 5 * 60_000;
const IDLE_TTL_MS = 60 * 60_000;
const STALE_MAX_AGE_MS = 24 * 60 * 60_000;
const PROBE_TIMEOUT_MS = 20_000;
const MAX_WINDOWS = 24;

const inflightByKey = new Map();

function clampPercent(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10));
}

function parseResetMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e12 ? Math.round(value) : Math.round(value * 1000);
  }
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value.trim());
    if (Number.isFinite(ms)) return ms;
  }
  return undefined;
}

function periodInfo(period) {
  const key = String(period || '').toLowerCase().trim();
  if (key === 'weekly' || key === 'week' || key === '7d') return { label: 'Weekly', windowMinutes: 7 * 24 * 60 };
  if (key === 'monthly' || key === 'month' || key === '30d') return { label: 'Monthly', windowMinutes: 30 * 24 * 60 };
  if (key === 'daily' || key === 'day' || key === '24h') return { label: 'Daily', windowMinutes: 24 * 60 };
  if (key === 'five_hour' || key === '5h' || key === 'session') return { label: '5h', windowMinutes: 5 * 60 };
  return null;
}

function remainingPercentFromEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.remainingPercent === 'number') return clampPercent(entry.remainingPercent);
  if (typeof entry.remaining_percent === 'number') return clampPercent(entry.remaining_percent);
  if (typeof entry.usedPercent === 'number') return clampPercent(100 - entry.usedPercent);
  if (typeof entry.used_percent === 'number') return clampPercent(100 - entry.used_percent);
  if (typeof entry.percentUsed === 'number') return clampPercent(100 - entry.percentUsed);
  if (typeof entry.utilization === 'number') {
    const pct = entry.utilization <= 1 ? entry.utilization * 100 : entry.utilization;
    return clampPercent(100 - pct);
  }
  const used = typeof entry.used === 'number' ? entry.used : (typeof entry.usedCents === 'number' ? entry.usedCents : null);
  const limit = typeof entry.limit === 'number' ? entry.limit : (typeof entry.limitCents === 'number' ? entry.limitCents : (typeof entry.total === 'number' ? entry.total : null));
  if (used !== null && limit !== null && limit > 0) {
    return clampPercent(((limit - used) / limit) * 100);
  }
  const remaining = typeof entry.remaining === 'number' ? entry.remaining : null;
  if (remaining !== null && limit !== null && limit > 0) {
    return clampPercent((remaining / limit) * 100);
  }
  return null;
}

function normalizeUsagePayload(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const windows = [];
  const balances = [];

  const pushWindow = (fallbackLabel, entry) => {
    if (windows.length >= MAX_WINDOWS || !entry || typeof entry !== 'object') return;
    const remainingPercent = remainingPercentFromEntry(entry);
    if (remainingPercent === null) return;
    const resetsAt = parseResetMs(entry.resetsAt ?? entry.resets_at ?? entry.resetAt ?? entry.reset_at ?? entry.periodEnd ?? entry.period_end);
    const pInfo = periodInfo(entry.period);
    const windowMinutes = typeof entry.windowMinutes === 'number' ? entry.windowMinutes
      : (typeof entry.window_minutes === 'number' ? entry.window_minutes : (pInfo ? pInfo.windowMinutes : undefined));
    const models = Array.isArray(entry.models) ? entry.models.filter((m) => typeof m === 'string' && m.trim()) : undefined;
    const label = String(entry.label || entry.name || (pInfo ? pInfo.label : fallbackLabel) || 'Plan').slice(0, 80);
    windows.push({
      label,
      remainingPercent,
      ...(resetsAt !== undefined ? { resetsAt } : {}),
      ...(windowMinutes !== undefined ? { windowMinutes } : {}),
      ...(models && models.length ? { models } : {}),
    });
  };

  const candidates = Array.isArray(raw.windows) ? raw.windows
    : (Array.isArray(raw.limits) ? raw.limits
      : (Array.isArray(raw.quotas) ? raw.quotas
        : (Array.isArray(raw.buckets) ? raw.buckets : null)));
  if (candidates) {
    for (let i = 0; i < candidates.length; i++) {
      pushWindow(`Window ${i + 1}`, candidates[i]);
    }
  } else {
    const namedKeys = ['plan', 'included', 'subscription', 'primary', 'secondary', 'monthly', 'weekly', 'daily', 'fiveHour', 'five_hour', 'auto', 'api'];
    for (const key of namedKeys) {
      if (raw[key] && typeof raw[key] === 'object') {
        pushWindow(key, raw[key]);
      }
    }
    if (windows.length === 0) {
      pushWindow(raw.planName || raw.plan || raw.tier || 'Grok', raw);
    }
  }

  if (Array.isArray(raw.balances)) {
    for (const item of raw.balances) {
      if (item && typeof item.currency === 'string' && (typeof item.amount === 'string' || typeof item.amount === 'number')) {
        balances.push({ currency: item.currency.slice(0, 16), amount: String(item.amount) });
      }
    }
  } else if (raw.onDemand && typeof raw.onDemand === 'object' && typeof raw.onDemand.remainingCents === 'number') {
    balances.push({ currency: 'USD', amount: (raw.onDemand.remainingCents / 100).toFixed(2) });
  } else if (typeof raw.balanceCents === 'number') {
    balances.push({ currency: 'USD', amount: (raw.balanceCents / 100).toFixed(2) });
  }

  if (windows.length === 0 && balances.length === 0) return null;
  return {
    updatedAt: now,
    ...(windows.length ? { windows } : {}),
    ...(balances.length ? { balances } : {}),
  };
}

async function probeCliUsage(cliPath, accountDir) {
  const { env } = buildAccountEnv(accountDir);
  const { stdout } = await execFileAsync(cliPath, ['usage', '--json'], {
    env,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
    timeout: PROBE_TIMEOUT_MS,
    windowsHide: true,
  });
  const parsed = JSON.parse(String(stdout || '').trim());
  return { raw: parsed, snapshot: normalizeUsagePayload(parsed, Date.now()) };
}

async function readUsage(params, request, notify) {
  const accountDir = params && typeof params.accountDir === 'string' ? params.accountDir : undefined;
  const force = Boolean(params && params.force);
  const cachePath = cacheFilePath(accountDir, 'usage-cache.json');
  const cached = readJsonSafe(cachePath);
  const now = Date.now();
  const ttl = cached && cached.activeAt && now - cached.activeAt < 30 * 60_000 ? ACTIVE_TTL_MS : IDLE_TTL_MS;

  if (!force && cached && cached.snapshot && typeof cached.snapshot.updatedAt === 'number' && now - cached.snapshot.updatedAt < ttl) {
    return cached.snapshot;
  }

  const wantsPreview = Boolean(request && request.cindy && request.cindy.usagePreview === true && request.id !== undefined && request.id !== null);
  if (wantsPreview && cached && cached.snapshot && typeof notify === 'function') {
    notify('cindy/harness-usage-preview', { requestId: request.id, usage: cached.snapshot });
  }

  const key = accountDir || 'default';
  if (inflightByKey.has(key)) return inflightByKey.get(key);

  const run = (async () => {
    const choice = await resolveCliChoice();
    if (!choice.path) return null;
    try {
      const result = await probeCliUsage(choice.path, accountDir);
      if (result.snapshot) {
        writeJsonAtomic(cachePath, {
          snapshot: result.snapshot,
          activeAt: now,
        });
        return result.snapshot;
      }
      return null;
    } catch {
      if (cached && cached.snapshot && now - cached.snapshot.updatedAt < STALE_MAX_AGE_MS) {
        return cached.snapshot;
      }
      return null;
    } finally {
      inflightByKey.delete(key);
    }
  })();

  inflightByKey.set(key, run);
  return run;
}

module.exports = {
  normalizeUsagePayload,
  periodInfo,
  readUsage,
};
