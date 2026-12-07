export type CodexSyncReason = 'history-conflict' | 'history-incomplete' | 'history-unsupported' | 'login' | 'connection' | 'environment' | 'pending';
export interface CodexSyncIssue { reason: CodexSyncReason; at: string }

/** Offer a new session only for a positive history diagnosis. Transport and
 * unrecognized errors must never imply that another thread will fix them. */
export function codexSyncIssue(error: unknown, at = new Date().toISOString()): CodexSyncIssue {
  const value = error as any;
  const message = [typeof error === 'string' ? error : value?.message, value?.originalMessage, value?.cause?.message].filter(Boolean).join('\n');
  const code = String(value?.code || value?.cause?.code || '');
  let reason: CodexSyncReason = 'environment';
  if (value?.failure?.outcome === 'unknown' || value?.outcome === 'unknown' || /超时|未能确认|尚未确认|没收到确认|结果未知|unknown outcome|timed? out|timeout|connection (?:lost|closed|reset)|socket hang up|websocket.*closed|连接中断|连接已关闭/i.test(message) || /^(?:ECONNRESET|ETIMEDOUT|EPIPE)$/.test(code)) reason = 'pending';
  else if (/EACCES|EPERM|permission denied|access denied|拒绝访问|权限|未检测到.*桌面版|未安装|联动入口|更新.*桌面版/i.test(message + ' ' + code)) reason = 'environment';
  else if (/未登录|尚未登录|登录.*(?:失效|过期)|unauthorized|not authenticated|authentication required|token.*expired|\b401\b/i.test(message)) reason = 'login';
  else if (/同标识但内容不同|同名但内容不同|会话记录已改变|两端.*历史.*冲突/i.test(message)) reason = 'history-conflict';
  else if (/cutoff byte offset is past the source rollout|reverse JSONL scan end is past the file|missing source rollout|invalid paginated history lineage|来源历史不完整|找不到完整的 Codex|缺少完整的 Codex|原会话记录与会话标识不一致|原会话标识无效|原 Codex 会话标识无效|找不到原 Codex 会话记录|原 Codex 会话记录未找到|原会话记录.*未找到/i.test(message)) reason = 'history-incomplete';
  else if (/source rollout is not paginated|missing projection state|unsupported.*(?:history|rollout)|(?:history|rollout).*unsupported/i.test(message)) reason = 'history-unsupported';
  else if (/普通方式运行|退出.*Codex|后台.*(?:不可用|未接|未连接)|backend.*unavailable|ECONNREFUSED|连接.*失效/i.test(message + ' ' + code)) reason = 'connection';
  return { reason, at };
}

export const canCreateCodexSyncSession = (issue?: CodexSyncIssue) => !!issue && ['history-conflict', 'history-incomplete', 'history-unsupported'].includes(issue.reason);

export function codexSyncNotice(issue: CodexSyncIssue) {
  const history = canCreateCodexSyncSession(issue);
  const messages: Record<CodexSyncReason, { title: string; message: string; label: string; action: string }> = {
    'history-conflict': { title: '当前会话无法同步', message: '两端会话历史存在冲突，无法安全接入。原有对话已保留。', label: '同步未完成', action: '新建同步会话' },
    'history-incomplete': { title: '当前会话无法同步', message: '会话引用的来源历史不完整，无法恢复。原有对话已保留。', label: '同步未完成', action: '新建同步会话' },
    'history-unsupported': { title: '当前会话无法同步', message: '当前会话的原生历史无法恢复。原有对话已保留。', label: '同步未完成', action: '新建同步会话' },
    login: { title: '请先恢复账号登录', message: '当前 Codex 登录状态不可用。请在“网络与登录”完成登录检查后，再重试同步。', label: '同步待处理', action: '网络与登录' },
    connection: { title: '请先重新连接 Codex 桌面版', message: 'Codex 桌面版尚未接入联动后台。请保存工作并退出桌面版，再重试连接。', label: '同步待连接', action: '重试连接' },
    environment: { title: '请先处理同步条件', message: '当前连接或运行条件尚不满足同步要求。请查看下方提示或日志，处理后重试。', label: '同步待处理', action: '重试同步' },
    pending: { title: '本次同步结果尚未确认', message: '请先检查原会话的同步状态，避免重复创建会话。', label: '同步待确认', action: '检查同步状态' },
  };
  return { ...messages[issue.reason], canCreate: history };
}
