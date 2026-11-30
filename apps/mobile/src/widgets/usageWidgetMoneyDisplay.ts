import type { MobileUsageWidgetSnapshot, MobileUsageWidgetSource } from '@cindy/maker-shared/device-link-contract';
import {
  convertDisplayMoney,
  type MoneyDisplayPreferences,
} from '@cindy/maker-shared/money-display';

type SupportedCurrency = 'CNY' | 'USD';

function parseSnapshotCurrency(symbol: string): SupportedCurrency | null {
  const cleaned = symbol.replace(/^≈\s*/, '').trim();
  if (cleaned === '¥' || cleaned === '￥') return 'CNY';
  if (cleaned === '$') return 'USD';
  return null;
}

function formatCompactMoney(amount: number, currency: SupportedCurrency, converted: boolean): string {
  const symbol = currency === 'CNY' ? '¥' : '$';
  const prefix = converted ? '≈ ' : '';
  if (amount >= 10_000) return `${prefix}${symbol}${(amount / 1000).toFixed(1)}k`;
  if (amount >= 100) return `${prefix}${symbol}${Math.round(amount).toLocaleString('en-US')}`;
  return `${prefix}${symbol}${amount.toFixed(2)}`;
}

function convertBalanceText(text: string | null, preferences: MoneyDisplayPreferences): string | null {
  if (!text) return text;
  const match = /^(?:≈\s*)?([¥￥$])([\d,]+(?:\.\d+)?)([kK])?$/.exec(text.trim());
  if (!match) return text;
  const from: SupportedCurrency = match[1] === '$' ? 'USD' : 'CNY';
  if (preferences.currency === 'original' || preferences.currency === from) return text;
  const raw = Number(match[2]!.replace(/,/g, '')) * (match[3] ? 1000 : 1);
  if (!Number.isFinite(raw)) return text;
  const result = convertDisplayMoney({ amount: raw, currency: from }, preferences);
  if (!result.converted) return text;
  return formatCompactMoney(result.amount, result.currency, true);
}

function convertSourceForMoneyDisplay(
  source: MobileUsageWidgetSource,
  preferences: MoneyDisplayPreferences,
): MobileUsageWidgetSource {
  if (source.kind !== 'balance') return source;
  const nextValue = convertBalanceText(source.value, preferences);
  const nextBigValue = source.detail ? convertBalanceText(source.detail.bigValue, preferences) : undefined;
  const detailChanged = Boolean(source.detail && nextBigValue !== source.detail.bigValue);
  if (nextValue === source.value && !detailChanged) return source;
  return {
    ...source,
    value: nextValue,
    ...(source.detail && detailChanged
      ? { detail: { ...source.detail, bigValue: nextBigValue ?? source.detail.bigValue } }
      : {}),
  };
}

/**
 * Presentation-only projection of a raw desktop widget snapshot into the device's
 * selected display currency (original / USD / CNY). Mixed-currency desktop snapshots
 * arrive with an `≈ ¥` or `≈ $` symbol and are converted when their base currency differs
 * from the target preference; callers retain raw snapshots in `rawStates` so rate edits
 * re-project without double-converting.
 */
export function projectUsageWidgetSnapshotForMoneyDisplay(
  snapshot: MobileUsageWidgetSnapshot,
  preferences: MoneyDisplayPreferences,
): MobileUsageWidgetSnapshot {
  if (preferences.currency === 'original') return snapshot;

  let sourcesChanged = false;
  const nextSources = snapshot.sources.map((source) => {
    const converted = convertSourceForMoneyDisplay(source, preferences);
    if (converted !== source) sourcesChanged = true;
    return converted;
  });

  const baseCurrency = parseSnapshotCurrency(snapshot.moneySymbol);
  const probe = baseCurrency && baseCurrency !== preferences.currency
    ? convertDisplayMoney({ amount: 1, currency: baseCurrency }, preferences)
    : null;

  if (!probe?.converted) {
    return sourcesChanged ? { ...snapshot, sources: nextSources } : snapshot;
  }

  const convertValue = (amount: number) => {
    if (!Number.isFinite(amount) || amount === 0) return amount;
    return convertDisplayMoney({ amount, currency: baseCurrency! }, preferences).amount;
  };

  const nextDaily = snapshot.usage.daily.map((day) => ({
    ...day,
    money: [
      convertValue(day.money[0]),
      convertValue(day.money[1]),
      convertValue(day.money[2]),
    ] as [number, number, number],
    paid: convertValue(day.paid),
    ...(day.acpEstimate !== undefined ? { acpEstimate: convertValue(day.acpEstimate) } : {}),
    ...(day.models ? { models: day.models.map(convertValue) } : {}),
  }));

  return {
    ...snapshot,
    moneySymbol: probe.currency === 'CNY' ? '≈ ¥' : '≈ $',
    sources: sourcesChanged ? nextSources : snapshot.sources,
    usage: {
      ...snapshot.usage,
      daily: nextDaily,
    },
  };
}
