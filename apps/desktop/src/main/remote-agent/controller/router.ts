import { ATTACHMENT_PRESERVATION_PATH, type createAttachmentPreservationReceiver } from '../attachmentPreservation.js';
import { fileURLToPath } from 'node:url';
import type { RemoteAgentReply } from '@cindy/device-link';
import { resolveProjectQueryToolInput } from '@cindy/maker-core';

import { CINDY_EXEC_MCP_SERVER, handleExecMcpRequest } from '../executor/ccMcp';
import { ExecutorRequestError, type RemoteExecutor } from '../executor/executor';
import { pathTextContext } from '../executor/workspace';
import { FORWARD_RESPONSE_HEADERS } from './execServerHttpRequest';
import { mapJsonStrings, rewriteJson } from './jsonText';
import { mapMcpToolCall } from './mcpArguments';

export interface LocalMcpTarget {
  url: string;
  headers: Record<string, string>;
  localBridge?: true;
}

export interface ReverseHttpRouterDeps {
  attachments?: Pick<ReturnType<typeof createAttachmentPreservationReceiver>, 'handle'>;
  hostToolsOnly?: boolean;
  approve?<T>(name: string, input: Record<string, unknown>, execute: (approved: Record<string, unknown>) => Promise<T>, signal?: AbortSignal, serverName?: string): Promise<T>;
  executor: RemoteExecutor;
  mcpTarget(name: string): LocalMcpTarget | undefined;
  customMcpServerNames?: ReadonlySet<string>;
  fetch?: typeof fetch;
}

const FORWARD_REQUEST_HEADERS = new Set(['content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id']);

function json(status: number, value: unknown): Extract<RemoteAgentReply, { type: 'http' }> {
  return {
    type: 'http',
    status,
    headers: [['content-type', 'application/json']],
    body: Buffer.from(JSON.stringify(value)).toString('base64'),
  };
}

function errorStatus(code: string): number {
  switch (code) {
    case 'INVALID':
      return 400;
    case 'EACCES':
    case 'EPERM':
      return 403;
    case 'ENOENT':
    case 'ENOTDIR':
      return 404;
    case 'UNSUPPORTED':
      return 501;
    case 'CLOSED':
      return 410;
    default:
      return 500;
  }
}

export { mapRemoteMcpArguments } from './mcpArguments';

