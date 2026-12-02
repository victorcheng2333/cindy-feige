/**
 * Warm the MCP connections of a task whose files are on another computer.
 *
 * agy gives the MCP servers of a session five seconds to connect ("Failed to preload the session's
 * MCP servers: context deadline exceeded"). A server that is late is not declared to the model: the
 * session starts without Cindy's file and command tools. agy's handshake with one server is a chain
 * of round trips (server/discover, initialize, notifications/initialized, two event-stream GETs,
 * tools/list; captured from agy 1.5.20 on 2026-12-01). In a device-hosted task every round trip
 * crosses the device link to the task computer, so a link at about one second per round trip
 * misses the deadline.
 *
 * So the handshake is done ahead, while agy starts: this module sends each tunnel server the same
 * requests agy will send and keeps the answers. `session/new` (or resume) is sent once that is done
 * (or after WARMUP_DEADLINE_MS). agy then talks to a loopback relay that answers those first
 * requests from the kept answers at once and passes everything else, tools/call included, to the
 * server unchanged on the same MCP session.
 *
 * It only ever falls back to what happens without it. A server that could not be warmed in time
 * is given to agy at its own address. A handshake request that differs from the one sent ahead
 * (another agy version) goes to the server as it is, and from then on so does everything of that
 * server. A kept answer is given only to a request carrying the authorization Cindy gave for that
 * server and asking exactly what was sent ahead; any other request goes to the server, which
 * decides, and leaves the kept answers in place. Only servers on this computer's loopback address
 * are warmed (the task tunnel is one). The relay listens on 127.0.0.1 behind a random path
 * segment, holds no credential of its own (agy sends the headers Cindy gave it) and forwards only
 * to the address Cindy named.
 *
 * Ported from the official Antigravity plugin (makecindy/cindy-official-plugins,
 * `cindy-antigravity-acp/mcp-warmup.js`, Apache-2.0). Difference: agy 1.5.20 opens the event
 * stream twice; every such GET is answered with the kept refusal instead of only the first, so
 * no handshake request crosses the link.
 */
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AcpMcpServer } from '../agy-acp/protocol.js';

/** The longest `session/new` waits for the handshakes. */
export const WARMUP_DEADLINE_MS = 20_000;
/** After the deadline or close(), how long an initialize already sent may still take to name its session. */
const INITIALIZE_GRACE_MS = 3_000;
/** How long one DELETE of a warmed session may take. */
const DELETE_TIMEOUT_MS = 2_000;
/**
 * The longest close() takes: a late initialize, then the DELETE of the session it names. Whatever
 * is still open after that is ended by the task computer when the remote run ends.
 */
export const WARMUP_CLOSE_BUDGET_MS = INITIALIZE_GRACE_MS + DELETE_TIMEOUT_MS + 250;
/** What agy sends (1.5.17 through 1.5.20); a request that does not match is not answered from the warm-up. */
const CLIENT_INFO = Object.freeze({ name: 'antigravity-client', version: 'v1.0.0' });
const CLIENT_CAPABILITIES = Object.freeze({ elicitation: { form: {}, url: {} }, roots: { listChanged: true } });
const INITIALIZE_PROTOCOL = '2025-11-25';
const DISCOVER_PROTOCOL = '2026-07-28';
const META = 'io.modelcontextprotocol/';
const DISCOVER_PARAMS = Object.freeze({
  _meta: {
    [`${META}clientCapabilities`]: CLIENT_CAPABILITIES,
    [`${META}clientInfo`]: CLIENT_INFO,
    [`${META}protocolVersion`]: DISCOVER_PROTOCOL,
  },
});
const INITIALIZE_PARAMS = Object.freeze({ clientInfo: CLIENT_INFO, protocolVersion: INITIALIZE_PROTOCOL, capabilities: CLIENT_CAPABILITIES });
const ACCEPT = 'application/json, text/event-stream';
/** Request headers that describe this hop only. */
const HOP_HEADERS = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive', 'upgrade', 'proxy-connection']);
/** Answers larger than this are not kept (a tools/list of a few hundred KB is the largest expected). */
const MAX_KEPT_BYTES = 8 * 1024 * 1024;
/** Headers that carry a credential: a request may get a kept answer only if each is the same as at warm-up. */
const CREDENTIAL_HEADERS = ['authorization', 'proxy-authorization', 'cookie'] as const;
/** The Host header of a request agy sends to the relay. */
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

type Headers = Record<string, string>;
type HttpMcpServer = Extract<AcpMcpServer, { type: 'http' }>;

