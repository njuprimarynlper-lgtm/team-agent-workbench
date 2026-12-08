import { z } from 'zod';
import { displayAnnotationText } from './display-annotations';

export const traceStages = [
  { name: '提取问题', agent: '生成和检查' },
  { name: '业务根因', agent: '生成和检查' },
  { name: '工具与 Skill 执行错误', agent: '生成和检查' },
  { name: '补充调用时机', agent: '检查' },
] as const;

export const legacyTraceStages = [
  { name: '提取问题', agent: '分析 Agent' },
  { name: '复核问题', agent: '复核 Agent' },
  { name: '生成归因链', agent: '分析 Agent' },
  { name: '复核归因链', agent: '复核 Agent' },
] as const;

const text = z.string().trim().min(1).max(2400);
export const traceEvidenceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('trajectory'), index: z.number().int().nonnegative() }),
  z.object({ kind: z.literal('gold'), cell: z.string().regex(/^[A-Z]{1,3}[1-9]\d{0,6}$/) }),
]);
const references = z.array(traceEvidenceSchema).max(12);
const basis = z.enum(['observed', 'inferred', 'uncertain']);
const verdict = z.enum(['passed', 'revised', 'insufficient']);
const expectedAction = z.object({
  index: z.number().int().nonnegative(),
  timing: z.enum(['before', 'at', 'after']),
  action: z.string().trim().min(1).max(100),
  reason: z.string().trim().min(1).max(100),
});
export const traceIssueSchema = z.object({
  judgment: z.enum(['correct', 'incorrect', 'uncertain']),
  title: text, index: z.number().int().nonnegative().nullable(), observation: text,
  reason: text.optional(), nextCheck: text.optional(), references,
}).refine(issue => issue.judgment !== 'incorrect' || issue.index !== null && issue.references.some(ref => ref.kind === 'trajectory' && ref.index === issue.index), '错误判断必须引用对应的轨迹步骤')
  .refine(issue => issue.judgment === 'correct' || !!issue.reason && !!issue.nextCheck, '错误或无法判断时需说明理由和核查办法')
  .transform((issue): typeof issue => {
    if (issue.judgment !== 'correct') return issue;
    const { reason, nextCheck, ...correct } = issue;
    return correct;
  });

const chainNode = z.object({ text, basis, references })
  .refine(node => node.basis === 'uncertain' || node.references.length > 0, '有结论的节点需要引用证据');
export const traceChainsSchema = z.object({
  reference: z.array(chainNode).min(1).max(12), original: z.array(chainNode).min(1).max(12),
  divergence: text, index: z.number().int().nonnegative().nullable(),
});
const checks = z.array(z.object({ target: text, verdict, reason: text, references })).min(1).max(16);
export const traceIssueReviewSchema = z.object({ verdict, checks, revision: traceIssueSchema.nullable() })
  .refine(review => review.verdict === 'revised' ? !!review.revision : !review.revision, '只有需修订的复核应返回修订稿');
export const traceChainReviewSchema = z.object({ verdict, checks, revision: traceChainsSchema.nullable() })
  .refine(review => review.verdict === 'revised' ? !!review.revision : !review.revision, '只有需修订的复核应返回修订稿');

const coverage = z.enum(['complete', 'insufficient']);
const graphId = z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,47}$/);
const assessment = z.enum(['correct', 'incorrect', 'uncertain']);
const graphNode = z.object({
  id: graphId, title: z.string().trim().min(1).max(120), detail: z.string().trim().min(1).max(480),
  kind: z.enum(['observed', 'inferred', 'guidance']), references,
  assessment, assessmentReason: z.string().trim().min(1).max(240).optional(),
}).refine(node => node.kind !== 'observed' || node.references.length > 0, '事实节点需要引用证据')
  .refine(node => node.kind !== 'guidance' || node.assessment !== 'incorrect', '建议核查的节点只能标为正确或无法判断')
  .refine(node => node.assessment === 'correct' || !!node.assessmentReason, '错误或无法判断的节点需要说明理由')
  .transform((node): typeof node => {
    if (node.assessment !== 'correct') return node;
    const { assessmentReason, ...correct } = node;
    return correct;
  });
const graphEdge = z.object({
  from: graphId, to: graphId, kind: z.enum(['observed', 'inferred']), label: z.string().trim().min(1).max(48).optional(),
});

