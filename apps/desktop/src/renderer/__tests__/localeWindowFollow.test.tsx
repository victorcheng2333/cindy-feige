// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LocaleProvider, useLocale } from '@/hooks/useLocale';

vi.mock('@/i18n', () => ({ i18n: { changeLanguage: vi.fn() } }));
vi.mock('../../shared/brandRegion', () => ({ CURRENT_CINDY_REGION: 'cn' }));

function WindowProbe() {
  const { locale, effectiveLocale, setLocale, followLocale } = useLocale();
  return <>
    <output>{locale}:{effectiveLocale}</output>
    <button onClick={() => followLocale('en')}>Host broadcast</button>
    <button onClick={() => setLocale('ja')}>User choice</button>
  </>;
}

afterEach(() => { cleanup(); localStorage.clear(); });

it('keeps the saved preference across stale broadcasts and remounts, while preserving explicit choices', () => {
  const setApplicationMenuLocale = vi.fn(async () => ({ ok: true as const }));
  Object.assign(window, { electronAPI: { preferredSystemLocale: 'en', setApplicationMenuLocale } });
  localStorage.setItem('language', 'zh-CN');
  const first = render(<LocaleProvider syncHost={false}><WindowProbe /></LocaleProvider>);
  expect(screen.getByText('zh-CN:zh-CN')).toBeTruthy();
  setApplicationMenuLocale.mockClear();
  fireEvent.click(screen.getByText('Host broadcast'));
  expect(screen.getByText('zh-CN:en')).toBeTruthy();
  expect(localStorage.getItem('language')).toBe('zh-CN');
  expect(setApplicationMenuLocale).not.toHaveBeenCalled();
  first.unmount();
  render(<LocaleProvider syncHost={false}><WindowProbe /></LocaleProvider>);
  expect(screen.getByText('zh-CN:zh-CN')).toBeTruthy();
  fireEvent.click(screen.getByText('User choice'));
  expect(localStorage.getItem('language')).toBe('ja');
  expect(setApplicationMenuLocale).toHaveBeenCalledExactlyOnceWith('ja');
});

it('synchronizes the primary window language to the host on mount', () => {
  const setApplicationMenuLocale = vi.fn(async () => ({ ok: true as const }));
  Object.assign(window, { electronAPI: { preferredSystemLocale: 'en', setApplicationMenuLocale } });
  localStorage.setItem('language', 'zh-CN');
  render(<LocaleProvider><WindowProbe /></LocaleProvider>);
  expect(setApplicationMenuLocale).toHaveBeenCalledExactlyOnceWith('zh-CN');
});
