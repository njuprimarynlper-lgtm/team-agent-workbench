import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { finished } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { ZipArchive } from 'archiver';
import { TraceAnalysis } from '../src/core/trace-analysis';
import type { BackgroundTextConversation } from '../src/core/background-text';

const step = (index: number) => ({ kind: 'trajectory' as const, index });
const cell = (value: string) => ({ kind: 'gold' as const, cell: value });
const issue = {
  judgment: 'incorrect', title: '把失败计数归类当成故障起因', index: 160, observation: '根据计数归类排除无线侧。',
  reason: '计数无法证明故障起因。', nextCheck: '比较同期无线指标。', references: [step(160)],
};
const issueReview = {
  verdict: 'revised', checks: [{ target: '小区差异', verdict: 'revised', reason: '原答注意到小区差异。', references: [step(143)] }],
  revision: { ...issue, observation: '注意到小区差异但没有验证。', references: [step(160), step(143)] },
};
const chains = {
  reference: [{ text: '异常时段上行干扰增强', basis: 'observed', references: [cell('C2')] }],
  original: [{ text: '根据计数归类排除无线侧', basis: 'observed', references: [step(160)] }],
  divergence: '归因时缺少同期无线证据。', index: 160,
};
const chainReview = {
  verdict: 'revised', checks: [{ target: '分组数据', verdict: 'revised', reason: '全窗口比例无法证明组间升幅。', references: [cell('C2')] }],
  revision: chains,
};

async function sources(directory: string) {
  const trajectory = path.join(directory, 'conversation_trajectory1.json');
  const gold = path.join(directory, 'gold.xlsx');
  await fs.writeFile(trajectory, JSON.stringify({ conversation_trajectory: [
    { index: 143, role: 'assistant', content: '同站小区的失败率有差异。' },
    { index: 160, role: 'assistant', content: '因 MME 类计数占 99.6%，排除无线侧。' },
  ] }));
  const archive = new ZipArchive();
  const stream = createWriteStream(gold);
  const written = finished(stream);
  archive.pipe(stream);
  archive.append('<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" r:id="rId1"/></sheets></workbook>', { name: 'xl/workbook.xml' });
  archive.append('<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>', { name: 'xl/_rels/workbook.xml.rels' });
  archive.append('<sst><si><t>第 1 题</t></si><si><r><t>上行干扰</t></r><r><t>是主因。</t></r></si></sst>', { name: 'xl/sharedStrings.xml' });
  archive.append('<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>题号</t></is></c></row><row r="2"><c r="A2" t="s"><v>0</v></c><c r="C2" t="s"><v>1</v></c></row></sheetData></worksheet>', { name: 'xl/worksheets/sheet1.xml' });
  await archive.finalize();
  await written;
  return { trajectory, gold };
}

async function untilStopped(service: TraceAnalysis, id: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const current = await service.get(id);
    if (current.status !== 'running') return current;
    await delay(12);
  }
  throw new Error('分析超过测试等待时间');
}

function recordAgents(responses: unknown[]) {
  const roles: { prompts: string[]; closed: boolean }[] = [];
  const factory = (): BackgroundTextConversation => {
    const role = { prompts: [] as string[], closed: false };
    roles.push(role);
    return {
      ask: async prompt => { role.prompts.push(prompt); return JSON.stringify(responses.shift()); },
      close: async () => { role.closed = true; },
    };
  };
  return { roles, factory };
}

test('a picked JSON trajectory and XLSX row run through two independent two-turn agents and export checked evidence', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-analysis-'));
  const agents = recordAgents([issue, issueReview, chains, chainReview]);
  const service = new TraceAnalysis(directory, agents.factory);
  t.after(async () => { await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const input = await sources(directory);
  const trajectory = await service.pick('trajectory', input.trajectory);
  const gold = await service.pick('gold', input.gold);
  assert(trajectory.kind === 'trajectory' && gold.kind === 'gold');
  assert.equal(trajectory.count, 2);
  assert.equal(trajectory.generatedIndices, false);
  assert.deepEqual(gold.rows.map(row => row.row), [1, 2]);
  assert.match(gold.rows[1].preview, /上行干扰是主因/);
  const running = await service.start(trajectory.id, gold.id, gold.rows[1].id);
  const result = await untilStopped(service, running.id);
  assert.equal(result.status, 'completed', result.error ?? '');
  assert.equal(result.stage, 4);
  assert.equal(result.issueReview?.revision?.index, 160);
  assert.equal(result.chainReview?.checks[0].verdict, 'revised');
  assert.deepEqual(agents.roles.map(role => role.prompts.length), [2, 2]);
  assert.match(agents.roles[0].prompts[0], /第一阶段/);
  assert.match(agents.roles[0].prompts[1], /第三阶段/);
  assert.match(agents.roles[1].prompts[0], /第二阶段/);
  assert.match(agents.roles[1].prompts[1], /第四阶段/);
  assert(agents.roles.every(role => role.prompts[0].includes('答题轨迹（只读数据）') && !role.prompts[1].includes('答题轨迹（只读数据）')));
  assert.match((await service.evidence(running.id, step(143))).text, /同站小区/);
  assert.deepEqual(await service.evidence(running.id, cell('C2')), { label: 'Sheet1!C2', text: '上行干扰是主因。' });
  assert.match(await service.report(running.id, 'md'), /全窗口比例无法证明组间升幅/);
  assert.equal(JSON.parse(await service.report(running.id, 'json')).id, running.id);
  assert.equal((await service.list())[0].id, running.id);
  await service.close();
  assert(agents.roles.every(role => role.closed));
  const reopened = new TraceAnalysis(directory, agents.factory);
  assert.equal((await reopened.get(running.id)).status, 'completed');
  await reopened.close();
});

test('an invented step stops the current phase and retry preserves the earlier accepted issue', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-analysis-'));
  const agents = recordAgents([issue, { ...issueReview, checks: [{ ...issueReview.checks[0], references: [step(999)] }] }, issueReview, chains, chainReview]);
  const service = new TraceAnalysis(directory, agents.factory);
  t.after(async () => { await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const input = await sources(directory);
  const trace = await service.pick('trajectory', input.trajectory);
  const gold = await service.pick('gold', input.gold);
  assert(gold.kind === 'gold');
  const launched = await service.start(trace.id, gold.id, gold.rows[1].id);
  const failed = await untilStopped(service, launched.id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.stage, 1);
  assert.match(failed.error || '', /999/);
  assert.equal(failed.issue?.index, 160);
  const retried = await service.retry(launched.id);
  assert.equal(retried.id, launched.id);
  const completed = await untilStopped(service, launched.id);
  assert.equal(completed.status, 'completed', completed.error ?? '');
  assert.deepEqual(agents.roles.map(role => role.prompts.length), [1, 1, 2, 1]);
});