function validChain({ nodes, edges }: { nodes: z.infer<typeof graphNode>[]; edges: z.infer<typeof graphEdge>[] }) {
  const byId = new Map(nodes.map(node => [node.id, node]));
  if (!nodes.length || byId.size !== nodes.length) return false;
  const incoming = new Map(nodes.map(node => [node.id, 0]));
  const next = new Map(nodes.map(node => [node.id, new Set<string>()]));
  const neighbors = new Map(nodes.map(node => [node.id, new Set<string>()]));
  for (const { from, to, kind } of edges) {
    const outgoing = next.get(from);
    if (!outgoing || !byId.has(to) || outgoing.has(to)) return false;
    if (kind === 'observed' && (byId.get(from)?.kind !== 'observed' || byId.get(to)?.kind !== 'observed')) return false;
    outgoing.add(to);
    incoming.set(to, incoming.get(to)! + 1);
    neighbors.get(from)!.add(to);
    neighbors.get(to)!.add(from);
  }
  const connected = new Set([nodes[0].id]);
  for (const id of connected) for (const neighbor of neighbors.get(id)!) connected.add(neighbor);
  const roots = nodes.filter(node => incoming.get(node.id) === 0).map(node => node.id);
  for (const id of roots) {
    for (const target of next.get(id)!) {
      const count = incoming.get(target)! - 1;
      incoming.set(target, count);
      if (count === 0) roots.push(target);
    }
  }
  return connected.size === nodes.length && roots.length === nodes.length;
}

const traceChainSchema = z.object({
  nodes: z.array(graphNode).min(2).max(32), edges: z.array(graphEdge).min(1).max(64),
}).refine(validChain, '归因链节点需连接完整，边不能重复、成环或引用未知节点，涉及推断或指导的节点用虚线连接');

const cause = z.object({ id: graphId, title: text, reason: text, basis, references });
const rootAction = expectedAction.extend({ causeId: graphId });
export const traceRootActionSchema = z.object({ rootAction: rootAction.nullable() });
const judgmentItem = z.number().int().positive();
const businessCause = cause.extend({
  chain: traceChainSchema, judgmentItems: z.array(judgmentItem).min(1), decisionNodeIds: z.array(graphId).min(1),
}).refine(item => item.basis === 'uncertain' || item.references.length > 0, '业务根因需要引用证据')
  .refine(({ chain, decisionNodeIds }) => new Set(decisionNodeIds).size === decisionNodeIds.length &&
    decisionNodeIds.every(id => chain.nodes.some(node => node.id === id && node.assessment === 'incorrect')), '误判节点须来自本业务链且明确标为错误');
const executionCategory = z.enum(['tool_call', 'tool_missing', 'skill_missing', 'skill_not_followed', 'other']);
const businessLink = z.object({ causeId: graphId, nodeId: graphId, from: graphId });
const executionCause = cause.extend({ category: executionCategory, nodeId: graphId })
  .refine(item => item.references.some(ref => ref.kind === 'trajectory'), '执行根因需要引用轨迹步骤');

function uniqueCauseIds(step: { items: { id: string }[] }) {
  return new Set(step.items.map(item => item.id)).size === step.items.length;
}

export const traceJudgmentStepSchema = z.object({ items: z.array(traceIssueSchema).min(1) });
export const traceBusinessStepSchema = z.object({
  items: z.array(businessCause), coverage, outOfScopeJudgmentItems: z.array(judgmentItem).optional(),
}).refine(uniqueCauseIds, '业务链标识不能重复');
export const traceExecutionStepSchema = z.object({
  items: z.array(executionCause), coverage, chain: traceChainSchema.nullable(), businessLinks: z.array(businessLink),
}).refine(uniqueCauseIds, '执行根因标识不能重复').refine(({ items, chain, businessLinks }) => {
  if (!items.length) return chain === null && businessLinks.length === 0;
  if (!chain) return false;
  const roots = new Set(items.map(item => item.nodeId));
  return roots.size === items.length && items.every(item => chain.nodes.some(node => node.id === item.nodeId && node.assessment === 'incorrect'));
}, '执行根因须集中在同一张图上，每条根因对应一个不同且标为错误的执行节点');

export function traceFindingReviewSchema<T>(step: z.ZodType<T>) {
  return z.object({ verdict, checks, revision: step.nullable() })
    .refine(review => review.verdict === 'revised' ? review.revision !== null : review.revision === null, '只有需修订的检查应返回修订稿');
}

