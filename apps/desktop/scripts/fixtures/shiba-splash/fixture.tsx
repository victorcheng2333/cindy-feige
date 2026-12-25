import { useEffect, useState } from 'react';

import { LoginBrandStage } from '../../../src/renderer/components/login/LoginBrandStage';
import { LoginPageView } from '../../../src/renderer/components/login/LoginPage';
import { SplashScreen } from '../../../src/renderer/components/splash/SplashScreen';
import { LoginHandoffProvider } from '../../../src/renderer/contexts/LoginHandoffContext';
import { mountPage } from '../../ui-page/harness';

const login = {
  isLoading: false,
  errorCode: null,
  retryAt: undefined,
  loginState: {
    step: 'identifier' as const,
    providers: {
      region: 'cn' as const,
      attribution: 'phone' as const,
      phone: true,
      email: false,
      social: ['wechat' as const, 'apple' as const],
    },
  },
  clearError: () => {},
  dispatch: async () => false,
  dispatchWithResult: async () => ({ success: false as const, code: null }),
  enterLocalMode: async () => true,
};

function Startup({ phase, loginAfterMs }: { phase: string; loginAfterMs?: number }) {
  const [step, setStep] = useState(loginAfterMs === 0 ? 'splash_done' : phase);
  useEffect(() => {
    if (!loginAfterMs) return;
    const fade = window.setTimeout(() => setStep('fading_out'), loginAfterMs);
    const done = window.setTimeout(() => setStep('splash_done'), loginAfterMs + 400);
    return () => {
      window.clearTimeout(fade);
      window.clearTimeout(done);
    };
  }, [loginAfterMs]);
  (globalThis as { __splashCase?: string }).__splashCase = step;
  const target = step === 'fading_out' || step === 'splash_done' ? 'login' : 'splash';
  return (
    <LoginHandoffProvider target={target}>
      <LoginBrandStage />
      {target === 'login' && <LoginPageView login={login as never} />}
      <SplashScreen key={step} />
    </LoginHandoffProvider>
  );
}

void mountPage({
  host: () => ({ platform: 'darwin', authGetOrgSplashSync: () => null }),
  render: (ctx) => <Startup phase={ctx.data.phase} loginAfterMs={ctx.data.loginAfterMs} />,
});
