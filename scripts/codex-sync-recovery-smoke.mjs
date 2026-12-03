import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';

// Exercise the real composer component with isolated IPC. No desktop, native
// history, credentials or AI requests are accessed by this UI smoke test.
const repo = fileURLToPath(new URL('..', import.meta.url));
const dir = path.join(repo, '.test-data', 'codex-sync-recovery-ui');
await fs.mkdir(dir, { recursive: true });
await build({ stdin: { resolveDir: path.join(repo, '.test-data'), sourcefile: 'sync-recovery.tsx', loader: 'tsx', contents: `
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {SessionSyncFrame} from '../src/renderer/session-sync-frame';
import '../src/renderer/styles.css';
import '../src/renderer/session-sync-frame.css';
import {codexSyncIssue} from '../src/shared/codex-sync';
const original:any={id:'old',title:'排查桌面版同步问题',provider:'codex',purpose:'work',cwd:'fixture',status:'idle',model:'gpt-fixture',reasoningEffort:'high',messages:[{id:'message',role:'user',text:'原问题'}],approvals:[],sources:[],createdAt:'2026-12-02',autoUpload:false,handoffPath:'fixture',desktopSyncError:'来源历史不完整',desktopSyncErrorFailure:{version:1,code:'SYNC_FIXTURE',message:'来源历史不完整',logRef:{operationId:'sync-fixture'}},codexSyncIssue:codexSyncIssue('cutoff byte offset is past the source rollout')};
const fixture:any={calls:[],events:[],mode:'success',drafts:{old:'未发送的原草稿'}};(window as any).__fixture=fixture;
const api:any={call:async(action:string,input:any)=>{fixture.calls.push({action,input});fixture.events.push(action);if(action==='session.codexDesktop.createSync'){await new Promise(r=>setTimeout(r,350));return {...original,id:'new',nativeId:'new-native',codexSyncSourceId:'old',codexSyncIssue:undefined,desktopSyncError:undefined,desktopSyncState:fixture.mode==='unconfirmed'?'connecting':'connected',messages:[]};}}};
(window as any).workbench=api;
window.addEventListener('workbench:view-logs',(e:any)=>fixture.logRef=e.detail);
window.addEventListener('workbench:session-network',(e:any)=>fixture.networkId=e.detail);
function App(){
 const [session,setSession]=useState(original),[drafts,setDrafts]=useState(fixture.drafts);
 fixture.current=()=>session;
 fixture.setScenario=(message:string)=>{fixture.calls=[];fixture.mode='success';setSession({...original,codexSyncIssue:codexSyncIssue(message,new Date().toISOString())});};
 fixture.openOld=()=>setSession(original);
 React.useEffect(()=>{const open=(e:any)=>{fixture.events.push('selected');setSession(e.detail.session);};window.addEventListener('workbench:codex-sync-created',open);return()=>window.removeEventListener('workbench:codex-sync-created',open);},[]);
 return <main className="fixture-host"><header><h2>{session.id==='old'?original.title:'新同步会话'}</h2><button className="secondary compact" onClick={()=>setSession(original)}>查看原会话</button></header><div className="fixture-messages">{session.messages.map((m:any)=><p key={m.id}>{m.text}</p>)}</div><SessionSyncFrame key={session.id} session={session} api={api} changed={async()=>{}} beforeCreate={async()=>{fixture.events.push('save-draft');fixture.drafts={...drafts};}}><div className="composer"><textarea aria-label="任务输入" value={drafts[session.id]||''} onChange={e=>setDrafts({...drafts,[session.id]:e.target.value})}/><footer>Codex · GPT　思考强度：高</footer></div></SessionSyncFrame></main>;
}
createRoot(document.getElementById('root')!).render(<App/>);
` }, bundle: true, outfile: path.join(dir, 'recovery.js'), format: 'iife', platform: 'browser', loader: { '.woff2': 'file', '.woff': 'file', '.svg': 'file', '.png': 'file' }, logLevel: 'silent' });
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="/recovery.css"><style>html,body{margin:0;overflow:auto!important;background:#f5f7f5}#root{min-height:100vh}.fixture-host{max-width:780px;box-sizing:border-box;margin:auto;padding:28px 18px;min-width:0}.fixture-host header{display:flex;justify-content:space-between;gap:10px;align-items:center}.fixture-host h2{font-size:18px;margin:0;min-width:0}.fixture-messages{height:140px;padding-top:40px}.fixture-messages p{background:white;padding:14px;border-radius:9px}.composer textarea{box-sizing:border-box;min-width:0;width:100%;height:110px;resize:none;padding:12px;border:0;background:white;font:inherit}.composer footer{padding:10px;color:#64766a;font-size:12px}.fixture-host .session-sync-options .session-sync-note{font-size:12px}</style></head><body><div id="root"></div><script src="/recovery.js"></script></body></html>`;
const server = http.createServer(async(req,res)=>{
  try {
    const name = new URL(req.url,'http://localhost').pathname;
    if(name==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);return;}
    const file=path.resolve(dir,'.'+decodeURIComponent(name));
    if(!file.startsWith(dir+path.sep))throw Error('Outside fixture');
    res.setHeader('Content-Type',name.endsWith('.css')?'text/css':name.endsWith('.js')?'application/javascript':'application/octet-stream');res.end(await fs.readFile(file));
  }catch{res.statusCode=404;res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
try {
  browser=await chromium.launch({headless:true,...(process.platform==='win32'?{channel:'msedge'}:{})});
  const page=await browser.newPage({viewport:{width:1000,height:800}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+server.address().port);
  const region=page.getByRole('region',{name:'桌面同步设置'}),create=page.getByRole('button',{name:'新建同步会话',exact:true});
  await expect(region).toBeVisible();await expect(create).toBeEnabled();
  await page.getByRole('textbox',{name:'任务输入'}).fill('点击新建前编辑的草稿');await expect(region).toBeVisible();
  await page.getByRole('button',{name:'查看日志',exact:true}).click();assert.equal((await page.evaluate(()=>window.__fixture.logRef)).operationId,'sync-fixture');
  await page.screenshot({path:path.join(dir,'history.png')});
  await page.getByRole('button',{name:'保留当前会话',exact:true}).click();await expect(region).toBeHidden();
  await page.getByRole('button',{name:/同步未完成，调整/}).click();await expect(region).toBeVisible();
  await create.click();await expect(region.locator('.primary')).toBeDisabled();
  await expect(page.getByRole('heading',{name:'新同步会话',exact:true})).toBeVisible();
  await expect(page.getByRole('textbox',{name:'任务输入'})).toHaveValue('');await expect(page.getByRole('status').filter({hasText:'新同步会话已连接'})).toBeVisible();
  const first=await page.evaluate(()=>({calls:window.__fixture.calls,events:window.__fixture.events,saved:window.__fixture.drafts.old}));
  assert.equal(first.calls.filter(c=>c.action==='session.codexDesktop.createSync').length,1);assert.equal(first.saved,'点击新建前编辑的草稿');assert.ok(first.events.indexOf('save-draft')<first.events.indexOf('session.codexDesktop.createSync'));assert.ok(first.events.indexOf('selected')>first.events.indexOf('session.codexDesktop.createSync'));
  await page.screenshot({path:path.join(dir,'connected.png')});
  await page.getByRole('button',{name:'查看原会话',exact:true}).click();await expect(page.getByRole('textbox',{name:'任务输入'})).toHaveValue('点击新建前编辑的草稿');
  await page.evaluate(()=>window.__fixture.mode='unconfirmed');await create.click();await expect(region.getByRole('alert')).toBeVisible();await expect(page.getByRole('heading',{name:'排查桌面版同步问题'})).toBeVisible();
  for(const [message,button,action] of [['请保存并退出 Codex 桌面版','重试连接','session.codexDesktop.sync'],['Unauthorized 401','网络与登录',null],['thread/start timeout','检查同步状态','session.codexDesktop.check']]){
    await page.evaluate(m=>window.__fixture.setScenario(m),message);await expect(create).toHaveCount(0);await page.getByRole('button',{name:button,exact:true}).click();
    if(action)assert.equal((await page.evaluate(()=>window.__fixture.calls)).at(-1).action,action);else assert.equal(await page.evaluate(()=>window.__fixture.networkId),'old');
  }
  await page.evaluate(()=>window.__fixture.setScenario('cutoff byte offset is past the source rollout'));
  await page.setViewportSize({width:320,height:800});await expect(region).toBeVisible();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.screenshot({path:path.join(dir,'narrow.png')});assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,coverage:['history-reminder','explicit-create','verified-navigation','draft-retained','unconfirmed-stays','connection','login','pending-check','320px','logs'],screenshots:dir}));
}finally{await browser?.close();await new Promise(r=>server.close(r));}
