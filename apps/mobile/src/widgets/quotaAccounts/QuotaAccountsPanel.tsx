import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { ArrowUpDown, ChevronRight, History, RotateCw } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import {
  brandTitle,
  formatPercent,
  isCurrentQuota,
  rowLabel,
  sortedWindows,
  subtitleOf,
  type Account,
  type Quota,
} from '@cindy/maker-shared/subscription-quota-accounts';
import { Text } from '@/components/AppText';
import { MainWindowEmptyState } from '@/components/MobilePrimitives';
import { playHaptic } from '@/platform/haptics';
import { MobileProviderMark } from '@/session/MobileProviderMark';
import { useTheme, useThemedStyles, type ThemeColors } from '@/theme';
import { fontWeight, iconSize, iconStroke, radius, spacing, textStyles } from '@/theme/tokens';
import { GrokMark } from '@/session/GrokMark';
import { isGrokEngine } from '@/session/pluginEngineBrand';
import { QUOTA_ACCOUNT_LOGO } from './accountLogo';
import { QuotaAccountSortList } from './QuotaAccountSortList';
import type { QuotaAccountsState } from './quotaAccountsStore';

const LOW_REMAINING_PERCENT = 20;
const CLOCK_INTERVAL_MS = 30_000;

export function resetCountdown(quota: Quota, now: number): string | null {
  if (quota.reset === null) return null;
  const minutes = Math.ceil((quota.reset * 1000 - now) / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return rest > 0 ? `${hours}h ${rest}m` : `${hours}h`;
  return `${rest}m`;
}

function QuotaRow({ account, quota, now }: { account: Account; quota: Quota; now: number }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const s = useThemedStyles(styles);
  const current = !account.failed && isCurrentQuota(quota, now);
  const remaining = current ? Math.max(0, Math.min(100, quota.left)) : 0;
  const empty = current && remaining <= 0;
  const low = current && remaining > 0 && remaining <= LOW_REMAINING_PERCENT;
  const percent = current ? formatPercent(account, remaining) : '—';
  const reset = isCurrentQuota(quota, now)
    ? resetCountdown(quota, now)
    : t('session.menu.usage.awaitingRefresh');
  const label = rowLabel(account, quota);
  const fill = account.cached ? colors.textTertiary : low ? colors.quotaBarWarn : colors.quotaWidgetPlenty;
  return (
    <View style={s.row} accessible accessibilityLabel={[label, percent, reset].filter(Boolean).join(', ')}>
      <Text style={s.rowLabel} numberOfLines={1}>{label}</Text>
      {reset ? <Text style={s.reset} numberOfLines={1}>{reset}</Text> : null}
      <View style={s.track}>
        {remaining > 0 ? <View style={[s.fill, { width: `${remaining}%`, backgroundColor: fill }]} /> : null}
      </View>
      <Text style={[s.percent, empty && s.empty, (!current || account.cached) && s.muted]} numberOfLines={1}>{percent}</Text>
    </View>
  );
}

function AccountCard({ account, now, refreshing, onRefresh }: {
  account: Account;
  now: number;
  refreshing: boolean;
  onRefresh(): void;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const s = useThemedStyles(styles);
  const title = brandTitle(account.service, account);
  const identity = subtitleOf(account);
  const windows = sortedWindows(account);
  const notice = account.issue === 'signed-out'
    ? t('devices.quotaSignedOut')
    : account.issue === 'stale-reading'
      ? t('devices.quotaStale')
      : windows.length === 0
        ? t('devices.quotaUnread')
        : null;
  return (
    <View style={s.card} testID={`usage.account.${account.id}`}>
      <View style={s.header}>
        <View style={s.mark}>
          {isGrokEngine(account) ? (
            <GrokMark color={colors.textPrimary} size={iconSize.md} />
          ) : (
            <MobileProviderMark name={title} color={colors.textPrimary} logoKind={QUOTA_ACCOUNT_LOGO[account.service]} />
          )}
        </View>
        <View style={s.identity}>
          <View style={s.titleRow}>
            <Text style={s.title} numberOfLines={1}>{title}</Text>
            {account.plan ? <Text style={s.plan} numberOfLines={1}>{account.plan}</Text> : null}
          </View>
          {identity ? <Text style={s.email} numberOfLines={1} ellipsizeMode="middle">{identity}</Text> : null}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('devices.quotaRefreshAccount', { name: [title, identity].filter(Boolean).join(' ') })}
          accessibilityState={{ busy: refreshing, disabled: refreshing }}
          disabled={refreshing}
          onPress={() => {
            playHaptic('selection');
            onRefresh();
          }}
          style={({ pressed }) => [s.refresh, pressed && s.refreshPressed]}
          testID={`usage.account.refresh.${account.id}`}
        >
          {refreshing
            ? <ActivityIndicator size="small" color={colors.textSecondary} />
            : <RotateCw size={iconSize.md} color={colors.textSecondary} strokeWidth={iconStroke.thin} />}
        </Pressable>
      </View>
      {windows.length > 0 ? (
        <View style={s.rows}>
          {windows.map((quota) => (
            <QuotaRow key={`${quota.label ?? ''}:${quota.minutes ?? ''}`} account={account} quota={quota} now={now} />
          ))}
        </View>
      ) : null}
      {notice ? <Text style={s.notice}>{notice}</Text> : null}
    </View>
  );
}

export function readingTime(ms: number, now: number, language: string): string {
  const date = new Date(ms);
  const sameDay = date.toDateString() === new Date(now).toDateString();
  return date.toLocaleString(language, {
    ...(sameDay ? {} : { month: 'numeric', day: 'numeric' }),
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function QuotaAccountsPanel({ state, onRefreshAccount, onReorder, onDragging, children }: {
  state: QuotaAccountsState | null;
  onRefreshAccount(id: string): void;
  onReorder(ids: string[]): void;
  onDragging(dragging: boolean): void;
  children?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const s = useThemedStyles(styles);
  const [now, setNow] = useState(Date.now);
  const [othersOpen, setOthersOpen] = useState(false);
  const [sortRequested, setSortRequested] = useState(false);
  const accounts = state?.accounts ?? [];
  const updatedAtMs = state?.updatedAtMs ?? null;
  const cachedAtMs = state?.cachedAtMs ?? null;
  const canSort = accounts.length > 1;
  const sorting = sortRequested && canSort;
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), CLOCK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [updatedAtMs]);

  const renderEmpty = () => {
    if (state?.onlineComputers === 0) {
      return (
        <MainWindowEmptyState
          testID="usage.accounts.offline"
          title={t('devices.usageWaitingTitle')}
          copy={t('devices.usageWaitingCopy')}
        />
      );
    }
    if (!state || state.reading || state.onlineComputers === null) {
      return (
        <View style={s.reading} testID="usage.accounts.reading">
          <ActivityIndicator size="small" color={colors.textTertiary} />
          <Text style={s.meta}>{t('devices.quotaReading')}</Text>
        </View>
      );
    }
    return (
      <MainWindowEmptyState
        testID="usage.accounts.empty"
        title={t('devices.quotaUnread')}
        copy={t('devices.quotaEmptyCopy')}
      />
    );
  };

  return (
    <View style={s.list} testID="usage.accounts">
      {cachedAtMs !== null && !sorting ? (
        <View style={s.last} testID="usage.accounts.last">
          <History size={iconSize.sm} color={colors.textSecondary} accessible={false} />
          <Text style={[s.meta, s.lastText]}>
            {t(state?.onlineComputers === 0
              ? 'devices.quotaLastOffline'
              : state?.reading ? 'devices.quotaLastUpdating' : 'devices.quotaLast',
            { time: readingTime(cachedAtMs, now, i18n.language) })}
          </Text>
        </View>
      ) : null}
      {sorting ? (
        <QuotaAccountSortList accounts={accounts} onReorder={onReorder} onDragging={onDragging} />
      ) : accounts.length > 0
        ? accounts.map((account) => (
          <AccountCard
            key={account.id}
            account={account}
            now={now}
            refreshing={state?.refreshingIds.includes(account.id) ?? false}
            onRefresh={() => onRefreshAccount(account.id)}
          />
        ))
        : renderEmpty()}
      <View style={s.footer}>
        {updatedAtMs !== null && cachedAtMs === null && !sorting ? (
          <Text style={s.meta}>
            {t('session.menu.usage.lastUpdated', {
              time: readingTime(updatedAtMs, now, i18n.language),
            })}
          </Text>
        ) : null}
        {canSort ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: sorting }}
            hitSlop={spacing.md}
            onPress={() => {
              playHaptic('selection');
              setSortRequested(!sorting);
            }}
            style={s.sortToggle}
            testID="usage.accounts.sort"
          >
            {sorting ? null : <ArrowUpDown size={iconSize.xs} color={colors.textSecondary} accessible={false} />}
            <Text style={sorting ? s.sortDone : s.meta}>{t(sorting ? 'devices.quotaReorderDone' : 'devices.quotaReorder')}</Text>
          </Pressable>
        ) : null}
      </View>
      {children && !sorting ? (
        <View style={s.others}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: othersOpen }}
            onPress={() => setOthersOpen((open) => !open)}
            style={s.othersToggle}
            testID="usage.accounts.others"
          >
            <Text style={s.othersLabel}>{t('devices.quotaOtherSources')}</Text>
            <ChevronRight size={iconSize.md} color={colors.textSecondary} style={othersOpen ? s.expanded : undefined} />
          </Pressable>
          {othersOpen ? children : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = (c: ThemeColors) => StyleSheet.create({
  list: { gap: spacing.md },
  last: { alignItems: 'center', flexDirection: 'row', gap: spacing.xs },
  lastText: { flexShrink: 1, fontVariant: ['tabular-nums'] },
  footer: { alignItems: 'center', columnGap: spacing.lg, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center' },
  sortToggle: { alignItems: 'center', flexDirection: 'row', gap: spacing.xs },
  sortDone: { ...textStyles.bodySmall, color: c.textPrimary, fontWeight: fontWeight.semibold, paddingHorizontal: spacing.lg },
  card: {
    backgroundColor: c.surfaceElevated,
    borderColor: c.borderTranslucent,
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    paddingBottom: spacing.lg,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
  },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  mark: { height: textStyles.body.lineHeight, justifyContent: 'center' },
  identity: { flex: 1, minWidth: 0 },
  titleRow: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  title: { ...textStyles.body, color: c.textPrimary, flexShrink: 0, fontWeight: fontWeight.semibold },
  plan: { ...textStyles.footnote, color: c.textSecondary, flexShrink: 1 },
  email: { ...textStyles.footnote, color: c.textSecondary },
  refresh: {
    alignItems: 'center',
    borderRadius: radius.pill,
    height: 44,
    justifyContent: 'center',
    marginRight: -spacing.md,
    marginTop: -spacing.md + spacing.xs / 2,
    width: 44,
  },
  refreshPressed: { backgroundColor: c.surfaceChip },
  rows: { gap: spacing.sm, marginTop: spacing.md },
  row: { alignItems: 'center', flexDirection: 'row', gap: spacing.sm, minHeight: textStyles.bodySmall.lineHeight },
  rowLabel: { ...textStyles.bodySmall, color: c.textPrimary, flex: 1, minWidth: 0 },
  reset: { ...textStyles.footnote, color: c.textSecondary, fontVariant: ['tabular-nums'] },
  track: { backgroundColor: c.surfaceChip, borderRadius: radius.pill, height: 5, overflow: 'hidden', width: 64 },
  fill: { borderRadius: radius.pill, height: '100%' },
  percent: {
    ...textStyles.bodySmall,
    color: c.textPrimary,
    fontVariant: ['tabular-nums'],
    fontWeight: fontWeight.medium,
    minWidth: 48,
    textAlign: 'right',
  },
  muted: { color: c.textSecondary },
  empty: { color: c.quotaBarCrit },
  notice: { ...textStyles.footnote, color: c.textSecondary, marginTop: spacing.md },
  reading: { alignItems: 'center', gap: spacing.md, paddingVertical: spacing.xxl },
  others: { gap: spacing.md },
  othersToggle: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between', minHeight: 44 },
  othersLabel: { ...textStyles.bodySmall, color: c.textPrimary },
  expanded: { transform: [{ rotate: '90deg' }] },
  meta: { ...textStyles.footnote, color: c.textSecondary },
});
