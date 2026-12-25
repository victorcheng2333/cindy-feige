// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  splash: {
    phase: 'splash_passed',
    isReturningSession: false,
    isDownloading: false,
    downloadProgress: 0,
    downloadInfo: {} as Record<string, unknown>,
    resetSignal: 0,
    showManifestFailedDialog: false,
    showDownloadFailedDialog: false,
    showSpawnFailedDialog: false,
    onRetryManifest: vi.fn(),
    onRetryDownload: vi.fn(),
    onSpawnFailedDownload: vi.fn(),
    onTipsClick: vi.fn(),
    onTransitionEnd: vi.fn(),
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/hooks/useSplash', () => ({
  useSplash: () => state.splash,
  readSplashPhaseFixture: () => null,
  splashPhaseForFixture: (value: string) => value,
}));
vi.mock('@/contexts/EnvCheckContext', () => ({ useEnvCheck: () => ({ step: 1, totalSteps: 2 }) }));
vi.mock('@/contexts/AppShellCoverContext', () => ({
  useAppShellCover: () => ({ coverHeld: true, localDbGateStatus: 'pending' }),
}));

import { LoginHandoffProvider } from '@/contexts/LoginHandoffContext';
import { SplashScreen } from '@/components/splash/SplashScreen';
import { LoginBrandStage } from '../../LoginBrandStage';

function renderStartup(patch: Partial<typeof state.splash>) {
  Object.assign(state.splash, patch);
  return render(
    <LoginHandoffProvider target="splash">
      <LoginBrandStage />
      <SplashScreen />
    </LoginHandoffProvider>,
  );
}

beforeEach(() => {
  window.electronAPI = {
    platform: 'darwin',
    authGetOrgSplashSync: () => null,
  } as unknown as typeof window.electronAPI;
  Object.assign(state.splash, {
    phase: 'splash_passed',
    isDownloading: false,
    downloadProgress: 0,
    downloadInfo: {},
    showDownloadFailedDialog: false,
  });
});
afterEach(cleanup);

describe('Feizai startup', () => {
  it('shows the glint and a corner status instead of a panel and spinner while waking', () => {
    renderStartup({});
    expect(screen.getByRole('status').textContent).toBe('splash.feizai.waking');
    expect(screen.getByTestId('shiba-lens')).toBeTruthy();
    expect(screen.queryByTestId('splash-panel')).toBeNull();
    expect(screen.queryByTestId('splash-loading-ring')).toBeNull();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('keeps real download progress and transfer details visible', () => {
    renderStartup({
      phase: 'splash_downloading',
      isDownloading: true,
      downloadProgress: 99.8,
      downloadInfo: { progress: 99.8, speed: '11.5 MB/s', downloaded: '96 MB', total: '97 MB' },
    });
    expect(screen.getByRole('status').textContent).toBe('splash.feizai.downloading (1/2)');
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('99');
    expect(screen.getByTestId('shiba-splash-status').textContent).toContain(
      '99% · 11.5 MB/s · 96 MB / 97 MB',
    );
  });

  it.each([
    [{ phase: 'splash_failed' }, 'splash-retry-button', 'splash.envFailed.title'],
    [
      { phase: 'splash_download_failed', showDownloadFailedDialog: true },
      'splash-download-failed-cta',
      'splash.downloadFailed.description',
    ],
  ])('moves the dog aside for the recovery card and explains the failure', (patch, action, reason) => {
    renderStartup(patch);
    expect(screen.getByTestId('login-brand-canvas').dataset.scene).toBe('card');
    expect(screen.getByTestId('shiba-card')).toBeTruthy();
    expect(screen.getByTestId(action)).toBeTruthy();
    expect(screen.getByTestId('splash-panel').textContent).toContain(reason);
    expect(screen.queryByTestId('shiba-lens')).toBeNull();
  });
});
