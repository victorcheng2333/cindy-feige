import {
  REMOTE_DESKTOP_VIEWED_BY_MAX,
  type RemoteDesktopSystemScreenSharing,
} from '@cindy/device-link';
import { app } from 'electron';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import net from 'node:net';
import os from 'node:os';

export const SCREEN_SHARING_PORT = 5900;
const MAX_HOSTS = 8;

function screenSharingAddressToken(value: string): string | undefined {
  const address = value.replace(/^\[|\]$/g, '').split('%', 1)[0]!;
  const family = net.isIP(address);
  if (!family) return undefined;
  const canonical = new net.SocketAddress({
    address,
    family: family === 4 ? 'ipv4' : 'ipv6',
  }).address;
  return createHash('sha256')
    .update('cindy-system-screen-sharing\0')
    .update(canonical.replace(/^::ffff:(?=\d+\.)/, ''))
    .digest('hex')
    .slice(0, 32);
}

export function nativeScreenSharingAddressTokens(): string[] | undefined {
  if (process.platform !== 'darwin') return undefined;
  const tokens = new Set<string>();
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.internal) continue;
      const token = screenSharingAddressToken(entry.address);
      if (token) tokens.add(token);
    }
  }
  return [...tokens].slice(0, REMOTE_DESKTOP_VIEWED_BY_MAX);
}

let nativeTargets: Promise<string[]> | undefined;

export function readNativeScreenSharingTargets(): Promise<string[]> {
  nativeTargets ??= new Promise<string[]>((resolve) => {
    execFile('/usr/sbin/lsof', [
      '-nP', '-a', '-c', '/^Screen Sharing$/', '-iTCP:5900', '-sTCP:ESTABLISHED', '-Fn',
    ], { timeout: 500, maxBuffer: 32 * 1024 }, (error, out) => {
      if (error) return resolve([]);
      const targets = new Set<string>();
      for (const line of out.split('\n')) {
        const remote = /^n.*->(.+):5900$/.exec(line)?.[1];
        const token = remote && screenSharingAddressToken(remote);
        if (token) targets.add(token);
      }
      resolve([...targets]);
    });
  }).finally(() => { nativeTargets = undefined; });
  return nativeTargets;
}
export function probeTcp(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    const done = (open: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

function localHostName(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('/usr/sbin/scutil', ['--get', 'LocalHostName'], { timeout: 1000 }, (error, out) => {
      const name = String(out ?? '').trim();
      resolve(!error && /^[A-Za-z0-9-]{1,63}$/.test(name) ? name : null);
    });
  });
}

function ipv4Addresses(): string[] {
  const out: string[] = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal || entry.address.startsWith('169.254.'))
        continue;
      if (!out.includes(entry.address)) out.push(entry.address);
    }
  }
  return out;
}

export function supportsHighPerformance(): boolean {
  const appleSilicon = process.arch === 'arm64' || app.runningUnderARM64Translation;
  const major = Number(process.getSystemVersion().split('.')[0]);
  return appleSilicon && Number.isInteger(major) && major >= 14;
}

export async function readSystemScreenSharing(): Promise<RemoteDesktopSystemScreenSharing> {
  const [listening, name] = await Promise.all([
    probeTcp('127.0.0.1', SCREEN_SHARING_PORT, 500),
    localHostName(),
  ]);
  return {
    listening,
    hosts: [...(name ? [`${name}.local`] : []), ...ipv4Addresses()].slice(0, MAX_HOSTS),
    user: os.userInfo().username,
    highPerformance: supportsHighPerformance(),
    addressVerification: 1,
    networkProbe: 1,
  };
}
