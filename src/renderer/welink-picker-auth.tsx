import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ScanLine } from 'lucide-react';
import type { WeLinkAuthState } from '../shared/welink';

export type WeLinkPickerCall = <T>(action: string, payload: Record<string, unknown>) => Promise<T>;
type PanelState = WeLinkAuthState | { state: 'checking' };
type AuthAction = 'check' | 'start' | 'poll' | 'refresh';
type Flow = {
  id: string;
  revision: number;
  ready: boolean;
  pending: boolean;
  refreshRequested?: boolean;
  timer?: number;
  waiting: Set<(authenticated: boolean) => void>;
};

const pollInterval = 750;
const authenticationFailure = { state: 'error', reason: 'failed' } as const;
const unreadableCode = { state: 'error', reason: 'qr-unreadable' } as const;

function isLoginRequired(error: unknown) {
  const value = error as { code?: string; failure?: { code?: string } } | null;
  return value?.code === 'WELINK_LOGIN_REQUIRED' || value?.failure?.code === 'WELINK_LOGIN_REQUIRED';
}

function settleWaiters(flow: Flow, authenticated: boolean) {
  for (const resume of flow.waiting) resume(authenticated);
  flow.waiting.clear();
}

function waitForAuthentication(flow: Flow) {
  return flow.ready ? Promise.resolve(true) : new Promise<boolean>(resolve => flow.waiting.add(resolve));
}

function validCode(matrix: string[], expiresAt: number) {
  return Number.isFinite(expiresAt) && Array.isArray(matrix) && matrix.length > 0 && matrix.length <= 185
    && matrix.every(row => typeof row === 'string' && row.length === matrix.length && /^[01]+$/.test(row));
}

export function useWeLinkPickerAuth(rawCall: WeLinkPickerCall) {
  const [state, setState] = useState<PanelState>({ state: 'checking' });
  const flow = useRef<Flow>(undefined);

  const run = useCallback((current: Flow, action: AuthAction) => {
    if (flow.current !== current) return;
    if (current.pending) {
      if (action === 'refresh') {
        current.refreshRequested = true;
        setState({ state: 'starting' });
      }
      return;
    }
    window.clearTimeout(current.timer);
    current.ready = false;

    const step = async (next: AuthAction) => {
      current.pending = true;
      if (next === 'check') setState({ state: 'checking' });
      if (next === 'start' || next === 'refresh') setState({ state: 'starting' });
      let result: WeLinkAuthState;
      try {
        result = await rawCall<WeLinkAuthState>('auth.' + next, { flowId: current.id });
      } catch {
        result = authenticationFailure;
      }
      if (flow.current !== current) return;
      current.pending = false;
      if (current.refreshRequested) {
        current.refreshRequested = false;
        if (result.state !== 'authenticated') {
          void step('refresh');
          return;
        }
      }

      if (result.state === 'login-required') {
        if (next === 'check') {
          void step('start');
          return;
        }
        result = authenticationFailure;
      }
      if (result.state === 'qr' && !validCode(result.matrix, result.expiresAt)) result = unreadableCode;
      setState(result);
      if (result.state === 'authenticated') {
        ++current.revision;
        current.ready = true;
        settleWaiters(current, true);
      } else if (result.state === 'starting' || result.state === 'qr' || result.state === 'verifying') {
        current.timer = window.setTimeout(() => void step('poll'), pollInterval);
      }
    };

    void step(action);
  }, [rawCall]);

  useEffect(() => {
    const current: Flow = {
      id: crypto.randomUUID(), revision: 0, ready: false, pending: false, waiting: new Set(),
    };
    flow.current = current;
    run(current, 'check');
    return () => {
      flow.current = undefined;
      window.clearTimeout(current.timer);
      settleWaiters(current, false);
      void rawCall('auth.cancel', { flowId: current.id }).catch(() => {});
    };
  }, [rawCall, run]);

  const requireLogin = useCallback((error: unknown, revision?: number) => {
    if (!isLoginRequired(error)) return false;
    const current = flow.current;
    if (current?.ready && (revision === undefined || current.revision === revision)) run(current, 'check');
    return true;
  }, [run]);

  const call = useCallback<WeLinkPickerCall>(async <T,>(action: string, payload: Record<string, unknown>) => {
    const current = flow.current;
    if (!current || (!current.ready && !await waitForAuthentication(current)) || flow.current !== current) {
      throw new Error('WeLink 资料选择已取消');
    }
    const revision = current.revision;
    try {
      return await rawCall<T>(action, payload);
    } catch (error) {
      if (flow.current !== current || !requireLogin(error, revision)) throw error;
      if (action === 'bindGroupSpace' || !await waitForAuthentication(current) || flow.current !== current) throw error;
      return rawCall<T>(action, payload);
    }
  }, [rawCall, requireLogin]);

  return {
    state,
    call,
    requireLogin,
    recheck: () => { if (flow.current) run(flow.current, 'check'); },
    refresh: () => { if (flow.current) run(flow.current, 'refresh'); },
  };
}

