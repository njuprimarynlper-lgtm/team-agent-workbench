import assert from 'node:assert/strict';
import test from 'node:test';
import {
  traceDownstreamRootErrors, traceVisibleJudgmentItems, type TraceBusinessCause, type TraceChain,
  type TraceExecutionCause, type TraceFindingStep, type TraceIssue, type TraceRootAction,
} from '../src/shared/trace-analysis';

const step = (index: number) => ({ kind: 'trajectory' as const, index });
const node = (id: string, assessment: TraceChain['nodes'][number]['assessment'], index = 1): TraceChain['nodes'][number] => ({
  id, assessment, title: '节点 ' + id, detail: '步骤 ' + index, kind: 'observed', references: [step(index)],
  ...(assessment === 'incorrect' ? { assessmentReason: '未核对证据' } : {}),
});
const edge = (from: string, to: string, kind: TraceChain['edges'][number]['kind'] = 'observed') => ({ from, to, kind });
const cause = { title: '归因', reason: '判断缺少依据', basis: 'observed' as const, references: [step(1)] };
const findingStep = <T>(items: T[]): TraceFindingStep<T> => ({ items, review: { verdict: 'passed', checks: [] } });

test('the question list skips correct items without renumbering incorrect and uncertain judgments', () => {
  const base = { title: '核对结果', index: 0, observation: '原答判断', references: [step(0)] };
  const incorrect: TraceIssue = { ...base, judgment: 'incorrect', reason: '缺少依据', nextCheck: '查询记录' };
  const uncertain: TraceIssue = { ...base, judgment: 'uncertain', index: null, reason: '材料不足', nextCheck: '补全材料' };
  const correct: TraceIssue = { ...base, judgment: 'correct' };
  assert.deepEqual(traceVisibleJudgmentItems([correct, incorrect, correct, uncertain]), [
    { number: 2, item: incorrect }, { number: 4, item: uncertain },
  ]);
  assert.deepEqual(traceVisibleJudgmentItems([correct]), []);
});

test('business export keeps every parentless error in the error-first graph, not errors with a visible parent of either edge kind', () => {
  const business: TraceBusinessCause = { ...cause, id: 'business_a', chain: {
    nodes: [node('prelude', 'correct'), node('a', 'incorrect', 3), node('bridge', 'correct'), node('b', 'incorrect'),
      node('c', 'incorrect', 4), node('d', 'incorrect')],
    edges: [edge('prelude', 'a'), edge('a', 'bridge'), edge('bridge', 'b'), edge('c', 'd', 'inferred'), edge('d', 'b')],
  } };
  const roots = traceDownstreamRootErrors({ business: findingStep([business]) }).businessRootErrors;
  assert.deepEqual(roots.map(root => root.nodeId), ['a', 'c']);
  assert.deepEqual(roots[0], {
    chainNumber: 1, causeId: 'business_a', nodeId: 'a', title: '节点 a', detail: '步骤 3', kind: 'observed',
    assessmentReason: '未核对证据', references: [step(3)],
  });
});

test('cross-stage links never count as parents of business roots or add business roots to execution', () => {
  const business: TraceBusinessCause = { ...cause, id: 'business_a', chain: {
    nodes: [node('handoff', 'correct'), node('a', 'incorrect')], edges: [edge('handoff', 'a')],
  } };
  const item: TraceExecutionCause = { ...cause, id: 'exec', nodeId: 'miss', category: 'skill_not_followed' };
  const { businessRootErrors, executionRootErrors } = traceDownstreamRootErrors({
    business: findingStep([business]), execution: { ...findingStep([item]), chain: {
      nodes: [node('before', 'correct'), node('miss', 'incorrect')], edges: [edge('before', 'miss')],
    }, businessLinks: [
      { from: 'miss', causeId: 'business_a', nodeId: 'handoff' }, { from: 'miss', causeId: 'business_a', nodeId: 'a' },
    ] },
  });
  assert.deepEqual(businessRootErrors.map(root => [root.nodeId, root.title]), [['a', '节点 a']]);
  assert.deepEqual(executionRootErrors.map(root => [root.nodeId, root.category]), [['miss', 'skill_not_followed']]);
});

test('execution export includes all parentless error nodes and attaches reviewed action to its associated root only', () => {
  const item: TraceExecutionCause = { ...cause, id: 'exec', nodeId: 'miss', category: 'tool_missing' };
  const later: TraceExecutionCause = { ...cause, id: 'later', nodeId: 'downstream', category: 'tool_call' };
  const rootAction: TraceRootAction = { causeId: 'exec', index: 0, timing: 'after', action: '运行核查', reason: '输入已就绪' };
  const { executionRootErrors } = traceDownstreamRootErrors({ execution: {
    ...findingStep([item, later]), rootAction, chain: {
      nodes: [node('miss', 'incorrect'), node('other_root', 'incorrect'), node('downstream', 'incorrect'), node('verify', 'uncertain')],
      edges: [edge('miss', 'downstream', 'inferred'), edge('other_root', 'downstream'), edge('downstream', 'verify')],
    },
  } });
  assert.deepEqual(executionRootErrors.map(root => root.nodeId), ['miss', 'other_root']);
  assert.deepEqual(executionRootErrors[0].rootAction, rootAction);
  assert.equal(executionRootErrors[1].causeId, undefined);
  assert.equal(executionRootErrors[1].rootAction, undefined);
});

test('older separate graphs keep stable graph-and-node identities without inventing errors for graphless findings', () => {
  const oldChain = {
    nodes: [node('ready', 'correct'), node('same', undefined)], edges: [edge('ready', 'same')],
  };
  const old: TraceExecutionCause = { ...cause, category: 'other', nodeId: 'same', chain: oldChain };
  const { businessRootErrors, executionRootErrors } = traceDownstreamRootErrors({
    business: findingStep([cause, { ...cause, decisionNodeIds: ['same'], chain: oldChain }]),
    execution: findingStep([{ ...old, chain: undefined }, old, old]),
  });
  assert.deepEqual(businessRootErrors.map(root => [root.chainNumber, root.nodeId]), [[2, 'same']]);
  assert.deepEqual(executionRootErrors.map(root => [root.chainNumber, root.nodeId]), [[2, 'same'], [3, 'same']]);
});