export function createReverseHttpRouter(deps: ReverseHttpRouterDeps) {
  const doFetch = deps.fetch ?? fetch;
  const workspace = deps.executor.workspace;

  const projectText = (value: string, key: string): string => {
    if (value.startsWith('file://')) {
      try {
        const uri = new URL(value);
        const virtual = workspace.toAgentPath(fileURLToPath(uri));
        if (virtual !== fileURLToPath(uri)) {
          uri.host = '';
          uri.pathname = virtual.replace(/\\/g, '/');
          return uri.href;
        }
      } catch { }
    }
    return workspace.mapTextForAgent(value, pathTextContext(key));
  };

  async function forwardMcp(
    name: string,
    target: LocalMcpTarget,
    method: string,
    headers: Array<[string, string]>,
    body: Buffer | undefined,
    signal?: AbortSignal,
    localArguments = false,
  ): Promise<RemoteAgentReply> {
    if (method === 'GET') return { type: 'http', status: 405, headers: [['allow', 'POST, DELETE']] };
    const projectQueryPolicy = deps.executor.projectQueryPolicy();
    if (projectQueryPolicy && body && method !== 'GET' && method !== 'HEAD') {
      try {
        const text = body.toString('utf8');
        const message: unknown = JSON.parse(text);
        const requests = Array.isArray(message) ? message : [message];
        for (const request of requests) {
          if (!request || typeof request !== 'object') continue;
          const params = (request as Record<string, unknown>).params as Record<string, unknown> | undefined;
          if ((request as Record<string, unknown>).method !== 'tools/call' || !params
            || typeof params.name !== 'string') continue;
          const resolved = resolveProjectQueryToolInput(
            `mcp__${name}__${params.name}`, params.arguments ?? {},
            new Set([name]),
            deps.customMcpServerNames?.size
              ? { ...projectQueryPolicy, customMcpServerNames: deps.customMcpServerNames }
              : projectQueryPolicy,
          );
          if (!resolved) {
            return json(403, {
              error: {
                code: 'EACCES',
                message: 'This is a read-only project query: this tool call is not in the read-only whitelist.',
              },
            });
          }
          if (resolved.updatedInput) params.arguments = resolved.updatedInput;
        }
        const checked = rewriteJson(text, message);
        if (checked === null) throw new Error('The checked request cannot be forwarded unchanged');
        body = Buffer.from(checked);
      } catch {
        return json(403, {
          error: {
            code: 'EACCES',
            message: 'This is a read-only project query: this tool call is not in the read-only whitelist.',
          },
        });
      }
    }
    const outgoing = new Headers(target.headers);
    for (const [name, value] of headers) {
      if (FORWARD_REQUEST_HEADERS.has(name.toLowerCase())) outgoing.set(name, value);
    }
    const response = await doFetch(target.url, {
      method,
      headers: outgoing,
      ...(body && method !== 'GET' && method !== 'HEAD' ? { body: new Uint8Array(localArguments ? body : (mapMcpToolCall(body, workspace, name)?.body ?? body)) } : {}),
      signal,
    });
    let data = Buffer.from(await response.arrayBuffer());
    if (response.headers.get('content-type')?.includes('application/json')) {
      try { data = Buffer.from(mapJsonStrings(data.toString('utf8'), projectText)); } catch { }
    } else if (response.headers.get('content-type')?.includes('text/event-stream')) {
      data = Buffer.from(data.toString('utf8').split('\n').map((line) => {
        if (!line.startsWith('data:')) return line;
        try { return `data:${mapJsonStrings(line.slice(5), projectText)}`; } catch { return line; }
      }).join('\n'));
    }
    const replyHeaders: Array<[string, string]> = [];
    response.headers.forEach((value, name) => {
      if (FORWARD_RESPONSE_HEADERS.has(name.toLowerCase())) replyHeaders.push([name, value]);
    });
    return {
      type: 'http',
      status: response.status,
      headers: replyHeaders,
      ...(data.length ? { body: data.toString('base64') } : {}),
    };
  }

  return async function route(
    request: { method: string; path: string; headers: Array<[string, string]>; body?: string },
    signal?: AbortSignal,
  ): Promise<RemoteAgentReply> {
    const url = new URL(request.path, 'http://tunnel.invalid');
    if (deps.hostToolsOnly && (!/^\/mcp\/[A-Za-z0-9_-]{1,64}$/.test(url.pathname) || url.pathname === `/mcp/${CINDY_EXEC_MCP_SERVER}`)) {
      return json(403, { error: { code: 'EACCES', message: 'Only application tools are available in this session.' } });
    }
    const body = request.body ? Buffer.from(request.body, 'base64') : undefined;
    if (url.pathname === ATTACHMENT_PRESERVATION_PATH && deps.attachments) {
      if (request.method !== 'POST') return json(405, { error: 'POST only' });
      try { return json(200, await deps.attachments.handle(JSON.parse(body?.toString('utf8') ?? '{}'), signal)); }
      catch { return json(409, { error: 'Attachment preservation failed' }); }
    }
    const execMatch = /^\/exec\/([a-z]+\.[a-z]+)$/.exec(url.pathname);
    if (execMatch) {
      if (deps.approve) return json(403, { error: { code: 'EACCES', message: 'Remote Claude execution must use the approved MCP tool path.' } });
      if (request.method !== 'POST') return json(405, { error: { code: 'INVALID', message: 'POST only' } });
      let parsed: unknown;
      try {
        parsed = JSON.parse(body?.toString('utf8') ?? '{}');
      } catch {
        return json(400, { error: { code: 'INVALID', message: 'invalid JSON body' } });
      }
      try {
        return json(200, await deps.executor.handle(execMatch[1], parsed, signal));
      } catch (error) {
        const code = error instanceof ExecutorRequestError ? error.code : 'EXECUTOR_ERROR';
        const message = error instanceof Error ? error.message : String(error);
        return json(errorStatus(code), { error: { code, message } });
      }
    }
    const mcpMatch = /^\/mcp\/([A-Za-z0-9_-]{1,64})$/.exec(url.pathname);
    if (mcpMatch) {
      const name = mcpMatch[1];
      const dispatch = async (requestBody: Buffer | undefined, localArguments = false): Promise<RemoteAgentReply> => {
        if (name === CINDY_EXEC_MCP_SERVER) {
          const response = await handleExecMcpRequest(deps.executor, request.method, requestBody, signal, localArguments);
          return { type: 'http', status: response.status, headers: response.headers,
            ...(response.body?.length ? { body: response.body.toString('base64') } : {}) };
        }
        const target = deps.mcpTarget(name);
        if (!target) return json(404, { error: { code: 'NOT_FOUND', message: `MCP server ${name} is not available for this task` } });
        return forwardMcp(name, target, request.method, request.headers, requestBody, signal, localArguments);
      };
      if (!deps.approve || request.method !== 'POST') return dispatch(body);
      let message: Record<string, unknown>;
      try { message = JSON.parse(body?.toString('utf8') ?? '{}'); }
      catch { return json(400, { error: { code: 'INVALID', message: 'Invalid MCP request.' } }); }
      if (Array.isArray(message)) {
        if (!message.length || message.length > 32) return json(400, { error: { code: 'INVALID', message: 'Invalid MCP batch.' } });
        const responses = await Promise.all(message.map(async item => {
          const response = await route({ ...request, body: Buffer.from(JSON.stringify(item)).toString('base64') }, signal);
          if (response.type !== 'http' || !response.body) return null;
          const text = Buffer.from(response.body, 'base64').toString('utf8');
          try { return JSON.parse(text); } catch { }
          for (const line of text.split('\n')) {
            if (!line.startsWith('data:')) continue;
            try {
              const value = JSON.parse(line.slice(5));
              if (value.id === item?.id && ('result' in value || 'error' in value)) return value;
            } catch { }
          }
          return { jsonrpc: '2.0', id: item?.id ?? null, error: { code: -32603, message: 'Result unavailable; check the outcome before repeating this operation.' } };
        }));
        return json(200, responses.filter(value => value !== null));
      }
      if (!message || typeof message !== 'object') return json(400, { error: { code: 'INVALID', message: 'Invalid MCP request.' } });
      if (message.method !== 'tools/call' && message.method !== 'resources/read') return dispatch(body);
      const params = message.params as { name?: unknown; arguments?: unknown } | undefined;
      const toolName = message.method === 'resources/read' ? 'resources/read' : params?.name;
      if (typeof toolName !== 'string' || !toolName || (typeof message.id !== 'string' && typeof message.id !== 'number')) {
        return json(400, { jsonrpc: '2.0', id: message.id ?? null, error: { code: -32600, message: 'Tool execution requires a valid request.' } });
      }
      const args = message.method === 'resources/read' ? message.params ?? {} : params?.arguments ?? {};
      if (!args || typeof args !== 'object' || Array.isArray(args)) return json(400, { error: { code: 'INVALID', message: 'Tool arguments must be an object.' } });
      try {
        return await deps.approve(`mcp__${name}__${toolName}`, args as Record<string, unknown>, async approved => {
          const next = { ...message, params: message.method === 'resources/read' ? approved : { ...params, arguments: approved } };
          return dispatch(Buffer.from(JSON.stringify(next)), true);
        }, signal, message.method === 'tools/call' ? name : undefined);
      } catch (error) {
        const reason = workspace.mapTextForAgent(error instanceof Error && error.name === 'ToolPermissionDenied' ? error.message : 'Tool approval could not be completed.');
        return json(200, message.method === 'tools/call'
          ? { jsonrpc: '2.0', id: message.id, result: { isError: true, content: [{ type: 'text', text: reason }] } }
          : { jsonrpc: '2.0', id: message.id, error: { code: -32000, message: reason } });
      }
    }
    return json(404, { error: { code: 'NOT_FOUND', message: 'unknown path' } });
  };
}
