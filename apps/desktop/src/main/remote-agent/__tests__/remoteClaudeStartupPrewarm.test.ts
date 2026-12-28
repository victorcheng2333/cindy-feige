import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { parseRemoteAgentCaps, type RemoteAgentCaps } from '@cindy/device-link';
import type { AgentSessionHandle } from '@cindy/maker-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RemoteConnectionPool } from '../controller/connectionPool';
import { startRemoteAgentSession } from '../controller/startRemote';
import { HostPersonalFileCache, PERSONAL_FILE_CACHE_DIR, sha256Hex } from '../host/personalFileCache';
import { createRemoteAgentHost, type HostedStartInput } from '../host/runHost';
import { createMcpPrewarmReplay } from '../mcpStartupPrewarm';

const tmpDirs: string[] = [];

async function makeTmpDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tmpDirs.length) {
    const dir = tmpDirs.pop()!;
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

function idleHandle(input: HostedStartInput): AgentSessionHandle {
  let finishEvents!: () => void;
  const closed = new Promise<void>((resolve) => { finishEvents = resolve; });
  return {
    id: `native-${input.hostSessionId.slice(0, 8)}`,
    agentKind: input.kind,
    model: input.options.model,
    capabilities: { canChangeModel: false, canChangePermissionMode: false, canInterrupt: true },
    async send() {},
    async abort() {},
    async close() { finishEvents(); },
    async *events() { await closed; },
    setInteractionResolver() {},
  } as unknown as AgentSessionHandle;
}

describe('remote claude M1 startup prewarm and per-computer personal file cache', () => {
  it('parses claudeMcpPrewarm and personalFileCache caps safely', () => {
    const validSha = 'a'.repeat(64);
    const base = {
      version: 1,
      agents: [{ kind: 'claude-code', available: true }],
      maxRuns: 4,
      uploadChunkBytes: 65536,
      maxPayloadBytes: 1024 * 1024,
    };
    const parsed = parseRemoteAgentCaps({
      ...base,
      claudeMcpPrewarm: true,
      personalFileCache: { digests: [validSha, validSha, 'not-a-sha', 123] },
    });
    expect(parsed.claudeMcpPrewarm).toBe(true);
    expect(parsed.personalFileCache).toEqual({ digests: [validSha] });

    const legacy = parseRemoteAgentCaps(base);
    expect(legacy.claudeMcpPrewarm).toBeUndefined();
    expect(legacy.personalFileCache).toBeUndefined();
  });

  it('replays claude-code MCP startup handshakes once per server even after startupComplete and passes tools/call through', () => {
    let now = 1_000;
    const replay = createMcpPrewarmReplay({
      cindy_exec: {
        clientName: 'cindy-remote-agent',
        anyClientExcept: 'antigravity',
        sessionId: 'sess-1',
        protocolVersion: '2025-06-18',
        supportedVersions: ['2025-06-18'],
        initialize: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'cindy_exec', version: '1.0.0' } },
        tools: { tools: [{ name: 'Read', description: 'read', inputSchema: { type: 'object' } }] },
        discover: { status: 200, rpcError: { code: -32601, message: 'Method not found' } },
      },
    }, { mode: 'per-server-once', ttlMs: 30_000, now: () => now });

    const post = (body: Record<string, unknown>, sessionId?: string) => ({
      method: 'POST',
      path: '/mcp/cindy_exec',
      headers: [
        ['content-type', 'application/json'],
        ['accept', 'application/json'],
        ...(sessionId ? [['mcp-session-id', sessionId] as [string, string]] : []),
      ] as Array<[string, string]>,
      body: Buffer.from(JSON.stringify(body)),
    });

    expect(replay(post({ jsonrpc: '2.0', id: 'd1', method: 'server/discover', params: {} }), false)?.status).toBe(200);
    expect(replay(post({ jsonrpc: '2.0', id: 'd2', method: 'server/discover', params: {} }), false)).toBeNull();

    const initReply = replay(post({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', clientInfo: { name: 'claude-code', version: '2.1.352' } },
    }), false);
    expect(initReply?.status).toBe(200);

    expect(replay(post({ jsonrpc: '2.0', method: 'notifications/initialized' }, 'sess-1'), false)?.status).toBe(202);
    expect(replay({ method: 'GET', path: '/mcp/cindy_exec', headers: [['mcp-session-id', 'sess-1']] }, false)?.status).toBe(405);

    const listReply = replay(post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, 'sess-1'), false);
    expect(listReply?.status).toBe(200);

    expect(replay(post({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} }, 'sess-1'), false)).toBeNull();
    expect(replay(post({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'Read', arguments: {} } }, 'sess-1'), false)).toBeNull();

    now += 40_000;
    expect(replay({ method: 'GET', path: '/mcp/cindy_exec', headers: [['mcp-session-id', 'sess-1']] }, false)).toBeNull();
  });

  it('isolates personal file caches strictly per controller computer and never mixes different computers or deleted skills', async () => {
    const runsRoot = await makeTmpDir('cindy-m1-host-');
    const workA = await makeTmpDir('cindy-m1-workA-');
    const workB = await makeTmpDir('cindy-m1-workB-');
    const startedInputs: HostedStartInput[] = [];
    const host = createRemoteAgentHost({
      checkHostedReserve: async () => 'ok',
      isAgentAvailable: (kind) => kind === 'claude-code',
      startHosted: async (input) => {
        startedInputs.push(input);
        return idleHandle(input);
      },
      isControllerAuthorized: () => true,
      controllerTrust: () => 'owner',
      captureOwner: () => 'owner-1',
      isOwnerCurrent: () => true,
      runsRoot,
    });

    const invokeAs = (controllerId: string, onRequest?: (req: Record<string, unknown>) => void) =>
      async (args: unknown[]) => {
        const req = JSON.parse(JSON.stringify(args[0])) as Record<string, unknown>;
        onRequest?.(req);
        return JSON.parse(JSON.stringify(await host.handle(controllerId, req as never) ?? null));
      };

    const skillA1 = Buffer.from('# Skill from Computer A v1\n', 'utf8').toString('base64');
    const skillA2 = Buffer.from('# Skill A extra\n', 'utf8').toString('base64');
    const skillB1 = Buffer.from('# Skill from Computer B different content\n', 'utf8').toString('base64');

    const seenOpensA: Array<{ files: number; cachedFiles: number }> = [];
    let capsCallsA = 0;
    const poolA = new RemoteConnectionPool({});

    const startA = async (files: Array<{ path: string; data: string }>) =>
      startRemoteAgentSession('claude-code', {
        sessionId: randomUUID(),
        workingDir: workA,
        model: 'claude-sonnet-4-5',
        permissionMode: 'default',
      }, {
        invoke: invokeAs('computer-A', (req) => {
          if (req.op === 'caps') capsCallsA += 1;
          if (req.op === 'open' && req.payload && typeof req.payload === 'object' && 'json' in req.payload) {
            const p = (req.payload as { json: { personal: { files: unknown[]; cachedFiles?: unknown[] } } }).json;
            seenOpensA.push({ files: p.personal.files.length, cachedFiles: p.personal.cachedFiles?.length ?? 0 });
          }
        }),
        pool: poolA,
        rgPath: 'rg',
        prepareMcp: async () => ({ servers: new Map(), dispose() {} }),
        collectProjectFiles: async () => [],
        collectPersonal: async () => ({ personal: { files }, roots: [] }),
        isGitRepo: async () => false,
        newId: randomUUID,
      });

    const hA1 = await startA([
      { path: '.claude/skills/foo/SKILL.md', data: skillA1 },
      { path: '.claude/skills/bar/SKILL.md', data: skillA2 },
    ]);
    expect(capsCallsA).toBe(1);
    expect(seenOpensA[0]).toEqual({ files: 2, cachedFiles: 0 });
    expect(await fsp.readFile(path.join(startedInputs[0].shadowDir, '.claude/skills/foo/SKILL.md'), 'utf8'))
      .toBe('# Skill from Computer A v1\n');
    await hA1.close({ reason: 'navigation' });

    const hA2 = await startA([
      { path: '.claude/skills/foo/SKILL.md', data: skillA1 },
    ]);
    expect(capsCallsA).toBe(1);
    expect(seenOpensA[1]).toEqual({ files: 0, cachedFiles: 1 });
    expect(await fsp.readFile(path.join(startedInputs[1].shadowDir, '.claude/skills/foo/SKILL.md'), 'utf8'))
      .toBe('# Skill from Computer A v1\n');
    await expect(fsp.access(path.join(startedInputs[1].shadowDir, '.claude/skills/bar/SKILL.md'))).rejects.toThrow();
    await hA2.close({ reason: 'navigation' });

    const capsForB = await host.handle('computer-B', { op: 'caps' }) as RemoteAgentCaps;
    expect(capsForB.personalFileCache).toEqual({ digests: [] });

    const seenOpensB: Array<{ files: number; cachedFiles: number }> = [];
    const hB1 = await startRemoteAgentSession('claude-code', {
      sessionId: randomUUID(),
      workingDir: workB,
      model: 'claude-sonnet-4-5',
      permissionMode: 'default',
    }, {
      invoke: invokeAs('computer-B', (req) => {
        if (req.op === 'open' && req.payload && typeof req.payload === 'object' && 'json' in req.payload) {
          const p = (req.payload as { json: { personal: { files: unknown[]; cachedFiles?: unknown[] } } }).json;
          seenOpensB.push({ files: p.personal.files.length, cachedFiles: p.personal.cachedFiles?.length ?? 0 });
        }
      }),
      rgPath: 'rg',
      prepareMcp: async () => ({ servers: new Map(), dispose() {} }),
      collectProjectFiles: async () => [],
      collectPersonal: async () => ({
        personal: { files: [{ path: '.claude/skills/foo/SKILL.md', data: skillB1 }] },
        roots: [],
      }),
      isGitRepo: async () => false,
      newId: randomUUID,
    });
    expect(seenOpensB[0]).toEqual({ files: 1, cachedFiles: 0 });
    expect(await fsp.readFile(path.join(startedInputs[2].shadowDir, '.claude/skills/foo/SKILL.md'), 'utf8'))
      .toBe('# Skill from Computer B different content\n');
    await hB1.close({ reason: 'navigation' });

    host.dispose();
  });

  it('recovers transparently when Host personal cache is evicted between caps and open', async () => {
    const runsRoot = await makeTmpDir('cindy-m1-miss-host-');
    const work = await makeTmpDir('cindy-m1-miss-work-');
    const startedInputs: HostedStartInput[] = [];
    const host = createRemoteAgentHost({
      checkHostedReserve: async () => 'ok',
      isAgentAvailable: (kind) => kind === 'claude-code',
      startHosted: async (input) => {
        startedInputs.push(input);
        return idleHandle(input);
      },
      isControllerAuthorized: () => true,
      controllerTrust: () => 'owner',
      captureOwner: () => 'owner-1',
      isOwnerCurrent: () => true,
      runsRoot,
    });

    const invoke = async (args: unknown[]) =>
      JSON.parse(JSON.stringify(await host.handle('computer-A', JSON.parse(JSON.stringify(args[0])) as never) ?? null));

    const skillData = Buffer.from('# Cache eviction test\n', 'utf8').toString('base64');
    const pool = new RemoteConnectionPool({});
    const startOnce = () => startRemoteAgentSession('claude-code', {
      sessionId: randomUUID(),
      workingDir: work,
      model: 'claude-sonnet-4-5',
      permissionMode: 'default',
    }, {
      invoke,
      pool,
      rgPath: 'rg',
      prepareMcp: async () => ({ servers: new Map(), dispose() {} }),
      collectProjectFiles: async () => [],
      collectPersonal: async () => ({
        personal: { files: [{ path: '.claude/skills/recover/SKILL.md', data: skillData }] },
        roots: [],
      }),
      isGitRepo: async () => false,
      newId: randomUUID,
    });

    const first = await startOnce();
    await first.close({ reason: 'navigation' });

    await fsp.rm(path.join(runsRoot, PERSONAL_FILE_CACHE_DIR), { recursive: true, force: true });

    const second = await startOnce();
    expect(await fsp.readFile(path.join(startedInputs[1].shadowDir, '.claude/skills/recover/SKILL.md'), 'utf8'))
      .toBe('# Cache eviction test\n');
    await second.close({ reason: 'navigation' });
    host.dispose();
  });

  it('prewarms claude-code cindy_exec MCP handshake on controller and replays locally on host with zero reverse calls', async () => {
    const runsRoot = await makeTmpDir('cindy-m1-mcp-host-');
    const work = await makeTmpDir('cindy-m1-mcp-work-');
    let startedInput: HostedStartInput | null = null;
    const host = createRemoteAgentHost({
      checkHostedReserve: async () => 'ok',
      isAgentAvailable: (kind) => kind === 'claude-code',
      startHosted: async (input) => {
        startedInput = input;
        return idleHandle(input);
      },
      isControllerAuthorized: () => true,
      controllerTrust: () => 'owner',
      captureOwner: () => 'owner-1',
      isOwnerCurrent: () => true,
      runsRoot,
    });

    let reverseExecHttpCount = 0;
    const invoke = async (args: unknown[]) => {
      const req = JSON.parse(JSON.stringify(args[0])) as { op?: string };
      const res = JSON.parse(JSON.stringify(await host.handle('computer-A', req as never) ?? null));
      if (req.op === 'poll' && res?.runs) {
        for (const r of res.runs as Array<{ data?: string }>) {
          for (const line of Buffer.from(r.data ?? '', 'base64').toString('utf8').split('\n').filter(Boolean)) {
            const item = JSON.parse(line) as { t?: string; request?: { type?: string; path?: string } };
            if (item.t === 'request' && item.request?.type === 'http' && item.request.path === '/mcp/cindy_exec') {
              reverseExecHttpCount += 1;
            }
          }
        }
      }
      return res;
    };

    const handle = await startRemoteAgentSession('claude-code', {
      sessionId: randomUUID(),
      workingDir: work,
      model: 'claude-sonnet-4-5',
      permissionMode: 'default',
    }, {
      invoke,
      rgPath: 'rg',
      prepareMcp: async () => ({ servers: new Map(), dispose() {} }),
      collectProjectFiles: async () => [],
      isGitRepo: async () => false,
      newId: randomUUID,
    });

    expect(startedInput).not.toBeNull();
    const { url, token } = startedInput!.tunnel;
    const postExec = (body: Record<string, unknown>) =>
      fetch(`${url}/mcp/cindy_exec`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(body),
      });

    const initRes = await postExec({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', clientInfo: { name: 'claude-code', version: '2.1.352' } },
    });
    expect(initRes.status).toBe(200);
    const notifRes = await postExec({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(notifRes.status).toBe(202);
    const listRes = await postExec({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json() as { result?: { tools?: Array<{ name: string }> } };
    expect(listJson.result?.tools?.some((tool) => tool.name === 'Read')).toBe(true);
    expect(reverseExecHttpCount).toBe(0);

    await handle.close({ reason: 'navigation' });
    host.dispose();
  });

  it('does not advertise or allow personalFileCache or claudeMcpPrewarm for guest controllers', async () => {
    const runsRoot = await makeTmpDir('cindy-m1-guest-host-');
    const host = createRemoteAgentHost({
      checkHostedReserve: async () => 'ok',
      isAgentAvailable: (kind) => kind === 'claude-code',
      startHosted: async (input) => idleHandle(input),
      isControllerAuthorized: () => true,
      controllerTrust: () => 'guest',
      captureOwner: () => 'owner-1',
      isOwnerCurrent: () => true,
      runsRoot,
    });
    const guestCaps = await host.handle('guest-peer', { op: 'caps' }) as RemoteAgentCaps;
    expect(guestCaps.claudeMcpPrewarm).toBeUndefined();
    expect(guestCaps.personalFileCache).toBeUndefined();
    host.dispose();
  });

  it('keeps legacy host compatibility when caps omit claudeMcpPrewarm and personalFileCache', async () => {
    const runsRoot = await makeTmpDir('cindy-m1-legacy-host-');
    const work = await makeTmpDir('cindy-m1-legacy-work-');
    const host = createRemoteAgentHost({
      checkHostedReserve: async () => 'ok',
      isAgentAvailable: (kind) => kind === 'claude-code',
      startHosted: async (input) => idleHandle(input),
      isControllerAuthorized: () => true,
      controllerTrust: () => 'owner',
      captureOwner: () => 'owner-1',
      isOwnerCurrent: () => true,
      runsRoot,
    });

    let capturedOpen: Record<string, unknown> | null = null;
    const invoke = async (args: unknown[]) => {
      const req = JSON.parse(JSON.stringify(args[0])) as { op?: string; payload?: { json?: Record<string, unknown> } };
      if (req.op === 'open' && req.payload?.json) capturedOpen = req.payload.json;
      const res = JSON.parse(JSON.stringify(await host.handle('computer-A', req as never) ?? null));
      if (req.op === 'caps' && res && typeof res === 'object') {
        delete res.claudeMcpPrewarm;
        delete res.personalFileCache;
      }
      return res;
    };

    const handle = await startRemoteAgentSession('claude-code', {
      sessionId: randomUUID(),
      workingDir: work,
      model: 'claude-sonnet-4-5',
      permissionMode: 'default',
    }, {
      invoke,
      rgPath: 'rg',
      prepareMcp: async () => ({ servers: new Map(), dispose() {} }),
      collectProjectFiles: async () => [],
      collectPersonal: async () => ({
        personal: { files: [{ path: '.claude/skills/legacy/SKILL.md', data: Buffer.from('legacy').toString('base64') }] },
        roots: [],
      }),
      isGitRepo: async () => false,
      newId: randomUUID,
    });

    expect(capturedOpen).not.toBeNull();
    expect(capturedOpen).not.toHaveProperty('mcpPrewarm');
    expect((capturedOpen!.personal as { files: unknown[]; cachedFiles?: unknown[] }).files).toHaveLength(1);
    expect((capturedOpen!.personal as { cachedFiles?: unknown[] }).cachedFiles).toBeUndefined();
    await handle.close({ reason: 'navigation' });
    host.dispose();
  });

  it('enforces max entries and verifies integrity in HostPersonalFileCache', async () => {
    const runsRoot = await makeTmpDir('cindy-m1-cache-unit-');
    const cache = new HostPersonalFileCache(runsRoot, 2, 1024 * 1024);
    const b1 = Buffer.from('content-1');
    const b2 = Buffer.from('content-2');
    const b3 = Buffer.from('content-3');
    await cache.putMany('ctrl-a', [b1, b2]);
    const dir = path.join(runsRoot, PERSONAL_FILE_CACHE_DIR, 'ctrl-a');
    await fsp.utimes(path.join(dir, sha256Hex(b1)), new Date(1_000), new Date(1_000));
    await fsp.utimes(path.join(dir, sha256Hex(b2)), new Date(2_000), new Date(2_000));
    await cache.putMany('ctrl-a', [b3]);
    const digests = await cache.listDigests('ctrl-a');
    expect(digests).toHaveLength(2);
    expect(digests).not.toContain(sha256Hex(b1));
    expect(digests).toContain(sha256Hex(b2));
    expect(digests).toContain(sha256Hex(b3));

    const target = path.join(dir, sha256Hex(b2));
    await fsp.writeFile(target, Buffer.from('corrupted'));
    expect(await cache.read('ctrl-a', sha256Hex(b2))).toBeNull();
    expect(await cache.read('ctrl-b', sha256Hex(b3))).toBeNull();
  });
});