export type TraceEvidence = z.infer<typeof traceEvidenceSchema>;
export type TraceExpectedAction = z.infer<typeof expectedAction>;
export type TraceRootAction = z.infer<typeof rootAction>;
export type TraceIssue = z.infer<typeof traceIssueSchema>;
export type TraceChains = z.infer<typeof traceChainsSchema>;
export type TraceIssueReview = z.infer<typeof traceIssueReviewSchema>;
export type TraceChainReview = z.infer<typeof traceChainReviewSchema>;
export type TraceVerdict = z.infer<typeof verdict>;
export type TraceAssessment = z.infer<typeof assessment>;
export type TraceChain = {
  nodes: (Omit<z.infer<typeof graphNode>, 'assessment' | 'assessmentReason'> & {
    assessment?: TraceAssessment; assessmentReason?: string; rootAction?: TraceRootAction;
  })[];
  edges: z.infer<typeof graphEdge>[];
  sections?: { id: string; title: string; nodeIds: string[] }[];
};
// Earlier reports may have flat findings or an individual chain per execution finding.
export type TraceBusinessLink = z.infer<typeof businessLink>;
export type TraceBusinessCause = Omit<z.infer<typeof businessCause>, 'id' | 'chain' | 'judgmentItems' | 'decisionNodeIds'> & {
  id?: string; chain?: TraceChain; judgmentItems?: number[]; decisionNodeIds?: string[];
};
export type TraceExecutionCause = Omit<z.infer<typeof executionCause>, 'id' | 'nodeId'> & {
  id?: string; nodeId?: string; chain?: TraceChain; businessLinks?: TraceBusinessLink[];
};
export type TraceFindingStep<T> = {
  items: T[];
  coverage?: z.infer<typeof coverage>;
  review: { verdict: TraceVerdict; checks: z.infer<typeof checks> };
};
export type TraceRowOption = { id: string; sheet: string; row: number; preview: string; questionNumber?: number };
export type TraceFileSelection =
  | { id: string; kind: 'trajectory'; name: string; count: number; generatedIndices: boolean }
  | { id: string; kind: 'gold'; name: string; rows: TraceRowOption[] };
export type TraceOutputPackage = { directory: string; trajectoryPath: string; reportPath: string; dataPath: string };
export const traceBatchLimit = 32;
export type TraceBatchPick = {
  files: Extract<TraceFileSelection, { kind: 'trajectory' }>[];
  errors: { name: string; message: string }[];
};
export type TraceBatchEntry = { trajectoryId: string; rowId: string };
export type TraceBatchSummary = { id: string; createdAt: string; count: number };
export type TraceBatchRun = TraceBatchSummary & {
  status: 'running' | 'completed' | 'canceled' | 'interrupted';
  runs: TraceRunSummary[];
};
export type TraceRunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'canceled' | 'interrupted';
export type TraceRunSummary = {
  id: string; createdAt: string; updatedAt: string; title: string; trajectoryFile: string; goldFile: string;
  source: { sheet: string; row: number }; status: TraceRunStatus; stage: number; workflow?: 'three-step';
  outputDirectory?: string; output?: TraceOutputPackage; outputError?: string;
  batchId?: string; error?: string;
};
export type TraceRun = TraceRunSummary & {
  judgment?: TraceFindingStep<TraceIssue>;
  business?: TraceFindingStep<TraceBusinessCause> & { outOfScopeJudgmentItems?: number[] };
  execution?: TraceFindingStep<TraceExecutionCause> & { chain?: TraceChain | null; businessLinks?: TraceBusinessLink[]; rootAction?: TraceRootAction | null };
  issue?: TraceIssue; issueReview?: TraceIssueReview; chains?: TraceChains; chainReview?: TraceChainReview;
};
export type TraceEvidenceDetail = { label: string; text: string };

export const traceReviewLabels: Record<TraceVerdict, string> = { passed: '通过', revised: '需修订', insufficient: '证据不足' };
export const traceBasisLabels: Record<z.infer<typeof basis>, string> = { observed: '材料支持', inferred: '机理推断', uncertain: '证据不足' };
export const traceStatusLabels: Record<TraceRunStatus, string> = { queued: '排队中', running: '运行中', completed: '已完成', failed: '失败', canceled: '已取消', interrupted: '已中断' };
export const traceJudgmentLabels: Record<TraceIssue['judgment'], string> = { correct: '原答正确', incorrect: '原答错误', uncertain: '暂无法判定' };

