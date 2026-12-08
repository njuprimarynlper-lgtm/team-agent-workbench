import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { BetaFeatureSettings } from '../shared/types';

export function betaFeatureStates(features: BetaFeatureSettings = {}) {
  return {
    sessionHandoff: !!features.sessionHandoff,
    subsessions: !!(features.subsessions ?? features.sessionHandoff),
  };
}

export function BetaFeaturesModal({ features, close, changed }: { features: BetaFeatureSettings; close: () => void; changed: () => Promise<void> }) {
  const [desired, setDesired] = useState(() => betaFeatureStates(features));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => setDesired(betaFeatureStates(features)), [features.sessionHandoff, features.subsessions]);

  const toggle = async (enabled: boolean) => {
    setDesired(current => ({ ...current, sessionHandoff: enabled }));
    setBusy(true);
    setError('');
    try {
      await window.workbench.call('beta.set', { feature: 'sessionHandoff', enabled });
      await changed();
    } catch (reason: any) {
      setError(reason.message);
      setDesired(betaFeatureStates(features));
    } finally { setBusy(false); }
  };

  return <div className="modal-backdrop"><section className="modal" role="dialog" aria-modal="true" aria-labelledby="beta-features-title">
    <header><h2 id="beta-features-title">Beta 功能</h2><button className="icon" aria-label="关闭窗口" onClick={close}><X size={19}/></button></header>
    <div className="modal-body">
      <p className="muted small">试用功能可分别开启或关闭，设置只作用于当前成员账号。</p>
      <div className="beta-feature"><div><strong>跨会话引用</strong><span className="badge">Beta</span>
        <p>手动选择同项目其他会话的摘要快照。已归属项目会自动补充其他会话的日志变化。</p>
        <p className="muted small">引用个人会话内容后，轨迹自动上传会关闭；如需共享轨迹，请先核对内容再手动上传。</p>
      </div><label className="beta-feature-toggle"><input type="checkbox" role="switch" aria-label="开启跨会话引用" checked={desired.sessionHandoff} disabled={busy} onChange={event => void toggle(event.target.checked)}/><span>{desired.sessionHandoff ? '已开启' : '未开启'}</span></label></div>
      {error && <div className="inline-error" role="alert">{error}</div>}
    </div><footer><button className="primary" disabled={busy} onClick={close}>完成</button></footer>
  </section></div>;
}
