import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { MemberUsageSummary, UsagePeriod } from '../shared/member-usage';
import { ErrorLogLink } from '../renderer/error-notice';
import { adminErrorMessage } from './failure';

const format = (count: number) => count.toLocaleString('zh-CN');

export function MemberUsageView({ enabled }: { enabled: boolean }) {
  const [period, setPeriod] = useState<UsagePeriod>('week');
  const [refresh, setRefresh] = useState(0);
  const [summary, setSummary] = useState<MemberUsageSummary>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(enabled);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    setLoading(true);
    setError('');
    setSummary(undefined);
    void window.admin.call<MemberUsageSummary>('usage.summary', period).then(result => {
      if (current) setSummary(result);
    }, reason => {
      if (current) setError(adminErrorMessage(reason, '读取使用统计'));
    }).finally(() => {
      if (current) setLoading(false);
    });
    return () => { current = false; };
  }, [enabled, period, refresh]);

  const members = [...(summary?.members || [])].sort((a, b) => b.tasks - a.tasks || a.username.localeCompare(b.username, 'zh-CN'));
  return <div className="people-page">
    <div className="page-title">
      <div><h1>使用统计</h1><p className="muted small">按北京时间汇总已上报的未分项目、个人项目和团队项目用量。每次手动提交计为一次 AI 任务，引导单列。</p></div>
      {enabled && <div className="row">
        <label className="row">任务统计范围<select value={period} onChange={event => setPeriod(event.target.value as UsagePeriod)}>
          <option value="today">今天</option><option value="week">本周</option><option value="last30">最近 30 天</option>
        </select></label>
        <button type="button" className="secondary compact" disabled={loading} onClick={() => setRefresh(value => value + 1)}><RefreshCw size={15}/>刷新</button>
      </div>}
    </div>
    {!enabled ? <p role="status" className="muted">连接并初始化中央节点后可查看团队使用统计。</p>
      : loading ? <p role="status" className="muted">正在读取使用统计…</p>
      : error ? <div role="alert" className="inline-error">{error} <ErrorLogLink message={error}/></div>
      : summary && <>
        <div className="admin-stats">
          <div><span>今日日活</span><strong>{format(summary.dailyActive)} 人</strong></div>
          <div><span>本周周活</span><strong>{format(summary.weeklyActive)} 人</strong></div>
          <div><span>AI 任务总量</span><strong>{format(summary.totalTasks)} 次</strong></div>
        </div>
        <section className="admin-table-card" aria-label="成员用量">
          <header><h3>成员用量</h3><span className="muted small">{summary.from} 至 {summary.today}</span></header>
          {members.length ? <div className="storage-table-scroll"><table>
            <thead><tr><th scope="col">成员</th><th scope="col" aria-sort="descending">AI 任务量</th><th scope="col">引导次数</th></tr></thead>
            <tbody>{members.map(member => <tr key={member.username}>
              <td>{member.name}{member.name !== member.username && <small className="muted">（{member.username}）</small>}</td>
              <td>{format(member.tasks)}</td><td>{format(member.steers)}</td>
            </tr>)}</tbody>
          </table></div> : <p className="muted">暂无成员</p>}
        </section>
      </>}
  </div>;
}
