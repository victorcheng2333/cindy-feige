import { describe, expect, it } from 'vitest';
import { antigravityEnv } from './environment.js';

describe('Antigravity child environment', () => {
  it('uses an optional override and retains existing bypass rules without exporting unrelated secrets', () => {
    const parent = {
      CINDY_AGY_PROXY: 'socks5://127.0.0.1:1080',
      HTTPS_PROXY: 'http://proxy.example:8080',
      http_proxy: 'http://proxy.example:8081',
      NO_PROXY: 'intranet.example',
      no_proxy: 'other.example',
      PATH: '/usr/bin',
      CINDY_API_TOKEN: 'host-token',
    };
    const child = antigravityEnv(parent);
    for (const key of ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'https_proxy', 'http_proxy', 'all_proxy']) {
      expect(child[key]).toBe(parent.CINDY_AGY_PROXY);
    }
    expect(child.NO_PROXY).toBe('intranet.example,other.example,localhost,127.0.0.1,::1');
    expect(child.no_proxy).toBe(child.NO_PROXY);
    expect(child.PATH).toBe('/usr/bin');
    expect(child.CINDY_API_TOKEN).toBeUndefined();
    expect(parent.HTTPS_PROXY).toBe('http://proxy.example:8080');
  });

  it('passes the desktop session to Agy on Linux only, so sign-in can reach the keyring and the browser', () => {
    const session = { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus', XDG_RUNTIME_DIR: '/run/user/1000', DISPLAY: ':0' };
    const parent = { ...session, CINDY_API_TOKEN: 'host-token' };
    const linux = antigravityEnv(parent, { platform: 'linux' });
    expect(linux).toMatchObject(session);
    expect(linux.CINDY_API_TOKEN).toBeUndefined();
    const mac = antigravityEnv(parent, { platform: 'darwin' });
    for (const key of Object.keys(session)) expect(mac[key]).toBeUndefined();
  });

  it('deduplicates NO_PROXY and no_proxy entries across repeated invocations', () => {
    const first = antigravityEnv({
      CINDY_AGY_PROXY: 'http://127.0.0.1:7897',
      NO_PROXY: 'intranet.example, localhost, 127.0.0.1',
      no_proxy: 'INTRANET.EXAMPLE,other.example,::1,localhost',
    });
    expect(first.NO_PROXY).toBe('intranet.example,localhost,127.0.0.1,other.example,::1');
    expect(first.no_proxy).toBe(first.NO_PROXY);

    const second = antigravityEnv({ ...first, CINDY_AGY_PROXY: 'http://127.0.0.1:7897' });
    expect(second.NO_PROXY).toBe(first.NO_PROXY);
    expect(second.no_proxy).toBe(first.NO_PROXY);
  });

  it('preserves the inherited proxy variants when the override is unset or blank', () => {
    for (const value of [undefined, ' ']) {
      expect(antigravityEnv({ CINDY_AGY_PROXY: value, https_proxy: 'http://proxy.example' })).toMatchObject({
        https_proxy: 'http://proxy.example',
        HTTPS_PROXY: undefined,
      });
    }
    expect(antigravityEnv({}).HTTPS_PROXY).toBeUndefined();
  });

  it('rejects an invalid proxy without putting its contents in the error', () => {
    expect(() => antigravityEnv({ CINDY_AGY_PROXY: 'invalid-secret' })).toThrow(
      'CINDY_AGY_PROXY must be an HTTP or SOCKS5 proxy URL.',
    );
  });

  it('passes through GCP ADC environment variables only when AGY_ADC_AUTH=true', () => {
    const base = {
      GOOGLE_CLOUD_PROJECT: 'proj-1',
      GOOGLE_CLOUD_LOCATION: 'us-central1',
      GOOGLE_APPLICATION_CREDENTIALS: '/tmp/adc.json',
      OPENAI_API_KEY: 'sk-secret',
    };
    const withoutFlag = antigravityEnv(base);
    expect(withoutFlag.GOOGLE_CLOUD_PROJECT).toBeUndefined();
    expect(withoutFlag.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined();
    expect(withoutFlag.OPENAI_API_KEY).toBeUndefined();

    const withFlag = antigravityEnv({ ...base, AGY_ADC_AUTH: 'true' });
    expect(withFlag).toMatchObject({
      AGY_ADC_AUTH: 'true',
      GOOGLE_CLOUD_PROJECT: 'proj-1',
      GOOGLE_CLOUD_LOCATION: 'us-central1',
      GOOGLE_APPLICATION_CREDENTIALS: '/tmp/adc.json',
    });
    expect(withFlag.OPENAI_API_KEY).toBeUndefined();
  });

  it('forwards valid AGY_CLI_AUTO_COMPACT_OVERRIDE values and drops invalid ones', () => {
    expect(antigravityEnv({ AGY_CLI_AUTO_COMPACT_OVERRIDE: '80%' }).AGY_CLI_AUTO_COMPACT_OVERRIDE).toBe('80%');
    expect(antigravityEnv({ AGY_CLI_AUTO_COMPACT_OVERRIDE: ' 800K ' }).AGY_CLI_AUTO_COMPACT_OVERRIDE).toBe('800K');
    expect(antigravityEnv({ AGY_CLI_AUTO_COMPACT_OVERRIDE: '0.8M' }).AGY_CLI_AUTO_COMPACT_OVERRIDE).toBe('0.8M');
    expect(antigravityEnv({ AGY_CLI_AUTO_COMPACT_OVERRIDE: '750000' }).AGY_CLI_AUTO_COMPACT_OVERRIDE).toBe('750000');
    expect(antigravityEnv({ AGY_CLI_AUTO_COMPACT_OVERRIDE: 'invalid;rm -rf /' }).AGY_CLI_AUTO_COMPACT_OVERRIDE).toBeUndefined();
    expect(antigravityEnv({}).AGY_CLI_AUTO_COMPACT_OVERRIDE).toBeUndefined();
  });
});
