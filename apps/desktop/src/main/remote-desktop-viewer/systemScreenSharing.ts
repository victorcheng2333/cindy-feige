import type { RemoteDesktopCapabilities } from '@cindy/device-link';
import { shell } from 'electron';
import { randomBytes } from 'node:crypto';
import { activeOwnerScopeKey, ownerScopedUserDataPath } from '../appSessionState';
import { createLogger } from '../logger';
import { createOverrideSettingsFile } from '../maker-host/override-settings-file';
import {
  probeTcp,
  SCREEN_SHARING_PORT,
  supportsHighPerformance,
} from '../remote-desktop/systemScreenSharing';
import {
  isPrivateScreenSharingAddress,
  verifySystemScreenSharingHost,
} from '../remote-desktop/systemScreenSharingProbe';
import {
  DEFAULT_SYSTEM_SCREEN_SHARING,
  isSystemScreenSharingPreference,
  type SystemSharingDecision,
  type SystemScreenSharingMode,
  type SystemScreenSharingSettings,
} from '../../shared/remoteDesktopViewer';

import {
  measureSharingNetwork,
  sharingNetworkQuality,
} from '../remote-desktop/systemSharingNetworkProbe';
import {
  readSystemSharingOverride,
  rememberSystemSharingDecision,
} from './systemSharingPreferences';

import {
  readSharingNetworkFingerprint,
  systemSharingNetworkCache,
} from './systemSharingNetworkCache';

const log = createLogger('remote-viewer:system-sharing');
const PROBE_MS = 1200;
const BONJOUR_HOST = /^[A-Za-z0-9-]{1,63}\.local$/;
const LOGIN_NAME = /^[A-Za-z0-9._-]{1,64}$/;

const store = createOverrideSettingsFile<SystemScreenSharingSettings>({
  filePath: () => ownerScopedUserDataPath('remote-desktop-system-sharing.json'),
  scopeKey: activeOwnerScopeKey,
  defaults: DEFAULT_SYSTEM_SCREEN_SHARING,
  normalize: (raw) => {
    const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    return {
      enabled: value.enabled === true,
      mode: isSystemScreenSharingPreference(value.mode)
        ? value.mode
        : DEFAULT_SYSTEM_SCREEN_SHARING.mode,
    };
  },
  maxBytes: 4 * 1024,
  log,
  label: 'system screen sharing',
});

export function readSystemScreenSharingSettings(): SystemScreenSharingSettings {
  store.invalidateIfChanged();
  return store.read();
}

export async function writeSystemScreenSharingSettings(
  patch: Partial<SystemScreenSharingSettings>,
): Promise<SystemScreenSharingSettings> {
  await store.writePatchAtomic(patch, { preserveDefaults: true });
  return readSystemScreenSharingSettings();
}

export type SystemScreenSharingPlan =
  | {
      ok: true;
      hosts: string[];
      verificationHosts?: string[];
      user: string | null;
      highPerformance: boolean;
    }
  | { ok: false; reason: 'not-mac' | 'not-reported' | 'not-listening' | 'no-address' };

export function planSystemScreenSharing(
  caps: RemoteDesktopCapabilities | null | undefined,
  localHighPerformance: boolean,
): SystemScreenSharingPlan {
  if (caps?.platform !== 'darwin') return { ok: false, reason: 'not-mac' };
  const info = caps.systemScreenSharing;
  if (!info || !Array.isArray(info.hosts)) return { ok: false, reason: 'not-reported' };
  if (info.listening !== true) return { ok: false, reason: 'not-listening' };
  const hosts = info.hosts
    .filter((host): host is string => typeof host === 'string')
    .filter((host) => BONJOUR_HOST.test(host))
    .slice(0, 8);
  const verificationHosts =
    info.addressVerification === 1
      ? [
          ...new Set(
            info.hosts.filter(
              (host): host is string =>
                typeof host === 'string' && isPrivateScreenSharingAddress(host),
            ),
          ),
        ].slice(0, 8)
      : [];
  if (!hosts.length && !verificationHosts.length) return { ok: false, reason: 'no-address' };
  return {
    ok: true,
    hosts,
    ...(verificationHosts.length ? { verificationHosts } : {}),
    user: typeof info.user === 'string' && LOGIN_NAME.test(info.user) ? info.user : null,
    highPerformance: info.highPerformance === true && localHighPerformance,
  };
}

export function systemScreenSharingUrl(
  host: string,
  user: string | null,
  mode: SystemScreenSharingMode,
): string {
  const login = user ? `${encodeURIComponent(user)}@` : '';
  const query =
    mode === 'high'
      ? 'quality=high&numVirtualDisplays=1&scaled=dynamic'
      : 'quality=adaptive&numVirtualDisplays=0';
  return `vnc://${login}${host}?${query}`;
}

async function reachableHost(hosts: string[]): Promise<string | null> {
  const probes = hosts.map((host) => probeTcp(host, SCREEN_SHARING_PORT, PROBE_MS));
  for (const [index, probe] of probes.entries()) if (await probe) return hosts[index];
  return null;
}

type ProbeRequest = (request: {
  op: 'systemSharingProbe' | 'systemSharingNetworkProbe';
  action: 'begin' | 'end';
  id: string;
}) => Promise<unknown>;

