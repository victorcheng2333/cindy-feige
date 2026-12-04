import { createHash } from 'node:crypto';
import { REMOTE_DESKTOP_VIEWED_BY_MAX } from '@cindy/device-link';

/**
 * Remote desktop view loops (A views B, then B views A, or a longer ring): each
 * computer's picture contains the viewer showing the other, an endless mirror
 * that saturates both encoders (makecindy/cindy#11506).
 *
 * A viewer tells the host who is watching it (`viewedBy`, opaque tokens); a host
 * that finds itself there, or that is itself watching the requester, refuses with
 * DESKTOP_VIEW_LOOP. Tokens are hashes so a host learns nothing about devices
 * beyond "is this me".
 */
export function remoteDesktopViewToken(deviceId: string): string {
  return createHash('sha256')
    .update(`cindy-remote-desktop-view\0${deviceId}`)
    .digest('hex')
    .slice(0, 32);
}

/** Who watches a desktop that `peer` watches: `peer` itself, then everyone it reported. */
export function remoteDesktopViewChain(peer: string, viewedBy: readonly string[]): string[] {
  return [...new Set([remoteDesktopViewToken(peer), ...viewedBy])].slice(
    0,
    REMOTE_DESKTOP_VIEWED_BY_MAX,
  );
}

/**
 * The host side (who watches this desktop) and the viewer side (whose desktop
 * this computer watches) live in modules that must not load each other; each
 * provides its half here at startup.
 */
let watchedBy: () => readonly string[] = () => [];
let watching: (deviceId: string) => boolean = () => false;
let selfDeviceId: () => string | null | undefined = () => null;
export const desktopViewLoop = {
  provideHost(probe: { watchedBy(): readonly string[] }): void {
    watchedBy = () => probe.watchedBy();
  },
  provideViewers(probe: {
    watching(deviceId: string): boolean;
    selfDeviceId(): string | null | undefined;
  }): void {
    watching = (deviceId) => probe.watching(deviceId);
    selfDeviceId = () => probe.selfDeviceId();
  },
  /** Tokens of every computer watching this desktop, directly or through others. */
  watchedBy(): string[] {
    return [...watchedBy()];
  },
  /** This computer watches, or is starting to watch, that computer's whole desktop. */
  watching(deviceId: string): boolean {
    return watching(deviceId);
  },
  selfToken(): string | null {
    const id = selfDeviceId();
    return id ? remoteDesktopViewToken(id) : null;
  },
  /** Watching `deviceId` would show this desktop inside itself. */
  loops(deviceId: string): boolean {
    return watchedBy().includes(remoteDesktopViewToken(deviceId));
  },
};