export function traceVisibleJudgmentItems(items: readonly TraceIssue[]) {
  return items.flatMap((item, index) => item.judgment === 'correct' ? [] : [{ number: index + 1, item }]);
}

export const traceExecutionLabels: Record<TraceExecutionCause['category'], string> = {
  tool_call: '工具调用错误', tool_missing: '未调用工具', skill_missing: '未调用 Skill', skill_not_followed: '未遵从 Skill', other: '其他执行错误',
};
const expectedTiming = { before: '前', at: '', after: '后' };
export function traceExpectedActionText(action: TraceExpectedAction) {
  return '第' + action.index + '步' + expectedTiming[action.timing] + ' · ' +
    action.action.replace(/[。！？]$/, '') + '。时机依据：' + action.reason;
}
export const traceNoExecutionErrors = '没有这类错误';
export const traceAssessmentLabels: Record<TraceAssessment, string> = {
  correct: '正确', incorrect: '错误', uncertain: '无法判断',
};


type TraceExecutionGraph = { chain?: TraceChain | null; businessLinks?: TraceBusinessLink[]; items?: TraceExecutionCause[]; nodeId?: string; rootAction?: TraceRootAction | null };

export const traceBusinessNodeId = (causeId: string, nodeId: string) => 'business:' + causeId + ':' + nodeId;

function traceReachableNodes(chain: TraceChain, start: Iterable<string>) {
  const next = new Map(chain.nodes.map(node => [node.id, [] as string[]]));
  for (const { from, to } of chain.edges) {
    if (next.has(to)) next.get(from)?.push(to);
  }
  const reached = new Set(start);
  for (const id of reached) for (const target of next.get(id) ?? []) reached.add(target);
  return reached;
}

export function traceExecutionRootCandidates(execution: TraceExecutionGraph) {
  const chain = execution.chain;
  if (!chain) return [];
  const erroneousNodes = new Set(chain.nodes.filter(node => node.assessment === 'incorrect').map(node => node.id));
  const findings = (execution.items ?? []).filter(item => item.id && item.nodeId && item.basis !== 'uncertain' && erroneousNodes.has(item.nodeId));
  return findings.filter(item => !findings.some(other => other !== item &&
    traceReachableNodes(chain, [other.nodeId!]).has(item.nodeId!)));
}

function traceFromErrors(chain: TraceChain, junctions?: ReadonlySet<string>): TraceChain {
  // Display from each error forward. A business junction can continue an already visible execution path.
  const starts = chain.nodes.filter(node => node.assessment === 'incorrect' ||
    node.assessment === 'correct' && junctions?.has(node.id)).map(node => node.id);
  // Some saved chains predate node assessments and have no marked error to start from.
  if (!starts.length && chain.nodes.every(node => !node.assessment)) {
    starts.push(...chain.nodes.map(node => node.id));
  }
  const reached = traceReachableNodes(chain, starts);
  return {
    nodes: chain.nodes.filter(node => reached.has(node.id)),
    edges: chain.edges.filter(edge => reached.has(edge.from) && reached.has(edge.to)),
  };
}

function traceBusinessBase(item: TraceBusinessCause) {
  if (!item.chain) return undefined;
  return {
    ...item.chain,
    nodes: item.chain.nodes.map(node => ({
      ...node,
      assessment: node.assessment ?? (item.decisionNodeIds?.includes(node.id) ? 'incorrect' as const : undefined),
    })),
  };
}

export function traceBusinessErrorTargets(item: TraceBusinessCause): Set<string> {
  const chain = traceBusinessBase(item);
  if (!chain || !item.decisionNodeIds?.length) return new Set();
  const decisions = new Set(item.decisionNodeIds);
  const starts = chain.nodes.filter(node => node.assessment === 'incorrect' && decisions.has(node.id)).map(node => node.id);
  const upstream = traceReachableNodes({
    ...chain,
    edges: chain.edges.map(edge => ({ ...edge, from: edge.to, to: edge.from })),
  }, starts);
  return new Set(chain.nodes.filter(node => node.assessment === 'incorrect' && upstream.has(node.id)).map(node => node.id));
}

