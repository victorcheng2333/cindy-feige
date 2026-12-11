import { describe, expect, it } from 'vitest';

import { summarizeUsageRows } from '../providerUsageStats';
import { nextProviderUsageSort, sortProviderUsageItems } from '../providerUsageSort';

const item = (name: string, tokens: number, amount: number | null) => ({
  name,
  totals: { ...summarizeUsageRows([]), tokens, amount: amount === null ? null : { amount, currency: 'USD' as const } },
});

const names = (items: ReadonlyArray<{ name: string }>) => items.map((entry) => entry.name);

describe('nextProviderUsageSort', () => {
  it('cycles a column through descending, ascending and back to the default order', () => {
    const first = nextProviderUsageSort(null, 'amount');
    expect(first).toEqual({ key: 'amount', direction: 'desc' });
    const second = nextProviderUsageSort(first, 'amount');
    expect(second).toEqual({ key: 'amount', direction: 'asc' });
    expect(nextProviderUsageSort(second, 'amount')).toBeNull();
  });

  it('starts a different column from descending', () => {
    expect(nextProviderUsageSort({ key: 'amount', direction: 'asc' }, 'tokens')).toEqual({ key: 'tokens', direction: 'desc' });
  });
});

describe('sortProviderUsageItems', () => {
  const items = [item('self', 57, 18), item('idle', 0, null), item('heavy', 1900, 461), item('light', 88, 0.24), item('free', 70, null)];

  it('keeps the original order without a sort', () => {
    expect(names(sortProviderUsageItems(items, null))).toEqual(['self', 'idle', 'heavy', 'light', 'free']);
  });

  it('sorts by tokens and keeps unused rows last in both directions', () => {
    expect(names(sortProviderUsageItems(items, { key: 'tokens', direction: 'desc' }))).toEqual(['heavy', 'light', 'free', 'self', 'idle']);
    expect(names(sortProviderUsageItems(items, { key: 'tokens', direction: 'asc' }))).toEqual(['self', 'free', 'light', 'heavy', 'idle']);
  });

  it('sorts by amount and keeps rows without an estimate last in their original order', () => {
    expect(names(sortProviderUsageItems(items, { key: 'amount', direction: 'desc' }))).toEqual(['heavy', 'self', 'light', 'idle', 'free']);
    expect(names(sortProviderUsageItems(items, { key: 'amount', direction: 'asc' }))).toEqual(['light', 'self', 'heavy', 'idle', 'free']);
  });
});
