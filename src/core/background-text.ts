import fs from 'node:fs/promises';
import { logsFor, accountLogScope, redactLogText } from './logging';
import { recordCodexSizeRejection } from './codex-guard-logging';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AgentSession, Message } from '../shared/types';
import { AgentRuntime, type AgentHooks, type BackgroundReadTool } from './agents';
import { ClaudeRuntime } from './claude-runtime';
import { prepareCodexStorage } from './codex-storage';
import { resolveProvider } from './providers';

export type TextTask = (session: AgentSession, prompt: string, signal: AbortSignal) => Promise<string>;
export type BackgroundTextConversation = { ask(prompt: string, signal: AbortSignal): Promise<string>; close(): Promise<void> };

export function backgroundAnswer(messages: Message[]) {
  const assistant = messages.filter(message => message.role === 'assistant');
  // Native Codex may emit commentary or a superseded partial answer before its
  // final item. Only the final answer is the structured result of this task.
  return assistant.findLast(message => message.phase === 'final_answer')?.text
    ?? assistant.filter(message => message.phase !== 'commentary').map(message => message.text).join('\n');
}

// Background conversations are ephemeral and never inherit an existing work-session thread.
export function backgroundTextConversation(root: string, parent: AgentSession, providerPath: (s: AgentSession) => string,
  environment: (s: AgentSession) => NodeJS.ProcessEnv, requestGuardEnabled: () => boolean = () => false, certificateFile?: () => string, readTool?: BackgroundReadTool, timeoutMs = 120_000): BackgroundTextConversation {
  const id = randomUUID(), cwd = path.join(root, 'background', id);
  const session: AgentSession = {
    id, title: '后台资料判断', purpose: 'background', provider: parent.provider,
    model: parent.model, reasoningEffort: parent.reasoningEffort, relayAccount: parent.relayAccount, networkRoute: parent.networkRoute,
    cwd, createdAt: new Date().toISOString(), status: 'idle', messages: [], sources: [], approvals: [],
    autoUpload: false, handoffPath: path.join(cwd, 'unused.md'),
  };
  type PendingTurn = { start: number; resolve: (text: string) => void; reject: (error: Error) => void };
  let pending: PendingTurn | undefined;
  let runtime: AgentRuntime | ClaudeRuntime | undefined;
  let preparing: Promise<AgentRuntime | ClaudeRuntime> | undefined;
  let stopping: Promise<void> | undefined;
  let closed = false;
  const canceled = () => new Error('后台任务已取消');
  const hooks: AgentHooks = {
    changed: () => {}, event: () => {},
    requestSizeRejected: data => recordCodexSizeRejection(root, data, { sessionId: parent.id, projectId: parent.binding?.project.id, route: parent.networkRoute }),
    done: () => {
      if (!pending) return;
      const answer = backgroundAnswer(session.messages.slice(pending.start));
      if (session.error) pending.reject(new Error(session.error));
      else if (answer.trim()) pending.resolve(answer);
      else pending.reject(new Error('后台 CLI 没有返回结果'));
    },
    needsApproval: () => pending?.reject(new Error('后台任务不能请求工具权限')),
  };
  const prepare = async () => {
    await fs.mkdir(cwd, { recursive: true });
    const executable = await resolveProvider(session.provider, providerPath(session));
    const storage = session.provider === 'codex' ? await prepareCodexStorage(path.join(root, 'background-storage'), session) : undefined;
    if (closed) throw canceled();
    runtime = session.provider === 'claude'
      ? new ClaudeRuntime(session, executable, hooks, environment(session))
      : new AgentRuntime(session, executable, hooks, storage, environment(session), undefined, false, requestGuardEnabled(), certificateFile, readTool);
    await runtime.ensureStarted();
    return runtime;
  };
  const close = () => {
    closed = true;
    pending?.reject(canceled());
    return stopping ||= (async () => {
      try { await runtime?.close(); }
      finally {
        await preparing?.catch(() => {});
        if (preparing) await fs.rm(cwd, { recursive: true, force: true }).catch(() => {});
      }
    })();
  };
  const ask = async (prompt: string, signal: AbortSignal) => {
    if (closed || signal.aborted) throw canceled();
    if (pending) throw new Error('后台会话已有正在运行的任务');
    const scope = accountLogScope(root, { sessionId: parent.id, projectId: parent.binding?.project.id, operationId: randomUUID(), origin: 'background', provider: parent.provider, route: parent.networkRoute });
    const started = performance.now();
    logsFor(root).record('workflow', 'background.task', scope, { outcome: 'started' });
    const result = new Promise<string>((resolve, reject) => { pending = { start: session.messages.length, resolve, reject }; });
    const turn = pending!;
    const cancel = () => { turn.reject(canceled()); void close().catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    const timeout = setTimeout(() => { turn.reject(new Error('后台文本任务超时')); void close().catch(() => {}); }, timeoutMs);
    const submit = async () => {
      const agent = await (preparing ||= prepare());
      if (closed || signal.aborted) throw canceled();
      if (!await agent.prompt(prompt)) throw new Error(session.error || '后台 CLI 未接受任务');
    };
    const submitted = submit().catch(error => { turn.reject(error); throw error; });
    try {
      const [answer] = await Promise.all([result, submitted]);
      logsFor(root).record('workflow', 'background.task', scope, { outcome: 'succeeded', durationMs: performance.now() - started });
      return answer;
    } catch (error) {
      logsFor(root).record('diagnostic', 'background.task', scope, { level: 'error', outcome: signal.aborted ? 'canceled' : 'failed', detail: redactLogText(error), durationMs: performance.now() - started });
      throw error;
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
      pending = undefined;
    }
  };
  return { ask, close };
}

export function backgroundTextTask(root: string, providerPath: (s: AgentSession) => string,
  environment: (s: AgentSession) => NodeJS.ProcessEnv, requestGuardEnabled: () => boolean = () => false, certificateFile?: () => string): TextTask {
  return async (parent, prompt, signal) => {
    const conversation = backgroundTextConversation(root, parent, providerPath, environment, requestGuardEnabled, certificateFile);
    try { return await conversation.ask(prompt, signal); }
    finally { await conversation.close(); }
  };
}