interface Kept {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

interface Warm {
  /** Set only when the server named a session for the warm-up's own initialize. */
  sessionId: string | null;
  discover: Kept | null;
  initialize: Kept;
  /** The server's refusal of the event stream, or null when it accepted one. */
  stream: Kept | null;
  tools: Kept;
}

type OneTimeKey = 'discover' | 'initialize' | 'initialized' | 'tools';

interface ServerState {
  server: AcpMcpServer;
  /** The server when it can be warmed: HTTP on this computer's loopback address (the task tunnel). */
  http: HttpMcpServer | null;
  warm: Warm | null;
  /** agy left the warmed session (its own initialize): everything goes to the server. */
  live: boolean;
  pending: Record<OneTimeKey, boolean>;
}

export interface McpWarmup {
  /** The servers to give agy: a warmed server at the relay, any other at its own address. */
  readonly ready: Promise<AcpMcpServer[]>;
  /**
   * Stops the relay and ends every warmed session agy did not take over. Resolves once those
   * DELETEs are answered, or after WARMUP_CLOSE_BUDGET_MS.
   */
  close(): Promise<void>;
}

function sameSecret(a: string | string[] | undefined, b: string): boolean {
  if (typeof a !== 'string') return false;
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/**
 * Whether a request carries exactly the authentication the kept answers were fetched with: every
 * header Cindy gave for the server, and no credential header the warm-up did not send.
 */
function sameAuthentication(headers: http.IncomingHttpHeaders, expected: Headers): boolean {
  for (const [name, value] of Object.entries(expected)) if (!sameSecret(headers[name], value)) return false;
  return CREDENTIAL_HEADERS.every(name => name in expected || headers[name] === undefined);
}

function isLoopback(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'http:' && (hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]');
  } catch {
    return false;
  }
}

/** Only HTTP servers on this computer's loopback address (the task tunnel) are warmed. */
function warmable(server: AcpMcpServer): HttpMcpServer | null {
  return 'type' in server && server.type === 'http' && isLoopback(server.url) ? server : null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Reads a whole answer to keep it; one larger than MAX_KEPT_BYTES ends the request instead. */
function keepAnswer(request: http.ClientRequest, response: http.IncomingMessage, resolve: (kept: Kept) => void, reject: (error: Error) => void): void {
  const chunks: Buffer[] = [];
  let size = 0;
  response.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_KEPT_BYTES) {
      request.destroy(new Error('answer too large to keep'));
      return;
    }
    chunks.push(chunk);
  });
  response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }));
  response.on('error', reject);
}

function exchange(url: string, options: { method?: string; headers?: Headers; body?: string; signal?: AbortSignal }): Promise<Kept> {
  return new Promise((resolve, reject) => {
    const request = http.request(new URL(url), { method: options.method ?? 'POST', headers: options.headers ?? {}, signal: options.signal },
      response => keepAnswer(request, response, resolve, reject));
    request.on('error', reject);
    request.end(options.body);
  });
}

/** Opens the event stream only to learn whether the server turns it down; an accepted stream is closed at once. */
function streamRefusal(url: string, headers: Headers, signal: AbortSignal): Promise<Kept | null> {
  return new Promise((resolve) => {
    const request = http.request(new URL(url), { method: 'GET', headers, signal }, (response) => {
      if ((response.statusCode ?? 0) < 400) {
        request.destroy();
        resolve(null);
        return;
      }
      keepAnswer(request, response, resolve, () => resolve(null));
    });
    request.on('error', () => resolve(null));
    request.end();
  });
}

function serverHeaders(server: HttpMcpServer): Headers {
  const out: Headers = {};
  for (const header of server.headers ?? []) {
    if (typeof header.name === 'string' && typeof header.value === 'string') out[header.name.toLowerCase()] = header.value;
  }
  return out;
}

interface SseEvent {
  fields: string[];
  data: string | null;
}

/** The events of an event-stream body; data lines of one event are joined with newlines. */
function parseEvents(text: string): SseEvent[] {
  return text.split(/\r?\n\r?\n/).filter(block => block.trim()).map((block) => {
    const fields: string[] = [];
    const data: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('data:')) data.push(line.slice(line.startsWith('data: ') ? 6 : 5));
      else fields.push(line);
    }
    return { fields, data: data.length ? data.join('\n') : null };
  });
}

function serializeEvents(events: SseEvent[]): string {
  return events.map(({ fields, data }) =>
    `${[...fields, ...(data === null ? [] : data.split('\n').map(line => `data: ${line}`))].join('\n')}\n\n`).join('');
}

