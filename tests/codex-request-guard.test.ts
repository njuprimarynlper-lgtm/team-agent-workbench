import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { gzipSync, zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { CodexRequestGuard, codexCompactionThreshold, codexGuardCompactionRequired, codexRequestBudget, createCodexRequestGuard, encodeGuardBody } from '../src/core/codex-request-guard';
import { guardProxy, guardWindowsProxy } from '../src/core/codex-guard-transport';
import type { GuardOptions } from '../src/core/codex-request-guard';
import { settingsSchema } from '../src/core/config';
import type { AgentRpc } from '../src/core/rpc';

const direct = { HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', http_proxy: '', https_proxy: '', all_proxy: '', NO_PROXY: '', no_proxy: '' };
const json = (value: unknown) => Buffer.from(JSON.stringify(value));
const msg = (role: string, content: any) => ({ type: 'message', role, content });
const text = (value: string) => [{ type: 'input_text', text: value }];

async function request(url: string, body: Buffer, headers: http.OutgoingHttpHeaders = {}) {
  return new Promise<{ status: number; body: Buffer; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const req = http.request(url, { method: 'POST', headers: { 'content-type': 'application/json', session_id: 'thread-A', authorization: 'Bearer test-A', ...headers } }, res => {
      const chunks: Buffer[] = []; res.on('data', data => chunks.push(data)); res.on('end', () => resolve({ status: res.statusCode!, body: Buffer.concat(chunks), headers: res.headers })); res.on('error', reject);
    }); req.on('error', reject); req.end(body);
  });
}

type Received = { bytes: Buffer; headers: http.IncomingHttpHeaders; value: any; url?: string };
async function fixture(
  run: (v: { url: string; guard: CodexRequestGuard; received: Received[] }) => Promise<void>,
  options: Partial<Pick<GuardOptions, 'budget' | 'compression' | 'requireCompactionAtThreshold'>> & { allowOversizedUpstream?: boolean } = {},
) {
  const { allowOversizedUpstream, ...guardOptions } = options;
  const received: Received[] = [];
  const upstreamServer = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    const raw = req.headers['content-encoding'] === 'zstd' ? zstdDecompressSync(bytes) : bytes;
    let value: any;
    try { value = JSON.parse(raw.toString()); } catch { /* The guard accepts opaque HTTP bodies. */ }
    received.push({ bytes, headers: req.headers, value, url: req.url });
    if (!allowOversizedUpstream && bytes.length >= (guardOptions.budget ?? codexRequestBudget)) {
      res.writeHead(413).end('Strict upload limit');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'x-test-stream': 'preserved' });
    res.write('data: ' + JSON.stringify({ type: 'response.completed', response: { usage: { input_tokens: 123 } } }) + '\n\n');
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => upstreamServer.listen(0, '127.0.0.1', resolve));
  const address = upstreamServer.address() as import('node:net').AddressInfo;
  const guard = new CodexRequestGuard({ upstream: 'http://127.0.0.1:' + address.port + '/v1', compression: false, env: direct, ...guardOptions });
  try { await run({ url: (await guard.start()) + '/responses', guard, received }); }
  finally {
    await guard.close();
    upstreamServer.closeAllConnections();
    await new Promise<void>(resolve => upstreamServer.close(() => resolve()));
  }
}

test('999,999 bytes pass unchanged; 1,000,000 and 1,000,001 bytes require repair; UTF-8 bytes decide the limit', async () => {
  const at = Buffer.alloc(codexRequestBudget - 1, 32);
  assert.equal((await encodeGuardBody(at, undefined, false))!.bytes, at);
  for (const size of [codexRequestBudget, codexRequestBudget + 1]) {
    const raw = Buffer.alloc(size, 32);
    assert.equal(await encodeGuardBody(raw, undefined, false), undefined);
    const repaired = await encodeGuardBody(raw, undefined, true);
    assert(repaired && repaired.bytes.length < codexRequestBudget);
    assert.deepEqual(zstdDecompressSync(repaired.bytes), raw);
  }
  const unicode = Buffer.from('中'.repeat(400000)); assert(unicode.length > codexRequestBudget);
  assert.equal(await encodeGuardBody(unicode, undefined, false), undefined);
});