async function verifiedReachableHost(
  hosts: string[],
  request: ProbeRequest,
  current: () => boolean,
): Promise<string | null> {
  const id = randomBytes(16).toString('hex');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const proof = await Promise.race([
      request({ op: 'systemSharingProbe', action: 'begin', id }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 2000);
      }),
    ]);
    clearTimeout(timer);
    if (!proof || !current()) return null;
    const reachable = await Promise.all(
      hosts.map(
        async (host) =>
          (await verifySystemScreenSharingHost(host, proof, id, current)) &&
          current() &&
          (await probeTcp(host, SCREEN_SHARING_PORT, PROBE_MS)),
      ),
    );
    return current() ? (hosts.find((_, index) => reachable[index]) ?? null) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    if (current()) void request({ op: 'systemSharingProbe', action: 'end', id }).catch(() => {});
  }
}

export type SystemScreenSharingOutcome = 'opened' | 'cancelled' | 'fallback';

export async function openWithSystemScreenSharing(options: {
  deviceId?: string;
  caps: RemoteDesktopCapabilities | null;
  current: () => boolean;
  requestProbe?: ProbeRequest;
}): Promise<SystemScreenSharingOutcome> {
  if (options.caps?.viewLoop === true) return 'fallback';
  const plan = planSystemScreenSharing(options.caps, supportsHighPerformance());
  if (!plan.ok) {
    log.info('system screen sharing unavailable; using Cindy viewer', { reason: plan.reason });
    return 'fallback';
  }
  let host = await reachableHost(plan.hosts);
  if (!options.current()) return 'cancelled';
  if (!host && plan.verificationHosts?.length && options.requestProbe) {
    host = await verifiedReachableHost(
      plan.verificationHosts,
      options.requestProbe,
      options.current,
    );
  }
  if (!options.current()) return 'cancelled';
  if (!host) {
    log.info('system screen sharing unreachable; using Cindy viewer', {
      tried: plan.hosts.length,
      verificationCandidates: plan.verificationHosts?.length ?? 0,
    });
    return 'fallback';
  }
  const settings = readSystemScreenSharingSettings();
  const preference =
    (options.deviceId ? readSystemSharingOverride(options.deviceId) : null) ?? settings.mode;
  let mode: SystemScreenSharingMode = preference === 'standard' ? 'standard' : 'high';
  let reason: SystemSharingDecision['reason'] = 'manual';
  if (!plan.highPerformance) {
    mode = 'standard';
    reason = 'capability';
  } else if (preference === 'auto') {
    reason = 'unknown';
    mode = settings.mode === 'standard' ? 'standard' : 'high';
    if (options.caps?.systemScreenSharing?.networkProbe === 1 && options.requestProbe) {
      const owner = activeOwnerScopeKey();
      const network = options.deviceId ? await readSharingNetworkFingerprint(host) : null;
      if (!options.current()) return 'cancelled';
      const context = systemSharingNetworkCache.begin(owner, options.deviceId ?? host, network);
      const cached = systemSharingNetworkCache.read(context);
      if (cached) {
        reason = cached;
        mode = cached === 'good' ? 'high' : 'standard';
      } else {
        const id = randomBytes(16).toString('hex');
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const proof = await Promise.race([
            options.requestProbe({ op: 'systemSharingNetworkProbe', action: 'begin', id }),
            new Promise<null>((resolve) => {
              timer = setTimeout(() => resolve(null), 1500);
            }),
          ]);
          clearTimeout(timer);
          if (!options.current()) return 'cancelled';
          const sample = await measureSharingNetwork(host, proof, id, options.current);
          reason = sharingNetworkQuality(sample);
          if (network && reason !== 'unknown') {
            const after = await readSharingNetworkFingerprint(host);
            if (!options.current()) return 'cancelled';
            if (after !== network || !systemSharingNetworkCache.current(context))
              reason = 'unknown';
            else systemSharingNetworkCache.remember(context, reason, after);
          }
          if (reason === 'unknown') reason = systemSharingNetworkCache.read(context) ?? 'unknown';
          if (reason !== 'unknown') mode = reason === 'good' ? 'high' : 'standard';
        } catch {
          reason = systemSharingNetworkCache.read(context) ?? 'unknown';
          if (reason !== 'unknown') mode = reason === 'good' ? 'high' : 'standard';
        } finally {
          clearTimeout(timer);
          if (options.current())
            void options
              .requestProbe({ op: 'systemSharingNetworkProbe', action: 'end', id })
              .catch(() => {});
        }
      }
    }
  }
  if (!options.current()) return 'cancelled';
  const latest = readSystemScreenSharingSettings();
  if (!latest.enabled) return 'fallback';
  const latestPreference =
    (options.deviceId ? readSystemSharingOverride(options.deviceId) : null) ?? latest.mode;
  if (plan.highPerformance && latestPreference !== preference) {
    mode = latestPreference === 'standard' ? 'standard' : 'high';
    reason = latestPreference === 'auto' ? 'unknown' : 'manual';
  }
  if (reason === 'unknown') mode = latest.mode === 'standard' ? 'standard' : 'high';
  try {
    await shell.openExternal(systemScreenSharingUrl(host, plan.user, mode));
  } catch (error) {
    log.warn('could not open Screen Sharing; using Cindy viewer', {
      code: error && typeof error === 'object' && 'code' in error ? error.code : 'unknown',
    });
    return 'fallback';
  }
  if (options.deviceId && options.current())
    rememberSystemSharingDecision(options.deviceId, { mode, reason, at: Date.now() });
  log.info('opened system screen sharing', {
    reason,
    mode,
    bonjour: BONJOUR_HOST.test(host),
    dynamicResolutionRequested: mode === 'high',
  });
  return 'opened';
}
