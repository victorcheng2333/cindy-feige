import { ArrowDown, ArrowUp } from 'lucide-react';

import { TH_CLASS } from '@/components/settings/usage/UsageBreakdownTables';
import { cn } from '@/lib/utils';

import type { ProviderUsageSort, ProviderUsageSortKey } from './providerUsageSort';

export function ProviderUsageSortHeader({
  column,
  label,
  sort,
  onSort,
  title,
}: {
  column: ProviderUsageSortKey;
  label: string;
  sort: ProviderUsageSort | null;
  onSort: (key: ProviderUsageSortKey) => void;
  title?: string;
}) {
  const direction = sort?.key === column ? sort.direction : null;
  const Icon = direction === 'asc' ? ArrowUp : ArrowDown;
  return (
    <th
      className={TH_CLASS}
      title={title}
      aria-sort={direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : 'none'}
      data-testid={`provider-usage-sort-${column}`}
    >
      <button
        type="button"
        onClick={() => onSort(column)}
        className={cn(
          'inline-flex items-center justify-end gap-0.5 rounded-sm transition-colors motion-reduce:transition-none hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
          direction && 'text-[var(--text-primary)]',
        )}
      >
        <span>{label}</span>
        {direction && <Icon aria-hidden size={12} strokeWidth={1.75} className="shrink-0" />}
      </button>
    </th>
  );
}
