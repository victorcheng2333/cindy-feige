import { displayMoney } from './moneyDisplayPreferences';

import { formatCompactTokens } from '@cindy/maker-shared/usage-format';

import type { RegionalMoney } from '../../shared/regionalMoney';

export { formatItemizedUsageModelLabel, formatModelShort } from '../../shared/usageModelLabel';

export { formatCompactTokens };

export const DAILY_SOFT_LIMIT_FACTOR = 4.5;

export function formatCompactUsd(n: number): string {
  if (n >= 1000) return `$${(n / 1000).toFixed(1)}k`;
  return `$${Math.round(n)}`;
}

export function formatUsd(n: number): string {
  return formatMoney({ amount: n, currency: 'USD', kind: 'actual-cost', approximate: false });
}

export function formatTurnCostUsd(n: number): string {
  return formatTurnCostMoney({ amount: n, currency: 'USD', kind: 'actual-cost', approximate: false });
}

function moneyPrefix(money: RegionalMoney): string {
  return money.currency === 'CNY' ? '¥' : '$';
}

export function formatOriginalCompactMoney(money: RegionalMoney): string {
  const prefix = moneyPrefix(money);
  if (money.amount >= 1000) return `${prefix}${(money.amount / 1000).toFixed(1)}k`;
  const fixed = formatCents(money.amount);
  return `${prefix}${fixed.endsWith('.00') ? fixed.slice(0, -3) : fixed}`;
}

function formatCents(amount: number): string {
  return (Math.round(amount * 100 + 1e-9) / 100).toFixed(2);
}

function rawFormatMoney(money: RegionalMoney): string {
  if (money.amount < 10) return `${moneyPrefix(money)}${money.amount.toFixed(2)}`;
  return formatOriginalCompactMoney(money);
}

function rawFormatTurnCostMoney(money: RegionalMoney): string {
  const symbol = money.currency === 'CNY' ? '¥' : '$';
  if (money.amount === 0) {
    return `${symbol}0.00`;
  }
  if (money.amount >= 0.01) {
    return `${symbol}${money.amount.toFixed(2)}`;
  }
  return `<${symbol}0.01`;
}

export function formatCompactMoney(money: RegionalMoney): string {
  const display = displayMoney(money);
  return `${display.converted ? '≈ ' : ''}${formatOriginalCompactMoney(display)}`;
}

export function formatMoney(money: RegionalMoney): string {
  const display = displayMoney(money);
  return `${display.converted ? '≈ ' : ''}${rawFormatMoney(display)}`;
}

export function formatTurnCostMoney(money: RegionalMoney): string {
  const display = displayMoney(money);
  return `${display.converted ? '≈ ' : ''}${rawFormatTurnCostMoney(display)}`;
}
