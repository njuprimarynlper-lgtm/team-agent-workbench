import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Workbench } from '../src/core/workbench';
import type { AgentSession } from '../src/shared/types';
import { projectDirectory, projectDirectoryKey } from '../src/shared/project-directory';
import { projectFolders } from '../src/shared/project-folders';
import { grantTestWorkspace, offlineProjectId } from './fixtures/offline-workspace';
// @ts-expect-error Shared JavaScript CLI fixture.
import { authLauncher } from './fixtures/auth-launcher.mjs';

async function fixture(t: TestContext) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'wb-project-folders-')));
  const source = path.join(root, 'project'), client = path.join(root, 'client'), sync = path.join(root, 'sync');
  await Promise.all([source, client, sync].map(directory => fs.mkdir(directory)));
  const wb = new Workbench(path.join(root, 'store'), () => {}, () => {});
  t.after(async () => { await wb.close(); await fs.rm(root, { recursive: true, force: true, maxRetries: 5 }); });
  await wb.store.init(); grantTestWorkspace(wb, source);
  wb.store.settings.codexRequestGuard = false;
  const profile = wb.store.settings.workspaceSnapshot!.profile;
  await wb.saveProjectDirectory(offlineProjectId, source, projectDirectoryKey(profile, offlineProjectId));
  const parent = await wb.saveProjectFolder({ projectId: offlineProjectId, name: '客户端', path: client });
  const child = await wb.saveProjectFolder({ projectId: offlineProjectId, parentId: parent.id, name: '同步联调', path: sync });
  const inherited = await wb.saveProjectFolder({ projectId: offlineProjectId, parentId: parent.id, name: '界面走查' });
  const create = (folderId?: string) => wb.createSession('codex', '', offlineProjectId, 'work', undefined, undefined,
    'inherit', false, undefined, false, undefined, false, undefined, folderId);
  return { root, source, client, sync, wb, profile, parent, child, inherited, create };
}

async function idle(session: AgentSession) {
  const deadline = Date.now() + 10000;
  while (['starting', 'running', 'approval'].includes(session.status) && Date.now() < deadline)
    await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(session.status, 'idle', session.error || 'fixture turn did not finish');
}

