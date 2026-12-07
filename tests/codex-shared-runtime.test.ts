import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgentRuntime } from '../src/core/agents';
import type { AgentRpc, RpcMessage } from '../src/core/rpc';
import type { AgentSession } from '../src/shared/types';
import { NativeDesktopControls } from '../src/renderer/native-desktop-controls';

class FixtureRpc extends EventEmitter implements AgentRpc {
  replies: RpcMessage[] = [];
  calls: { method: string; params: any }[] = [];
  reads = 0;
  onRead?: () => Promise<any>;
  onTurns?: (params: any) => Promise<any>;
  onItems?: (params: any) => Promise<any>;
  onResume?: () => void;
  policy: any = { approvalPolicy: 'never', sandbox: { type: 'dangerFullAccess' } };
  async request(method: string, params?: any) {
    this.calls.push({ method, params });
    if (method === 'configRequirements/read') return { requirements: null };
    if (method === 'account/read') return { requiresOpenaiAuth: false };
    if (method === 'thread/read') { this.reads++; return this.onRead?.() || { thread: this.thread('idle') }; }
    if (method === 'thread/turns/list') return this.onTurns?.(params) || { data: [] };
    if (method === 'thread/items/list') return this.onItems?.(params) || { data: [] };
    if (method === 'thread/resume') { this.onResume?.(); return { thread: this.thread('active'), ...this.policy }; }
    if (method === 'turn/start') { this.policy = { approvalPolicy: params.approvalPolicy, approvalsReviewer: params.approvalsReviewer, sandbox: params.sandboxPolicy }; return { turn: { id: 'turn' } }; }
    return {};
  }
  thread(status: string) { return { id: 'thread', path: 'C:/fixture/rollout.jsonl', status: { type: status }, turns: [] }; }
  notify() {}
  respond(id: number | string, result: unknown) { this.replies.push({ id, result }); }
  reject(id: number | string) { this.replies.push({ id, error: { code: -1, message: 'rejected' } }); }
  async close() {}
}
function setup() {
  const session = { id: 'session', provider: 'codex', purpose: 'work', cwd: 'C:/fixture', permissionMode: 'inherit', nativeId: 'thread', codexDesktop: true, nativeLive: true, status: 'idle', messages: [], approvals: [], sources: [] } as unknown as AgentSession;
  const runtime = new AgentRuntime(session, 'unused', { changed: () => {}, event: () => {}, done: () => {} }, { home: 'C:/fixture', sourceHome: 'C:/fixture', args: [], env: {}, sharedEndpoint: 'ws://unused', sharedApprovalRouting: true });
  const rpc = new FixtureRpc(), original = runtime.rpc;
  for (const name of original.eventNames()) for (const listener of original.listeners(name)) rpc.on(name, listener as (...args: any[]) => void);
  original.removeAllListeners(); runtime.rpc = rpc;
  return { session, runtime, rpc, emit: (method: string, params: any, id?: string) => rpc.emit('message', { method, params, ...(id ? { id } : {}) }) };
}
test('manual compact uses the existing shared thread and waits for both native completion events without sending a turn', async () => {
  const f = setup();
  try {
    await f.runtime.ensureStarted();
    f.session.status = 'error'; f.session.error = 'previous turn failed';
    const before = [...f.session.messages];
    let settled = false;
    const job = f.runtime.compactContext(() => false).finally(() => { settled = true; });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(f.rpc.calls.filter(item => item.method === 'thread/compact/start'), [{ method: 'thread/compact/start', params: { threadId: 'thread' } }]);
    assert.equal(f.session.contextCompacting, true);
    assert.equal(settled, false, 'the empty acknowledgement is not success');
    await assert.rejects(f.runtime.compactContext(() => false), /非空闲/);
    f.emit('turn/started', { threadId: 'thread', turn: { id: 'compact' } });
    f.emit('item/completed', { threadId: 'thread', turnId: 'compact', item: { type: 'contextCompaction' } });
    await Promise.resolve(); assert.equal(settled, false);
    f.emit('turn/completed', { threadId: 'thread', turn: { id: 'compact', status: 'completed' } });
    await job;
    assert.equal(f.session.contextCompacting, undefined);
    assert.equal(f.session.status, 'error'); assert.equal(f.session.error, 'previous turn failed');
    assert.deepEqual(f.session.messages, before);
    assert(!f.rpc.calls.some(item => item.method === 'turn/start' || item.method === 'turn/steer'));
  } finally { await f.runtime.close(); }
});
test('manual compact refuses a desktop turn not yet reflected in the local session', async () => {
  const f = setup();
  try {
    await f.runtime.ensureStarted();
    f.rpc.onRead = async () => ({ thread: f.rpc.thread('active') });
    await assert.rejects(f.runtime.compactContext(() => false), /未确认原生会话空闲/);
    assert(!f.rpc.calls.some(item => item.method === 'thread/compact/start'));
  } finally { await f.runtime.close(); }
});
test('joining mid-turn hydrates a prefix, replays authoritative completion, and excludes other threads', async () => {
  const f = setup();
  f.rpc.onResume = () => f.emit('item/agentMessage/delta', { threadId: 'other', itemId: 'foreign', delta: 'must not appear' });
  f.rpc.onTurns = async () => ({ data: [{ id: 'turn', status: 'inProgress' }] });
  f.rpc.onRead = async () => ({ thread: f.rpc.thread('active') });
  f.rpc.onItems = async () => {
    f.emit('item/agentMessage/delta', { threadId: 'thread', turnId: 'turn', itemId: 'reply', delta: 'tail' });
    f.emit('item/completed', { threadId: 'thread', turnId: 'turn', item: { id: 'reply', type: 'agentMessage', text: 'prefix tail' } });
    f.emit('turn/completed', { threadId: 'thread', turn: { id: 'turn' } });
    return { data: [{ turnId: 'turn', item: { id: 'reply', type: 'agentMessage', text: 'prefix ' } }] };
  };
  try { await f.runtime.ensureStarted(); assert.deepEqual(f.session.messages.map(m => m.text), ['prefix tail']); assert.equal(f.session.status, 'idle'); }
  finally { await f.runtime.close(); }
});

