import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AGY_OBSERVED_CONTEXT_WINDOW_TTL_MS,
  clearPersistedObservedContextWindows,
  readPersistedObservedContextWindows,
  recordPersistedObservedContextWindows,
  sanitizeObservedContextWindows,
} from '../antigravity-observed-windows.js';

describe('antigravity-observed-windows', () => {
  const tempDirs: string[] = [];

  function tempFile(name = 'observed-context-windows.json'): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'cindy-agy-windows-'));
    tempDirs.push(dir);
    return path.join(dir, name);
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('persists runtime-observed context windows, overwrites with newer values, and clears cleanly', () => {
    const filePath = tempFile();
    const t0 = 1_700_000_000_000;
    recordPersistedObservedContextWindows(
      filePath,
      [
        { modelId: 'gemini-helium', contextWindow: 1_048_576 },
        { modelId: 'gemini-4-neon', contextWindow: 1_048_576 },
      ],
      4_000_000,
      t0,
    );
    expect(readPersistedObservedContextWindows(filePath, 4_000_000, t0 + 1_000)).toEqual({
      'gemini-helium': { contextWindow: 1_048_576, observedAtMs: t0 },
      'gemini-4-neon': { contextWindow: 1_048_576, observedAtMs: t0 },
    });

    recordPersistedObservedContextWindows(
      filePath,
      [{ modelId: 'gemini-helium', contextWindow: 2_000_000 }],
      4_000_000,
      t0 + 2_000,
    );
    expect(readPersistedObservedContextWindows(filePath, 4_000_000, t0 + 3_000)['gemini-helium']).toEqual({
      contextWindow: 2_000_000,
      observedAtMs: t0 + 2_000,
    });

    clearPersistedObservedContextWindows(filePath);
    expect(readPersistedObservedContextWindows(filePath, 4_000_000, t0 + 4_000)).toEqual({});
  });

  it('prunes expired, out-of-range, future-dated, and malformed entries', () => {
    const now = 1_700_000_000_000;
    const sanitized = sanitizeObservedContextWindows(
      {
        fresh: { contextWindow: 1_048_576, observedAtMs: now - 1_000 },
        expired: { contextWindow: 1_048_576, observedAtMs: now - AGY_OBSERVED_CONTEXT_WINDOW_TTL_MS - 1 },
        tooLarge: { contextWindow: 9_000_000, observedAtMs: now },
        zero: { contextWindow: 0, observedAtMs: now },
        future: { contextWindow: 1_048_576, observedAtMs: now + 10 * 60_000 },
        bad: 'not-an-object',
      },
      now,
      4_000_000,
    );
    expect(sanitized).toEqual({
      fresh: { contextWindow: 1_048_576, observedAtMs: now - 1_000 },
    });
  });
});
