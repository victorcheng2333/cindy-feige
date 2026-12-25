import assert from 'node:assert/strict';

const box = async (page, id) => page.getByTestId(id).boundingBox();
const overlaps = (a, b) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

export default {
  name: 'shiba-splash',
  entry: './fixture.tsx',
  viewport: { width: 1280, height: 800 },
  real: 'LoginBrandStage, ShibaBrandCanvas, SplashScreen, LoginPageView, LoginHandoffProvider, theme tokens and translations',
  notCovered: 'Real startup checks, downloads, database maintenance and the native window frame',
  stubs: {
    'src/renderer/hooks/useSplash': `
      const base = { isReturningSession: false, downloadProgress: 68, downloadInfo: { progress: 68, speed: '11.5 MB/s', downloaded: '66.0 MB', total: '97.1 MB' }, resetSignal: 0,
        showManifestFailedDialog: false, showDownloadFailedDialog: false, showSpawnFailedDialog: false,
        onRetryManifest() {}, onRetryDownload() {}, onSpawnFailedDownload() {}, onTipsClick() {}, onTransitionEnd() {} };
      export const readSplashPhaseFixture = () => null;
      export const splashPhaseForFixture = (value) => value;
      export const useSplash = () => { const phase = globalThis.__splashCase ?? 'splash_passed';
        return { ...base, phase, isDownloading: phase === 'splash_downloading', showDownloadFailedDialog: phase === 'splash_download_failed' }; };`,
    'src/renderer/contexts/EnvCheckContext': 'export const useEnvCheck = () => ({ step: 1, totalSteps: 2 });',
    'src/renderer/contexts/AppShellCoverContext':
      "export const useAppShellCover = () => ({ coverHeld: !['fading_out', 'splash_done'].includes(globalThis.__splashCase), localDbGateStatus: 'ready' });",
  },
  cases: {
    default: { about: 'Waking: the whole dog in front of the wordmark, status in the corner', data: { phase: 'splash_passed' } },
    downloading: { about: 'Runtime download with progress in the corner', data: { phase: 'splash_downloading' } },
    failed: { about: 'Environment failure: dog and retry card side by side', data: { phase: 'splash_failed' } },
    login: { about: 'Login: dog on the left, one card on the right', data: { phase: 'splash_done', loginAfterMs: 0 } },
    handoff: { about: 'Startup moves into login on the same backdrop', data: { phase: 'splash_passed', loginAfterMs: 3200 } },
    'download-failed': { about: 'Update download failure card', data: { phase: 'splash_download_failed' } },
  },
  async ready(page) {
    await page.getByTestId('login-brand-hero').waitFor();
  },
  async check(page, ui) {
    if (['login', 'handoff'].includes(ui.case)) {
      await page.waitForFunction(() => {
        const group = document.querySelector('[data-testid="login-group"]');
        return group && getComputedStyle(group).opacity === '1' && !document.querySelector('[data-testid="splash-root"]');
      });
      await page.waitForTimeout(700);
    }
    const view = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
    const dog = await box(page, 'shiba-dog');
    assert.ok(dog.x >= 0 && dog.x + dog.width <= view.width + 1, 'the dog must stay inside the window');
    assert.ok(dog.y >= 0 && dog.y + dog.height <= view.height + 1, 'the dog must not be cropped');
    const body = { x: dog.x + dog.width * 0.11, y: dog.y + dog.height * 0.11, width: dog.width * 0.76, height: dog.height * 0.88 };
    for (const id of ['shiba-splash-status', 'shiba-card', 'login-slogan']) {
      const target = page.getByTestId(id);
      if (!(await target.count()) || !(await target.isVisible())) continue;
      assert.ok(!overlaps(body, await target.boundingBox()), `${id} must not cover the dog`);
    }
    if (ui.case === 'failed') assert.ok(await page.getByTestId('splash-retry-button').isVisible());
  },
};