test('compressed size at the exclusive limit is also rejected', async () => {
  const raw = json({ text: 'compressible content '.repeat(1000) });
  const compressed = (await encodeGuardBody(raw, undefined, true, raw.length))!.bytes;
  assert.equal(await encodeGuardBody(raw, undefined, true, compressed.length), undefined);
  assert.equal(await encodeGuardBody(compressed, 'zstd', true, compressed.length), undefined);
  assert.equal((await encodeGuardBody(compressed, 'zstd', true, compressed.length + 1))!.bytes, compressed);
});

test('strict gateway receives 999,999 unchanged and automatically repaired boundary requests', () => fixture(async ({ url, received, guard }) => {
  const body = json({ model: 'test', input: 'Reply OK' });
  for (const size of [999999, 1000000, 1000001]) {
    const raw = Buffer.concat([Buffer.alloc(size - body.length, 32), body]);
    assert.equal((await request(url, raw)).status, 200);
    const last = received.at(-1)!;
    assert(last.bytes.length < codexRequestBudget);
    if (size < codexRequestBudget) { assert.deepEqual(last.bytes, raw); assert.equal(last.headers['content-encoding'], undefined); }
    else { assert.equal(last.headers['content-encoding'], 'zstd'); assert.deepEqual(zstdDecompressSync(last.bytes), raw); }
  }
  assert.equal(guard.stats.forwarded, 3);
  assert.equal(guard.stats.maxUploadBytes, 999999);
}, { compression: true }));

test('pre-upload pause uses actual wire bytes at 80 percent, not decoded zstd bytes', () => fixture(async ({ url, received, guard }) => {
  const decodedLengths: number[] = [];
  const detach = guard.beforeUpload((_threadId, body) => { decodedLengths.push(body?.length ?? 0); return Promise.resolve(); });
  const base = { model: 'test', instructions: '', input: [msg('user', text('KEEP'))] };
  const sized = (bytes: number) => json({ ...base, instructions: 'x'.repeat(bytes - json(base).length) });
  try {
    assert.equal((await request(url, sized(799_999))).status, 200);
    assert.equal(decodedLengths.length, 0);
    assert.equal((await request(url, sized(800_000))).status, 400);
    assert.deepEqual(decodedLengths, [800_000]);
    assert.equal(received.length, 1);
    const compressed = zstdCompressSync(sized(900_000));
    assert(compressed.length < 800_000);
    assert.equal((await request(url, compressed, { 'content-encoding': 'zstd' })).status, 200);
    assert.equal(decodedLengths.length, 1);
    assert.equal(received.length, 2);
  } finally { detach(); }
}, { compression: true }));

test('unrepairable exact-limit and over-limit latest inputs never reach the upstream', () => fixture(async ({ url, received, guard }) => {
  const base = { model: 'test', input: [msg('user', text(''))] };
  for (const size of [1000000, 1000001]) {
    const body = structuredClone(base); body.input[0].content[0].text = 'x'.repeat(size - json(base).length);
    assert.equal(json(body).length, size);
    assert.equal((await request(url, json(body))).status, 400);
  }
  assert.equal(received.length, 0); assert.equal(guard.stats.rejected, 2);
}));

test('ordinary refusals are local and native compact forwards the upstream size rejection', () => fixture(async ({ url, received }) => {
  const body = json({ input: [msg('user', text('PRIVATE_LATEST_' + 'x'.repeat(codexRequestBudget)))] });
  const refusal = await request(url, body);
  assert.equal(refusal.status, 400);
  assert.equal(JSON.parse(refusal.body.toString()).error.code, codexGuardCompactionRequired);
  assert.doesNotMatch(refusal.body.toString(), /PRIVATE_LATEST/);
  for (const [target, headers] of [
    [url + '/compact', {}],
    [url, { 'x-codex-turn-metadata': '{"request_kind":"compaction"}' }],
  ] as const) {
    const compact = await request(target, body, headers);
    assert.equal(compact.status, 413);
    assert.equal(compact.body.toString(), 'Strict upload limit');
  }
  assert.equal(received.length, 2);
  assert(received.every(item => item.bytes.equals(body) && item.headers['content-encoding'] === undefined));
}));

