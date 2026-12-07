import assert from 'node:assert/strict';
import type { ChildProcessByStdio } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough, type Readable } from 'node:stream';
import { setImmediate, setTimeout } from 'node:timers/promises';
import test from 'node:test';
import { parseWeLinkQr, WeLinkAuth } from '../src/core/welink-auth';
import { weLinkCommandFailure, WeLinkCli } from '../src/core/welink-cli';

function fixtureQr() {
  const size = 29;
  const modules = Array.from({ length: size }, (_, row) => Array.from({ length: size }, (_, column) => {
    const finder = (row < 7 && (column < 7 || column >= size - 7)) || (row >= size - 7 && column < 7);
    return finder || (row * 3 + column) % 7 === 0 ? '1' : '0';
  }).join(''));
  const blank = '0'.repeat(size + 6);
  const padded = [blank, blank, ...modules.map(row => '000' + row + '000'), blank, blank, blank];
  const border = '+' + '-'.repeat(size + 9) + '+';
  const rows: string[] = [];
  for (let index = 0; index < padded.length; index += 2) {
    const top = padded[index];
    const bottom = padded[index + 1];
    rows.push('|' + Array.from(top, (value, column) => [' ', '▄', '▀', '█'][Number(value) * 2 + Number(bottom[column])]).join('') + '|');
  }
  const white = '0'.repeat(size + 8);
  return { art: [border, ...rows, border].join('\r\n') + '\r\n', matrix: [
    white, white, white, white, ...modules.map(row => '0000' + row + '0000'), white, white, white, white,
  ] };
}

class FakeChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  kills: string[] = [];

  kill(signal: string) {
    this.kills.push(signal);
    return true;
  }

  close(code: number | null) {
    this.emit('close', code);
  }

  use() {
    return this as unknown as ChildProcessByStdio<null, Readable, Readable>;
  }
}

test('the CLI terminal frame becomes an exact square matrix with a white quiet zone', () => {
  const { art, matrix } = fixtureQr();
  assert.deepEqual(parseWeLinkQr('WeLink QR Code Login\r\n' + art + 'https://login.invalid/private\r\n'), matrix);
  assert.equal(parseWeLinkQr(art.split('\r\n').slice(0, -2).join('\r\n')), undefined);
  assert.equal(parseWeLinkQr(art.replace('▀', 'X')), undefined);
  assert.equal(parseWeLinkQr('https://login.invalid/private'), undefined);
});

test('local status is checked first and a cached credential needs an authenticated CLI read', async () => {
  const calls: string[][] = [];
  let signedOut = true;
  const cli = new WeLinkCli(async args => {
    calls.push(args);
    if (args[0] === 'auth') return signedOut ? 'Credentials:\r\n  Status:       not authenticated\r\n' : '  User Token: expired (will auto-refresh on next request)';
    return '{"resultCode":"0","respData":{"chatInfo":[]}}';
  });
  const auth = new WeLinkAuth({ verify: signal => cli.verifyLogin(signal) });
  assert.deepEqual(await auth.check(), { state: 'login-required' });
  assert.deepEqual(calls, [['auth', 'status']]);
  signedOut = false;
  assert.deepEqual(await auth.check(), { state: 'authenticated' });
  assert.deepEqual(calls.slice(1), [['auth', 'status'], ['im', 'query-recent-conversation', '--count', '1']]);
  signedOut = true;
  assert.deepEqual(await auth.check(), { state: 'login-required' });
});

test('availability, permission and network failures do not request a QR login', async () => {
  for (const [diagnostic, code, reason] of [
    ['', 'ENOENT', 'unavailable'],
    ['Forbidden', 403, 'forbidden'],
    ['Token expired, refreshing...\nFailed to connect', 1, 'network'],
    ['The following arguments were not expected: login', 109, 'unsupported'],
  ] as const) {
    const auth = new WeLinkAuth({ verify: async () => { throw weLinkCommandFailure(diagnostic, code); } });
    assert.deepEqual(await auth.check(), { state: 'error', reason });
  }
});

test('login verification accepts the WeLink CLI IM envelope and still rejects failed or incomplete replies', async () => {
  let response: unknown;
  const cli = new WeLinkCli(async args => args[0] === 'auth' ? '  User Token: valid' : JSON.stringify(response));
  const auth = new WeLinkAuth({ verify: signal => cli.verifyLogin(signal) });

  response = { app_service_id: '1', conversation_info: [], error: { error_code: 'IM.0000', error_msg: 'success' } };
  assert.deepEqual(await auth.check(), { state: 'authenticated' });

  response = { app_service_id: '1', error: { error_code: 'IM.0000', error_msg: 'success' } };
  assert.deepEqual(await auth.check(), { state: 'error', reason: 'unsupported' });

  response = { conversation_info: [], error: { error_code: '401', error_msg: 'Unauthorized' } };
  assert.deepEqual(await auth.check(), { state: 'login-required' });

  response = { conversation_info: [], error: { error_code: 'IM.9999', error_msg: 'Request failed' } };
  assert.deepEqual(await auth.check(), { state: 'error', reason: 'failed' });
});

