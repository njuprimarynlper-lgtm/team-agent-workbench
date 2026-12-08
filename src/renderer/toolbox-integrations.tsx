import React, { useEffect, useId, useRef, useState } from 'react';
import { FileJson, FolderOpen, History, Plug, Plus, RefreshCw, ScrollText, Settings2 } from 'lucide-react';
import type { AgentSession, WorkbenchAPI } from '../shared/types';
import type { ToolboxCard, ToolboxEntry, ToolboxRun } from '../shared/toolbox';
import { supportsToolboxAgent, toolboxAgentLabels, type ToolboxAgentChoice, type ToolboxAgentRun } from '../shared/toolbox-agent';
import { IntegrationAlert as Alert, IntegrationDialog, formatError } from './toolbox-integration-dialog';
import { ToolboxAgentConfigureDialog, ToolboxAgentHistory, ToolboxAgentRunDialog, ToolboxAgentStartDialog } from './toolbox-agent';

type McpEntry = Extract<ToolboxEntry, { type: 'mcp' }>;
type SkillEntry = Extract<ToolboxEntry, { type: 'skill' }>;
type ImportKind = 'mcp' | 'manifest' | 'skill';
type DiscoveredTool = { name: string; title?: string; description?: string; inputSchema: Record<string, unknown> };
type CatalogDialog = { view: 'import' } | { view: 'entry'; card: ToolboxCard; entry: ToolboxEntry } | { view: 'result'; run: ToolboxRun }
  | { view: 'agent-settings'; card?: ToolboxCard } | { view: 'agent-run'; run: ToolboxAgentRun };

export interface ToolboxSessionProps {
  sessions: AgentSession[];
  selectedSessionId?: string;
  onOpenSession?(session: AgentSession): void;
}

const catalog = (action: string) => 'toolbox.catalog.' + action;
const mcp = (action: string) => 'toolbox.mcp.' + action;
const time = (value: string) => new Date(value).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
const runLabels = { completed: '已完成', failed: '失败', canceled: '已取消', interrupted: '结果未确认', running: '正在运行' };

