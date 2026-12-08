import React from 'react';
import { ArrowRight, FileJson, FileSpreadsheet, Files, X } from 'lucide-react';
import { displayAnnotationText as displayText } from '../shared/display-annotations';
import { traceStages, traceStatusLabels, type TraceBatchPick, type TraceBatchRun, type TraceBatchSummary, type TraceFileSelection, type TraceRowOption, type TraceRunSummary } from '../shared/trace-analysis';

export type BatchTrajectory = Extract<TraceFileSelection, { kind: 'trajectory' }>;
export type BatchGold = Extract<TraceFileSelection, { kind: 'gold' }>;

export function proposeTraceGoldRow(file: BatchTrajectory, rows: TraceRowOption[]) {
  const name = file.name.replace(/\.json$/i, '');
  const suffix = name.match(/^(?:conversation[ _-]?)?trajectory[ _-]?(\d+)$/i);
  const numbered = name.match(/^第\s*(\d+)\s*题(?:$|[\s._-])/);
  const number = Number((suffix ?? numbered)?.[1]);
  if (!Number.isSafeInteger(number) || number < 1) return '';
  const matches = rows.filter(row => row.questionNumber === number);
  return matches.length === 1 ? matches[0].id : '';
}

const goldRowLabel = (row: TraceRowOption) => row.sheet + ' · 第 ' + row.row + ' 行 · ' + displayText(row.preview);
const batchStatusLabels: Record<TraceBatchRun['status'], string> = {
  running: '运行中', completed: '已结束', canceled: '已停止', interrupted: '已中断',
};
const dateLabel = (date: string) => new Date(date).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' });

export function TraceBatchInputs({ trajectories, gold, rowIds, overrides, fileErrors, busy, chooseTrajectories, chooseGold,
  removeTrajectory, pair, start, children }: {
  trajectories: BatchTrajectory[];
  gold?: BatchGold;
  rowIds: Record<string, string>;
  overrides: Record<string, string>;
  fileErrors: TraceBatchPick['errors'];
  busy: boolean;
  chooseTrajectories(): void;
  chooseGold(): void;
  removeTrajectory(id: string): void;
  pair(id: string, rowId: string): void;
  start(): void;
  children?: React.ReactNode;
}) {
  const total = trajectories.length;
  const paired = trajectories.filter(file => rowIds[file.id]).length;
  return <section className="toolbox-panel" aria-labelledby="trace-batch-input-title">
    <h2 id="trace-batch-input-title">配置批量分析</h2>
    <div className="toolbox-inputs">
      <div><h3><Files size={17}/> 答题轨迹</h3>
        <p>{total ? '已选 ' + total + ' 条轨迹' : '可以一次选择多个 JSON 文件'}</p>
        <button type="button" className="secondary compact" disabled={busy} onClick={chooseTrajectories}>
          {total ? '添加轨迹' : '选择多个轨迹'}
        </button>
      </div>
      <div><h3><FileSpreadsheet size={17}/> 共用金标工作簿</h3>
        <p>{gold ? gold.name : '为这批轨迹选择一个 XLSX 文件'}</p>
        <button type="button" className="secondary compact" disabled={busy} onClick={chooseGold}>
          {gold ? '更换金标' : '选择金标'}
        </button>
      </div>
    </div>
    {fileErrors.length > 0 && <div className="trace-batch-file-errors" role="alert">
      <strong>{fileErrors.length} 个文件读取失败或未选入</strong>
      <ul>{fileErrors.map(({ name, message }, index) => <li key={index}>{name} · {message}</li>)}</ul>
    </div>}
    {total > 0 && <section className="trace-batch-pairing" aria-labelledby="trace-batch-pair-title">
      <header><h3 id="trace-batch-pair-title">核对轨迹与金标</h3><span className="toolbox-tag">{paired} / {total} 已配对</span></header>
      <p className="toolbox-muted">题号唯一对应时会自动配对。开始前请核对，也可以改选金标行。</p>
      <ul>{trajectories.map(file => {
        const rowId = rowIds[file.id] ?? '';
        const matched = gold?.rows.find(row => row.id === rowId);
        const auto = matched && overrides[file.id] === undefined;
        return <li key={file.id}>
          <div className="trace-batch-filename"><FileJson size={17} aria-hidden="true"/><div><strong>{file.name}</strong>
            <small>{file.count} 个步骤{file.generatedIndices ? ' · 按原顺序编号' : ''}</small></div></div>
          <div className="trace-batch-row-picker">
            <select aria-label={file.name + ' 的金标行'} value={rowId} disabled={busy || !gold} onChange={event => pair(file.id, event.target.value)}>
              <option value="">{gold ? '请选择对应题目' : '请先选择金标工作簿'}</option>
              {gold?.rows.map(row => <option key={row.id} value={row.id}>{goldRowLabel(row)}</option>)}
            </select>
            {matched && <small>{auto ? '题号匹配' : '手动选择'} · {displayText(matched.preview)}</small>}
          </div>
          <button type="button" className="icon" aria-label={'移除 ' + file.name} title="移除轨迹" disabled={busy}
            onClick={() => removeTrajectory(file.id)}><X size={17}/></button>
        </li>;
      })}</ul>
    </section>}
    {children}
    <div className="toolbox-form-footer">
      <p>{total === 1 ? '批量分析至少需要两条轨迹。' :
        total > 0 && paired !== total ? '请先为每条轨迹选定金标行。' : '逐条在后台分析，单题失败后继续处理剩余题目。'}</p>
      <button type="button" className="primary" disabled={busy || !gold || total < 2 || paired !== total} onClick={start}>
        {total ? '开始分析 ' + total + ' 条' : '开始批量分析'} <ArrowRight size={15}/>
      </button>
    </div>
  </section>;
}

