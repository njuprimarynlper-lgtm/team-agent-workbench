import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, BadgeCheck, ChevronLeft, CircleAlert, Download, FileJson, FileSpreadsheet, FileText, Route, Workflow, X } from 'lucide-react';
import type { WorkbenchAPI } from '../shared/types';
import {
  traceBasisLabels, traceJudgmentLabels, traceReviewLabels, traceStages, traceStatusLabels,
  type TraceChains, type TraceEvidence, type TraceEvidenceDetail, type TraceFileSelection, type TraceRun, type TraceRunSummary,
} from '../shared/trace-analysis';
import { uiErrorMessage } from '../shared/user-failure';
import { ErrorLogLink } from './error-notice';
import './toolbox.css';

const action = (name: string) => 'toolbox.trace.' + name;
const message = (error: unknown) => uiErrorMessage(error, { operation: '处理轨迹分析' });
const time = (date: string) => new Date(date).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' });

function phaseStatus(run: TraceRun, index: number) {
  const review = index === 1 ? run.issueReview : index === 3 ? run.chainReview : undefined;
  if (index < run.stage) return review ? traceReviewLabels[review.verdict] : '完成';
  return index === run.stage ? traceStatusLabels[run.status] : '待运行';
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

function Chain({ title, nodes, branch, ...evidence }: { title: string; nodes: TraceChains['reference']; branch?: number | null } & EvidenceProps) {
  return <section className="trace-chain" aria-label={title}>
    <h3>{branch === undefined ? <BadgeCheck size={15}/> : <Route size={15}/>} {title}</h3>
    <ol>{nodes.map((node, index) => {
      const highlighted = branch !== undefined && branch !== null && node.references.some(reference => reference.kind === 'trajectory' && reference.index === branch);
      return <li key={index} className={highlighted ? 'trace-branch' : undefined}>
        <strong>{node.text}</strong>
        <div className="trace-node-meta"><span>{traceBasisLabels[node.basis]}</span><EvidenceLinks references={node.references} {...evidence}/></div>
      </li>;
    })}</ol>
  </section>;
}

export function Toolbox({ api, visit }: { api: WorkbenchAPI; visit: number }) {
  const [page, setPage] = useState<'catalog' | 'input' | 'run'>('catalog');
  const [runs, setRuns] = useState<TraceRunSummary[]>();
  const [runId, setRunId] = useState('');
  const [run, setRun] = useState<TraceRun>();
  const [trajectory, setTrajectory] = useState<Extract<TraceFileSelection, { kind: 'trajectory' }>>();
  const [gold, setGold] = useState<Extract<TraceFileSelection, { kind: 'gold' }>>();
  const [rowId, setRowId] = useState('');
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
  }, [api, page, runId, refresh]);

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
  const openRun = (id: string, current?: TraceRun) => {
    setRunId(id);
    setRun(current);
    navigate('run');
  };
  const start = () => perform(async () => {
    if (!trajectory || !gold || !rowId) return;
    const started = await api.call<TraceRun>(action('start'), { trajectoryId: trajectory.id, goldId: gold.id, rowId });
    openRun(started.id, started);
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
  const issue = run?.issueReview?.revision || run?.issue;
  const chains = run?.chainReview?.revision || run?.chains;
  const references: EvidenceProps = { sheet: run?.source.sheet || '', show: ref => void showEvidence(ref) };
  const reviews = [{ name: '问题复核', review: run?.issueReview }, { name: '归因链复核', review: run?.chainReview }];

  return <div className="toolbox-page">
    {(error || readError) && <div className="inline-error toolbox-error" role="alert">
      {error || readError} <ErrorLogLink message={error || readError}/>
      {readError && <button type="button" className="secondary compact" onClick={() => setRefresh(value => value + 1)}>重新读取</button>}
    </div>}

    {page === 'catalog' ? <>
      <header className="toolbox-title"><h1>工具箱</h1></header>
      <section className="toolbox-grid" aria-label="工具列表">
        <article className="toolbox-card">
          <span className="toolbox-card-icon"><Workflow size={21}/></span>
          <h2>错误轨迹分析</h2>
          <p>对照答题轨迹与金标，定位错误步骤，生成归因链与核对结果。</p>
          <div className="toolbox-card-footer"><span>轨迹 JSON · 金标 XLSX</span>
            <button type="button" className="primary compact" onClick={() => navigate('input')}>打开工具 <ArrowRight size={14}/></button>
          </div>
        </article>
      </section>
      <section className="toolbox-recent" aria-label="最近运行">
        <h2>最近运行</h2>
        {runs?.map(item => <article className="toolbox-record" key={item.id}>
          <span className="toolbox-card-icon"><FileText size={17}/></span>
          <div><h3>{item.title}</h3><p>{time(item.createdAt)} · {item.source.sheet} 第 {item.source.row} 行</p></div>
          <div className="toolbox-actions"><span className={'toolbox-tag ' + item.status}>{traceStatusLabels[item.status]}</span>
            <button type="button" className="text-button" onClick={() => openRun(item.id)}>{item.status === 'running' ? '查看进度' : '查看结果'} <ArrowRight size={14}/></button>
          </div>
        </article>)}
        {runs?.length === 0 && <p className="toolbox-muted">还没有运行记录</p>}
        {!runs && !readError && <p className="toolbox-muted" role="status">正在读取运行记录…</p>}
      </section>
    </> : <>
      <button type="button" className="text-button toolbox-back" disabled={busy} onClick={() => navigate('catalog')}><ChevronLeft size={15}/> 工具箱</button>
      <header className="toolbox-heading">
        <div><h1>错误轨迹分析</h1><p>从答题轨迹和金标定位误判，并复核结论的依据。</p></div>
        {page === 'run' && <button type="button" className="secondary" disabled={busy} onClick={() => navigate('input')}>分析输入</button>}
        {page === 'input' && runId && <button type="button" className="secondary" disabled={busy} onClick={() => navigate('run')}>查看当前分析</button>}
      </header>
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
            {gold.rows.map(row => <option key={row.id} value={row.id}>{row.sheet} · 第 {row.row} 行 · {row.preview}</option>)}
          </select>
          {selectedRow && <p>{selectedRow.preview}</p>}
        </div>}
        <div className="toolbox-form-footer">
          <p>使用本机 Codex CLI，由分析 Agent 和复核 Agent 分别运行。</p>
          <button type="button" className="primary" disabled={busy || !trajectory || !rowId} onClick={() => void start()}>{busy ? '处理中…' : '开始分析'} <ArrowRight size={15}/></button>
        </div>
      </section>}

      {page === 'run' && (run ? <>
        <div className="toolbox-run-header">
          <div><h2>{run.title}</h2><p>{run.trajectoryFile} · {run.goldFile} · {run.source.sheet} 第 {run.source.row} 行</p></div>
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
        <ol className="trace-stages" aria-label="四阶段进度">
          {traceStages.map((stage, index) => <li key={stage.name} data-state={index < run.stage ? 'done' : index === run.stage ? 'current' : 'waiting'}>
            <span className="trace-step" aria-hidden="true">{index < run.stage ? '✓' : index + 1}</span>
            <div><strong>{stage.name}</strong><small>{stage.agent} · {phaseStatus(run, index)}</small></div>
          </li>)}
        </ol>
        {run.error && <p className="inline-error toolbox-error" role="alert">{run.error}</p>}
        <div className={'trace-result-layout' + (evidence ? ' has-evidence' : '')}>
          <div className="trace-output">
            {issue && <article className="toolbox-panel trace-problem">
              <div className="toolbox-actions"><span className={'toolbox-tag ' + { incorrect: 'failed', correct: 'completed', uncertain: 'review' }[issue.judgment]}><CircleAlert size={13}/> {traceJudgmentLabels[issue.judgment]}</span>
                <span className="toolbox-tag">{run.issueReview ? '问题复核 · ' + traceReviewLabels[run.issueReview.verdict] : '待问题复核'}</span>
                {issue.index !== null && <button type="button" className="text-button" onClick={() => references.show({ kind: 'trajectory', index: issue.index! })}>index {issue.index}</button>}
              </div>
              <h2>{issue.title}</h2><p>{issue.observation}</p>
              <dl><dt>为什么</dt><dd>{issue.reason}</dd><dt>怎么查</dt><dd>{issue.nextCheck}</dd></dl>
              <EvidenceLinks references={issue.references} {...references}/>
            </article>}
            {chains && <section className="trace-chains" aria-labelledby="trace-chain-title">
              <div className="trace-chain-heading">
                <h2 id="trace-chain-title">归因链对照</h2>
                {run.chainReview?.verdict === 'insufficient' && <span className="toolbox-tag review">归因链复核 · 证据不足</span>}
              </div>
              <div className="trace-chain-columns">
                <Chain title="金标归因链" nodes={chains.reference} {...references}/>
                <Chain title="原答推理链" nodes={chains.original} branch={chains.index} {...references}/>
              </div>
              <p className="trace-divergence">{chains.divergence}
                {chains.index !== null && <EvidenceLinks references={[{ kind: 'trajectory', index: chains.index }]} {...references}/>}
              </p>
            </section>}
            {(run.issueReview || run.chainReview) && <section className="toolbox-panel trace-checks" aria-labelledby="trace-review-title">
              <h2 id="trace-review-title">核对结果</h2>
              {reviews.map(({ name, review }) => review && <section key={name}>
                <h3>{name} <span className={'toolbox-tag ' + (review.verdict === 'passed' ? 'completed' : 'review')}>{traceReviewLabels[review.verdict]}</span></h3>
                <ul>{review.checks.map((check, index) => <li key={index}>
                  <strong>{check.target}</strong> <span className="toolbox-muted">· {traceReviewLabels[check.verdict]}</span>
                  <p>{check.reason} <EvidenceLinks references={check.references} {...references}/></p>
                </li>)}</ul>
              </section>)}
            </section>}
          </div>
          {evidence && <aside className="toolbox-panel trace-evidence" aria-label="证据详情">
            <header><h3>证据详情</h3><button type="button" className="icon" aria-label="关闭证据" onClick={closeEvidence}><X size={16}/></button></header>
            {evidence.loading && <p role="status">正在读取证据…</p>}
            {evidence.error && <p className="inline-error" role="alert">{evidence.error}</p>}
            {evidence.detail && <><strong>{evidence.detail.label}</strong><pre>{evidence.detail.text}</pre></>}
          </aside>}
        </div>
      </> : !readError && <p className="toolbox-muted" role="status">正在读取分析记录…</p>)}
    </>}
  </div>;
}
