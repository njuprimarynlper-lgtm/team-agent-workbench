import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { build } from 'esbuild';

const root = process.cwd();
const out = path.join(root, '.test-data', 'trace-output-ui-' + process.pid + '-' + Date.now());
await mkdir(out, { recursive: true });
await build({
  stdin: {
    contents: `import React from 'react';
import { createRoot } from 'react-dom/client';
import { Toolbox } from './src/renderer/toolbox';
import './src/renderer/styles.css';
createRoot(document.getElementById('root')).render(<Toolbox api={window.workbench} visit={1}
  sessions={[]} onOpenSession={() => {}}/>);`,
    resolveDir: root, sourcefile: 'trace-output-ui-fixture.tsx', loader: 'tsx',
  },
  bundle: true, outfile: path.join(out, 'ui.js'), jsx: 'automatic', platform: 'browser', target: 'chrome120',
});
await writeFile(path.join(out, 'index.html'), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="ui.css"><div id="root"></div><script src="ui.js"></script></html>');

const noChanges = { verdict: 'passed', checks: [] };
const issue = (judgment, index, title) => ({
  judgment, index, title, observation: '轨迹事实', references: [{ kind: 'trajectory', index }],
  reason: '检查依据', nextCheck: '下一项检查',
});
const example = {
  id: 'test-run', title: '消费输出验证', trajectoryFile: 'question1.json', goldFile: 'gold.xlsx',
  source: { sheet: 'Sheet1', row: 2 }, status: 'completed', stage: 4, workflow: 'three-step',
  createdAt: '2026-12-07T00:00:00Z', updatedAt: '2026-12-07T01:00:00Z',
  judgment: { items: [
    issue('correct', 1, '定位到了目标小区'),
    issue('incorrect', 2, '把计数当成故障证据'),
    issue('uncertain', 3, '缺少逐次信令'),
  ], review: noChanges },
  business: {
    items: [{ id: 'bad_inference', title: '业务归因', judgmentItems: [2], basis: 'observed', reason: '错误归因', references: [] }],
    outOfScopeJudgmentItems: [], coverage: 'complete', review: noChanges,
  },
  execution: { items: [], coverage: 'complete', review: noChanges, businessLinks: [] },
};
const history = process.argv[2] ? JSON.parse(await readFile(process.argv[2], 'utf8')).run : example;
const expected = history.judgment.items.map((item, index) => ({ ...item, number: index + 1 }));
const outputDirectory = String.raw`D:\Trace exports`;
const browseDirectory = String.raw`E:\Trace selected`;
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 960, height: 720 } });
page.setDefaultTimeout(8000);
const pageErrors = [];
page.on('pageerror', error => pageErrors.push(error.message));
await page.addInitScript(({ history, browseDirectory }) => {
  const selection = {
    trajectory: { kind: 'trajectory', id: 'trace-id', name: 'question1.json', count: 5, generatedIndices: false },
    gold: { kind: 'gold', id: 'gold-id', name: 'gold.xlsx', rows: [{ id: 'row-id', preview: '第一题', sheet: 'Sheet1', row: 2 }] },
  };
  const runs = new Map([[history.id, history]]);
  const calls = [];
  const output = (destination, id) => {
    const directory = destination + '/' + id;
    return { directory, trajectoryPath: directory + '/question1.json', reportPath: directory + '/report.md', dataPath: directory + '/downstream.json' };
  };
  window.calls = calls;
  window.workbench = { subscribe: () => () => {}, call: async (action, payload) => {
    calls.push({ action, payload });
    if (action === 'toolbox.catalog.list' || action === 'toolbox.mcp.history' || action === 'toolbox.agent.list') return [];
    if (action === 'toolbox.trace.list') return [...runs.values()];
    if (action === 'toolbox.trace.get') return runs.get(payload.id);
    if (action === 'toolbox.trace.pick') return selection[payload.kind];
    if (action === 'choose.directory') return browseDirectory;
    if (action === 'toolbox.trace.export-package') {
      const run = runs.get(payload.id);
      run.outputDirectory = payload.outputDirectory;
      run.output = output(payload.outputDirectory, run.id);
      return run.output;
    }
    if (action === 'toolbox.trace.start') {
      const started = { ...history, id: 'fresh-run', status: 'running', stage: 0, judgment: undefined, business: undefined, execution: undefined,
        outputDirectory: payload.outputDirectory, output: undefined };
      runs.set(started.id, started);
      setTimeout(() => runs.set(started.id, { ...history, id: started.id, outputDirectory: payload.outputDirectory,
        output: output(payload.outputDirectory, started.id) }), 150);
      return started;
    }
    throw Error('Unexpected action ' + action);
  } };
}, { history, browseDirectory });

try {
  await page.goto(pathToFileURL(path.join(out, 'index.html')).href);
  await page.getByRole('region', { name: '最近运行' }).getByRole('button', { name: '查看结果' }).click();
  const judgments = page.getByRole('region', { name: '提取问题', exact: true });
  const rows = judgments.locator('.trace-problem');
  const visible = expected.filter(item => item.judgment !== 'correct');
  await expect(rows).toHaveCount(visible.length);
  await expect(rows.locator('.toolbox-tag').filter({ hasText: '原答正确' })).toHaveCount(0);
  for (const item of visible) {
    const row = rows.getByRole('heading', { name: new RegExp('^' + item.number + '\\. ') });
    await expect(row).toHaveCount(1);
  }
  const linked = history.business.items.flatMap(item => item.judgmentItems)[0];
  await page.getByRole('button', { name: '问题 ' + linked, exact: true }).click();
  await expect(rows.filter({ has: page.getByRole('heading', { name: new RegExp('^' + linked + '\\. ') }) })).toBeFocused();

  await page.getByRole('button', { name: '选择目录', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '输出目录' })).toHaveValue(browseDirectory);
  await page.getByRole('button', { name: '导出分析文件', exact: true }).click();
  await expect(page.getByRole('region', { name: '导出分析文件' }).getByRole('status')).toContainText(browseDirectory + '/' + history.id);
  assert.deepEqual(await page.evaluate(() => window.calls.find(call => call.action === 'toolbox.trace.export-package').payload),
    { id: history.id, outputDirectory: browseDirectory });

  await page.getByRole('button', { name: '分析输入', exact: true }).click();
  await page.getByRole('button', { name: '选择轨迹', exact: true }).click();
  await page.getByRole('button', { name: '选择金标', exact: true }).click();
  await page.getByRole('textbox', { name: '输出目录' }).fill(outputDirectory);
  await page.getByRole('button', { name: '开始分析', exact: true }).click();
  await expect(page.getByRole('region', { name: '导出分析文件' }).getByRole('status')).toContainText(outputDirectory + '/fresh-run');
  assert.deepEqual(await page.evaluate(() => window.calls.find(call => call.action === 'toolbox.trace.start').payload),
    { trajectoryId: 'trace-id', goldId: 'gold-id', rowId: 'row-id', outputDirectory });
  assert.deepEqual(pageErrors, []);
  console.log('Verified ' + visible.length + ' visible judgment rows, stable issue links, and configured automatic and manual export controls.');
} finally {
  await browser.close();
}
