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
  const scenario = { cards: [], history: [], calls: [], failRefresh: false, waitOnRun: false, skillAvailable: false,
    bundled: false, agentRuns: [], defaults: { provider: 'codex' }, cardDefaults: {}, agentErrors: {} };
  window.scenario = scenario;
  const endpoint = 'https://mcp.example.com/radio';
  const inputSchema = { type: 'object', required: ['cell', 'count'], properties: {
    cell: { type: 'string', title: '小区' }, count: { type: 'integer', title: '数量' },
    live: { type: 'boolean', title: '实时数据' }, mode: { type: 'string', enum: ['hourly', 'daily'], title: '频率' },
    range: { type: 'object', title: '时间范围' },
  } };
  const mcp = { id: 'query-kpi', label: '查询小区 KPI', type: 'mcp', url: endpoint, tool: 'query_kpi', inputSchema };
  const skill = { id: 'review-kpi', label: '核查指标', type: 'skill', name: 'radio-kpi-review', description: '核查指定小区的指标异常。', requires: [mcp.id] };
  const bundled = { id: 'kpi-independent', name: '独立指标核查工具', version: '1.0.0', entries: [{ ...skill, label: '独立核查指标', requires: [], isolated: true }] };
  const file = { id: '483912d1-fcb5-43a7-98ec-28b5f4a03753', name: '样例.csv' };
  const providers = [{ id: 'codex', label: 'Codex', models: [
    { id: 'default-model', name: '默认模型', isDefault: true, defaultReasoningEffort: 'medium', reasoningEfforts: [{ id: 'medium' }, { id: 'high' }] },
    { id: 'other-model', name: '另一个模型', reasoningEfforts: [{ id: 'medium' }] },
  ] }, { id: 'claude', label: 'Claude Code', models: [
    { id: 'sonnet', name: 'Sonnet', isDefault: true, reasoningEfforts: [{ id: 'medium' }, { id: 'high' }] },
    { id: 'opus', name: 'Opus', reasoningEfforts: [{ id: 'high' }, { id: 'max' }] },
  ] }];
  const existing = '5555dbab-753f-4338-ab43-e479dde07619';
  window.sessions = [{ id: existing, title: '项目工作会话', provider: 'codex', purpose: 'work' },
    { id: 'f04cedba-fd6b-43b3-9faf-795103da06b3', title: 'Claude Code 工作会话', provider: 'claude', purpose: 'work' },
    { id: 'd316950f-9179-416c-9163-fe3268ed6bb8', title: 'Cursor 工作会话', provider: 'cursor', purpose: 'work' },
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
    if (action === 'toolbox.catalog.import' && scenario.bundled) return save(bundled);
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
    if (action === 'toolbox.agent.options') return { providers: providers.map(provider => ({ ...provider, error: scenario.agentErrors[provider.id] })),
      defaults: scenario.defaults, card: scenario.cardDefaults[payload.cardId] };
    if (action === 'toolbox.agent.configure') {
      if (payload.cardId) scenario.cardDefaults[payload.cardId] = payload.choice;
      else scenario.defaults = payload.choice || { provider: 'codex' };
      return true;
    }
    if (action === 'toolbox.agent.pick') return [file];
    if (action === 'toolbox.agent.list') return scenario.agentRuns.map(run => ({ ...run, messages: [] }));
    if (action === 'toolbox.agent.start') {
      const run = { id: crypto.randomUUID(), label: bundled.name, cardId: payload.cardId, entryId: payload.entryId,
        choice: payload.choice, status: 'running', progress: '正在检查参考文件', startedAt: new Date().toISOString(),
        messages: [{ role: 'user', text: payload.text }], files: payload.fileIds.includes(file.id) ? [file] : [] };
      scenario.agentRuns.unshift(run);
      return structuredClone(run);
    }
    if (action.startsWith('toolbox.agent.')) {
      const run = scenario.agentRuns.find(item => item.id === payload.id);
      if (!run) throw Error('未找到运行记录');
      if (action === 'toolbox.agent.followup') {
        run.messages.push({ role: 'user', text: payload.text }, { role: 'assistant', text: '这是追问结果。' });
      }
      if (action === 'toolbox.agent.finish') run.status = 'completed';
      if (action === 'toolbox.agent.cancel') run.status = 'canceled';
      return structuredClone(run);
    }
    if (action === 'copy') { scenario.copied = payload; return true; }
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
  const importedSkill = catalog.getByRole('article').filter({ has: page.getByRole('heading', { name: '独立核查 Skill' }) });
  await importedSkill.getByRole('button', { name: '在会话中使用' }).click();
  const skill = page.getByRole('dialog', { name: '核查指标', exact: true });
  await expect(skill.getByLabel('目标工作会话').locator('option')).toHaveText(['选择会话', '项目工作会话 · Codex', 'Claude Code 工作会话 · Claude Code']);
  await page.evaluate(() => { window.scenario.skillAvailable = true; });
  await skill.getByLabel('目标工作会话').selectOption({ label: 'Claude Code 工作会话 · Claude Code' });
  await skill.getByLabel('发送内容').fill('在 Claude Code 会话核查。');
  await skill.getByRole('button', { name: '发送到会话' }).click();
  await expect(skill).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.openedSession), 'f04cedba-fd6b-43b3-9faf-795103da06b3');
  await page.evaluate(() => { window.scenario.skillAvailable = false; });
  await page.getByRole('button', { name: '添加工具', exact: true }).click();
  await add.getByLabel('接入方式').selectOption('manifest');
  await add.getByRole('button', { name: '选择 toolbox.json' }).click();
  const mixed = catalog.getByRole('article').filter({ has: page.getByRole('heading', { name: '无线指标核查工具' }) });
  await expect(mixed.getByRole('button', { name: '运行', exact: true })).toBeEnabled();
  await mixed.getByRole('button', { name: '在会话中使用' }).click();
  const sessionId = await skill.getByLabel('目标工作会话').inputValue();
  assert.ok(sessionId);
  await expect(skill.getByLabel('目标工作会话').locator('option')).toHaveText(['选择会话', '项目工作会话 · Codex']);
  await skill.getByLabel('发送内容').fill('请核查 A1 小区。');
  await skill.getByRole('button', { name: '发送到会话' }).click();
  await expect(skill.getByRole('alert')).toContainText('目标会话缺少已配置的 MCP 工具');
  await page.evaluate(() => { window.scenario.skillAvailable = true; });
  await skill.getByRole('button', { name: '发送到会话' }).click();
  await expect(skill).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.openedSession), sessionId);
  assert.deepEqual(await page.evaluate(() => window.scenario.calls.filter(call => call.action === 'toolbox.skill.use').at(-1).payload),
    { cardId: 'radio-kpi', entryId: 'review-kpi', sessionId, text: '请核查 A1 小区。' });

  await page.getByRole('button', { name: 'Agent 设置', exact: true }).click();
  const globalSettings = page.getByRole('dialog', { name: '工具箱 Agent 设置' });
  await expect(globalSettings.getByLabel('Agent', { exact: true }).locator('option')).toHaveText(['Codex', 'Claude Code']);
  await globalSettings.getByLabel('Agent', { exact: true }).selectOption('claude');
  await expect(globalSettings.getByLabel('模型').locator('option')).toHaveText(['Agent 默认（Sonnet）', 'Sonnet', 'Opus']);
  await globalSettings.getByLabel('模型').selectOption('opus');
  await globalSettings.getByLabel('思考强度').selectOption('max');
  await globalSettings.getByRole('button', { name: '保存默认配置' }).click();
  await expect(globalSettings).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.scenario.defaults), { provider: 'claude', model: 'opus', effort: 'max' });

  await page.evaluate(() => { window.scenario.bundled = true; });
  await page.getByRole('button', { name: '添加工具', exact: true }).click();
  await add.getByLabel('接入方式').selectOption('manifest');
  await add.getByRole('button', { name: '选择 toolbox.json' }).click();
  const bundled = catalog.getByRole('article').filter({ has: page.getByRole('heading', { name: '独立指标核查工具' }) });
  await bundled.getByRole('button', { name: '默认 Agent' }).click();
  const cardSettings = page.getByRole('dialog', { name: '独立指标核查工具的默认 Agent' });
  await expect(cardSettings.getByLabel('Agent', { exact: true })).toHaveValue('claude');
  await expect(cardSettings.getByLabel('模型')).toHaveValue('opus');
  await expect(cardSettings.getByLabel('思考强度')).toHaveValue('max');
  await cardSettings.getByLabel('Agent', { exact: true }).selectOption('codex');
  await expect(cardSettings.getByLabel('模型')).toHaveValue('');
  await expect(cardSettings.getByLabel('思考强度')).toHaveValue('');
  await cardSettings.getByLabel('模型').selectOption('other-model');
  await cardSettings.getByRole('button', { name: '保存默认配置' }).click();
  await expect(cardSettings).toHaveCount(0);

  const start = page.getByRole('dialog', { name: '独立运行 · 独立核查指标' });
  const details = page.getByRole('dialog', { name: '独立指标核查工具', exact: true });
  const agentHistory = page.getByRole('region', { name: '独立运行记录' });
  await bundled.getByRole('button', { name: '独立运行' }).click();
  await expect(start.getByLabel('Agent', { exact: true })).toHaveValue('codex');
  await expect(start.getByLabel('模型')).toHaveValue('other-model');
  await start.getByLabel('Agent', { exact: true }).selectOption('claude');
  await start.getByLabel('模型').selectOption('sonnet');
  await start.getByLabel('本次任务').fill('核查本次上传的指标。');
  await start.getByRole('button', { name: '选取参考文件' }).click();
  await expect(start.getByRole('list', { name: '本次参考文件' })).toContainText('样例.csv');
  await start.getByRole('button', { name: '开始运行' }).click();
  await expect(details).toContainText('正在检查参考文件');
  await expect(details).toContainText('Claude Code · sonnet');
  assert.deepEqual(await page.evaluate(() => window.scenario.calls.find(call => call.action === 'toolbox.agent.start').payload), {
    cardId: 'kpi-independent', entryId: 'review-kpi', text: '核查本次上传的指标。', fileIds: ['483912d1-fcb5-43a7-98ec-28b5f4a03753'], choice: { provider: 'claude', model: 'sonnet' },
  });
  await details.getByRole('button', { name: '后台运行' }).click();
  await expect(agentHistory).toContainText('Claude Code · sonnet');
  await agentHistory.getByRole('button', { name: '查看进度' }).click();
  await page.evaluate(() => {
    const [run] = window.scenario.agentRuns;
    run.status = 'ready';
    run.messages.push({ role: 'assistant', text: '独立运行首轮结果。' });
  });
  await expect(details).toContainText('独立运行首轮结果。');
  await details.getByLabel('追问').fill('说明判断依据。');
  await details.getByRole('button', { name: '发送追问' }).click();
  await expect(details).toContainText('这是追问结果。');
  await details.getByRole('button', { name: '复制最新回复' }).click();
  await expect(details).toContainText('已复制最新回复。');
  assert.equal(await page.evaluate(() => window.scenario.copied), '这是追问结果。');
  await details.getByRole('button', { name: '结束运行' }).click();
  await expect(details.getByText('已完成', { exact: true })).toBeVisible();
  await details.getByRole('button', { name: '关闭', exact: true }).click();
  await page.evaluate(() => { window.scenario.agentErrors.codex = 'Codex 暂时不可用'; });
  await bundled.getByRole('button', { name: '独立运行' }).click();
  await expect(start.getByLabel('Agent', { exact: true })).toHaveValue('codex');
  await expect(start.getByLabel('模型')).toHaveValue('other-model');
  await expect(start.getByRole('alert')).toContainText('Codex 暂时不可用');
  await start.getByLabel('本次任务').fill('另一项任务。');
  await expect(start.getByRole('button', { name: '开始运行' })).toBeDisabled();
  await start.getByLabel('Agent', { exact: true }).selectOption('claude');
  await start.getByRole('button', { name: '开始运行' }).click();
  await details.getByRole('button', { name: '取消运行' }).click();
  await expect(details.getByText('已取消', { exact: true })).toBeVisible();
  await details.getByRole('button', { name: '关闭', exact: true }).click();

  await catalog.getByRole('button', { name: '打开工具' }).click();
  await expect(page.getByRole('heading', { name: '配置分析输入' })).toBeVisible();
  assert.deepEqual(pageErrors, []);
  console.log('Toolbox integration UI passed: MCP, Skill handoff, Codex and Claude Code selection, files, progress, follow-up, cancellation and built-in Trace.');
} finally { await browser.close(); }