test('a joined desktop turn keeps one steer bubble when an echo arrives before or after acknowledgement', async () => {
  const f = setup();
  const events = (id: string, text: string) => f.emit('item/completed', {
    threadId: 'thread', turnId: 'turn', item: { id, type: 'userMessage', content: [{ type: 'text', text }] },
  });
  f.rpc.onTurns = async () => ({ data: [{ id: 'turn', status: 'inProgress' }] });
  f.rpc.onRead = async () => ({ thread: f.rpc.thread('active') });
  const request = f.rpc.request.bind(f.rpc);
  f.rpc.request = async (method, params) => {
    if (method !== 'turn/steer') return request(method, params);
    if (!f.session.messages.length) events('before-id', params.input[0].text);
    return { turnId: 'turn' };
  };
  try {
    await f.runtime.ensureStarted();
    const options = { userText: '继续', context: { workRecord: false, sourceHashes: {} } };
    await f.runtime.steer('turn', '继续\n\n模型上下文', options);
    assert.deepEqual(f.session.messages.map(m => [m.nativeItemId, m.userText, m.steering]), [['before-id', '继续', true]]);
    await f.runtime.steer('turn', '继续\n\n模型上下文', options);
    events('after-id', '继续\n\n模型上下文');
    events('after-id', '继续\n\n模型上下文');
    assert.deepEqual(f.session.messages.map(m => [m.nativeItemId, m.userText, m.steering]), [
      ['before-id', '继续', true], ['after-id', '继续', true],
    ]);
  } finally { await f.runtime.close(); }
});

