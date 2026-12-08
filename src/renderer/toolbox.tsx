import React, { useEffect, useId, useRef, useState } from 'react';
import { ArrowRight, BadgeCheck, ChevronLeft, CircleAlert, Download, FileJson, FileSpreadsheet, FileText, FolderOpen, Route, Workflow, X } from 'lucide-react';
import type { WorkbenchAPI } from '../shared/types';
import { displayAnnotationText as displayText } from '../shared/display-annotations';
import {
  legacyTraceStages, traceAssessmentLabels, traceBasisLabels, traceBatchLimit, traceBusinessChain, traceBusinessNodeId, traceChainMermaid, traceExecutionChain, traceExecutionLabels,
  traceExpectedActionText, traceJudgmentLabels, traceNoExecutionErrors, traceReviewLabels, traceStages, traceStatusLabels, traceStitchedChain, traceVisibleJudgmentItems,
  type TraceBusinessCause, type TraceBusinessLink, type TraceChain, type TraceChains, type TraceEvidence, type TraceEvidenceDetail, type TraceExecutionCause,
  type TraceBatchPick, type TraceBatchRun, type TraceBatchSummary, type TraceExpectedAction, type TraceFileSelection, type TraceFindingStep, type TraceIssue, type TraceOutputPackage, type TraceRun, type TraceRunSummary,
} from '../shared/trace-analysis';
import { uiErrorMessage } from '../shared/user-failure';
import { ErrorLogLink } from './error-notice';
import { MermaidDiagram } from './mermaid-diagram';
import { ToolboxIntegrations, type ToolboxSessionProps } from './toolbox-integrations';
import { proposeTraceGoldRow, TraceBatchHistory, TraceBatchInputs, TraceBatchProgress, type BatchGold, type BatchTrajectory } from './toolbox-trace-batch';
import './toolbox.css';

const action = (name: string) => 'toolbox.trace.' + name;
const message = (error: unknown) => uiErrorMessage(error, { operation: '处理轨迹分析' });
const time = (date: string) => new Date(date).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' });

function phaseStatus(run: TraceRun, index: number) {
  if (index >= run.stage) return index === run.stage ? traceStatusLabels[run.status] : '待运行';
  if (run.workflow === 'three-step') return index === 1 && !run.business?.review.checks.length ? '已跳过' : '步骤已检查';
  const review = index === 1 ? run.issueReview : index === 3 ? run.chainReview : undefined;
  return review ? traceReviewLabels[review.verdict] : '完成';
}

type EvidenceProps = { sheet: string; show(reference: TraceEvidence): void };
function EvidenceLinks({ references, sheet, show }: { references: TraceEvidence[] } & EvidenceProps) {
  if (!references.length) return null;
  const unique = new Map(references.map(ref => [ref.kind === 'trajectory' ? String(ref.index) : ref.cell, ref]));
  return <span className="trace-references">{[...unique].map(([key, ref]) =>
    <button key={key} type="button" className="text-button" onClick={() => show(ref)}>
      {ref.kind === 'trajectory' ? 'index ' + ref.index : sheet + '!' + ref.cell}
    </button>)}</span>;
}

function ExpectedAction({ action, ...evidence }: { action: TraceExpectedAction } & EvidenceProps) {
  return <p className="trace-expected-action">
    <strong>应执行</strong> {displayText(traceExpectedActionText(action))}
    <EvidenceLinks references={[{ kind: 'trajectory', index: action.index }]} {...evidence}/>
  </p>;
}

function Chain({ title, nodes, branch, ...evidence }: { title: string; nodes: TraceChains['reference']; branch?: number | null } & EvidenceProps) {
  return <section className="trace-chain" aria-label={title}>
    <h3>{branch === undefined ? <BadgeCheck size={15}/> : <Route size={15}/>} {title}</h3>
    <ol>{nodes.map((node, index) => {
      const highlighted = branch !== undefined && branch !== null && node.references.some(reference => reference.kind === 'trajectory' && reference.index === branch);
      return <li key={index} className={highlighted ? 'trace-branch' : undefined}>
        <strong>{displayText(node.text)}</strong>
        <div className="trace-node-meta"><span>{traceBasisLabels[node.basis]}</span><EvidenceLinks references={node.references} {...evidence}/></div>
      </li>;
    })}</ol>
  </section>;
}

function ReviewChecks({ review, ...evidence }: { review: TraceFindingStep<unknown>['review'] } & EvidenceProps) {
  return <ul>{review.checks.map((check, index) => <li key={index}>
    <strong>{displayText(check.target)}</strong> <span className="toolbox-muted">· {traceReviewLabels[check.verdict]}</span>
    <p>{displayText(check.reason)} <EvidenceLinks references={check.references} {...evidence}/></p>
  </li>)}</ul>;
}

function IssueDetails({ issue, ...evidence }: { issue: TraceIssue } & EvidenceProps) {
  return <>
    <p>{displayText(issue.observation)}</p>
    {issue.judgment !== 'correct' && <dl><dt>为什么</dt><dd>{displayText(issue.reason ?? '')}</dd><dt>怎么查</dt><dd>{displayText(issue.nextCheck ?? '')}</dd></dl>}
    <EvidenceLinks references={issue.references} {...evidence}/>
  </>;
}

