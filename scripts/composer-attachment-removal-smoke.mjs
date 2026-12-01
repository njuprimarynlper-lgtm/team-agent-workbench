// Production Electron UI and IPC, isolated personal workspace and synthetic Codex CLI.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { _electron as electron, expect } from '@playwright/test';
import { authLauncher } from '../tests/fixtures/auth-launcher.mjs';
import { dismissStartupLogin } from './connection-helpers.mjs';

const parent = path.resolve('.test-data');
await fs.mkdir(parent, { recursive: true });
const data = await fs.mkdtemp(path.join(parent, 'remove-attachment-'));
const cli = await authLauncher(path.join(data, 'cli'), { status: 'ready', turn: 'success' });
const store = path.join(data, 'personal');
await fs.mkdir(store);
await fs.writeFile(path.join(store, 'settings.json'), JSON.stringify({ connections: [], lastWorkspace: '', providerPaths: { codex: cli.launcher, cursor: cli.launcher, claude: cli.launcher } }));
const removeFile = path.join(data, 'remove-me.txt'), keepFile = path.join(data, 'keep-me.txt');
for (const file of [removeFile, keepFile]) await fs.writeFile(file, path.basename(file));
const env = { ...process.env, WORKBENCH_TEST: '1', WORKBENCH_DATA_DIR: data, CODEX_HOME: path.join(data, 'codex') };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ args: [path.resolve(process.env.WORKBENCH_TEST_BUILD_ROOT || 'dist', 'user')], env });
try {
  const page = await app.firstWindow();
  await dismissStartupLogin(page);
  const call = (name, payload) => page.evaluate(([key, args]) => window.workbench.call(key, args), [name, payload]);
  const session = await call('personal:session.create', { projectId: '__personal__', provider: 'codex', cwd: data });
  await page.locator(`.session-row[data-session-id="${session.id}"]`).click();
  await call('personal:provider.auth', { provider: 'codex', cwd: data });
  await app.evaluate(({ dialog }, filePaths) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths }); }, [removeFile, keepFile]);
  const input = page.getByRole('textbox', { name: '任务输入', exact: true });
  await input.fill('核对保留的参考文件');
  await page.getByRole('button', { name: '添加内容或工具', exact: true }).click();
  await page.getByRole('menuitem', { name: '本地文件', exact: true }).click();
  const preview = page.getByRole('button', { name: '查看参考资料：remove-me.txt', exact: true });
  await preview.click();
  const panel = page.locator('.composer-reference-panel');
  await expect(panel.getByRole('checkbox')).toBeChecked();
  await panel.getByRole('button', { name: '关闭参考资料', exact: true }).click();
  await expect(preview).toBeVisible();
  await page.getByRole('button', { name: '移除附件：remove-me.txt', exact: true }).click({ timeout: 4000 });
  await expect(preview).toHaveCount(0);
  await expect(input).toHaveValue('核对保留的参考文件');
  await expect(input).toBeFocused();
  await expect(page.getByRole('button', { name: '查看参考资料：keep-me.txt', exact: true })).toBeVisible();
  await input.press('Enter');
  const payloads = async () => {
    const lines = await fs.readFile(path.join(data, 'cli', 'rpc-calls.jsonl'), 'utf8');
    return lines.trim().split('\n').map(line => JSON.parse(line)).filter(call => call.method === 'turn/start');
  };
  await expect.poll(async () => (await payloads()).length, { timeout: 20000 }).toBe(1);
  const prompt = (await payloads())[0].params.input[0].text;
  assert(prompt.includes(keepFile) && !prompt.includes(removeFile));
  assert.equal(await fs.readFile(removeFile, 'utf8'), 'remove-me.txt');
  console.log('PASS: attached two files, closed preview, removed one with ×, preserved the draft and original, sent only the other file.');
} finally { await app.close(); }
