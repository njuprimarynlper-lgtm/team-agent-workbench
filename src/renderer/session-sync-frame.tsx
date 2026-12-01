import { ErrorLogLink } from './error-notice';
import { uiErrorMessage } from '../shared/user-failure';
import { usePopupDismiss } from './popup-dismiss';
import React, { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { AgentSession, WorkbenchAPI } from '../shared/types';
import { cursorSharedSessionUnavailable, isCursorFileSession } from '../shared/cursor-session-consistency';
import { NativeDesktopControls } from './native-desktop-controls';
import { ComposerReferenceTabs, type ComposerReferenceControls } from './composer-reference-tabs';

function syncPresentation(session: AgentSession, localCodex: boolean) {
  let tone = 'independent', label = localCodex ? '未同步' : '非同步会话', detail = '当前仅在工作台继续对话。';
  const linked = session.codexDesktop || session.codexRemote || isCursorFileSession(session);
  const desktop = session.provider === 'cursor' ? 'Cursor 桌面版' : 'Codex 桌面版';
  if (session.cursorNative && !isCursorFileSession(session)) {
    label = '仅查看'; detail = cursorSharedSessionUnavailable;
  } else if (linked || session.codexSyncRequest || session.provider === 'codex' && session.desktopSyncState === 'connecting') {
    tone = 'waiting';
    if (session.codexSyncRequest && !session.codexDesktop) {
      const status = session.codexSyncRequest.error ? '待处理' : '待连接';
      label = localCodex ? status : `${desktop}同步${status}`;
      detail = session.codexSyncRequest.error || '已安排同步，可继续工作。退出 Codex 桌面版后，在当前回复结束时接入；需要时由你打开 Codex 桌面版。';
    } else if (session.desktopSyncState === 'disconnected') {
      label = localCodex ? '已断开' : session.codexRemote ? '远程会话已断开' : `${desktop}同步已断开`;
      detail = session.codexRemote ? '远程会话连接已断开，可点击“连接远程会话”重新连接。' : `${desktop}连接已断开，可点击“恢复同步”重新连接。`;
    } else if (session.desktopSyncState === 'connecting') {
      label = localCodex ? '连接中' : session.codexRemote ? '远程会话连接中' : `${desktop}连接中`;
      detail = session.codexRemote ? '正在连接远程会话。' : `正在连接 ${desktop}，尚未确认同步完成。`;
    } else if (session.desktopSyncPending) {
      label = localCodex ? '补齐记录' : session.codexRemote ? '远程会话记录补齐中' : `${desktop}记录补齐中`;
      detail = session.codexRemote ? '已连接远程会话，正在补齐完整对话记录。' : `已连接 ${desktop}，正在补齐完整对话记录。`;
    } else if (session.desktopSyncState === 'connected') {
      tone = 'connected';
      label = localCodex ? '已同步' : session.codexRemote ? '远程会话已连接' : `与 ${desktop}同步`;
      detail = session.codexRemote ? `已连接远程会话：${session.codexRemote.hostName}。` : `当前与 ${desktop}的会话同步。`;
    } else {
      label = localCodex ? '待连接' : `${desktop}同步待连接`;
      detail = `已开启与 ${desktop} 同步，尚未建立连接。`;
    }
  }
  return { tone, label, detail };
}

/** The ring reflects confirmed runtime state; the switch only changes the preference. */
export function SessionSyncFrame({ session, api, changed, locked = false, references, children }: {
  session: AgentSession; api: WorkbenchAPI; changed: () => Promise<unknown>; locked?: boolean; references?: ComposerReferenceControls; children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null), pending = useRef(false);
  const panelId = useId(), noteId = useId();
  usePopupDismiss(open, panel, reason => { setOpen(false); if (reason === 'escape') trigger.current?.focus(); }, { inside: () => [trigger.current] });
  if (session.closedAt || session.purpose !== 'work') return <>{children}</>;
  const localCodex = session.provider === 'codex' && !session.codexRemote;
  const { tone, label, detail } = syncPresentation(session, localCodex);
  const enabled = !!(session.codexDesktop || session.codexSyncRequest);
  const active = locked || !!references?.detaching || ['starting', 'running', 'approval'].includes(session.status);
  const connecting = session.desktopSyncState === 'connecting';
  const unavailable = !enabled && session.networkRoute === 'management';
  const disabled = busy || active || connecting || unavailable;
  const note = busy ? '正在更新同步设置…' : active && localCodex ? '当前操作结束后可更改同步。'
    : connecting ? detail : localCodex && unavailable ? '当前使用管理端访问，暂不支持与 Codex 桌面版同步。'
    : localCodex && session.codexDesktop ? `${detail} 关闭后两端各自继续，已有记录保留。`
    : localCodex && !enabled ? '开启后可在工作台与 Codex 桌面版继续同一条对话。' : detail;
  const perform = async (work: () => Promise<unknown>) => {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError('');
    let applied = false;
    try { await work(); applied = true; await changed(); }
    catch (reason) { setError(applied ? '同步开关已经保存，这里还没显示最新连接情况。先关闭再打开这个面板看看，不用再切一次开关。' : uiErrorMessage(reason, { domain: 'desktop', operation: '更新桌面同步' })); }
    finally { pending.current = false; setBusy(false); }
  };
  const toggle = () => {
    if (disabled) return;
    const action = session.codexDesktop ? 'session.codexDesktop.disable' : session.codexSyncRequest ? 'session.codexDesktop.cancel' : 'session.codexDesktop.sync';
    void perform(() => api.call(action, { id: session.id }));
  };
  return <div className="session-sync-frame" data-state={tone} aria-label="输入框同步状态">
    <div className="session-composer-tabs">
    <button ref={trigger} type="button" className="session-sync-tab composer-edge-tab" aria-expanded={open} aria-controls={panelId} aria-label={`${label}，${localCodex ? '调整与 Codex 桌面版的同步' : '查看同步状态'}`} title={detail} onClick={() => setOpen(value => !value)}>
      <span className="session-sync-dot" aria-hidden="true"/><span aria-live="polite">{label}</span><ChevronDown size={12} aria-hidden="true"/>
    </button>
    {references && <ComposerReferenceTabs session={session} api={api} controls={references} locked={locked || busy || connecting} removalLocked={locked || session.status === 'starting' || busy || connecting} syncOpen={open} onOpen={() => setOpen(false)}/>}
    <div ref={panel} id={panelId} className="session-sync-options" role="region" aria-label="桌面同步设置" hidden={!open}>
      {localCodex && <div className="session-sync-switch-row"><span>与 Codex 桌面版同步</span><button type="button" className="session-sync-toggle" role="switch" aria-label="与 Codex 桌面版同步" aria-checked={enabled} aria-describedby={noteId} disabled={disabled} onClick={toggle}><span aria-hidden="true"/></button></div>}
      <p id={noteId} className="session-sync-note" role="status">{note}</p>
      {error && <p className="session-sync-error" role="alert">{error} <ErrorLogLink message={error}/></p>}
      {open && <div className="session-sync-actions"><NativeDesktopControls session={session} run={perform} showStatus={false}/></div>}
    </div>
    </div>
    {children}
  </div>;
}
