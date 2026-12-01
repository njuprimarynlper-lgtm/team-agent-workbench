import { ErrorLogLink } from './error-notice';
import { uiErrorMessage } from '../shared/user-failure';
import React, { useState } from 'react';
import type { AgentSession, Message } from '../shared/types';
import { PagedMessageText } from './paged-message-text';

export function CursorNativeRecord({ message }: { message: Message }) {
  const [open, setOpen] = useState(false);
  if (!message.nativeDetails) return null;
  const details=message.nativeDetails;
  return <details className="native-record" onToggle={event => setOpen(event.currentTarget.open)}><summary>{details.toolCall?'Cursor 桌面版工具记录':details.error?'Cursor 桌面版错误记录':'Cursor 桌面版思考记录'}</summary>{open && <PagedMessageText text={JSON.stringify(details,null,2)} render={part => <pre>{part}</pre>}/>}</details>;
}

export function CursorNativeQueue({ session }: { session: AgentSession }) {
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const queue=session.cursorQueue||{paused:false,requests:[]};
  const pending=queue.requests.filter(request=>['queued','sending','uncertain'].includes(request.state)||request.state==='accepted'&&!session.messages.some(message=>message.nativeItemId===request.nativeMessageId));
  if(!pending.length&&!queue.paused&&!session.cursorPendingSubmission)return null;
  const waiting=queue.paused?'等待继续队列':session.desktopSyncState!=='connected'?'等待关联会话连接，可点击“在 Cursor 桌面版中打开”':session.cursorSettings?.pending||session.cursorSettings?.state==='unavailable'?'等待 Cursor 桌面版设置确认':session.status==='running'?'等待前一轮结束':'等待 Cursor 桌面版会话就绪';
  const act=async(action:string,requestId?:string,nativeMessageId?:string)=>{setBusy(true);setError('');try{await window.workbench.call('session.cursorNative.queue',{id:session.id,action,requestId,nativeMessageId});}catch(e:any){setError(uiErrorMessage(e, { domain: 'desktop' }));}finally{setBusy(false);}};
  return <section className="cursor-native-queue" aria-label="Cursor 桌面版等待队列"><div className="row"><b>{queue.paused?'等待队列已暂停':'等待与执行'}</b>{queue.paused&&<button className="secondary compact" disabled={busy||pending.some(request=>request.state==='uncertain')} onClick={()=>void act('resume')}>继续等待队列</button>}</div>{session.cursorPendingSubmission&&<div className="native-queue-item"><b>提交结果待确认</b><p>{session.cursorPendingSubmission.text}</p><button className="secondary compact" disabled={busy} onClick={()=>void act('confirm')}>重新确认提交</button><button className="text-button" disabled={busy} onClick={()=>void act('withdraw')}>取消这次提交</button></div>}{pending.map(request=><div className="native-queue-item" key={request.id}><span>{request.state==='queued'?waiting:request.state==='sending'?'正在送达':request.state==='accepted'?'Cursor 桌面版已接收':'消息是否已发出：还不知道'}</span><p>{request.text}</p>{request.state==='queued'&&<button className="text-button" disabled={busy} onClick={()=>void act('cancel',request.id)}>取消等待</button>}{request.state==='uncertain'&&<><p>不知道这条消息有没有发到 Cursor 桌面版。点“在 Cursor 桌面版中打开”，查看最后一条消息；已经出现就等回复，不要重发。</p><p>“结束等待”只关闭这条等待记录，不会撤回或重发消息。 <ErrorLogLink message={request.error}/></p>{request.candidates?.length===1&&<button className="secondary compact" disabled={busy} onClick={()=>void act('reconcile',request.id,request.candidates![0])}>确认已在 Cursor 桌面版会话中发送</button>}<button className="text-button" disabled={busy} onClick={()=>void act('reconcile',request.id)}>结束等待</button></>}</div>)}{error&&<p className="inline-error" role="alert">{error} <ErrorLogLink message={error}/></p>}</section>;
}
