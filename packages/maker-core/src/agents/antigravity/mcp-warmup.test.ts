/**
 * 测试价值
 * - 生产入口与可观察结果：`warmMcpServers()`（`AntigravityAgent.startSession` 远程任务在 `session/new`
 *   前调用）。断言 agy 按自己的顺序发出的握手请求立刻从中转拿到答复、不再跨设备往返，工具调用仍在同一
 *   MCP 会话上到达任务所在电脑；做不到时一律退回 agy 直连原地址。
 * - Bug／规则依据：agy 只给 MCP 服务 5 秒建立连接，超时的服务不交给模型（远程任务就没有 cindy_exec）。
 *   2026-12-01 用 agy 1.5.20 实测：握手为 server/discover、initialize、notifications/initialized、
 *   两次 GET、tools/list，串行进行；每次往返延迟 0.7 秒时建会话多出约 5–6 秒。
 * - 现有覆盖缺口：新模块，此前没有任何提前握手。
 * - 最小失败输入：agy 第二次 GET 事件流（插件原实现只预答一次，会再跨一次设备）；带别的凭证的
 *   initialize 拿到缓存答复；agy 用不同 capabilities 握手时预热会话不被关闭。
 * - tier：unit（进程内回环 HTTP，无外部依赖）。实测耗时：本文件单独运行约 1 秒。
 */
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AcpMcpServer } from '../agy-acp/protocol.js';
import { warmMcpServers, type McpWarmup } from './mcp-warmup.js';

const TOKEN = 'Bearer task-secret';
// What agy 1.5.20 sends (captured from a real session on 2026-12-01).
const CLIENT_INFO = { name: 'antigravity-client', version: 'v1.0.0' };
const CAPABILITIES = { elicitation: { form: {}, url: {} }, roots: { listChanged: true } };
const DISCOVER = {
  jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: {
    'io.modelcontextprotocol/clientCapabilities': CAPABILITIES,
    'io.modelcontextprotocol/clientInfo': CLIENT_INFO,
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  } },
};
const INITIALIZE = { jsonrpc: '2.0', id: 2, method: 'initialize', params: { clientInfo: CLIENT_INFO, protocolVersion: '2025-11-25', capabilities: CAPABILITIES } };

interface LogEntry { method?: string; rpc?: unknown; sid?: string; id?: unknown }

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function track(warmup: McpWarmup): McpWarmup {
  cleanups.push(() => warmup.close());
  return warmup;
}

/**
 * A server like the task tunnel. `stateless` answers like `cindy_exec` (application/json, no
 * `mcp-session-id`); otherwise it opens sessions and answers with event streams. `hang` never answers.
 */