function FindingPanel({ title, result, children, ...evidence }: {
  title: string;
  result: TraceFindingStep<unknown>;
  children: React.ReactNode;
} & EvidenceProps) {
  const { review } = result;
  return <section className="toolbox-panel trace-findings" aria-label={title}>
    <header className="trace-finding-header">
      <h2>{title}</h2>
      {review.checks.length > 0 && <span className={'toolbox-tag ' + (review.verdict === 'passed' ? 'completed' : 'review')}>检查 · {traceReviewLabels[review.verdict]}</span>}
    </header>
    {children}
    {review.checks.length > 0 && <details className="trace-checks trace-finding-review">
      <summary>检查依据</summary>
      <ReviewChecks review={review} {...evidence}/>
    </details>}
  </section>;
}

const traceChainNodeLabels = { observed: '材料事实', inferred: '推断', guidance: '应采用的做法' };
const assessmentClass = { correct: 'completed', incorrect: 'failed', uncertain: 'review' };

function CauseGraph({ chain, decisionNodeIds = [], nodeId, ...evidence }: {
  chain: TraceChain;
  decisionNodeIds?: string[];
  nodeId?(index: number): string;
} & EvidenceProps) {
  const graph = useRef<HTMLDivElement>(null);
  const [wrappingWidth, setWrappingWidth] = useState(400);
  useEffect(() => {
    if (!graph.current) return;
    const observer = new ResizeObserver(([entry]) => {
      // Allow for the scroll viewport inset, the card padding, and the diagram margins.
      setWrappingWidth(Math.min(400, Math.max(120, Math.floor(entry.contentRect.width - 84))));
    });
    observer.observe(graph.current);
    return () => observer.disconnect();
  }, []);
  return <div className="trace-cause-graph" ref={graph}>
    <MermaidDiagram source={traceChainMermaid(chain, { wrappingWidth })} naturalSize/>
    <details className="trace-graph-evidence">
      <summary>查看链图节点和证据</summary>
      <ul>{chain.nodes.map((node, index) => <li id={nodeId?.(index)} tabIndex={nodeId ? -1 : undefined} key={node.id}>
        <div className="trace-node-heading">
          <strong>{displayText(node.title)}</strong>
          <span className={'toolbox-tag ' + (node.assessment ? assessmentClass[node.assessment] : 'review')}>
            {node.assessment ? traceAssessmentLabels[node.assessment] : '未判定'}
          </span>
          <span className="toolbox-tag">{traceChainNodeLabels[node.kind]}</span>
          {decisionNodeIds.includes(node.id) && <span className="toolbox-tag failed">误判节点</span>}
        </div>
        {node.detail && <p>{displayText(node.detail)}</p>}
        {node.assessment !== 'correct' && node.assessmentReason && <p className="trace-assessment-reason"><strong>判断依据</strong> {displayText(node.assessmentReason)}</p>}
        {node.rootAction && <ExpectedAction action={node.rootAction} {...evidence}/>}
        <EvidenceLinks references={node.references} {...evidence}/>
      </li>)}</ul>
      <ul aria-label="节点关系">{chain.edges.map((edge, index) => <li key={index}>
        {displayText(chain.nodes.find(node => node.id === edge.from)?.title ?? '')} → {displayText(chain.nodes.find(node => node.id === edge.to)?.title ?? '')}
        {edge.label && ' · ' + displayText(edge.label)}{edge.kind === 'inferred' && ' · 虚线'}
      </li>)}</ul>
    </details>
  </div>;
}

function focusFinding(id: string) {
  const node = document.getElementById(id);
  const details = node?.closest('details');
  if (details) details.open = true;
  node?.focus();
}

type ExecutionResult = NonNullable<TraceRun['execution']>;

function visibleBusinessLinks(chain: TraceChain | undefined, links?: TraceBusinessLink[]) {
  return links?.filter(({ from, causeId, nodeId }) =>
    chain?.edges.some(edge => edge.from === from && edge.to === traceBusinessNodeId(causeId, nodeId)));
}

function BusinessNodeLinks({ businessLinks, businessItems, execution, nodeId, showExecutionNode }: {
  businessLinks?: TraceBusinessLink[];
  businessItems: TraceBusinessCause[];
  execution?: ExecutionResult;
  nodeId(causeIndex: number, nodeIndex: number): string;
  showExecutionNode?(id: string): void;
}) {
  const links = new Map<string, { target: string; title: string; source?: { id: string; title: string } }>();
  for (const link of businessLinks ?? []) {
    const causeIndex = businessItems.findIndex(cause => cause.id === link.causeId);
    const cause = businessItems[causeIndex];
    if (!cause) continue;
    const nodes = traceBusinessChain(cause, businessItems, execution)?.nodes;
    const nodeIndex = nodes?.findIndex(node => node.id === link.nodeId) ?? -1;
    if (!nodes || nodeIndex < 0) continue;
    const target = nodeId(causeIndex, nodeIndex);
    const source = execution?.chain?.nodes.find(node => node.id === link.from);
    links.set(JSON.stringify([target, source?.id]), { target, title: nodes[nodeIndex].title, source });
  }
  if (!links.size) return null;
  const entries = [...links];
  if (execution && showExecutionNode) return <ul className="trace-junction-paths" aria-label="执行回溯与业务归因的接点">
    {entries.map(([key, { target, title, source }]) => <li key={key}>
      {source && <>
        <button type="button" className="text-button" onClick={() => showExecutionNode(source.id)}>{displayText(source.title)}</button>
        <ArrowRight aria-hidden="true" size={14}/>
      </>}
      <button type="button" className="text-button" onClick={() => focusFinding(target)}>{displayText(title)}</button>
    </li>)}
  </ul>;
  return <div className="trace-business-links">
    <strong>回溯自业务节点</strong>
    {entries.map(([key, { target, title }]) => <button type="button" className="text-button" key={key} onClick={() => focusFinding(target)}>{displayText(title)}</button>)}
  </div>;
}

