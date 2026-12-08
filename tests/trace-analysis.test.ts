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
import { displayAnnotationText } from '../src/shared/display-annotations';
import { traceBusinessChain, traceBusinessErrorTargets, traceExecutionChain, traceExecutionRootCandidates, traceStitchedChain, traceBusinessStepSchema, traceExecutionStepSchema, traceIssueSchema, traceChainMermaid, type TraceAssessment, type TraceBusinessCause, type TraceChain } from '../src/shared/trace-analysis';
import type { BackgroundTextConversation } from '../src/core/background-text';
import type { BackgroundReadTool } from '../src/core/agents';

const step = (index: number) => ({ kind: 'trajectory' as const, index });
const cell = (value: string) => ({ kind: 'gold' as const, cell: value });
const handoffAction = { index: 143, timing: 'after' as const, action: '调用无线核查 Skill', reason: '已经得到目标小区及待核对的异常时间窗。' };
const issue = {
  judgment: 'incorrect', title: '把失败计数归类当成故障起因', index: 160, observation: '根据计数归类排除无线侧。',
  reason: '计数无法证明故障起因。', nextCheck: '比较同期无线指标。', references: [step(160)],
};
const secondIssue = {
  ...issue, title: '注意到小区差异但未验证', index: 143, references: [step(143)],
};
const judgment = { items: [issue, secondIssue] };
const correctedIssue = { ...issue, observation: '注意到小区差异但没有验证。', references: [step(160), step(143)] };
const judgmentReview = {
  verdict: 'revised', checks: [{ target: '小区差异', verdict: 'revised', reason: '原答注意到小区差异。', references: [step(143)] }],
  revision: { items: [correctedIssue, secondIssue] },
};
const businessBranch = {
  id: 'business-counts',
  judgmentItems: [1, 2],
  decisionNodeIds: ['radio', 'hypothesis'],
  title: '混淆失败类别和实际故障原因',
  reason: '失败计数的归类不能支持排除无线侧。',
  basis: 'observed',
  references: [step(160), cell('C2')],
  chain: {
    nodes: [
      { id: 'numbers', title: '先查看小区失败统计', detail: '注意到同站小区的失败率有差异。', kind: 'observed',
        assessment: 'correct', references: [step(143)] },
      { id: 'radio', title: '排除无线侧', detail: '用失败归类来代替无线指标。', kind: 'observed',
        assessment: 'incorrect', assessmentReason: '失败类别不能证明无线指标正常。', references: [step(160)] },
      { id: 'hypothesis', title: '把分类当成故障起因', detail: '用失败类计数占比 99.6% 推定故障位置。', kind: 'observed',
        assessment: 'incorrect', assessmentReason: '计数反映分类，不能识别发生故障的设备。', references: [step(160)] },
      { id: 'gold', title: '核对金标指向的上行干扰', detail: '应把干扰和失败窗口对齐再判定。', kind: 'guidance',
        assessment: 'correct', references: [cell('C2')] },
      { id: 'answer', title: '提交排除无线侧的归因', detail: '把 MME 类计数占比当成排除无线侧的依据。', kind: 'observed',
        assessment: 'incorrect', assessmentReason: '结论排除了金标支持的无线干扰。', references: [step(160)] },
    ],
    edges: [
      { from: 'numbers', to: 'radio', label: '原答分支', kind: 'observed' },
      { from: 'numbers', to: 'hypothesis', kind: 'observed' },
      { from: 'numbers', to: 'gold', label: '业务核对', kind: 'inferred' },
      { from: 'radio', to: 'answer', kind: 'observed' },
      { from: 'hypothesis', to: 'answer', kind: 'observed' },
      { from: 'gold', to: 'answer', kind: 'inferred' },
    ],
  },
};
const business = { coverage: 'complete', items: [businessBranch] };
const checkedAnchor = '首次排除无线侧的业务判断';
const checkedBranch = {
  ...businessBranch,
  chain: {
    ...businessBranch.chain,
    nodes: businessBranch.chain.nodes.map(node => node.id === 'radio' ? { ...node, title: checkedAnchor } : node),
  },
};
const checkedBusiness = { ...business, items: [checkedBranch] };
const businessReview = {
  verdict: 'revised', checks: [{ target: '无线侧分支', verdict: 'revised', reason: '定位首次排除无线侧的步骤。', references: [step(160)] }],
  revision: checkedBusiness,
};
const aggregate = {
  id: 'wrong-window', category: 'tool_call', title: '查询使用了错误的聚合窗口',
  reason: '全窗口比例无法证明组间升幅。', basis: 'observed', references: [step(160)], nodeId: 'query',
};
const missingSkill = {
  id: 'missing-skill', category: 'skill_missing', title: '缺少指定的无线核查 Skill',
  reason: '轨迹缺少规定的核查步骤。', basis: 'inferred', references: [step(143), step(160)], nodeId: 'gap',
};
const rootAction = { causeId: missingSkill.id, ...handoffAction };
const execution = {
  coverage: 'complete', items: [aggregate, missingSkill],
  chain: {
    nodes: [
      { id: 'query', title: '取得失败计数', detail: '轨迹只引用了全窗口比例。', kind: 'observed',
        assessment: 'incorrect', assessmentReason: '聚合窗口不支持原答对异常段的比较。', references: [step(160)] },
      { id: 'grouping', title: '缺少同期分组', detail: '无法用该聚合方式验证组间变化。', kind: 'inferred',
        assessment: 'uncertain', assessmentReason: '现有材料无法确认是否另有分组数据。', references: [step(160)] },
      { id: 'skill', title: '适用的无线核查指引', detail: '应先做同时间窗对照。', kind: 'guidance',
        assessment: 'correct', references: [step(143)] },
      { id: 'gap', title: '跳到原答归因', detail: '未看到中间核查。', kind: 'inferred',
        assessment: 'incorrect', assessmentReason: '跳过规定的核查步骤，使无线侧排除缺乏证据。', references: [step(143), step(160)] },
    ],
    edges: [
      { from: 'query', to: 'grouping', kind: 'inferred' },
      { from: 'skill', to: 'gap', label: '未执行', kind: 'inferred' },
      { from: 'gap', to: 'grouping', kind: 'inferred' },
    ],
  },
  businessLinks: [
    { from: 'grouping', causeId: 'business-counts', nodeId: 'radio' },
    { from: 'gap', causeId: 'business-counts', nodeId: 'hypothesis' },
  ],
};
const executionWithDownstreamRoot = {
  ...execution,
  chain: {
    ...execution.chain,
    edges: [...execution.chain.edges, { from: 'gap', to: 'query', kind: 'inferred' }],
  },
};
const noExecutionErrors = { coverage: 'complete', items: [], chain: null, businessLinks: [] };
const passed = {
  verdict: 'passed', checks: [{ target: '证据核对', verdict: 'passed', reason: '引用与轨迹一致。', references: [step(160)] }],
  revision: null,
};

async function sources(directory: string, toolOutput = '', fixture: { observation: string; answer: string; goldParts: string[]; question?: string } = {
  observation: '同站小区的失败率有差异。',
  answer: '因 MME 类计数占 99.6%，排除无线侧。',
  goldParts: ['上行干扰', '是主因。'],
}) {
  const trajectory = path.join(directory, 'conversation_trajectory1.json');
  const gold = path.join(directory, 'gold.xlsx');
  await fs.writeFile(trajectory, JSON.stringify({ conversation_trajectory: [
    { index: 143, role: 'assistant', content: fixture.observation },
    { index: 160, role: 'assistant', content: fixture.answer, toolOutput },
  ] }));
  const archive = new ZipArchive();
  const stream = createWriteStream(gold);
  const written = finished(stream);
  archive.pipe(stream);
  archive.append('<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" r:id="rId1"/></sheets></workbook>', { name: 'xl/workbook.xml' });
  archive.append('<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>', { name: 'xl/_rels/workbook.xml.rels' });
  archive.append('<sst><si><t>第 1 题</t></si><si>' + fixture.goldParts.map(part => '<r><t>' + part + '</t></r>').join('') +
    '</si></sst>', { name: 'xl/sharedStrings.xml' });
  const inline = (cell: string, value: string) => '<c r="' + cell + '" t="inlineStr"><is><t>' +
    value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') + '</t></is></c>';
  archive.append('<worksheet><sheetData><row r="1">' + inline('A1', '题号') +
    (fixture.question ? inline('B1', '题目描述') + inline('C1', '金标结果') : '') + '</row>' +
    '<row r="2"><c r="A2" t="s"><v>0</v></c>' + (fixture.question ? inline('B2', fixture.question) : '') +
    '<c r="C2" t="s"><v>1</v></c></row></sheetData></worksheet>', { name: 'xl/worksheets/sheet1.xml' });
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
  const roles: { prompts: string[]; closed: boolean; tool: BackgroundReadTool }[] = [];
  const factory = (tool: BackgroundReadTool): BackgroundTextConversation => {
    const role = { prompts: [] as string[], closed: false, tool };
    roles.push(role);
    return {
      ask: async prompt => {
        role.prompts.push(prompt);
        return JSON.stringify(responses.length === 0 && prompt.includes('补充调用时机') ? { rootAction: null } : responses.shift());
      },
      close: async () => { role.closed = true; },
    };
  };
  return { roles, factory };
}

