import fs from 'node:fs/promises';
import { once } from 'node:events';
import path from 'node:path';
import { _electron as electron, expect } from '@playwright/test';
import { authLauncher } from '../tests/fixtures/auth-launcher.mjs';

const data = await fs.mkdtemp(path.resolve('.test-data/scheduled-tray-'));
const store = path.join(data, 'app'), personal = path.join(store, 'personal'); await fs.mkdir(personal, { recursive: true });
const cli = await authLauncher(path.join(data, 'cli'), { status: 'ready', turn: 'success', userQuestion: true });
const project = { id: 'project_' + 'c'.repeat(32), name: '本地后台任务', remoteRoot: '/local-projects/example', uploadPath: '/local-projects/example/results', historyPath: '/local-projects/example/history' };
const owner = JSON.stringify(['personal', 22, 'local', 'PERSONAL']);
await fs.writeFile(path.join(personal, 'project-sync.json'), JSON.stringify({ accounts: { [owner]: { [project.id]: { project, localOnly: true, revision: 1, centralRevision: 0, brief: { background: '本机项目资料', objectives: '验证后台运行', acceptance: '能够自动执行', scope: '', deliverables: '', resources: '', constraints: '', collaboration: '' } } } } }));
await fs.writeFile(path.join(personal, 'settings.json'), JSON.stringify({ connections: [], codexRequestGuard: false, providerPaths: { codex: cli.launcher, cursor: cli.launcher, claude: cli.launcher }, lastWorkspace: '' }));
const env = { ...process.env, WORKBENCH_TEST: '1', WORKBENCH_DATA_DIR: store }; delete env.ELECTRON_RUN_AS_NODE;
const target = await fs.realpath(process.argv[2] || 'dist/user');
const app = await electron.launch({ args: [target], cwd: process.cwd(), env, timeout: 60000 });
const appProcess = app.process();
let runId;
try {
  const page = await app.firstWindow(); page.setDefaultTimeout(15000); await page.waitForURL(/index\.html$/); await page.locator('.rail').waitFor(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.waitForFunction(() => !!window.workbench);
  await expect.poll(() => page.evaluate(async id => (await window.workbench.call('scheduledTask.list', { projectId: id })).length, project.id)).toBe(0);
  const task = await page.evaluate(async projectId => window.workbench.call('scheduledTask.save', { projectId, input: { projectId, name: '隐藏窗口后的任务', prompt: '检查本地资料', supplement: '仅用于此任务', model: '', networkRoute: 'direct', permissionMode: 'inherit', includeBrief: true, schedule: { kind: 'once', at: new Date(Date.now() + 8000).toISOString(), timezone: 'Asia/Shanghai' } } }), project.id);
  await app.evaluate(({ dialog }) => {
    const original = dialog.showMessageBox.bind(dialog);
    globalThis.__scheduledClosePrompts = [];
    globalThis.__scheduledCloseChoice = 2;
    dialog.showMessageBox = (...args) => {
      const options = args.at(-1);
      if (options?.title !== '关闭工作台') return original(...args);
      globalThis.__scheduledClosePrompts.push(options);
      return Promise.resolve({ response: globalThis.__scheduledCloseChoice });
    };
  });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await expect.poll(() => app.evaluate(() => globalThis.__scheduledClosePrompts.length)).toBe(1);
  const closePrompt = await app.evaluate(() => globalThis.__scheduledClosePrompts[0]);
  if (JSON.stringify(closePrompt.buttons) !== JSON.stringify(['留在后台继续运行', '退出工作台', '取消']) || closePrompt.cancelId !== 2) throw Error('scheduled close choices missing');
  await app.evaluate(({ BrowserWindow }) => { globalThis.__scheduledCloseChoice = 0; BrowserWindow.getAllWindows()[0].close(); });
  await expect.poll(() => app.evaluate(() => globalThis.__scheduledClosePrompts.length)).toBe(2);
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(window => window.isVisible()))).toBe(false);
  const read = async () => JSON.parse(await fs.readFile(path.join(personal, 'scheduled-tasks/index.json'), 'utf8'));
  await expect.poll(async () => (await read()).runs[0]?.status, { timeout: 30000 }).toBe('waiting');
  const running = (await read()).runs[0]; runId = running.id;
  if(running.taskId!==task.id)throw Error('scheduled task binding changed');
  await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.show(); });
  await page.getByRole('button', { name: '定时任务', exact: true }).click();
  await page.locator('.scheduled-run-entry').click();
  await expect(page.getByText('下一步做什么？', {exact:true})).toBeVisible();
  await page.getByLabel('继续验证', {exact:true}).check();
  await page.getByRole('button', {name:'提交回答',exact:true}).click();
  await expect.poll(async () => (await read()).runs[0]?.status, {timeout:15000}).toBe('completed');
  await expect.poll(() => page.evaluate(async () => (await window.workbench.call('snapshot')).sessions.filter(session=>session.scheduledRun?.managed).length)).toBe(0);
  await fs.writeFile(path.join(task.cwd, 'report.md'), 'mock report');
  const preview = await page.evaluate(async input => window.workbench.call('session.file.preview', input), { id: running.sessionId, path: 'report.md' });
  if(!JSON.stringify(preview).includes('mock report'))throw Error('archived file preview unavailable');
  await page.getByRole('button',{name:'继续对话',exact:true}).click();
  await expect.poll(() => page.evaluate(async ()=>(await window.workbench.call('snapshot')).sessions.filter(session=>session.scheduledRun?.managed===false).length)).toBe(1);
  const restored=await page.evaluate(async ()=>(await window.workbench.call('snapshot')).sessions.filter(session=>session.scheduledRun?.managed===false));
  if(restored.length!==1)throw Error('continuation did not become one ordinary session');
  if(errors.length)throw Error(errors.join('\n'));
  await expect.poll(() => page.evaluate(async () => (await window.workbench.call('scheduledTask.list')).some(task => task.nextRunAt || task.activeRun))).toBe(false);
  const exited = once(appProcess, 'exit');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  let exitTimer;
  try { await Promise.race([exited, new Promise((_, reject) => { exitTimer = setTimeout(() => reject(Error('closing without pending tasks did not quit')), 20000); })]); }
  finally { clearTimeout(exitTimer); }
  console.log('Real Electron close choices, tray execution and direct exit verified.');
} finally {
  if (appProcess.exitCode === null && appProcess.signalCode === null) {
    const exited = once(appProcess, 'exit');
    await app.evaluate(({app})=>app.quit()).catch(()=>{});
    let timer;
    try { await Promise.race([exited, new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('工作台未完成正常退出')),20000);})]); } finally { clearTimeout(timer); }
  }
  await app.close();
}
await expect.poll(async () => { try { await fs.stat(path.join(personal,'scheduled-tasks/scheduler.lock'));return false; }catch(e){return e.code==='ENOENT';} }).toBe(true);
const exitApp = await electron.launch({ args: [target], cwd: process.cwd(), env, timeout: 60000 });
const exitProcess = exitApp.process();
try {
  const exitPage = await exitApp.firstWindow();
  await exitPage.waitForURL(/index\.html$/);
  await exitPage.waitForFunction(() => !!window.workbench);
  await exitPage.evaluate(async projectId => window.workbench.call('scheduledTask.save', { projectId, input: { projectId, name: '退出前的定时任务', prompt: '稍后执行', supplement: '', model: '', networkRoute: 'direct', permissionMode: 'inherit', includeBrief: true, schedule: { kind: 'once', at: new Date(Date.now() + 60000).toISOString(), timezone: 'Asia/Shanghai' } } }), project.id);
  const exited = once(exitProcess, 'exit');
  const explicitExitPrompted = await exitApp.evaluate(({ BrowserWindow, dialog }) => new Promise(resolve => {
    const original = dialog.showMessageBox.bind(dialog);
    dialog.showMessageBox = (...args) => {
      if (args.at(-1)?.title !== '关闭工作台') return original(...args);
      resolve(args.at(-1)?.buttons?.includes('退出工作台'));
      return Promise.resolve({ response: 1 });
    };
    BrowserWindow.getAllWindows()[0].close();
  }));
  if (!explicitExitPrompted) throw Error('explicit exit prompt missing');
  let exitTimer;
  try { await Promise.race([exited, new Promise((_, reject) => { exitTimer = setTimeout(() => reject(Error('explicit exit did not quit')), 20000); })]); }
  finally { clearTimeout(exitTimer); }
} finally {
  if (exitProcess.exitCode === null && exitProcess.signalCode === null) await exitApp.close();
}
await expect.poll(async () => { try { await fs.stat(path.join(personal,'scheduled-tasks/scheduler.lock'));return false; }catch(e){return e.code==='ENOENT';} }).toBe(true);
console.log(data);
