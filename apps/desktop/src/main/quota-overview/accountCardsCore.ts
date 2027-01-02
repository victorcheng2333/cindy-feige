import {
  brandTitle,
  formatPercent,
  rowLabel,
  sortedWindows,
  subtitleOf,
  type Account,
} from '@cindy/maker-shared/subscription-quota-accounts';
import type { QuotaAccountsPersistence, QuotaAccountsState } from '@cindy/maker-shared/quota-accounts-store';

import { atomicWriteFileSync } from '../utils/atomicWriteFile.js';
import { readBoundedFileNoFollowSync } from '../utils/readBoundedFile.js';
import type { MenubarAccountCard, MenubarAccounts } from '../../shared/menubarQuota.js';

export const SELF_COMPUTER = 'self';
const LOW_REMAINING_PERCENT = 20;
const MAX_CACHE_BYTES = 2 * 1024 * 1024;

export const accountCardsPersistence: QuotaAccountsPersistence = {
  load: (filePath) => readBoundedFileNoFollowSync(filePath, MAX_CACHE_BYTES)?.toString('utf8') ?? null,
  save: (filePath, value) => atomicWriteFileSync(filePath, value),
};

export type AccountLogos = Record<Account['service'], string> & { Grok?: string };

function logoForAccount(account: Account, logos: AccountLogos): string {
  if (
    account.service === 'Plugin' &&
    logos.Grok &&
    (account.name.toLowerCase().includes('grok') || (account.providerId ?? '').toLowerCase().includes('grok'))
  ) {
    return logos.Grok;
  }
  return logos[account.service];
}

function detailIdOf(deviceId: string, account: Account): string {
  const providerId = account.providerId ?? account.id;
  const local = account.poolAccountId && account.poolAccountId !== 'default'
    ? `${providerId}:account:${account.poolAccountId}`
    : providerId;
  return deviceId === SELF_COMPUTER ? local : `remote:${deviceId}:${local}`;
}

function noticeOf(account: Account): MenubarAccountCard['notice'] {
  if (account.issue === 'signed-out') return 'signed-out';
  if (account.issue === 'stale-reading') return 'stale';
  return account.windows.length === 0 ? 'unread' : null;
}

export function buildMenubarAccounts(
  state: QuotaAccountsState,
  members: ReadonlyMap<string, readonly { deviceId: string; account: Account }[]>,
  details: Readonly<Record<string, unknown>>,
  logos: AccountLogos,
): MenubarAccounts {
  return {
    reading: state.reading || state.onlineComputers === null,
    updatedAtMs: state.updatedAtMs,
    cachedAtMs: state.cachedAtMs,
    cards: state.accounts.map((account) => {
      const detailId = (members.get(account.id) ?? [])
        .map((member) => detailIdOf(member.deviceId, member.account))
        .sort((a, b) => Number(a.startsWith('remote:')) - Number(b.startsWith('remote:')))
        .find((id) => Object.hasOwn(details, id));
      return {
        id: account.id,
        logoSvg: logoForAccount(account, logos),
        title: brandTitle(account.service, account),
        plan: account.plan,
        identity: subtitleOf(account),
        windows: sortedWindows(account).map((quota) => {
          const remaining = Math.max(0, Math.min(100, quota.left));
          return {
            label: rowLabel(account, quota),
            percent: formatPercent(account, remaining),
            fill: remaining / 100,
            level: remaining <= 0 ? 'error' as const : remaining <= LOW_REMAINING_PERCENT ? 'warn' as const : 'normal' as const,
            resetsAtMs: quota.reset === null ? null : quota.reset * 1000,
          };
        }),
        notice: noticeOf(account),
        refreshing: state.refreshingIds.includes(account.id),
        ...(account.cached ? { cached: true } : {}),
        ...(detailId ? { detailId } : {}),
      };
    }),
  };
}
