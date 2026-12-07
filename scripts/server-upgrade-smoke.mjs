import { _electron as electron, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { adminServer } from '../tests/fixtures/admin-server.mjs';

const data = path.resolve('.test-data', 'server-upgrade-' + Date.now()); await fs.mkdir(data, { recursive: true });
const server = await adminServer(), errors = [];
const env = { ...process.env, WORKBENCH_TEST: '1', WORKBENCH_ADMIN_DATA_DIR: data }; delete env.ELECTRON_RUN_AS_NODE;
let app, page;
try {
  app = await electron.launch({ args: [process.argv[2] || 'dist/admin'], cwd: process.cwd(), env }); page = await app.firstWindow(); page.on('pageerror', error => errors.push(error.message));
  await page.locator('.modal').waitFor();
  await page.evaluate(profile => window.admin.call('connect', { profile, password: 'test-password', sudoPassword: '' }), server.profile);
  await page.getByRole('button', { name: '取消', exact: true }).click();
  const open = () => page.getByRole('button', { name: '更新服务端功能', exact: true }).click();
  const dialog = page.locator('.modal');
  const close = () => dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await open();
  await expect(dialog).toContainText('已有账号、共享内容和任务保留');
  await close();
  assert(!server.requests.some(request => request.op === 'storage_upgrade'));

  server.control.dropUpgradeReply = true;
  await open();
  await dialog.getByRole('button', { name: '确认更新', exact: true }).click();
  await expect(dialog).toContainText('正在重启文件服务');
  const attempts = server.requests.filter(request => request.op === 'storage_upgrade');
  assert.equal(attempts.length, 1);
  assert(server.requests.some(request => request.op === 'storage_upgrade_status' && request.upgradeId === attempts[0].upgradeId));
  await close();
  server.control.upgrade = { ...server.control.upgrade, status: 'done', phase: 'complete' };
  await open();
  await expect(dialog).toContainText('服务端更新已完成');
  assert.equal(server.requests.filter(request => request.op === 'storage_upgrade').length, 1);
  assert.deepEqual(errors, []);
  await page.screenshot({ path: path.join(data, 'updated.png') });
  console.log(JSON.stringify({ passed: true, data, cases: ['cancel does not upgrade', 'lost SSH acknowledgment recovers the same task', 'reopened dialog displays the persisted result'] }));
} catch (error) { if (page && !page.isClosed()) await page.screenshot({ path: path.join(data, 'failure.png') }).catch(() => {}); console.error('Artifacts:', data); throw error; }
finally { await app?.close().catch(() => {}); await server.close(); }
