import type { AntigravityQuotaSnapshot, AntigravityQuotaWindow } from '../../shared/antigravityQuota.js';
export type { AntigravityQuotaSnapshot } from '../../shared/antigravityQuota.js';

export function supportsAntigravityQuota(version: string): boolean {
  const match = version.trim().match(/^(\d+)\.(\d+)\.(\d+)(?:\s|$)/);
  if (!match) return false;
  const [major, minor, patch] = match.slice(1).map(Number);
  return major > 1 || (major === 1 && (minor > 5 || (minor === 5 && patch >= 12)));
}

/** agy --output-format json --print /usage produces a zero-turn command receipt. */
export function parseAntigravityQuota(stdout: string, fetchedAtMs: number): AntigravityQuotaSnapshot | null {
  let result: {
    status?: string;
    num_turns?: number;
    command?: { name?: string; data?: { groups?: Array<{
      name?: string;
      buckets?: Array<{ window?: string; remaining_fraction?: number; reset_time?: string }>;
    }> } };
  } | null;
  try { result = JSON.parse(stdout); }
  catch { return null; }
  if (result?.status !== 'SUCCESS' || result.num_turns !== 0 || result.command?.name !== 'usage') return null;
  const groups = result.command.data?.groups;
  if (!Array.isArray(groups)) return null;

  const windows = new Map<string, AntigravityQuotaWindow>();
  groupsLoop: for (const group of groups) {
    // Keep any readable label (e.g. `gemini_3_pro`, `Pro: Thinking`); drop control and
    // invisible format characters, and bound the length shown in the UI and the cats.
    const name = typeof group?.name === 'string' ? group.name.trim() : '';
    if (!/^[^\p{C}]{1,80}$/u.test(name) || !/[\p{L}\p{N}]/u.test(name) || !Array.isArray(group.buckets)) continue;
    for (const bucket of group.buckets) {
      const minutes = bucket?.window === '5h' ? 300 : bucket?.window === 'weekly' ? 10080 : undefined;
      const fraction = bucket?.remaining_fraction;
      if (!minutes || typeof fraction !== 'number' || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) continue;
      const date = typeof bucket.reset_time === 'string' ? bucket.reset_time.trim() : '';
      const reset = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(date) ? Date.parse(date) : NaN;
      windows.set(`${name}:${minutes}`, {
        group: name,
        minutes,
        remaining: Math.round(fraction * 1_000_000) / 10_000,
        resetsAtMs: Number.isFinite(reset) && reset > 0 ? reset : null,
      });
      if (windows.size >= 32) break groupsLoop;
    }
  }
  return windows.size ? { windows: [...windows.values()], fetchedAtMs } : null;
}

/** Validates a persisted quota cache snapshot against the same structural bounds as live `/usage`. */
export function sanitizeAntigravityQuotaSnapshot(
  raw: unknown,
  nowMs: number,
  maxAgeMs = 24 * 60 * 60_000,
): AntigravityQuotaSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const candidate = raw as { fetchedAtMs?: unknown; windows?: unknown };
  const fetchedAtMs = candidate.fetchedAtMs;
  if (
    typeof fetchedAtMs !== 'number'
    || !Number.isFinite(fetchedAtMs)
    || fetchedAtMs <= 0
    || nowMs - fetchedAtMs > maxAgeMs
  ) {
    return null;
  }
  if (!Array.isArray(candidate.windows) || candidate.windows.length === 0 || candidate.windows.length > 32) {
    return null;
  }
  const windows: AntigravityQuotaWindow[] = [];
  for (const row of candidate.windows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
    const item = row as Record<string, unknown>;
    const group = typeof item.group === 'string' ? item.group.trim() : '';
    if (!/^[^\p{C}]{1,80}$/u.test(group) || !/[\p{L}\p{N}]/u.test(group)) return null;
    if (item.minutes !== 300 && item.minutes !== 10080) return null;
    if (typeof item.remaining !== 'number' || !Number.isFinite(item.remaining) || item.remaining < 0 || item.remaining > 100) {
      return null;
    }
    const resetsAtMs = item.resetsAtMs === null
      ? null
      : typeof item.resetsAtMs === 'number' && Number.isFinite(item.resetsAtMs) && item.resetsAtMs > 0
        ? item.resetsAtMs
        : undefined;
    if (resetsAtMs === undefined) return null;
    windows.push({ group, minutes: item.minutes, remaining: item.remaining, resetsAtMs });
  }
  return windows.length ? { windows, fetchedAtMs } : null;
}
