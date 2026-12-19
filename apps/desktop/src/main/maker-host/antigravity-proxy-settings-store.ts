import { rmSync } from 'node:fs';
import {
  MAX_MODEL_COMPACTION_PCT,
  MIN_MODEL_COMPACTION_PCT,
} from '../../shared/modelContextLimit.js';
import { ownerScopedUserDataPath } from '../appSessionState.js';
import { atomicWriteFileSync, readAtomicFileSync } from '../utils/atomicWriteFile.js';

export function normalizeAntigravityProxy(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return undefined;
  const address = value.trim();
  if (!address) return '';
  try {
    const url = new URL(address);
    if (!['http:', 'https:', 'socks5:', 'socks5h:'].includes(url.protocol) ||
      !url.hostname || url.username || url.password || url.pathname && url.pathname !== '/' ||
      url.search || url.hash) return undefined;
    return address;
  } catch {
    return undefined;
  }
}

function settingsPath(): string {
  return ownerScopedUserDataPath('antigravity', 'proxy.json');
}

export function readAntigravityProxy(): string | undefined {
  const text = readAtomicFileSync(settingsPath());
  if (text === null) return undefined;
  try {
    return normalizeAntigravityProxy(JSON.parse(text));
  } catch {
    return undefined;
  }
}

export function writeAntigravityProxy(address: string): void {
  atomicWriteFileSync(settingsPath(), JSON.stringify(address));
}

function runtimeSettingsPath(): string {
  return ownerScopedUserDataPath('antigravity', 'settings.json');
}

function readEnvUseG1Credits(): boolean {
  return process.env.CINDY_AGY_USE_G1_CREDITS?.trim() === '1';
}

const VALID_EXECUTOR_MODEL_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

function readRuntimeSettingsObject(): Record<string, unknown> {
  const text = readAtomicFileSync(runtimeSettingsPath());
  if (text === null) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? { ...(parsed as Record<string, unknown>) }
      : {};
  } catch {
    return {};
  }
}

function writeRuntimeSettingsObject(next: Record<string, unknown>): void {
  const file = runtimeSettingsPath();
  if (Object.keys(next).length === 0) {
    try { rmSync(file, { force: true }); } catch { }
    return;
  }
  atomicWriteFileSync(file, JSON.stringify(next));
}

export function readAntigravityUseG1CreditsOverride(): boolean | undefined {
  const parsed = readRuntimeSettingsObject();
  const flag = parsed.useG1Credits;
  return typeof flag === 'boolean' ? flag : undefined;
}

export function readAntigravityUseG1Credits(): boolean {
  return readAntigravityUseG1CreditsOverride() ?? readEnvUseG1Credits();
}

export function writeAntigravityUseG1Credits(enabled: boolean): void {
  const next = readRuntimeSettingsObject();
  if (!enabled && !readEnvUseG1Credits()) {
    delete next.useG1Credits;
  } else {
    next.useG1Credits = enabled;
  }
  writeRuntimeSettingsObject(next);
}

export function normalizeAntigravityOrchestratorExecutor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return '';
  return VALID_EXECUTOR_MODEL_ID.test(trimmed) ? trimmed : undefined;
}

export function readAntigravityOrchestratorExecutorOverride(): string | undefined {
  const parsed = readRuntimeSettingsObject();
  const raw = parsed.orchestratorExecutorModel;
  if (typeof raw !== 'string') return undefined;
  const normalized = normalizeAntigravityOrchestratorExecutor(raw);
  return normalized ? normalized : undefined;
}

export function writeAntigravityOrchestratorExecutorOverride(modelId: string): void {
  const normalized = normalizeAntigravityOrchestratorExecutor(modelId);
  if (normalized === undefined) return;
  const next = readRuntimeSettingsObject();
  if (!normalized) {
    delete next.orchestratorExecutorModel;
  } else {
    next.orchestratorExecutorModel = normalized;
  }
  writeRuntimeSettingsObject(next);
}

export function normalizeAntigravityAutoCompactPct(value: unknown): number | null | undefined {
  if (value === null || value === '') return null;
  if (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_MODEL_COMPACTION_PCT &&
    value <= MAX_MODEL_COMPACTION_PCT
  ) {
    return value;
  }
  return undefined;
}

export function readAntigravityAutoCompactPctOverride(): number | null {
  const parsed = readRuntimeSettingsObject();
  const normalized = normalizeAntigravityAutoCompactPct(parsed.autoCompactPct);
  return typeof normalized === 'number' ? normalized : null;
}

export function writeAntigravityAutoCompactPctOverride(pct: number | null): void {
  const normalized = normalizeAntigravityAutoCompactPct(pct);
  if (normalized === undefined) return;
  const next = readRuntimeSettingsObject();
  if (normalized === null) {
    delete next.autoCompactPct;
  } else {
    next.autoCompactPct = normalized;
  }
  writeRuntimeSettingsObject(next);
}
