import React, { useEffect, useRef, useState } from 'react';
import { Copy, History, Paperclip, X } from 'lucide-react';
import type { WorkbenchAPI } from '../shared/types';
import type { ToolboxCard, ToolboxEntry } from '../shared/toolbox';
import { toolboxAgentLabels, type ToolboxAgentChoice, type ToolboxAgentFile, type ToolboxAgentOptions, type ToolboxAgentRun } from '../shared/toolbox-agent';
import { reasoningEffortLabel } from '../shared/reasoning-effort';
import { IntegrationAlert as Alert, IntegrationDialog, formatError } from './toolbox-integration-dialog';

const agent = (action: string) => 'toolbox.agent.' + action;
const attachmentLimit = 8;
const statusLabels: Record<ToolboxAgentRun['status'], string> = {
  running: '正在运行', ready: '可继续追问', completed: '已完成', failed: '失败', canceled: '已取消', interrupted: '已中断',
};
type SkillEntry = Extract<ToolboxEntry, { type: 'skill' }>;
type DialogProps = { api: WorkbenchAPI; close(): void };

function useAgentOptions(api: WorkbenchAPI, cardId?: string) {
  const [options, setOptions] = useState<ToolboxAgentOptions>();
  const [choice, setChoice] = useState<ToolboxAgentChoice>();
  const [error, setError] = useState('');
  const [revision, revise] = useState(0);
  useEffect(() => {
    let disposed = false;
    setError(''); setOptions(undefined); setChoice(undefined);
    void api.call<ToolboxAgentOptions>(agent('options'), { cardId }).then(value => {
      if (disposed) return;
      setOptions(value);
      setChoice(value.card ?? value.defaults);
    }, failure => { if (!disposed) setError(formatError(failure, '读取工具箱 Agent 设置')); });
    return () => { disposed = true; };
  }, [api, cardId, revision]);
  const provider = options?.providers.find(item => item.id === choice?.provider);
  const defaultModel = provider?.models.find(item => item.isDefault);
  const model = choice?.model ? provider?.models.find(item => item.id === choice.model) : defaultModel;
  const efforts = model?.reasoningEfforts || [];
  const valid = !!choice && !!provider && !provider.error && (!choice.model || !!model)
    && (!choice.effort || efforts.some(item => item.id === choice.effort));
  return { options, choice, setChoice, error, provider, defaultModel, model, efforts, valid, retry: () => revise(current => current + 1) };
}

type AgentOptionsState = ReturnType<typeof useAgentOptions>;

