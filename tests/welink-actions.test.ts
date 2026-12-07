import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import type { Workbench } from '../src/core/workbench';
import { getWeLinkGroupSpace, handleWeLinkAction, parseWeLinkGroupSpace } from '../src/main/welink-actions';

const firstSession = '00000000-0000-4000-8000-000000000001';
const secondSession = '00000000-0000-4000-8000-000000000002';

async function workbenchFixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'welink-actions-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let owner = 'first-owner';
  const workbench = {
    accountEpoch: 0,
    store: { root },
    memberUsageOwner: () => owner,
    welinkSession: (id: string) => {
      if (id !== firstSession && id !== secondSession) throw new Error('未知会话');
    },
  };
  const listed: string[] = [];
  const cli = {
    searchConversations: async () => [],
    listMessages: async () => ({ messages: [] }),
    listOnebox: async (input: { spaceId: string; folderId?: string }) => {
      listed.push(input.spaceId);
      return { spaceId: input.spaceId, folderId: input.folderId || '0', entries: [] };
    },
  };
  const call = (action: string, fields: Record<string, unknown>) =>
    handleWeLinkAction('welink.' + action, { id: firstSession, ...fields }, workbench as unknown as Workbench, { cli });
  const verify = async (groupId: string, spaceId: string, id = firstSession) => {
    const review = await call('verifyGroupSpace', { groupId, input: spaceId, id }) as { token: string };
    return review.token;
  };
  return { workbench: workbench as unknown as Workbench, setOwner: (value: string) => { owner = value; }, call, verify, listed };
}

test('WeLink group space input accepts only a numeric ID or a canonical Onebox home URL', () => {
  assert.equal(parseWeLinkGroupSpace(' 123548 '), '123548');
  assert.equal(parseWeLinkGroupSpace('https://onebox.huawei.com/#/eSpaceGroupFile/1/0/123548'), '123548');
  assert.throws(() => parseWeLinkGroupSpace('https://clouddrive.huawei.com/f/example'), /单文件分享链接/);
  assert.throws(() => parseWeLinkGroupSpace('https://example.invalid/#/eSpaceGroupFile/1/0/123548'), /首页/);
});

test('WeLink binding commits merge concurrent groups and reject stale conflicting confirmations', async t => {
  const { workbench, verify, call } = await workbenchFixture(t);
  const [first, second, stale] = await Promise.all([verify('11', '81'), verify('12', '82'), verify('11', '83', secondSession)]);
  await Promise.all([
    call('bindGroupSpace', { groupId: '11', token: first }),
    call('bindGroupSpace', { groupId: '12', token: second }),
  ]);
  assert.deepEqual(await getWeLinkGroupSpace(workbench, '11'), { spaceId: '81' });
  assert.deepEqual(await getWeLinkGroupSpace(workbench, '12'), { spaceId: '82' });
  await assert.rejects(call('bindGroupSpace', { id: secondSession, groupId: '11', token: stale }), /已绑定其他群空间/);
  assert.deepEqual(await getWeLinkGroupSpace(workbench, '11'), { spaceId: '81' });
});

test('WeLink folder reads require the current session and its account binding', async t => {
  const { workbench, setOwner, verify, call, listed } = await workbenchFixture(t);
  const token = await verify('11', '81');
  await assert.rejects(call('bindGroupSpace', { id: secondSession, groupId: '11', token }), /核对已失效/);
  await assert.rejects(call('bindGroupSpace', { groupId: '12', token }), /核对已失效/);
  await call('bindGroupSpace', { groupId: '11', token });
  await assert.rejects(call('listOnebox', { groupId: '11', spaceId: '82' }), /绑定/);
  await assert.rejects(call('listOnebox', { id: '00000000-0000-4000-8000-000000000003', groupId: '11', spaceId: '81' }), /未知会话/);
  assert.equal(listed.length, 1);
  await call('listOnebox', { groupId: '11', spaceId: '81' });
  assert.equal(listed.length, 2);
  setOwner('second-owner');
  assert.equal(await getWeLinkGroupSpace(workbench, '11'), null);
  await assert.rejects(call('listOnebox', { groupId: '11', spaceId: '81' }), /绑定/);
  assert.equal(listed.length, 2);
});

test('saved WeLink conversations persist across sessions and accounts without losing concurrent selections', async t => {
  const first = await workbenchFixture(t);
  const second = await workbenchFixture(t);
  const appDataRoot = first.workbench.store.root;
  const select = (workbench: Workbench, id: string, action: string, conversation?: object) =>
    handleWeLinkAction('welink.' + action, { id, conversation }, workbench, { appDataRoot });
  const group = { kind: 'group', id: '11', name: '测试群' };
  const person = { kind: 'person', id: 'person.test', name: '测试联系人' };

  assert.deepEqual(await select(first.workbench, firstSession, 'listSavedConversations'), []);
  second.setOwner('other-owner');
  await Promise.all([
    select(first.workbench, firstSession, 'saveConversation', { ...group, messages: ['private text'] }),
    select(second.workbench, secondSession, 'saveConversation', person),
  ]);
  const newWindow = await workbenchFixture(t);
  const saved = await select(newWindow.workbench, secondSession, 'listSavedConversations');
  assert.deepEqual(saved, [group, person]);
  const revised = { ...person, name: '新名称' };
  assert.deepEqual(await select(first.workbench, firstSession, 'saveConversation', revised), [group, revised]);
  assert.deepEqual(await select(second.workbench, secondSession, 'removeSavedConversation', group), [revised]);
  assert.deepEqual(await select(newWindow.workbench, firstSession, 'listSavedConversations'), [revised]);
  await assert.rejects(select(first.workbench, '00000000-0000-4000-8000-000000000003', 'listSavedConversations'), /未知会话/);
});