const errorDetails = {
  busy: ['另一个窗口正在登录 WeLink', '完成扫码或关闭另一个窗口后再检测。'],
  unavailable: ['安装 WeLink CLI 后继续', '这台电脑上未检测到 WeLink CLI。请安装后重新检测。'],
  forbidden: ['无法验证 WeLink 账号', '当前 WeLink 账号没有通过服务的权限检查。请确认账号权限后重新检测。'],
  network: ['暂时连不上 WeLink', '请检查网络后重新检测。'],
  unsupported: ['无法读取 WeLink CLI 登录检测结果', '请重新检测。若仍失败，请核对工作台与 WeLink CLI 的版本。'],
  'qr-unreadable': ['工作台未能读取 WeLink 登录二维码', '点击重新检测，再试一次扫码登录。'],
  failed: ['暂时无法检测 WeLink 登录', '请重新检测。'],
} as const;

function WeLinkAuthCode({ matrix }: { matrix: string[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const cell = Math.max(1, Math.floor(232 / matrix.length));
  const size = cell * matrix.length;
  useLayoutEffect(() => {
    const drawing = canvas.current?.getContext('2d');
    if (!drawing) return;
    drawing.fillStyle = '#fff';
    drawing.fillRect(0, 0, size, size);
    drawing.fillStyle = '#000';
    for (const [y, row] of matrix.entries()) {
      for (let x = 0; x < row.length; x++) {
        if (row[x] === '1') drawing.fillRect(x * cell, y * cell, cell, cell);
      }
    }
  }, [matrix, cell, size]);
  return <div className="welink-auth-code"><canvas ref={canvas} role="img" aria-label="WeLink 登录二维码" width={size} height={size}/></div>;
}

export function WeLinkPickerAuthPanel({ state, recheck, refresh }: {
  state: PanelState;
  recheck: () => void;
  refresh: () => void;
}) {
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [now, setNow] = useState(() => Date.now());
  const expiresAt = state.state === 'qr' ? state.expiresAt : undefined;
  useEffect(() => {
    if (expiresAt === undefined) return;
    setNow(Date.now());
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [expiresAt]);

  const stage = state.state === 'qr' && expiresAt !== undefined && expiresAt <= now ? 'expired' : state.state;
  const mode = stage === 'starting' || stage === 'qr' || stage === 'verifying' || stage === 'login-required' ? 'scan' : stage;
  useEffect(() => {
    if (mode !== 'checking') heading.current?.focus({ preventScroll: true });
  }, [mode]);

  let title = '手机 WeLink 扫码登录';
  let description = '请用手机 WeLink 扫描二维码，并在手机上确认。';
  if (stage === 'checking') {
    title = '正在检测 WeLink 登录状态…';
    description = '';
  } else if (stage === 'starting' || stage === 'login-required') {
    description = '正在获取二维码…';
  } else if (stage === 'verifying') {
    description = '正在确认登录，请稍候…';
  } else if (stage === 'expired') {
    title = 'WeLink 登录二维码已过期';
    description = '刷新二维码后，用手机 WeLink 重新扫码。';
  } else if (stage === 'cancelled') {
    title = 'WeLink 登录已取消';
    description = '可以重新检测登录状态。';
  } else if (state.state === 'error') {
    [title, description] = errorDetails[state.reason];
  }

  return <div className="welink-auth">
    <section className="welink-auth-content" aria-labelledby={titleId}>
      {mode === 'scan' && <span className="welink-auth-icon" aria-hidden="true"><ScanLine size={24}/></span>}
      <header role="status">
        <h3 ref={heading} id={titleId} tabIndex={-1}>{title}</h3>
        {description && <p>{description}</p>}
      </header>
      {stage === 'qr' && state.state === 'qr' && <WeLinkAuthCode matrix={state.matrix}/>}
      {stage === 'expired' && <button type="button" className="primary" onClick={refresh}>刷新二维码</button>}
      {(state.state === 'error' || state.state === 'cancelled') && <button type="button" className="secondary" onClick={recheck}>重新检测</button>}
    </section>
  </div>;
}