function contentType(kept: Kept): string {
  return String(kept.headers['content-type'] ?? '');
}

/** The JSON-RPC messages of an answer body (JSON, or the data of each event of an event stream). */
function answerMessages(kept: Kept): unknown[] {
  const type = contentType(kept);
  const text = kept.body.toString('utf8');
  if (type.includes('text/event-stream')) return parseEvents(text).map(event => (event.data === null ? undefined : parseJson(event.data)));
  if (type.includes('application/json')) return [parseJson(text)];
  return [];
}

const isResponse = (message: unknown): message is Record<string, unknown> =>
  isObject(message) && 'id' in message && !('method' in message);

/** The answer with the JSON-RPC id of the request it now answers (JSON or event-stream bodies). */
function withId(kept: Kept, id: unknown): Buffer {
  const type = contentType(kept);
  const text = kept.body.toString('utf8');
  if (type.includes('application/json')) {
    const message = parseJson(text);
    return isObject(message) && 'id' in message ? Buffer.from(JSON.stringify({ ...message, id })) : kept.body;
  }
  if (type.includes('text/event-stream')) {
    return Buffer.from(serializeEvents(parseEvents(text).map((event) => {
      const message = event.data === null ? undefined : parseJson(event.data);
      return isResponse(message) ? { ...event, data: JSON.stringify({ ...message, id }) } : event;
    })));
  }
  return kept.body;
}

/**
 * The result of an initialize answer that is unmistakably a success for the request `id`: exactly
 * one JSON-RPC 2.0 response with that id, no error, and a complete MCP InitializeResult.
 */
function successfulInitialize(answer: Kept, id: string): Record<string, unknown> | null {
  if (answer.status !== 200) return null;
  const responses = answerMessages(answer).filter(message => isResponse(message) && message.id === id) as Record<string, unknown>[];
  if (responses.length !== 1) return null;
  const response = responses[0]!;
  if (response.jsonrpc !== '2.0' || 'error' in response) return null;
  const result = response.result;
  const info = isObject(result) ? result.serverInfo : undefined;
  const complete = isObject(result) && typeof result.protocolVersion === 'string' && result.protocolVersion !== ''
    && isObject(result.capabilities) && isObject(info) && typeof info.name === 'string' && typeof info.version === 'string';
  return complete ? result : null;
}

/** JSON with object keys in a fixed order, so equal values compare equal. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value) ?? 'undefined';
}

function sameParams(params: unknown, sent: unknown): boolean {
  return canonical(params) === canonical(sent);
}

/** Ends a warmed MCP session nobody will use; `closing` holds the DELETEs still on their way. */
function closeWarmSession(server: HttpMcpServer, warm: { sessionId: string | null } | null, closing: Set<Promise<void>>): Promise<void> {
  if (!warm?.sessionId) return Promise.resolve();
  const done: Promise<void> = exchange(server.url, {
    method: 'DELETE',
    headers: { ...serverHeaders(server), 'mcp-session-id': warm.sessionId },
    signal: AbortSignal.timeout(DELETE_TIMEOUT_MS),
  }).then(() => {}, () => {}).finally(() => { closing.delete(done); });
  closing.add(done);
  return done;
}

/**
 * Sends one server the handshake agy will send. Resolves with the kept answers, or null when the
 * server cannot be warmed. A session the server opened for a handshake that did not finish is ended.
 */
