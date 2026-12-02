import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { CodexAutoCompaction } from '../src/core/codex-auto-compaction';
import type { CodexRequestGuard, GuardUploadCheck } from '../src/core/codex-request-guard';
import type { AgentRpc } from '../src/core/rpc';

class RequestChecks {
  checks = new Set<GuardUploadCheck>();
  beforeUpload(check: GuardUploadCheck) {
    this.checks.add(check);
    return () => { this.checks.delete(check); };
  }
  send(threadId: string, body: Buffer) {
    return [...this.checks].map(check => check(threadId, body));
  }
}
class Rpc extends EventEmitter implements AgentRpc {
  calls: { method: string; params: any }[] = [];
  fail?: any; idle = false;
  async request(method: string, params: any) {
    this.calls.push({ method, params });
    if (method === 'thread/compact/start' && this.fail) throw this.fail;
    return method === 'thread/read' ? { thread: { status: { type: this.idle ? 'idle' : 'active' } } } : {};
  }
  notify() {} respond() {} reject() {} async close() {}
}
function setup(timeout?: number) {
  const rpc = new Rpc();
  const compact = new CodexAutoCompaction(undefined, rpc, () => 'a', timeout);
  const event = (method: string, extra: any = {}, threadId = 'a') => compact.handle(method, { threadId, ...extra });
  const begin = (id = 'compact-1') => event('turn/started', { turn: { id } });
  const item = (id = 'compact-1') => event('item/completed', { turnId: id, item: { id: 'compacted', type: 'contextCompaction' } });
  const end = (id = 'compact-1', status = 'completed') => event('turn/completed', { turn: { id, status } });
  return { rpc, compact, event, begin, item, end };
}

test('explicit automatic compaction waits for both native events and ignores duplicate completions', async () => {
  const f = setup();
  try {
    assert(f.compact.canStartAutomatic());
    const result = f.compact.startAutomatic('user-turn')!; let finished = false; void result.then(() => { finished = true; });
    await Promise.resolve(); assert.equal(finished, false); assert.equal(f.rpc.calls.length, 1);
    assert.equal(f.compact.canStartAutomatic(), false);
    assert.equal(f.compact.startAutomatic('user-turn'), undefined);
    assert.equal(f.event('turn/completed', { turn: { id: 'user-turn', status: 'completed' } }), true);
    f.begin(); f.end(); await Promise.resolve(); assert.equal(finished, false);
    f.item(); assert.equal((await result).status, 'completed');
    assert.equal(f.end(), true, 'duplicate compact completions stay out of user accounting');
    await f.compact.assertReady();
    assert(f.compact.canStartAutomatic());
  } finally { f.compact.close(); }
});

test('a shared guard invokes only the request check for the matching native thread', async () => {
  const checks = new RequestChecks(), guard = checks as unknown as CodexRequestGuard, rpc = new Rpc();
  const seen: [string, Buffer | undefined][] = [];
  const record: GuardUploadCheck = (threadId, body) => { seen.push([threadId, body]); return Promise.resolve(); };
  const first = new CodexAutoCompaction(guard, rpc, () => 'a', undefined, record);
  const other = new CodexAutoCompaction(guard, rpc, () => 'b', undefined, record);
  try {
    const body = Buffer.from('{}');
    assert.deepEqual(checks.send('c', body), [undefined, undefined]);
    await Promise.all(checks.send('b', body));
    assert.deepEqual(seen, [['b', body]]);
    assert.equal(rpc.calls.length, 0, 'the runtime owns the decision to start compaction');
    other.close();
    assert.equal(checks.checks.size, 1);
    await Promise.all(checks.send('b', body));
    assert.deepEqual(seen, [['b', body]], 'closing a controller detaches its check');
  } finally { other.close(); first.close(); }
  assert.equal(checks.checks.size, 0);
});

