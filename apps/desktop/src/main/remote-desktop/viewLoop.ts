import { createHash } from 'node:crypto';
import { REMOTE_DESKTOP_VIEWED_BY_MAX } from '@cindy/device-link';

export function remoteDesktopViewToken(deviceId: string): string {
  return createHash('sha256')
    .update(`cindy-remote-desktop-view\0${deviceId}`)
    .digest('hex')
    .slice(0, 32);
}

export function remoteDesktopViewChain(peer: string, viewedBy: readonly string[]): string[] {
  return [...new Set([remoteDesktopViewToken(peer), ...viewedBy])].slice(
    0,
    REMOTE_DESKTOP_VIEWED_BY_MAX,
  );
}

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
  watchedBy(): string[] {
    return [...watchedBy()];
  },
  watching(deviceId: string): boolean {
    return watching(deviceId);
  },
  selfToken(): string | null {
    const id = selfDeviceId();
    return id ? remoteDesktopViewToken(id) : null;
  },
  loops(deviceId: string): boolean {
    return watchedBy().includes(remoteDesktopViewToken(deviceId));
  },
};
