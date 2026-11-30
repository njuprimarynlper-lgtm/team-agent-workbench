import React, { useState } from 'react';
import type { AgentSession } from '../shared/types';
import { cursorSharedSessionUnavailable, isCursorFileSession } from '../shared/cursor-session-consistency';

export function CodexDesktopOption({ checked, networkRoute, changed }: { checked: boolean; networkRoute: AgentSession['networkRoute']; changed: (enabled: boolean) => void }) {
  const unavailable = networkRoute === 'management';
  return <div className="codex-desktop-option"><div><strong>与 Codex 桌面版同步</strong><p>{unavailable ? '当前使用管理端访问，暂不支持与 Codex 桌面版同步。' : '在两端继续同一条对话。创建后可点击输入框上的同步标签更改。'}</p></div>
    <button type="button" role="switch" className="project-ai-switch" aria-label="与 Codex 桌面版同步" aria-checked={checked && !unavailable} disabled={unavailable} onClick={() => changed(!checked)}><span/></button>
  </div>;
}

export function NativeDesktopStatus({ session, detailsOnly = false }: { session: AgentSession; detailsOnly?: boolean }) {
  if (detailsOnly) {
    if (session.closedAt || !session.codexRemote && !session.desktopWaitingApproval) return null;
    return <span className="native-desktop-status">
      {session.codexRemote && <span className="muted small" title={session.codexRemote.cwd}>远程 · {session.codexRemote.hostName}</span>}
      {session.desktopWaitingApproval && <span className="muted small" role="status">请到发起任务的窗口确认</span>}
    </span>;
  }
  if (session.codexRemote && !session.closedAt) return <span className="native-desktop-status"><span className="muted small" role="status" title={session.codexRemote.cwd}>远程 · {session.codexRemote.hostName} · {session.desktopSyncState === 'connected' ? '已连接' : session.desktopSyncState === 'connecting' ? '正在连接' : '待连接'}</span></span>;
  if (session.codexSyncRequest && !session.codexDesktop && !session.closedAt) return <span className="native-desktop-status"><span className="muted small" role="status" title={session.codexSyncRequest.error || '可继续工作。退出 Codex 桌面版后，工作台会完成同步；需要时再点“在 Codex 桌面版中打开”。'}>{session.codexSyncRequest.error ? 'Codex 桌面版同步待处理' : '等待 Codex 桌面版退出后同步'}</span></span>;
  if (!session.codexDesktop && !session.cursorNative && !(session.provider === 'codex' && session.desktopSyncState === 'connecting') || session.closedAt) return null;
  const desktop = session.cursorNative ? 'Cursor 桌面版' : 'Codex 桌面版';
  return <span className="native-desktop-status">
    <span className="muted small" role="status">{session.cursorNative && !isCursorFileSession(session) ? session.desktopSyncState === 'connected' ? 'Cursor 桌面版旧关联 · 仅查看' : session.desktopSyncState === 'connecting' ? '正在读取 Cursor 桌面版…' : 'Cursor 桌面版记录未连接' : session.desktopSyncState === 'connected' ? `与 ${desktop}同步中` : session.desktopSyncState === 'connecting' ? `正在连接 ${desktop}…` : session.desktopSyncState === 'disconnected' ? `与 ${desktop}同步已断开` : `尚未与 ${desktop}同步`}</span>
    {session.cursorNative && !isCursorFileSession(session) && <span className="muted small" role="status">{cursorSharedSessionUnavailable}</span>}
    {session.desktopSyncPending && <span className="muted small" role="status">正在补齐 {desktop} 对话…</span>}
    {session.desktopWaitingApproval && <span className="muted small" role="status">请到发起任务的窗口确认</span>}
  </span>;
}

export function NativeDesktopControls({ session, run, showStatus = true }: { session: AgentSession; run: (work: () => Promise<unknown>) => unknown; showStatus?: boolean }) {
  const [busy, setBusy] = useState(false);
  if (session.closedAt || session.purpose !== 'work' || session.provider !== 'codex' && !session.cursorNative) return null;
  const call = (action: string) => { setBusy(true); void Promise.resolve(run(() => window.workbench.call(action, { id: session.id }))).finally(() => setBusy(false)); };
  const active = ['starting', 'running', 'approval'].includes(session.status);
  return <>
    {!session.codexDesktop && !session.codexRemote && session.provider === 'codex' && <>
      {session.codexSyncRequest && <button className="secondary compact" disabled={busy || session.networkRoute === 'management' || active || session.desktopSyncState === 'connecting'} onClick={() => call('session.codexDesktop.sync')}>{busy || session.desktopSyncState === 'connecting' ? '正在同步…' : session.codexSyncRequest.error ? '重试同步' : '完成同步'}</button>}
    </>}
    {session.codexDesktop && <button className="secondary compact" disabled={busy} onClick={() => call('session.codexDesktop.open')}>在 Codex 桌面版中打开</button>}
    {showStatus && <NativeDesktopStatus session={session}/>}
    {(session.codexDesktop || session.cursorNative || session.codexRemote) && session.nativeId && session.desktopSyncState !== 'connected' && <button className="secondary compact" disabled={busy || session.desktopSyncState === 'connecting' || session.status === 'starting'} onClick={() => call('session.desktopSync.restore')}>{busy ? '正在恢复…' : session.codexRemote ? '连接远程会话' : session.cursorNative ? '重新读取' : '恢复同步'}</button>}
  </>;
}