function traceExecutionBase(execution?: TraceExecutionGraph) {
  if (!execution?.chain) return undefined;
  const roots = new Set((execution.items ?? [execution]).map(item => item.nodeId));
  const action = execution.rootAction;
  const actionNodeId = action && traceExecutionRootCandidates(execution).find(item => item.id === action.causeId)?.nodeId;
  return traceFromErrors({
    ...execution.chain,
    nodes: execution.chain.nodes.map(node => {
      const { rootAction: _storedNodeAction, ...data } = node;
      return {
        ...data,
        assessment: node.assessment ?? (roots.has(node.id) ? 'incorrect' as const : undefined),
        ...(action && node.id === actionNodeId ? { rootAction: action } : {}),
      };
    }),
  });
}

function traceJunctions(business: TraceBusinessCause[], execution?: TraceExecutionGraph) {
  const graphs = execution?.chain ? [execution] : execution?.items ?? [];
  const visibleLinks = graphs.flatMap(graph => {
    const sources = new Set(traceExecutionBase(graph)?.nodes.map(node => node.id));
    return (graph.businessLinks ?? []).filter(link => sources.has(link.from));
  });
  const junctions = new Map<string, number>();
  for (const cause of business) {
    const chain = traceBusinessBase(cause);
    const causeId = cause.id;
    if (!causeId || !chain) continue;
    const targets = new Set(visibleLinks.filter(link => link.causeId === causeId).map(link => link.nodeId));
    for (const node of traceFromErrors(chain, targets).nodes) {
      if (targets.has(node.id)) junctions.set(traceBusinessNodeId(causeId, node.id), junctions.size + 1);
    }
  }
  return junctions;
}

export function traceBusinessChain(item: TraceBusinessCause, business: TraceBusinessCause[], execution?: TraceExecutionGraph): TraceChain | undefined {
  const chain = traceBusinessBase(item);
  if (!chain) return undefined;
  const junctions = traceJunctions(business, execution);
  const marked = new Set(chain.nodes.filter(node => item.id && junctions.has(traceBusinessNodeId(item.id, node.id))).map(node => node.id));
  const display = traceFromErrors(chain, marked);
  if (!display.nodes.length) return undefined;
  return {
    ...display,
    nodes: display.nodes.map(node => {
      const junction = item.id && junctions.get(traceBusinessNodeId(item.id, node.id));
      return junction ? { ...node, title: '接点 ' + junction + '｜' + node.title } : node;
    }),
  };
}

export function traceExecutionChain(execution: TraceExecutionGraph, business: TraceBusinessCause[], relatedExecution = execution): TraceChain | undefined {
  const base = traceExecutionBase(execution);
  if (!base?.nodes.length) return undefined;
  const nodes = [...base.nodes];
  const edges = [...base.edges];
  const included = new Set(nodes.map(node => node.id));
  const sources = new Set(included);
  const junctions = traceJunctions(business, relatedExecution);
  for (const cause of business) {
    if (!cause.id) continue;
    const graph = traceBusinessChain(cause, business, relatedExecution);
    for (const { from, causeId, nodeId } of execution.businessLinks ?? []) {
      if (causeId !== cause.id || !sources.has(from)) continue;
      const node = graph?.nodes.find(candidate => candidate.id === nodeId);
      const id = traceBusinessNodeId(causeId, nodeId);
      const junction = junctions.get(id);
      if (!node || !junction) continue;
      if (!included.has(id)) {
        nodes.push({ ...node, id });
        included.add(id);
      }
      edges.push({ from, to: id, kind: 'inferred', label: '接点 ' + junction });
    }
  }
  return { nodes, edges };
}

export function traceStitchedChain(execution: TraceExecutionGraph, business: TraceBusinessCause[]): TraceChain | undefined {
  const stitched = traceExecutionChain(execution, business);
  const junctions = traceJunctions(business, execution);
  if (!stitched || !junctions.size) return undefined;
  const executionIds = new Set(execution.chain?.nodes.map(node => node.id));
  const included = new Set(stitched.nodes.map(node => node.id));
  for (const cause of business) {
    if (!cause.id) continue;
    const causeId = cause.id;
    const chain = traceBusinessChain(cause, business, execution);
    if (!chain?.nodes.some(node => junctions.has(traceBusinessNodeId(causeId, node.id)))) continue;
    for (const node of chain.nodes) {
      const id = traceBusinessNodeId(causeId, node.id);
      if (included.has(id)) continue;
      stitched.nodes.push({ ...node, id });
      included.add(id);
    }
    for (const edge of chain.edges) {
      stitched.edges.push({ ...edge, from: traceBusinessNodeId(causeId, edge.from), to: traceBusinessNodeId(causeId, edge.to) });
    }
  }
  return {
    ...stitched,
    sections: [
      { id: 'execution', title: '执行回溯', nodeIds: stitched.nodes.filter(node => executionIds.has(node.id)).map(node => node.id) },
      { id: 'business', title: '业务归因', nodeIds: stitched.nodes.filter(node => !executionIds.has(node.id)).map(node => node.id) },
    ],
  };
}

