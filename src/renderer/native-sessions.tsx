import { contextualError } from './contextual-error';
import { ErrorLogLink } from './error-notice';
import { uiErrorMessage } from '../shared/user-failure';
import { cursorSharedSessionUnavailable } from '../shared/cursor-session-consistency';
import React, { useEffect, useRef, useState } from 'react';
import type { AgentSession } from '../shared/types';
import { canImportNativeSession, canRebindNativeSession, nativeSelectionKey, type NativeSessionCatalog, type NativeSessionEntry } from '../shared/native-sessions';

const providerLabel = (provider: 'codex' | 'cursor') => provider === 'codex' ? 'Codex' : 'Cursor';

export function orderedNativeSessions(catalog: NativeSessionCatalog) {
  const groups = [...catalog.groups].sort((left, right) => left.position - right.position || left.name.localeCompare(right.name, 'zh-CN'));
  const byGroup = new Map<string, NativeSessionEntry[]>();
  const ungrouped: NativeSessionEntry[] = [];
  for (const session of catalog.sessions) {
    if (!session.groupId || !groups.some(group => group.id === session.groupId)) { ungrouped.push(session); continue; }
    const list = byGroup.get(session.groupId) || []; list.push(session); byGroup.set(session.groupId, list);
  }
  const sortSessions = (items: NativeSessionEntry[]) => [...items].sort((left, right) => right.updatedAt - left.updatedAt || left.name.localeCompare(right.name, 'zh-CN'));
  return { groups: groups.filter(group => byGroup.has(group.id) || group.hostId && group.kind === 'project'), grouped: byGroup, ungrouped: sortSessions(ungrouped), sortSessions };
}

export function firstSelectableNativeSession(catalog: NativeSessionCatalog) {
  const ordered = orderedNativeSessions(catalog);
  const visible = [...ordered.groups.flatMap(group => ordered.sortSessions(ordered.grouped.get(group.id) || [])), ...ordered.ungrouped];
  return visible.find(canImportNativeSession);
}

export function nativeSessionsInGroup(catalog: NativeSessionCatalog, groupId = '') {
  const known = new Set(catalog.groups.map(group => group.id));
  return catalog.sessions.filter(session => !groupId || (groupId === '__ungrouped__' ? !session.groupId || !known.has(session.groupId) : session.groupId === groupId));
}

export function nextNativeSelection(selected: string[], nativeId: string, available: boolean) {
  if (!available) return selected;
  return selected.includes(nativeId) ? selected.filter(id => id !== nativeId) : [...selected, nativeId];
}

export function nextNativeGroupSelection(selected: string[], nativeIds: string[]) {
  const available = [...new Set(nativeIds)];
  if (!available.length) return selected;
  const all = available.every(id => selected.includes(id));
  return all ? selected.filter(id => !available.includes(id)) : [...new Set([...selected, ...available])];
}

