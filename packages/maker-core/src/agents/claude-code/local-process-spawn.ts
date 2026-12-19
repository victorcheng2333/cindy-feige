import { spawn, type ChildProcessWithoutNullStreams, type StdioOptions } from 'node:child_process';
import { closeSync, fstatSync, openSync } from 'node:fs';

import type { SpawnOptions, SpawnedProcess } from '@anthropic-ai/claude-agent-sdk';

import {
  CLAUDE_OAUTH_TOKEN_DESCRIPTOR,
  CLAUDE_OAUTH_TOKEN_DESCRIPTOR_ENV,
  claudeLongLivedTokenVersionFromStats,
} from './cli-login-status.js';

export class ClaudeProcessExitBarrier {
  private readonly pending = new Set<Promise<void>>();

  track<T extends SpawnedProcess & { readonly pid?: number }>(child: T): T {
    if (child.exitCode !== null || child.signalCode != null) return child;
    let resolve!: () => void;
    const exited = new Promise<void>((done) => { resolve = done; });
    this.pending.add(exited);
    const finish = (): void => {
      child.off('exit', finish);
      child.off('error', onError);
      this.pending.delete(exited);
      resolve();
    };
    const onError = (): void => {
      if (child.pid === undefined) finish();
    };
    child.once('exit', finish);
    child.on('error', onError);
    return child;
  }

  async wait(timeoutMs = 10_000, timeoutMessage = 'Claude Code process exit could not be confirmed'): Promise<void> {
    if (this.pending.size === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all([...this.pending]),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

export interface ObservedClaudeProcessExit {
  pid: number | undefined;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  abortRequested: boolean;
}

export interface ObservedClaudeProcessOptions {
  spawnOptions: SpawnOptions;
  oauthTokenFile?: string;
  onOAuthTokenVersion?: (version: string | null) => void;
  registerProcess?: (pid: number) => void | (() => void);
  trackDebugFile?: () => () => void;
  onStderr?: (chunk: string) => void;
  onExit?: (details: ObservedClaudeProcessExit) => void;
}

export function spawnObservedClaudeProcess(
  opts: ObservedClaudeProcessOptions,
): SpawnedProcess {
  const stdio: StdioOptions = ['pipe', 'pipe', 'pipe'];
  let env = opts.spawnOptions.env;
  let tokenDescriptor: number | undefined;
  let tokenVersion: string | null = null;
  if (opts.oauthTokenFile) {
    try {
      tokenDescriptor = openSync(opts.oauthTokenFile, 'r');
      tokenVersion = claudeLongLivedTokenVersionFromStats('descriptor', fstatSync(tokenDescriptor));
      stdio[CLAUDE_OAUTH_TOKEN_DESCRIPTOR] = tokenDescriptor;
      env = { ...env, [CLAUDE_OAUTH_TOKEN_DESCRIPTOR_ENV]: String(CLAUDE_OAUTH_TOKEN_DESCRIPTOR) };
    } catch {
      if (tokenDescriptor !== undefined) {
        try { closeSync(tokenDescriptor); } catch { }
        tokenDescriptor = undefined;
      }
      tokenVersion = null;
    }
  }
  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(
      opts.spawnOptions.command,
      opts.spawnOptions.args,
      {
        cwd: opts.spawnOptions.cwd,
        env,
        signal: opts.spawnOptions.signal,
        stdio,
        windowsHide: true,
      },
    ) as ChildProcessWithoutNullStreams;
  } finally {
    if (tokenDescriptor !== undefined) closeSync(tokenDescriptor);
  }
  opts.onOAuthTokenVersion?.(tokenVersion);
  let disposeRegistration: (() => void) | undefined;
  let disposeDebugFile: (() => void) | undefined;
  if (child.pid != null && child.pid > 0) {
    try {
      const dispose = opts.registerProcess?.(child.pid);
      if (typeof dispose === 'function') disposeRegistration = dispose;
    } catch {
    }
    try { disposeDebugFile = opts.trackDebugFile?.(); } catch { }
  }

  let registrationDisposed = false;
  const disposeOnce = (): void => {
    if (registrationDisposed) return;
    registrationDisposed = true;
    try { disposeRegistration?.(); } catch { }
    try { disposeDebugFile?.(); } catch { }
    disposeDebugFile = undefined;
    disposeRegistration = undefined;
  };
  child.once('exit', (exitCode, signal) => {
    disposeOnce();
    try {
      opts.onExit?.({
        pid: child.pid,
        exitCode,
        signal,
        abortRequested: opts.spawnOptions.signal?.aborted ?? false,
      });
    } catch {
    }
  });
  child.once('error', disposeOnce);
  child.stderr.on('data', (chunk: Buffer) => {
    opts.onStderr?.(chunk.toString('utf8'));
  });
  return child;
}
