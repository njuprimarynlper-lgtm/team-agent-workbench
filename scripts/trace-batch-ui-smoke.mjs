import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { build } from 'esbuild';

const root = process.cwd();
const out = path.join(root, '.test-data', 'trace-batch-ui-' + process.pid + '-' + Date.now());
await mkdir(out, { recursive: true });
await build({
  stdin: {
    contents: `import React from 'react';
import { createRoot } from 'react-dom/client';
import { Toolbox } from './src/renderer/toolbox';
import './src/renderer/styles.css';
createRoot(document.getElementById('root')).render(<Toolbox api={window.workbench} visit={1}
  sessions={[]} onOpenSession={() => {}}/>);`,
    resolveDir: root, sourcefile: 'trace-batch-ui-fixture.tsx', loader: 'tsx',
  },
  bundle: true, outfile: path.join(out, 'ui.js'), jsx: 'automatic', platform: 'browser', target: 'chrome120',
});
await writeFile(path.join(out, 'index.html'), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="ui.css"><div id="root"></div><script src="ui.js"></script></html>');
const outputDirectory = String.raw`D:\Trace exports`;
const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 760 } });
  page.setDefaultTimeout(8000);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(({ directory }) => {
    const files = ['conversation_trajectory4', 'conversation_trajectory5', '第6题', 'draft9'].map((name, i) => ({
      kind: 'trajectory', id: 'file-' + (i + 4), name: name + '.json', count: 20, generatedIndices: false,
    }));
    const rows = [
      { id: '0:5', row: 5, sheet: 'Sheet1', preview: '题目四', questionNumber: 4 },
      { id: '0:6', row: 6, sheet: 'Sheet1', preview: '题目五', questionNumber: 5 },
      { id: '0:7', row: 7, sheet: 'Sheet1', preview: '题目六', questionNumber: 6 },
      { id: '1:3', row: 3, sheet: 'Sheet2', preview: '另一道题目五', questionNumber: 5 },
      { id: '1:9', row: 9, sheet: 'Sheet2', preview: '题目九', questionNumber: 9 },
    ];
    const today = '2026-12-08T09:00:00Z';
    let batch;
    const calls = [];
    window.calls = calls;
    window.changeBatch = (status, patches) => {
      batch = { ...batch, status, runs: batch.runs.map((run, i) => ({ ...run, ...patches[i] })) };
    };
    window.workbench = { subscribe: () => () => {}, call: async (action, payload) => {
      calls.push({ action, payload });
      if (['toolbox.catalog.list', 'toolbox.mcp.history', 'toolbox.agent.list', 'toolbox.trace.list'].includes(action)) return [];
      if (action === 'toolbox.trace.batch-list') return batch ? [{ id: batch.id, count: batch.count, createdAt: batch.createdAt }] : [];
      if (action === 'toolbox.trace.pick-many') return { files, errors: [{ name: 'bad.json', message: '轨迹文件不是有效的 JSON' }] };
      if (action === 'toolbox.trace.pick' && payload.kind === 'gold') return { id: 'gold-id', kind: 'gold', name: 'gold.xlsx', rows };
      if (action === 'choose.directory') return directory;
      if (action === 'toolbox.trace.batch-start') {
        batch = { id: 'batch-id', count: payload.entries.length, status: 'running', createdAt: today,
          runs: payload.entries.map(({ trajectoryId, rowId }, i) => {
            const { sheet, row } = rows.find(item => item.id === rowId);
            return { id: 'run-' + i, batchId: 'batch-id', trajectoryFile: files.find(item => item.id === trajectoryId).name,
              title: '第' + (i + 4) + '题分析', goldFile: 'gold.xlsx', status: i === 0 ? 'running' : 'queued',
              stage: i === 0 ? 1 : 0, createdAt: today, updatedAt: today, source: { sheet, row }, workflow: 'three-step' };
          }),
        };
        return batch;
      }
      if (action === 'toolbox.trace.batch-get') return batch;
      if (action === 'toolbox.trace.batch-resume') {
        window.changeBatch('running', [{}, {}, { status: 'running' }]);
        return batch;
      }
      if (action === 'toolbox.trace.batch-cancel') {
        window.changeBatch('canceled', [{}, {}, { status: 'canceled' }]);
        return batch;
      }
      if (action === 'toolbox.trace.get') return batch.runs.find(run => run.id === payload.id);
      throw Error('Unexpected action ' + action);
    } };
  }, { directory: outputDirectory });

  await page.goto(pathToFileURL(path.join(out, 'index.html')).href);
  await page.getByRole('button', { name: '批量分析', exact: true }).click();
  await page.getByRole('button', { name: '选择多个轨迹', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('bad.json');
  await page.getByRole('button', { name: '选择金标', exact: true }).click();
  const rowFor = name => page.getByRole('combobox', { name: name + '.json 的金标行', exact: true });
  await expect(rowFor('conversation_trajectory4')).toHaveValue('0:5');
  await expect(rowFor('conversation_trajectory5')).toHaveValue('');
  await expect(rowFor('第6题')).toHaveValue('0:7');
  await expect(rowFor('draft9')).toHaveValue('');
  await expect(page.getByRole('button', { name: '开始分析 4 条' })).toBeDisabled();
  await rowFor('conversation_trajectory5').selectOption('1:3');
  await page.getByRole('button', { name: '移除 draft9.json', exact: true }).click();
  await page.getByRole('button', { name: '选择目录', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '输出目录' })).toHaveValue(outputDirectory);
  await page.getByRole('button', { name: '开始分析 3 条' }).click();
  await expect(page.getByRole('heading', { name: '批量分析进度', exact: true })).toBeVisible();
  assert.deepEqual(await page.evaluate(() => window.calls.find(call => call.action === 'toolbox.trace.batch-start').payload), {
    goldId: 'gold-id',
    entries: [
      { trajectoryId: 'file-4', rowId: '0:5' },
      { trajectoryId: 'file-5', rowId: '1:3' },
      { trajectoryId: 'file-6', rowId: '0:7' },
    ],
    outputDirectory,
  });
  const queue = page.getByRole('list', { name: '轨迹队列' });
  await expect(queue.getByText('排队中')).toHaveCount(2);
  await expect(queue.getByText('业务根因 (2/4)', { exact: false })).toBeVisible();
  await page.evaluate(directory => window.changeBatch('running', [
    { status: 'completed', stage: 4, output: { directory: directory + '/4' } },
    { status: 'failed', stage: 1, error: '演示：校验失败' },
    { status: 'running', stage: 2 },
  ]), outputDirectory);
  await expect(queue.getByText('演示：校验失败')).toBeVisible();
  await expect(queue.getByText('工具与 Skill 执行错误 (3/4)', { exact: false })).toBeVisible();
  await queue.getByRole('button', { name: '查看结果', exact: true }).click();
  await expect(page.getByRole('heading', { name: '第4题分析' })).toBeVisible();
  await page.getByRole('button', { name: '返回批次', exact: true }).click();
  await expect(queue.getByText('已完成', { exact: true })).toHaveCount(1);
  await page.evaluate(() => window.changeBatch('interrupted', [{}, {}, { status: 'interrupted' }]));
  await page.getByRole('button', { name: '继续批次', exact: true }).click();
  await page.getByRole('button', { name: '停止批次', exact: true }).click();
  await expect(queue.getByText('已取消', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '批量分析输入', exact: true }).click();
  await page.getByRole('region', { name: '批量运行记录', exact: true }).getByRole('button', { name: '查看批次' }).click();
  await expect(page.getByRole('heading', { name: '批量分析进度', exact: true })).toBeVisible();
  assert.deepEqual(pageErrors, []);
  console.log('Verified file selection, exact/ambiguous pairings, shared output, queue polling, result navigation, interrupt/resume, stop, and history.');
} finally {
  await browser.close();
}
