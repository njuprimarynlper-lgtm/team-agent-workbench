// Installed CLI + loopback model fixture, isolated home and fake key. No external inference.
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { AgentRuntime } from '../src/core/agents';
import { resolveProvider } from '../src/core/providers';
import type { AgentSession } from '../src/shared/types';

async function main() {
  const oversized = process.argv.includes('--oversized') || process.argv.includes('--refused');
  const withTool = process.argv.includes('--tool');
  const root = path.resolve('.test-data', 'guard-recovery-cli-' + Date.now());
  await fs.mkdir(root, { recursive: true });
  const latest = 'KEEP_LATEST_INPUT_' + 'x'.repeat(withTool ? 12 : 260_000);
  const uploads: { route: string; bytes: number; compact: boolean; value: any }[] = [], events: any[] = [], calls: { method: string; params: any }[] = [], observations: any[] = [];
  const service = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks), value = JSON.parse(body.toString());
    const compact = req.url?.endsWith('/compact') === true
      || JSON.parse(String(req.headers['x-codex-turn-metadata'] || '{}')).request_kind === 'compaction';
    uploads.push({ route: req.url!, bytes: body.length, compact, value });
    if (body.length >= 1_000_000) { res.writeHead(413).end(); return; }
    assert.equal(req.headers.authorization, 'Bearer LOCAL_FAKE_KEY');
    if (req.url?.endsWith('/compact')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'cmp_fixture', object: 'response.compaction', created_at: 0,
        output: [...value.input.filter((item: any) => item.role === 'user' || item.role === 'developer'), { type: 'compaction', encrypted_content: 'FAKE_NATIVE_STATE' }],
        usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } })); return;
    }
    if (withTool && uploads.length === 1) {
      const name = JSON.stringify(value).includes('exec_command') ? 'exec_command' : 'shell_command';
      const command = process.platform === 'win32' ? "Add-Content -LiteralPath marker.txt -Value once" : "echo once >> marker.txt";
      const call = { type: 'function_call', call_id: 'call_build_once', name,
        arguments: JSON.stringify(name === 'exec_command' ? { cmd: command } : { command }) };
      const padding = { type: 'reasoning', summary: [], encrypted_content: 'p'.repeat(750_000) };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const event of [
        { type: 'response.created', response: { id: 'resp_build', status: 'in_progress', output: [] } },
        { type: 'response.output_item.done', output_index: 0, item: padding },
        { type: 'response.output_item.done', output_index: 1, item: call },
        { type: 'response.completed', response: { id: 'resp_build', status: 'completed', output: [padding, call], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
      ]) res.write('data: ' + JSON.stringify(event) + '\n\n');
      res.end(); return;
    }
    const item = compact ? { type: 'compaction', id: 'cmp_' + uploads.length, encrypted_content: 'FAKE_NATIVE_STATE' }
      : { type: 'message', id: 'msg_' + uploads.length, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'RECOVERED_OK', annotations: [] }] };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const event of [
      { type: 'response.created', response: { id: 'resp_' + uploads.length, status: 'in_progress', output: [] } },
      { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } },
      ...(!compact ? [{ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: 'RECOVERED_OK' }] : []),
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id: 'resp_' + uploads.length, status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } } },
    ]) res.write('data: ' + JSON.stringify(event) + '\n\n');
    res.end();
  });
  await new Promise<void>(resolve => service.listen(0, '127.0.0.1', resolve));
  const upstream = `http://127.0.0.1:${(service.address() as any).port}/v1`;
  // OpenAI name enables the native remote compact path; compression stays disabled
  // to exercise the strict wire boundary with a deterministic synthetic payload.
  const config = `model_provider = "fixture"\nmodel = "gpt-6.1-sol"\napproval_policy = "never"\nsandbox_mode = "read-only"\n[model_providers.fixture]\nname = "OpenAI"\nbase_url = "${upstream}"\nwire_api = "responses"\nenv_key = "GUARD_TEST_KEY"\nrequires_openai_auth = false\nsupports_websockets = false\nrequest_max_retries = 0\nstream_max_retries = 0\n`;
  await fs.writeFile(path.join(root, 'config.toml'), config);
  const env = { CODEX_HOME: root, GUARD_TEST_KEY: 'LOCAL_FAKE_KEY', OPENAI_BASE_URL: upstream,
    NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost', HTTP_PROXY: '', HTTPS_PROXY: '', http_proxy: '', https_proxy: '', ALL_PROXY: '', all_proxy: '' };
  const session = { id: 'native-smoke', provider: 'codex', purpose: 'work', cwd: root, status: 'idle', messages: [], approvals: [], sources: [], model: 'gpt-6.1-sol', permissionMode: withTool ? 'full' : 'inherit' } as unknown as AgentSession;
  let done = 0;
  const runtime = new AgentRuntime(session, await resolveProvider('codex', process.env.WORKBENCH_SMOKE_CODEX_PATH), { changed() {}, event(value) { events.push(value); }, done() { done++; } }, undefined, env, undefined, false, true);
  const request = runtime.rpc.request.bind(runtime.rpc);
  runtime.rpc.request = (method, params, timeout, written) => { calls.push({ method, params }); return request(method, params, timeout, written); };
  try {
    await runtime.start();
    if (process.argv.includes('--tool-receipt')) {
      const output = 'Process exited with code 7\n' + 'COMPACT_TOOL_RECORD\n'.repeat(60_000);
      await runtime.rpc.request('thread/inject_items', { threadId: session.nativeId, items: [
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: '检查看过的工具结果' }] },
        { type: 'reasoning', summary: [], encrypted_content: 'p'.repeat(915_000) },
        { type: 'function_call', call_id: 'receipt_fixture', name: 'exec_command', arguments: '{"cmd":"fixture"}' },
        { type: 'function_call_output', call_id: 'receipt_fixture', output },
      ] });
      await runtime.rpc.request('thread/compact/start', { threadId: session.nativeId });
      const deadline = Date.now() + 30_000;
      while (!uploads.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
      const result = uploads.flatMap(entry => entry.value.input || []).find(item => item.call_id === 'receipt_fixture' && item.type === 'function_call_output');
      assert.ok(result?.output?.includes('退出码 7'), 'expected a verified file reference for the over-budget compact request');
      const receipt = result.output.split('完整路径：')[1].split('\n')[0];
      assert.equal(path.dirname(receipt), path.join(root, '.workbench', 'sessions', session.id, 'tool-results'));
      const saved = await fs.readFile(receipt, 'utf8');
      assert.ok(saved.startsWith('Process exited with code 7') && saved.includes('COMPACT_TOOL_RECORD'));
      assert.ok(result.output.includes(Buffer.byteLength(saved) + ' 字节'));
      assert(uploads.every(entry => entry.bytes < 1_000_000));
      console.log(JSON.stringify({ passed: true, scenario: 'oversized-compact-with-tool-receipt', savedToolBytes: Buffer.byteLength(saved), uploadedBytes: uploads.map(entry => entry.bytes) }));
      return;
    }
    const initialConfig = await fs.readFile(path.join(root, 'config.toml'), 'utf8');
    (runtime as any).requestGuard.observeRequests((value: any) => observations.push(value));
    if (!withTool) await runtime.rpc.request('thread/inject_items', { threadId: session.nativeId, items: [
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'OLD_USER' }] },
      { type: 'reasoning', summary: [{ type: 'summary_text', text: 'The earlier step read a local fixture.' }], encrypted_content: 'r'.repeat(oversized ? 1_100_000 : 600_000) },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OLD_ANSWER' }] },
    ] });
    await runtime.prompt(latest);
    const deadline = Date.now() + 60_000;
    while (!done) { if (Date.now() > deadline) throw Error('Native recovery timed out'); await new Promise(resolve => setTimeout(resolve, 20)); }
    assert.equal(calls.filter(call => call.method === 'thread/compact/start').length, 1);
    const starts = calls.filter(call => call.method === 'turn/start');
    assert.equal(starts.length, 1);
    assert.equal(starts[0].params.input.filter((item: any) => item.text === latest).length, 1);
    assert.equal(session.messages.filter(message => message.role === 'user').length, 1);
    assert.equal(observations.length, withTool ? 2 : 1, 'only forwarded normal requests are observed');
    assert.equal(session.status, 'idle', session.error);
    assert(events.some(event => event.method === 'workbench/autoCompact' && event.status === 'completed'));
    // Maintenance may ask for a bounded summary after the answer has been delivered.
    const isSummary = (body: any) => typeof body.instructions === 'string' && body.instructions.startsWith('Summarize completed conversation history');
    assert.equal(isSummary(uploads[0].value), false);
    assert.deepEqual(uploads.filter(upload => !isSummary(upload.value)).map(upload => upload.compact), withTool ? [false, false, true] : [false, true]);
    const current = (await runtime.rpc.request('thread/read', { threadId: session.nativeId, includeTurns: true })).thread;
    const items = current.turns.flatMap((turn: any) => turn.items);
    const users = items.filter((item: any) => item.type === 'userMessage');
    assert.equal(users.filter((item: any) => item.content.some((part: any) => part.text === latest)).length, 1);
    assert.equal(items.filter((item: any) => item.type === 'agentMessage' && item.text === 'RECOVERED_OK').length, 1);
    if (withTool) {
      assert.equal((await fs.readFile(path.join(root, 'marker.txt'), 'utf8')).trim(), 'once');
      assert(uploads.some(u => u.value.input.some((i: any) => i.call_id === 'call_build_once' && i.type === 'function_call_output')));
    }
    assert(uploads.every(upload => upload.bytes < 1_000_000));
    assert.equal(await fs.readFile(path.join(root, 'config.toml'), 'utf8'), withTool ? initialConfig : config);
    console.log(JSON.stringify({ passed: true, scenario: oversized ? 'oversized-history-delivered' : withTool ? 'tool-once-before-maintenance' : 'near-budget-delivery-before-maintenance', uploads: uploads.map(({ route, bytes }) => ({ route, bytes })), configUnchanged: true }));
  } catch (error) {
    // Never print the large synthetic inputs or any real authentication/configuration.
    console.error(JSON.stringify({ status: session.status, error: session.error, calls: calls.map(call => call.method),
      uploads: uploads.map(({ route, bytes }) => ({ route, bytes })), observations, nativeId: session.nativeId, terminalEvents: events.filter(event => event.method === 'error' || event.method === 'turn/completed'), maintenance: events.filter(event => event.method === 'workbench/autoCompact') })); throw error;
  } finally { await runtime.close(); service.closeAllConnections(); await new Promise<void>(resolve => service.close(() => resolve())); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
