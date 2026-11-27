import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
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