async function warmServer(server: HttpMcpServer, signal: AbortSignal, closing: Set<Promise<void>>, initializeSignal: AbortSignal): Promise<Warm | null> {
  const auth = serverHeaders(server);
  let sessionId: string | null = null;
  const post = (message: unknown, extra: Headers = {}) => exchange(server.url, {
    headers: { ...auth, accept: ACCEPT, 'content-type': 'application/json', ...extra },
    body: JSON.stringify(message),
    signal,
  });
  const handshake = async (): Promise<Warm | null> => {
    const discover = post({ jsonrpc: '2.0', id: 'cindy-warm-discover', method: 'server/discover', params: DISCOVER_PARAMS },
      { 'mcp-method': 'server/discover', 'mcp-protocol-version': DISCOVER_PROTOCOL }).catch(() => null);
    // Not cut off by the deadline or close(): the server may already have created the session, and
    // only its answer names it. It is ended below once known.
    const initialize = await exchange(server.url, {
      headers: { ...auth, accept: ACCEPT, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 'cindy-warm-initialize', method: 'initialize', params: INITIALIZE_PARAMS }),
      signal: initializeSignal,
    });
    const accepted = successfulInitialize(initialize, 'cindy-warm-initialize');
    const created = initialize.headers['mcp-session-id'];
    // A stateless Streamable HTTP server (such as `cindy_exec` behind the tunnel) omits the header.
    const hasSession = typeof created === 'string' && created !== '';
    if (!accepted || (!hasSession && created !== undefined)) return null;
    sessionId = hasSession ? created : null;
    if (signal.aborted) return null;
    const protocol = String(accepted.protocolVersion);
    const session: Headers = { ...auth, ...(sessionId ? { 'mcp-session-id': sessionId } : {}), 'mcp-protocol-version': protocol };
    const initialized = await post({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }, session);
    if (initialized.status < 200 || initialized.status >= 300) return null;
    const [stream, tools] = await Promise.all([
      streamRefusal(server.url, { ...session, accept: 'text/event-stream' }, signal),
      post({ jsonrpc: '2.0', id: 'cindy-warm-tools', method: 'tools/list', params: {} }, session),
    ]);
    const listed = answerMessages(tools).find(isResponse);
    if (tools.status !== 200 || !isObject(listed) || !isObject(listed.result) || !Array.isArray(listed.result.tools)) return null;
    return { sessionId, discover: await discover, initialize, stream, tools };
  };
  const warm = await handshake().catch(() => null);
  if (!warm && sessionId) void closeWarmSession(server, { sessionId }, closing);
  return warm;
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function reply(res: http.ServerResponse, kept: Kept, body: Buffer): void {
  const headers: Record<string, string | string[]> = {};
  for (const name of ['content-type', 'mcp-session-id', 'mcp-protocol-version', 'allow']) {
    const value = kept.headers[name];
    if (value !== undefined) headers[name] = value;
  }
  res.writeHead(kept.status, headers);
  res.end(body);
}

/** Passes one request to the server as it is and streams the answer back. */
function forward(req: http.IncomingMessage, res: http.ServerResponse, server: HttpMcpServer, body: Buffer): void {
  const headers: http.OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(req.headers)) if (!HOP_HEADERS.has(name) && value !== undefined) headers[name] = value;
  if (body.length) headers['content-length'] = String(body.length);
  const upstream = http.request(new URL(server.url), { method: req.method, headers }, (answer) => {
    const out: http.OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(answer.headers)) if (!HOP_HEADERS.has(name) && value !== undefined) out[name] = value;
    res.writeHead(answer.statusCode ?? 502, out);
    // An event stream may stay quiet for a while; agy must see it open as soon as the server does.
    res.flushHeaders();
    answer.pipe(res);
    answer.on('error', () => res.destroy());
    answer.on('close', () => {
      if (!answer.complete) res.destroy();
    });
  });
  upstream.on('error', () => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(502);
    res.end();
  });
  // agy gave up on the request (a cancelled tool call): the server hears it the same way.
  res.on('close', () => {
    if (!res.writableFinished) upstream.destroy();
  });
  upstream.end(body);
}

/**
 * Starts warming `servers` (the HTTP MCP entries of a device-hosted session). `ready` resolves with
 * the entries to give agy; `close` stops the relay. Call `close` when the agy process is gone.
 */
