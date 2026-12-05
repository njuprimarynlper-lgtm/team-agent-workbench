import { ErrorLogLink } from './error-notice';
import { uiErrorMessage } from '../shared/user-failure';
import { usePopupDismiss } from './popup-dismiss';
import React, { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, LoaderCircle, X } from 'lucide-react';
import type { AgentSession, WorkbenchAPI } from '../shared/types';
import { cursorSharedSessionUnavailable, isCursorFileSession } from '../shared/cursor-session-consistency';
import { NativeDesktopControls } from './native-desktop-controls';
import { ComposerReferenceTabs, type ComposerReferenceControls } from './composer-reference-tabs';
import { codexSyncNotice } from '../shared/codex-sync';
import type { UserFailure } from '../shared/user-failure';

function syncPresentation(session: AgentSession) {
  let tone = 'independent', label = '非同步会话', detail = '当前仅在工作台继续对话。';
  const linked = session.codexDesktop || session.codexRemote || isCursorFileSession(session);
  const desktop = session.provider === 'cursor' ? 'Cursor 桌面版' : 'Codex 桌面版';
  if (session.cursorNative && !isCursorFileSession(session)) {
    label = '仅查看'; detail = cursorSharedSessionUnavailable;
  } else if (linked || session.codexSyncRequest || session.provider === 'codex' && session.desktopSyncState === 'connecting') {
    tone = 'waiting';
    if (session.codexSyncRequest && !session.codexDesktop) {
      label = session.codexSyncRequest.error ? `${desktop}同步待处理` : `${desktop}同步待连接`;
      detail = session.codexSyncRequest.error || '已安排同步，可继续工作。退出 Codex 桌面版后，在当前回复结束时接入；需要时由你打开 Codex 桌面版。';
    } else if (session.desktopSyncState === 'disconnected') {
      label = session.codexRemote ? '远程会话已断开' : `${desktop}同步已断开`; detail = session.codexRemote ? '远程会话连接已断开，可点击“连接远程会话”重新连接。' : `${desktop}连接已断开，可点击“恢复同步”重新连接。`;
    } else if (session.desktopSyncState === 'connecting') {
      label = session.codexRemote ? '远程会话连接中' : `${desktop}连接中`; detail = session.codexRemote ? '正在连接远程会话。' : `正在连接 ${desktop}，尚未确认同步完成。`;
    } else if (session.desktopSyncPending) {
      label = session.codexRemote ? '远程会话记录补齐中' : `${desktop}记录补齐中`; detail = session.codexRemote ? '已连接远程会话，正在补齐完整对话记录。' : `已连接 ${desktop}，正在补齐完整对话记录。`;
    } else if (session.desktopSyncState === 'connected') {
      tone = 'connected'; label = session.codexRemote ? '远程会话已连接' : `与 ${desktop}同步`;
      detail = session.codexRemote ? `已连接远程会话：${session.codexRemote.hostName}。` : `当前与 ${desktop}的会话同步。`;
    } else {
      label = `${desktop}同步待连接`; detail = `已开启与 ${desktop} 同步，尚未建立连接。`;
    }
  }
  return { tone, label, detail };
}

