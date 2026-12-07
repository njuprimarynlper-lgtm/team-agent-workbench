import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { ErrorLogLink } from '../renderer/error-notice';
import { adminErrorMessage } from './failure';
import type { StorageUpgrade, StorageUpgradeResult } from './types';

const phaseLabels: Record<string, string> = {
  checking: '正在检查服务器文件服务',
  staging: '正在准备新版文件服务',
  restarting: '正在重启文件服务',
  verifying: '正在检查文件服务是否恢复',
  rolling_back: '正在恢复之前的文件服务',
};
const isActive = (upgrade?: StorageUpgrade | null) => upgrade?.status === 'queued' || upgrade?.status === 'running';

export function StorageUpgradeDialog({ open, connected, canStart, close }: {
  open: boolean; connected: boolean; canStart: boolean; close(): void;
}) {
  const [upgrade, setUpgrade] = useState<StorageUpgrade | null | undefined>();
  const [starting, setStarting] = useState(false);
  const [statusError, setStatusError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [otherTaskId, setOtherTaskId] = useState<string>();
  const upgradeId = useRef<string | undefined>(undefined);
  const unconfirmedId = useRef<string | undefined>(undefined);
  const queryGeneration = useRef(0);
  const api = window.admin;

  useEffect(() => {
    if (!open || !connected || starting) return;
    const generation = ++queryGeneration.current;
    let retry: ReturnType<typeof setTimeout>;
    let delay = 2000;
    const poll = async () => {
      try {
        const result = await api.call<StorageUpgradeResult>('storage.upgrade.status', { upgradeId: upgradeId.current });
        if (generation !== queryGeneration.current) return;
        setStatusError('');
        delay = 2000;
        setUpgrade(result.upgrade);
        if (result.upgrade) {
          unconfirmedId.current = undefined;
          setSubmitError('');
          if (!isActive(result.upgrade)) {
            upgradeId.current = undefined;
            return;
          }
          upgradeId.current = result.upgrade.id;
        } else if (!unconfirmedId.current) {
          upgradeId.current = undefined;
          return;
        }
      } catch (error) {
        if (generation !== queryGeneration.current) return;
        setStatusError(adminErrorMessage(error, '读取服务端更新状态'));
        delay = Math.min(10000, delay * 2);
      }
      retry = setTimeout(() => void poll(), delay);
    };
    void poll();
    return () => { queryGeneration.current++; clearTimeout(retry); };
  }, [open, connected, starting, api]);

  async function start() {
    queryGeneration.current++;
    const id = unconfirmedId.current || crypto.randomUUID();
    upgradeId.current = id;
    unconfirmedId.current = id;
    setStarting(true);
    setUpgrade(undefined);
    setSubmitError('');
    setStatusError('');
    setOtherTaskId(undefined);
    try {
      const result = await api.call<StorageUpgradeResult>('storage.upgrade.start', { upgradeId: id });
      if (result.upgrade) {
        upgradeId.current = result.upgrade.id;
        unconfirmedId.current = undefined;
        setUpgrade(result.upgrade);
        if (result.upgrade.id !== id) setOtherTaskId(result.upgrade.id);
      }
    } catch (error) {
      setSubmitError(adminErrorMessage(error, '提交服务端更新'));
    } finally {
      setStarting(false);
    }
  }

  if (!open) return null;
  const retrySameTask = !!unconfirmedId.current && upgrade === null;
  const active = isActive(upgrade);
  const otherTask = !!otherTaskId && upgrade?.id === otherTaskId;
  return <div className="modal-backdrop"><section className="modal" aria-label="更新服务端功能"><header>
    <h2>更新服务端功能</h2><button className="icon" aria-label="关闭窗口" onClick={close}><X size={19}/></button>
  </header><div className="modal-body">
    <p>将当前管理端携带的文件服务安装到已连接的团队服务器。</p>
    <p className="muted small">更新在服务器后台执行，会短暂重启文件操作服务。已有账号、共享内容和任务保留。关闭窗口后可重新打开查看进度。</p>
    {otherTask && <p role="status">服务器已有另一项更新。以下是该任务的状态，本次提交尚未开始。</p>}
    {starting && <p role="status">正在向服务器提交更新任务…</p>}
    {!starting && !connected && <p role="status">中央节点连接已断开。重新连接后可继续查询更新状态。</p>}
    {!starting && connected && upgrade === undefined && !statusError && !submitError && <p role="status">正在查询服务端更新状态…</p>}
    {active && upgrade && <p role="status">{upgrade.status === 'queued' ? '等待服务器执行更新' : phaseLabels[upgrade.phase] || '服务端正在更新'}…</p>}
    {upgrade?.status === 'done' && <p role="status">{otherTask ? '服务器上已有的更新已完成。' : '服务端更新已完成。'}</p>}
    {(upgrade?.status === 'failed' || upgrade?.status === 'interrupted') && <div className="inline-error" role="alert">
      {upgrade.status === 'interrupted' ? '服务端更新已中断，服务器没有记录最终结果。' : '服务端更新失败。'}
      {upgrade.error && <p>{upgrade.error} <ErrorLogLink failure={upgrade.failure}/></p>}
    </div>}
    {!starting && unconfirmedId.current && <div className="inline-error" role="alert">{retrySameTask ? '服务器暂未找到该任务，可使用同一编号重新提交。' : '尚未确认服务器是否已接收任务，正在按任务编号查询。'} {submitError && <ErrorLogLink message={submitError}/>}</div>}
    {statusError && <div className="inline-error" role="alert">暂时无法取得更新状态，将继续查询。 <ErrorLogLink message={statusError}/></div>}
  </div><footer>
    <button className="secondary" onClick={close}>关闭</button>
    {(upgrade !== undefined && !active) &&
      <button className="primary" disabled={!canStart || !connected || starting || !!statusError} onClick={() => void start()}>
        {retrySameTask ? '重新提交同一任务' : upgrade?.status === 'done' ? '再次更新' : '确认更新'}
      </button>}
  </footer></section></div>;
}