function ImportDialog({ api, close, save }: { api: WorkbenchAPI; close(): void; save(card: ToolboxCard): void }) {
  const [kind, setKind] = useState<ImportKind>('mcp');
  const [url, setUrl] = useState('');
  const [tools, setTools] = useState<DiscoveredTool[]>();
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState('');
  const descriptions = {
    mcp: '用 Streamable HTTP 地址检测服务，再选择要显示的工具。需要认证的服务可从已配置的会话中使用。',
    skill: '选择包含 SKILL.md 的目录。已在目标会话中配置的 Skill 才能使用。',
    manifest: '选择工具包内的 toolbox.json。独立运行使用包内 Skill，也支持早期的 MCP 与 Skill 清单。',
  };
  const changeKind = (value: ImportKind) => {
    setKind(value); setError(''); setTools(undefined); setSelected([]);
  };
  const perform = async (operation: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(operation); setError('');
    try { await fn(); }
    catch (failure) { setError(formatError(failure, operation)); }
    finally { setBusy(undefined); }
  };
  const discover = () => perform('检测 MCP 服务', async () => {
    setTools(undefined); setSelected([]);
    const found = await api.call<DiscoveredTool[]>(catalog('discover'), { url: url.trim() });
    setTools(found);
    if (found.length === 1) setSelected([found[0].name]);
  });
  const add = () => perform('添加工具', async () => {
    const card = kind === 'mcp'
      ? await api.call<ToolboxCard>(catalog('addMcp'), { url: url.trim(), tools: selected })
      : await api.call<ToolboxCard | null>(catalog('import'), { kind });
    if (card) save(card);
  });
  return <IntegrationDialog title="添加工具" close={close} busy={!!busy}>
    <form onSubmit={event => { event.preventDefault(); if (kind !== 'mcp' || tools) void add(); else void discover(); }}>
      <div className="toolbox-integration-body">
        <label className="toolbox-integration-field"><span>接入方式</span><select aria-label="接入方式" value={kind} disabled={!!busy} onChange={event => changeKind(event.target.value as ImportKind)}>
          <option value="mcp">MCP 服务地址</option>
          <option value="skill">Skill 目录</option>
          <option value="manifest">工具清单（toolbox.json）</option>
        </select></label>
        <p className="toolbox-muted">{descriptions[kind]}</p>
        {kind === 'mcp' && <>
          <div className="toolbox-discover-row">
            <label className="toolbox-integration-field"><span>MCP 服务地址</span><input type="url" disabled={!!busy} required placeholder="https://example.com/mcp" value={url}
              onChange={event => { setUrl(event.target.value); setError(''); setTools(undefined); setSelected([]); }}/></label>
            <button type="button" className="secondary" disabled={!!busy || !url.trim()} onClick={() => void discover()}><RefreshCw size={14}/> {tools ? '重新检测' : '检测'}</button>
          </div>
          {tools && (tools.length ? <fieldset className="toolbox-discovered">
            <legend>选择要显示的工具</legend>
            {tools.map(tool => <label key={tool.name}>
              <input type="checkbox" checked={selected.includes(tool.name)} disabled={!!busy || selected.length >= 32 && !selected.includes(tool.name)} onChange={event => {
                if (event.target.checked) setSelected(current => [...current, tool.name]);
                else setSelected(current => current.filter(name => name !== tool.name));
              }}/>
              <span><strong>{tool.title || tool.name}</strong>{tool.title && tool.title !== tool.name && <code>{tool.name}</code>}
                {tool.description && <small>{tool.description}</small>}</span>
            </label>)}
            {selected.length >= 32 && <p className="toolbox-muted" role="status">每张卡片最多添加 32 个工具。</p>}
          </fieldset> : <p className="toolbox-muted" role="status">此服务未公布可添加的工具。</p>)}
        </>}
        {error && <Alert error={error}/>}
        {busy && <p className="toolbox-muted" role="status">正在{busy}…</p>}
      </div>
      <footer className="toolbox-integration-footer">
        <button type="button" className="secondary" onClick={close} disabled={!!busy}>取消</button>
        {kind === 'mcp' ? <button type="submit" className="primary" disabled={!!busy || !selected.length}>添加所选工具</button> :
          <button type="submit" className="primary" disabled={!!busy}>{kind === 'skill' ? <FolderOpen size={16}/> : <FileJson size={16}/>} {kind === 'skill' ? '选择 Skill 目录' : '选择 toolbox.json'}</button>}
      </footer>
    </form>
  </IntegrationDialog>;
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

type Parameter = { name: string; label: string; description?: string; kind: 'string' | 'number' | 'integer' | 'boolean' | 'json' | 'enum'; choices?: unknown[]; initial: string; required: boolean };

function parameters(schema?: Record<string, unknown>): Parameter[] {
  const required = Array.isArray(schema?.required) ? schema.required : [];
  return Object.entries(asObject(schema?.properties) || {}).map(([name, definition]) => {
    const property = asObject(definition) || {};
    const choices = Array.isArray(property.enum) && property.enum.length > 0 ? property.enum : undefined;
    const p = property.type;
    const kind = choices ? 'enum' : p === 'string' || p === 'number' || p === 'integer' || p === 'boolean' ? p : 'json';
    const value = property.default;
    const index = choices?.findIndex(choice => JSON.stringify(choice) === JSON.stringify(value)) ?? -1;
    const initial = choices ? (index >= 0 ? String(index) : '') : value === undefined ? '' : kind === 'json' ? JSON.stringify(value, null, 2) : String(value);
    return { name, label: typeof property.title === 'string' && property.title ? property.title : name, description: typeof property.description === 'string' ? property.description : undefined,
      kind, choices, initial, required: required.includes(name) };
  });
}

function parseJsonObject(text: string): Record<string, unknown> {
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch { throw new Error('请检查 JSON 格式。'); }
  const result = asObject(parsed);
  if (!result) throw new Error('参数必须是 JSON 对象，例如 {}。');
  return result;
}

function fieldArguments(fields: Parameter[], values: Record<string, string>) {
  const entries: [string, unknown][] = [];
  for (const field of fields) {
    const raw = values[field.name];
    if (raw === '' && !field.required) continue;
    if (raw === '' && field.kind !== 'string') throw new Error(`请填写参数「${field.label}」。`);
    let value: unknown = raw;
    if (field.kind === 'number' || field.kind === 'integer') {
      value = Number(raw);
      if (!Number.isFinite(value) || (field.kind === 'integer' && !Number.isInteger(value))) throw new Error(`参数「${field.label}」需要${field.kind === 'integer' ? '整数' : '数字'}。`);
    } else if (field.kind === 'boolean') value = raw === 'true';
    else if (field.kind === 'enum') value = field.choices?.[Number(raw)];
    else if (field.kind === 'json') {
      try { value = JSON.parse(raw); }
      catch { throw new Error(`参数「${field.label}」不是有效的 JSON。`); }
    }
    entries.push([field.name, value]);
  }
  return Object.fromEntries(entries);
}

function ParameterField({ field, value, write, disabled }: { field: Parameter; value: string; write(value: string): void; disabled: boolean }) {
  const options = field.kind === 'boolean' ? [{ value: 'true', label: '是 (true)' }, { value: 'false', label: '否 (false)' }] :
    field.choices?.map((choice, index) => ({ value: String(index), label: typeof choice === 'string' && choice ? choice : JSON.stringify(choice) }));
  const descriptionId = useId();
  const aria = field.description ? descriptionId : undefined;
  return <label className="toolbox-integration-field">
    <span>{field.label} {field.label !== field.name && <code>{field.name}</code>}{field.required ? '（必填）' : ''}</span>
    {options ? <select value={value} onChange={event => write(event.target.value)} disabled={disabled} required={field.required} aria-describedby={aria}>
      <option value="">{field.required ? '请选择' : '不传递'}</option>
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select> : field.kind === 'json' ? <textarea className="toolbox-json-input" rows={3} value={value} onChange={event => write(event.target.value)} disabled={disabled} required={field.required} placeholder="输入 JSON" aria-describedby={aria}/> :
      <input type={field.kind === 'string' ? 'text' : 'number'} step={field.kind === 'integer' ? '1' : 'any'} value={value} onChange={event => write(event.target.value)} disabled={disabled} required={field.required} aria-describedby={aria}/>}
    {field.description && <small className="toolbox-muted" id={aria}>{field.description}</small>}
  </label>;
}

function RunResult({ run }: { run: ToolboxRun }) {
  const object = asObject(run.result);
  const content = Array.isArray(object?.content) ? object.content : [];
  const text = content.map(item => asObject(item)).filter(item => item?.type === 'text' && typeof item.text === 'string').map(item => item!.text).join('\n\n');
  const json = run.result === undefined ? undefined : JSON.stringify(run.result, null, 2);
  return <section className="toolbox-integration-result" aria-label="运行结果">
    <div className="toolbox-actions"><h3>运行结果</h3><span className={'toolbox-tag ' + (run.status === 'canceled' ? 'interrupted' : run.status)}>{runLabels[run.status]}</span></div>
    {run.error && <Alert error={run.error}/>}
    {text ? <><pre>{text}</pre><details><summary>查看完整 JSON</summary><pre>{json}</pre></details></> :
      json !== undefined ? <pre>{json}</pre> : run.status === 'completed' && <p className="toolbox-muted">此工具未返回内容。</p>}
  </section>;
}

function RunDialog({ api, card, entry, close, historyChanged }: { api: WorkbenchAPI; card: ToolboxCard; entry: McpEntry; close(): void; historyChanged(): void }) {
  const fields = parameters(entry.inputSchema);
  const [mode, setMode] = useState<'fields' | 'json'>(() => !fields.length && (entry.inputSchema?.additionalProperties === true || ['allOf', 'anyOf', 'oneOf'].some(key => key in (entry.inputSchema || {}))) ? 'json' : 'fields');
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map(field => [field.name, field.initial])));
  const [json, setJson] = useState('{}');
  const jsonEdited = useRef(false);
  const [requestId, setRequestId] = useState('');
  const [canceling, setCanceling] = useState(false);
  const [result, setResult] = useState<ToolboxRun>();
  const [error, setError] = useState('');
  const running = useRef(false);
  const run = async () => {
    if (running.current) return;
    setError('');
    let args: Record<string, unknown>;
    try { args = mode === 'fields' ? fieldArguments(fields, values) : parseJsonObject(json); }
    catch (failure) { setError((failure as Error).message); return; }
    const id = crypto.randomUUID();
    running.current = true; setRequestId(id); setResult(undefined);
    try { setResult(await api.call<ToolboxRun>(mcp('run'), { cardId: card.id, entryId: entry.id, requestId: id, args })); }
    catch (failure) { setError(formatError(failure, '运行 MCP 工具')); }
    finally { running.current = false; setRequestId(''); setCanceling(false); historyChanged(); }
  };
  const cancel = async () => {
    if (!requestId || canceling) return;
    setError(''); setCanceling(true);
    try {
      if (!await api.call<boolean>(mcp('cancel'), { requestId })) setCanceling(false);
    } catch (failure) { setError(formatError(failure, '取消 MCP 运行')); setCanceling(false); }
  };
  return <IntegrationDialog title={entry.label} close={close} busy={!!requestId}>
    <form onSubmit={event => { event.preventDefault(); void run(); }}>
      <div className="toolbox-integration-body">
        <p className="toolbox-muted"><code>{entry.tool}</code> · {card.name}</p>
        {entry.description && <p>{entry.description}</p>}
        <div className="toolbox-form-heading">
          <h3>运行参数</h3>
          <button type="button" className="secondary compact" disabled={!!requestId} onClick={() => {
            if (mode === 'fields' && !jsonEdited.current) {
              try { setJson(JSON.stringify(fieldArguments(fields, values), null, 2)); } catch { /* Preserve the prior JSON draft if form input is incomplete. */ }
            }
            setMode(current => current === 'fields' ? 'json' : 'fields'); setError('');
          }}>{mode === 'fields' ? '输入完整 JSON' : '返回表单'}</button>
        </div>
        {mode === 'json' ? <label className="toolbox-integration-field"><span>JSON 参数对象</span><textarea className="toolbox-json-input" rows={7} value={json} onChange={event => { jsonEdited.current = true; setJson(event.target.value); }} disabled={!!requestId}/></label> :
          fields.length ? fields.map(field => <ParameterField key={field.name} field={field} value={values[field.name]} write={value => setValues(current => ({ ...current, [field.name]: value }))} disabled={!!requestId}/>) :
          <p className="toolbox-muted">工具未声明表单参数。需要时可输入 JSON。</p>}
        {error && <Alert error={error}/>}
        {requestId && <p className="toolbox-muted" role="status">{canceling ? '正在取消，等待服务返回…' : '工具正在运行…'}</p>}
        {result && <RunResult run={result}/>}
      </div>
      <footer className="toolbox-integration-footer">
        {requestId ? <button type="button" className="secondary" disabled={canceling} onClick={() => void cancel()}>取消运行</button> : <button type="button" className="secondary" onClick={close}>关闭</button>}
        <button type="submit" className="primary" disabled={!!requestId}>运行工具</button>
      </footer>
    </form>
  </IntegrationDialog>;
}

