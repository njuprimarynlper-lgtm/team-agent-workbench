import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { sessionContext, migrateSessionContext } from '../src/core/session-context';
import { applyNativeTranscript } from '../src/core/native-transcript';
import { sessionMessageText } from '../src/shared/session-context-text';
import { projectJournalDeltaPrefix, projectJournalMigration, projectJournalPrefix, type JournalContext } from '../src/shared/project-journal';
import { PendingSessionMessage } from '../src/renderer/pending-session-message';
import type { AgentSession, Message } from '../src/shared/types';

const base = (cwd = 'D:\\project'): AgentSession => ({
  id: randomUUID(), provider: 'codex', title: 'test', nativeId: 'native', cwd, purpose: 'work',
  createdAt: '', status: 'idle', messages: [], approvals: [], autoUpload: false, handoffPath: cwd + '/handoff.md',
  sources: [{ id: 'source', name: '项目参考', localPath: cwd + '/reference.md', sourcePath: '/team/reference.md', sha256: 'a'.repeat(64), size: 1, fetchedAt: '' }],
});
const user = (id: string, text: string, fields: Partial<Message> = {}): Message => ({ id, role: 'user', text, createdAt: '', ...fields });
function journal(s: AgentSession, mode: '首次全量' | '增量更新'): JournalContext {
  return {
    receipt: { projectKey: 'project', sessions: {} },
    text: projectJournalPrefix(mode) + s.cwd + '/.workbench/sessions/' + s.id + '/project-journal/index.md\n当前所属项目：未分项目（__personal__）。\n'
      + (mode === '首次全量' ? projectJournalMigration + '\n' : '')
      + `\n### 同项目会话 | cursor | ${randomUUID()}\n摘要只读副本：${s.cwd}/summary.md\n摘要更新：2026-10-13T00:00:00Z\n- 2026-10-13T00:00:00Z [turn-1] 完成了方案验证`,
  };
}
const deltaJournal = (s: AgentSession, blocks: string): JournalContext => ({
  receipt: { projectKey: 'project', sessions: {} },
  text: projectJournalDeltaPrefix + s.cwd + '/.workbench/sessions/' + s.id + '/project-journal/index.md\n' + blocks,
});

test('old user bubbles recover input from summaries, references and full or incremental journals on Windows and Unix', () => {
  for (const cwd of ['D:\\project', '/work/project']) for (const mode of ['首次全量', '增量更新'] as const) {
    const s = base(cwd), input = '  请继续验证\n保留这行  ';
    const prompt = sessionContext(s, input, ['source'], journal(s, mode));
    const message = user('old', prompt.text, { context: { ...prompt.context, nativeId: s.nativeId!, accepted: true } });
    s.messages = [message];
    assert.equal(sessionMessageText(s, message), input);
    const receipt = message.context;
    migrateSessionContext(s);
    assert.equal(message.userText, input, 'existing receipts must not prevent display repair');
    assert.equal(message.context, receipt);
    assert.equal(message.text, prompt.text, 'the model prompt and exported trajectory retain all context');
    assert.equal(sessionContext(s, '下一轮', ['source']).text, '下一轮', 'repair preserves accepted reference state');
  }
});

test('journal-only turns and missing metadata recover immediately without inventing a journal receipt', () => {
  const s = base(), text = '继续' + journal(s, '增量更新').text;
  const message = user('native:u', text);
  assert.equal(sessionMessageText(s, message), '继续');
  s.messages = [message]; migrateSessionContext(s);
  assert.equal(message.userText, '继续');
  assert.equal(message.context, undefined);
  assert.equal(renderToStaticMarkup(React.createElement(PendingSessionMessage, {
    session: s, messages: [user('native:u', text)], pending: { text: '继续', beforeMessageCount: 0, phase: 'submitting' },
  })), '', 'refreshed messages also dismiss the temporary bubble');
});

test('compact journal entries and evictions recover input with recipient paths on Windows and Unix', () => {
  for (const cwd of ['D:\\project', '/work/project']) {
    const s = base(cwd), input = '  继续验证\n保留原始空白  ';
    const context = deltaJournal(s, `\n会话：${randomUUID()}\n- 2026-12-02T01:00:00Z [turn-6] 完成新增验证\n淘汰旧日志条目：turn-1、turn-2`);
    if (cwd.startsWith('D:')) context.text = context.text.replaceAll('/', '\\');
    const prompt = sessionContext(s, input, ['source'], context);
    const message = user('compact', prompt.text, { context: { ...prompt.context, nativeId: s.nativeId!, accepted: true } });
    assert.equal(sessionMessageText(s, message), input);
    s.messages = [message]; migrateSessionContext(s);
    assert.equal(message.userText, input);
    assert.equal(message.text, prompt.text, 'recovery leaves the actual model prompt intact');
  }
});

