import type { SplashPhase } from '@/hooks/useSplash';

export function shibaSplashTitle(
  phase: SplashPhase,
  t: (key: string) => string,
  step?: number,
  totalSteps?: number,
): string {
  switch (phase) {
    case 'splash_checking_update':
      return t('splash.feizai.checkingUpdate');
    case 'splash_updating':
      return t('splash.feizai.updating');
    case 'splash_update_done':
      return t('splash.feizai.updateDone');
    case 'splash_checking':
      return t('splash.feizai.checkingEnv');
    case 'splash_downloading':
      return `${t('splash.feizai.downloading')}${step && totalSteps ? ` (${step}/${totalSteps})` : ''}`;
    default:
      return t('splash.feizai.waking');
  }
}
