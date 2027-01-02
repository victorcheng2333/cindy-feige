// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createInstance } from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/contexts/AuthContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/contexts/AuthContext')>()),
  useOptionalAuthUser: () => null,
  useOptionalAuthDeviceId: () => null,
}));

import copy from '@/i18n/locales/zh-CN/common.json';
import { PluginEnginesSection, type PluginEnginesPickerProps } from '../PluginEnginesSection';
import { VendorSegmentedSwitcher } from '../VendorSegmentedSwitcher';

const i18n = createInstance();
await i18n.use(initReactI18next).init({
  lng: 'zh-CN', ns: ['common'], defaultNS: 'common', resources: { 'zh-CN': { common: copy } }, interpolation: { escapeValue: false },
});

const engines = [{
  key: 'grok-build-acp:grok-build',
  providerId: 'acp-plugin:grok-build-acp:grok-build',
  name: 'Grok',
  available: true,
  availability: { state: 'available' },
  reportsUsage: true,
  models: [
    { id: 'grok-4.7', displayName: 'Grok 4.7', efforts: ['low', 'high'], defaultEffort: 'high', speeds: ['standard', 'fast'] },
    { id: 'claude-sonnet-5-6', displayName: 'Claude Sonnet 5.6', efforts: ['low', 'high'], defaultEffort: 'high' },
  ],
}] as unknown as PluginEnginesPickerProps['engines'];

afterEach(cleanup);

describe('plugin engine tab of the original model selector', () => {
  it('shows every model name with translated labels only', () => {
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <PluginEnginesSection
          picker={{ engines, active: null, onSelect: vi.fn() }} query="" onPicked={vi.fn()}
          configurationEnabled showsSourceRow={false} compact
        />
      </I18nextProvider>,
    );
    expect(screen.getByText('Grok 4.7')).toBeTruthy();
    expect(screen.getByText('Claude Sonnet 5.6')).toBeTruthy();
    expect(screen.getAllByText('订阅')).toHaveLength(2);
    expect(container.textContent).not.toMatch(/newChat\.|settings\./);
  });

  it('switches between built-in engines and the plugin tab', () => {
    const onChange = vi.fn();
    const onExtraSelect = vi.fn();
    const extraOptions = [{ value: 'plugin:grok', label: 'Grok' }];
    const view = render(<VendorSegmentedSwitcher value="cc" onChange={onChange} extraOptions={extraOptions} onExtraSelect={onExtraSelect} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Grok' }));
    expect(onExtraSelect).toHaveBeenCalledWith('plugin:grok');
    view.rerender(
      <VendorSegmentedSwitcher value="cc" onChange={onChange} extraOptions={extraOptions} activeExtra="plugin:grok" onExtraSelect={onExtraSelect} />,
    );
    expect(screen.getByRole('tab', { name: 'Grok' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: 'Claude' }));
    expect(onChange).toHaveBeenCalledWith('cc');
  });
});