function SkillDialog({ api, card, entry, sessions, selectedSessionId, onOpenSession, close }: ToolboxSessionProps & {
  api: WorkbenchAPI; card: ToolboxCard; entry: SkillEntry; close(): void;
}) {
  const candidates = sessions.filter((session): session is AgentSession & { provider: ToolboxAgentChoice['provider'] } =>
    supportsToolboxAgent(session.provider) && (!entry.requires.length || session.provider === 'codex')
    && session.purpose === 'work' && !session.closedAt && !session.scheduledRun?.managed);
  const [sessionId, setSessionId] = useState(candidates.find(session => session.id === selectedSessionId)?.id || (candidates.length === 1 ? candidates[0].id : ''));
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const session = candidates.find(item => item.id === sessionId);
  const useSkill = async () => {
    if (busy || sent || !session || !text.trim()) return;
    setBusy(true); setError('');
    try {
      await api.call('toolbox.skill.use', { cardId: card.id, entryId: entry.id, sessionId, text: text.trim() });
      setSent(true);
      if (onOpenSession) { close(); onOpenSession(session); }
    } catch (failure) { setError(formatError(failure, '在会话中使用 Skill')); }
    finally { setBusy(false); }
  };
  return <IntegrationDialog title={entry.label} close={close} busy={busy}>
    <form onSubmit={event => { event.preventDefault(); void useSkill(); }}>
      <div className="toolbox-integration-body">
        <p className="toolbox-muted"><code>{entry.name}</code> · {card.name}</p>
        <p>{entry.description}</p>
        {!!entry.requires.length && <p className="toolbox-muted">会话还须配置：{entry.requires.map(id => card.entries.find(item => item.id === id)?.label || id).join('、')}</p>}
        {candidates.length ? <>
          <label className="toolbox-integration-field"><span>目标工作会话</span><select aria-label="目标工作会话" required value={session ? session.id : ''} disabled={busy || sent} onChange={event => { setSessionId(event.target.value); setError(''); }}>
            <option value="">选择会话</option>
            {candidates.map(item => <option key={item.id} value={item.id}>{item.title} · {toolboxAgentLabels[item.provider]}{item.binding?.project.name ? ' · ' + item.binding.project.name : ''}</option>)}
          </select></label>
          <label className="toolbox-integration-field"><span>发送内容</span><textarea value={text} onChange={event => setText(event.target.value)} required maxLength={16000} rows={4} disabled={busy || sent} placeholder="描述你要在这个会话里完成的任务"/></label>
        </> : <p className="toolbox-muted">没有可选的工作会话。请先打开或创建一个{entry.requires.length ? ' Codex' : ' Codex 或 Claude Code'} 会话。</p>}
        {sent && <p role="status">已发送到会话。</p>}
        {error && <Alert error={error}/>}
      </div>
      <footer className="toolbox-integration-footer">
        <button type="button" className="secondary" disabled={busy} onClick={close}>{sent ? '关闭' : '取消'}</button>
        <button type="submit" className="primary" disabled={busy || sent || !session || !text.trim()}>{busy ? '正在检查会话并发送…' : '发送到会话'}</button>
      </footer>
    </form>
  </IntegrationDialog>;
}