test('native thread header spellings select the right upload check', () => fixture(async ({ url, received, guard }) => {
  const threads: string[] = [];
  const body = Buffer.alloc(2400);
  const detach = guard.beforeUpload(threadId => { threads.push(threadId); return undefined; });
  try {
    for (const header of ['thread-id', 'session-id', 'x-codex-session-id', 'x-session-id']) {
      const result = await request(url, body, { session_id: '', [header]: header + '-native' });
      assert.equal(result.status, 200);
      assert.equal(threads.at(-1), header + '-native');
    }
    assert.equal((await request(url, body, { 'thread-id': 'child', 'session-id': 'parent' })).status, 200);
    assert.equal(threads.at(-1), 'child', 'thread identity takes precedence over a broader session');
    assert.equal((await request(url, body, { 'x-codex-turn-metadata': '{"request_kind":"compaction"}' })).status, 200);
    assert.equal(threads.length, 5, 'streamed compact bypasses the ordinary check');
    assert(received.every(item => item.bytes.length < 3000));
  } finally { detach(); }
}, { budget: 3000 }));

test('compact keeps a small request byte-identical', () => fixture(async ({ url, received, guard }) => {
  const compact = url + '/compact';
  const detach = guard.beforeUpload(() => assert.fail('compact must never schedule itself recursively'));
  try {
    const raw = json({ model: 'test', instructions: 'COMPACT_INSTRUCTIONS', input: [msg('user', text('latest'))] });
    assert.equal((await request(compact, raw)).status, 200);
    assert.deepEqual(received[0].bytes, raw);
    assert.equal(received.length, 1);
  } finally { detach(); }
}));

test('zstd is lossless and already-small compressed bytes remain untouched', async () => {
  const raw = json({ text: '内容'.repeat(220000) });
  const encoded = await encodeGuardBody(raw, undefined, true); assert(encoded); assert.equal(encoded.encoding, 'zstd');
  assert.deepEqual(zstdDecompressSync(encoded.bytes), raw);
  assert.equal((await encodeGuardBody(encoded.bytes, 'zstd', false))!.bytes, encoded.bytes);
  assert.equal(await encodeGuardBody(raw, undefined, false), undefined);
});

test('a workbench-owned shared turn pauses at 800,000 bytes and native compact never recurses', () => fixture(async ({ url, received }) => {
  const under = Buffer.alloc(codexCompactionThreshold - 1, 32);
  const at = Buffer.alloc(codexCompactionThreshold, 32);
  assert.equal((await request(url, under)).status, 200);
  const refusal = await request(url, at);
  assert.equal(refusal.status, 400);
  const error = JSON.parse(refusal.body.toString()).error;
  assert.equal(error.code, codexGuardCompactionRequired);
  assert(error.message.includes(codexGuardCompactionRequired));
  assert(error.message.includes('800000'));
  assert.equal(received.length, 1);

  assert.equal((await request(url, at, { session_id: 'desktop-only' })).status, 200);
  assert.equal((await request(url + '/compact', at)).status, 200);
  assert.equal((await request(url, at, { 'x-codex-turn-metadata': '{"request_kind":"compaction"}' })).status, 200);
  assert.deepEqual(received.map(item => item.url), ['/v1/responses', '/v1/responses', '/v1/responses/compact', '/v1/responses']);
  assert(received.slice(1).every(item => item.bytes.equals(at) && item.headers['content-encoding'] === undefined));
}, { compression: true, requireCompactionAtThreshold: threadId => threadId === 'thread-A' }));

