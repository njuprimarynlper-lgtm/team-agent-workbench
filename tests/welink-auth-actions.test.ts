import assert from 'node:assert/strict';
import test from 'node:test';
import { WeLinkAuthActions } from '../src/main/welink-auth-actions';
import type { WeLinkAuthState } from '../src/shared/welink';

const id = '577f796f-9767-419b-8c80-84be6ab00266';
const flowId = '9178023c-dd97-4dd7-8624-ca898ed4ac6a';
const replacedFlowId = '21f7bfc1-ba64-46a4-b59a-90a8c9588f61';

function fixture() {
  const ready: WeLinkAuthState = { state: 'authenticated' };
  const required: WeLinkAuthState = { state: 'login-required' };
  const qr: WeLinkAuthState = { state: 'qr', matrix: ['10', '01'], expiresAt: 1 };
  let state: WeLinkAuthState = required;
  let stopCount = 0;
  const auth: NonNullable<ConstructorParameters<typeof WeLinkAuthActions>[0]> = {
    check: async () => state,
    start: () => (state = qr),
    status: () => state,
    cancel: () => { stopCount++; return state = { state: 'cancelled' }; },
    restart: () => (state = qr),
  };
  const api = new WeLinkAuthActions(auth);
  let sessionOpen = true;
  const workbench = { accountEpoch: 0, welinkSession: (sessionId: string) => {
    assert.equal(sessionId, id);
    if (!sessionOpen) throw new Error('session closed');
    return {} as ReturnType<Parameters<typeof api.handle>[3]['welinkSession']>;
  } };
  const windowA = {}, windowB = {}, context = {};
  const handle = (action: string, owner = windowA, token = flowId, accountContext = context) =>
    api.handle('welink.auth.' + action, { id, flowId: token }, owner, workbench, accountContext);
  return { auth, api, handle, ready, required, qr, workbench, windowA, windowB,
    get stopCount() { return stopCount; }, setState: (value: WeLinkAuthState) => { state = value; },
    closeSession: () => { sessionOpen = false; } };
}

test('a valid session skips QR and cannot start without a login-required check', async () => {
  const f = fixture();
  f.setState(f.ready);
  assert.deepEqual(await f.handle('check'), f.ready);
  assert.deepEqual(await f.handle('start'), { state: 'cancelled' });
});

test('a live QR can only be polled and cancelled from its owning picker', async () => {
  const f = fixture();
  assert.deepEqual(await f.handle('check'), f.required);
  assert.deepEqual(await f.handle('start'), f.qr);
  assert.deepEqual(await f.handle('poll'), f.qr);
  assert.deepEqual(await f.handle('poll', f.windowB), { state: 'cancelled' });
  assert.deepEqual(await f.handle('check', f.windowB), { state: 'error', reason: 'busy' });
  assert.deepEqual(await f.handle('cancel', f.windowA, replacedFlowId, {}), { state: 'cancelled' });
  assert.equal(f.stopCount, 0);
  f.api.release(f.windowA);
  assert.equal(f.stopCount, 1);
  assert.deepEqual(await f.handle('poll'), { state: 'cancelled' });
});

test('a closed session or changed account invalidates QR polling', async () => {
  const f = fixture();
  await f.handle('check');
  await f.handle('start');
  f.workbench.accountEpoch++;
  assert.deepEqual(await f.handle('poll'), { state: 'cancelled' });
  assert.equal(f.stopCount, 1);
  f.setState(f.required);
  await f.handle('check');
  await f.handle('start');
  f.closeSession();
  await assert.rejects(f.handle('poll'), /session closed/);
  assert.equal(f.stopCount, 2);
});

test('a subsequent authentication check can require re-login in the same picker', async () => {
  const f = fixture();
  await f.handle('check');
  await f.handle('start');
  f.setState(f.ready);
  assert.deepEqual(await f.handle('poll'), f.ready);
  f.auth.check = async () => f.required;
  assert.deepEqual(await f.handle('check'), f.required);
  assert.deepEqual(await f.handle('start'), f.qr);
});
