import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { callToolboxMcpTool, listToolboxMcpTools, normalizeToolboxMcpUrl, ToolboxMcpError } from '../src/core/toolbox-mcp';
import { uiErrorMessage } from '../src/shared/user-failure';

type RequestMessage = { id?: string; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown };
type Handler = (request: IncomingMessage, response: ServerResponse, message: RequestMessage) => void | Promise<void>;
const schema = { type: 'object', properties: { a: { type: 'number' } } };
const tool = { name: 'calculate', title: 'Calculate', description: 'Calculate a result', inputSchema: schema };
const signal = () => new AbortController().signal;
const errorCode = (code: string) => (error: unknown) => error instanceof ToolboxMcpError && error.code === code;

async function withServer(handler: Handler, operation: (url: string) => Promise<void>) {
  const errors: unknown[] = [];
  const server = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString('utf8');
      await handler(request, response, body ? JSON.parse(body) as RequestMessage : {});
    } catch (error) {
      errors.push(error);
      response.writeHead(500).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  try { await operation(`http://127.0.0.1:${address.port}/mcp`); }
  finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (errors.length) throw errors[0];
  }
}

function reply(response: ServerResponse, message: RequestMessage, result: unknown) {
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
}

function handshake(request: IncomingMessage, response: ServerResponse, message: RequestMessage, session?: string) {
  if (message.method === 'initialize') {
    assert.equal(request.headers['mcp-protocol-version'], undefined);
    assert.equal(request.headers['mcp-session-id'], undefined);
    assert.equal(message.params?.protocolVersion, '2025-11-25');
    assert.deepEqual(message.params?.capabilities, {});
    if (session) response.setHeader('MCP-Session-Id', session);
    reply(response, message, { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } });
    return true;
  }
  assert.equal(request.headers['mcp-protocol-version'], '2025-06-18');
  assert.equal(request.headers['mcp-session-id'], session);
  if (message.method === 'notifications/initialized') {
    response.writeHead(202).end();
    return true;
  }
  return false;
}

test('Toolbox MCP negotiates Streamable HTTP, lists every JSON page, and closes the server session', async () => {
  const requests: (string | undefined)[] = [];
  await withServer((request, response, message) => {
    requests.push(message.method ?? request.method);
    assert.equal(request.headers.accept, 'application/json, text/event-stream');
    assert.equal(request.headers.authorization, undefined);
    assert.equal(request.headers.cookie, undefined);
    if (handshake(request, response, message, 'fixture-session')) {
      if (message.method === 'initialize') assert.equal(request.headers['content-type'], 'application/json');
      return;
    }
    if (request.method === 'DELETE') return void response.writeHead(405).end();
    assert.equal(message.method, 'tools/list');
    if (message.params?.cursor === undefined) return reply(response, message, { tools: [tool], nextCursor: 'opaque' });
    assert.equal(message.params.cursor, 'opaque');
    reply(response, message, { tools: [{ name: 'beta', inputSchema: schema, annotations: { title: 'Beta' } }] });
  }, async url => {
    assert.deepEqual(await listToolboxMcpTools(url, signal()), [tool, { name: 'beta', title: 'Beta', inputSchema: schema }]);
    assert.deepEqual(requests, ['initialize', 'notifications/initialized', 'tools/list', 'tools/list', 'DELETE']);
  });
});

test('Toolbox MCP parses fragmented SSE and returns tool-level errors and structured results unchanged', async () => {
  let callCount = 0;
  let pingReply = false;
  const result = { content: [{ type: 'text', text: '数据未找到' }], isError: true, structuredContent: { missing: true } };
  await withServer(async (request, response, message) => {
    if (handshake(request, response, message)) return;
    if (message.id === 'server-ping') {
      assert.deepEqual(message.result, {});
      pingReply = true;
      return void response.writeHead(202).end();
    }
    assert.equal(message.method, 'tools/call');
    assert.deepEqual(message.params, { name: 'calculate', arguments: { a: 4 } });
    callCount++;
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=UTF-8' });
    response.write(': heartbe');
    await setImmediate();
    response.write('at\r');
    await setImmediate();
    response.write('\n\r\nid: empty\r\ndata:\r\n\r\ndata: {"jsonrpc":"2.0","method":"ping","id":"server-ping"}\r\n\r\n');
    response.write(`data: {"jsonrpc":"2.0","id":${JSON.stringify(message.id)},\r\ndata: "result":${JSON.stringify(result)}}\r\n\r\n`);
    // The result must be returned without waiting for the open stream to close.
  }, async url => {
    assert.deepEqual(await callToolboxMcpTool(url, 'calculate', { a: 4 }, AbortSignal.timeout(3000)), result);
    assert.equal(callCount, 1);
    assert.equal(pingReply, true);
  });
});