export function warmMcpServers(
  servers: readonly AcpMcpServer[],
  options: { deadlineMs?: number; log?: (text: string) => void } = {},
): McpWarmup {
  const deadlineMs = options.deadlineMs ?? WARMUP_DEADLINE_MS;
  const log = options.log ?? (() => {});
  const token = crypto.randomBytes(24).toString('base64url');
  const abort = new AbortController();
  const initializeAbort = new AbortController();
  const stopInitializeLater = () => setTimeout(() => initializeAbort.abort(), INITIALIZE_GRACE_MS).unref();
  const states: ServerState[] = servers.map(server => ({
    server, http: warmable(server), warm: null, live: false,
    pending: { discover: true, initialize: true, initialized: true, tools: true },
  }));
  let closed = false;
  let warming: Promise<unknown> = Promise.resolve();
  const closing = new Set<Promise<void>>();

  /** The kept answer for agy's request, or null to pass it on. */
  const keptAnswer = (state: ServerState, req: http.IncomingMessage, body: Buffer): { kept: Kept; body: Buffer } | null => {
    const warm = state.warm!;
    const { pending } = state;
    const server = state.http!;
    if (!sameAuthentication(req.headers, serverHeaders(server))) return null;
    const requestSession = req.headers['mcp-session-id'];
    const sameSession = warm.sessionId !== null ? requestSession === warm.sessionId : requestSession === undefined;
    const message = req.method === 'POST' ? parseJson(body.toString('utf8')) : undefined;
    const method = isObject(message) ? message.method : undefined;
    const params = isObject(message) ? message.params : undefined;
    // The event stream is refused by the server every time (the tunnel answers requests, not
    // streams); agy opens it twice, with or without its session id.
    if (req.method === 'GET') {
      return warm.stream && (sameSession || !requestSession) ? { kept: warm.stream, body: warm.stream.body } : null;
    }
    let key: OneTimeKey | null = null;
    if (method === 'server/discover' && !requestSession && pending.discover && warm.discover && sameParams(params, DISCOVER_PARAMS)) key = 'discover';
    else if (method === 'initialize' && pending.initialize && !requestSession && sameParams(params, INITIALIZE_PARAMS)) key = 'initialize';
    else if (method === 'notifications/initialized' && sameSession && pending.initialized && sameParams(params ?? {}, {})) key = 'initialized';
    // Only the first page, asked for as it was sent ahead.
    else if (method === 'tools/list' && sameSession && pending.tools && sameParams(params ?? {}, {})) key = 'tools';
    if (key === 'initialized') {
      pending.initialized = false;
      return { kept: { status: 202, headers: {}, body: Buffer.alloc(0) }, body: Buffer.alloc(0) };
    }
    if (!key) {
      // agy opened an MCP session of its own (another agy version): the warmed one is not used.
      if (method === 'initialize') {
        if (pending.initialize) void closeWarmSession(server, warm, closing);
        state.live = true;
      }
      return null;
    }
    pending[key] = false;
    const kept = key === 'discover' ? warm.discover! : warm[key];
    return { kept, body: withId(kept, (message as Record<string, unknown>).id) };
  };

  const relay = http.createServer((req, res) => {
    void (async () => {
      // Only agy on this computer talks to the relay: a request naming another host is turned down.
      if (!LOOPBACK_HOST.test(String(req.headers.host ?? ''))) {
        res.writeHead(421);
        res.end();
        return;
      }
      const match = /^\/([A-Za-z0-9_-]+)\/(\d+)$/.exec(req.url ?? '');
      const state = match && sameSecret(match[1], token) ? states[Number(match[2])] : undefined;
      if (!state?.warm || !state.http) {
        res.writeHead(404);
        res.end();
        return;
      }
      const body = await readBody(req);
      const answer = state.live ? null : keptAnswer(state, req, body);
      if (answer) reply(res, answer.kept, answer.body);
      else forward(req, res, state.http, body);
    })().catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });

  const ready = new Promise<AcpMcpServer[]>((resolve) => {
    if (!states.some(state => state.http)) {
      resolve([...servers]);
      return;
    }
    relay.on('error', (error) => {
      log(`MCP warm-up is not available (${error.message}); the servers are given to Agy as they are.`);
      resolve([...servers]);
    });
    relay.listen(0, '127.0.0.1', () => {
      if (closed) {
        relay.close();
        resolve([...servers]);
        return;
      }
      const { port } = relay.address() as AddressInfo;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const warmed = states.filter(state => state.warm).length;
        if (warmed < states.length) log(`MCP warm-up finished for ${warmed} of ${states.length} servers; the others connect directly.`);
        if (warmed === 0 && relay.listening) relay.close();
        resolve(states.map((state, index) => (state.warm && state.http ? { ...state.http, url: `http://127.0.0.1:${port}/${token}/${index}` } : state.server)));
      };
      const timer = setTimeout(() => {
        abort.abort();
        stopInitializeLater();
        finish();
      }, deadlineMs);
      warming = Promise.all(states.map(state => (state.http ? warmServer(state.http, abort.signal, closing, initializeAbort.signal) : Promise.resolve(null)).then((warm) => {
        if (!warm || !state.http) return;
        // A late warm-up after the deadline is not used: the server was already given at its own address.
        if (abort.signal.aborted || closed) void closeWarmSession(state.http, warm, closing);
        else state.warm = warm;
      }, () => {})));
      void warming.then(finish);
    });
  });

  return {
    ready,
    close() {
      if (!closed) stopInitializeLater();
      closed = true;
      abort.abort();
      if (relay.listening) relay.close();
      for (const state of states) {
        if (state.warm && state.http && state.pending.initialize && !state.live) {
          state.live = true;
          void closeWarmSession(state.http, state.warm, closing);
        }
      }
      const reclaimed = warming.then(() => Promise.all([...closing])).then(() => {});
      return Promise.race([reclaimed, new Promise<void>(resolve => setTimeout(resolve, WARMUP_CLOSE_BUDGET_MS).unref())]);
    },
  };
}