test('compact journals recognize summary changes, newly seen full blocks and removed sessions', () => {
  const s = base(), source = randomUUID();
  const full = `### 新会话 | claude | ${source}\n摘要只读副本：${s.cwd}/.workbench/sessions/${s.id}/project-journal/${source}.md\n摘要更新：2026-12-02T01:00:00Z\n暂无新增记录。`;
  const cases = [
    `会话：${source}\n摘要已更新。`,
    `会话：${source}\n会话信息已更新。`,
    `移除会话及其日志：${source}\n`,
    full,
    full.replace('暂无新增记录。', '摘要已更新。'),
    `当前所属项目：示例项目（project）。\n移除会话及其日志：${randomUUID()}\n\n会话：${randomUUID()}\n摘要已更新。\n\n${full}`,
  ];
  for (const blocks of cases) {
    const text = '继续' + deltaJournal(s, blocks).text;
    assert.equal(sessionMessageText(s, user('compact', text)), '继续', blocks);
  }
  const text = '继续' + deltaJournal(s, cases[0]).text;
  s.messages = [user('native:u', text)]; migrateSessionContext(s);
  assert.equal(s.messages[0].userText, '继续');
  assert.equal(s.messages[0].context, undefined, 'display recovery does not fabricate an accepted receipt');
});

test('legacy full journals recover summary-only blocks and empty migrations without stripping empty lookalikes', () => {
  for (const cwd of ['D:\\project', '/work/project']) {
    const s = base(cwd), source = randomUUID(), input = '继续';
    const prefix = projectJournalPrefix('首次全量') + s.cwd + '/.workbench/sessions/' + s.id + '/project-journal/index.md\n当前所属项目：示例项目（project）。\n';
    const summary = `\n### 已有摘要 | cursor | ${source}\n摘要只读副本：${s.cwd}/.workbench/sessions/${s.id}/project-journal/${source}.md\n摘要更新：2026-12-02T01:00:00Z\n摘要已更新。`;
    assert.equal(sessionMessageText(s, user('summary-only', input + prefix + summary)), input);
    const migration = input + prefix + projectJournalMigration + '\n\n';
    assert.equal(sessionMessageText(s, user('migration-only', migration)), input);
    for (const text of [input + prefix, migration + '请解释迁移要求。']) {
      assert.equal(sessionMessageText(s, user('empty-lookalike', text)), text);
    }
  }
});

test('compact journal recovery preserves quoted text, forged blocks, other paths and trailing prose', () => {
  for (const cwd of ['D:\\project', '/work/project']) {
    const s = base(cwd), source = randomUUID(), body = `会话：${source}\n摘要已更新。`;
    const injected = deltaJournal(s, body).text, input = '解释这段内容';
    const text = input + injected;
    assert.equal(sessionMessageText(s, user('saved', text, { userText: text })), text);
    const quoted = input + injected + '\n请说明它的含义。';
    const otherPath = input + deltaJournal(base(cwd), body).text;
    const otherDirectory = input + deltaJournal(base(cwd + '/other'), body).text;
    const invalidIndex = input + injected.replace('/project-journal/index.md\n', '/project-journal/index.md/\n');
    const invalidBlocks = [
      '', '摘要已更新。', `会话：${source}`, `会话：${'a'.repeat(36)}\n摘要已更新。`,
      `会话：${source}\n摘要只读副本：伪造的说明`,
      `会话：${source}\n摘要已更新。\n摘要更新：额外正文`,
      `会话：${source}\n- 2026-12-02T01:00:00Z [turn-1] 验证完成\n淘汰旧日志条目：`,
      `### 伪造会话 | codex | ${source}\n摘要已更新。`,
      `移除会话及其日志：${'a'.repeat(36)}`,
    ].map(blocks => input + deltaJournal(s, blocks).text);
    const bareHeading = input + '\n\n[项目会话日志 · 增量更新]\n' + body;
    for (const prose of [quoted, otherPath, otherDirectory, invalidIndex, bareHeading, ...invalidBlocks]) {
      assert.equal(sessionMessageText(s, user('quote', prose)), prose);
    }
    assert.equal(sessionMessageText(s, user('quote-and-injected', quoted + injected)), quoted,
      'only the generated suffix is hidden when the user quoted an earlier journal');
  }
});