async function tunnelServer(options: { stateless?: boolean; hang?: boolean } = {}) {
  const sessions = new Map<string, string>();
  const log: LogEntry[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => { body += chunk.toString('utf8'); });
    req.on('end', () => {
      if (options.hang) return;
      const sid = req.headers['mcp-session-id'] as string | undefined;
      const message = body ? JSON.parse(body) as Record<string, any> : {};
      log.push({ method: req.method, rpc: message.method, sid, id: message.id });
      if (req.headers.authorization !== TOKEN) return void res.writeHead(401).end();
      if (req.method === 'GET') return void res.writeHead(405, { allow: 'POST, DELETE' }).end();
      if (req.method === 'DELETE') {
        if (sid) sessions.delete(sid);
        return void res.writeHead(200).end();
      }
      const answer = (result: unknown, headers: Record<string, string> = {}) => {
        const payload = JSON.stringify({ jsonrpc: '2.0', id: message.id, result });
        if (options.stateless) {
          res.writeHead(200, { 'content-type': 'application/json', ...headers }).end(payload);
        } else {
          res.writeHead(200, { 'content-type': 'text/event-stream', ...headers }).end(`event: message\ndata: ${payload}\n\n`);
        }
      };
      if (message.method === 'server/discover') return void res.writeHead(400).end('Expected initialize request');
      if (message.method === 'initialize') {
        const result = { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'cindy_exec', version: '1' } };
        if (options.stateless) return answer(result);
        const id = crypto.randomUUID();
        sessions.set(id, message.params.clientInfo.name);
        return answer(result, { 'mcp-session-id': id });
      }
      if (!options.stateless && (!sid || !sessions.has(sid))) return void res.writeHead(404).end();
      if (message.id === undefined) return void res.writeHead(202).end();
      if (message.method === 'tools/list') return answer({ tools: [{ name: 'Bash', description: 'Run a command.', inputSchema: { type: 'object' } }] });
      return answer({ content: [{ type: 'text', text: `${message.params.name} ran for ${sid ? sessions.get(sid) : 'stateless'}` }] });
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const stop = () => new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
  cleanups.push(stop);
  server.unref();
  const { port } = server.address() as AddressInfo;
  const entry: AcpMcpServer = { type: 'http', name: 'cindy_exec', url: `http://127.0.0.1:${port}/mcp/cindy_exec`, headers: [{ name: 'Authorization', value: TOKEN }] };
  return { entry, log, sessions, stop };
}

/** One request as agy sends it; the answer as agy reads it. */
async function agyRequest(url: string, options: { method?: string; message?: unknown; sid?: string | null; auth?: string } = {}) {
  const headers: Record<string, string> = { authorization: options.auth ?? TOKEN, ...(options.sid ? { 'mcp-session-id': options.sid } : {}) };
  if (options.message) Object.assign(headers, { accept: 'application/json, text/event-stream', 'content-type': 'application/json' });
  const response = await fetch(url, { method: options.method ?? 'POST', headers, body: options.message ? JSON.stringify(options.message) : undefined });
  const text = await response.text();
  const data = text.split('\n').find(line => line.startsWith('data:'))?.replace(/^data: ?/, '') ?? text;
  let body: any = text;
  try { body = JSON.parse(data); } catch { /* not JSON */ }
  return { status: response.status, sid: response.headers.get('mcp-session-id'), body };
}

/** agy's whole handshake in agy 1.5.20's order; returns the session it ends up on. */
async function agyHandshake(url: string) {
  const discover = await agyRequest(url, { message: DISCOVER });
  const init = await agyRequest(url, { message: INITIALIZE });
  await agyRequest(url, { message: { jsonrpc: '2.0', method: 'notifications/initialized', params: {} }, sid: init.sid });
  const streams = [await agyRequest(url, { method: 'GET' }), await agyRequest(url, { method: 'GET', sid: init.sid })];
  const list = await agyRequest(url, { message: { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} }, sid: init.sid });
  return { discover, init, streams, list };
}