function IntegrationCard({ card, busy, open, refresh, remove, configure }: {
  card: ToolboxCard; busy: boolean; open(entry: ToolboxEntry): void; refresh(): void; remove(): void; configure(): void;
}) {
  return <article className="toolbox-card toolbox-integration-card">
    <header>
      <span className="toolbox-card-icon">{card.entries.some(entry => entry.type === 'mcp') ? <Plug size={20}/> : <ScrollText size={20}/>}</span>
      <div><h2>{card.name}</h2><span className="toolbox-tag" title="工具版本">{card.version}</span></div>
    </header>
    {card.description && <p>{card.description}</p>}
    <ul className="toolbox-integration-entries">{card.entries.map(entry => <li key={entry.id}>
      <div>
        <div className="toolbox-actions"><h3>{entry.label}</h3><span className={'toolbox-tag ' + (entry.error ? 'failed' : 'completed')}>
          {entry.error ? '不可用' : entry.type === 'mcp' ? '已检测' : '已找到 Skill'}
        </span></div>
        <details><summary>{entry.type === 'mcp' ? 'MCP 工具详情' : 'Skill 说明'}</summary>
          <p>{entry.type === 'mcp' ? <><code>{entry.tool}</code> · {entry.url}</> : <code>{entry.name}</code>}</p>
          {entry.description && <p>{entry.description}</p>}
          {entry.type === 'skill' && !!entry.requires.length && <p>依赖：{entry.requires.map(id => card.entries.find(item => item.id === id)?.label || id).join('、')}</p>}
        </details>
        {entry.error && <p className="toolbox-integration-entry-error">{entry.error}</p>}
      </div>
      <button type="button" className="secondary compact" disabled={busy || !!entry.error} onClick={() => open(entry)}>{entry.type === 'mcp' ? '运行' : entry.isolated ? '独立运行' : '在会话中使用'}</button>
    </li>)}</ul>
    <div className="toolbox-card-footer">
      {card.entries.some(entry => entry.type === 'skill' && entry.isolated) && <button type="button" className="text-button" disabled={busy} onClick={configure}><Settings2 size={13}/> 默认 Agent</button>}
      <button type="button" className="text-button" disabled={busy} onClick={refresh}><RefreshCw size={13}/> {busy ? '正在处理…' : '重新检测'}</button>
      <button type="button" className="text-button" disabled={busy} onClick={remove} title="仅移除工具箱中的登记">移除</button>
    </div>
  </article>;
}