/** The ring reflects confirmed runtime state; the switch only changes the preference. */
export function SessionSyncFrame({ session, api, changed, locked = false, references, beforeCreate, children }: {
  session: AgentSession; api: WorkbenchAPI; changed: () => Promise<unknown>; locked?: boolean; references?: ComposerReferenceControls; beforeCreate?: () => Promise<unknown>; children: React.ReactNode;
}) {
  const localCodex = session.provider === 'codex' && !session.codexRemote;
  const issue = localCodex && !(session.desktopSyncState === 'connected' && !session.desktopSyncPending && !session.desktopSyncError) ? session.codexSyncIssue : undefined;
  const notice = issue && codexSyncNotice(issue);
  const enabled = !!(session.codexDesktop || session.codexSyncRequest);
  const detached = localCodex && !enabled ? session.codexReboundTo : undefined;
  const canReselect = localCodex && !!session.nativeId && (!session.codexReboundTo || !!session.codexDesktop && session.nativeId.toLowerCase() !== session.codexReboundTo.nativeId) && session.networkRoute !== 'management'
    && !!(issue || session.desktopSyncState === 'disconnected' || session.desktopSyncError || session.codexSyncRequest?.error);
  const [open, setOpen] = useState(!!issue || canReselect), [busy, setBusy] = useState(false), [creating, setCreating] = useState(false), [error, setError] = useState('');
  const trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null), pending = useRef(false);
  const panelId = useId(), noteId = useId();
  usePopupDismiss(open && !issue && !canReselect, panel, reason => { setOpen(false); if (reason === 'escape') trigger.current?.focus(); }, { inside: () => [trigger.current] });
  useEffect(() => { if (issue || canReselect) { setOpen(true); setError(''); } }, [session.id, issue?.at, canReselect]);
  if (session.closedAt || session.purpose !== 'work') return <>{children}</>;
  const presentation = syncPresentation(session);
  const { detail } = presentation;
  const tone = notice || canReselect ? 'waiting' : presentation.tone;
  const label = creating ? '正在新建…' : notice?.label || (detached ? '已断开同步' : canReselect ? '同步未完成' : presentation.label);
  const active = locked || !!references?.detaching || ['starting', 'running', 'approval'].includes(session.status);
  const connecting = session.desktopSyncState === 'connecting';
  const unavailable = !enabled && session.networkRoute === 'management';
  const disabled = busy || active || connecting || unavailable;
  const note = busy ? '正在更新同步设置…' : detached ? '原同步已断开，已有对话和草稿保留在此会话中。' : active && localCodex ? '当前操作结束后可更改同步。'
    : connecting ? detail : localCodex && unavailable ? '当前使用管理端访问，暂不支持与 Codex 桌面版同步。'
    : localCodex && session.codexDesktop ? `${detail} 关闭后两端各自继续，已有记录保留。`
    : localCodex && !enabled ? '开启后可在工作台与 Codex 桌面版继续同一条对话。' : detail;
  const perform = async (work: () => Promise<unknown>) => {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError('');
    let applied = false;
    try { await work(); applied = true; await changed(); }
    catch (reason) { setOpen(true); setError(applied ? '操作已经完成，这里还没显示最新连接情况。请重新查看会话状态，无需重复创建或切换开关。' : uiErrorMessage(reason, { domain: 'desktop', operation: '更新桌面同步' })); if (!applied) await changed().catch(() => {}); }
    finally { pending.current = false; setBusy(false); }
  };
  const toggle = () => {
    if (disabled) return;
    const action = session.codexDesktop ? 'session.codexDesktop.disable' : session.codexSyncRequest ? 'session.codexDesktop.cancel' : 'session.codexDesktop.sync';
    void perform(() => api.call(action, { id: session.id }));
  };
  const create = () => {
    if (disabled || pending.current) return;
    setCreating(true);
    void perform(async () => {
      await beforeCreate?.();
      const next = await api.call<AgentSession>('session.codexDesktop.createSync', { id: session.id });
      if (next.desktopSyncState !== 'connected' || next.desktopSyncPending || !next.nativeId) throw new Error('新同步会话尚未确认连接，请先检查已有会话状态，不要重复创建');
      window.dispatchEvent(new CustomEvent('workbench:codex-sync-created', { detail: { sourceId: session.id, session: next } }));
    }).finally(() => setCreating(false));
  };
  const retry = () => void perform(() => api.call(issue?.reason === 'pending' ? 'session.codexDesktop.check' : session.codexDesktop ? 'session.desktopSync.restore' : 'session.codexDesktop.sync', { id: session.id }));
  const reselect = () => window.dispatchEvent(new CustomEvent('workbench:codex-sync-reselect', { detail: session.id }));
  const openRelated = (id: string) => window.dispatchEvent(new CustomEvent('workbench:codex-sync-open-related', { detail: id }));
  return <div className="session-sync-frame" data-state={tone} aria-label="输入框同步状态">
    <div className="session-composer-tabs">
    <button ref={trigger} type="button" className="session-sync-tab composer-edge-tab" aria-expanded={open} aria-controls={panelId} aria-label={`${label}，${localCodex ? '调整与 Codex 桌面版的同步' : '查看同步状态'}`} title={detail} onClick={() => setOpen(value => !value)}>
      <span className="session-sync-dot" aria-hidden="true"/><span aria-live="polite">{label}</span><ChevronDown size={12} aria-hidden="true"/>
    </button>
    {references && <ComposerReferenceTabs session={session} api={api} controls={references} locked={locked || busy || connecting} removalLocked={locked || session.status === 'starting' || busy || connecting} syncOpen={open} onOpen={() => setOpen(false)}/>}
    </div>
    <div ref={panel} id={panelId} className={'session-sync-options' + (notice || canReselect ? ' session-sync-recovery' : '')} role="region" aria-label="桌面同步设置" hidden={!open}>
      {localCodex && <div className="session-sync-switch-row"><span>与 Codex 桌面版同步</span><button type="button" className="session-sync-toggle" role="switch" aria-label="与 Codex 桌面版同步" aria-checked={enabled} aria-describedby={noteId} disabled={disabled} onClick={toggle}><span aria-hidden="true"/></button>{notice && <button type="button" className="icon compact" aria-label="收起同步面板" disabled={busy} onClick={() => setOpen(false)}><X size={15}/></button>}</div>}
      {notice ? <div className="session-sync-notice">
        <AlertTriangle size={17} aria-hidden="true"/>
        <div><strong>{notice.title}</strong><p id={noteId} className="session-sync-note" role="status">{notice.message}</p>
          {notice.canCreate && <p className="session-sync-new-context">可以创建一条新的同步会话。沿用当前项目、项目路径、模型和思考强度，从空白上下文开始。原对话和输入草稿保留。</p>}
          {issue?.reason === 'environment' && session.desktopSyncError && <p className="session-sync-note">{session.desktopSyncError}</p>}
          {busy && <p className="session-sync-progress" role="status"><LoaderCircle size={14} aria-hidden="true"/>{creating ? '正在创建并验证连接…' : '正在核实原会话的同步状态…'}</p>}
          <div className="session-sync-actions">
            {canReselect && <button type="button" className="primary compact" disabled={disabled} onClick={reselect}>重新选择 Codex 会话</button>}
            <button type="button" className={(canReselect ? 'secondary' : 'primary') + ' compact'} disabled={disabled} onClick={notice.canCreate ? create : issue?.reason === 'login' ? () => window.dispatchEvent(new CustomEvent('workbench:session-network', { detail: session.id })) : retry}>{creating ? '正在新建…' : notice.action}</button>
            <button type="button" className="secondary compact" disabled={busy} onClick={() => setOpen(false)}>保留当前会话</button>
            <ErrorLogLink failure={(session as AgentSession & { desktopSyncErrorFailure?: UserFailure }).desktopSyncErrorFailure} message={session.desktopSyncError}/>
          </div>
        </div>
      </div> : <p id={noteId} className="session-sync-note" role="status">{note}</p>}
      {error && <p className="session-sync-error" role="alert">{error} <ErrorLogLink message={error}/></p>}
      {open && !notice && <div className="session-sync-actions">{canReselect && <button type="button" className="primary compact" disabled={disabled} onClick={reselect}>重新选择 Codex 会话</button>}<NativeDesktopControls session={session} run={perform} showStatus={false}/></div>}
    </div>
    {session.codexSyncSourceId && session.desktopSyncState === 'connected' && !session.desktopSyncPending && <p className="session-sync-created" role="status">新同步会话已连接。原对话和输入草稿保留在原会话中。</p>}
    {session.codexReboundFromId && !session.codexReboundTo && session.desktopSyncState === 'connected' && !session.desktopSyncPending && <div className="session-sync-created" role="status">已与原 Codex 会话同步。旧关联已断开，原对话和草稿已保留。 <button className="text-button compact" type="button" onClick={() => openRelated(session.codexReboundFromId!)}>查看旧会话</button></div>}
    {detached && <div className="session-sync-detached">
      <p role="status">这条工作台会话已断开同步，可以独立继续。对话和输入草稿仍在这里。</p>
      <div className="session-sync-actions"><button className="secondary compact" type="button" disabled={disabled} onClick={toggle}>同步为新的 Codex 会话</button><button className="text-button compact" type="button" onClick={() => openRelated(detached.sessionId)}>前往接续会话</button></div>
    </div>}
    {children}
  </div>;
}
