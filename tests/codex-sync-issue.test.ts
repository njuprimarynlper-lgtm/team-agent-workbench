import test from 'node:test';
import assert from 'node:assert/strict';
import { codexSyncIssue, canCreateCodexSyncSession } from '../src/shared/codex-sync';
import { publicErrorState } from '../src/main/public-failures';

test('only confirmed native history failures offer a fresh synchronized session', () => {
  const history = ['failed to scan paginated model context lineage: cutoff byte offset is past the source rollout', 'missing source rollout', '同标识但内容不同', '找不到完整的 Codex 会话记录，不能把文字记录当作原生会话继续同步', 'failed to prepare paginated fork: missing projection state'];
  for (const message of history) assert.equal(canCreateCodexSyncSession(codexSyncIssue(Error(message))), true, message);
  for (const message of ['请保存并退出 Codex 桌面版', 'Unauthorized 401', 'EACCES: permission denied', 'ECONNREFUSED', 'unknown backend error', 'thread/start 超时', 'WebSocket connection closed']) assert.equal(canCreateCodexSyncSession(codexSyncIssue(Error(message))), false, message);
  assert.equal(codexSyncIssue({ failure: { outcome: 'unknown' }, message: history[0] }).reason, 'pending');
  assert.equal(codexSyncIssue(Error('登录状态已失效')).reason, 'login');
});

test('legacy native errors retain the history diagnosis after public error sanitization', () => {
  const result = publicErrorState({ provider: 'codex', purpose: 'work', createdAt: '2026-12-02', desktopSyncError: 'failed to read thread: C:\\private\\rollout.jsonl: cutoff byte offset is past the source rollout' }, 'snapshot');
  assert.equal(canCreateCodexSyncSession((result as any).codexSyncIssue), true);
  assert.doesNotMatch(result.desktopSyncError, /private|cutoff byte/);
});
