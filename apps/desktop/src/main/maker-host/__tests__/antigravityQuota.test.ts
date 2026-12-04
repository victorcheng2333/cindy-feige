import { expect, it } from 'vitest';
import { parseAntigravityQuota, sanitizeAntigravityQuotaSnapshot, supportsAntigravityQuota } from '../antigravity-quota.js';

it('only probes quota on supported CLI versions, including newer majors', () => {
  expect(supportsAntigravityQuota('1.5.11')).toBe(false);
  expect(supportsAntigravityQuota('1.5.12')).toBe(true);
  expect(supportsAntigravityQuota('2.0.0')).toBe(true);
  expect(supportsAntigravityQuota('1.5.12-beta')).toBe(false);
});

// Real agy 1.5.13 reports window, fraction and reset time in zero-turn JSON.
it('preserves independent five-hour and weekly model-group readings', () => {
  const reset = '2026-12-01T08:00:00Z';
  const report = {
    status: 'SUCCESS',
    num_turns: 0,
    command: { name: 'usage', data: { groups: [
      { name: 'Gemini Models', buckets: [
        { window: 'weekly', remaining_fraction: 0.72, reset_time: reset },
        { window: '5h', remaining_fraction: 0 },
      ] },
      { name: 'Claude and GPT models', buckets: [
        { window: 'weekly', remaining_fraction: 0.9995 },
        { window: '5h', remaining_fraction: 1.01 },
      ] },
    ] } },
  };
  expect(parseAntigravityQuota(JSON.stringify(report), 12)).toEqual({ fetchedAtMs: 12, windows: [
    { group: 'Gemini Models', minutes: 10080, remaining: 72, resetsAtMs: Date.parse(reset) },
    { group: 'Gemini Models', minutes: 300, remaining: 0, resetsAtMs: null },
    { group: 'Claude and GPT models', minutes: 10080, remaining: 99.95, resetsAtMs: null },
  ] });
  expect(parseAntigravityQuota(JSON.stringify({ ...report, num_turns: 1 }), 12)).toBeNull();
  expect(parseAntigravityQuota('authentication required', 12)).toBeNull();
  const buckets = [{ window: '5h', remaining_fraction: 0.5, reset_time: '2027' }];
  const oversized = { ...report, command: { name: 'usage', data: { groups: [
    { name: 'invalid\tgroup', buckets },
    ...Array.from({ length: 40 }, (_, index) => ({ name: `Model group ${index}`, buckets })),
  ] } } };
  const bounded = parseAntigravityQuota(JSON.stringify(oversized), 12);
  expect(bounded?.windows).toHaveLength(32);
  expect(bounded?.windows[0]).toEqual({ group: 'Model group 0', minutes: 300, remaining: 50, resetsAtMs: null });
  // Real group labels may use underscores, colons or apostrophes; only control characters are dropped.
  const punctuated = parseAntigravityQuota(JSON.stringify({ ...report, command: { name: 'usage', data: { groups: [
    { name: 'gemini_3_pro', buckets }, { name: 'Pro: Thinking', buckets }, { name: "Today's", buckets },
  ] } } }), 12);
  expect(punctuated?.windows.map(window => window.group)).toEqual(['gemini_3_pro', 'Pro: Thinking', "Today's"]);

  // SWR disk cache validation rejects stale/malformed payloads and accepts bounded valid snapshots.
  const valid = { fetchedAtMs: 1_000, windows: [{ group: 'Gemini', minutes: 300 as const, remaining: 88.5, resetsAtMs: null }] };
  expect(sanitizeAntigravityQuotaSnapshot(valid, 2_000, 60_000)).toEqual(valid);
  expect(sanitizeAntigravityQuotaSnapshot(valid, 70_000, 60_000)).toBeNull();
  expect(sanitizeAntigravityQuotaSnapshot({ fetchedAtMs: 1_000, windows: [{ group: 'Gemini', minutes: 999, remaining: 50, resetsAtMs: null }] }, 2_000)).toBeNull();
});
