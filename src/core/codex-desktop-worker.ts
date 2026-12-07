import fs from 'node:fs/promises';
import path from 'node:path';
import { startCodexSharedBackend } from './codex-shared-backend';
import { createCodexDesktopSizeLogger } from './codex-desktop-size-log';
export async function hasNoLoadedThreads(rpc:{request:(method:string,params?:unknown,timeout?:number)=>Promise<any>}) {
  try{const result=await rpc.request('thread/loaded/list',{},5000);return Array.isArray(result?.data)&&result.data.length===0;}catch{return false;}
}
export async function hasNoActiveThreads(rpc:{request:(method:string,params?:unknown,timeout?:number)=>Promise<any>}) {
  try {
    const result = await rpc.request('thread/loaded/list', {}, 5000);
    if (!Array.isArray(result?.data) || result.nextCursor) return false;
    for (const value of result.data) {
      const id = typeof value === 'string' ? value : value?.id;
      if (!id) return false;
      const state = (await rpc.request('thread/read', { threadId: id }, 5000))?.thread?.status?.type;
      if (!['idle', 'notLoaded'].includes(state)) return false;
    }
    return true;
  } catch { return false; }
}
function monitorClientIdle(backend: Awaited<ReturnType<typeof startCodexSharedBackend>>) {
  const maintenanceInterval = 30_000;
  const retryInterval = 5_000;
  const reconnectGrace = 1_000;
  let timer: ReturnType<typeof setTimeout>;
  let checking = false;
  let disconnectedDuringCheck = false;

  function schedule(delay: number) {
    clearTimeout(timer);
    timer = setTimeout(() => void check().catch(() => schedule(retryInterval)), delay);
    timer.unref();
  }

  async function check() {
    checking = true;
    disconnectedDuringCheck = false;
    try {
      if (!backend.hasClients()) {
        // A direct probe avoids keeping the frontend bridge alive as a client.
        const rpc = backend.connectForIdleCheck();
        let idle = false;
        try {
          await rpc.request('initialize', { clientInfo: { name: 'workbench_idle_probe', version: '1' } }, 5000);
          rpc.notify('initialized');
          idle = await hasNoActiveThreads(rpc);
        } catch {
          // Keep the backend running when the task state cannot be confirmed.
        } finally {
          await rpc.close();
        }
        if (idle && !disconnectedDuringCheck && !backend.hasClients()) {
          await backend.close();
          return;
        }
      }
      if (Date.parse(backend.descriptor.expiresAt) - Date.now() < 60 * 60 * 1000) {
        await backend.renew().catch(() => {});
      }
      const nextCheck = disconnectedDuringCheck ? reconnectGrace : retryInterval;
      schedule(backend.hasClients() ? maintenanceInterval : nextCheck);
    } finally {
      checking = false;
    }
  }

  // Allow a newly launched frontend to connect. Later, check as soon as the last one leaves.
  backend.onLastClientDisconnected(() => {
    if (checking) disconnectedDuringCheck = true;
    else schedule(reconnectGrace);
  });
  schedule(maintenanceInterval);
}

async function main() {
  const input=JSON.parse(await fs.readFile(process.argv[2],'utf8'));
  let backend:Awaited<ReturnType<typeof startCodexSharedBackend>>|undefined;
  try {
    backend=await startCodexSharedBackend({ ...input, onSizeRejected: createCodexDesktopSizeLogger(input.diagnosticLogs) });
    if(input.registryFile) {
      if(path.dirname(path.resolve(input.registryFile))!==path.dirname(path.resolve(input.stateDirectory))||path.basename(input.registryFile)!=='active.json')throw new Error('Invalid registry path');
      const pending=input.registryFile+'.'+process.pid+'.tmp';
      await fs.writeFile(pending,JSON.stringify({file:path.join(input.stateDirectory,'bridge.json'),managed:true}),{mode:0o600});await fs.rename(pending,input.registryFile);
    }
    monitorClientIdle(backend);
    process.once('SIGINT', () => void backend!.close());
    process.once('SIGTERM', () => void backend!.close());
  }catch{await backend?.close();await fs.writeFile(path.join(input.stateDirectory,'failed.txt'),'Codex 后台启动失败');process.exitCode=1;}
}
if(process.argv[2]?.endsWith('input.json'))void main().catch(()=>{process.exitCode=1});