function CauseDetails({ item, ...evidence }: { item: TraceBusinessCause | TraceExecutionCause } & EvidenceProps) {
  return <>
    <div className="trace-node-meta">
      {'category' in item && <span className="toolbox-tag">{traceExecutionLabels[item.category]}</span>}
      <span className={'toolbox-tag' + (item.basis === 'uncertain' ? ' review' : '')}>{traceBasisLabels[item.basis]}</span>
    </div>
    <p>{displayText(item.reason)}</p>
    <EvidenceLinks references={item.references} {...evidence}/>
  </>;
}

function JudgmentLinks({ indices, title, show }: { indices: number[]; title: string; show(index: number): void }) {
  return <div className="trace-business-links">
    <strong>{title}</strong>
    {indices.map(index => <button type="button" className="text-button" key={index} onClick={() => show(index)}>问题 {index}</button>)}
  </div>;
}

function Causes({ items, businessItems, executionResult, nodeId, showJudgment, ...evidence }: {
  items: (TraceBusinessCause | TraceExecutionCause)[];
  businessItems: TraceBusinessCause[];
  executionResult?: ExecutionResult;
  nodeId(causeIndex: number, nodeIndex: number): string;
  showJudgment?(index: number): void;
} & EvidenceProps) {
  return <ul className="trace-finding-list">{items.map((item, index) => {
    const execution = 'category' in item;
    const chain = execution ? traceExecutionChain(item, businessItems, executionResult) : traceBusinessChain(item, businessItems, executionResult);
    return <li key={item.id ?? index}>
      <h3>{displayText(item.title)}</h3>
      <CauseDetails item={item} {...evidence}/>
      {execution && <BusinessNodeLinks businessLinks={visibleBusinessLinks(chain, item.businessLinks)} businessItems={businessItems}
        execution={executionResult} nodeId={nodeId}/>}
      {!execution && showJudgment && !!item.judgmentItems?.length && <JudgmentLinks indices={item.judgmentItems} title="对应问题" show={showJudgment}/>}
      {chain && <CauseGraph chain={chain} decisionNodeIds={execution ? undefined : item.decisionNodeIds} nodeId={execution ? undefined : nodeIndex => nodeId(index, nodeIndex)} {...evidence}/>}
    </li>;
  })}</ul>;
}

function ExecutionGraph({ result, businessItems, businessNodeId, ...evidence }: {
  result: ExecutionResult;
  businessItems: TraceBusinessCause[];
  businessNodeId(causeIndex: number, nodeIndex: number): string;
} & EvidenceProps) {
  const graphId = useId();
  const [executionOnly, setExecutionOnly] = useState(false);
  const stitched = traceStitchedChain(result, businessItems);
  const chain = !executionOnly && stitched ? stitched : traceExecutionChain(result, businessItems);
  const nodeId = (nodeIndex: number) => graphId + '-execution-' + nodeIndex;
  if (!chain) return null;
  const visibleLinks = visibleBusinessLinks(chain, result.businessLinks);
  const showExecutionNode = (id: string) => {
    const index = chain.nodes.findIndex(node => node.id === id);
    if (index >= 0) focusFinding(nodeId(index));
  };
  return <div className="trace-execution-graph">
    {!!visibleLinks?.length && <div className="trace-graph-join">
      <div className="trace-graph-join-heading">
        {!executionOnly && stitched ? <ul className="trace-phase-legend" aria-label="节点卡片图例">
          <li><i className="trace-phase-execution" aria-hidden="true"/>执行回溯</li>
          <li><i className="trace-phase-business" aria-hidden="true"/>业务归因</li>
        </ul> : <p>点击带编号的接点，查看对应的业务归因。</p>}
        {stitched && <button type="button" className="secondary compact" onClick={() => setExecutionOnly(value => !value)}>
          {executionOnly ? '查看拼接全图' : '仅看执行回溯'}
        </button>}
      </div>
      <BusinessNodeLinks businessLinks={visibleLinks} businessItems={businessItems} execution={result}
        nodeId={businessNodeId} showExecutionNode={showExecutionNode}/>
    </div>}
    {!executionOnly && stitched && <h3 className="trace-stitched-heading">归因链全图</h3>}
    <CauseGraph chain={chain} nodeId={nodeId} {...evidence}/>
    <ul className="trace-finding-list" aria-label="执行根因">{result.items.map((item, index) => {
      const nodeIndex = chain.nodes.findIndex(node => node.id === item.nodeId);
      return <li key={item.id ?? index}>
        <h3>{displayText(item.title)}</h3>
        <CauseDetails item={item} {...evidence}/>
        {nodeIndex >= 0 && <button type="button" className="text-button trace-node-jump" onClick={() => focusFinding(nodeId(nodeIndex))}>定位到链图节点</button>}
      </li>;
    })}</ul>
  </div>;
}