test('two agents merge related judgments and execution roots into connected graphs while reading large local inputs by path', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-analysis-'));
  const agents = recordAgents([judgment, judgmentReview, business, businessReview, execution, passed, { rootAction }]);
  const service = new TraceAnalysis(directory, agents.factory);
  t.after(async () => { await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const largeOutput = '未内嵌的工具输出'.repeat(20_000);
  const input = await sources(directory, largeOutput);
  assert((await fs.stat(input.trajectory)).size > 320 * 1024);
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
  assert.equal(result.workflow, 'three-step');
  assert.equal(result.stage, 4);
  assert.deepEqual(result.judgment?.items, [correctedIssue, secondIssue]);
  assert.equal(result.judgment?.review.verdict, 'revised');
  assert.deepEqual(result.business?.items, checkedBusiness.items);
  assert.deepEqual(result.business?.items[0].judgmentItems, [1, 2]);
  assert.deepEqual(result.execution?.items, execution.items);
  assert.deepEqual(result.execution?.chain, execution.chain);
  assert.deepEqual(result.execution?.businessLinks, execution.businessLinks);
  assert.deepEqual(result.execution?.rootAction, rootAction);
  assert.deepEqual(agents.roles.map(role => role.prompts.length), [3, 4]);
  assert.match(agents.roles[1].prompts[3], /补充调用时机/);
  assert(agents.roles.every(role => role.prompts.slice(0, 3).every(prompt => !/expectedActions|rootAction|补充调用时机/.test(prompt))));
  assert(agents.roles[1].prompts[0].includes(issue.title));
  assert(agents.roles[0].prompts[1].includes(correctedIssue.observation));
  assert(agents.roles[1].prompts[1].includes(business.items[0].title));
  assert(agents.roles[1].prompts[2].includes(execution.items[0].title));
  assert(agents.roles.every(role => role.prompts[2].includes(checkedAnchor)));
  assert(agents.roles.every(role => !role.prompts[2].includes(JSON.stringify('排除无线侧'))));
  for (const { prompts, tool } of agents.roles) {
    assert(prompts[0].includes(JSON.stringify(input.trajectory)) && prompts[0].includes(JSON.stringify(input.gold)));
    assert(prompts.every(prompt => !prompt.includes('未内嵌的工具输出') && !prompt.includes('上行干扰是主因')));
    assert.throws(() => tool.read({ path: path.join(directory, 'other.json'), kind: 'trajectory' }));
    const first = JSON.parse(tool.read({ path: input.trajectory, kind: 'trajectory', query: '99.6%' }));
    assert.equal(first.items[0].index, 160);
    assert.deepEqual(first.next, { position: 2, offset: 8000 });
    let reconstructed = first.items[0].text;
    for (let next = first.next; next;) {
      const page = JSON.parse(tool.read({ path: input.trajectory, kind: 'trajectory', ...next }));
      reconstructed += page.items[0].text;
      next = page.next;
    }
    assert.equal(JSON.parse(reconstructed).toolOutput, largeOutput);
    const row = JSON.parse(tool.read({ path: input.gold, kind: 'gold' }));
    assert.deepEqual(row.items.map((item: { cell: string }) => item.cell), ['A2', 'C2']);
  }
  assert.match((await service.evidence(running.id, step(143))).text, /同站小区/);
  assert.deepEqual(await service.evidence(running.id, cell('C2')), { label: 'Sheet1!C2', text: '上行干扰是主因。' });
  const markdown = await service.report(running.id, 'md');
  for (const { title } of [...judgment.items, ...business.items, ...execution.items]) assert(markdown.includes(title));
  assert.match(markdown, /全窗口比例无法证明组间升幅/);
  const [businessSection, executionSection] = markdown.split('## 工具与 Skill 执行错误');
  assert.doesNotMatch(businessSection, /应执行/);
  const diagrams = businessSection.match(/`{3}mermaid\n[^`]+/g) ?? [];
  assert.equal(diagrams.length, 1);
  assert.match(diagrams[0], /-->/);
  assert.match(diagrams[0], /【错误】/);
  assert.doesNotMatch(diagrams[0], /先查看小区失败统计|核对金标指向的上行干扰/);
  assert.match(diagrams[0], /接点 1/);
  assert.match(diagrams[0], /失败类别不能证明无线指标正常/);
  assert.match(diagrams[0], /99\.6(?:%|#37;)/);
  assert.doesNotMatch(diagrams[0], /:::(?:executionPhase|businessPhase)/);
  assert.match(executionSection, /浅蓝色节点是执行回溯.*浅紫色节点是业务归因/);
  const executionDiagrams = executionSection.match(/`{3}mermaid\n[^`]+/g) ?? [];
  assert.equal(executionDiagrams.length, 1);
  const [executionDiagram] = executionDiagrams;
  assert(executionDiagram.includes(checkedAnchor));
  assert(executionDiagram.includes('把分类当成故障起因'));
  assert(executionDiagram.includes('提交排除无线侧的归因'), 'the execution diagram continues past the junction to the final business conclusion');
  assert.match(executionDiagram, /classDef executionPhase/);
  assert.match(executionDiagram, /classDef businessPhase/);
  assert.match(executionDiagram, /第143步后.*调用无线核查 Skill/);
  assert.equal((executionSection.match(/应执行/g) ?? []).length, 1);
  assert.doesNotMatch(executionDiagram, /\bsubgraph\b|~~~|第\s*[23二三]\s*步/);
  assert.match(executionDiagram, /\["【错误】取得失败计数.*:::executionPhase$/m);
  assert.match(executionDiagram, /\["【无法判断】缺少同期分组.*:::executionPhase$/m);
  assert.doesNotMatch(executionDiagram, /先查看小区失败统计|适用的无线核查指引/);
  assert.match(executionDiagram, /\["【错误】接点 1.*:::businessPhase$/m);
  assert.match(executionDiagram, /-\.->\|"接点 1"\|/);
  assert.match(executionDiagram, /-\.->\|"接点 2"\|/);
  assert.doesNotMatch(markdown, /没有这类错误/);
  const jsonReport = JSON.parse(await service.report(running.id, 'json'));
  assert.equal(jsonReport.id, running.id);
  assert.deepEqual(jsonReport.execution.items, execution.items);
  assert.deepEqual(jsonReport.execution.rootAction, rootAction);
  assert.equal((await service.list())[0].workflow, 'three-step');
  await service.close();
  assert(agents.roles.every(role => role.closed));
  const reopened = new TraceAnalysis(directory, agents.factory);
  assert.equal((await reopened.get(running.id)).status, 'completed');
  await reopened.close();
});

test('the combined graph colors nodes by stage and continues through one junction into the checked business chain', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-analysis-'));
  const agents = recordAgents([judgment, judgmentReview, business, businessReview, execution, passed]);
  const service = new TraceAnalysis(directory, agents.factory);
  t.after(async () => { await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const input = await sources(directory);
  const trace = await service.pick('trajectory', input.trajectory);
  const gold = await service.pick('gold', input.gold);
  assert(gold.kind === 'gold');
  const run = await service.start(trace.id, gold.id, gold.rows[1].id);
  const completed = await untilStopped(service, run.id);
  assert.equal(completed.status, 'completed', completed.error ?? '');
  assert(completed.business && completed.execution);
  const businessItems = completed.business.items;
  const decorated = traceBusinessChain(businessItems[0], businessItems, completed.execution);
  const executionGraph = traceExecutionChain(completed.execution, businessItems);
  const combined = traceStitchedChain(completed.execution, businessItems);
  assert(decorated && executionGraph && combined);
  const { nodes, edges, sections } = combined;
  assert(sections && sections.length === 2);
  assert.deepEqual(sections.map(section => section.title), ['执行回溯', '业务归因']);
  assert.deepEqual(sections[0].nodeIds, ['query', 'grouping', 'gap']);
  assert.deepEqual(sections[1].nodeIds, ['radio', 'hypothesis', 'answer'].map(id => 'business:business-counts:' + id));
  assert.deepEqual(new Set(sections.flatMap(section => section.nodeIds)), new Set(nodes.map(node => node.id)));
  assert.equal(nodes.length, 6);
  assert.equal(new Set(nodes.map(node => node.id)).size, nodes.length);
  assert(edges.every(edge => nodes.some(node => node.id === edge.from) && nodes.some(node => node.id === edge.to)));
  const checkedJunctions = nodes.filter(node => node.title.includes(checkedAnchor));
  assert.equal(checkedJunctions.length, 1);
  const [junction] = checkedJunctions;
  const businessAnchor = decorated.nodes.find(node => node.title.includes(checkedAnchor));
  const executionAnchor = executionGraph.nodes.find(node => node.title.includes(checkedAnchor));
  assert(businessAnchor && executionAnchor);
  assert.match(businessAnchor.title, /^接点 1｜/);
  assert.equal(executionAnchor.title, businessAnchor.title);
  assert.equal(junction.title, businessAnchor.title);
  assert.equal(businessAnchor.assessment, 'incorrect');
  assert.equal(executionAnchor.assessment, 'incorrect');
  assert.equal(junction.assessment, 'incorrect');
  assert(sections[1].nodeIds.includes(junction.id));
  assert(!sections[0].nodeIds.includes(junction.id));
  const grouping = nodes.find(node => node.title.includes('缺少同期分组'));
  const answer = nodes.find(node => node.title.includes('提交排除无线侧的归因'));
  assert(grouping && answer);
  assert(edges.some(edge => edge.from === grouping.id && edge.to === junction.id));
  assert(edges.some(edge => edge.from === junction.id && edge.to === answer.id));
  const graph = traceChainMermaid(combined);
  const graphLines = graph.split('\n');
  const executionIds = new Set(sections[0].nodeIds);
  for (const [index, node] of nodes.entries()) {
    const source = graphLines.find(line => line.trimStart().startsWith(`n${index}[`));
    assert(source);
    const executionNode = executionIds.has(node.id);
    assert.match(source, /\["【(?:正确|错误|无法判断)】/);
    assert(source.endsWith(executionNode ? ':::executionPhase' : ':::businessPhase'));
  }
  const nodeId = (id: string) => 'n' + nodes.findIndex(node => node.id === id);
  assert(graph.includes(`${nodeId(grouping.id)} -.->|"接点 1"| ${nodeId(junction.id)}`));
  assert(graph.includes(`${nodeId(junction.id)} --> ${nodeId(answer.id)}`));
  assert.doesNotMatch(traceChainMermaid(executionGraph), /:::(?:executionPhase|businessPhase)/);
});

function displayChain(
  nodes: [id: string, assessment?: TraceAssessment][],
  edges: [from: string, to: string, kind?: TraceChain['edges'][number]['kind']][],
): TraceChain {
  return {
    nodes: nodes.map(([id, assessment]) => ({ id, title: id, detail: id, kind: 'observed', assessment, references: [] })),
    edges: edges.map(([from, to, kind = 'observed']) => ({ from, to, kind })),
  };
}

function displayBusinessCause(chain: TraceChain, decisionNodeIds?: string[]): TraceBusinessCause {
  return { id: 'cause', title: 'cause', reason: 'cause', basis: 'observed', references: [], chain, decisionNodeIds };
}

test('execution can join a checked decision or an earlier error on its directed business path', () => {
  const item = displayBusinessCause(displayChain([
    ['first-error', 'incorrect'], ['record', 'correct'], ['decision', 'incorrect'],
  ], [
    ['first-error', 'record'], ['record', 'decision'],
  ]), ['decision']);
  assert.deepEqual(traceBusinessErrorTargets(item), new Set(['first-error', 'decision']));
});

test('execution cannot join a later error or a separate branch that only shares its outcome', () => {
  const item = displayBusinessCause(displayChain([
    ['decision', 'incorrect'], ['result', 'incorrect'], ['parallel', 'incorrect'],
  ], [
    ['decision', 'result'], ['parallel', 'result'],
  ]), ['decision']);
  assert.deepEqual(traceBusinessErrorTargets(item), new Set(['decision']));
});

test('only the upstream confirmed execution finding is eligible for root annotation', () => {
  const parsed = traceExecutionStepSchema.parse(executionWithDownstreamRoot);
  assert.deepEqual(traceExecutionRootCandidates(parsed).map(item => item.id), [missingSkill.id]);
});

test('an execution finding with uncertain evidence does not outrank a confirmed finding', () => {
  const parsed = traceExecutionStepSchema.parse(executionWithDownstreamRoot);
  parsed.items[1].basis = 'uncertain';
  assert.deepEqual(traceExecutionRootCandidates(parsed).map(item => item.id), [aggregate.id]);
});

test('both phases trim correct prefixes and preserve the actual paths downstream of each error', () => {
  const graph = displayChain([
    ['outcome', 'incorrect'], ['prepare', 'correct'], ['mistake', 'incorrect'],
    ['check', 'correct'], ['record', 'correct'], ['other-prepare', 'correct'], ['other-mistake', 'incorrect'],
  ], [
    ['prepare', 'mistake'], ['mistake', 'check', 'inferred'], ['check', 'record'], ['record', 'outcome'],
    ['other-prepare', 'other-mistake'], ['other-mistake', 'outcome'],
  ]);
  const original = structuredClone(graph);
  const item = displayBusinessCause(graph);
  const expected = {
    nodes: graph.nodes.filter(node => !node.id.includes('prepare')),
    edges: graph.edges.filter(edge => !edge.from.includes('prepare')),
  };
  assert.deepEqual(traceBusinessChain(item, [item]), expected);
  assert.deepEqual(traceExecutionChain({ chain: graph }, []), expected);
  assert.deepEqual(graph, original);
});

test('an explicit correct business junction keeps its actual downstream path in the stitched graph', () => {
  const item = displayBusinessCause(displayChain([
    ['prepare', 'correct'], ['junction', 'correct'], ['record', 'correct'], ['decision', 'incorrect'],
  ], [
    ['prepare', 'junction'], ['junction', 'record'], ['prepare', 'decision'],
  ]), ['decision']);
  const execution = {
    chain: displayChain([['missed', 'incorrect'], ['handoff', 'correct']], [['missed', 'handoff']]),
    businessLinks: [{ from: 'handoff', causeId: 'cause', nodeId: 'junction' }],
  };
  assert.deepEqual(traceBusinessChain(item, [item])?.nodes.map(node => node.id), ['decision']);
  const combined = traceStitchedChain(execution, [item]);
  assert(combined?.sections);
  const junction = 'business:cause:junction';
  const record = 'business:cause:record';
  assert.deepEqual(combined.sections[0].nodeIds, ['missed', 'handoff']);
  assert.deepEqual(combined.sections[1].nodeIds, [junction, record, 'business:cause:decision']);
  assert.equal(combined.nodes.find(node => node.id === junction)?.assessment, 'correct');
  assert.deepEqual(combined.edges, [
    { from: 'missed', to: 'handoff', kind: 'observed' },
    { from: 'handoff', to: junction, kind: 'inferred', label: '接点 1' },
    { from: junction, to: record, kind: 'observed' },
  ]);
});

test('a link from a hidden execution node does not keep a correct business prefix or show a junction', () => {
  const item = displayBusinessCause(displayChain(
    [['prepare', 'correct'], ['decision', 'incorrect']], [['prepare', 'decision']],
  ), ['decision']);
  const execution = {
    chain: displayChain([['ready', 'correct'], ['missed', 'incorrect']], [['ready', 'missed']]),
    businessLinks: [{ from: 'ready', causeId: 'cause', nodeId: 'prepare' }],
  };
  assert.deepEqual(traceBusinessChain(item, [item], execution)?.nodes.map(node => node.title), ['decision']);
  assert.deepEqual(traceExecutionChain(execution, [item])?.nodes.map(node => node.id), ['missed']);
  assert.equal(traceStitchedChain(execution, [item]), undefined);
});

test('legacy execution findings keep their correct business junctions and match the business numbering', () => {
  const business = displayBusinessCause(displayChain(
    [['first', 'correct'], ['second', 'correct'], ['decision', 'incorrect']],
    [['first', 'decision'], ['second', 'decision']],
  ), ['decision']);
  const finding = (nodeId: string) => ({
    id: nodeId, title: nodeId, reason: nodeId, basis: 'observed' as const, references: [step(1)],
    category: 'skill_missing' as const, nodeId: 'miss',
    chain: displayChain([['miss', 'incorrect']], []),
    businessLinks: [{ from: 'miss', causeId: 'cause', nodeId }],
  });
  const result = { items: [finding('second'), finding('first')] };
  assert.deepEqual(traceBusinessChain(business, [business], result)?.nodes.map(node => node.title),
    ['接点 1｜first', '接点 2｜second', 'decision']);
  assert.deepEqual(traceExecutionChain(result.items[0], [business], result)?.edges.map(edge => edge.label), ['接点 2']);
});

test('an older graph without node assessments or known errors remains readable', () => {
  const chain = displayChain([['first'], ['next']], [['first', 'next']]);
  const item = displayBusinessCause(chain);
  assert.deepEqual(traceBusinessChain(item, [item]), chain);
  assert.deepEqual(traceExecutionChain({ chain }, []), chain);
});

test('edges through a missing node do not pull unrelated correct nodes into the display', () => {
  const chain = displayChain(
    [['wrong', 'incorrect'], ['unrelated', 'correct']],
    [['wrong', 'missing'], ['missing', 'unrelated']],
  );
  const item = displayBusinessCause(chain);
  const expected = { nodes: chain.nodes.slice(0, 1), edges: [] };
  assert.deepEqual(traceBusinessChain(item, [item]), expected);
  assert.deepEqual(traceExecutionChain({ chain }, []), expected);
});

test('graph labels indent each body paragraph below a flush title and emphasize only errors', () => {
  const chain = traceBusinessStepSchema.parse(business).items[0].chain;
  const title = '第118步只选了9个低点检查异常时段的失败情况';
  const body = '正文的第一段\n正文的第二段';
  const assessmentReason = '错误原因';
  const indent = '\u2800\u2800';
  const source = traceChainMermaid({
    ...chain,
    nodes: chain.nodes.map((node, index) => index === 1
      ? { ...node, title, detail: body, assessment: 'incorrect', assessmentReason }
      : { ...node, assessment: 'correct' }),
  });
  assert(source.includes('["【错误】' + title + '<br/>' + indent + '正文的第一段<br/>'
    + indent + '正文的第二段<br/>' + indent + '理由：' + assessmentReason + '"]'));
  assert.deepEqual(source.match(/^    class n\d+ traceError$/gm), ['    class n1 traceError']);
  assert.match(source, /wrappingWidth: 480/);
  assert.match(source, /\.text-outer-tspan \{ text-anchor: start; \}/);
});

test('display annotations retain prose and shorten a workbook citation to its location', () => {
  assert.equal(
    displayAnnotationText(' <b>复核</b>：:codex-file-citation{path="D:/资料/结果表.xlsx" purpose="source" artifact_kind="workbook" sheet="Sheet1" range="A3:C3"}。 '),
    ' 复核：结果表.xlsx · Sheet1!A3:C3。 ',
  );
  assert.equal(displayAnnotationText('&lt;STRONG&gt;保留&lt;/STRONG&gt; 2 < 3'), '保留 2 < 3');
  assert.equal(displayAnnotationText('来源 :codex-file-citation{path="D:/未写完'), '来源 :codex-file-citation{path="D:/未写完');
});

test('graph source cleans markup and citations before escaping labels', () => {
  const chain = displayChain([['problem', 'incorrect'], ['outcome', 'incorrect']], [['problem', 'outcome']]);
  chain.nodes[0].title = '<b>错误标题</b>';
  chain.nodes[0].detail = '先核对 :codex-file-citation{path="D:/资料/结果表.xlsx" sheet="Sheet1" range="A3:C3"}';
  chain.edges[0].label = '<b>关联</b>';
  const source = traceChainMermaid(chain);
  assert.match(source, /【错误】错误标题/);
  assert.match(source, /结果表\.xlsx · Sheet1!A3:C3/);
  assert.match(source, /-->|"关联"/);
  assert.doesNotMatch(source, /codex-file-citation|#60;\/?b#62;|<\/?b>/);
  assert.equal(chain.nodes[0].title, '<b>错误标题</b>');
});

test('Markdown graphs have explicit word-safe breaks, while live graphs keep responsive labels', () => {
  const chain = displayChain([['problem', 'incorrect'], ['outcome', 'incorrect']], [['problem', 'outcome']]);
  const text = '模型先按全部小时计算成功率，再用97.5%门限筛出73个异常小时。随后逐小时对照失败计数和接收质量。';
  chain.nodes[0].detail = text;
  chain.nodes[0].assessmentReason = '应在同一个小时内核对两类指标，确保取数时间范围一致。';
  const firstLabel = (source: string) => source.match(/^    n0\["(.*)"\]:::/m)![1];
  const live = firstLabel(traceChainMermaid(chain));
  assert.equal(live.split('<br/>').length, 3);
  const report = traceChainMermaid(chain, { explicitLineBreaks: true });
  assert.match(report, /htmlLabels: false/);
  const rows = firstLabel(report).split('<br/>');
  assert(rows.length > 3);
  assert.equal(rows.filter(row => row.startsWith('\u2800\u2800')).length, 2);
  assert(rows.some(row => row.includes('97.5#37;')));
  const reason = rows.findIndex(row => row.startsWith('\u2800\u2800理由：'));
  assert.equal(rows.slice(1, reason).join('').replace(/^\u2800\u2800/, '').replace('#37;', '%'), text);
});

test('new graphs validate each step assessment and require error marks on the decisions', () => {
  assert(traceBusinessStepSchema.safeParse(business).success);
  assert(traceExecutionStepSchema.safeParse(execution).success);
  const businessWithAssessment = (id: string, assessment: string | undefined) => ({
    ...business,
    items: [{
      ...businessBranch,
      chain: {
        ...businessBranch.chain,
        nodes: businessBranch.chain.nodes.map(node => node.id === id ? { ...node, assessment } : node),
      },
    }],
  });
  for (const changed of [
    businessWithAssessment('numbers', undefined),
    businessWithAssessment('numbers', 'probably'),
    businessWithAssessment('radio', 'correct'),
    businessWithAssessment('gold', 'incorrect'),
  ]) assert.equal(traceBusinessStepSchema.safeParse(changed).success, false);
  const businessWithoutReason = {
    ...business,
    items: [{ ...businessBranch, chain: { ...businessBranch.chain,
      nodes: businessBranch.chain.nodes.map(node => node.id === 'radio' ? { ...node, assessmentReason: undefined } : node),
    } }],
  };
  assert.equal(traceBusinessStepSchema.safeParse(businessWithoutReason).success, false);
  const executionWithoutReason = {
    ...execution,
    chain: { ...execution.chain,
      nodes: execution.chain.nodes.map(node => node.id === 'grouping' ? { ...node, assessmentReason: '' } : node),
    },
  };
  assert.equal(traceExecutionStepSchema.safeParse(executionWithoutReason).success, false);
  const uncertainRoot = {
    ...execution,
    chain: {
      ...execution.chain,
      nodes: execution.chain.nodes.map(node => node.id === 'gap' ? { ...node, assessment: 'uncertain' } : node),
    },
  };
  assert.equal(traceExecutionStepSchema.safeParse(uncertainRoot).success, false);
});

test('plain-language findings hide old reasons for correct steps and preserve exact values from a different domain', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-analysis-'));
  const input = await sources(directory, '', {
    observation: '原价为 99.60 元，佣金比例为 12.50%。录入字段没有保留百分号。',
    answer: '佣金是 12.50 元。',
    goldParts: ['按 99.60 元乘以 12.50%，', '应收 12.45 元。'],
  });
  const correctFinding = {
    judgment: 'correct', title: '读到原价', observation: '保留原价 99.60 元。',
    index: 143, references: [step(143)],
  };
  assert(traceIssueSchema.safeParse(correctFinding).success);
  assert.equal(traceIssueSchema.safeParse({ ...issue, reason: undefined }).success, false);
  assert.equal(traceIssueSchema.safeParse({ ...issue, judgment: 'uncertain', nextCheck: undefined }).success, false);
  const valueIssue = {
    judgment: 'incorrect', title: '把百分比当成实际金额', index: 160, observation: '把 12.50% 写成了 12.50 元。',
    reason: '佣金应按原价乘以比例，实际是 12.45 元。', nextCheck: '核对录入字段和单位。', references: [step(160), cell('C2')],
  };
  const amount = {
    id: 'price', title: '读取原价', detail: '原价为 99.60 元。', kind: 'observed', assessment: 'correct', references: [step(143)],
  };
  const cause = {
    id: 'fee', judgmentItems: [2], decisionNodeIds: ['rate'], title: '把比例当成固定金额',
    reason: '按比例算出的佣金是 12.45 元。', basis: 'observed', references: [step(160), cell('C2')],
    chain: {
      nodes: [
        amount,
        { id: 'rate', title: '按固定金额提交', detail: '读到比例 12.50%，最后填了 12.50 元。', kind: 'observed',
          assessment: 'incorrect', assessmentReason: '应当用 99.60 元乘比例，而不是直接填这个数字。', references: [step(160), cell('C2')] },
      ],
      edges: [{ from: 'price', to: 'rate', kind: 'observed' }],
    },
  };
  const handoff = {
    coverage: 'complete',
    items: [{ id: 'units', category: 'tool_call', title: '录入漏了单位', reason: '下游无法知道数字是比率。',
      basis: 'observed', nodeId: 'copy', references: [step(143)] }],
    chain: {
      nodes: [
        amount,
        { id: 'copy', title: '录入时漏写百分号', detail: '只写 12.50，没写这个数字的含义。', kind: 'observed',
          assessment: 'incorrect', assessmentReason: '没有百分号就无法区分金额和比例。', references: [step(143)] },
      ],
      edges: [{ from: 'price', to: 'copy', kind: 'observed' }],
    },
    businessLinks: [{ from: 'copy', causeId: 'fee', nodeId: 'rate' }],
  };
  const agents = recordAgents([{ items: [correctFinding, valueIssue] }, passed, { coverage: 'complete', items: [cause] }, passed, handoff, passed]);
  const service = new TraceAnalysis(directory, agents.factory);
  t.after(async () => { await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const trace = await service.pick('trajectory', input.trajectory);
  const gold = await service.pick('gold', input.gold);
  assert(gold.kind === 'gold');
  const run = await service.start(trace.id, gold.id, gold.rows[1].id);
  const result = await untilStopped(service, run.id);
  assert.equal(result.status, 'completed', result.error ?? '');

  const file = path.join(directory, 'toolbox', 'trace-analysis', run.id + '.json');
  const saved = JSON.parse(await fs.readFile(file, 'utf8'));
  const oldReason = '历史报告的正确理由';
  const oldAction = { ...handoffAction, action: '旧版显示在每处的操作' };
  Object.assign(saved.run.judgment.items[0], { reason: oldReason, nextCheck: '历史报告的正确检查建议', expectedActions: [oldAction] });
  saved.run.business.items[0].expectedActions = [oldAction];
  saved.run.business.items[0].chain.nodes[1].expectedActions = [oldAction];
  saved.run.execution.items[0].expectedActions = [oldAction];
  saved.run.execution.chain.nodes[1].expectedActions = [oldAction];
  for (const chain of [saved.run.business.items[0].chain, saved.run.execution.chain]) {
    chain.nodes[0].assessmentReason = oldReason;
  }
  await fs.writeFile(file, JSON.stringify(saved));
  const markdown = await service.report(run.id, 'md');
  assert.doesNotMatch(markdown, /历史报告的正确理由|历史报告的正确检查建议|无线干扰|SCTP|旧版显示在每处的操作|应执行/);
  assert.doesNotMatch(markdown, /原答正确|保留原价 99\.60 元/);
  assert.match(markdown, /12\.50%/);
  assert.match(markdown, /12\.45 元/);
  assert.match(markdown, /无法区分金额和比例/);
  const graph = traceStitchedChain(saved.run.execution, saved.run.business.items);
  assert(graph);
  assert.doesNotMatch(traceChainMermaid(graph), /历史报告的正确理由|旧版显示在每处的操作|应执行/);
  assert.match((await service.evidence(run.id, step(143))).text, /99\.60 元.*12\.50%/);
  assert.equal((await service.evidence(run.id, cell('C2'))).text, '按 99.60 元乘以 12.50%，应收 12.45 元。');
});

test('configured automatic export writes the original trajectory and a report plus exact numbered downstream inputs', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-package-'));
  const question = '请比较同站小区并判断主因。';
  const goldParts = ['上行干扰是主因。\n', '异常时段平均为 −89.8 dBm。'];
  const input = await sources(directory, '', { observation: '读取了小时表。', answer: '把故障归为核心网。', goldParts, question });
  const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), await fs.readFile(input.trajectory), Buffer.from('\r\n')]);
  await fs.writeFile(input.trajectory, bytes);
  const correct = { judgment: 'correct', title: '正确识别小区', index: 143, observation: '小区编号正确。', references: [step(143)] };
  const uncertain = { ...issue, judgment: 'uncertain', title: '待核实的记录', index: null, reason: '尚未取得记录。', nextCheck: '补查明细。' };
  const withNumbers = { ...business, items: [{ ...businessBranch, judgmentItems: [2, 4] }] };
  const agents = recordAgents([{ items: [correct, issue, uncertain, secondIssue] }, passed, withNumbers, passed, executionWithDownstreamRoot, passed, { rootAction }]);
  const service = new TraceAnalysis(directory, agents.factory);
  t.after(async () => { await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const trace = await service.pick('trajectory', input.trajectory);
  const gold = await service.pick('gold', input.gold);
  assert(gold.kind === 'gold');
  const destination = path.join(directory, '测试输出', '待新建');
  const run = await service.start(trace.id, gold.id, gold.rows[1].id, destination);
  assert.equal(run.outputDirectory, destination);
  const done = await untilStopped(service, run.id);
  assert.equal(done.status, 'completed', done.error ?? '');
  assert.equal(done.outputError, undefined);
  const output = done.output;
  assert(output);
  assert.equal(path.dirname(output.directory), destination);
  assert.deepEqual((await fs.readdir(output.directory)).sort(), ['downstream.json', 'report.md', 'trajectory.json']);
  assert.deepEqual(await fs.readFile(output.trajectoryPath), bytes);
  const report = await fs.readFile(output.reportPath, 'utf8');
  assert.equal(report, await service.report(run.id, 'md'));
  assert.doesNotMatch(report, /原答正确|正确识别小区/);
  assert.match(report, /暂无法判定 · 待核实的记录/);
  const history = (await service.list()).find(item => item.id === run.id);
  assert.deepEqual(history?.output, output);
  assert.equal(history?.outputDirectory, destination);
  const data = JSON.parse(await fs.readFile(output.dataPath, 'utf8'));
  assert.equal(data.question, question);
  assert.equal(data.goldResult, goldParts.join(''));
  assert.deepEqual(data.goldSource, {
    sheet: 'Sheet1', row: 2, questionCell: 'B2', resultCells: ['C2'],
    cells: [{ cell: 'A2', text: '第 1 题' }, { cell: 'B2', text: question }, { cell: 'C2', text: goldParts.join('') }],
  });
  assert.equal(path.isAbsolute(data.trajectoryPath), false);
  assert.equal(path.resolve(path.dirname(output.dataPath), data.trajectoryPath), output.trajectoryPath);
  assert.deepEqual(data.issues.map(({ number, judgment }: { number: number; judgment: string }) => [number, judgment]),
    [[2, 'incorrect'], [3, 'uncertain'], [4, 'incorrect']]);
  assert.deepEqual(data.businessRootErrors.map(({ nodeId }: { nodeId: string }) => nodeId), ['radio', 'hypothesis']);
  assert.deepEqual(data.executionRootErrors.map(({ nodeId }: { nodeId: string }) => nodeId), ['gap']);
  assert.deepEqual(data.executionRootErrors[0].rootAction, rootAction);
});

test('package write failure keeps the completed analysis and lets the user export it without reanalysis', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-package-retry-'));
  const agents = recordAgents([judgment, passed, business, passed, noExecutionErrors, passed]);
  const service = new TraceAnalysis(directory, agents.factory);
  t.after(async () => { await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const input = await sources(directory);
  const trace = await service.pick('trajectory', input.trajectory);
  const gold = await service.pick('gold', input.gold);
  assert(gold.kind === 'gold');
  const blocked = path.join(directory, 'regular-file');
  await fs.writeFile(blocked, 'untouched');
  const run = await service.start(trace.id, gold.id, gold.rows[1].id, blocked);
  const done = await untilStopped(service, run.id);
  assert.equal(done.status, 'completed', done.error ?? '');
  assert.equal(done.output, undefined);
  assert(done.outputError);
  assert.equal(await fs.readFile(blocked, 'utf8'), 'untouched');
  assert.match(await service.report(run.id, 'md'), /业务根因/);
  await assert.rejects(service.exportPackage(run.id, 'relative-folder'), /绝对输出目录/);
  const destination = path.join(directory, 'retry-destination');
  const output = await service.exportPackage(run.id, destination);
  assert.equal(path.dirname(output.directory), destination);
  assert.deepEqual(await fs.readFile(output.trajectoryPath), await fs.readFile(input.trajectory));
  const retried = await service.get(run.id);
  assert.equal(retried.outputDirectory, destination);
  assert.equal(retried.outputError, undefined);
  assert.deepEqual(retried.output, output);
  assert.deepEqual(agents.roles.map(role => role.prompts.length), [3, 3]);
});

test('an invented evidence citation stops the current step and retry preserves the earlier checked judgments', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-analysis-'));
  const invalidReview = { ...passed, checks: [{ ...passed.checks[0], references: [step(999)] }] };
  const agents = recordAgents([judgment, judgmentReview, business, invalidReview, business, passed, noExecutionErrors, passed]);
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
  assert.deepEqual(failed.judgment?.items, [correctedIssue, secondIssue]);
  assert.equal(failed.business, undefined);
  const savedFile = path.join(directory, 'toolbox', 'trace-analysis', launched.id + '.json');
  const saved = JSON.parse(await fs.readFile(savedFile, 'utf8'));
  delete saved.paths;
  await fs.writeFile(savedFile, JSON.stringify(saved));
  const retried = await service.retry(launched.id);
  assert.equal(retried.id, launched.id);
  const completed = await untilStopped(service, launched.id);
  assert.equal(completed.status, 'completed', completed.error ?? '');
  assert.deepEqual(completed.judgment, failed.judgment);
  assert.deepEqual(completed.execution?.items, []);
  assert.match(await service.report(launched.id, 'md'), /没有这类错误/);
  assert.deepEqual(agents.roles.map(role => role.prompts.length), [2, 2, 2, 2]);
  assert(agents.roles[2].prompts[0].includes(JSON.stringify(savedFile)));
  assert.equal(JSON.parse(agents.roles[2].tool.read({ path: savedFile, kind: 'trajectory' })).items[0].index, 143);
});

test('original analysis schemas discard action fields even when a model includes them', () => {
  const expectedActions = [{ ...handoffAction, index: 999 }];
  assert.deepEqual(traceIssueSchema.parse({ ...issue, expectedActions }), issue);
  const oldBusiness = { ...businessBranch, expectedActions, chain: {
    ...businessBranch.chain, nodes: businessBranch.chain.nodes.map(node => ({ ...node, expectedActions })),
  } };
  assert.deepEqual(traceBusinessStepSchema.parse({ ...business, items: [oldBusiness] }), business);
  const oldExecution = { ...execution, items: execution.items.map(item => ({ ...item, expectedActions })), chain: {
    ...execution.chain, nodes: execution.chain.nodes.map(node => ({ ...node, expectedActions })),
  } };
  assert.deepEqual(traceExecutionStepSchema.parse(oldExecution), execution);
});

test('supplementing the root cannot invent a trajectory index', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-analysis-'));
  const invalid = { rootAction: { ...rootAction, index: 999 } };
  const agents = recordAgents([judgment, passed, business, passed, execution, passed, invalid, invalid, { rootAction }]);
  const service = new TraceAnalysis(directory, agents.factory);
  t.after(async () => { await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const input = await sources(directory);
  const trace = await service.pick('trajectory', input.trajectory);
  const gold = await service.pick('gold', input.gold);
  assert(gold.kind === 'gold');
  const run = await service.start(trace.id, gold.id, gold.rows[1].id);
  const result = await untilStopped(service, run.id);
  assert.equal(result.status, 'failed');
  assert.equal(result.stage, 3);
  assert.match(result.error ?? '', /补充调用时机的结果格式不完整/);
  assert.match(agents.roles[1].prompts[4], /调用时机必须引用本题已有的轨迹步骤/);
  assert.deepEqual(result.execution, { ...execution, review: { verdict: 'passed', checks: passed.checks } });
  await service.retry(run.id);
  const completed = await untilStopped(service, run.id);
  assert.equal(completed.status, 'completed', completed.error ?? '');
  assert.deepEqual(completed.judgment, result.judgment);
  assert.deepEqual(completed.business, result.business);
  assert.deepEqual(completed.execution, { ...result.execution, rootAction });
  assert.deepEqual(agents.roles.map(role => role.prompts.length), [3, 5, 1]);
});

test('a downstream error cannot receive the optional root action', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-analysis-'));
  const invalid = { rootAction: { ...rootAction, causeId: aggregate.id } };
  const agents = recordAgents([judgment, passed, business, passed, executionWithDownstreamRoot, passed, invalid, invalid]);
  const service = new TraceAnalysis(directory, agents.factory);
  t.after(async () => { await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const input = await sources(directory);
  const trace = await service.pick('trajectory', input.trajectory);
  const gold = await service.pick('gold', input.gold);
  assert(gold.kind === 'gold');
  const run = await service.start(trace.id, gold.id, gold.rows[1].id);
  const result = await untilStopped(service, run.id);
  assert.equal(result.status, 'failed');
  assert.equal(result.stage, 3);
  assert(result.execution);
  assert.equal(result.execution.rootAction, undefined);
  assert.doesNotMatch(agents.roles[1].prompts[3], /"causeId":"wrong-window"/);
});

test('a root without a reliable action is left unannotated', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-analysis-'));
  const agents = recordAgents([judgment, passed, business, passed, execution, passed, { rootAction: null }]);
  const service = new TraceAnalysis(directory, agents.factory);
  t.after(async () => { await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const input = await sources(directory);
  const trace = await service.pick('trajectory', input.trajectory);
  const gold = await service.pick('gold', input.gold);
  assert(gold.kind === 'gold');
  const run = await service.start(trace.id, gold.id, gold.rows[1].id);
  const result = await untilStopped(service, run.id);
  assert.equal(result.status, 'completed', result.error ?? '');
  assert.equal(result.stage, 4);
  assert.equal(result.execution?.rootAction ?? null, null);
  assert.doesNotMatch(await service.report(run.id, 'md'), /应执行/);
});

test('execution review repairs a malformed revision in the same reviewer conversation', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-analysis-'));
  const revision = { ...passed, verdict: 'revised', revision: execution };
  const malformed = { ...revision, revision: { ...execution, businessLinks: undefined } };
  const agents = recordAgents([judgment, passed, business, passed, execution, malformed, revision]);
  const service = new TraceAnalysis(directory, agents.factory);
  t.after(async () => { await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const input = await sources(directory);
  const trace = await service.pick('trajectory', input.trajectory);
  const gold = await service.pick('gold', input.gold);
  assert(gold.kind === 'gold');
  const run = await service.start(trace.id, gold.id, gold.rows[1].id);
  const result = await untilStopped(service, run.id);
  assert.equal(result.status, 'completed', result.error ?? '');
  assert.equal(result.execution?.review.verdict, 'revised');
  assert.deepEqual(agents.roles.map(role => role.prompts.length), [3, 5]);
  assert.match(agents.roles[1].prompts[3], /revision\.businessLinks/);
});

for (const [description, items, outOfScopeJudgmentItems] of [
  ['multiple graphs for a single judgment', [businessBranch, { ...businessBranch, id: 'duplicate' }], []],
  ['an exclusion already covered by a graph', [businessBranch], [2]],
  ['an uncovered checked judgment', [{ ...businessBranch, judgmentItems: [1] }], []],
  ['an unknown judgment number', [{ ...businessBranch, judgmentItems: [1, 3] }], []],
] as const) test('rejects a complete business step with ' + description, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-analysis-'));
  const agents = recordAgents([judgment, judgmentReview, { ...business, items, outOfScopeJudgmentItems }]);
  const service = new TraceAnalysis(directory, agents.factory);
  t.after(async () => { await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const input = await sources(directory);
  const trace = await service.pick('trajectory', input.trajectory);
  const gold = await service.pick('gold', input.gold);
  assert(gold.kind === 'gold');
  const run = await service.start(trace.id, gold.id, gold.rows[1].id);
  const failed = await untilStopped(service, run.id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.stage, 1);
  assert.deepEqual(failed.judgment?.items, [correctedIssue, secondIssue]);
  assert.equal(failed.business, undefined);
  assert.deepEqual(agents.roles.map(role => role.prompts.length), [2, 1]);
});

test('a format-only judgment can be excluded from the business chain', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-analysis-'));
  const formatIssue = { ...secondIssue, title: '输出格式错误', observation: '缺少要求的结构化输出。' };
  const withFormat = { items: [issue, formatIssue] };
  const businessWithExclusion = { ...business, items: [{ ...businessBranch, judgmentItems: [1] }], outOfScopeJudgmentItems: [2] };
  const agents = recordAgents([withFormat, passed, businessWithExclusion, passed, execution, passed]);
  const service = new TraceAnalysis(directory, agents.factory);
  t.after(async () => { await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const input = await sources(directory);
  const trace = await service.pick('trajectory', input.trajectory);
  const gold = await service.pick('gold', input.gold);
  assert(gold.kind === 'gold');
  const run = await service.start(trace.id, gold.id, gold.rows[1].id);
  const result = await untilStopped(service, run.id);
  assert.equal(result.status, 'completed', result.error ?? '');
  assert.deepEqual(result.business?.items, businessWithExclusion.items);
  assert.deepEqual(result.business?.outOfScopeJudgmentItems, [2]);
  const report = await service.report(run.id, 'md');
  assert.match(report.split('## 业务根因')[0], /输出格式错误/);
  assert.doesNotMatch(report.split('## 业务根因')[1].split('## 工具与 Skill 执行错误')[0], /输出格式错误|未进入业务归因链/);
  assert.deepEqual(result.execution?.chain, execution.chain);
});

test('business graph repairs use the same draft and reviewer conversations', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-analysis-'));
  const invalid = { ...business, items: [{ ...businessBranch, chain: {
    ...businessBranch.chain, edges: businessBranch.chain.edges.map(edge => edge.to === 'gold' ? { ...edge, kind: 'observed' } : edge),
  } }] };
  const agents = recordAgents([
    judgment, judgmentReview, invalid, business, { ...businessReview, revision: invalid },
    businessReview, execution, passed, { rootAction },
  ]);
  const service = new TraceAnalysis(directory, agents.factory);
  t.after(async () => { await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const input = await sources(directory);
  const trace = await service.pick('trajectory', input.trajectory);
  const gold = await service.pick('gold', input.gold);
  assert(gold.kind === 'gold');
  const result = await untilStopped(service, (await service.start(trace.id, gold.id, gold.rows[1].id)).id);
  assert.equal(result.status, 'completed', result.error ?? '');
  assert.deepEqual(result.business?.items, checkedBusiness.items);
  assert.deepEqual(agents.roles.map(role => role.prompts.length), [4, 5]);
  assert.match(agents.roles[0].prompts[2], /items\.0\.chain/);
  assert.match(agents.roles[1].prompts[2], /revision\.items\.0\.chain/);
});

test('a persistently cyclic checked revision is rejected before starting execution analysis', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-analysis-'));
  const cyclic = {
    ...checkedBranch,
    chain: { ...checkedBranch.chain, edges: [...checkedBranch.chain.edges, { from: 'answer', to: 'numbers', kind: 'observed' }] },
  };
  const invalidReview = {
    ...businessReview, revision: { ...checkedBusiness, items: [cyclic] },
  };
  const agents = recordAgents([judgment, judgmentReview, business, invalidReview, invalidReview, invalidReview]);
  const service = new TraceAnalysis(directory, agents.factory);
  t.after(async () => { await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const input = await sources(directory);
  const trace = await service.pick('trajectory', input.trajectory);
  const gold = await service.pick('gold', input.gold);
  assert(gold.kind === 'gold');
  const run = await service.start(trace.id, gold.id, gold.rows[1].id);
  const failed = await untilStopped(service, run.id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.stage, 1);
  assert.equal(failed.business, undefined);
  assert.deepEqual(failed.judgment?.items, [correctedIssue, secondIssue]);
  assert.deepEqual(agents.roles.map(role => role.prompts.length), [2, 4]);
});

test('the execution stage accepts a link to an earlier business error on a checked path', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-analysis-'));
  const earlyError = {
    id: 'early-error', title: '上游比较漏掉正常时段', detail: '只取异常时段做分组。', kind: 'observed',
    assessment: 'incorrect', assessmentReason: '缺少正常时段作为对照。', references: [step(143)],
  };
  const withEarlyError = {
    ...business, items: [{ ...businessBranch, chain: {
      nodes: [...businessBranch.chain.nodes, earlyError],
      edges: [...businessBranch.chain.edges, { from: earlyError.id, to: 'radio', kind: 'observed' }],
    } }],
  };
  const linked = {
    ...execution, businessLinks: [{ from: 'grouping', causeId: businessBranch.id, nodeId: earlyError.id }],
  };
  const agents = recordAgents([judgment, passed, withEarlyError, passed, linked, passed]);
  const service = new TraceAnalysis(directory, agents.factory);
  t.after(async () => { await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const input = await sources(directory);
  const trace = await service.pick('trajectory', input.trajectory);
  const gold = await service.pick('gold', input.gold);
  assert(gold.kind === 'gold');
  const run = await service.start(trace.id, gold.id, gold.rows[1].id);
  const result = await untilStopped(service, run.id);
  assert.equal(result.status, 'completed', result.error ?? '');
  assert.deepEqual(result.business?.items[0].decisionNodeIds, businessBranch.decisionNodeIds);
  assert.deepEqual(result.execution?.businessLinks, linked.businessLinks);
});

test('verified saved links appear in the view and Markdown while the original JSON stays intact', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-analysis-'));
  const service = new TraceAnalysis(directory, recordAgents([]).factory);
  t.after(async () => { await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const records = path.join(directory, 'toolbox', 'trace-analysis');
  const id = '00000000-0000-4000-8000-000000000002';
  const file = path.join(records, id + '.json');
  const original = [execution.businessLinks[1]];
  const verified = { from: 'query', causeId: businessBranch.id, nodeId: 'radio' };
  const saved = {
    version: 1,
    trace: { steps: [], generatedIndices: false },
    gold: { id: 'gold', sheet: 'Sheet1', row: 2, cells: [] },
    run: {
      id, title: '保留原始分析', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
      trajectoryFile: 'trace.json', goldFile: 'gold.xlsx', source: { sheet: 'Sheet1', row: 2 },
      status: 'completed', stage: 3, workflow: 'three-step',
      judgment: { ...judgment, review: passed }, business: { ...business, review: passed },
      execution: { ...execution, review: passed, businessLinks: original },
    },
    verifiedBusinessLinks: [verified, verified, { ...verified, from: 'missing' }, { ...verified, nodeId: 'numbers' }],
  };
  await fs.mkdir(records, { recursive: true });
  const serialized = JSON.stringify(saved);
  await fs.writeFile(file, serialized);
  assert.deepEqual((await service.get(id)).execution?.businessLinks, [...original, verified]);
  assert.match(await service.report(id, 'md'), /接点 1｜排除无线侧/);
  assert.deepEqual(JSON.parse(await service.report(id, 'json')), saved.run);
  assert.equal(await fs.readFile(file, 'utf8'), serialized);
});

for (const target of ['missing-node', 'numbers']) test('retry after a cross-link to ' + target + ' preserves the checked business graphs', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-analysis-'));
  const invalidLink = { ...execution.businessLinks[0], nodeId: target };
  const agents = recordAgents([
    judgment, judgmentReview, business, businessReview, { ...execution, businessLinks: [invalidLink] }, execution, passed,
  ]);
  const service = new TraceAnalysis(directory, agents.factory);
  t.after(async () => { await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const input = await sources(directory);
  const trace = await service.pick('trajectory', input.trajectory);
  const gold = await service.pick('gold', input.gold);
  assert(gold.kind === 'gold');
  const run = await service.start(trace.id, gold.id, gold.rows[1].id);
  const failed = await untilStopped(service, run.id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.stage, 2);
  assert.equal(failed.execution, undefined);
  assert.deepEqual(failed.business?.items, checkedBusiness.items);
  await service.retry(run.id);
  const completed = await untilStopped(service, run.id);
  assert.equal(completed.status, 'completed', completed.error ?? '');
  assert.deepEqual(completed.business, failed.business);
  assert.deepEqual(completed.execution?.items, execution.items);
  assert.deepEqual(agents.roles.map(role => role.prompts.length), [3, 2, 1, 2]);
  assert(agents.roles.slice(-2).every(role => role.prompts[0].includes(checkedAnchor)));
});

for (const confirmedCorrect of [true, false]) test(
  confirmedCorrect ? 'a correct answer skips business causes and still checks execution'
    : 'an unconfirmed wrong judgment skips business causes and gives the execution agents the judgment check',
  async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-analysis-'));
    const correct = { items: [{ judgment: 'correct', title: '原答保留了数字', index: null,
      observation: '保留了 99.6% 的原始计数占比。', references: [step(160)] }] };
    const insufficient = { ...passed, verdict: 'insufficient', checks: [{ ...passed.checks[0], verdict: 'insufficient', reason: '部分工具记录缺失。' }] };
    const unconfirmedReason = '所选金标缺少答题适用条件。';
    const unconfirmed = { ...insufficient, checks: [{ ...insufficient.checks[0], reason: unconfirmedReason }] };
    const agents = recordAgents(confirmedCorrect ? [correct, passed, noExecutionErrors, insufficient] : [judgment, unconfirmed, noExecutionErrors, insufficient]);
    const service = new TraceAnalysis(directory, agents.factory);
    t.after(async () => { await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
    const input = await sources(directory);
    const trace = await service.pick('trajectory', input.trajectory);
    const gold = await service.pick('gold', input.gold);
    assert(gold.kind === 'gold');
    const run = await service.start(trace.id, gold.id, gold.rows[1].id);
    const completed = await untilStopped(service, run.id);
    assert.equal(completed.status, 'completed', completed.error ?? '');
    assert.equal(completed.stage, 4);
    assert.equal(completed.business?.coverage, confirmedCorrect ? 'complete' : 'insufficient');
    assert.deepEqual(completed.business?.items, []);
    assert.equal(completed.execution?.coverage, 'insufficient');
    assert.deepEqual(agents.roles.map(role => role.prompts.length), [2, 2]);
    if (confirmedCorrect) {
      assert.equal(completed.judgment?.items[0].reason, undefined);
      assert.equal(completed.judgment?.items[0].nextCheck, undefined);
    } else assert(agents.roles.every(role => role.prompts[1].includes(unconfirmedReason)));
    const markdown = await service.report(run.id, 'md');
    assert.match(markdown, /部分工具记录缺失/);
    assert.doesNotMatch(markdown, /没有这类错误/);
  },
);

test('completed legacy reports stay readable and retry upgrades an unfinished legacy report', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-analysis-'));
  const agents = recordAgents([judgment, judgmentReview, business, passed, execution, passed]);
  const service = new TraceAnalysis(directory, agents.factory);
  t.after(async () => { await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const records = path.join(directory, 'toolbox', 'trace-analysis');
  const id = '00000000-0000-4000-8000-000000000001';
  const file = path.join(records, id + '.json');
  const chain = {
    reference: [{ text: '异常时段上行干扰增强', basis: 'observed', references: [cell('C2')] }],
    original: [{ text: '根据计数归类排除无线侧', basis: 'observed', references: [step(160)] }],
    divergence: '归因时缺少同期无线证据。', index: 160,
  };
  const legacy = {
    version: 1,
    trace: { steps: [{ index: 143, text: '同站小区的失败率有差异。' }, { index: 160, text: 'MME 类计数占 99.6%' }], generatedIndices: false },
    gold: { id: 'gold', sheet: 'Sheet1', row: 2, cells: [{ cell: 'C2', text: '上行干扰是主因。' }] },
    run: {
      id, title: '旧报告', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
      trajectoryFile: 'trace.json', goldFile: 'gold.xlsx', source: { sheet: 'Sheet1', row: 2 },
      status: 'completed', stage: 4, issue, issueReview: passed, chains: chain, chainReview: passed,
    },
  };
  await fs.mkdir(records, { recursive: true });
  await fs.writeFile(file, JSON.stringify(legacy));
  assert.equal((await service.get(id)).workflow, undefined);
  assert.match(await service.report(id, 'md'), /异常时段上行干扰增强/);
  await fs.writeFile(file, JSON.stringify({ ...legacy, run: { ...legacy.run, status: 'running', stage: 2 } }));
  assert.equal((await service.get(id)).status, 'interrupted');
  await service.retry(id);
  const completed = await untilStopped(service, id);
  assert.equal(completed.status, 'completed', completed.error ?? '');
  assert.equal(completed.workflow, 'three-step');
  assert.deepEqual(completed.judgment?.items, [correctedIssue, secondIssue]);
  assert.deepEqual(agents.roles.map(role => role.prompts.length), [3, 4]);
});

for (const flat of [true, false]) test(
  'a prior ' + (flat ? 'flat' : 'unassessed graph') + ' three-step report stays readable and regenerates business graphs on retry',
  async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-analysis-'));
    const agents = recordAgents([
      judgment, judgmentReview, business, businessReview, execution, passed, { rootAction: null },
      business, businessReview, execution, passed,
    ]);
    const service = new TraceAnalysis(directory, agents.factory);
    t.after(async () => { await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
    const input = await sources(directory);
    const trace = await service.pick('trajectory', input.trajectory);
    const gold = await service.pick('gold', input.gold);
    assert(gold.kind === 'gold');
    const run = await service.start(trace.id, gold.id, gold.rows[1].id);
    const completed = await untilStopped(service, run.id);
    assert.equal(completed.status, 'completed', completed.error ?? '');
    const file = path.join(directory, 'toolbox', 'trace-analysis', run.id + '.json');
    const saved = JSON.parse(await fs.readFile(file, 'utf8'));
    if (flat) {
      delete saved.run.execution.chain;
      delete saved.run.execution.businessLinks;
      for (const stage of [saved.run.business, saved.run.execution]) {
        for (const item of stage.items) {
          delete item.id;
          delete item.chain;
          delete item.businessLinks;
          delete item.nodeId;
          delete item.judgmentItems;
          delete item.decisionNodeIds;
        }
      }
    } else {
      for (const chain of [saved.run.business.items[0].chain, saved.run.execution.chain]) {
        for (const node of chain.nodes) {
          delete node.assessment;
          delete node.assessmentReason;
        }
      }
    }
    await fs.writeFile(file, JSON.stringify(saved));
    const legacyMarkdown = await service.report(run.id, 'md');
    assert.match(legacyMarkdown, /查询使用了错误的聚合窗口/);
    if (flat) assert.doesNotMatch(legacyMarkdown, /flowchart TB/);
    else {
      assert.match(legacyMarkdown, /【未判定】提交排除无线侧的归因/);
      assert.match(legacyMarkdown, /【错误】接点 1/);
      assert.doesNotMatch(legacyMarkdown, /先查看小区失败统计/);
      assert.doesNotMatch(legacyMarkdown, /小区失败率确有差异，适合作为后续核查线索/);
    }
    delete saved.run.execution;
    Object.assign(saved.run, { stage: 2, status: 'interrupted' });
    await fs.writeFile(file, JSON.stringify(saved));
    await service.retry(run.id);
    const retried = await untilStopped(service, run.id);
    assert.equal(retried.status, 'completed', retried.error ?? '');
    assert.deepEqual(retried.judgment, completed.judgment);
    assert.deepEqual(retried.business?.items, checkedBusiness.items);
    assert.deepEqual(retried.execution?.items, execution.items);
    assert.deepEqual(agents.roles.map(role => role.prompts.length), [3, 4, 2, 3]);
  },
);