test('QR polling returns only the matrix and verification must succeed before authentication', async () => {
  const child = new FakeChild();
  const verify = Promise.withResolvers<void>();
  let launchCount = 0;
  const auth = new WeLinkAuth({
    find: async () => 'fixture',
    launch: () => { launchCount++; return child.use(); },
    verify: () => verify.promise,
  });
  assert.deepEqual(auth.start(), { state: 'starting' });
  assert.deepEqual(auth.start(), { state: 'starting' });
  await setImmediate();
  assert.equal(launchCount, 1);
  const { art, matrix } = fixtureQr();
  const split = art.indexOf('▀');
  const glyphBytes = Buffer.from(art.slice(split));
  child.stdout.write(art.slice(0, split));
  child.stdout.write(glyphBytes.subarray(0, 1));
  assert.equal(auth.status().state, 'starting');
  child.stdout.write(glyphBytes.subarray(1));
  child.stdout.write('If QR code is not displayed correctly, open this URL to scan:\r\nhttps://login.invalid/private\r\n');
  const qr = auth.status();
  assert.equal(qr.state, 'qr');
  assert.deepEqual(qr.matrix, matrix);
  assert.ok(qr.expiresAt > Date.now());
  assert.doesNotMatch(JSON.stringify(await auth.check()), /private|https:/);
  child.stdout.write('Login successful. Credentials cached.\r\n');
  child.close(0);
  await setImmediate();
  assert.deepEqual(auth.status(), { state: 'verifying' });
  verify.resolve();
  await setImmediate();
  assert.deepEqual(auth.status(), { state: 'authenticated' });
});

test('an exit-zero login whose protected read reports signed out becomes a retryable failure', async () => {
  const child = new FakeChild();
  const auth = new WeLinkAuth({
    find: async () => 'fixture', launch: () => child.use(),
    verify: async () => { throw weLinkCommandFailure('Error: Not logged in. Please run: welink-cli auth login'); },
  });
  auth.start();
  await setImmediate();
  child.close(0);
  await setImmediate();
  assert.deepEqual(auth.status(), { state: 'error', reason: 'failed' });
});

test('expiry clears the QR and refresh waits for the previous child to close', async () => {
  const children: FakeChild[] = [];
  const auth = new WeLinkAuth({
    find: async () => 'fixture',
    launch: () => { const child = new FakeChild(); children.push(child); return child.use(); },
    qrTtlMs: 10,
  });
  auth.start();
  await setImmediate();
  children[0].stdout.write(fixtureQr().art);
  assert.equal(auth.status().state, 'qr');
  await setTimeout(20);
  assert.deepEqual(auth.status(), { state: 'expired' });
  assert.deepEqual(children[0].kills, ['SIGKILL']);
  assert.deepEqual(auth.restart(), { state: 'starting' });
  await setImmediate();
  assert.equal(children.length, 1);
  children[0].close(null);
  await setImmediate();
  assert.equal(children.length, 2);
  children[1].stdout.write(fixtureQr().art);
  assert.deepEqual(auth.cancel(), { state: 'cancelled' });
  assert.deepEqual(children[1].kills, ['SIGKILL']);
  children[1].close(null);
  await setImmediate();
  assert.deepEqual(auth.status(), { state: 'cancelled' });
});

test('the CLI can report QR expiry before the local expiry timer', async () => {
  const child = new FakeChild();
  const auth = new WeLinkAuth({ find: async () => 'fixture', launch: () => child.use() });
  auth.start();
  await setImmediate();
  child.stdout.write(fixtureQr().art);
  child.stderr.write('QR code scan timeout, please try again');
  child.close(1);
  await setImmediate();
  assert.deepEqual(auth.status(), { state: 'expired' });
});

test('the login client rejects unsupported QR output and bounds output with a hard cap', async () => {
  for (const [output, reason] of [
    ['If QR code is not displayed correctly, open this URL to scan:\nhttps://login.invalid/private', 'qr-unreadable'],
    ['x'.repeat(129 * 1024), 'failed'],
  ] as const) {
    const child = new FakeChild();
    const auth = new WeLinkAuth({ find: async () => 'fixture', launch: () => child.use() });
    auth.start();
    await setImmediate();
    child.stdout.write(output);
    assert.deepEqual(child.kills, ['SIGKILL']);
    child.close(null);
    await setImmediate();
    assert.deepEqual(auth.status(), { state: 'error', reason });
  }
});
