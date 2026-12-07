import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

export type ToolboxMcpTool = {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
};

type ErrorCode = 'invalid_url' | 'authentication_required' | 'redirect' | 'http_error' | 'network'
  | 'protocol_error' | 'incompatible_version' | 'timeout' | 'cancelled' | 'response_too_large'
  | 'request_too_large' | 'rpc_error';

export class ToolboxMcpError extends Error {
  constructor(readonly code: ErrorCode, message: string, readonly status?: number) {
    super(message);
    this.name = 'ToolboxMcpError';
  }
}

const versions = ['2025-11-25', '2025-06-18', '2025-03-26'];
const accept = 'application/json, text/event-stream';
const maxBytes = 4 * 1024 * 1024; // Combined response budget of a session, including SSE data.
const maxRequestBytes = 1024 * 1024;
const maxPages = 50;
const maxTools = 1000;
const maxResumes = 2;
const invalidResponse = () => new ToolboxMcpError('protocol_error', 'MCP 服务返回的内容不符合 Streamable HTTP 协议');
const listTooLarge = () => new ToolboxMcpError('response_too_large', 'MCP 工具列表过大');
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export function normalizeToolboxMcpUrl(input: string): string {
  const value = input.trim();
  if (/^https?:\/\/[^/\\]/i.test(value) && value.length <= 4096 && !/[\u0000-\u0020\u007f\\]/.test(value)) {
    // Reject userinfo even when its username and password are both empty.
    const authority = value.match(/^https?:\/\/([^/?#]+)/i)?.[1];
    if (authority && !authority.includes('@') && !value.includes('#')) {
      try {
        const url = new URL(value);
        if (url.hostname && !url.username && !url.password) return url.href;
      } catch { /* Report a stable error without echoing the address. */ }
    }
  }
  throw new ToolboxMcpError('invalid_url', '请输入不含用户名、密码或片段的完整 HTTP(S) MCP 服务地址');
}

function parseJson(input: string): unknown {
  try { return JSON.parse(input); } catch { throw invalidResponse(); }
}

function discard(response: Response) {
  void response.body?.cancel().catch(() => {});
}

// Track only the SSE fields required to receive or resume the original response.
class SseEvents {
  id = '';
  retry = 1000;
  private pendingId: string | undefined;
  private data: string[] = [];
  private partial = '';
  private skipLf = false;

  *push(chunk: string): Generator<string> {
    const endings = /[\r\n]/g;
    let start = 0;
    for (let end = endings.exec(chunk); end; end = endings.exec(chunk)) {
      const line = this.partial + chunk.slice(start, end.index);
      this.partial = '';
      start = end.index + 1;
      if (this.skipLf && !line && end[0] === '\n') {
        this.skipLf = false;
        continue;
      }
      this.skipLf = end[0] === '\r';
      if (!line) {
        if (this.pendingId !== undefined) this.id = this.pendingId;
        this.pendingId = undefined;
        const data = this.data.join('\n');
        this.data.length = 0;
        if (data) yield data;
        continue;
      }
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? '' : line.slice(colon + (line[colon + 1] === ' ' ? 2 : 1));
      if (field === 'data') this.data.push(value);
      if (field === 'id' && !value.includes('\u0000')) this.pendingId = value;
      if (field === 'retry' && /^\d+$/.test(value)) this.retry = Number(value);
    }
    if (start < chunk.length) {
      this.skipLf = false;
      this.partial += chunk.slice(start);
    }
  }
}

class Session {
  pendingId?: string;
  private protocolVersion?: string;
  private sessionId?: string;
  private bytes = 0;

  constructor(private url: string, private signal: AbortSignal) {}

  private async send(method: 'POST' | 'GET' | 'DELETE', message?: Record<string, unknown>, signal = this.signal, lastEventId?: string) {
    signal.throwIfAborted();
    const body = message === undefined ? undefined : JSON.stringify(message);
    if (body !== undefined && Buffer.byteLength(body) > maxRequestBytes) {
      throw new ToolboxMcpError('request_too_large', 'MCP 请求参数过大');
    }
    const headers: Record<string, string> = { Accept: method === 'GET' ? 'text/event-stream' : accept };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.protocolVersion) headers['MCP-Protocol-Version'] = this.protocolVersion;
    if (this.sessionId) headers['MCP-Session-Id'] = this.sessionId;
    if (lastEventId) headers['Last-Event-ID'] = lastEventId;
    let response: Response;
    try {
      response = await fetch(this.url, { method, headers, body, signal, redirect: 'manual', credentials: 'omit', cache: 'no-store' });
    } catch {
      signal.throwIfAborted();
      throw new ToolboxMcpError('network', '无法连接 MCP 服务');
    }
    if (!response.ok) {
      discard(response);
      if (response.status >= 300 && response.status < 400) throw new ToolboxMcpError('redirect', 'MCP 地址发生重定向，请填写最终服务地址', response.status);
      if (response.status === 401 || response.status === 403) throw new ToolboxMcpError('authentication_required', 'MCP 服务拒绝访问，请检查该服务的认证或访问权限', response.status);
      if (response.status === 429) throw new ToolboxMcpError('http_error', 'MCP 服务正在限制请求频率，请稍后重试', response.status);
      throw new ToolboxMcpError('http_error', `MCP 服务返回 HTTP ${response.status}`, response.status);
    }
    return response;
  }

  private async postNotification(message: Record<string, unknown>, signal = this.signal) {
    const response = await this.send('POST', { jsonrpc: '2.0', ...message }, signal);
    discard(response);
    if (response.status !== 202 && response.status !== 204) throw invalidResponse();
  }

  private async *chunks(response: Response) {
    const length = response.headers.get('content-length');
    if (length !== null && Number(length) > maxBytes - this.bytes) {
      discard(response);
      throw new ToolboxMcpError('response_too_large', 'MCP 响应过大');
    }
    if (!response.body) throw invalidResponse();
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    try {
      for (;;) {
        let item: ReadableStreamReadResult<Uint8Array>;
        try { item = await reader.read(); } catch {
          this.signal.throwIfAborted();
          throw new ToolboxMcpError('network', 'MCP 连接在收到完整响应前中断');
        }
        if (item.done) break;
        this.bytes += item.value.byteLength;
        if (this.bytes > maxBytes) throw new ToolboxMcpError('response_too_large', 'MCP 响应过大');
        yield decoder.decode(item.value, { stream: true });
      }
      const tail = decoder.decode();
      if (tail) yield tail;
    } finally {
      void reader.cancel().catch(() => {});
    }
  }

  private async responseMessage(message: unknown, requestId: string) {
    if (!record(message) || message.jsonrpc !== '2.0') throw invalidResponse();
    if ('method' in message) {
      if (typeof message.method !== 'string') throw invalidResponse();
      // No client capabilities are advertised. Reply only to pings and reject other requests.
      if (typeof message.id === 'string' || typeof message.id === 'number') {
        await this.postNotification({ id: message.id, ...(message.method === 'ping'
          ? { result: {} } : { error: { code: -32601, message: 'Method not supported' } }) });
      }
      return;
    }
    if (message.id !== requestId) return;
    const hasResult = Object.hasOwn(message, 'result');
    if (hasResult === Object.hasOwn(message, 'error')) throw invalidResponse();
    if (hasResult) return { value: message.result };
    if (!record(message.error) || !Number.isInteger(message.error.code) || typeof message.error.message !== 'string') throw invalidResponse();
    // Servers can echo private input or connection details in error messages.
    throw new ToolboxMcpError('rpc_error', `MCP 服务返回协议错误（${message.error.code}）`);
  }

  private contentType(response: Response) {
    return response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  }

  private async readResponse(response: Response, requestId: string): Promise<unknown> {
    const mime = this.contentType(response);
    if (mime === 'application/json') {
      const chunks: string[] = [];
      for await (const chunk of this.chunks(response)) chunks.push(chunk);
      const match = await this.responseMessage(parseJson(chunks.join('')), requestId);
      if (!match) throw invalidResponse();
      return match.value;
    }
    if (mime !== 'text/event-stream') {
      discard(response);
      throw invalidResponse();
    }

    for (let attempt = 0; ; attempt++) {
      const events = new SseEvents();
      try {
        for await (const chunk of this.chunks(response)) {
          for (const data of events.push(chunk)) {
            const match = await this.responseMessage(parseJson(data), requestId);
            if (match) return match.value;
          }
        }
      } catch (error) {
        if (!(error instanceof ToolboxMcpError) || error.code !== 'network') throw error;
      }
      // Resume the response, never replay the originating POST (it may have side effects).
      if (!/^[\x21-\x7e]{1,1024}$/.test(events.id) || attempt >= maxResumes) {
        throw new ToolboxMcpError('network', 'MCP 连接在收到完整响应前中断');
      }
      // Timers cannot represent longer intervals. Keep waiting until the operation times out.
      await delay(Math.min(events.retry, 2_147_483_647), undefined, { signal: this.signal });
      response = await this.send('GET', undefined, this.signal, events.id);
      if (this.contentType(response) !== 'text/event-stream') {
        discard(response);
        throw invalidResponse();
      }
    }
  }

  async request(method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = randomUUID();
    this.signal.throwIfAborted();
    if (method !== 'initialize') this.pendingId = id;
    try {
      const response = await this.send('POST', { jsonrpc: '2.0', id, method, params });
      if (method === 'initialize') {
        const session = response.headers.get('mcp-session-id');
        if (session !== null && !/^[\x21-\x7e]+$/.test(session)) {
          discard(response);
          throw invalidResponse();
        }
        this.sessionId = session ?? undefined;
      }
      return await this.readResponse(response, id);
    } finally {
      if (!this.signal.aborted) this.pendingId = undefined;
    }
  }

  async start() {
    const result = await this.request('initialize', {
      protocolVersion: versions[0], capabilities: {}, clientInfo: { name: 'teamagent-toolbox', version: '1.0.0' },
    });
    if (!record(result) || typeof result.protocolVersion !== 'string' || !record(result.capabilities)) throw invalidResponse();
    if (!versions.includes(result.protocolVersion)) throw new ToolboxMcpError('incompatible_version', '此 MCP 服务的协议版本不受支持');
    this.protocolVersion = result.protocolVersion;
    await this.postNotification({ method: 'notifications/initialized' });
    if (!record(result.capabilities.tools)) throw new ToolboxMcpError('protocol_error', '该 MCP 服务未声明工具功能');
  }

  async close() {
    // Use an independent, short budget so aborting the operation can still notify the server.
    const signal = AbortSignal.timeout(1000);
    if (this.pendingId) {
      await this.postNotification({ method: 'notifications/cancelled', params: { requestId: this.pendingId } }, signal).catch(() => {});
    }
    if (this.sessionId && !signal.aborted) {
      await this.send('DELETE', undefined, signal).then(discard).catch(() => {});
    }
  }
}

async function withSession<T>(url: string, signal: AbortSignal, timeout: number, operation: (session: Session) => Promise<T>): Promise<T> {
  const deadline = AbortSignal.timeout(timeout);
  const combined = AbortSignal.any([signal, deadline]);
  const session = new Session(normalizeToolboxMcpUrl(url), combined);
  try {
    await session.start();
    return await operation(session);
  } catch (error) {
    if (combined.aborted) {
      if (deadline.aborted || (combined.reason as { name?: string } | undefined)?.name === 'TimeoutError') {
        throw new ToolboxMcpError('timeout', '等待 MCP 服务响应超时，操作结果可能尚未确认');
      }
      throw new ToolboxMcpError('cancelled', '已取消等待 MCP 服务响应，操作结果可能尚未确认');
    }
    if (error instanceof ToolboxMcpError) throw error;
    throw invalidResponse();
  } finally {
    await session.close();
  }
}

export function listToolboxMcpTools(url: string, signal: AbortSignal): Promise<ToolboxMcpTool[]> {
  return withSession(url, signal, 15_000, async session => {
    const tools = new Map<string, ToolboxMcpTool>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const result = await session.request('tools/list', cursor === undefined ? {} : { cursor });
      if (!record(result) || !Array.isArray(result.tools)) throw invalidResponse();
      for (const tool of result.tools) {
        if (!record(tool) || typeof tool.name !== 'string' || !tool.name.trim() || !record(tool.inputSchema)) throw invalidResponse();
        const title = typeof tool.title === 'string' ? tool.title : record(tool.annotations) ? tool.annotations.title : undefined;
        tools.set(tool.name, {
          name: tool.name, inputSchema: tool.inputSchema,
          ...(typeof tool.description === 'string' ? { description: tool.description } : {}),
          ...(typeof title === 'string' ? { title } : {}),
        });
        if (tools.size > maxTools) throw listTooLarge();
      }
      if (result.nextCursor === undefined) return [...tools.values()];
      if (typeof result.nextCursor !== 'string' || cursors.has(result.nextCursor)) throw invalidResponse();
      cursor = result.nextCursor;
      cursors.add(cursor);
    }
    throw listTooLarge();
  });
}

export function callToolboxMcpTool(url: string, name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
  return withSession(url, signal, 60_000, async session => {
    const result = await session.request('tools/call', { name, arguments: args });
    if (!record(result) || !Array.isArray(result.content) || ('isError' in result && typeof result.isError !== 'boolean')) throw invalidResponse();
    return result;
  });
}