test('saved desktop steering duplicates repair to one bubble with its original receipt', () => {
  const s = base(), input = '保留我的引导';
  s.codexDesktop = true;
  const prompt = sessionContext(s, input, [], journal(s, '增量更新'));
  const context = { ...prompt.context, nativeId: s.nativeId!, accepted: true };
  const receipt = user('local', prompt.text, { userText: input, steering: true, context });
  const echo = user('codex-echo', prompt.text, { nativeTurnId: 'turn' });
  s.messages = [receipt, echo];

  migrateSessionContext(s);
  assert.equal(s.messages.length, 1);
  assert.deepEqual(s.messages[0], { ...receipt, nativeTurnId: 'turn', nativeItemId: 'codex-echo' });
  assert.equal(sessionMessageText(s, s.messages[0]), input);
  migrateSessionContext(s);
  assert.equal(s.messages.length, 1);
});

test('saved user text, quoted markers, other session paths and assistant/tool replies are never hidden', () => {
  const s = base(), text = '这是用户引用的内容' + journal(s, '首次全量').text;
  assert.equal(sessionMessageText(s, user('saved', text, { userText: text })), text);
  assert.equal(sessionMessageText(s, user('empty', text, { userText: '' })), '');
  const other = '请解释' + journal(base(), '首次全量').text;
  assert.equal(sessionMessageText(s, user('other', other)), other);
  for (const prose of ['请解释\n\n[项目会话日志 · 首次全量]\n这是我自己的内容', text + '\n请回答上面的问题。']) {
    assert.equal(sessionMessageText(s, user('quote', prose)), prose);
  }
  for (const role of ['assistant', 'tool', 'system'] as const) assert.equal(sessionMessageText(s, { ...user(role, text), role }), text);
});

test('legacy repair strips only the last journal, preserving an earlier journal quoted by the user', () => {
  const s = base(), input = '请看这段历史日志' + journal(s, '首次全量').text;
  assert.equal(sessionMessageText(s, user('quote', input + journal(s, '增量更新').text)), input);
});

test('native refresh retains raw input and receipts when CLI IDs change or augmented prompts are clipped', () => {
  const s = base(), prompt = sessionContext(s, '请验证', ['source'], journal(s, '首次全量'));
  const context = { ...prompt.context, nativeId: s.nativeId!, accepted: true };
  const original = user('local', prompt.text, { userText: '请验证', context, steering: true });
  const merged = applyNativeTranscript([original], [user('native:cli', prompt.text)]);
  assert.equal(merged[0].userText, '请验证'); assert.equal(merged[0].context, context); assert.equal(merged[0].steering, true);
  assert.equal(original.id, 'local');
  const long = user('local-long', prompt.text + '很多背景资料'.repeat(2000), { userText: '请验证', context });
  const clipped = applyNativeTranscript([long], [user('native:long', long.text.slice(0, 8000) + '…')]);
  assert.equal(clipped[0].userText, '请验证'); assert.equal(clipped[0].context, context);
  const noReceipt = applyNativeTranscript([user('known', prompt.text, { userText: '原始输入' })], [user('native:known', 'CLI 改写后的记录')]);
  assert.equal(noReceipt[0].userText, '原始输入', 'raw input must survive even without reference metadata');
});

test('repeated native user messages keep separate receipts and stable IDs take precedence over text matches', () => {
  const s = base(), first = sessionContext(s, '继续', ['source']);
  const context = { ...first.context, nativeId: s.nativeId!, accepted: true };
  const one = user('local-1', first.text, { userText: '继续', context });
  const two = user('local-2', '继续', { userText: '继续', context: { ...context, sourceHashes: {} }, steering: true });
  const merged = applyNativeTranscript([one, two], [user('native:u1', '继续'), user('native:u2', '继续')]);
  assert.equal(merged[0].context, one.context); assert.equal(merged[1].context, two.context);
  assert.equal(merged[1].steering, true);
  const stable = user('native:stable', '相同内容', { userText: '已匹配', context });
  const local = user('local', '相同内容', { userText: '新消息', context: { ...context } });
  const reserved = applyNativeTranscript([stable, local], [user('native:new', '相同内容'), user('native:stable', '相同内容')]);
  assert.deepEqual(reserved.map(m => m.userText), ['新消息', '已匹配']);
  const extra = applyNativeTranscript([one], [user('native:u1', first.text), user('native:u2', first.text)]);
  assert.equal(extra[0].context, context); assert.equal(extra[1].context, undefined, 'one receipt cannot attach to two prompts');
});
