import type { ProviderUsageTotals } from './providerUsageStats';

export type ProviderUsageSortKey = 'tokens' | 'amount';
export type ProviderUsageSortDirection = 'asc' | 'desc';

export interface ProviderUsageSort {
  key: ProviderUsageSortKey;
  direction: ProviderUsageSortDirection;
}

export function nextProviderUsageSort(
  current: ProviderUsageSort | null,
  key: ProviderUsageSortKey,
): ProviderUsageSort | null {
  if (current?.key !== key) return { key, direction: 'desc' };
  if (current.direction === 'desc') return { key, direction: 'asc' };
  return null;
}

function sortValue(totals: ProviderUsageTotals, key: ProviderUsageSortKey): number | null {
  if (key === 'tokens') return totals.tokens > 0 ? totals.tokens : null;
  return totals.amount && totals.amount.amount > 0 ? totals.amount.amount : null;
}

export function sortProviderUsageItems<T extends { totals: ProviderUsageTotals }>(
  items: readonly T[],
  sort: ProviderUsageSort | null,
): T[] {
  if (!sort) return [...items];
  const sign = sort.direction === 'asc' ? 1 : -1;
  return items
    .map((item, index) => ({ item, index, value: sortValue(item.totals, sort.key) }))
    .sort((a, b) => {
      if (a.value === null || b.value === null) {
        if (a.value === b.value) return a.index - b.index;
        return a.value === null ? 1 : -1;
      }
      return (a.value - b.value) * sign || a.index - b.index;
    })
    .map(({ item }) => item);
}
