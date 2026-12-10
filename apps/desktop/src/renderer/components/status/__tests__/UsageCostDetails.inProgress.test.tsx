// @vitest-environment jsdom
import React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import type { UsageCostRow } from '@cindy/maker-shared/usage-cost-details';
import zhCN from '@/i18n/locales/zh-CN/common.json';
import en from '@/i18n/locales/en/common.json';
import { UsageCostDetails } from '../UsageCostDetails';

const estimate = (amount: number) => ({ amount, currency: 'USD' as const, approximate: true, kind: 'value-estimate' as const });
const settled: UsageCostRow = { model: 'claude-opus-5-5', category: 'conversation', billingSource: 'subscription', money: estimate(1.5) };
const running: UsageCostRow = { ...settled, money: estimate(0.4), inProgress: true };
const unavailableTexts = [zhCN.usageCost.unavailable, en.usageCost.unavailable];

describe('UsageCostDetails while a turn is still running', () => {
  it('shows the running estimate instead of saying the record has no details', () => {
    render(<UsageCostDetails rows={[running]} />);
    const section = screen.getByTestId('usage-cost-section-in-progress');
    expect(within(section).getByText('claude-opus-5-5')).toBeTruthy();
    expect(screen.queryByTestId('usage-cost-section-conversation')).toBeNull();
    for (const text of unavailableTexts) expect(screen.queryByText(text)).toBeNull();
  });

  it('keeps finished turns and the running estimate in separate sections', () => {
    render(<UsageCostDetails rows={[settled, running]} />);
    const finished = screen.getByTestId('usage-cost-section-conversation');
    const inProgress = screen.getByTestId('usage-cost-section-in-progress');
    expect(within(finished).getAllByText('claude-opus-5-5')).toHaveLength(1);
    expect(within(inProgress).getAllByText('claude-opus-5-5')).toHaveLength(1);
  });
});
