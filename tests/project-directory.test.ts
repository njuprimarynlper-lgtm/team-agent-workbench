import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Workbench } from '../src/core/workbench';
import { ProjectSettingsDialog, ProjectDirectoryDialog } from '../src/renderer/project-directory';
import { DirectoryMoveNotice } from '../src/renderer/directory-move-notice';
import { migrateProjectDirectories, projectDirectory, projectDirectoryKey } from '../src/shared/project-directory';
import { grantTestWorkspace, offlineProjectId } from './fixtures/offline-workspace';

async function fixture(run: (wb: Workbench, root: string) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'project-directory-'));
  const wb = new Workbench(path.join(root, 'store'), () => {}, () => {});
  try { await wb.store.init(); grantTestWorkspace(wb, root); await run(wb, root); }
  finally { await wb.close(); await fs.rm(root, { recursive: true, force: true }); }
}

test('skipping the first directory prompt is local, works offline, and survives restart', async () => fixture(async (wb, root) => {
  const profile = wb.store.settings.workspaceSnapshot!.profile;
  const other = { ...profile.projects[0], id: 'second-project', name: '第二个项目' }; profile.projects.push(other);
  assert.equal(projectDirectory(wb.store.settings, profile, offlineProjectId), undefined);
  await wb.saveProjectDirectory(offlineProjectId, root, projectDirectoryKey(profile, offlineProjectId));
  await wb.dismissProjectDirectoryPrompt(other.id, projectDirectoryKey(profile, other.id));
  await wb.dismissProjectDirectoryPrompt(offlineProjectId, projectDirectoryKey(profile, offlineProjectId));
  assert.equal(projectDirectory(wb.store.settings, profile, offlineProjectId), await fs.realpath(root));
  const restored = new Workbench(wb.store.root, () => {}, () => {});
  try {
    await restored.store.init();
    assert.equal(projectDirectory(restored.store.settings, profile, offlineProjectId), await fs.realpath(root));
    assert.equal(projectDirectory(restored.store.settings, profile, other.id), '');
    assert.equal(projectDirectory(restored.store.settings, { ...profile, username: 'bob' }, offlineProjectId), undefined);
    assert.equal(projectDirectory(restored.store.settings, { ...profile, host: 'other.invalid' }, offlineProjectId), undefined);
  } finally { await restored.close(); }
}));

test('changing the project directory moves following sessions and creation cannot overwrite the default', async () => fixture(async (wb, root) => {
  const profile = wb.store.settings.workspaceSnapshot!.profile, key = projectDirectoryKey(profile, offlineProjectId);
  const firstDirectory = path.join(root, 'first-code'), nextDirectory = path.join(root, 'second-code'); await fs.mkdir(firstDirectory); await fs.mkdir(nextDirectory);
  await wb.saveProjectDirectory(offlineProjectId, firstDirectory, key);
  const prior = await wb.createSession('codex', firstDirectory, offlineProjectId);
  await fs.writeFile(path.join(firstDirectory, 'download.txt'), 'downloaded content');
  await wb.saveProjectDirectory(offlineProjectId, nextDirectory, key);
  const next = await wb.createSession('codex', projectDirectory(wb.store.settings, profile, offlineProjectId)!, offlineProjectId);
  assert.equal(prior.cwd, await fs.realpath(nextDirectory)); assert.equal(next.cwd, await fs.realpath(nextDirectory));
  assert.equal(await fs.readFile(path.join(nextDirectory, 'download.txt'), 'utf8'), 'downloaded content');
  assert.equal(await fs.readFile(path.join(firstDirectory, 'download.txt'), 'utf8'), 'downloaded content');
  await wb.saveProjectDirectory(offlineProjectId, '', key);
  const research = await wb.createSession('cursor', '', offlineProjectId);
  assert(research.cwd.startsWith(path.join(wb.store.root, 'workspaces') + path.sep));
  await wb.createSession('codex', root, offlineProjectId);
  assert.equal(projectDirectory(wb.store.settings, profile, offlineProjectId), '');
}));

test('invalid paths, stale account contexts and failed persistence keep the previous choice', async () => fixture(async (wb, root) => {
  const profile = wb.store.settings.workspaceSnapshot!.profile, key = projectDirectoryKey(profile, offlineProjectId);
  await wb.saveProjectDirectory(offlineProjectId, '', key);
  await assert.rejects(wb.saveProjectDirectory(offlineProjectId, path.join(root, 'missing'), key), /已存在/);
  await assert.rejects(wb.saveProjectDirectory(offlineProjectId, 'relative-path', key), /已存在/);
  const file = path.join(root, 'file.txt'); await fs.writeFile(file, 'test');
  await assert.rejects(wb.saveProjectDirectory(offlineProjectId, file, key), /已存在/);
  await assert.rejects(wb.saveProjectDirectory(offlineProjectId, root, projectDirectoryKey({ ...profile, username: 'bob' }, offlineProjectId)), /账号或项目已改变/);
  const save = wb.store.save.bind(wb.store); wb.store.save = async () => { throw new Error('disk failure'); };
  try { await assert.rejects(wb.saveProjectDirectory(offlineProjectId, root, key), /disk failure/); }
  finally { wb.store.save = save; }
  assert.equal(projectDirectory(wb.store.settings, profile, offlineProjectId), '');
}));