export function NativeSessionBrowser({ catalog, selectedIds, onChange, groupId = '', busy = false, allowRebind = false }: { catalog: NativeSessionCatalog; selectedIds: string[]; onChange: (ids: string[]) => void; groupId?: string; busy?: boolean; allowRebind?: boolean }) {
  const visibleGroups = groupId ? catalog.groups.filter(group => group.id === groupId) : catalog.groups;
  const { groups, grouped, ungrouped, sortSessions } = orderedNativeSessions({ ...catalog, groups: visibleGroups, sessions: nativeSessionsInGroup(catalog, groupId) });
  const chosen = (id: string) => selectedIds.includes(id);
  const rebindIds = new Set(allowRebind ? catalog.sessions.filter(canRebindNativeSession).map(nativeSelectionKey) : []);
  const imports = selectedIds.filter(id => !rebindIds.has(id));
  const row = (session: NativeSessionEntry) => {
    const when = session.updatedAt ? new Date(session.updatedAt).toLocaleString('zh-CN') : '时间未知';
    const key = nativeSelectionKey(session), rebind = rebindIds.has(key);
    const detail = session.unavailable || (rebind && session.rebind?.failed ? '上次同步失败' : session.linkedSessionId ? '已在工作台' : '可导入');
    const available = rebind || canImportNativeSession(session), selected = available && chosen(key);
    const choose = () => onChange(rebind ? selected ? [] : [key] : nextNativeSelection(imports, key, available));
    return <button type="button" key={key} className={'native-session-row' + (selected ? ' selected' : '') + (session.linkedSessionId ? ' linked' : '')} role="checkbox" aria-checked={selected} disabled={busy || !available} title={available ? session.cwd : detail} onClick={choose}><span className="native-session-check" aria-hidden="true">{selected ? '✓' : ''}</span><span className="native-session-copy"><b>{session.name}</b><small>{detail} · {when}</small></span>{rebind && <span className={'native-rebind-tag' + (session.rebind?.failed ? ' failed' : '')}>可重新同步</span>}</button>;
  };
  const heading = (name: string, items: NativeSessionEntry[]) => {
    const ids = items.filter(canImportNativeSession).map(nativeSelectionKey);
    const all = ids.length > 0 && ids.every(chosen);
    return <h3><button type="button" className="native-session-group-toggle" disabled={busy || !ids.length} aria-pressed={all} onClick={() => onChange(nextNativeGroupSelection(imports, ids))}>{all ? '取消本组' : '全选本组'}</button><span title={name}>{name}</span><small>{items.length} 条</small></h3>;
  };
  return <div className="native-session-list" aria-label={providerLabel(catalog.provider) + ' 会话'}>{groups.map(group => { const items = sortSessions(grouped.get(group.id) || []); return <section key={group.id} className="native-session-group">{heading(group.name, items)}{group.hostName && <p className="muted small">远程主机：{group.hostName}</p>}{group.error ? <p className="inline-error" role="status">{group.error}</p> : group.hostId && !items.length ? <p className="muted">此远程项目暂无会话。</p> : null}{items.map(row)}</section>; })}{ungrouped.map(row)}</div>;
}