test('a detached history resumes its exact private snapshot and forks before the next model turn', async () => {
  const f=setup(),snapshot='C:/private/sessions/detached/rollout-thread.jsonl',fork='C:/private/sessions/rollout-child.jsonl';
  delete f.session.codexDesktop;f.session.nativeLive=false;f.session.codexStorage='workbench';f.session.codexPrivateFork=true;
  (f.runtime as any).storage={home:'C:/private',sourceHome:'C:/fixture',args:[],env:{},resumePath:snapshot};
  const request=f.rpc.request.bind(f.rpc);
  f.rpc.request=async(method,params)=>{
    if(method==='thread/resume'||method==='thread/fork'){
      f.rpc.calls.push({method,params});
      return {thread:{id:method==='thread/resume'?'thread':'child',path:method==='thread/resume'?snapshot:fork},...f.rpc.policy};
    }
    return request(method,params);
  };
  try{
    await f.runtime.ensureStarted();assert.equal(f.session.nativeId,'child');assert.equal(f.session.nativeSourceId,'thread');assert.equal(f.session.codexPrivateFork,undefined);
    assert.equal(f.rpc.calls.find(c=>c.method==='thread/resume')!.params.path,snapshot);
    assert.equal(f.rpc.calls.find(c=>c.method==='thread/fork')!.params.threadId,'thread');
    assert.equal(f.rpc.calls.filter(c=>c.method==='turn/start').length,0);
    await f.runtime.prompt('继续工作');assert.equal(f.rpc.calls.find(c=>c.method==='turn/start')!.params.threadId,'child');
    assert.equal(f.session.nativePath,fork);assert.equal(f.rpc.calls.filter(c=>c.method==='thread/start').length,0);
  }finally{await f.runtime.close();}
});

test('private continuation refuses a stale resume path instead of writing to the original desktop thread',async()=>{
  const f=setup();delete f.session.codexDesktop;f.session.nativeLive=false;f.session.codexPrivateFork=true;
  (f.runtime as any).storage={home:'C:/private',sourceHome:'C:/fixture',args:[],env:{},resumePath:'C:/private/frozen.jsonl'};
  try{
    await assert.rejects(f.runtime.ensureStarted(),/未能核对独立副本/);
    assert.equal(f.rpc.calls.filter(c=>['thread/fork','turn/start'].includes(c.method)).length,0);assert.equal(f.session.nativeId,'thread');
  }finally{await f.runtime.close();}
});
test('an idle authoritative snapshot releases a joined turn even if its completion notification was missed', async () => {
  const f = setup();
  try { await f.runtime.ensureStarted(); assert.equal(f.session.status, 'idle'); assert.equal(f.session.desktopSyncPending, false); }
  finally { await f.runtime.close(); }
});

test('desktop resume paginates over 8 MiB and only reloads turns beyond the persisted checkpoint', async () => {
  const history = Array.from({ length: 27 }, (_, turn) => ({
    id: 'turn-' + turn, status: 'completed',
    items: Array.from({ length: turn < 9 ? 13 : 12 }, (_, item) => ({
      id: `item-${turn}-${item}`, type: 'agentMessage', text: 'x'.repeat(29 * 1024),
    })),
  }));
  const size = Buffer.byteLength(JSON.stringify(history));
  assert(size > 8 * 1024 * 1024);
  assert.equal(history.flatMap(turn => turn.items).length, 333);
  const configure = (f: ReturnType<typeof setup>) => {
    f.rpc.onTurns = async ({ cursor, itemsView }) => {
      assert.equal(itemsView, 'notLoaded');
      const start = Number(cursor || 0), rows = [...history].reverse().slice(start, start + 5);
      return { data: rows.map(({ id, status }) => ({ id, status })), nextCursor: start + 5 < history.length ? String(start + 5) : null };
    };
    f.rpc.onItems = async ({ cursor, turnId, limit }) => {
      assert.equal(limit, 1);
      const { items } = history.find(turn => turn.id === turnId)!;
      const index = Number(cursor || 0);
      return { data: [{ turnId, item: items[index] }], nextCursor: index + 1 < items.length ? String(index + 1) : null };
    };
  };
  const checkTransport = (f: ReturnType<typeof setup>) => {
    assert.equal(f.rpc.calls.find(call => call.method === 'thread/resume')?.params.excludeTurns, true);
    assert(f.rpc.calls.filter(call => call.method === 'thread/read').every(call => call.params.includeTurns === false));
    assert(!f.rpc.calls.some(call => call.method === 'turn/start'));
  };
  const initial = setup(); configure(initial);
  try {
    await initial.runtime.ensureStarted();
    checkTransport(initial);
    assert.equal(initial.session.desktopSyncPending, false);
    assert.equal(initial.session.messages.length, 333);
    assert.equal(initial.session.messages[0].id, 'item-0-0');
    assert.equal(initial.session.messages.at(-1)?.nativeTurnId, 'turn-26');
    assert.equal(initial.session.codexHistoryCheckpoint?.completedTurnIds.length, 27);
    const resumed = setup();
    const localReceipt = { id: 'local', role: 'user' as const, text: '本机输入', createdAt: 'now' };
    resumed.session.messages = [...initial.session.messages, localReceipt];
    resumed.session.codexHistoryCheckpoint = initial.session.codexHistoryCheckpoint;
    history.splice(-1, 1, { id: 'edited-turn', status: 'completed', items: [{ id: 'edited', type: 'agentMessage', text: '回退后的新回复' }] });
    configure(resumed);
    try {
      await resumed.runtime.ensureStarted();
      checkTransport(resumed);
      const readTurns = new Set(resumed.rpc.calls.filter(call => call.method === 'thread/items/list').map(call => call.params.turnId));
      assert.deepEqual([...readTurns], ['edited-turn', 'turn-25']);
      assert.equal(resumed.session.messages.some(message => message.nativeTurnId === 'turn-26'), false);
      assert(resumed.session.messages.includes(localReceipt));
      assert.equal(resumed.session.messages.find(message => message.id === 'edited')?.text, '回退后的新回复');
      assert.equal(resumed.session.codexHistoryCheckpoint?.completedTurnIds.at(-1), 'edited-turn');
    } finally { await resumed.runtime.close(); }
  } finally { await initial.runtime.close(); }
});

