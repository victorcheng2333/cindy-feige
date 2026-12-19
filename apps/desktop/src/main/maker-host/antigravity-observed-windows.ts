import { rmSync } from 'node:fs';
import { atomicWriteFileSync, readAtomicFileSync } from '../utils/atomicWriteFile.js';

export const AGY_OBSERVED_CONTEXT_WINDOW_TTL_MS = 7 * 24 * 60 * 60_000;
const MAX_OBSERVED_CONTEXT_WINDOW_ENTRIES = 128;
const MAX_FUTURE_CLOCK_SKEW_MS = 5 * 60_000;

export interface ObservedContextWindowEntry {
  contextWindow: number;
  observedAtMs: number;
}

export function isValidObservedContextWindow(size: unknown, maxWindow: number): size is number {
  return typeof size === 'number' && Number.isSafeInteger(size) && size > 0 && size <= maxWindow;
}

export function sanitizeObservedContextWindows(
  raw: unknown,
  nowMs: number,
  maxWindow: number,
  ttlMs = AGY_OBSERVED_CONTEXT_WINDOW_TTL_MS,
): Record<string, ObservedContextWindowEntry> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const entries: Array<[string, ObservedContextWindowEntry]> = [];
  for (const [modelId, value] of Object.entries(raw as Record<string, unknown>)) {
    const trimmedId = modelId.trim();
    if (!trimmedId || !value || typeof value !== 'object' || Array.isArray(value)) continue;
    const record = value as Record<string, unknown>;
    const size = record.contextWindow;
    const observedAtMs = record.observedAtMs;
    if (!isValidObservedContextWindow(size, maxWindow)) continue;
    if (typeof observedAtMs !== 'number' || !Number.isFinite(observedAtMs)) continue;
    if (observedAtMs > nowMs + MAX_FUTURE_CLOCK_SKEW_MS) continue;
    if (nowMs - observedAtMs > ttlMs) continue;
    entries.push([trimmedId, { contextWindow: size, observedAtMs }]);
  }
  entries.sort((a, b) => b[1].observedAtMs - a[1].observedAtMs);
  return Object.fromEntries(entries.slice(0, MAX_OBSERVED_CONTEXT_WINDOW_ENTRIES));
}

export function readPersistedObservedContextWindows(
  filePath: string,
  maxWindow: number,
  nowMs = Date.now(),
  ttlMs = AGY_OBSERVED_CONTEXT_WINDOW_TTL_MS,
): Record<string, ObservedContextWindowEntry> {
  try {
    const raw = readAtomicFileSync(filePath);
    if (!raw) return {};
    return sanitizeObservedContextWindows(JSON.parse(raw), nowMs, maxWindow, ttlMs);
  } catch {
    return {};
  }
}

export function recordPersistedObservedContextWindows(
  filePath: string,
  updates: ReadonlyArray<{ modelId: string; contextWindow: number }>,
  maxWindow: number,
  nowMs = Date.now(),
  ttlMs = AGY_OBSERVED_CONTEXT_WINDOW_TTL_MS,
): Record<string, ObservedContextWindowEntry> {
  const existing = readPersistedObservedContextWindows(filePath, maxWindow, nowMs, ttlMs);
  let changed = false;
  const next: Record<string, ObservedContextWindowEntry> = { ...existing };
  for (const update of updates) {
    const modelId = update.modelId.trim();
    if (!modelId || !isValidObservedContextWindow(update.contextWindow, maxWindow)) continue;
    const prev = next[modelId];
    if (prev && prev.contextWindow === update.contextWindow && nowMs - prev.observedAtMs < 60_000) {
      continue;
    }
    next[modelId] = { contextWindow: update.contextWindow, observedAtMs: nowMs };
    changed = true;
  }
  const pruned = sanitizeObservedContextWindows(next, nowMs, maxWindow, ttlMs);
  if (changed) {
    try {
      atomicWriteFileSync(filePath, JSON.stringify(pruned));
    } catch {
    }
  }
  return pruned;
}

export function clearPersistedObservedContextWindows(filePath: string): void {
  try {
    rmSync(filePath, { force: true });
  } catch {
  }
}