export type TraceDownstreamRootError = Pick<TraceChain['nodes'][number], 'title' | 'detail' | 'kind' | 'references' | 'assessmentReason' | 'rootAction'> & {
  chainNumber: number;
  nodeId: string;
  causeId?: string;
  category?: TraceExecutionCause['category'];
};

function traceParentlessErrors(chain?: TraceChain) {
  if (!chain) return [];
  const withParents = new Set(chain.edges.map(edge => edge.to));
  return chain.nodes.filter(node => node.assessment === 'incorrect' && !withParents.has(node.id));
}

function traceDownstreamRootError(node: TraceChain['nodes'][number], chainNumber: number,
  cause?: Pick<TraceBusinessCause, 'id'> & { category?: TraceExecutionCause['category'] }): TraceDownstreamRootError {
  const { id, title, detail, kind, references, assessmentReason, rootAction } = node;
  return {
    chainNumber, nodeId: id, title, detail, kind, references,
    ...(assessmentReason ? { assessmentReason } : {}),
    ...(cause?.id ? { causeId: cause.id } : {}),
    ...(cause?.category ? { category: cause.category } : {}),
    ...(rootAction ? { rootAction } : {}),
  };
}

export function traceDownstreamRootErrors({ business, execution }: Pick<TraceRun, 'business' | 'execution'>) {
  // Use the same error-first cut as the display, independently for each section. A link to the
  // other section and the correct nodes retained solely for that link do not change local roots.
  const businessRootErrors = (business?.items ?? []).flatMap((item, index) => {
    const chain = traceBusinessBase(item);
    return chain ? traceParentlessErrors(traceFromErrors(chain)).map(node => traceDownstreamRootError(node, index + 1, item)) : [];
  });
  const executionItems = execution?.items ?? [];
  const executionRootErrors = execution?.chain
    ? traceParentlessErrors(traceExecutionBase(execution)).map(node =>
      traceDownstreamRootError(node, 1, executionItems.find(item => item.nodeId === node.id)))
    : executionItems.flatMap((item, index) => traceParentlessErrors(traceExecutionBase(item))
      .map(node => traceDownstreamRootError(node, index + 1, item.nodeId === node.id ? item : undefined)));
  return { businessRootErrors, executionRootErrors };
}

// Mermaid strips ordinary leading spaces from SVG labels.
export const traceParagraphIndent = '\u2800\u2800';
export const traceErrorHeadlineRule = '.node.traceError .text-outer-tspan:first-child .text-inner-tspan { font-weight: bold; }';

const reportWords = new Intl.Segmenter('zh', { granularity: 'word' });
const reportCharacters = new Intl.Segmenter('zh', { granularity: 'grapheme' });
const continuousPunctuation = /^[,.:;%!?，。；：？！、％）】》」』”’]/u;

function labelColumns(text: string) {
  return Array.from(text, character => character.charCodeAt(0) < 128 ? 1 : 2).reduce((total, width) => total + width, 0);
}

function wrapReportLabel(text: string, wrappingWidth: number) {
  // Allow room for wider glyphs, since the report may use a different font.
  const limit = Math.max(12, Math.floor((wrappingWidth - 48) / 8));
  const words = Array.from(reportWords.segment(text), word => word.segment);
  const parts = words.flatMap(word => labelColumns(word) > limit
    ? Array.from(reportCharacters.segment(word), character => character.segment)
    : [word]);
  const lines: string[] = [];
  let line = '', columns = 0;
  for (const part of parts) {
    const width = labelColumns(part);
    if (columns + width > limit && line && !continuousPunctuation.test(part)) {
      lines.push(line.trimEnd());
      line = '';
      columns = 0;
    }
    if (!line && !part.trim()) continue;
    line += part;
    columns += width;
  }
  lines.push(line.trimEnd());
  return lines;
}