async function cliFixture(root: string, wb: Workbench) {
  const directory = path.join(root, 'cli');
  const state = { status: 'ready', turn: 'success', confirmCwd: true, nativeHistory: true };
  const cli = await authLauncher(directory, state);
  wb.store.settings.providerPaths.codex = cli.launcher;
  const calls = async (): Promise<{ method: string; params?: any }[]> =>
    (await fs.readFile(path.join(directory, 'rpc-calls.jsonl'), 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  return { write: cli.write, state, calls };
}

test('nested project folders override the whole path, inherit the nearest configured parent and survive restart', async t => {
  const f = await fixture(t);
  const overridden = await f.create(f.child.id), inherited = await f.create(f.inherited.id), root = await f.create();
  assert.equal(overridden.cwd, f.sync);
  assert.equal(inherited.cwd, f.client);
  assert.equal(root.cwd, f.source);
  assert.equal(overridden.projectFolderId, f.child.id);
  assert.equal(inherited.projectFolderId, f.inherited.id);
  assert.equal(projectDirectory(f.wb.store.settings, f.profile, offlineProjectId), f.source,
    'creating inside a folder must not replace the project default');
  assert.equal(await fs.readFile(overridden.handoffPath, 'utf8').then(text => text.startsWith('# ')), true);
  const expected = JSON.parse(JSON.stringify(projectFolders(f.wb.store.settings, f.profile, offlineProjectId)));
  const restored = new Workbench(f.wb.store.root, () => {}, () => {});
  try {
    await f.wb.store.save(); await restored.store.init();
    assert.deepEqual(projectFolders(restored.store.settings, f.profile, offlineProjectId), expected);
    assert.equal(restored.session(overridden.id).projectFolderId, f.child.id);
    assert.equal(restored.session(inherited.id).cwd, f.client);
    assert.deepEqual(projectFolders(restored.store.settings, { ...f.profile, username: 'different-member' }, offlineProjectId), []);
  } finally { await restored.close(); }
});

test('moving an existing Codex session stages its directory and resumes the same native thread at the next send', async t => {
  const f = await fixture(t), cli = await cliFixture(f.root, f.wb), s = await f.create();
  await fs.writeFile(path.join(f.source, 'source-only.txt'), 'repository content stays here');
  assert.equal(await f.wb.send(s.id, '第一次验证'), true); await idle(s);
  const nativeId = s.nativeId, previousMessages = s.messages.map(message => ({ id: message.id, text: message.text }));
  assert.ok(nativeId);
  const handoff = await fs.readFile(s.handoffPath, 'utf8');
  f.wb.store.inputs[s.id] = { text: '保留输入草稿', sourceIds: [], answers: {} };
  await f.wb.moveSessionToProjectFolder(offlineProjectId, s.id, f.child.id);
  assert.equal(s.projectFolderId, f.child.id);
  assert.equal(s.cwd, f.source, 'choosing a folder does not change the current native execution directory');
  assert.equal(s.directoryMove?.kind, 'project-folder');
  assert.equal(s.directoryMove?.to, f.sync);
  assert.equal(s.nativeId, nativeId);
  assert.equal(f.wb.store.inputs[s.id].text, '保留输入草稿');
  await f.wb.flushProjectDirectories();
  assert.equal(s.cwd, f.source, 'background reconciliation must keep the switch pending until a send');
  assert.equal(await f.wb.send(s.id, '迁入后继续验证'), true); await idle(s);
  assert.equal(s.cwd, f.sync);
  assert.equal(s.nativeId, nativeId);
  assert.equal(s.directoryMove, undefined);
  assert.equal(s.directoryChange?.to, f.sync);
  assert.equal(await fs.readFile(s.handoffPath, 'utf8'), handoff);
  for (const before of previousMessages) assert.ok(s.messages.some(message => message.id === before.id && message.text === before.text));
  assert.equal(await fs.readFile(path.join(f.source, 'source-only.txt'), 'utf8'), 'repository content stays here');
  await assert.rejects(fs.stat(path.join(f.sync, 'source-only.txt')), { code: 'ENOENT' });
  const calls = await cli.calls(), turns = calls.filter(call => call.method === 'turn/start');
  assert.equal(turns.length, 2);
  assert.equal(turns[1].params.threadId, nativeId);
  assert.equal(turns[1].params.cwd, f.sync, 'the actual model RPC must receive the folder path');
  assert.ok(calls.some(call => call.method === 'thread/resume' && call.params?.threadId === nativeId && call.params?.cwd === f.sync));
  assert.equal(calls.filter(call => call.method === 'thread/start' && !call.params?.ephemeral).length, 1,
    'migration never starts an empty replacement conversation');
});

test('queued next turns retry unavailable folder paths before sending through the real native pipeline', async t => {
  const f = await fixture(t), cli = await cliFixture(f.root, f.wb), s = await f.create();
  assert.equal(await f.wb.send(s.id, '队列之前的原会话'), true); await idle(s);
  const nativeId = s.nativeId;
  // Drive the actual FIFO explicitly so the background interval cannot race the assertions.
  const pump = f.wb.inputQueue.pump.bind(f.wb.inputQueue);
  f.wb.inputQueue.pump = async () => {};
  await f.wb.moveSessionToProjectFolder(offlineProjectId, s.id, f.inherited.id);
  await f.wb.enqueueInput(s.id, { text: '排队的新任务', sourceIds: [], answers: {}, nextTurnOnly: true });
  const itemId = s.inputQueue!.items[0].id;
  assert.equal(s.cwd, f.source);
  const unavailable = f.client + '-offline';
  await fs.rename(f.client, unavailable);
  await pump(s.id);
  assert.equal(s.cwd, f.source, 'an unavailable destination must not fall back to sending in the old directory');
  assert.equal(s.inputQueue!.items[0].id, itemId);
  assert.ok(s.inputQueue!.items[0].failure);
  assert.equal(s.inputQueue!.items[0].failure!.uncertain, false);
  assert.equal((await cli.calls()).filter(call => call.method === 'turn/start').length, 1,
    'the queued message is retained without starting a turn when its folder path is missing');
  await fs.rename(unavailable, f.client);
  await pump(s.id, itemId); await idle(s);
  assert.equal(s.inputQueue!.items.length, 0);
  assert.equal(s.cwd, f.client);
  const retried = (await cli.calls()).filter(call => call.method === 'turn/start').at(-1)!;
  assert.equal(retried.params.cwd, f.client);
  assert.equal(retried.params.threadId, nativeId);
});

test('cross-project migration honors the explicit target folder while retaining draft and native history', async t => {
  const f = await fixture(t), s = await f.create(f.child.id);
  const targetProject = { ...f.profile.projects[0], id: 'project_' + 'b'.repeat(32), name: '迁入项目',
    groupName: 'target_group', remoteRoot: '/projects/target', uploadPath: '/projects/target/uploads', historyPath: '/projects/target/history' };
  f.profile.projects.push(targetProject);
  await f.wb.saveProjectDirectory(targetProject.id, f.sync, projectDirectoryKey(f.profile, targetProject.id));
  const targetFolder = await f.wb.saveProjectFolder({ projectId: targetProject.id, name: '专项调试', path: f.client });
  const nativeId = s.nativeId = randomUUID();
  s.messages.push({ id: 'preserved-history', role: 'user', text: '原项目历史', createdAt: s.createdAt });
  f.wb.store.inputs[s.id] = { text: '迁入后继续的草稿', sourceIds: [], answers: {} };
  await f.wb.moveWithinLocal(targetProject.id, { sessionId: s.id, folderId: targetFolder.id });
  const moved = f.wb.session(s.id);
  assert.equal(moved.binding?.project.id, targetProject.id);
  assert.equal(moved.projectFolderId, targetFolder.id);
  assert.equal(moved.cwd, f.sync, 'the old active directory is kept until a send');
  assert.equal(moved.directoryMove?.kind, 'project-folder');
  assert.equal(moved.directoryMove?.to, f.client, 'the target folder overrides the destination project default');
  assert.equal(moved.nativeId, nativeId);
  assert.ok(moved.messages.some(message => message.id === 'preserved-history' && message.text === '原项目历史'));
  assert.equal(f.wb.store.inputs[s.id].text, '迁入后继续的草稿');
  await f.wb.flushProjectDirectories();
  assert.equal(moved.cwd, f.sync);
  assert.equal(moved.directoryMove?.to, f.client);
});

test('invalid paths, missing parents, attempted reparenting and failed saves preserve folder ownership', async t => {
  const f = await fixture(t), before = structuredClone(projectFolders(f.wb.store.settings, f.profile, offlineProjectId));
  await assert.rejects(f.wb.saveProjectFolder({ projectId: offlineProjectId, name: '相对路径', path: 'relative-folder' }));
  await assert.rejects(f.wb.saveProjectFolder({ projectId: offlineProjectId, name: '不存在的路径', path: path.join(f.root, 'missing') }));
  await assert.rejects(f.wb.saveProjectFolder({ projectId: offlineProjectId, name: '未知父文件夹', parentId: randomUUID() }));
  const edited = await f.wb.saveProjectFolder({ projectId: offlineProjectId, id: f.parent.id, name: f.parent.name, parentId: f.child.id, path: f.client });
  assert.equal(edited.parentId, undefined, 'editing a folder cannot create a parent cycle');
  assert.deepEqual(projectFolders(f.wb.store.settings, f.profile, offlineProjectId), before);
  const save = f.wb.store.save.bind(f.wb.store);
  f.wb.store.save = async () => { throw new Error('folder fixture save failed'); };
  try {
    await assert.rejects(f.wb.saveProjectFolder({ projectId: offlineProjectId, id: f.child.id,
      parentId: f.parent.id, name: '不应保留的修改', path: f.source }), /folder fixture save failed/);
  } finally { f.wb.store.save = save; }
  assert.deepEqual(projectFolders(f.wb.store.settings, f.profile, offlineProjectId), before);
});