test('a failed compaction allows the runtime to initiate a distinct operation', async () => {
  const f = setup();
  try {
    const job = f.compact.startAutomatic('user-turn')!;
    f.begin(); f.end('compact-1', 'failed');
    assert.equal((await job).status, 'failed'); await f.compact.assertReady();
    const next = f.compact.startAutomatic('next-user-turn')!; assert(next);
    f.compact.close(); assert.equal((await next).status, 'closed');
    assert.equal(f.compact.canStartAutomatic(), false);
  } finally { f.compact.close(); }
});

test('native maintenance from another caller passes through and manual compaction needs no guard', async () => {
  const f = setup();
  try {
    assert.equal(f.item('native-auto'), false);
    assert.equal(f.rpc.calls.length, 0);
    const job = f.compact.startManual()!;
    assert.deepEqual(f.rpc.calls[0], { method: 'thread/compact/start', params: { threadId: 'a' } });
    assert.equal(f.begin(), true);
    assert.equal(f.compact.activeTurnId, undefined);
    assert.equal(f.event('item/started', { turnId: 'compact-1', item: { type: 'contextCompaction' } }), true);
    assert.equal(f.compact.activeTurnId, 'compact-1');
    assert.equal(await f.compact.cancel(), true);
    assert.deepEqual(f.rpc.calls[1], { method: 'turn/interrupt', params: { threadId: 'a', turnId: 'compact-1' } });
    f.end('compact-1', 'interrupted'); assert.equal((await job).status, 'failed');
    await f.compact.assertReady();
  } finally { f.compact.close(); }
});

test('unsupported compact RPC disables further attempts on this connection without blocking chat', async () => {
  const f = setup(); f.rpc.fail = Object.assign(Error('Method not found'), { code: -32601 });
  try {
    assert.equal((await f.compact.startAutomatic('user-turn')!).status, 'failed'); await f.compact.assertReady();
    assert.equal(f.compact.startAutomatic('next-user-turn'), undefined);
    assert.equal(f.compact.startManual(), undefined);
    assert.equal(f.rpc.calls.length, 1);
  } finally { f.compact.close(); }
});

test('timeout never assumes cancellation: block until native completion or an acknowledged idle read', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = setup(1000);
  try {
    const job = f.compact.startAutomatic('user-turn')!; await Promise.resolve(); f.begin();
    t.mock.timers.tick(1001); assert.equal((await job).status, 'uncertain');
    assert(f.rpc.calls.some(call => call.method === 'turn/interrupt'));
    await assert.rejects(f.compact.assertReady(), /尚未确认/);
    f.end('compact-1', 'interrupted'); await f.compact.assertReady();
  } finally { f.compact.close(); }
});

test('ambiguous start cannot be cleared by an idle read or followed by another compact', async () => {
  const f = setup(); f.rpc.fail = Error('connection lost'); f.rpc.idle = true;
  try {
    assert.equal((await f.compact.startAutomatic('user-turn')!).status, 'uncertain');
    await assert.rejects(f.compact.assertReady(), /尚未确认/);
    assert(!f.rpc.calls.some(call => call.method === 'thread/read'));
    assert.equal(f.compact.startAutomatic('next-user-turn'), undefined);
    f.begin(); f.item(); f.end(); await f.compact.assertReady();
  } finally { f.compact.close(); }
});

test('acknowledged timeout can reconcile idle state while old user events cannot clear the barrier', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = setup(1000);
  try {
    const job = f.compact.startAutomatic('user-turn')!; await Promise.resolve();
    f.begin();
    t.mock.timers.tick(1001); assert.equal((await job).status, 'uncertain');
    f.event('turn/started', { turn: { id: 'user-turn' } });
    f.event('turn/completed', { turn: { id: 'user-turn', status: 'completed' } });
    await assert.rejects(f.compact.assertReady(), /尚未确认/);
    f.rpc.idle = true; await f.compact.assertReady();
    assert(f.rpc.calls.some(call => call.method === 'thread/read'));
  } finally { f.compact.close(); }
});
