import path from 'node:path';

const proxyKeys = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'] as const;
const AUTO_COMPACT_OVERRIDE_KEY = 'AGY_CLI_AUTO_COMPACT_OVERRIDE';
const VALID_AUTO_COMPACT_OVERRIDE = /^(?:\d+(?:\.\d+)?[kKmM]?|\d+(?:\.\d+)?%)$/;
const gcpAdcKeys = [
  'AGY_ADC_AUTH',
  'GOOGLE_CLOUD_PROJECT',
  'GOOGLE_CLOUD_QUOTA_PROJECT',
  'GOOGLE_CLOUD_LOCATION',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'CLOUDSDK_CONFIG',
] as const;

const linuxDesktopSessionKeys = [
  'DBUS_SESSION_BUS_ADDRESS',
  'XDG_RUNTIME_DIR',
  'XDG_CURRENT_DESKTOP',
  'XDG_SESSION_TYPE',
  'XDG_CONFIG_HOME',
  'XDG_CONFIG_DIRS',
  'XDG_DATA_HOME',
  'XDG_DATA_DIRS',
  'DESKTOP_SESSION',
  'DISPLAY',
  'WAYLAND_DISPLAY',
  'XAUTHORITY',
  'BROWSER',
] as const;

function mergeNoProxy(...values: (string | undefined)[]): string {
  const seen = new Set<string>();
  const entries: string[] = [];
  for (const value of values) {
    if (!value) continue;
    for (const raw of value.split(',')) {
      const entry = raw.trim();
      if (!entry) continue;
      const key = entry.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push(entry);
    }
  }
  return entries.join(',');
}

export function antigravityEnv(
  inherited: NodeJS.ProcessEnv = process.env,
  options: { pathPrepends?: readonly string[]; platform?: NodeJS.Platform } = {},
): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(inherited).filter(([key]) =>
    /^(HOME|USER|LOGNAME|PATH|SHELL|TMPDIR|LANG|LC_\w+|SSL_CERT_FILE|SSL_CERT_DIR)$/.test(key),
  ));
  if ((options.platform ?? process.platform) === 'linux') {
    for (const key of linuxDesktopSessionKeys) {
      if (inherited[key]) env[key] = inherited[key];
    }
  }
  if (inherited.AGY_ADC_AUTH?.trim().toLowerCase() === 'true') {
    for (const key of gcpAdcKeys) {
      if (inherited[key]) env[key] = inherited[key];
    }
  }
  const autoCompactOverride = inherited[AUTO_COMPACT_OVERRIDE_KEY]?.trim();
  if (autoCompactOverride && VALID_AUTO_COMPACT_OVERRIDE.test(autoCompactOverride)) {
    env[AUTO_COMPACT_OVERRIDE_KEY] = autoCompactOverride;
  }
  const prepends = (options.pathPrepends ?? []).filter(dir => path.isAbsolute(dir));
  if (prepends.length) env.PATH = [...prepends, env.PATH].filter(Boolean).join(path.delimiter);
  const proxy = inherited.CINDY_AGY_PROXY?.trim();
  if (proxy) {
    let valid = false;
    try {
      const url = new URL(proxy);
      valid = !!url.hostname && ['http:', 'https:', 'socks5:', 'socks5h:'].includes(url.protocol);
    } catch { }
    if (!valid) throw new Error('CINDY_AGY_PROXY must be an HTTP or SOCKS5 proxy URL.');
  }
  for (const key of proxyKeys) env[key] = proxy || inherited[key];
  const bypass = mergeNoProxy(inherited.NO_PROXY, inherited.no_proxy, 'localhost', '127.0.0.1', '::1');
  env.NO_PROXY = bypass;
  env.no_proxy = bypass;
  return env;
}