test('dedicated callbacks can request native compaction before a turn ID is known', () => fixture(async ({ url, guard, received }) => {
  const detach = guard.beforeUpload((threadId, body) => {
    assert.equal(threadId, 'thread-A');
    assert.equal(body?.length, codexCompactionThreshold);
    return 'compaction-required';
  });
  try {
    const result = await request(url, Buffer.alloc(codexCompactionThreshold));
    assert.equal(result.status, 400);
    const error = JSON.parse(result.body.toString()).error;
    assert.equal(error.code, codexGuardCompactionRequired);
    assert.match(error.message, /需先执行原生 compact/);
    assert.equal(received.length, 0);
  } finally { detach(); }
}));

test('a workbench callback can pause a threshold-sized body that cannot be decoded', () => fixture(async ({ url, guard, received }) => {
  const detach = guard.beforeUpload((_, decodedBody) => {
    assert.equal(decodedBody, undefined);
    return 'compaction-required';
  });
  try {
    const body = Buffer.alloc(codexCompactionThreshold);
    const response = await request(url, body, { 'content-encoding': 'unknown' });
    assert.equal(response.status, 400);
    assert.equal(JSON.parse(response.body.toString()).error.code, codexGuardCompactionRequired);
    assert.equal(received.length, 0);
  } finally { detach(); }
}));

test('native compact may forward smaller zstd still over the ordinary cap without rewriting history', () => fixture(async ({ url, received }) => {
  const body = json({
    input: [
      { type: 'reasoning', encrypted_content: randomBytes(520_000).toString('base64'), summary: [] },
      { type: 'function_call_output', call_id: 'tool-A', output: randomBytes(520_000).toString('base64') },
    ],
  });
  assert(zstdCompressSync(body).length >= codexRequestBudget);
  const ordinary = await request(url, body);
  assert.equal(ordinary.status, 400);
  assert.equal(JSON.parse(ordinary.body.toString()).error.code, codexGuardCompactionRequired);
  assert.equal(received.length, 0);
  const compact = await request(url + '/compact', body);
  assert.equal(compact.status, 200);
  assert.equal(received.length, 1);
  const sent = received[0];
  assert.equal(sent.headers['content-encoding'], 'zstd');
  assert(sent.bytes.length >= codexRequestBudget && sent.bytes.length < body.length);
  assert.deepEqual(zstdDecompressSync(sent.bytes), body);
}, { compression: true, allowOversizedUpstream: true }));

test('a native compact at the transport cap is zstd encoded without changing any content', () => fixture(async ({ url, received }) => {
  const body = json({ input: [{ type: 'function_call_output', call_id: 'build', output: 'complete'.repeat(130_000) }] });
  assert(body.length >= codexRequestBudget);
  assert.equal((await request(url + '/compact', body)).status, 200);
  assert.equal(received.length, 1);
  assert.equal(received[0].headers['content-encoding'], 'zstd');
  assert.deepEqual(zstdDecompressSync(received[0].bytes), body);
}, { compression: true, requireCompactionAtThreshold: () => true }));

test('native compact falls back to original bytes when zstd cannot make them smaller', () => fixture(async ({ url, received }) => {
  const body = randomBytes(codexRequestBudget);
  assert(zstdCompressSync(body).length >= body.length);
  assert.equal((await request(url + '/compact', body)).status, 200);
  assert.deepEqual(received[0].bytes, body);
  assert.equal(received[0].headers['content-encoding'], undefined);
}, { compression: true, allowOversizedUpstream: true }));

test('native compact preserves original bytes and encoding when zstd preparation fails', () => fixture(async ({ url, received }) => {
  const body = Buffer.alloc(codexRequestBudget);
  const headers = { 'content-encoding': 'unknown', 'x-codex-turn-metadata': '{"request_kind":"compaction"}' };
  assert.equal((await request(url, body, headers)).status, 200);
  assert.deepEqual(received[0].bytes, body);
  assert.equal(received[0].headers['content-encoding'], headers['content-encoding']);
  assert.equal(received[0].headers['x-codex-turn-metadata'], headers['x-codex-turn-metadata']);
}, { compression: true, allowOversizedUpstream: true }));