test('older desktop app servers fall back to one complete turn per page when item pagination is unsupported', async () => {
  const f = setup();
  f.rpc.onTurns = async ({ itemsView, limit }) => {
    if (itemsView === 'full') assert.equal(limit, 1);
    return { data: [{ id: 'turn', status: 'completed', itemsView,
      items: itemsView === 'full' ? [{ id: 'reply', type: 'agentMessage', text: '上一轮回复' }] : [] }] };
  };
  f.rpc.onItems = async () => { throw Object.assign(new Error('method not found'), { code: -32601 }); };
  try {
    await f.runtime.ensureStarted();
    assert.equal(f.session.messages[0]?.text, '上一轮回复');
    assert(f.rpc.calls.filter(call => call.method === 'thread/read').every(call => call.params.includeTurns === false));
  } finally { await f.runtime.close(); }
});

test('an in-progress turn reloads only items after its confirmed prefix on the next poll', async () => {
  const f = setup();
  let complete = false;
  f.rpc.onTurns = async () => ({ data: [{ id: 'turn', status: complete ? 'completed' : 'inProgress' }] });
  f.rpc.onRead = async () => ({ thread: f.rpc.thread(complete ? 'idle' : 'active') });
  f.rpc.onItems = async ({ cursor, turnId }) => {
    if (!cursor) return { data: [{ turnId, completedAtMs: 1000, item: { id: 'input', type: 'userMessage', content: [{ type: 'text', text: '原始输入' }] } }], nextCursor: 'after-input' };
    if (complete) assert.deepEqual(cursor, { type: 'item', itemId: 'input' });
    return { data: [{ turnId, item: { id: 'reply', type: 'agentMessage', text: complete ? '最终回复' : '仍在生成' } }] };
  };
  try {
    await f.runtime.ensureStarted();
    assert.deepEqual(f.session.messages.map(message => message.text), ['原始输入', '仍在生成']);
    assert.deepEqual(f.session.codexHistoryCheckpoint?.completedTurnIds, []);
    complete = true;
    const deadline = Date.now() + 3000;
    while (f.session.desktopSyncPending && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(f.session.desktopSyncPending, false);
    assert.deepEqual(f.session.messages.map(message => message.text), ['原始输入', '最终回复']);
    assert.deepEqual(f.session.codexHistoryCheckpoint?.completedTurnIds, ['turn']);
    assert.equal(f.rpc.calls.filter(call => call.method === 'thread/items/list' && !call.params.cursor).length, 1);
  } finally { await f.runtime.close(); }
});

test('compressed desktop rollouts resume by ID, validate the logical path and preserve the actual transcript source', async () => {
  const f = setup();
  (f.runtime as any).storage.resumePath = 'C:/fixture/rollout.jsonl.zst';
  try {
    await f.runtime.ensureStarted();
    const resume = f.rpc.calls.find(call => call.method === 'thread/resume')!;
    assert.equal(resume.params.threadId, 'thread');
    assert.equal(Object.hasOwn(resume.params, 'path'), false);
    assert.equal(f.session.nativePath, 'C:/fixture/rollout.jsonl.zst');
    assert.equal(f.session.desktopSyncState, 'connected');
    assert.equal(f.rpc.calls.filter(call => ['thread/start', 'thread/fork'].includes(call.method)).length, 0);
  } finally { await f.runtime.close(); }
});

test('compressed history never bypasses the shared thread identity or path checks', async () => {
  for (const changes of [{ id: 'foreign' }, { path: 'C:/other/rollout.jsonl' }]) {
    const f = setup();
    (f.runtime as any).storage.resumePath = 'C:/fixture/rollout.jsonl.zst';
    const thread = f.rpc.thread.bind(f.rpc);
    f.rpc.thread = status => ({ ...thread(status), ...changes });
    try { await assert.rejects(f.runtime.ensureStarted(), /没有继续写原来的会话文件/); }
    finally { await f.runtime.close(); }
  }
});
test('observer approvals never generate a decision; routed resolved requests expire', async () => {
  const f = setup();
  try {
    await f.runtime.ensureStarted();
    const params = { threadId: 'thread', turnId: 'turn', itemId: 'cmd', command: 'fixture' };
    f.emit('item/commandExecution/requestApproval', params, 'unrouted');
    assert.equal(f.rpc.replies.length, 0); assert.equal(f.session.approvals.length, 0); assert.equal(f.session.desktopWaitingApproval, true);
    f.emit('item/commandExecution/requestApproval', params, 'wb-approval:one');
    assert.equal(f.session.approvals.length, 1); const id = f.session.approvals[0].id;
    f.emit('serverRequest/resolved', { threadId: 'thread', requestId: 'wb-approval:one' });
    assert.equal(f.session.approvals.length, 0); assert.throws(() => f.runtime.answer(id, 'accept'), /过期/); assert.equal(f.rpc.replies.length, 0);
  } finally { await f.runtime.close(); }
});
test('failed snapshot remains visibly pending; late reconciliation cannot revive a closed runtime', async () => {
  const f = setup(); let complete: ((value: any) => void) | undefined;
  f.rpc.onRead = async () => { if (f.rpc.reads === 1) throw Error('temporary'); return new Promise(resolve => { complete = resolve; }); };
  try {
    await f.runtime.ensureStarted(); assert.equal(f.session.desktopSyncPending, true);
    await new Promise(resolve => setTimeout(resolve, 1100)); assert(complete);
    await f.runtime.close(); complete!({ thread: { ...f.rpc.thread('idle'), turns: [{ items: [{ id: 'late', type: 'agentMessage', text: 'late' }] }] } });
    await new Promise(resolve => setImmediate(resolve)); assert.equal(f.session.messages.length, 0); assert.equal(f.session.desktopSyncPending, false);
  } finally { await f.runtime.close(); }
});
test('snapshot plan items preserve UI identity when live deltas and completion arrive', async () => {
  const f = setup();
  f.session.messages.push({ id: 'native:plan', role: 'assistant', text: '前半', createdAt: 'now' });
  try {
    await f.runtime.ensureStarted(); f.emit('item/plan/delta', { threadId: 'thread', itemId: 'plan', delta: '后半' });
    f.emit('item/completed', { threadId: 'thread', item: { id: 'plan', type: 'plan', text: '完整方案' } });
    assert.equal(f.session.messages[0].id, 'native:plan'); assert.equal(f.session.proposedPlan?.messageId, 'native:plan'); assert.equal(f.session.messages.length, 1);
  } finally { await f.runtime.close(); }
});

test('idle native forks recover missing projections without recapturing a later boundary', async () => {
  const f = setup(), request = f.rpc.request.bind(f.rpc);
  let ready = false, forks = 0, captures = 0;
  f.rpc.request = async (method, params) => {
    if (method === 'thread/turns/list' && params.limit === 1) { ready = true; return { data: [] }; }
    if (method === 'thread/fork') {
      forks++;
      if (!ready) throw Error('failed to prepare paginated fork: missing projection state for paginated thread thread');
      return { thread: { id: 'child', path: 'C:/fixture/child.jsonl' } };
    }
    return request(method, params);
  };
  try {
    const child = await f.runtime.forkCodexThread(() => captures++);
    assert.equal(child.id, 'child'); assert.equal(child.desktop, true);
    assert.equal(forks, 2); assert.equal(captures, 1);
    assert.equal(f.session.nativeId, 'thread'); assert.equal(f.session.status, 'idle');
  } finally { await f.runtime.close(); }
});

test('parent starting a new turn during fork repair cancels retry even if that turn already ended', async () => {
  const f = setup(), request = f.rpc.request.bind(f.rpc);
  let forks = 0;
  f.rpc.request = async (method, params) => {
    if (method === 'thread/turns/list' && params.limit === 1) {
      f.emit('turn/started', { threadId: 'thread', turn: { id: 'new-turn' } });
      f.emit('turn/completed', { threadId: 'thread', turn: { id: 'new-turn' } });
      return { data: [] };
    }
    if (method === 'thread/fork') { forks++; throw Error('failed to prepare paginated fork: missing projection state for paginated thread thread'); }
    return request(method, params);
  };
  try {
    await assert.rejects(f.runtime.forkCodexThread(), /父会话状态已改变/);
    assert.equal(forks, 1); assert.equal(f.session.status, 'idle');
  } finally { await f.runtime.close(); }
});

test('resume failures identify the stage and do not leave the parent permanently starting', async () => {
  const f = setup();
  f.rpc.onResume = () => { throw Error('no rollout found for thread id thread'); };
  try {
    await assert.rejects(f.runtime.forkCodexThread(), /恢复父会话[\s\S]*no rollout found/);
    assert.equal(f.session.status, 'error');
    assert(!f.rpc.calls.some(call => call.method === 'thread/fork'));
  } finally { await f.runtime.close(); }
});

test('streamed commentary and final answers retain their phases without replacing native identities', async () => {
  const f = setup();
  try {
    await f.runtime.ensureStarted();
    f.emit('item/started', { threadId: 'thread', item: { id: 'progress', type: 'agentMessage', phase: 'commentary' } });
    f.emit('item/agentMessage/delta', { threadId: 'thread', itemId: 'progress', delta: 'checking' });
    f.emit('item/completed', { threadId: 'thread', item: { id: 'progress', type: 'agentMessage', text: 'checking' } });
    f.session.messages.push({ id: 'native:final', role: 'assistant', text: 'result', createdAt: 'now' });
    f.emit('item/started', { threadId: 'thread', item: { id: 'final', type: 'agentMessage', phase: 'final_answer' } });
    assert.equal(f.session.messages[1].text, 'result', 'a late start must not erase hydrated text');
    f.emit('item/agentMessage/delta', { threadId: 'thread', itemId: 'final', delta: ' continued' });
    f.emit('item/completed', { threadId: 'thread', item: { id: 'final', type: 'agentMessage', text: 'result continued', phase: 'final_answer' } });
    assert.deepEqual(f.session.messages.map(m => [m.id, m.text, m.phase]), [['progress', 'checking', 'commentary'], ['native:final', 'result continued', 'final_answer']]);
    f.emit('item/completed', { threadId: 'thread', item: { id: 'old', type: 'agentMessage', text: 'legacy', phase: null } });
    assert.equal(f.session.messages[2].phase, undefined);
  } finally { await f.runtime.close(); }
});
test('changing a loaded shared thread applies permissions on the next turn without interrupting or replacing it', async () => {
  const f = setup(); f.session.permissionMode = 'review';
  try {
    await f.runtime.ensureStarted();
    f.emit('turn/completed', { threadId: 'thread', turn: { id: 'previous' } });
    assert.equal(await f.runtime.prompt('task'), true);
    const start = f.rpc.calls.find(call => call.method === 'turn/start')!;
    assert.equal(start.params.threadId, 'thread'); assert.equal(start.params.approvalPolicy, 'on-request'); assert.equal(start.params.approvalsReviewer, 'user');
    assert.equal(start.params.sandboxPolicy.type, 'workspaceWrite'); assert.equal(f.session.permissions?.approval, 'on-request');
    assert.equal(f.rpc.calls.filter(call => ['turn/interrupt', 'thread/start', 'thread/fork'].includes(call.method)).length, 0);
  } finally { await f.runtime.close(); }
});
test('native controls offer explicit recovery and read-only status without exposing approval buttons', () => {
  const f = setup(); f.session.status = 'error'; f.session.desktopSyncPending = true; f.session.desktopWaitingApproval = true;
  const html = renderToStaticMarkup(React.createElement(NativeDesktopControls, { session: f.session, run: () => {} }));
  assert.match(html, /恢复同步/); assert.match(html, /正在补齐 Codex 桌面版 对话/); assert.match(html, /发起任务的窗口/); assert.doesNotMatch(html, /允许本次|拒绝/);
  f.session.closedAt = 'now'; assert.equal(renderToStaticMarkup(React.createElement(NativeDesktopControls, { session: f.session, run: () => {} })), '');
});

test('native controls restore idle associations for either provider and suppress recovery while connected', () => {
  const f = setup(); f.session.status='idle';
  const render=()=>renderToStaticMarkup(React.createElement(NativeDesktopControls,{session:f.session,run:()=>{}}));
  assert.match(render(),/尚未与 Codex 桌面版同步/);assert.match(render(),/恢复同步/);
  f.session.desktopSyncState='connected';assert.match(render(),/同步中/);assert.doesNotMatch(render(),/恢复同步/);
  f.session.codexDesktop=false;f.session.provider='cursor';f.session.cursorNative={managed:true,descriptorFile:'fixture'};f.session.desktopSyncState='disconnected';
  assert.match(render(),/记录未连接/);assert.match(render(),/重新读取/);assert.match(render(),/尚未通过完整历史、上下文压缩与恢复的一致性验证/);assert.doesNotMatch(render(),/同步中|恢复同步|CLI 请求失败/);
  f.session.nativeId=undefined;assert.doesNotMatch(render(),/重新读取/);
});

test('a successful owned shared turn schedules native compact at 800,000 raw bytes', async () => {
  const f = setup();
  const active = { threadId: 'thread', turnId: 'turn' };
  const size = { ...active, budget: 1_000_000, inputBytes: 800_000 };
  const complete = (status: string) => f.emit('turn/completed', { threadId: 'thread', turn: { id: 'turn', status } });
  const jobs = () => f.rpc.calls.filter(call => call.method === 'thread/compact/start');
  try {
    await f.runtime.ensureStarted();
    f.emit('turn/started', { threadId: 'thread', turn: { id: 'turn' } });
    f.emit('workbench/requestSize', size);
    complete('completed');
    assert.equal(jobs().length, 0, 'only the sender schedules maintenance');

    assert.equal(await f.runtime.prompt('under'), true);
    f.emit('workbench/requestSize', { ...size, inputBytes: 799_999 });
    f.emit('workbench/requestSize', { ...size, turnId: 'stale' });
    f.emit('workbench/requestSize', { ...size, threadId: 'different' });
    complete('completed');
    assert.equal(jobs().length, 0);

    assert.equal(await f.runtime.prompt('interrupted'), true);
    f.emit('workbench/requestSize', size);
    complete('interrupted');
    assert.equal(jobs().length, 0);

    assert.equal(await f.runtime.prompt('at threshold'), true);
    f.emit('workbench/requestSize', size);
    assert.equal(jobs().length, 0, 'the original turn still owns execution');
    complete('completed');
    assert.deepEqual(jobs(), [{ method: 'thread/compact/start', params: { threadId: 'thread' } }]);
    assert.equal(f.session.contextCompacting, true);
    f.emit('turn/started', { threadId: 'thread', turn: { id: 'compact' } });
    f.emit('item/completed', { threadId: 'thread', turnId: 'compact', item: { type: 'contextCompaction' } });
    f.emit('turn/completed', { threadId: 'thread', turn: { id: 'compact', status: 'completed' } });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(f.session.contextCompacting, undefined);
    assert.equal(f.session.status, 'idle');
    assert.equal(jobs().length, 1);
  } finally { await f.runtime.close(); }
});
