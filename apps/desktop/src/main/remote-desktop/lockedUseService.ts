import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ipcMain, nativeTheme, powerMonitor } from 'electron';
import { createLogger } from '../logger';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer';
import { requireBoolean } from '../utils/ipcValidate';
import { getResolvedMainLocale } from '../i18n.desktop';
import {
  LOCKED_USE_GET_STATE_CHANNEL,
  LOCKED_USE_SET_ENABLED_CHANNEL,
  type LockedUseState,
} from '../../shared/lockedUse';
import {
  coverForLockedUse,
  endLockedUseCover,
  isLockedUseCovered,
  onLockedUseCoverEnded,
  supportsAwayGuard,
} from './awayGuardService';
import { remoteCredentialHost } from './credentialHost';
import { lockDesktopScreen } from './inputHost';
import { LockedUseController, type LockedUseRefusal } from './lockedUse';

const log = createLogger('remote-desktop:locked-use');
const exec = promisify(execFile);
const TICK_MS = 1_000;
const STATUS_CACHE_MS = 30_000;
const OUTLOOK_TIMEOUT_MS = 3_000;

export interface LockedUseServiceDeps {
  enabled(): boolean;
  writeEnabled(enabled: boolean): void;
  realm(): 'global' | 'cn';
  screenLocked(): boolean;
  allowed(sessionId: string): Promise<boolean>;
  running(sessionId: string): boolean;
  remoteViewer(): boolean;
}

async function systemScreenShared(): Promise<boolean> {
  try {
    const { stdout } = await exec('/usr/sbin/netstat', ['-an', '-p', 'tcp'], { timeout: 3000, maxBuffer: 4 * 1024 * 1024 });
    return /\.5900\s+\S+\s+ESTABLISHED/.test(stdout);
  } catch {
    return true;
  }
}

async function secureKeyboardInput(): Promise<boolean> {
  try {
    const { stdout } = await exec('/usr/sbin/ioreg', ['-n', 'Root', '-d1'], { timeout: 3000, maxBuffer: 1024 * 1024 });
    const uid = process.getuid?.();
    const session = stdout.match(/\{[^{}]*\}/g)?.find((entry) => new RegExp(`"kCGSSessionUserIDKey"=${uid}(?![0-9])`).test(entry));
    if (!session) return true;
    return /"kCGSSessionSecureInputPID"=[1-9]/.test(session);
  } catch {
    return true;
  }
}

export function supportsLockedUse(): boolean {
  return process.platform === 'darwin' && supportsAwayGuard();
}

let controller: LockedUseController | null = null;
let serviceDeps: LockedUseServiceDeps | null = null;
let status: { saved: boolean; accessibility: boolean; at: number } | null = null;

async function readNativeStatus(force = false): Promise<{ saved: boolean; accessibility: boolean }> {
  const deps = serviceDeps;
  if (!deps) return { saved: false, accessibility: false };
  if (!force && status && Date.now() - status.at < STATUS_CACHE_MS) return status;
  const result = (await remoteCredentialHost.lockedUseCall(deps.realm(), 'lockedUseStatus')) as Record<string, unknown>;
  status = { saved: result?.saved === true, accessibility: result?.accessibility === true, at: Date.now() };
  return status;
}

export async function prepareLockedDesktop(sessionId: string | null): Promise<boolean> {
  const target = controller;
  if (!target) return true;
  try {
    const result = await target.prepare(sessionId);
    if (result === 'busy') {
      log.info('locked use refused another caller', { plugin: sessionId === null });
      return false;
    }
    if (result !== 'not_locked' && result !== 'unlocked') log.info('locked use refused', { reason: result });
    return true;
  } catch (error) {
    log.warn('locked use prepare failed', error);
    return !target.holdsDesktop;
  }
}

const HINTS: Record<LockedUseRefusal, string> = {
  off: 'Locked use is off on this Mac. The owner can turn on Settings → General → When You’re Away → “Let AI keep using this Mac while it’s locked”.',
  needs_setup: 'Locked use needs setting up again on this Mac (its login password changed). Only the owner can do it in Settings → General → When You’re Away.',
  paused: 'Someone touched this Mac, so Cindy locked it and paused automatic unlock until the owner unlocks it by hand.',
  not_allowed: 'This task cannot unlock this Mac while it is locked.',
  failed: 'Cindy could not unlock this Mac just now. Try again later, or ask the owner to unlock it.',
  unavailable: 'The privacy screen could not cover this Mac, so Cindy did not unlock it.',
  remote_viewer: 'A remote desktop or Screen Sharing connection is open to this Mac, so Cindy does not unlock it; the owner can unlock from that connection.',
};

export function lockedUseHint(): string | undefined {
  const reason = controller?.refusal();
  return reason ? HINTS[reason] : undefined;
}