function AgentFields({ setup, busy }: { setup: AgentOptionsState; busy: boolean }) {
  const { options, choice, error, retry, setChoice, provider, defaultModel, model, efforts } = setup;
  if (error) return <div className="toolbox-integration-read-error"><Alert error={error}/><button type="button" className="secondary compact" onClick={retry}>重新读取</button></div>;
  if (!options || !choice) return <p className="toolbox-muted" role="status">正在读取 Agent 设置…</p>;
  return <>
    <div className="toolbox-agent-fields">
      <label className="toolbox-integration-field"><span>Agent</span><select aria-label="Agent" value={choice.provider} disabled={busy} onChange={event => {
        const next = options.providers.find(item => item.id === event.target.value);
        if (next) setChoice({ provider: next.id });
      }}>{options.providers.map(item => <option key={item.id} value={item.id} disabled={!!item.error}>{item.label}{item.error ? '（当前不可用）' : ''}</option>)}</select></label>
      <label className="toolbox-integration-field"><span>模型</span><select aria-label="模型" value={choice.model || ''} disabled={busy || !provider || !!provider.error} onChange={event => {
        setChoice({ provider: choice.provider, model: event.target.value || undefined });
      }}>
        <option value="">{defaultModel ? `Agent 默认（${defaultModel.name}）` : 'Agent 默认'}</option>
        {choice.model && !model && <option value={choice.model} disabled>{choice.model}（当前不可用）</option>}
        {provider?.models.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      {(!!efforts.length || choice.effort) && <label className="toolbox-integration-field"><span>思考强度</span><select aria-label="思考强度" value={choice.effort || ''} disabled={busy || !!provider?.error} onChange={event => {
        setChoice({ ...choice, effort: (event.target.value || undefined) as ToolboxAgentChoice['effort'] });
      }}>
        <option value="">{model?.defaultReasoningEffort ? `模型默认（${reasoningEffortLabel(model.defaultReasoningEffort)}）` : '模型默认'}</option>
        {choice.effort && !efforts.some(item => item.id === choice.effort) && <option value={choice.effort} disabled>{reasoningEffortLabel(choice.effort)}（当前不可用）</option>}
        {efforts.map(item => <option key={item.id} value={item.id}>{reasoningEffortLabel(item.id, item.name)}</option>)}
      </select></label>}
    </div>
    {provider?.error && <div className="toolbox-integration-read-error"><Alert error={provider.error}/><button type="button" className="secondary compact" disabled={busy} onClick={retry}>重新检测</button></div>}
    {!provider && <Alert error="当前没有可用于独立运行的 Agent。"/>}
  </>;
}

export function ToolboxAgentConfigureDialog({ api, card, close }: DialogProps & { card?: ToolboxCard }) {
  const setup = useAgentOptions(api, card?.id);
  const active = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (choice: ToolboxAgentChoice | null) => {
    if (active.current) return;
    active.current = true; setBusy(true); setError('');
    try {
      await api.call(agent('configure'), { cardId: card?.id, choice });
      close();
    } catch (failure) { setError(formatError(failure, '保存工具箱 Agent 设置')); }
    finally { active.current = false; setBusy(false); }
  };
  return <IntegrationDialog title={card ? `${card.name}的默认 Agent` : '工具箱 Agent 设置'} close={close} busy={busy}>
    <form onSubmit={event => { event.preventDefault(); if (setup.valid && setup.choice) void save(setup.choice); }}>
      <div className="toolbox-integration-body">
        <p className="toolbox-muted">{card ? '为这张工具卡单独设置 Agent，也可以沿用工具箱默认配置。' : '此设置适用于使用工具箱默认配置的工具。运行时可以临时切换。'}</p>
        <AgentFields setup={setup} busy={busy}/>
        {error && <Alert error={error}/>}
      </div>
      <footer className="toolbox-integration-footer">
        {(!card || setup.options?.card) && <button type="button" className="secondary" disabled={busy || !setup.options} onClick={() => void save(null)}>{card ? '恢复工具箱默认' : '恢复 Agent 默认'}</button>}
        <button type="button" className="secondary" disabled={busy} onClick={close}>取消</button>
        <button type="submit" className="primary" disabled={busy || !setup.valid}>{busy ? '正在保存…' : '保存默认配置'}</button>
      </footer>
    </form>
  </IntegrationDialog>;
}

export function ToolboxAgentStartDialog({ api, card, entry, close, started }: DialogProps & {
  card: ToolboxCard; entry: SkillEntry; started(run: ToolboxAgentRun): void;
}) {
  const setup = useAgentOptions(api, card.id);
  const [text, setText] = useState('');
  const [files, setFiles] = useState<ToolboxAgentFile[]>([]);
  const [busy, setBusy] = useState<'pick' | 'start'>();
  const [error, setError] = useState('');
  const active = useRef(false);
  const perform = async (operation: 'pick' | 'start') => {
    if (active.current) return;
    if (operation === 'start' && (!text.trim() || !setup.valid || !setup.choice)) return;
    active.current = true; setBusy(operation); setError('');
    try {
      if (operation === 'pick') {
        const selected = await api.call<ToolboxAgentFile[]>(agent('pick'), {});
        const next = [...new Map([...files, ...selected].map(file => [file.id, file])).values()];
        setFiles(next.slice(0, attachmentLimit));
        if (next.length > attachmentLimit) setError(`一次最多添加 ${attachmentLimit} 个文件，已保留前 ${attachmentLimit} 个。`);
      } else {
        started(await api.call<ToolboxAgentRun>(agent('start'), { cardId: card.id, entryId: entry.id, text: text.trim(), fileIds: files.map(file => file.id), choice: setup.choice }));
      }
    } catch (failure) { setError(formatError(failure, operation === 'pick' ? '添加参考文件' : '启动工具')); }
    finally { active.current = false; setBusy(undefined); }
  };
  return <IntegrationDialog title={`独立运行 · ${entry.label}`} close={close} busy={!!busy}>
    <form onSubmit={event => { event.preventDefault(); void perform('start'); }}>
      <div className="toolbox-integration-body">
        <p className="toolbox-muted">{card.name} · {entry.description}</p>
        <AgentFields setup={setup} busy={!!busy}/>
        <label className="toolbox-integration-field"><span>本次任务</span><textarea value={text} onChange={event => setText(event.target.value)} required maxLength={16000} rows={4} disabled={!!busy} placeholder="描述本次要完成的任务"/></label>
        <div className="toolbox-actions"><button type="button" className="secondary compact" disabled={!!busy || files.length >= attachmentLimit} onClick={() => void perform('pick')}><Paperclip size={14}/> 选取参考文件</button>
          <span className="toolbox-muted">{files.length} / {attachmentLimit}</span></div>
        {!!files.length && <ul className="toolbox-agent-files" aria-label="本次参考文件">{files.map(file => <li key={file.id}><span>{file.name}</span>
          <button type="button" className="icon" disabled={!!busy} aria-label={`移除 ${file.name}`} onClick={() => setFiles(current => current.filter(item => item.id !== file.id))}><X size={14}/></button></li>)}</ul>}
        <p className="toolbox-muted">本次运行只使用这次输入、参考文件和包内 Skill。</p>
        {error && <Alert error={error}/>}
      </div>
      <footer className="toolbox-integration-footer">
        <button type="button" className="secondary" disabled={!!busy} onClick={close}>取消</button>
        <button type="submit" className="primary" disabled={!!busy || !text.trim() || !setup.valid}>{busy === 'start' ? '正在启动…' : '开始运行'}</button>
      </footer>
    </form>
  </IntegrationDialog>;
}

function RunStatus({ status }: { status: ToolboxAgentRun['status'] }) {
  const tone = status === 'canceled' || status === 'ready' ? 'interrupted' : status;
  return <span className={'toolbox-tag ' + tone}>{statusLabels[status]}</span>;
}

function choiceLabel(choice: ToolboxAgentChoice) {
  return [toolboxAgentLabels[choice.provider], choice.model, reasoningEffortLabel(choice.effort)].filter(Boolean).join(' · ');
}

export function ToolboxAgentRunDialog({ api, initial, close, changed }: DialogProps & { initial: ToolboxAgentRun; changed(): void }) {
  const [run, setRun] = useState(initial);
  const { id } = initial;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [revision, revise] = useState(0);
  const active = useRef(false);
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const record = await api.call<ToolboxAgentRun>(agent('get'), { id });
        if (disposed) return;
        setLoadError('');
        if (!active.current) setRun(record);
        if (record.status === 'running' || active.current) timer = setTimeout(load, 900);
      } catch (failure) { if (!disposed) setLoadError(formatError(failure, '读取运行进度')); }
    };
    void load();
    return () => { disposed = true; clearTimeout(timer); };
  }, [api, id, revision]);
  const act = async (action: 'followup' | 'cancel' | 'finish') => {
    const message = text.trim();
    if (active.current || action === 'followup' && !message) return;
    active.current = true; setBusy(true); setError(''); setCopied(false);
    try {
      const record = await api.call<ToolboxAgentRun>(agent(action), action === 'followup' ? { id, text: message } : { id });
      setRun(record);
      if (action === 'followup') setText('');
      changed(); revise(value => value + 1);
    } catch (failure) {
      setError(formatError(failure, action === 'followup' ? '发送追问' : action === 'cancel' ? '取消运行' : '结束运行'));
      revise(value => value + 1);
    } finally { active.current = false; setBusy(false); }
  };
  const answer = run.messages.findLast(message => message.role === 'assistant')?.text;
  const copy = async () => {
    if (!answer) return;
    setError('');
    try { await api.call('copy', answer); setCopied(true); }
    catch (failure) { setError(formatError(failure, '复制运行结果')); }
  };
  return <IntegrationDialog title={run.label} close={close} busy={busy}>
    <form onSubmit={event => { event.preventDefault(); if (run.status === 'ready') void act('followup'); }}>
      <div className="toolbox-integration-body">
        <div className="toolbox-actions"><RunStatus status={run.status}/><span className="toolbox-muted">{choiceLabel(run.choice)}</span></div>
        {!!run.files.length && <p className="toolbox-muted">参考文件 · {run.files.map(file => file.name).join('、')}</p>}
        {loadError && <div className="toolbox-integration-read-error"><Alert error={loadError}/><button type="button" className="secondary compact" disabled={busy} onClick={() => revise(value => value + 1)}>刷新进度</button></div>}
        {run.error && <Alert error={run.error}/>}
        {error && <Alert error={error}/>}
        {!!run.messages.length && <ol className="toolbox-agent-messages" aria-label="运行对话">{run.messages.map((message, index) => <li key={index} data-role={message.role}>
          <h3>{message.role === 'user' ? '任务输入' : 'Agent 回复'}</h3><div className="toolbox-agent-text">{message.text}</div></li>)}</ol>}
        {run.status === 'running' && <div className="toolbox-agent-progress" aria-label="运行进度">
          {run.progress ? <div className="toolbox-agent-text">{run.progress}</div> : <p className="toolbox-muted" role="status">Agent 正在处理本次任务…</p>}</div>}
        {run.status === 'ready' && <label className="toolbox-integration-field"><span>追问</span><textarea value={text} disabled={busy} maxLength={16000} rows={3} onChange={event => setText(event.target.value)} placeholder="继续这个运行中的任务"/></label>}
        {copied && <p className="toolbox-muted" role="status">已复制最新回复。</p>}
      </div>
      <footer className="toolbox-integration-footer">
        {answer && <button type="button" className="secondary" disabled={busy} onClick={() => void copy()}><Copy size={14}/> 复制最新回复</button>}
        <button type="button" className="secondary" disabled={busy} onClick={close}>{run.status === 'running' ? '后台运行' : '关闭'}</button>
        {run.status === 'running' && <button type="button" className="secondary" disabled={busy} onClick={() => void act('cancel')}>取消运行</button>}
        {run.status === 'ready' && <><button type="button" className="secondary" disabled={busy} onClick={() => void act('finish')}>结束运行</button><button type="submit" className="primary" disabled={busy || !text.trim()}>发送追问</button></>}
      </footer>
    </form>
  </IntegrationDialog>;
}

