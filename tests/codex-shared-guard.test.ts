import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createCodexDesktopSizeLogger } from '../src/core/codex-desktop-size-log';
import { accountLogScope, LogService } from '../src/core/logging';
import { CodexRequestGuard } from '../src/core/codex-request-guard';
import { sharedGuardConfigArgs } from '../src/core/codex-shared-backend';

test('shared guard overrides the process provider without changing unrelated provider settings', () => {
  const config = { model_provider: 'custom', 'model_providers.custom': { base_url: 'http://127.0.0.1:1234/secret', env_key: 'PRIVATE_KEY' } };
  const args = sharedGuardConfigArgs(config);
  const overrides = Object.fromEntries(args.filter((_value, index) => index % 2 === 1).map(value => {
    const split = value.indexOf('=');
    return [value.slice(0, split), JSON.parse(value.slice(split + 1))];
  }));
  assert.equal(overrides.model_provider, 'custom');
  assert.equal(overrides['model_providers.custom.base_url'], config['model_providers.custom'].base_url);
  assert.equal(overrides['model_providers.custom.supports_websockets'], false);
  assert.equal(overrides['features.responses_websockets'], false);
  assert.equal(Object.hasOwn(overrides, 'model_providers.custom.env_key'), false);
  const builtin = sharedGuardConfigArgs({ model_provider: 'openai', openai_base_url: 'http://127.0.0.1:1234/secret' });
  assert(builtin.includes('openai_base_url="http://127.0.0.1:1234/secret"'));
  assert.equal(builtin.some(value => value.includes('workbench_guard_openai')), false);
});

test('a recovered shared guard rebinds the same protected route', async () => {
  const upstream = http.createServer(async (request, response) => {
    for await (const chunk of request) void chunk;
    response.writeHead(200).end('ok');
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(upstream.address() as import('node:net').AddressInfo).port}/v1`;
  const options = { upstream: base, compression: true, env: { HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '127.0.0.1,localhost' } };
  let guard = new CodexRequestGuard(options);
  try {
    const url = await guard.start();
    const registration = guard.registration();
    await guard.close();
    guard = new CodexRequestGuard({ ...options, route: registration.route });
    assert.equal(await guard.start(), url);
    const result = await fetch(url + '/responses/compact', { method: 'POST', body: JSON.stringify({ input: [] }) });
    assert.equal(result.status, 200);
    assert.equal(guard.stats.forwarded, 1);
  } finally {
    await guard.close();
    upstream.closeAllConnections();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
});

test('the detached desktop logs distinct size refusals in the normal scoped log store', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-codex-desktop-logs-'));
  const account = accountLogScope(path.join(root, 'personal')).account!;
  const logs = new LogService(root);
  const guard = new CodexRequestGuard({ upstream: 'http://127.0.0.1:1/v1', compression: false, budget: 256,
    onSizeRejected: createCodexDesktopSizeLogger({ root, account }) });
  const threads = [randomUUID(), randomUUID()], turns: string[] = [randomUUID(), randomUUID()];
  try {
    const url = await guard.start();
    for (let i = 0; i < threads.length; i++) {
      const result = await fetch(url + '/responses/compact', { method: 'POST', body: JSON.stringify({
        input: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'SYSTEM_MARKER' }] },
          { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'PRIVATE_PROMPT_MARKER'.repeat(30) }] }],
      }), headers: { 'thread-id': threads[i], 'x-codex-turn-metadata': JSON.stringify({ turn_id: turns[i], preserveOnlyTurnId: 'PRIVATE_METADATA_MARKER' }),
        authorization: 'Bearer PRIVATE_TOKEN_MARKER' } });
      assert.equal(result.status, 400);
      const { error } = await result.json();
      assert.equal(error.code, 'workbench_request_guard');
      assert.match(error.message, /204 字节以内/);
    }
    assert.equal(guard.stats.forwarded, 0);
    const filters = { code: 'CODEX_REQUEST_TOO_LARGE' };
    const deadline = Date.now() + 3000;
    let result = await logs.query(filters, { account });
    while (result.items.length < threads.length && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
      result = await logs.query(filters, { account });
    }
    assert.deepEqual(new Set(result.items.map(row => row.turnId)), new Set(turns));
    assert.equal(result.items.length, threads.length);
    for (const item of result.items) {
      assert.deepEqual(item.relatedIds, [threads[turns.indexOf(item.turnId!)]]);
      const { record } = await logs.get(item.id, { account });
      assert.equal(record?.outcome, 'rejected');
      const detail = record?.detail;
      assert(detail);
      const { kind, budgetBytes } = JSON.parse(detail);
      assert.equal(kind, 'compact');
      assert.equal(budgetBytes, 204);
      assert.doesNotMatch(detail, /PRIVATE_/);
    }
    assert.equal((await logs.query(filters, { account: accountLogScope(path.join(root, 'team')).account! })).items.length, 0);
  } finally {
    await guard.close();
    await logs.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