export function traceChainMermaid(chain: TraceChain, { wrappingWidth = 480, explicitLineBreaks = false } = {}) {
  const byId = new Map(chain.nodes.map((node, index) => [node.id, 'n' + index]));
  const phases = new Map((chain.sections ?? []).flatMap(section => {
    const phase = section.id === 'execution' ? 'executionPhase' : 'businessPhase';
    return section.nodeIds.map(id => [id, phase] as const);
  }));
  const escape = (value: string) => value.replace(/[&"<>#%|\`]/g, character => '#' + character.charCodeAt(0) + ';');
  const lines = (value: string) => explicitLineBreaks ? wrapReportLabel(value, wrappingWidth) : [value];
  const paragraphs = (value: string) => displayAnnotationText(value).trim().split(/\r?\n/).flatMap(line => {
    const content = line.trim();
    return content ? lines(traceParagraphIndent + content) : [''];
  }).map(escape).join('<br/>');
  // Mermaid decodes entities differently in node and edge labels.
  const edgePunctuation: Record<string, string> = { '"': '＂', '<': '＜', '>': '＞', '|': '｜', '#': '＃', '\x60': '｀', '%%': '％％' };
  return [
    '---',
    'config:',
    ...(explicitLineBreaks ? ['  htmlLabels: false'] : []),
    '  flowchart:',
    '    wrappingWidth: ' + wrappingWidth,
    '  themeCSS: |',
    '    .node .label foreignObject div { text-align: left !important; }',
    // Mermaid positions SVG labels at the center of the card. Offset by half the text width after left-aligning.
    '    .node .label text { transform-box: fill-box; transform: translateX(-50%); }',
    '    .node .label .text-outer-tspan { text-anchor: start; }',
    '    ' + traceErrorHeadlineRule,
    '    .node.traceError foreignObject div::first-line { font-weight: bold; }',
    '---',
    'flowchart TB',
    ...chain.nodes.map(node => {
      const phase = phases.get(node.id);
      const headline = '【' + (node.assessment ? traceAssessmentLabels[node.assessment] : '未判定') + '】' + node.title;
      const reason = node.assessment !== 'correct' && node.assessmentReason ? '<br/>' + paragraphs('理由：' + node.assessmentReason) : '';
      const title = displayAnnotationText(headline).split(/\r?\n/).flatMap(lines).map(escape).join('<br/>');
      const nextAction = node.rootAction ? '<br/>' + paragraphs('应执行：' + traceExpectedActionText(node.rootAction)) : '';
      const label = title + '<br/>' + paragraphs(node.detail) + reason + nextAction;
      return '    ' + byId.get(node.id) + '["' + label + '"]:::' + (phase ?? node.assessment ?? node.kind);
    }),
    ...chain.edges.map(edge => {
      const arrow = edge.kind === 'observed' ? '-->' : '-.->';
      const text = edge.label && displayAnnotationText(edge.label);
      const label = text ? '|"' + text.replace(/\s+/g, ' ').replace(/%%|["<>|#\x60]/g, symbol => edgePunctuation[symbol]) + '"|' : '';
      return '    ' + byId.get(edge.from) + ' ' + arrow + label + ' ' + byId.get(edge.to);
    }),
    ...chain.nodes.filter(node => node.assessment === 'incorrect').map(node => '    class ' + byId.get(node.id) + ' traceError'),
    ...(phases.size ? [
      '    classDef executionPhase fill:#eaf2fd,stroke:#7998bc,color:#263c4d',
      '    classDef businessPhase fill:#f3edff,stroke:#9a87ba,color:#3e3155',
    ] : []),
    '    classDef correct fill:#eaf6ef,stroke:#427760,color:#173e2b',
    '    classDef incorrect fill:#fff0ed,stroke:#ad5145,color:#612922',
    '    classDef uncertain fill:#fff7e9,stroke:#976827,color:#674616',
    '    classDef observed fill:#f5faf6,stroke:#567363,color:#203730',
    '    classDef inferred fill:#fff8ec,stroke:#976827,color:#674616,stroke-dasharray: 4 3',
    '    classDef guidance fill:#eff5ff,stroke:#506e94,color:#2f4f78,stroke-dasharray: 4 3',
  ].join('\n');
}