export function ToolboxAgentHistory({ api, revision, hasPackage, open }: { api: WorkbenchAPI; revision: number; hasPackage: boolean; open(run: ToolboxAgentRun): void }) {
  const [runs, setRuns] = useState<ToolboxAgentRun[]>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    setError('');
    const load = async () => {
      try {
        const records = await api.call<ToolboxAgentRun[]>(agent('list'), {});
        if (disposed) return;
        setRuns(records);
        if (records.some(record => record.status === 'running')) timer = setTimeout(load, 1500);
      } catch (failure) { if (!disposed) setError(formatError(failure, '读取独立运行记录')); }
    };
    void load();
    return () => { disposed = true; clearTimeout(timer); };
  }, [api, revision, retry]);
  if (!hasPackage && !runs?.length) return null;
  return <section className="toolbox-recent" aria-label="独立运行记录">
    <h2>独立运行记录</h2>
    {error && <div className="toolbox-integration-read-error"><Alert error={error}/><button type="button" className="secondary compact" onClick={() => setRetry(value => value + 1)}>重新读取</button></div>}
    {runs?.map(run => <article className="toolbox-record" key={run.id}>
      <span className="toolbox-card-icon"><History size={17}/></span>
      <div><h3>{run.label}</h3><p>{choiceLabel(run.choice)} · {new Date(run.startedAt).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })}</p></div>
      <div className="toolbox-actions"><RunStatus status={run.status}/><button type="button" className="text-button" onClick={() => open(run)}>{run.status === 'running' ? '查看进度' : run.status === 'ready' ? '查看或追问' : '查看结果'}</button></div>
    </article>)}
    {runs?.length === 0 && <p className="toolbox-muted">还没有独立运行记录</p>}
    {!runs && !error && <p className="toolbox-muted" role="status">正在读取独立运行记录…</p>}
  </section>;
}