const READY_HINT = 'This Mac is locked, but Cindy can unlock it by itself (Locked use is on). Do not ask the person to unlock it first: call the computer tool you need, such as list_windows or get_window_state, from this task. Cindy covers the screens, unlocks, and locks again when the task stops, makes no computer tool call for 2 minutes, or someone touches the Mac. If a call still reports screen_locked, follow its hint.';
const ACCESSIBILITY_HINT = 'Locked use is on, but Cindy lacks the Accessibility permission it needs to unlock this Mac. Only the owner can allow it in System Settings → Privacy & Security → Accessibility.';

export async function lockedUseOutlook(): Promise<{ available: boolean; hint: string } | undefined> {
  const target = controller;
  if (!target) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), OUTLOOK_TIMEOUT_MS);
  });
  const read = async () => {
    const outlook = await target.outlook();
    if (outlook !== 'ready') return { available: false, hint: HINTS[outlook] };
    if (!(await readNativeStatus()).accessibility) return { available: false, hint: ACCESSIBILITY_HINT };
    return { available: true, hint: READY_HINT };
  };
  try {
    return await Promise.race([read(), timeout]);
  } catch (error) {
    log.warn('locked use outlook unavailable', error);
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export async function readLockedUseState(): Promise<LockedUseState> {
  const deps = serviceDeps;
  if (!deps || !supportsLockedUse())
    return { available: false, enabled: false, accessibility: 'unknown', paused: false };
  let native: { saved: boolean; accessibility: boolean } | null = null;
  try {
    native = await readNativeStatus();
  } catch (error) {
    log.warn('locked use status unavailable', error);
  }
  const enabled = deps.enabled() && native?.saved === true;
  return {
    available: true,
    enabled,
    needsSetup: deps.enabled() && native !== null && !native.saved,
    accessibility: native === null ? 'unknown' : native.accessibility ? 'granted' : 'missing',
    paused: enabled && controller?.isPaused === true,
  };
}

export function startLockedUse(deps: LockedUseServiceDeps): void {
  if (controller || !supportsLockedUse()) return;
  serviceDeps = deps;
  const target = new LockedUseController({
    ready: async () => {
      if (!deps.enabled()) return 'off';
      return (await readNativeStatus()).saved ? 'ready' : 'needs_setup';
    },
    screenLocked: deps.screenLocked,
    allowed: deps.allowed,
    running: deps.running,
    remoteViewer: deps.remoteViewer,
    secureInput: secureKeyboardInput,
    screenShared: systemScreenShared,
    cover: coverForLockedUse,
    covered: isLockedUseCovered,
    uncover: endLockedUseCover,
    unlock: async () => {
      try {
        const result = (await remoteCredentialHost.lockedUseCall(deps.realm(), 'lockedUseUnlock')) as Record<string, unknown>;
        if (result?.unlocked !== true) throw new Error('CREDENTIAL_UNLOCK_UNAVAILABLE');
      } finally {
        status = null;
      }
    },
    cancelUnlock: () => {
      void remoteCredentialHost.lockedUseCall(deps.realm(), 'lockedUseCancel').catch(() => {});
    },
    lock: () => lockDesktopScreen(() => true, AbortSignal.timeout(9000)),
    now: Date.now,
    log: (event, detail) => log.info(event, detail ?? {}),
  });
  controller = target;
  onLockedUseCoverEnded((reason) => (reason === 'touched' ? target.touched() : target.locked()));
  powerMonitor.on('unlock-screen', () => target.unlocked());
  const timer = setInterval(() => void target.tick(), TICK_MS);
  timer.unref();
}

export function registerLockedUseIpc(): void {
  ipcMain.handle(LOCKED_USE_GET_STATE_CHANNEL, (event) => {
    assertTrustedAppRendererEvent(event);
    return readLockedUseState();
  });
  ipcMain.handle(LOCKED_USE_SET_ENABLED_CHANNEL, async (event, value: unknown) => {
    assertTrustedAppRendererEvent(event);
    const enabled = requireBoolean(value, 'enabled');
    const deps = serviceDeps;
    if (!deps || !supportsLockedUse()) return readLockedUseState();
    if (!enabled) {
      deps.writeEnabled(false);
      await controller?.disable();
      try {
        await remoteCredentialHost.lockedUseCall(deps.realm(), 'lockedUseForget');
      } catch (error) {
        log.warn('locked use forget failed', error);
      }
      status = null;
      return readLockedUseState();
    }
    try {
      await remoteCredentialHost.lockedUseCall(deps.realm(), 'lockedUseSetup', {
        locale: getResolvedMainLocale(),
        theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
      });
      deps.writeEnabled(true);
      status = null;
      return readLockedUseState();
    } catch (error) {
      const code = error instanceof Error && /^CREDENTIAL_[A-Z_]+$/.test(error.message) ? error.message : 'CREDENTIAL_UNAVAILABLE';
      log.info('locked use setup not completed', { code });
      status = null;
      return { ...(await readLockedUseState()), error: setupError(code) };
    }
  });
}

function setupError(code: string): LockedUseState['error'] {
  if (code === 'CREDENTIAL_CANCELLED') return 'cancelled';
  if (code === 'CREDENTIAL_INVALID_IDENTITY' || code === 'CREDENTIAL_INVALID_MESSAGE') return 'password';
  return 'unavailable';
}
