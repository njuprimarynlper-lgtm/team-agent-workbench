import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { build } from 'esbuild';

const root = process.cwd();
const out = path.join(root, '.test-data', 'toolbox-integrations-' + Date.now());
await fs.mkdir(out, { recursive: true });
await build({
  stdin: {
    contents: `import React from 'react';
import { createRoot } from 'react-dom/client';
import { Toolbox } from './src/renderer/toolbox';
import './src/renderer/styles.css';
createRoot(document.getElementById('root')).render(<Toolbox api={window.workbench} visit={1}
  sessions={window.sessions} selectedSessionId={window.sessions[0].id} onOpenSession={session => window.openedSession = session.id}/>);`,
    resolveDir: root, sourcefile: 'toolbox-integrations-fixture.tsx', loader: 'tsx',
  },
  bundle: true, outfile: path.join(out, 'ui.js'), jsx: 'automatic', platform: 'browser', target: 'chrome120',
});
await fs.writeFile(path.join(out, 'index.html'), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="ui.css"><div id="root"></div><script src="ui.js"></script></html>');
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 960, height: 720 } });
page.setDefaultTimeout(8000);
const pageErrors = [];
page.on('pageerror', error => pageErrors.push(error.message));
await page.addInitScript(() => {
  const scenario = { cards: [], history: [], calls: [], failRefresh: false, waitOnRun: false, skillAvailable: false };
  window.scenario = scenario;
  const endpoint = 'https://mcp.example.com/radio';
  const inputSchema = { type: 'object', required: ['cell', 'count'], properties: {
    cell: { type: 'string', title: '小区' }, count: { type: 'integer', title: '数量' },
    live: { type: 'boolean', title: '实时数据' }, mode: { type: 'string', enum: ['hourly', 'daily'], title: '频率' },
    range: { type: 'object', title: '时间范围' },
  } };
  const mcp = { id: 'query-kpi', label: '查询小区 KPI', type: 'mcp', url: endpoint, tool: 'query_kpi', inputSchema };
  const skill = { id: 'review-kpi', label: '核查指标', type: 'skill', name: 'radio-kpi-review', description: '核查指定小区的指标异常。', requires: [mcp.id] };
  const existing = '5555dbab-753f-4338-ab43-e479dde07619';
  window.sessions = [{ id: existing, title: '项目工作会话', provider: 'codex', purpose: 'work' },
    { id: '393be093-391e-4d15-b602-ce75fdc22f01', title: '已关闭的会话', provider: 'codex', purpose: 'work', closedAt: '2026-01-01' }];
  const save = card => { scenario.cards = [...scenario.cards.filter(item => item.id !== card.id), card]; return card; };
  window.workbench = { subscribe: () => () => {}, call: async (action, payload) => {
    scenario.calls.push({ action, payload });
    if (action === 'toolbox.trace.list') return [];
    if (action === 'toolbox.catalog.list') return scenario.cards;
    if (action === 'toolbox.catalog.discover') {
      if (payload.url !== endpoint) throw Error('MCP 服务拒绝访问，请检查该服务的认证或访问权限');
      return [{ name: 'query_kpi', title: '查询小区 KPI', inputSchema }, { name: 'other_tool', title: '另一个入口', inputSchema: {} }];
    }
    if (action === 'toolbox.catalog.addMcp') return save({ id: 'mcp-direct', name: '直连 MCP', version: '1.0.0', entries: [mcp] });
    if (action === 'toolbox.catalog.import') return payload.kind === 'manifest' ? save({ id: 'radio-kpi', name: '无线指标核查工具', version: '1.0.0', entries: [mcp, skill] }) :
      save({ id: 'single-skill', name: '独立核查 Skill', version: '1.0.0', entries: [{ ...skill, requires: [] }] });
    if (action === 'toolbox.catalog.refresh') {
      const card = scenario.cards.find(item => item.id === payload.cardId);
      return save({ ...card, entries: card.entries.map(entry => ({ ...entry, ...(scenario.failRefresh ? { error: 'MCP 服务未公布该工具' } : { error: undefined }) })) });
    }
    if (action === 'toolbox.catalog.remove') {
      scenario.cards = scenario.cards.filter(card => card.id !== payload.cardId);
      return true;
    }
    if (action === 'toolbox.mcp.history') return scenario.history;
    if (action === 'toolbox.mcp.run') {
      const record = { id: payload.requestId, cardId: payload.cardId, entryId: payload.entryId, label: mcp.label, status: 'running', startedAt: new Date().toISOString() };
      scenario.history = [record, ...scenario.history];
      if (scenario.waitOnRun) await new Promise(resolve => { scenario.finish = resolve; });
      const final = { ...record, finishedAt: new Date().toISOString(), ...(scenario.waitOnRun ? { status: 'canceled' } :
        { status: 'completed', result: { content: [{ type: 'text', text: '查询返回 2 行数据' }] } }) };
      scenario.history = [final, ...scenario.history.slice(1)];
      return final;
    }
    if (action === 'toolbox.mcp.cancel') { scenario.finish(); return true; }
    if (action === 'toolbox.skill.use') {
      if (!scenario.skillAvailable) throw Error('目标会话缺少已配置的 MCP 工具 query_kpi');
      return true;
    }
    throw Error(action);
  } };
});