test('an already encoded body under the limit retains its bytes and encoding', () => fixture(async ({ url, received }) => {
  const encoded = gzipSync(Buffer.alloc(1_200_000, 32));
  assert.equal((await request(url, encoded, { 'content-encoding': 'gzip' })).status, 200);
  assert.deepEqual(received[0].bytes, encoded);
  assert.equal(received[0].headers['content-encoding'], 'gzip');
}, { compression: true, requireCompactionAtThreshold: () => true }));

test('budget-fitting final body retains bytes, authentication, headers, streamed response and true usage', () => fixture(async ({ url, received, guard }) => {
  const raw = Buffer.from('{ "model": "test", "input": "ok" }');
  const result = await request(url, raw, { 'x-custom': 'original-header', 'chatgpt-account-id': 'account-A' });
  assert.equal(result.status, 200); assert.equal(received.length, 1); assert.deepEqual(received[0].bytes, raw);
  assert.equal(received[0].headers.authorization, 'Bearer test-A'); assert.equal(received[0].headers['x-custom'], 'original-header');
  assert.equal(received[0].headers['chatgpt-account-id'], 'account-A'); assert.equal(result.headers['x-test-stream'], 'preserved');
  assert(result.body.includes('"input_tokens":123')); assert.equal(guard.stats.forwarded, 1);
}));

test('oversized requests are compressed only for an opted-in upstream', () => fixture(async ({ url, received }) => {
  const raw = json({ model: 'test', input: 'z'.repeat(1100000) }); assert.equal((await request(url, raw)).status, 200);
  assert.equal(received[0].headers['content-encoding'], 'zstd'); assert(received[0].bytes.length < codexRequestBudget);
}, { compression: true }));

test('unsupported compression and cross-origin local calls fail without forwarding', () => fixture(async ({ url, received }) => {
  assert.equal((await request(url, Buffer.alloc(3001), { 'content-encoding': 'unknown' })).status, 400);
  assert.equal((await request(url, json({ input: 'secret' }), { origin: 'https://untrusted.invalid' })).status, 403); assert.equal(received.length, 0);
}, { budget: 3000 }));

test('existing proxy is mandatory, including CONNECT refusal; unsupported schemes never fall back', async () => {
  let connects = 0;
  const proxy = http.createServer((_req, res) => res.writeHead(403).end());
  proxy.on('connect', (_req, socket) => { connects++; socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); });
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const guard = new CodexRequestGuard({ upstream: 'https://unreachable.invalid/v1', compression: false, proxyRetryDelayMs: 0, env: { ...direct, HTTPS_PROXY: `http://127.0.0.1:${(proxy.address() as any).port}` } });
  try { const result = await request((await guard.start()) + '/responses', json({ input: 'ok' })); assert.equal(result.status, 400); assert.equal(connects, 11); assert(result.body.includes('未切换网络通路')); assert(result.body.includes('PROXY_403')); }
  finally { await guard.close(); proxy.closeAllConnections(); await new Promise<void>(resolve => proxy.close(() => resolve())); }
  assert.throws(() => guardProxy(new URL('https://example.com'), { ...direct, HTTPS_PROXY: 'socks5://localhost:1' }), /不支持/);
});