function ThreeStepResults({ run, ...evidence }: { run: TraceRun } & EvidenceProps) {
  const { judgment, business, execution } = run;
  const graphId = useId();
  const nodeId = (causeIndex: number, nodeIndex: number) => graphId + '-business-' + causeIndex + '-' + nodeIndex;
  const judgmentId = (index: number) => graphId + '-judgment-' + index;
  const showJudgment = (index: number) => focusFinding(judgmentId(index));
  const businessItems = business?.items ?? [];
  const hasJudgmentLinks = businessItems.some(item => item.judgmentItems?.length) || !!business?.outOfScopeJudgmentItems?.length;
  const hasIncorrectAnswer = judgment?.items.some(item => item.judgment === 'incorrect');
  const visibleJudgments = traceVisibleJudgmentItems(judgment?.items ?? []);
  return <>
    {judgment && <FindingPanel title={traceStages[0].name} result={judgment} {...evidence}>
      {visibleJudgments.length === 0 ? <p className="trace-finding-empty">没有判定为错误或暂无法判定的问题。</p> :
        <ul className="trace-finding-list">{visibleJudgments.map(({ item: issue, number }) => <li className="trace-problem" key={number} id={judgmentId(number)} tabIndex={-1}>
          <h3>{hasJudgmentLinks && number + '. '}{displayText(issue.title)}</h3>
          <span className={'toolbox-tag ' + (issue.judgment === 'incorrect' ? 'failed' : 'review')}>
            <CircleAlert size={13}/> {traceJudgmentLabels[issue.judgment]}
          </span>
          <IssueDetails issue={issue} {...evidence}/>
        </li>)}</ul>}
    </FindingPanel>}
    {(businessItems.some(item => item.chain) || execution?.chain || execution?.items.some(item => item.chain)) && <div className="trace-graph-legend" aria-label="链图图例">
      <span><i aria-hidden="true"/>实线表示有记录支持的先后顺序或联系</span>
      <span><i aria-hidden="true"/>虚线表示推测、建议做法或跨阶段接点</span>
    </div>}
    {business && <FindingPanel title={traceStages[1].name} result={business} {...evidence}>
      {business.items.length > 0 && <Causes items={business.items} businessItems={businessItems} executionResult={execution}
        nodeId={nodeId} showJudgment={showJudgment} {...evidence}/>}
      {business.coverage === 'insufficient' && <p className="trace-finding-empty">现有证据不足，暂无法完整确定业务根因。</p>}
      {business.coverage === 'complete' && business.items.length === 0 && <p className="trace-finding-empty">{
        hasIncorrectAnswer ? '未找到可核实的业务根因。' : '原答未判错，未分析业务根因。'
      }</p>}
    </FindingPanel>}
    {execution && <FindingPanel title={traceStages[2].name} result={execution} {...evidence}>
      {execution.chain ? <ExecutionGraph result={execution} businessItems={businessItems} businessNodeId={nodeId} {...evidence}/> :
        execution.items.length > 0 && <Causes items={execution.items} businessItems={businessItems} executionResult={execution} nodeId={nodeId} {...evidence}/>}
      {execution.coverage === 'insufficient' && <p className="trace-finding-empty">现有材料不足以完整确认工具或 Skill 的执行情况。</p>}
      {execution.coverage === 'complete' && execution.items.length === 0 && <p className="trace-finding-empty">{traceNoExecutionErrors}</p>}
    </FindingPanel>}
  </>;
}

function LegacyResults({ run, ...evidence }: { run: TraceRun } & EvidenceProps) {
  const issue = run.issueReview?.revision || run.issue;
  const chains = run.chainReview?.revision || run.chains;
  const reviews = [{ name: '问题复核', review: run.issueReview }, { name: '归因链复核', review: run.chainReview }];
  return <>
    {issue && issue.judgment !== 'correct' && <article className="toolbox-panel trace-problem">
      <div className="toolbox-actions"><span className={'toolbox-tag ' + (issue.judgment === 'incorrect' ? 'failed' : 'review')}><CircleAlert size={13}/> {traceJudgmentLabels[issue.judgment]}</span>
        <span className="toolbox-tag">{run.issueReview ? '问题复核 · ' + traceReviewLabels[run.issueReview.verdict] : '待问题复核'}</span>
        {issue.index !== null && <button type="button" className="text-button" onClick={() => evidence.show({ kind: 'trajectory', index: issue.index! })}>index {issue.index}</button>}
      </div>
      <h2>{displayText(issue.title)}</h2>
      <IssueDetails issue={issue} {...evidence}/>
    </article>}
    {chains && <section className="trace-chains" aria-labelledby="trace-chain-title">
      <div className="trace-chain-heading">
        <h2 id="trace-chain-title">归因链对照</h2>
        {run.chainReview?.verdict === 'insufficient' && <span className="toolbox-tag review">归因链复核 · 证据不足</span>}
      </div>
      <div className="trace-chain-columns">
        <Chain title="金标归因链" nodes={chains.reference} {...evidence}/>
        <Chain title="原答推理链" nodes={chains.original} branch={chains.index} {...evidence}/>
      </div>
      <p className="trace-divergence">{displayText(chains.divergence)}
        {chains.index !== null && <EvidenceLinks references={[{ kind: 'trajectory', index: chains.index }]} {...evidence}/>}
      </p>
    </section>}
    {(run.issueReview || run.chainReview) && <section className="toolbox-panel trace-checks" aria-labelledby="trace-review-title">
      <h2 id="trace-review-title">核对结果</h2>
      {reviews.map(({ name, review }) => review && <section key={name}>
        <h3>{name} <span className={'toolbox-tag ' + (review.verdict === 'passed' ? 'completed' : 'review')}>{traceReviewLabels[review.verdict]}</span></h3>
        <ReviewChecks review={review} {...evidence}/>
      </section>)}
    </section>}
  </>;
}

