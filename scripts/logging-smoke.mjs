import { _electron as electron, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { authLauncher } from '../tests/fixtures/auth-launcher.mjs';
const root = process.cwd(), data = path.join(root, '.test-data', 'logging-ui-' + Date.now());
const builtRoot = path.resolve(process.argv.find(value => value.startsWith('--dist='))?.slice(7) || 'dist');
const output = path.join(root, 'artifacts', 'logging'); await fs.mkdir(output, { recursive: true });
const cli = await authLauncher(path.join(data, 'cli'), { status: 'ready', turn: 'success', nativeHistory: true });
const reports = [];
function diagnosticRows(buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])); let offset = buffer.readUInt32LE(end + 16);
  while (buffer.readUInt32LE(offset) === 0x02014b50) {
    const method = buffer.readUInt16LE(offset + 10), size = buffer.readUInt32LE(offset + 20), names = buffer.readUInt16LE(offset + 28), extras = buffer.readUInt16LE(offset + 30), comments = buffer.readUInt16LE(offset + 32), local = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + names).toString();
    if (name === 'diagnostic.jsonl') {
      const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28), bytes = buffer.subarray(start, start + size);
      return (method === 8 ? inflateRawSync(bytes) : bytes).toString().trim().split('\n').map(line => JSON.parse(line));
    }
    offset += 46 + names + extras + comments;
  }
  throw Error('Diagnostic file missing from ZIP');
}
for (const edition of ['user', 'admin']) {
  const directory = path.join(data, edition); await fs.mkdir(directory, { recursive: true });
  if (edition === 'user') {
    const settings = { connections: [], providerPaths: { codex: cli.launcher, cursor: cli.launcher, claude: cli.launcher }, lastWorkspace: '' };
    for (const location of ['personal', 'window-state/1']) { await fs.mkdir(path.join(directory, location), { recursive: true }); await fs.writeFile(path.join(directory, location, 'settings.json'), JSON.stringify(settings)); }
  }
  const scopes = edition === 'user' ? ['personal', 'window-state/1'].map(value => path.join(directory, value)) : [directory];
  const record = (name, fields = {}) => ({ schema: 1, id: randomUUID(), at: new Date().toISOString(), version: '2.3.53', instance: randomUUID(), category: 'diagnostic', name, level: 'warning', ...fields });
  const rows = [record('app.uncaught_exception', { level: 'error', detail: 'UI_GLOBAL_CRASH' }), record('app.started', { level: 'info', detail: 'UI_LIFECYCLE_RECORD' }), ...scopes.flatMap(scope => Array.from({ length: 24 }, (_, index) => record('operation.failed', { account: createHash('sha256').update(path.resolve(scope).toLowerCase()).digest('hex').slice(0, 24), detail: 'UI_RETAINED_RECORD_' + index })))];
  await fs.mkdir(path.join(directory, 'logs'), { recursive: true });
  await fs.writeFile(path.join(directory, 'logs', `diagnostic-${Date.now()}-${randomUUID()}.jsonl`), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  const env = { ...process.env, WORKBENCH_TEST: '1', WORKBENCH_DATA_DIR: directory, WORKBENCH_ADMIN_DATA_DIR: directory }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ args: [path.join(builtRoot, edition)], cwd: root, env, timeout: 60000 });
  try {
    const page = await app.firstWindow(); const errors = []; page.on('pageerror', error => errors.push(error.message));
    if (edition === 'user') {
      await page.waitForLoadState('domcontentloaded');
      await Promise.race([page.getByRole('button', { name: '跳过', exact: true }).waitFor(), page.getByRole('button', { name: '更多功能', exact: true }).waitFor()]);
      if (await page.getByRole('button', { name: '跳过', exact: true }).isVisible()) await page.getByRole('button', { name: '跳过', exact: true }).click();
      await page.getByRole('button', { name: '更多功能', exact: true }).click();
      const menu = page.getByRole('menu'), logs = menu.getByRole('menuitem', { name: '日志与分析', exact: true });
      const transfers = menu.getByRole('menuitem', { name: '传输记录', exact: true });
      await expect(logs.locator('.rail-more-icon svg')).toBeVisible();
      for (const selector of ['.rail-more-icon svg', '.rail-more-title', 'small']) {
        const first = await logs.locator(selector).boundingBox(), next = await transfers.locator(selector).boundingBox();
        assert(first && next && Math.abs(first.x - next.x) < 1, 'Log menu alignment: ' + selector);
      }
      await menu.screenshot({ path: path.join(output, 'user-more-menu.png') });
      await logs.click();
    }
    else await page.getByRole('button', { name: '日志与分析', exact: true }).click();
    const panel = page.getByRole('dialog', { name: '日志与分析', exact: true }); await expect(panel).toBeVisible();
    await expect(panel.getByRole('heading', { name: '导出排查资料', exact: true })).toBeVisible();
    await expect(panel.locator('.logs-browse-details')).not.toHaveAttribute('open', '');
    await expect(panel.getByRole('heading', { name: '警告和错误记录', exact: true })).toBeHidden();
    await expect(panel.getByRole('button', { name: '导出故障报告', exact: true })).toHaveCount(0);
    await panel.screenshot({ path: path.join(output, edition + '-default.png') });
    await panel.getByText('日志用量与存储状态', { exact: true }).click();
    await expect(panel.getByText('完整执行轨迹', { exact: true }).first()).toBeVisible();
    await expect(panel.getByText(/30.0 MiB/)).toBeVisible(); await expect(panel.getByText(/20.0 MiB/)).toBeVisible();
    await app.evaluate(({ dialog }, output) => { globalThis.__logExportTarget = output; dialog.showSaveDialog = async () => ({ canceled: false, filePath: globalThis.__logExportTarget }); dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); }, path.join(output, edition + '-diagnostic.zip'));
    await page.evaluate(async edition => {
      const api = edition === 'user' ? window.workbench : window.admin;
      await api.call('FIXTURE_UNKNOWN_OPERATION').catch(() => {});
      window.dispatchEvent(new ErrorEvent('error', { message: 'FIXTURE_RENDERER_ERROR token=NEVER_EXPORT_TOKEN', error: new Error('FIXTURE_RENDERER_ERROR token=NEVER_EXPORT_TOKEN') }));
    }, edition);
    await expect.poll(async () => { const names = await fs.readdir(path.join(directory, 'logs')).catch(() => []); let text = ''; for (const name of names) if (name.endsWith('.jsonl')) text += await fs.readFile(path.join(directory, 'logs', name), 'utf8'); return text; }, { timeout: 10000 }).toContain('renderer.error');
    await panel.getByRole('button', { name: '导出排查资料（ZIP）', exact: true }).click(); await expect(panel.getByRole('status')).toContainText('日志包已保存');
    const exported = diagnosticRows(await fs.readFile(path.join(output, edition + '-diagnostic.zip')));
    assert(exported.some(row => row.detail === 'UI_GLOBAL_CRASH'), 'global crash records must be exported without opening the warning/error list');
    assert(exported.some(row => row.detail === 'UI_LIFECYCLE_RECORD'), 'diagnostic export also includes lifecycle records absent from the warning/error list');
    assert.equal(exported.filter(row => row.detail?.startsWith('UI_RETAINED_RECORD_')).length, 24, 'all retained rows must be exported, regardless of the first page size');
    await panel.getByText('日志用量与存储状态', { exact: true }).click();
    await panel.screenshot({ path: path.join(output, edition + '-export.png') });
    await panel.getByText('查看故障记录', { exact: true }).click();
    await expect(panel.locator('.logs-records li')).toHaveCount(20);
    await expect(panel.getByRole('button', { name: '加载更早故障', exact: true })).toBeVisible();
    await app.evaluate((_, target) => { globalThis.__logExportTarget = target; }, path.join(output, edition + '-workflow.zip'));
    await panel.getByText('更多日志操作', { exact: true }).click(); await panel.getByRole('button', { name: '导出工作流分析包', exact: true }).click(); await expect(panel.getByRole('status')).toContainText(edition + '-workflow.zip');
    await page.screenshot({ path: path.join(output, edition + '.png') });
    await panel.getByRole('button', { name: '清理普通日志', exact: true }).click(); await expect(panel.getByRole('status')).toContainText('日志已清理');
    await panel.getByRole('button', { name: '关闭', exact: true }).click(); await expect(panel).toHaveCount(0); assert.deepEqual(errors, []);
    reports.push({ edition, passed: true });
  } finally { await app.close(); }
}
await fs.writeFile(path.join(output, 'verification.json'), JSON.stringify({ reports, data }, null, 2));
console.log('Logging desktop smoke passed: user/admin entry, renderer errors, exports, budgets, cleanup. ' + output);