test('provider override preserves custom identity and routes builtin OpenAI through its native provider', async () => {
  const testNetwork = { ...direct, HTTPS_PROXY: 'http://127.0.0.1:9', NO_PROXY: '*' };
  for (const builtin of [false, true]) {
    const config = { model_provider: builtin ? 'openai' : 'custom', model_providers: { custom: { name: 'Private', base_url: 'https://custom.invalid/api', env_key: 'PRIVATE_API_KEY', http_headers: { 'x-user': 'retained' }, query_params: { 'api-version': 'test' }, supports_request_compression: true } } };
    const before = structuredClone(config);
    const rpc = { request: async (method: string) => method === 'config/read' ? { config } : { account: { type: 'chatgpt' } } } as unknown as AgentRpc;
    const { guard, config: overlay } = await createCodexRequestGuard(rpc, '.', testNetwork);
    try { assert.deepEqual(config, before); assert.equal(overlay.model_provider, builtin ? 'openai' : 'custom');
      if (builtin) { assert.match((overlay as any).openai_base_url, /^http:\/\/127\.0\.0\.1:/); assert.equal((overlay as any)['model_providers.workbench_guard_openai'], undefined); }
      else { const provider = (overlay as any)['model_providers.custom']; assert.match(provider.base_url, /^http:\/\/127\.0\.0\.1:/); assert.equal(provider.supports_websockets, false);
        assert.equal(provider.env_key, 'PRIVATE_API_KEY'); assert.deepEqual(provider.http_headers, before.model_providers.custom.http_headers); }
    } finally { await guard.close(); }
  }
  const configuredOpenai = { model_provider: 'openai', model_providers: { openai: { name: 'OpenAI', base_url: 'https://example.invalid/v1', http_headers: { 'x-route': 'retained' } } } };
  const configuredRpc = { request: async (method: string) => method === 'config/read' ? { config: configuredOpenai } : { account: { type: 'chatgpt' } } } as unknown as AgentRpc;
  const configured = await createCodexRequestGuard(configuredRpc, '.', testNetwork);
  try { assert.equal(configured.config.model_provider, 'openai'); assert.equal((configured.config as any)['model_providers.openai'].http_headers['x-route'], 'retained');
    assert.match((configured.config as any)['model_providers.openai'].base_url, /^http:\/\/127\.0\.0\.1:/); }
  finally { await configured.guard.close(); }
  const original = { model_provider: 'openai', openai_base_url: 'https://example.invalid/v1' };
  const rpc = { request: async (method: string) => method === 'account/read' ? { account: { type: 'apiKey' } } : { config: { model_provider: 'workbench_guard_openai' } } } as unknown as AgentRpc;
  const legacy = await createCodexRequestGuard(rpc, '.', testNetwork, undefined, { sourceConfig: original, preserveOpenaiAlias: true });
  try { assert.equal(legacy.config.model_provider, 'workbench_guard_openai'); assert.match((legacy.config as any)['model_providers.workbench_guard_openai'].base_url, /^http:\/\/127\.0\.0\.1:/); }
  finally { await legacy.guard.close(); }
  const base = { connections: [], providerPaths: { codex: '', cursor: '', claude: '' }, lastWorkspace: '' };
  assert.equal(settingsSchema.parse(base).codexRequestGuard, true);
  assert.equal(settingsSchema.parse({ ...base, codexRequestGuard: true }).codexRequestGuard, true);
  assert.equal(settingsSchema.parse({ ...base, codexRequestGuard: false }).codexRequestGuard, false);
});

test('Windows proxy remains the upstream route and private/loopback exclusions remain local', () => {
  const before = { ...direct };
  const env = guardWindowsProxy(before, { ProxyEnable: 1, ProxyServer: 'http=127.0.0.1:7897;https=proxy.company:8080', ProxyOverride: 'localhost;127.*;10.*;<local>' });
  assert.equal(guardProxy(new URL('https://chatgpt.com'), env)?.href, 'http://proxy.company:8080/');
  assert.equal(guardProxy(new URL('http://external.example'), env)?.href, 'http://127.0.0.1:7897/');
  for (const address of ['http://127.0.0.1:1000', 'http://10.1.2.3', 'https://intranet']) assert.equal(guardProxy(new URL(address), env), undefined);
  assert.deepEqual(before, direct);
  assert.throws(() => guardWindowsProxy(direct, { AutoConfigURL: 'http://company/proxy.pac' }), /自动代理/);
  assert.throws(() => guardWindowsProxy(direct, { ProxyEnable: 1, ProxyServer: 'socks=localhost:1080' }), /不支持/);
});