function TraceOutputDirectory({ value, disabled, onChange, onChoose, children }: {
  value: string;
  disabled: boolean;
  onChange(value: string): void;
  onChoose(): void;
  children?: React.ReactNode;
}) {
  const label = useId();
  return <div className="trace-directory">
    <label htmlFor={label}>输出目录</label>
    <div className="trace-directory-controls">
      <input id={label} type="text" value={value} autoComplete="off" spellCheck={false} disabled={disabled}
        placeholder="粘贴完整目录路径，或选择文件夹" onChange={event => onChange(event.target.value)}/>
      <button type="button" className="secondary compact" disabled={disabled} onClick={onChoose}><FolderOpen size={14}/> 选择目录</button>
      {children}
    </div>
  </div>;
}

export function Toolbox({ api, visit, ...sessions }: ToolboxSessionProps & { api: WorkbenchAPI; visit: number }) {
  const [page, setPage] = useState<'catalog' | 'input' | 'run' | 'batch-input' | 'batch-run'>('catalog');
  const [runs, setRuns] = useState<TraceRunSummary[]>();
  const [runId, setRunId] = useState('');
  const [run, setRun] = useState<TraceRun>();
  const [trajectory, setTrajectory] = useState<Extract<TraceFileSelection, { kind: 'trajectory' }>>();
  const [gold, setGold] = useState<Extract<TraceFileSelection, { kind: 'gold' }>>();
  const [rowId, setRowId] = useState('');
  const [outputDirectory, setOutputDirectory] = useState('');
  const [batchId, setBatchId] = useState('');
  const [batch, setBatch] = useState<TraceBatchRun>();
  const [recentBatches, setRecentBatches] = useState<TraceBatchSummary[]>();
  const [batchTrajectories, setBatchTrajectories] = useState<BatchTrajectory[]>([]);
  const [batchGold, setBatchGold] = useState<BatchGold>();
  const [batchOverrides, setBatchOverrides] = useState<Record<string, string>>({});
  const [batchFileErrors, setBatchFileErrors] = useState<TraceBatchPick['errors']>([]);
  const [exportDirectoryOverride, setExportDirectoryOverride] = useState<string>();
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [evidence, setEvidence] = useState<{ loading: boolean; detail?: TraceEvidenceDetail; error?: string }>();
  const evidenceVersion = useRef(0);
  const operation = useRef(false);

  useEffect(() => {
    evidenceVersion.current += 1;
    setEvidence(undefined);
    setError('');
    setPage('catalog');
  }, [visit]);

  useEffect(() => {
    if (page === 'input') return;
    let canceled = false;
    let timer: ReturnType<typeof setTimeout>;
    setReadError('');
    async function load() {
      try {
        if (page === 'run') {
          const next = await api.call<TraceRun>(action('get'), { id: runId });
          if (canceled) return;
          setRun(next);
          if (next.status === 'running') timer = setTimeout(load, 1100);
        } else if (page === 'batch-run') {
          const next = await api.call<TraceBatchRun>(action('batch-get'), { id: batchId });
          if (canceled) return;
          setBatch(next);
          if (next.status === 'running') timer = setTimeout(load, 1300);
        } else if (page === 'batch-input') {
          const recent = await api.call<TraceBatchSummary[]>(action('batch-list'));
          if (canceled) return;
          setRecentBatches(recent);
        } else {
          const recent = await api.call<TraceRunSummary[]>(action('list'));
          if (canceled) return;
          setRuns(recent);
          if (recent.some(item => item.status === 'running')) timer = setTimeout(load, 1800);
        }
        setReadError('');
      } catch (failure) { if (!canceled) setReadError(message(failure)); }
    }
    void load();
    return () => { canceled = true; clearTimeout(timer); };
  }, [api, page, runId, batchId, refresh]);

  const perform = async (fn: () => Promise<void>) => {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setError('');
    try { await fn(); }
    catch (failure) { setError(message(failure)); }
    finally { operation.current = false; setBusy(false); }
  };
  const closeEvidence = () => { evidenceVersion.current += 1; setEvidence(undefined); };
  const navigate = (next: typeof page) => { closeEvidence(); setError(''); setReadError(''); setPage(next); };
  const choose = (kind: TraceFileSelection['kind']) => perform(async () => {
    const input = await api.call<TraceFileSelection | null>(action('pick'), { kind });
    if (input?.kind === 'trajectory') setTrajectory(input);
    if (input?.kind === 'gold') {
      setGold(input);
      setRowId(input.rows.length === 1 ? input.rows[0].id : '');
    }
  });
  const chooseBatchTrajectories = () => perform(async () => {
    const selection = await api.call<TraceBatchPick>(action('pick-many'));
    if (!selection.files.length && !selection.errors.length) return;
    const trajectories = new Map(batchTrajectories.map(file => [file.id, file]));
    const errors = [...selection.errors];
    for (const file of selection.files) {
      if (!trajectories.has(file.id) && trajectories.size >= traceBatchLimit) {
        errors.push({ name: file.name, message: '这批已达 ' + traceBatchLimit + ' 条，移除不需要的轨迹后可继续添加' });
      } else {
        trajectories.set(file.id, file);
      }
    }
    setBatchTrajectories([...trajectories.values()]);
    setBatchFileErrors(errors);
  });
  const chooseBatchGold = () => perform(async () => {
    const picked = await api.call<TraceFileSelection | null>(action('pick'), { kind: 'gold' });
    if (picked?.kind !== 'gold') return;
    setBatchGold(picked);
    setBatchOverrides({});
  });
  const openRun = (id: string, current?: TraceRun) => {
    setRunId(id);
    setRun(current);
    setExportDirectoryOverride(undefined);
    navigate('run');
  };
  const start = () => perform(async () => {
    if (!trajectory || !gold || !rowId) return;
    const directory = outputDirectory.trim();
    const started = await api.call<TraceRun>(action('start'), {
      trajectoryId: trajectory.id, goldId: gold.id, rowId, ...(directory ? { outputDirectory: directory } : {}),
    });
    openRun(started.id, started);
  });
  const batchRows = Object.fromEntries(batchTrajectories.map(file => [
    file.id, batchOverrides[file.id] ?? (batchGold ? proposeTraceGoldRow(file, batchGold.rows) : ''),
  ]));
  const openBatch = (id: string, current?: TraceBatchRun) => {
    setBatchId(id);
    setBatch(current);
    navigate('batch-run');
  };
  const startBatch = () => perform(async () => {
    if (!batchGold || batchTrajectories.length < 2 || batchTrajectories.some(item => !batchRows[item.id])) return;
    const directory = outputDirectory.trim();
    const started = await api.call<TraceBatchRun>(action('batch-start'), {
      goldId: batchGold.id,
      entries: batchTrajectories.map(({ id }) => ({ trajectoryId: id, rowId: batchRows[id] })),
      ...(directory ? { outputDirectory: directory } : {}),
    });
    openBatch(started.id, started);
  });
  const controlBatch = (operation: 'batch-cancel' | 'batch-resume') => perform(async () => {
    const next = await api.call<TraceBatchRun>(action(operation), { id: batchId });
    setBatch(next);
    setRefresh(value => value + 1);
  });
  const chooseOutputDirectory = (setDirectory: (directory: string) => void) => perform(async () => {
    const directory = await api.call<string>('choose.directory');
    if (directory) setDirectory(directory);
  });
  const exportDirectory = exportDirectoryOverride ?? run?.outputDirectory ?? outputDirectory;
  const exportPackage = () => perform(async () => {
    const directory = exportDirectory.trim();
    if (!directory || run?.status !== 'completed') return;
    const output = await api.call<TraceOutputPackage>(action('export-package'), { id: run.id, outputDirectory: directory });
    setRun(current => current?.id === run.id ? { ...current, outputDirectory: directory, output, outputError: undefined } : current);
  });
  const retry = () => perform(async () => {
    const next = await api.call<TraceRun>(action('retry'), { id: runId });
    setRun(next);
    setRefresh(value => value + 1);
  });
  const showEvidence = async (reference: TraceEvidence) => {
    const version = ++evidenceVersion.current;
    setEvidence({ loading: true });
    try {
      const detail = await api.call<TraceEvidenceDetail>(action('evidence'), { id: runId, reference });
      if (version === evidenceVersion.current) setEvidence({ loading: false, detail });
    } catch (failure) {
      if (version === evidenceVersion.current) setEvidence({ loading: false, error: message(failure) });
    }
  };

  const selectedRow = gold?.rows.find(row => row.id === rowId);
  const references: EvidenceProps = { sheet: run?.source.sheet || '', show: ref => void showEvidence(ref) };
  const stages = run?.workflow === 'three-step'
    ? (run.status === 'completed' && run.stage === 3 ? traceStages.slice(0, 3) : traceStages)
    : legacyTraceStages;

  return <div className="toolbox-page">
    {(error || readError) && <div className="inline-error toolbox-error" role="alert">
      {error || readError} <ErrorLogLink message={error || readError}/>
      {readError && <button type="button" className="secondary compact" onClick={() => setRefresh(value => value + 1)}>重新读取</button>}
    </div>}

    {page === 'catalog' ? <>
      <ToolboxIntegrations key={visit} api={api} {...sessions}>
        <article className="toolbox-card">
          <span className="toolbox-card-icon"><Workflow size={21}/></span>
          <h2>错误轨迹分析</h2>
          <p>对照答题轨迹与金标，判断原答正误，定位业务根因和工具、Skill 执行错误。</p>
          <div className="toolbox-card-footer"><span>轨迹 JSON · 金标 XLSX</span>
            <div className="toolbox-actions">
              <button type="button" className="secondary compact" onClick={() => navigate('batch-input')}>批量分析</button>
              <button type="button" className="primary compact" onClick={() => navigate('input')}>打开工具 <ArrowRight size={14}/></button>
            </div>
          </div>
        </article>
      </ToolboxIntegrations>
      <section className="toolbox-recent" aria-label="最近运行">
        <h2>最近运行</h2>
        {runs?.map(item => <article className="toolbox-record" key={item.id}>
          <span className="toolbox-card-icon"><FileText size={17}/></span>
          <div><h3>{displayText(item.title)}</h3><p>{time(item.createdAt)} · {item.source.sheet} 第 {item.source.row} 行</p></div>
          <div className="toolbox-actions"><span className={'toolbox-tag ' + item.status}>{traceStatusLabels[item.status]}</span>
            <button type="button" className="text-button" onClick={() =>
              item.status === 'queued' && item.batchId ? openBatch(item.batchId) : openRun(item.id)
            }>{item.status === 'running' || item.status === 'queued' ? '查看进度' : '查看结果'} <ArrowRight size={14}/></button>
          </div>
        </article>)}
        {runs?.length === 0 && <p className="toolbox-muted">还没有运行记录</p>}
        {!runs && !readError && <p className="toolbox-muted" role="status">正在读取运行记录…</p>}
      </section>
    </> : <>
      <button type="button" className="text-button toolbox-back" disabled={busy} onClick={() => navigate('catalog')}><ChevronLeft size={15}/> 工具箱</button>
      <header className="toolbox-heading">
        <div><h1>错误轨迹分析</h1><p>从答题轨迹和金标定位误判，并复核结论的依据。</p></div>
        <div className="toolbox-actions">
          {page === 'run' && (run?.batchId
            ? <button type="button" className="secondary" disabled={busy} onClick={() => openBatch(run.batchId!)}>返回批次</button>
            : <button type="button" className="secondary" disabled={busy} onClick={() => navigate('input')}>分析输入</button>)}
          {page === 'batch-run' && <button type="button" className="secondary" disabled={busy} onClick={() => navigate('batch-input')}>批量分析输入</button>}
          {page === 'input' && runId && <button type="button" className="secondary" disabled={busy} onClick={() => navigate('run')}>查看当前分析</button>}
        </div>
      </header>
      {(page === 'input' || page === 'batch-input') && <nav className="trace-input-mode" aria-label="分析模式">
        <button type="button" disabled={busy} aria-pressed={page === 'input'} onClick={() => navigate('input')}>单条分析</button>
        <button type="button" disabled={busy} aria-pressed={page === 'batch-input'} onClick={() => navigate('batch-input')}>批量分析</button>
      </nav>}
      {page === 'input' && <section className="toolbox-panel" aria-labelledby="trace-input-title">
        <h2 id="trace-input-title">配置分析输入</h2>
        <div className="toolbox-inputs">
          <div><h3><FileJson size={17}/> 答题轨迹</h3>
            <p>{trajectory ? trajectory.name + ' · ' + trajectory.count + ' 个步骤' : '选择 JSON 文件'}</p>
            {trajectory?.generatedIndices && <p>此文件按原顺序从 1 编号。</p>}
            <button type="button" className="secondary compact" disabled={busy} onClick={() => void choose('trajectory')}>{trajectory ? '更换轨迹' : '选择轨迹'}</button>
          </div>
          <div><h3><FileSpreadsheet size={17}/> 金标工作簿</h3>
            <p>{gold ? gold.name + ' · ' + gold.rows.length + ' 行' : '选择 XLSX 文件'}</p>
            <button type="button" className="secondary compact" disabled={busy} onClick={() => void choose('gold')}>{gold ? '更换金标' : '选择金标'}</button>
          </div>
        </div>
        {gold && <div className="toolbox-match">
          <label htmlFor="trace-gold-row">匹配的金标行</label>
          <select id="trace-gold-row" value={rowId} disabled={busy} onChange={event => setRowId(event.target.value)}>
            <option value="" disabled>选择与这条轨迹对应的题目</option>
            {gold.rows.map(row => <option key={row.id} value={row.id}>{row.sheet} · 第 {row.row} 行 · {displayText(row.preview)}</option>)}
          </select>
          {selectedRow && <p>{displayText(selectedRow.preview)}</p>}
        </div>}
        <div className="trace-output-config">
          <TraceOutputDirectory value={outputDirectory} disabled={busy} onChange={setOutputDirectory}
            onChoose={() => void chooseOutputDirectory(setOutputDirectory)}/>
          <p className="toolbox-muted">可选。设置后，分析完成时自动导出原始轨迹、Markdown 报告和下游数据。</p>
        </div>
        <div className="toolbox-form-footer">
          <p>使用本机 Codex CLI 按需读取本地材料，由两个 Agent 分别负责生成和检查。</p>
          <button type="button" className="primary" disabled={busy || !trajectory || !rowId} onClick={() => void start()}>{busy ? '处理中…' : '开始分析'} <ArrowRight size={15}/></button>
        </div>
      </section>}

      {page === 'batch-input' && <>
        <TraceBatchInputs trajectories={batchTrajectories} gold={batchGold} rowIds={batchRows} overrides={batchOverrides} fileErrors={batchFileErrors}
          busy={busy} chooseTrajectories={() => void chooseBatchTrajectories()} chooseGold={() => void chooseBatchGold()}
          removeTrajectory={id => setBatchTrajectories(files => files.filter(file => file.id !== id))}
          pair={(id, next) => setBatchOverrides(overrides => ({ ...overrides, [id]: next }))} start={() => void startBatch()}>
          <div className="trace-output-config">
            <TraceOutputDirectory value={outputDirectory} disabled={busy} onChange={setOutputDirectory}
              onChoose={() => void chooseOutputDirectory(setOutputDirectory)}/>
            <p className="toolbox-muted">可选。所有成功结果都会自动导出，每题单独建目录。</p>
          </div>
        </TraceBatchInputs>
        <TraceBatchHistory batches={recentBatches} busy={busy} show={openBatch}/>
      </>}
      {page === 'batch-run' && (batch
        ? <TraceBatchProgress batch={batch} busy={busy} show={item => openRun(item.id, item)}
          stop={() => void controlBatch('batch-cancel')} resume={() => void controlBatch('batch-resume')}/>
        : !readError && <p className="toolbox-muted" role="status">正在读取批量分析记录…</p>)}

      {page === 'run' && (run ? <>
        <div className="toolbox-run-header">
          <div><h2>{displayText(run.title)}</h2><p>{run.trajectoryFile} · {run.goldFile} · {run.source.sheet} 第 {run.source.row} 行</p></div>
          <div className="toolbox-actions">
            <span className={'toolbox-tag ' + run.status} aria-live="polite">{traceStatusLabels[run.status]}</span>
            {run.status === 'running' && <button type="button" className="secondary compact" disabled={busy} onClick={() => void perform(async () => { await api.call(action('cancel'), { id: runId }); })}>取消分析</button>}
            {['failed', 'canceled', 'interrupted'].includes(run.status) && <button type="button" className="primary compact" disabled={busy} onClick={() => void retry()}>重试当前阶段</button>}
            {run.status === 'completed' && <>
              <button type="button" className="secondary compact" disabled={busy} onClick={() => void perform(async () => { await api.call(action('export'), { id: runId, format: 'md' }); })}><Download size={14}/> Markdown</button>
              <button type="button" className="secondary compact" disabled={busy} onClick={() => void perform(async () => { await api.call(action('export'), { id: runId, format: 'json' }); })}><Download size={14}/> JSON</button>
            </>}
          </div>
        </div>
        <ol className={'trace-stages' + (stages.length === 4 ? ' four-stages' : '')} aria-label="分析进度">
          {stages.map((stage, index) => <li key={stage.name} data-state={index < run.stage ? 'done' : index === run.stage ? 'current' : 'waiting'} aria-current={index === run.stage ? 'step' : undefined}>
            <span className="trace-step" aria-hidden="true">{index < run.stage ? '✓' : index + 1}</span>
            <div><strong>{stage.name}</strong><small>{stage.agent} · {phaseStatus(run, index)}</small></div>
          </li>)}
        </ol>
        {run.error && <p className="inline-error toolbox-error" role="alert">{run.error}</p>}
        {run.status === 'running' && run.outputDirectory && <p className="toolbox-muted trace-output-location">分析完成后将导出到 {run.outputDirectory}</p>}
        {run.status === 'completed' && run.workflow === 'three-step' && <section className="toolbox-panel trace-export-panel" aria-label="导出分析文件">
          <TraceOutputDirectory value={exportDirectory} disabled={busy} onChange={setExportDirectoryOverride}
            onChoose={() => void chooseOutputDirectory(setExportDirectoryOverride)}>
            <button type="button" className="primary compact" disabled={busy || !exportDirectory.trim()} onClick={() => void exportPackage()}>
              <Download size={14}/> 导出分析文件
            </button>
          </TraceOutputDirectory>
          {run.output && <p className="toolbox-muted" role="status">已导出原始轨迹、Markdown 报告和下游数据到 {run.output.directory}</p>}
          {run.outputError && <p className="inline-error" role="alert">自动导出失败，分析结果已保留。{run.outputError}</p>}
        </section>}
        <div className={'trace-result-layout' + (evidence ? ' has-evidence' : '')}>
          <div className="trace-output">
            {run.workflow === 'three-step' ? <ThreeStepResults run={run} {...references}/> : <LegacyResults run={run} {...references}/>}
          </div>
          {evidence && <aside className="toolbox-panel trace-evidence" aria-label="证据详情">
            <header><h3>证据详情</h3><button type="button" className="icon" aria-label="关闭证据" onClick={closeEvidence}><X size={16}/></button></header>
            {evidence.loading && <p role="status">正在读取证据…</p>}
            {evidence.error && <p className="inline-error" role="alert">{evidence.error}</p>}
            {evidence.detail && <><strong>{evidence.detail.label}</strong><pre>{displayText(evidence.detail.text)}</pre></>}
          </aside>}
        </div>
      </> : !readError && <p className="toolbox-muted" role="status">正在读取分析记录…</p>)}
    </>}
  </div>;
}
