import { ErrorLogLink } from './error-notice';
import React, { useEffect, useState } from 'react';
import { guardCertificateProblem, guardNetworkMessage, guardNetworkTitle, parseGuardNetworkProblem, type GuardConnectionCheck, type GuardNetworkProblem } from '../shared/guard-network';
import type { SessionNetworkRoute } from '../shared/types';
import type { UserFailure } from '../shared/user-failure';

export function CodexRequestGuardSetting({ enabled, disabled, changed, certificateFile = '', certificateChanged, chooseCertificate, testConnection }: {
  enabled: boolean; disabled?: boolean; changed: (value: boolean) => void; certificateFile?: string; certificateChanged?: (value: string) => void;
  chooseCertificate?: () => Promise<string>; testConnection?: (route: 'direct' | 'management') => Promise<GuardConnectionCheck>;
}) {
  const [testing, setTesting] = useState(false), [result, setResult] = useState<GuardConnectionCheck>(), [route, setRoute] = useState<'direct' | 'management'>('direct');
  const [expanded, setExpanded] = useState(!!certificateFile);
  return <section aria-label="Codex / Cursor 请求大小保护"><div className="row"><strong>Codex / Cursor 请求大小保护（1 MB）</strong><span className="spacer"/><button type="button" role="switch" className="project-ai-switch" aria-label="Codex / Cursor 请求大小保护（1 MB）" aria-checked={enabled} disabled={disabled} onClick={() => changed(!enabled)}><span/></button></div>
    <p className="muted small">工作台发起的 Codex 对话请求达到 800,000 字节时，会暂停发送并尝试原生上下文压缩。待上传正文达到 1 MB（1,000,000 字节）时，支持的连接会尝试 zstd 无损压缩。普通请求压后仍超限就停止发送，原生压缩请求会继续转发，由模型服务决定是否接受。Cursor 按原生上下文大小检测。</p>
    <p className="muted small">首次使用默认开启。切换开关后自动保存，无需检测账号。对新启动的本机 Codex、Codex 桌面版同步共享后台及配套 Cursor CLI 工作会话生效。桌面版与工作台共用保护入口，保持原生会话双向同步；已运行的共享后台不会热切换，需要在任务结束后退出 Codex 桌面版和工作台，等待后台空闲退出，再重新开启同步。远程会话及其他 Agent 不覆盖。</p>
    {certificateChanged && <details open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}><summary>企业证书与连接检测</summary>
      <p className="muted small">自动使用系统及 Codex 已配置的信任证书；需要补充时再选择企业 CA 证书。证书保存后从下一次请求连接生效。</p>
      <fieldset disabled={disabled || testing} style={{ border: 0, padding: 0, margin: 0 }}>
        <label className="field">企业证书（选填）<div className="row"><input aria-label="企业证书路径" value={certificateFile} placeholder="自动使用已有信任证书" onChange={event => { certificateChanged(event.target.value); setResult(undefined); }}/><button type="button" className="secondary compact" onClick={async () => { try { const file = await chooseCertificate?.(); if (file) { certificateChanged(file); setResult(undefined); } } catch { setResult({ ok: false, message: '无法选择证书，请重试。' }); } }}>选择证书</button>{certificateFile && <button type="button" className="text-button" onClick={() => { certificateChanged(''); setResult(undefined); }}>清除</button>}</div></label>
        <div className="row"><select aria-label="检测使用的网络" value={route} onChange={event => { setRoute(event.target.value as typeof route); setResult(undefined); }}><option value="direct">本机网络</option><option value="management">经管理端转发</option></select><button type="button" className="secondary compact" onClick={async () => { setTesting(true); setResult(undefined); try { setResult(await testConnection?.(route)); } catch { setResult({ ok: false, message: '检测未完成，请确认所选网络出口已配置。' }); } finally { setTesting(false); } }}>{testing ? '正在检测…' : '检测连接'}</button></div>
      </fieldset>
      {result && <div className={result.ok ? 'muted small' : 'inline-error'} role={result.ok ? 'status' : 'alert'}>{result.message}{result.problem && <p className="small">连接方式保持原设置。具体原因请查看日志。<ErrorLogLink/></p>}</div>}
    </details>}</section>;
}

export function GuardConnectionError({ message, failure, configure, configureNetwork, testConnection, children }: {
  message: string; failure?: UserFailure; configure?: () => void; configureNetwork?: () => void;
  testConnection?: (route?: SessionNetworkRoute) => Promise<GuardConnectionCheck>; children?: React.ReactNode;
}) {
  const original = failure?.networkProblem || parseGuardNetworkProblem(message);
  const route = original?.networkRoute;
  const [testing, setTesting] = useState(false), [result, setResult] = useState<GuardConnectionCheck>();
  useEffect(() => { setResult(undefined); }, [message, route]);
  if (!original) return <>{children}</>;

  const problem = result?.problem ? { ...result.problem, networkRoute: result.problem.networkRoute ?? route } : original;
  const title = !result?.ok && (!result || result.problem) ? guardNetworkTitle(problem) : undefined;
  const certificate = guardCertificateProblem(problem);
  const openSettings = certificate ? configure : configureNetwork || configure;
  const settingsLabel = certificate ? '设置企业证书' : configureNetwork ? '会话网络设置' : '检查连接';
  const description = result?.ok ? '连接检查通过，可继续对话。' : title ? guardNetworkMessage(problem)
    : result?.message || guardNetworkMessage(problem) + ' 当前回复未完成。';
  return <div className={result?.ok ? 'muted small' : 'inline-error'} role={result?.ok ? 'status' : 'alert'}>
    {title && <strong>{title}</strong>}
    <p style={{ margin: '0 0 6px' }}>{description}</p>
    <div className="row">
      {!result?.ok && openSettings && <button className="text-button" type="button" onClick={openSettings}>{settingsLabel}</button>}
      {testConnection && <button className="text-button" type="button" disabled={testing} onClick={async () => {
        setTesting(true);
        try { setResult(await testConnection(route)); }
        catch { setResult({ ok: false, message: '连接检测未完成，请检查网络设置。' }); }
        finally { setTesting(false); }
      }}>{testing ? '正在检测…' : '重新检测'}</button>}
      {!result?.ok && <ErrorLogLink failure={failure} message={message}/>}
    </div>
  </div>;
}