function runDetail(run: ToolboxRun): string {
  const started = time(run.startedAt);
  if (!run.finishedAt) return started;
  const duration = Math.max(0, Date.parse(run.finishedAt) - Date.parse(run.startedAt));
  return started + ' · ' + (duration >= 1000 ? `${(duration / 1000).toFixed(1)} 秒` : `${duration} 毫秒`);
}

export function ToolboxIntegrations({ api, children, ...sessions }: React.PropsWithChildren<ToolboxSessionProps & { api: WorkbenchAPI }>) {
  const [cards, setCards] = useState<ToolboxCard[]>();
  const [history, setHistory] = useState<ToolboxRun[]>();
  const [dialog, setDialog] = useState<CatalogDialog>();
  const [cardError, setCardError] = useState('');
  const [historyError, setHistoryError] = useState('');
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const [catalogRevision, reloadCatalog] = useState(0);
  const [historyRevision, reloadHistory] = useState(0);
  const [agentRevision, reloadAgentHistory] = useState(0);
  useEffect(() => {
    let inactive = false;
    setCardError('');
    void api.call<ToolboxCard[]>(catalog('list')).then(items => { if (!inactive) setCards(items); }, failure => {
      if (!inactive) setCardError(formatError(failure, '读取已添加工具'));
    });
    return () => { inactive = true; };
  }, [api, catalogRevision]);
  useEffect(() => {
    let inactive = false;
    let timer: ReturnType<typeof setTimeout>;
    setHistoryError('');
    const load = async () => {
      try {
        const records = await api.call<ToolboxRun[]>(mcp('history'));
        if (inactive) return;
        setHistory(records);
        if (records.some(record => record.status === 'running')) timer = setTimeout(load, 1400);
      } catch (failure) { if (!inactive) setHistoryError(formatError(failure, '读取 MCP 运行记录')); }
    };
    void load();
    return () => { inactive = true; clearTimeout(timer); };
  }, [api, historyRevision]);

  const close = () => setDialog(undefined);
  const putCard = (card: ToolboxCard) => setCards(current => {
    const cards = current || [];
    return cards.some(item => item.id === card.id) ? cards.map(item => item.id === card.id ? card : item) : [...cards, card];
  });
  const changeCard = async (id: string, action: 'refresh' | 'remove') => {
    if (busyId) return;
    setBusyId(id); setError('');
    try {
      if (action === 'refresh') putCard(await api.call<ToolboxCard>(catalog('refresh'), { cardId: id }));
      else if (await api.call<boolean>(catalog('remove'), { cardId: id })) setCards(current => current?.filter(item => item.id !== id));
    } catch (failure) { setError(formatError(failure, action === 'refresh' ? '重新检测工具' : '移除工具')); }
    finally { setBusyId(''); }
  };
  const openResult = (run: ToolboxRun) => setDialog({ view: 'result', run });
  const viewedRun = dialog?.view === 'result' ? history?.find(run => run.id === dialog.run.id) || dialog.run : undefined;
  const openAgentRun = (run: ToolboxAgentRun) => {
    setDialog({ view: 'agent-run', run });
    reloadAgentHistory(value => value + 1);
  };

  return <>
    <header className="toolbox-title"><h1>工具箱</h1><div className="toolbox-actions">
      <button type="button" className="secondary" onClick={() => setDialog({ view: 'agent-settings' })}><Settings2 size={16}/> Agent 设置</button>
      <button type="button" className="primary" onClick={() => setDialog({ view: 'import' })}><Plus size={17}/> 添加工具</button>
    </div></header>
    {error && <Alert error={error}/>}
    {cardError && <div className="toolbox-integration-read-error"><Alert error={cardError}/><button type="button" className="secondary compact" onClick={() => reloadCatalog(value => value + 1)}>重新读取工具</button></div>}
    <section className="toolbox-grid" aria-label="工具列表">
      {children}
      {cards?.map(card => <IntegrationCard key={card.id} card={card} busy={busyId === card.id} open={entry => setDialog({ view: 'entry', card, entry })}
        refresh={() => void changeCard(card.id, 'refresh')} remove={() => void changeCard(card.id, 'remove')} configure={() => setDialog({ view: 'agent-settings', card })}/>)}
    </section>
    <ToolboxAgentHistory api={api} revision={agentRevision} open={openAgentRun} hasPackage={!!cards?.some(card => card.entries.some(entry => entry.type === 'skill' && entry.isolated))}/>
    {!cards && !cardError && <p className="toolbox-integration-loading toolbox-muted" role="status">正在读取已添加工具…</p>}
    <section className="toolbox-recent" aria-label="MCP 运行记录" hidden={!cards?.some(card => card.entries.some(entry => entry.type === 'mcp')) && !history?.length && !historyError}>
      <h2>MCP 运行记录</h2>
      {historyError && <div className="toolbox-integration-read-error"><Alert error={historyError}/><button type="button" className="secondary compact" onClick={() => reloadHistory(value => value + 1)}>重新读取记录</button></div>}
      {history?.map(run => <article className="toolbox-record" key={run.id}>
        <span className="toolbox-card-icon"><History size={17}/></span>
        <div><h3>{run.label}</h3><p>{runDetail(run)}</p></div>
        <div className="toolbox-actions"><span className={'toolbox-tag ' + (run.status === 'canceled' ? 'interrupted' : run.status)}>{runLabels[run.status]}</span>
          <button type="button" className="text-button" onClick={() => openResult(run)}>{run.status === 'running' ? '查看状态' : '查看结果'}</button></div>
      </article>)}
      {history?.length === 0 && <p className="toolbox-muted">还没有 MCP 运行记录</p>}
      {!history && !historyError && <p className="toolbox-muted" role="status">正在读取 MCP 运行记录…</p>}
    </section>
    {dialog?.view === 'import' && <ImportDialog api={api} close={close} save={card => { putCard(card); reloadCatalog(value => value + 1); close(); }}/>}
    {dialog?.view === 'entry' && (dialog.entry.type === 'mcp' ?
      <RunDialog api={api} card={dialog.card} entry={dialog.entry} close={close} historyChanged={() => reloadHistory(value => value + 1)}/> :
      dialog.entry.isolated ? <ToolboxAgentStartDialog api={api} card={dialog.card} entry={dialog.entry} close={close} started={openAgentRun}/> :
        <SkillDialog api={api} card={dialog.card} entry={dialog.entry} close={close} {...sessions}/>)}
    {dialog?.view === 'agent-settings' && <ToolboxAgentConfigureDialog api={api} card={dialog.card} close={close}/>}
    {dialog?.view === 'agent-run' && <ToolboxAgentRunDialog key={dialog.run.id} api={api} initial={dialog.run} close={close} changed={() => reloadAgentHistory(value => value + 1)}/>}
    {viewedRun && <IntegrationDialog title={viewedRun.label} close={close}>
      <div className="toolbox-integration-body"><p className="toolbox-muted">{runDetail(viewedRun)}</p><RunResult run={viewedRun}/></div>
      <footer className="toolbox-integration-footer"><button type="button" className="secondary" onClick={close}>关闭</button></footer>
    </IntegrationDialog>}
  </>;
}