export function TraceBatchHistory({ batches, busy, show }: {
  batches?: TraceBatchSummary[]; busy: boolean; show(id: string): void;
}) {
  if (!batches?.length) return null;
  return <section className="toolbox-recent" aria-label="批量运行记录">
    <h2>批量运行记录</h2>
    {batches.map(batch => <article className="toolbox-record" key={batch.id}>
      <span className="toolbox-card-icon"><Files size={18}/></span>
      <div><h3>{batch.count} 条轨迹</h3><p>{dateLabel(batch.createdAt)}</p></div>
      <div className="toolbox-actions">
        <button type="button" className="text-button" disabled={busy} onClick={() => show(batch.id)}>查看批次 <ArrowRight size={14}/></button>
      </div>
    </article>)}
  </section>;
}

export function TraceBatchProgress({ batch, busy, show, stop, resume }: {
  batch: TraceBatchRun;
  busy: boolean;
  show(run: TraceRunSummary): void;
  stop(): void;
  resume(): void;
}) {
  const total = batch.runs.length;
  const completed = batch.runs.filter(run => run.status === 'completed').length;
  const failed = batch.runs.filter(run => run.status === 'failed').length;
  const interrupted = batch.runs.filter(run => run.status === 'interrupted').length;
  const canceled = batch.runs.filter(run => run.status === 'canceled').length;
  const queued = batch.runs.filter(run => run.status === 'queued').length;
  const running = total - completed - failed - interrupted - canceled - queued;
  const finished = completed + failed + canceled;
  return <section className="toolbox-panel trace-batch-progress" aria-labelledby="trace-batch-progress-title">
    <header className="toolbox-run-header">
      <div><h2 id="trace-batch-progress-title">批量分析进度</h2><p>{dateLabel(batch.createdAt)}</p></div>
      <div className="toolbox-actions">
        <span className={'toolbox-tag ' + batch.status}>{batchStatusLabels[batch.status]}</span>
        {batch.status === 'running' && <button type="button" className="secondary compact" disabled={busy} onClick={stop}>停止批次</button>}
        {batch.status === 'interrupted' && <button type="button" className="primary compact" disabled={busy} onClick={resume}>继续批次</button>}
      </div>
    </header>
    <div className="trace-batch-overview">
      <progress max={Math.max(1, total)} value={finished} aria-label="已处理的轨迹"/>
      <p className="toolbox-muted" role="status">已完成 {completed} / {total} 条
        {running > 0 && ' · 运行中 ' + running}{queued > 0 && ' · 排队 ' + queued}{failed > 0 && ' · 失败 ' + failed}
        {interrupted > 0 && ' · 中断 ' + interrupted}
        {canceled > 0 && ' · 已取消 ' + canceled}</p>
    </div>
    {batch.status === 'running' && <p className="trace-batch-hint toolbox-muted">可以返回工具箱，队列会在工作台运行期间继续。</p>}
    {batch.status === 'interrupted' && <p className="trace-batch-hint toolbox-muted">继续批次会保留已完成的结果。</p>}
    <ol className="trace-batch-queue" aria-label="轨迹队列">
      {batch.runs.map((run, index) => {
        const stage = traceStages[run.stage]?.name;
        return <li key={run.id}>
          <span className="trace-step" aria-hidden="true">{index + 1}</span>
          <div className="trace-batch-job">
            <strong>{run.trajectoryFile}</strong>
            <small>{run.source.sheet} · 第 {run.source.row} 行
              {run.status === 'running' && ' · ' + (stage ? stage + ' (' + (run.stage + 1) + '/' + traceStages.length + ')' : '正在整理结果')}</small>
            {run.error && <small className="trace-batch-job-error">{displayText(run.error)}</small>}
            {run.outputError && <small className="trace-batch-job-error">分析完成，自动导出失败。{displayText(run.outputError)}</small>}
            {run.output && <small title={run.output.directory}>已导出到 {run.output.directory}</small>}
          </div>
          <div className="toolbox-actions trace-batch-job-actions">
            <span className={'toolbox-tag ' + run.status}>{traceStatusLabels[run.status]}</span>
            {run.status !== 'queued' && <button type="button" className="text-button" disabled={busy} onClick={() => show(run)}>
              {run.status === 'running' ? '查看进度' : run.status === 'completed' ? '查看结果' : '查看详情'} <ArrowRight size={14}/>
            </button>}
          </div>
        </li>;
      })}
    </ol>
  </section>;
}
