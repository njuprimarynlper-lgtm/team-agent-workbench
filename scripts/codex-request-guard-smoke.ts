// Real local CLI + synthetic loopback model service. No login or external inference.
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { zstdDecompressSync } from 'node:zlib';
import { JsonRpc } from '../src/core/rpc';
import { resolveProvider } from '../src/core/providers';
import { codexGuardCompactionRequired, createCodexRequestGuard } from '../src/core/codex-request-guard';

async function main() {
const root = path.resolve('.test-data', 'request-guard-cli-' + Date.now()); await fs.mkdir(root, { recursive: true });
const sha256 = (body: Buffer) => createHash('sha256').update(body).digest('hex');
const received: { bytes: number; encoding?: string; hash: string }[] = [];
const service = http.createServer(async (req, res) => {
  if (req.method !== 'POST' || !req.url?.endsWith('/responses')) { res.writeHead(404).end(); return; }
  const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const bytes = Buffer.concat(chunks), encoding = req.headers['content-encoding'];
  const decoded = encoding === 'zstd' ? zstdDecompressSync(bytes) : bytes;
  JSON.parse(decoded.toString('utf8'));
  received.push({ bytes: bytes.length, encoding, hash: sha256(decoded) });
  assert.equal(req.headers.authorization, 'Bearer LOCAL_FAKE_KEY');
  const item = { type: 'message', id: 'msg_' + received.length, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'GUARD_OK', annotations: [] }] };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const event of [
    { type: 'response.created', response: { id: 'resp_' + received.length, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } },
    { type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: 'GUARD_OK' },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: 'resp_' + received.length, status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } } },
  ]) res.write('data: ' + JSON.stringify(event) + '\n\n');
  res.end();
});
await new Promise<void>(resolve => service.listen(0, '127.0.0.1', resolve));
const upstream = `http://127.0.0.1:${(service.address() as any).port}/v1`;
const legacy = process.argv.includes('--legacy-builtin');
const provider = process.argv.includes('--builtin') || legacy ? 'openai' : 'guard_fixture';
await fs.writeFile(path.join(root, 'config.toml'), `model_provider = "${provider}"\nmodel = "gpt-6.1-sol"\n[model_providers.${provider}]\nname = "Guard fixture"\nbase_url = "${upstream}"\nwire_api = "responses"\nenv_key = "GUARD_TEST_KEY"\nrequires_openai_auth = false\nsupports_websockets = false\nrequest_max_retries = 0\nstream_max_retries = 0\n`);
if (provider === 'openai') {
  await fs.writeFile(path.join(root, 'config.toml'), 'model_provider = "openai"\nmodel = "gpt-6.1-sol"\nopenai_base_url = "' + upstream + '"\n');
  await fs.writeFile(path.join(root, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'LOCAL_FAKE_KEY' }));
}
const before = await fs.readFile(path.join(root, 'config.toml'));
const env = { CODEX_HOME: root, GUARD_TEST_KEY: 'LOCAL_FAKE_KEY', OPENAI_BASE_URL: upstream, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost', HTTP_PROXY: '', HTTPS_PROXY: '', http_proxy: '', https_proxy: '', ALL_PROXY: '', all_proxy: '' };
const executable = await resolveProvider('codex');
const legacyArgs = ['app-server', '-c', 'model_provider=workbench_guard_openai',
  '-c', 'model_providers.workbench_guard_openai.name=OpenAI', '-c', 'model_providers.workbench_guard_openai.base_url=http://127.0.0.1',
  '-c', 'model_providers.workbench_guard_openai.wire_api=responses', '-c', 'model_providers.workbench_guard_openai.requires_openai_auth=true',
  '-c', 'model_providers.workbench_guard_openai.supports_websockets=false'];
const boundaryThread = 'guard-boundary-fixture';
const guardOptions = { requireCompactionAtThreshold: (threadId: string) => threadId === boundaryThread,
  ...(legacy ? { sourceConfig: { model_provider: 'openai', openai_base_url: upstream }, preserveOpenaiAlias: true as const } : {}) };
let rpc = new JsonRpc(executable, legacy ? legacyArgs : ['app-server'], root, false, env);
let protectedRoute: Awaited<ReturnType<typeof createCodexRequestGuard>> | undefined;
const events: any[] = []; rpc.on('message', event => { if (event.id !== undefined) rpc.reject(event.id, 'Synthetic check does not authorize tools'); else events.push(event); });
rpc.on('diagnostic', message => { if (legacy) console.error('Legacy CLI: ' + String(message).slice(0, 800)); });
const wait = async (count: number) => { const until = Date.now() + 60000; while (events.filter(e => e.method === 'turn/completed').length < count) { if (Date.now() > until) throw new Error('CLI smoke timeout'); await new Promise(resolve => setTimeout(resolve, 50)); } return events.filter(e => e.method === 'turn/completed').at(-1); };
try {
  await rpc.request('initialize', { clientInfo: { name: 'workbench_guard_test', version: '1' }, capabilities: { experimentalApi: true } }); rpc.notify('initialized');
  protectedRoute = await createCodexRequestGuard(rpc, root, env, undefined, guardOptions);
  const started = await rpc.request('thread/start', { cwd: root, model: 'gpt-6.1-sol', approvalPolicy: 'never', sandbox: 'read-only', config: protectedRoute.config });
  assert.equal(started.modelProvider, protectedRoute.config.model_provider); const threadId = started.thread.id;
  await rpc.request('turn/start', { threadId, input: [{ type: 'text', text: 'Only reply GUARD_OK. Do not use tools.' }] });
  assert.equal((await wait(1)).params.turn.status, 'completed'); assert.equal(received.length, 1); assert(received[0].bytes < 1_000_000);
  const fork = await rpc.request('thread/fork', { threadId, cwd: root, ephemeral: true, excludeTurns: true, config: protectedRoute.config, modelProvider: protectedRoute.config.model_provider });
  assert.equal(fork.modelProvider, protectedRoute.config.model_provider);
  assert.notEqual(fork.thread.id, threadId);
  await rpc.request('thread/unsubscribe', { threadId: fork.thread.id });
  const oversized = await rpc.request('thread/start', { cwd: root, model: 'gpt-6.1-sol', approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true, config: protectedRoute.config });
  // CJK bytes exceed the wire budget while remaining below the CLI character cap.
  const random = randomBytes(1600000); const randomText = Array.from({ length: 800000 }, (_, i) => String.fromCharCode(0x4e00 + random.readUInt16LE(i * 2) % 20000)).join('');
  await rpc.request('turn/start', { threadId: oversized.thread.id, input: [{ type: 'text', text: randomText }] });
  assert.equal((await wait(2)).params.turn.status, 'failed');
  assert.equal(received.length, 1, 'oversized original must never reach model service');
  assert.equal(protectedRoute.guard.stats.forwarded, 1); assert.equal(protectedRoute.guard.stats.rejected, 1);
  // A fixture with exact encoded byte counts avoids depending on the installed
  // CLI's varying tool catalog and prompt overhead for the threshold assertions.
  const guardUrl = await protectedRoute.guard.start();
  const prefix = '{"input":[{"role":"user","content":"', suffix = '"}]}';
  const bodyAt = (bytes: number) => prefix + 'x'.repeat(bytes - prefix.length - suffix.length) + suffix;
  const sendBoundary = (body: string, compact = false) => fetch(guardUrl + '/responses', { method: 'POST', body,
    headers: { authorization: 'Bearer LOCAL_FAKE_KEY', 'content-type': 'application/json', 'thread-id': boundaryThread,
      ...(compact ? { 'x-codex-turn-metadata': '{"request_kind":"compaction"}' } : {}) }, signal: AbortSignal.timeout(5000) });
  const justBelowThreshold = bodyAt(799_999);
  const allowed = await sendBoundary(justBelowThreshold);
  assert.equal(allowed.status, 200);
  await allowed.text();
  assert.deepEqual(received.pop(), { bytes: 799_999, encoding: undefined, hash: sha256(Buffer.from(justBelowThreshold)) });
  const exactThreshold = await sendBoundary(bodyAt(800_000));
  assert.equal(exactThreshold.status, 400);
  const thresholdError = await exactThreshold.json() as { error: { code: string } };
  assert.equal(thresholdError.error.code, codexGuardCompactionRequired);
  assert.equal(received.length, 1);
  const exactLimit = bodyAt(1_000_000);
  const compactAtLimit = await sendBoundary(exactLimit, true);
  assert.equal(compactAtLimit.status, 200);
  await compactAtLimit.text();
  const exactUpload = received.pop()!;
  assert.equal(exactUpload.hash, sha256(Buffer.from(exactLimit)));
  if (provider === 'openai') {
    assert.equal(exactUpload.encoding, 'zstd');
    assert(exactUpload.bytes < 1_000_000);
  } else {
    assert.equal(exactUpload.encoding, undefined);
    assert.equal(exactUpload.bytes, 1_000_000);
  }
  const largeCompactBody = JSON.stringify({ input: [{ type: 'reasoning', encrypted_content: randomBytes(1_060_000).toString('base64') }] });
  const largeCompact = await sendBoundary(largeCompactBody, true);
  assert.equal(largeCompact.status, 200);
  await largeCompact.text();
  const largeUpload = received.pop()!;
  assert.equal(largeUpload.hash, sha256(Buffer.from(largeCompactBody)));
  assert(largeUpload.bytes >= 1_000_000);
  if (provider === 'openai') {
    assert.equal(largeUpload.encoding, 'zstd');
    assert(largeUpload.bytes < Buffer.byteLength(largeCompactBody));
  } else {
    assert.equal(largeUpload.encoding, undefined);
    assert.equal(largeUpload.bytes, Buffer.byteLength(largeCompactBody));
  }
  await rpc.close(); await protectedRoute.guard.close();
  rpc = new JsonRpc(executable, legacy ? legacyArgs : ['app-server'], root, false, env); events.length = 0;
  rpc.on('message', event => { if (event.id !== undefined) rpc.reject(event.id, 'No tools'); else events.push(event); });
  await rpc.request('initialize', { clientInfo: { name: 'workbench_guard_test', version: '1' } }); rpc.notify('initialized');
  if (legacy) protectedRoute = await createCodexRequestGuard(rpc, root, env, undefined, guardOptions);
  const previous = await rpc.request('thread/read', { threadId, includeTurns: false });
  const restore = legacy ? { modelProvider: 'workbench_guard_openai', config: protectedRoute!.config }
    : previous.thread.modelProvider === 'workbench_guard_openai' ? { modelProvider: provider, config: { model_provider: provider } } : {};
  const resumed = await rpc.request('thread/resume', { threadId, cwd: root, approvalPolicy: 'never', sandbox: 'read-only', ...restore });
  assert.equal(resumed.modelProvider, legacy ? 'workbench_guard_openai' : provider);
  await rpc.request('turn/start', { threadId, input: [{ type: 'text', text: 'Continue; only reply GUARD_OK.' }] });
  assert.equal((await wait(1)).params.turn.status, 'completed'); assert.equal(received.length, 2);
  assert.deepEqual(await fs.readFile(path.join(root, 'config.toml')), before);
  console.log(JSON.stringify({ passed: true, provider, legacy, underBudgetBytes: received[0].bytes, oversizedRejectedLocally: true, exactCompactionThreshold: 800_000, compactAtOneMillion: provider === 'openai' ? 'lossless-zstd' : 'original', oversizedCompactForwarded: true, reconnected: true, configUnchanged: true }));
} catch (error) {
  console.error(JSON.stringify({ received, stats: protectedRoute?.guard.stats, errors: events.filter(e => e.method === 'error' || e.method === 'turn/completed').map(e => e.params) })); throw error;
} finally { await rpc.close(); await protectedRoute?.guard.close(); service.closeAllConnections(); await new Promise<void>(resolve => service.close(() => resolve())); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
