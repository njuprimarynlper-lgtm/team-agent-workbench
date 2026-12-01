import { contextualError } from './contextual-error';
import { ErrorLogLink } from './error-notice';
import { usePopupDismiss } from './popup-dismiss';
import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ExternalLink, RefreshCw, X } from 'lucide-react';
import type { AgentSession } from '../shared/types';
import type { CursorNativeSettings, CursorSettingKind } from '../shared/cursor-native-settings';
import { uiErrorMessage } from '../shared/user-failure';

const titles = { model: '模型', mode: '模式', permission: '执行权限' };
export function CursorNativeSettingsControls({ session }: { session: AgentSession }) {
  const [open,setOpen]=useState<CursorSettingKind>(),[catalog,setCatalog]=useState<CursorNativeSettings>(),[loading,setLoading]=useState(false),[saving,setSaving]=useState(false),[error,setError]=useState('');
  const root=useRef<HTMLDivElement>(null),sequence=useRef(0);
  const actual=session.cursorSettings,connected=session.desktopSyncState==='connected',pending=actual?.pending;
  usePopupDismiss(!!open, root, reason => { sequence.current++; setOpen(undefined); if (reason === 'escape') root.current?.querySelector<HTMLElement>('[aria-expanded="true"]')?.focus(); });
  const call=(extra:object)=>window.workbench.call<CursorNativeSettings>('session.cursorNative.settings',{id:session.id,...extra});
  const refresh=async(kind:CursorSettingKind)=>{const n=++sequence.current;setOpen(kind);setLoading(true);setError('');try{const result=await call({kind});if(n===sequence.current)setCatalog(result);}catch(e:any){if(n===sequence.current)setError(contextualError(e, { domain: 'desktop', operation: `读取 Cursor 桌面版${titles[kind]}设置` }, { OPERATION_TIMEOUT: `没读到 Cursor 桌面版当前的${titles[kind]}。点“刷新”再试，也可以点“在 Cursor 桌面版中打开”直接查看。`, UNCLASSIFIED_FAILURE: `这次没读到 Cursor 桌面版的${titles[kind]}设置。点“刷新”重新读取。` }));}finally{if(n===sequence.current)setLoading(false);}};
  const apply=async(value:string)=>{if(!open||!catalog)return;setSaving(true);setError('');try{await call({kind:open,value,revision:catalog.revision});setOpen(undefined);}catch(e:any){setError(uiErrorMessage(e, { domain: 'desktop', operation: `切换 Cursor 桌面版${titles[open]}设置` }));}finally{setSaving(false);}};
  const focus=()=>{setError('');void window.workbench.call('session.cursorNative.focus',{id:session.id}).catch(error=>setError(uiErrorMessage(error,{domain:'desktop',operation:'打开关联的 Cursor 桌面版会话',provider:'cursor'})));};
  return <div className="cursor-native-settings" ref={root}>
    <div className="cursor-native-settings-controls">{(['mode','model','permission'] as const).map(kind=><button key={kind} className="composer-setting" aria-label={`Cursor 桌面版${titles[kind]}`} aria-expanded={open===kind} disabled={saving||!connected||!!pending} title={!connected?'连接 Cursor 桌面版后读取实际设置':actual?.[kind]?.description||titles[kind]} onClick={()=>open===kind?setOpen(undefined):void refresh(kind)}><span>{actual?.[kind]?.label||titles[kind]+'待确认'}</span><ChevronDown size={12}/></button>)}
      <button className="composer-setting" title="在 Cursor 桌面版会话中选择 Skill、MCP 和参考文件；两端共用" onClick={focus}>在 Cursor 桌面版中打开<ExternalLink size={12}/></button>
    </div>
    {open&&<section className="composer-popover" role="dialog" aria-label={`Cursor 桌面版${titles[open]}`}><header><strong>{titles[open]}</strong><span className="spacer"/><button className="icon" aria-label="刷新 Cursor 桌面版设置" disabled={loading||saving} onClick={()=>void refresh(open)}><RefreshCw size={13}/>刷新</button><button className="icon" aria-label="关闭 Cursor 桌面版设置" onClick={()=>setOpen(undefined)}><X size={14}/></button></header>
      {open==='permission'&&<p className="muted small">使用 Cursor 桌面版的运行权限设置，可能影响其他会话。Cursor 桌面版确认仍需你处理。</p>}
      {loading?<p className="muted small">正在读取 Cursor 桌面版…</p>:<div role="group" aria-label="Cursor 桌面版可用选项">{catalog?.[open]?.options.map(option=><button key={option.id} className="setting-option" disabled={saving||option.disabled||catalog.state!=='ready'} aria-pressed={actual?.[open]?.id===option.id} onClick={()=>void apply(option.id)}><span>{option.label}{option.description&&<small>{option.description}</small>}</span>{actual?.[open]?.id===option.id&&<Check size={14}/>}</button>)}</div>}
      {!loading&&catalog?.state==='unavailable'&&<p className="inline-error">{uiErrorMessage(catalog.error, { domain: 'desktop', operation: '读取 Cursor 桌面版设置' })}</p>}
    </section>}
    {error&&<p className="inline-error" role="alert">{error} <ErrorLogLink message={error}/></p>}
    {pending&&<div className="cursor-native-settings-pending" role="status"><span>{pending.state==='waiting'?`等待本轮结束后切换${titles[pending.kind]}：${pending.label}`:pending.state==='confirming'?`正在确认${titles[pending.kind]}，如有确认窗口请在 Cursor 中处理`:pending.error}</span><button className="text-button" disabled={saving} onClick={()=>{setSaving(true);void call({cancel:true}).catch(e=>setError(uiErrorMessage(e, { domain: 'desktop' }))).finally(()=>setSaving(false));}}>{pending.state==='waiting'?'取消更改':'沿用 Cursor 桌面版当前设置'}</button></div>}
    {!pending&&(!connected||actual?.state==='unavailable')&&<span className="muted small">{!connected?'连接 Cursor 桌面版后同步设置':'设置待确认；新消息会等待'}</span>}
  </div>;
}