try {
  await page.goto(pathToFileURL(path.join(out, 'index.html')).href);
  const catalog = page.getByRole('region', { name: '工具列表' });
  await expect(catalog.getByRole('heading', { name: '错误轨迹分析' })).toBeVisible();

  await page.getByRole('button', { name: '添加工具', exact: true }).click();
  const add = page.getByRole('dialog', { name: '添加工具' });
  await add.getByRole('textbox', { name: 'MCP 服务地址', exact: true }).fill('https://mcp.example.com/locked');
  await add.getByRole('button', { name: '检测', exact: true }).click();
  await expect(add.getByRole('alert')).toContainText('该服务的认证或访问权限');
  await add.getByRole('textbox', { name: 'MCP 服务地址', exact: true }).fill('https://mcp.example.com/radio');
  await add.getByRole('button', { name: '检测', exact: true }).click();
  await add.getByRole('checkbox', { name: /查询小区 KPI/ }).check();
  await expect(add.getByRole('checkbox', { name: /另一个入口/ })).not.toBeChecked();
  await add.getByRole('button', { name: '添加所选工具' }).click();
  await expect(add).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.scenario.calls.find(call => call.action === 'toolbox.catalog.addMcp').payload.tools), ['query_kpi']);

  const direct = catalog.getByRole('article').filter({ has: page.getByRole('heading', { name: '直连 MCP' }) });
  await direct.getByRole('button', { name: '运行', exact: true }).click();
  const run = page.getByRole('dialog', { name: '查询小区 KPI' });
  await run.getByLabel(/小区/).fill('A1');
  await run.getByLabel(/数量/).fill('2');
  await run.getByLabel(/实时数据/).selectOption('false');
  await run.getByLabel(/频率/).selectOption({ label: 'daily' });
  await run.getByLabel(/时间范围/).fill('{"date":"2026-01-02"}');
  await run.getByRole('button', { name: '运行工具', exact: true }).click();
  await expect(run).toContainText('查询返回 2 行数据');
  assert.deepEqual(await page.evaluate(() => window.scenario.calls.find(call => call.action === 'toolbox.mcp.run').payload.args),
    { cell: 'A1', count: 2, live: false, mode: 'daily', range: { date: '2026-01-02' } });
  await run.getByRole('button', { name: '关闭', exact: true }).click();
  const history = page.getByRole('region', { name: 'MCP 运行记录' });
  await history.getByRole('button', { name: '查看结果' }).click();
  await expect(run).toContainText('查询返回 2 行数据');
  await page.keyboard.press('Escape');
  await expect(run).toHaveCount(0);

  await page.evaluate(() => { window.scenario.waitOnRun = true; });
  await direct.getByRole('button', { name: '运行', exact: true }).click();
  await run.getByRole('button', { name: '输入完整 JSON' }).click();
  await run.getByLabel('JSON 参数对象').fill('[1]');
  await run.getByRole('button', { name: '运行工具', exact: true }).click();
  await expect(run.getByRole('alert')).toContainText('参数必须是 JSON 对象');
  await run.getByLabel('JSON 参数对象').fill('{"cell":"A1","count":2}');
  await run.getByRole('button', { name: '运行工具', exact: true }).click();
  await run.getByRole('button', { name: '取消运行' }).click();
  await expect(run.getByText('已取消', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.evaluate(() => { window.scenario.failRefresh = true; });
  await direct.getByRole('button', { name: '重新检测' }).click();
  await expect(direct).toContainText('MCP 服务未公布该工具');
  await expect(direct.getByRole('button', { name: '运行', exact: true })).toBeDisabled();
  await direct.getByRole('button', { name: '移除' }).click();
  await expect(direct).toHaveCount(0);

  await page.getByRole('button', { name: '添加工具', exact: true }).click();
  await add.getByLabel('接入方式').selectOption('skill');
  await add.getByRole('button', { name: '选择 Skill 目录' }).click();
  await expect(catalog.getByRole('heading', { name: '独立核查 Skill' })).toBeVisible();
  await page.getByRole('button', { name: '添加工具', exact: true }).click();
  await add.getByLabel('接入方式').selectOption('manifest');
  await add.getByRole('button', { name: '选择 toolbox.json' }).click();
  const mixed = catalog.getByRole('article').filter({ has: page.getByRole('heading', { name: '无线指标核查工具' }) });
  await expect(mixed.getByRole('button', { name: '运行', exact: true })).toBeEnabled();
  await mixed.getByRole('button', { name: '在会话中使用' }).click();
  const skill = page.getByRole('dialog', { name: '核查指标', exact: true });
  const sessionId = await skill.getByLabel('目标工作会话').inputValue();
  assert.ok(sessionId);
  await expect(skill.getByLabel('目标工作会话').locator('option')).toHaveCount(2);
  await skill.getByLabel('发送内容').fill('请核查 A1 小区。');
  await skill.getByRole('button', { name: '发送到会话' }).click();
  await expect(skill.getByRole('alert')).toContainText('目标会话缺少已配置的 MCP 工具');
  await page.evaluate(() => { window.scenario.skillAvailable = true; });
  await skill.getByRole('button', { name: '发送到会话' }).click();
  await expect(skill).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.openedSession), sessionId);
  assert.deepEqual(await page.evaluate(() => window.scenario.calls.filter(call => call.action === 'toolbox.skill.use').at(-1).payload),
    { cardId: 'radio-kpi', entryId: 'review-kpi', sessionId, text: '请核查 A1 小区。' });

  await catalog.getByRole('button', { name: '打开工具' }).click();
  await expect(page.getByRole('heading', { name: '配置分析输入' })).toBeVisible();
  assert.deepEqual(pageErrors, []);
  console.log('Toolbox integration UI passed: discovery, typed and JSON arguments, history, cancellation, import, Skill handoff and built-in Trace.');
} finally { await browser.close(); }