test('legacy project paths migrate only for the remembered account and never borrow the global last directory', async () => fixture(async (wb, root) => {
  const settings = wb.store.settings, profile = settings.workspaceSnapshot!.profile;
  settings.lastWorkspace = path.join(root, 'unrelated-project');
  settings.projectDirectories = { [profile.id + ':' + offlineProjectId]: root };
  await wb.store.save();
  const restored = new Workbench(wb.store.root, () => {}, () => {});
  try {
    await restored.store.init();
    assert.equal(projectDirectory(restored.store.settings, profile, offlineProjectId), root);
    assert.equal(restored.store.settings.projectDirectories?.[profile.id + ':' + offlineProjectId], undefined);
    const otherAccount = { ...profile, username: 'bob' };
    restored.store.settings.workspaceSnapshot!.profile = otherAccount;
    migrateProjectDirectories(restored.store.settings);
    assert.equal(projectDirectory(restored.store.settings, otherAccount, offlineProjectId), undefined);
    assert.equal(projectDirectory(restored.store.settings, profile, 'new-project'), undefined);
  } finally { await restored.close(); }
}));

test('ordinary members can edit their local directory even when shared project settings are read-only', async () => fixture(async wb => {
  const profile = wb.store.settings.workspaceSnapshot!.profile, project = profile.projects[0];
  const props = { projectId: project.id, projectName: project.name, contextKey: projectDirectoryKey(profile, project.id), directory: '', saved: async () => {}, skip: () => {} };
  const initial = renderToStaticMarkup(createElement(ProjectDirectoryDialog, props));
  assert.match(initial, /暂不设置/); assert.match(initial, /保存并进入项目/);
  const settings = renderToStaticMarkup(createElement(ProjectSettingsDialog, { project, admin: false, contextKey: props.contextKey, directory: 'D:/project/code', directorySaved: async () => {}, briefSaved: async () => {}, close: () => {} }));
  assert.match(settings, /只读，仅本项目创建者或管理者可修改/);
  assert.match(settings, /<input aria-label="代码目录（选填）"[^>]*value="D:\/project\/code"/);
  assert.doesNotMatch(settings, /<input aria-label="代码目录（选填）"[^>]*disabled/);
  assert.match(settings, /<button class="primary">保存代码目录<\/button>/);
  assert.doesNotMatch(settings, /项目助手/);
  assert.doesNotMatch(settings, /AI推荐|project-settings-ai-/);
  assert.doesNotMatch(settings, /暂不设置/);
  const withMembers = renderToStaticMarkup(createElement(ProjectSettingsDialog, { project, admin: false, contextKey: props.contextKey, directorySaved: async () => {}, briefSaved: async () => {}, close() {}, members: { groupId: 'group-test', groupLabel: '研发组', connected: false, call: async () => { throw Error('SSR must not call the server'); }, changed: async () => {} } }));
  assert.match(withMembers, /role="tab"[^>]*>成员与权限/);
  assert.match(withMembers, /管理「测试项目」的成员与角色/);
  assert.match(withMembers, /当前显示本地缓存；连接中央节点后更新成员与权限/);
  assert.equal((withMembers.match(/role="dialog"/g) || []).length, 1);
}));

test('directory recovery keeps the reason visible, directory details folded and no automatic sends', async () => fixture(async (wb, root) => {
  const s = await wb.createSession('codex', root, offlineProjectId);
  const api = { call: async () => { throw new Error('render must never choose a directory or send'); }, onEvent: () => () => {} } as any;
  const render = () => renderToStaticMarkup(createElement(DirectoryMoveNotice, { session: s, api, changed: async () => {} }));
  assert.equal(render(), '');
  s.directoryMove = { id: 'move', from: root, to: root + '-next', error: '循环链接的技术原因' };
  const failed = render();
  assert.match(failed, /工作目录未切换/); assert.match(failed, /继续使用原目录/); assert.match(failed, /重试切换/);
  assert.match(failed, /循环链接的技术原因/); assert(failed.indexOf('循环链接的技术原因') < failed.indexOf('<details>'), 'the specific failure reason must remain visible without opening directory details');
  assert.match(failed, /<details><summary>查看目录<\/summary>/); assert.doesNotMatch(failed, /<details[^>]*open/);
  assert.match(failed, /查看日志/);
  delete s.directoryMove.error;
  const pending = render(); assert.match(pending, /继续使用原目录/); assert.doesNotMatch(pending, /重试切换/);
  s.closedAt = new Date().toISOString(); assert.equal(render(), '');
}));