describe('Antigravity MCP warm-up', () => {
  it.each([
    ['a session-based tunnel server', false],
    ['a stateless server like cindy_exec', true],
  ])('answers agy’s whole handshake locally for %s, and its tool calls reach the server', async (_label, stateless) => {
    const { entry, log } = await tunnelServer({ stateless });
    const warmup = track(warmMcpServers([entry]));
    const [given] = await warmup.ready;
    expect(given).toMatchObject({ name: 'cindy_exec', headers: entry.headers });
    expect((given as { url: string }).url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]{32}\/0$/);
    const warmed = log.length;

    const { discover, init, streams, list } = await agyHandshake((given as { url: string }).url);
    expect(discover.status).toBe(400);
    expect(init.body).toMatchObject({ id: 2, result: { protocolVersion: '2025-11-25' } });
    expect(Boolean(init.sid)).toBe(!stateless);
    // agy 1.5.20 opens the event stream twice; both are refused locally.
    expect(streams.map(stream => stream.status)).toEqual([405, 405]);
    expect(list.body).toMatchObject({ id: 3, result: { tools: [{ name: 'Bash' }] } });
    expect(log.length).toBe(warmed);

    const call = await agyRequest((given as { url: string }).url, {
      message: { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'Bash', arguments: { command: 'pwd' } } },
      sid: init.sid,
    });
    expect(call.body).toMatchObject({ id: 4, result: { content: [{ text: `Bash ran for ${stateless ? 'stateless' : 'antigravity-client'}` }] } });
    expect(log.at(-1)).toEqual({ method: 'POST', rpc: 'tools/call', sid: init.sid ?? undefined, id: 4 });

    await warmup.close();
    expect(log.some(item => item.method === 'DELETE')).toBe(false);
  });

  it('leaves requests with another credential or another handshake to the server', async () => {
    const { entry, log, sessions } = await tunnelServer();
    const warmup = track(warmMcpServers([entry]));
    const [given] = await warmup.ready;
    const url = (given as { url: string }).url;
    const warmedSession = [...sessions.keys()][0]!;
    const warmed = log.length;

    const stranger = await agyRequest(url, { message: INITIALIZE, auth: 'Bearer someone-else' });
    expect(stranger.status).toBe(401);
    expect(log.length).toBe(warmed + 1);
    expect(sessions.has(warmedSession)).toBe(true);

    // Another agy version: only its capabilities differ. Its own session is used, the warmed one ended.
    const other = { ...INITIALIZE, params: { ...INITIALIZE.params, capabilities: { roots: { listChanged: true } } } };
    const init = await agyRequest(url, { message: other });
    expect(init.sid).not.toBe(warmedSession);
    const list = await agyRequest(url, { message: { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} }, sid: init.sid });
    expect(list.body).toMatchObject({ id: 3, result: { tools: [{ name: 'Bash' }] } });
    expect(log.at(-1)).toEqual({ method: 'POST', rpc: 'tools/list', sid: init.sid, id: 3 });
    await vi.waitFor(() => expect(sessions.has(warmedSession)).toBe(false));
  });

  it('gives agy a server it cannot warm in time, or one not on this computer, at its own address', async () => {
    const { entry, log, stop } = await tunnelServer({ hang: true });
    const elsewhere: AcpMcpServer = { ...entry, name: 'custom', url: 'https://mcp.example.test/mcp' };
    const stdio: AcpMcpServer = { name: 'local', command: 'node', args: [], env: [] };
    // real-wait: the deadline itself is under test (kept short).
    const warmup = track(warmMcpServers([entry, elsewhere, stdio], { deadlineMs: 150 }));
    expect(await warmup.ready).toEqual([entry, elsewhere, stdio]);
    expect(log.length).toBe(0);
    // The initialize it sent is still open; dropping it lets close() finish at once.
    await stop();
    await warmup.close();
  });

  it('ends the warmed sessions agy never took over when the task stops, and only those', async () => {
    const taken = await tunnelServer();
    const untaken = await tunnelServer();
    const warmup = track(warmMcpServers([taken.entry, { ...untaken.entry, name: 'cindy' }]));
    const [given] = await warmup.ready;
    const init = await agyRequest((given as { url: string }).url, { message: INITIALIZE });
    await warmup.close();
    expect(taken.sessions.has(init.sid!)).toBe(true);
    expect(untaken.sessions.size).toBe(0);
    expect(untaken.log.at(-1)?.method).toBe('DELETE');
  });

  it('answers only its own path on a loopback host', async () => {
    const { entry, log } = await tunnelServer();
    const warmup = track(warmMcpServers([entry]));
    const [given] = await warmup.ready;
    const url = new URL((given as { url: string }).url);
    const send = (pathName: string, host: string) => new Promise<number | undefined>((resolve, reject) => {
      const request = http.request({ host: '127.0.0.1', port: url.port, path: pathName, method: 'POST',
        headers: { host, authorization: TOKEN, 'content-type': 'application/json', accept: 'application/json, text/event-stream' } },
      (response) => { response.resume(); response.on('end', () => resolve(response.statusCode)); });
      request.on('error', reject);
      request.end(JSON.stringify(INITIALIZE));
    });
    const before = log.length;
    expect(await send(url.pathname.replace(/\/[^/]+\/0$/, '/not-the-token/0'), url.host)).toBe(404);
    expect(await send(url.pathname, `evil.example.test:${url.port}`)).toBe(421);
    expect(log.length).toBe(before);
    expect(await send(url.pathname, url.host)).toBe(200);
  });
});