export function NativeSessionPicker({ provider, projectId, projectName, preferredNativeId, cursorDesktopBeta = false, directory = '', close, linked }: { cursorDesktopBeta?: boolean; directory?: string; provider: 'codex' | 'cursor'; projectId: string; projectName?: string; preferredNativeId?: string; close: () => void; linked: (sessions: AgentSession[]) => void }) {
  const [catalog, setCatalog] = useState<NativeSessionCatalog>();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [groupId, setGroupId] = useState('');
  const [nativeDesktop,setNativeDesktop] = useState(provider==='cursor'&&cursorDesktopBeta);
  const [confirming, setConfirming] = useState(false);
  const inFlight = useRef(false), backButton = useRef<HTMLButtonElement>(null);
  const allowRebind = provider === 'codex';
  const canRebind = (entry: NativeSessionEntry) => allowRebind && canRebindNativeSession(entry);
  const load = async (preferred?: string) => {
    setLoading(true); setError('');
    try {
      const value = await window.workbench.call<NativeSessionCatalog>(nativeDesktop?'session.cursorDesktop.list':'session.native.list', nativeDesktop?{cwd:directory,launch:false}:{ provider, projectId });
      if (value.provider !== provider) throw new Error(provider === 'codex' ? '读到的不是 Codex 会话' : '读到的不是 Cursor 会话');
      setCatalog(value);
      const focused = preferred && value.sessions.find(entry => nativeSelectionKey(entry) === preferred.toLowerCase() && canRebind(entry));
      setSelectedIds(current => focused ? [nativeSelectionKey(focused)] : current.filter(id => value.sessions.some(session => nativeSelectionKey(session) === id && (canImportNativeSession(session) || canRebind(session)))));
      setGroupId(current => focused ? focused.groupId || '' : current === '__ungrouped__' || value.groups.some(group => group.id === current) ? current : '');
    } catch (loadError) { const message = contextualError(loadError, { domain: 'desktop', operation: '读取原生会话列表', provider }, { FILE_ACCESS_DENIED: 'Windows 不允许读取本机的会话记录，列表没有打开。点“查看日志”，把记录文件的访问权限问题交给管理员检查，再点下方“刷新”。', UNCLASSIFIED_FAILURE: '这次没读到本机会话列表。点下方“刷新”重新读取。' }); setCatalog(undefined); setError(nativeDesktop ? message.replace('点击“在 Cursor 桌面版中打开”重新连接', '点击上方“打开 Cursor 桌面版并读取会话”建立连接') : message); }
    finally { setLoading(false); }
  };
  useEffect(() => { setConfirming(false); setSelectedIds([]); void load(preferredNativeId); }, [provider,nativeDesktop,directory,projectId,preferredNativeId]);
  useEffect(() => { if (confirming) backButton.current?.focus(); }, [confirming]);
  const selectable = catalog ? nativeSessionsInGroup(catalog, groupId).filter(canImportNativeSession) : [];
  const selected = (catalog?.sessions || []).filter(session => selectedIds.includes(nativeSelectionKey(session)));
  const rebind = selected.find(canRebind);
  const chosen = selected.filter(canImportNativeSession).sort((left, right) => right.updatedAt - left.updatedAt || left.name.localeCompare(right.name, 'zh-CN'));
  const allSelected = selectable.length > 0 && selectable.every(session => selectedIds.includes(nativeSelectionKey(session)));
  const title = confirming ? '确认重新同步 Codex 会话' : provider === 'codex' ? '接入 Codex 会话' : nativeDesktop ? '接入 Cursor 桌面版会话' : '接入 Cursor CLI 会话';
  const explanation = provider === 'codex' ? '按 Codex 项目查看。新会话可以勾选多条，一次导入。标有“可重新同步”的会话可逐条重新接入。' : nativeDesktop ? '关联 Cursor 桌面版普通 IDE 当前显示的会话，两端共用原生上下文。切换后，可用“在 Cursor 桌面版中打开”回到已打开的标签页。模型、模式和权限双向同步；工具及授权在 Cursor 桌面版中处理。' : '导入已有 Cursor CLI 会话。CLI 会话与桌面版中的聊天独立。';
  const groups = catalog ? orderedNativeSessions(catalog).groups : [];
  const groupButton = (id: string, name: string, count: number, hostName?: string) => <button type="button" key={id} aria-pressed={groupId === id} className={groupId === id ? 'selected' : ''} disabled={busy} onClick={() => setGroupId(id)}><span title={hostName ? name + ' · ' + hostName : name}>{name}{hostName && <small className="native-project-host">{hostName}</small>}</span><small>{count}</small></button>;
  const errorNotice = error && <div className="inline-error" role="alert">{error} <ErrorLogLink message={error}/></div>;
  const applyRebind = async () => {
    if (!rebind?.linkedSessionId || inFlight.current) return;
    inFlight.current = true; setBusy(true); setError('');
    try {
      const next = await window.workbench.call<AgentSession>('session.native.rebindCodex', { id: rebind.linkedSessionId, nativeId: rebind.nativeId, projectId });
      linked([next]);
    } catch (failure) {
      setError(uiErrorMessage(failure, { domain: 'desktop', operation: '重新同步 Codex 会话' }));
    } finally { inFlight.current = false; setBusy(false); }
  };
  return <div className="modal-backdrop"><section className="modal wide native-session-modal" role="dialog" aria-modal="true" aria-labelledby="native-session-title"><header><h2 id="native-session-title">{title}</h2><button className="icon" aria-label="关闭窗口" disabled={busy} onClick={close}>×</button></header>
    {confirming && rebind ? <><div className="modal-body native-rebind-review">
      <div className="native-rebind-source"><span className="provider-icon codex">G</span><div><strong>{rebind.name}</strong><small>原 Codex 会话{projectName ? ' · 接入到「' + projectName + '」' : ''}</small></div></div>
      <div className="native-rebind-warning"><strong>新连接成功后，旧关联会自动断开</strong><p>「{rebind.rebind?.title}」的对话和输入草稿会保留。若连接失败，旧关联保持原状，可再次尝试。</p></div>
      {errorNotice}{busy && <p className="muted small" role="status">正在验证原 Codex 会话的连接…</p>}
    </div><footer><button ref={backButton} className="secondary" disabled={busy} onClick={() => { setConfirming(false); setError(''); }}>返回选择</button><button className="primary" disabled={busy} onClick={() => void applyRebind()}>{busy ? '正在重新同步…' : '确认重新同步'}</button></footer></> : <>
    <div className="modal-body">{provider === 'cursor' && cursorDesktopBeta && <div className="row"><button className={nativeDesktop?'primary':'secondary'} disabled={busy||loading} onClick={()=>setNativeDesktop(true)}>桌面版会话 · Beta</button><button className={!nativeDesktop?'primary':'secondary'} disabled={busy || loading} onClick={()=>setNativeDesktop(false)}>CLI 会话</button></div>}<p className="agent-notes-explanation">{explanation}</p>{nativeDesktop&&<button className="secondary" disabled={busy||loading||!directory} onClick={()=>void(async()=>{setLoading(true);setError('');try{await window.workbench.call('session.cursorDesktop.list',{cwd:directory,launch:true});await load();}catch(e:any){setError(uiErrorMessage(e, { domain: 'desktop' }));}finally{setLoading(false);}})()}>打开 Cursor 桌面版并读取会话</button>}{errorNotice}
      {loading ? <p className="muted">正在读取会话…</p> : catalog && !catalog.sessions.length && !catalog.groups.some(group => group.hostId) ? <p className="muted">{nativeDesktop ? '请在 Cursor 桌面版普通 IDE 中打开要关联的聊天，再点击“刷新”。' : `没有读到${providerLabel(provider)}会话。`}</p> : catalog && <div className="native-session-layout">
        <nav className="native-project-nav" aria-label={provider === 'codex' ? 'Codex 项目' : 'Cursor 工作目录'}>
          {groupButton('', '全部会话', catalog.sessions.length)}
          {groups.map(group => groupButton(group.id, group.name, nativeSessionsInGroup(catalog, group.id).length, group.hostName))}
          {nativeSessionsInGroup(catalog, '__ungrouped__').length > 0 && groupButton('__ungrouped__', '其他会话', nativeSessionsInGroup(catalog, '__ungrouped__').length)}
        </nav><div className="native-session-main"><div className="native-session-toolbar"><button type="button" className="text-button" disabled={busy || !selectable.length} onClick={() => setSelectedIds(nextNativeGroupSelection(rebind ? [] : selectedIds, selectable.map(nativeSelectionKey)))}>{allSelected ? '取消当前列表选择' : '全选当前列表'}</button><span className="muted small">已选 {rebind ? 1 : chosen.length} 条</span></div>
          <NativeSessionBrowser catalog={catalog} selectedIds={selectedIds} onChange={setSelectedIds} groupId={groupId} busy={busy} allowRebind={allowRebind}/>
        </div>
      </div>}
    </div><footer><button className="secondary" disabled={busy} onClick={close}>取消</button><button className="secondary" disabled={loading || busy} onClick={() => void load()}>刷新</button>{rebind ? <button className="primary" disabled={busy || loading} onClick={() => { setError(''); setConfirming(true); }}>重新同步</button> : <button className="primary" disabled={!chosen.length || busy || loading} onClick={() => void (async () => {
      if (!chosen.length) return; setBusy(true); setError('');
      try { linked(await window.workbench.call<AgentSession[]>(nativeDesktop?'session.cursorDesktop.linkMany':'session.native.linkMany', { provider, ...(chosen.some(session => session.hostId) ? { selections: chosen.map(({ nativeId, hostId }) => ({ nativeId, hostId })) } : { nativeIds: chosen.map(session => session.nativeId) }), projectId })); }
      catch (linkError: any) { await load(); setError(uiErrorMessage(linkError, { domain: 'desktop' })); }
      finally { setBusy(false); }
    })()}>{busy ? '正在导入…' : chosen.length ? '导入 ' + chosen.length + ' 条' : '导入所选'}</button>}</footer></>}
  </section></div>;
}