test('Toolbox MCP resumes a dropped SSE response with GET but never replays a tool call', async () => {
  let callId: string | undefined;
  const result = { content: [] };
  await withServer((request, response, message) => {
    if (handshake(request, response, message, 'resume-session')) return;
    if (request.method === 'DELETE') return void response.writeHead(204).end();
    if (request.method === 'GET') {
      assert.equal(request.headers['last-event-id'], 'sequence');
      assert.equal(request.headers.accept, 'text/event-stream');
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return void response.end(`data: ${JSON.stringify({ jsonrpc: '2.0', id: callId, result })}\n\n`);
    }
    assert.equal(message.method, 'tools/call');
    assert.equal(callId, undefined);
    callId = message.id;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end('id: sequence\nretry: 1\ndata:\n\n');
  }, async url => { assert.deepEqual(await callToolboxMcpTool(url, 'calculate', {}, AbortSignal.timeout(3000)), result); });
});

test('Toolbox MCP does not repeat a call after an expired session or a non-resumable response', async () => {
  for (const expired of [true, false]) {
    const requests: (string | undefined)[] = [];
    await withServer((request, response, message) => {
      requests.push(message.method ?? request.method);
      if (handshake(request, response, message, 'discarded-session')) return;
      if (request.method === 'DELETE' || expired) return void response.writeHead(404).end();
      response.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(': no replay cursor\n\n');
    }, async url => {
      await assert.rejects(callToolboxMcpTool(url, 'calculate', {}, signal()), errorCode(expired ? 'http_error' : 'network'));
      assert.deepEqual(requests, ['initialize', 'notifications/initialized', 'tools/call', 'DELETE']);
    });
  }
});

test('Toolbox MCP cancellation sends an explicit notification before disposing of the session', async () => {
  const controller = new AbortController();
  let callId: string | undefined;
  const steps: string[] = [];
  await withServer((request, response, message) => {
    if (handshake(request, response, message, 'cancel-session')) return;
    if (request.method === 'DELETE') {
      steps.push('delete');
      return void response.writeHead(204).end();
    }
    if (message.method === 'notifications/cancelled') {
      assert.ok(callId);
      assert.equal(message.params?.requestId, callId);
      steps.push('cancel');
      return void response.writeHead(202).end();
    }
    assert.equal(message.method, 'tools/call');
    assert.equal(callId, undefined);
    callId = message.id;
    steps.push('call');
    controller.abort();
  }, async url => {
    await assert.rejects(callToolboxMcpTool(url, 'calculate', {}, controller.signal), errorCode('cancelled'));
    assert.deepEqual(steps, ['call', 'cancel', 'delete']);
  });
});

test('Toolbox MCP reports unconfirmed timeout and does not cancel a pending initialize request', async () => {
  const requests: (string | undefined)[] = [];
  await withServer((_request, _response, message) => { requests.push(message.method); }, async url => {
    await assert.rejects(listToolboxMcpTools(url, AbortSignal.timeout(200)), errorCode('timeout'));
    assert.deepEqual(requests, ['initialize']);
  });
});

test('Toolbox MCP rejects credentials, fragments and redirects without contacting a redirect target', async () => {
  for (const url of ['ftp://example.com', 'http:example.com', 'https:///example.com', 'http://u:p@example.com', 'http://@example.com', 'http://example.com/#x', 'http://ex\nample.com']) {
    assert.throws(() => normalizeToolboxMcpUrl(url), errorCode('invalid_url'));
  }
  assert.equal(normalizeToolboxMcpUrl(' https://private.example.com/mcp?tenant=23 '), 'https://private.example.com/mcp?tenant=23');
  await withServer((request, response) => {
    assert.equal(request.url, '/mcp');
    response.writeHead(307, { Location: '/other' }).end();
  }, async url => { await assert.rejects(listToolboxMcpTools(url, signal()), errorCode('redirect')); });
});

test('Toolbox MCP rejects repeated pagination cursors and oversized streams', async () => {
  let requests = 0;
  await withServer((request, response, message) => {
    if (handshake(request, response, message)) return;
    requests++;
    reply(response, message, { tools: [tool], nextCursor: 'repeated' });
  }, async url => {
    await assert.rejects(listToolboxMcpTools(url, signal()), errorCode('protocol_error'));
    assert.equal(requests, 2);
  });
  await withServer((request, response, message) => {
    if (handshake(request, response, message)) return;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end('data: ' + 'x'.repeat(4 * 1024 * 1024));
  }, async url => { await assert.rejects(listToolboxMcpTools(url, signal()), errorCode('response_too_large')); });
});

test('Toolbox MCP returns stable authentication and RPC errors without echoing remote messages', async () => {
  for (const status of [401, 403, 429]) {
    await withServer((_request, response) => { response.writeHead(status).end('private token'); }, async url => {
      await assert.rejects(listToolboxMcpTools(url, signal()), error => {
        assert.ok(error instanceof ToolboxMcpError);
        assert.equal(error.code, status === 429 ? 'http_error' : 'authentication_required');
        assert.equal(error.status, status);
        assert.match(uiErrorMessage(error), /^MCP 服务/);
        return !String(error).includes('private token');
      });
    });
  }
  await withServer((request, response, message) => {
    if (handshake(request, response, message)) return;
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: 'private token' } }));
  }, async url => {
    await assert.rejects(callToolboxMcpTool(url, 'calculate', {}, signal()), error => errorCode('rpc_error')(error) && !String(error).includes('private token'));
  });
});
