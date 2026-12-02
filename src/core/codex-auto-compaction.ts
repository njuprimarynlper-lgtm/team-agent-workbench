import type { AgentRpc } from './rpc';
import type { CodexRequestGuard, GuardUploadCheck } from './codex-request-guard';

export type AutoCompactionResult = { status: 'completed' | 'failed' | 'uncertain' | 'closed'; message?: string; turnId?: string };
type Job = {
  previousTurnId?: string; turnId?: string; itemCompleted: boolean; turnCompleted: boolean;
  acknowledged: boolean; manual: boolean; itemSeen?: boolean; error?: string; resolve: (result: AutoCompactionResult) => void; timer: ReturnType<typeof setTimeout>;
};

/** Per native thread, including borrowed forks. */
export class CodexAutoCompaction {
  private job?: Job;
  private disabled = false;
  private closed = false;
  private uncertain?: Job;
  private finishedTurns = new Set<string>();
  private detachCheck?: () => void;
  constructor(readonly guard: CodexRequestGuard | undefined, private rpc: AgentRpc, private threadId: () => string | undefined,
    private timeoutMs = 10 * 60_000, beforeUpload?: GuardUploadCheck) {
    if (beforeUpload) this.detachCheck = guard?.beforeUpload((threadId, body) =>
      threadId === this.threadId() ? beforeUpload(threadId, body) : undefined);
  }
  get active() { return !!this.job; }
  get activeTurnId() { return this.job?.manual && !this.job.itemSeen ? undefined : this.job?.turnId; }
  canStartAutomatic() { return !this.job && !this.closed && !this.disabled && !this.uncertain; }
  startAutomatic(previousTurnId: string) { return this.startJob(false, previousTurnId); }
  startManual() { return this.startJob(true); }
  private startJob(manual: boolean, previousTurnId?: string): Promise<AutoCompactionResult> | undefined {
    if (!this.canStartAutomatic()) return;
    const threadId = this.threadId();
    if (!threadId) return;
    let resolve!: Job['resolve'];
    const result = new Promise<AutoCompactionResult>(done => { resolve = done; });
    const label = manual ? '手动压缩' : '自动压缩';
    const job: Job = { previousTurnId, acknowledged: false, itemCompleted: false, turnCompleted: false, manual, resolve,
      timer: setTimeout(() => {
        if (this.job !== job) return;
        // An RPC timeout does not cancel native work. Keep a barrier until the
        // turn is confirmed stopped; never send another turn into that window.
        const turnId = this.activeTurnId;
        this.complete({ status: 'uncertain', message: `${label}未能确认结束，后续消息已暂停；请稍后再发送或重新连接会话。` });
        if (turnId) void this.rpc.request('turn/interrupt', { threadId, turnId }, 5000).catch(() => {});
      }, this.timeoutMs) };
    this.job = job;
    void this.rpc.request('thread/compact/start', { threadId }, Math.min(this.timeoutMs, 60_000)).then(() => {
      job.acknowledged = true;
    }, error => {
      if (this.job !== job) return;
      // A structured JSON-RPC rejection before any turn started is definitive.
      // Transport errors and timeouts may have happened after native acceptance.
      const rejected = typeof error?.code === 'number' && !job.turnId;
      if (error?.code === -32601) this.disabled = true;
      this.complete({ status: rejected ? 'failed' : 'uncertain', message: rejected
        ? (manual && error.code === -32601 ? '当前 Codex CLI 不支持原生压缩，请更新 CLI 后重试。' : `本次${label}未执行，后续请求继续使用大小保护。`)
        : `${label}的执行状态尚未确认，后续消息已暂停；请重新连接会话后继续。` });
    });
    return result;
  }
  /** Called before normal turn accounting or rendering. The compact RPC's empty
   * acknowledgement is not completion; both native lifecycle events are needed. */
  handle(method: string, p: any): boolean {
    if ((p.threadId || p.thread?.id) !== this.threadId()) return false;
    const turnId = p.turnId || p.turn?.id;
    if (this.finishedTurns.has(turnId)) return /^(turn\/|item\/|error$)/.test(method);
    const job = this.job;
    if (!job) {
      if (this.uncertain && /^(turn\/|item\/|error$)/.test(method)) {
        if (turnId && turnId === this.uncertain.previousTurnId) return true;
        if ((method === 'turn/started' || p.item?.type === 'contextCompaction') && turnId) this.uncertain.turnId ||= turnId;
        if (method === 'turn/completed' && turnId && turnId === this.uncertain.turnId) {
          this.remember(turnId); this.uncertain = undefined;
        }
        return true;
      }
      return false;
    }
    if (!/^(turn\/|item\/|error$)/.test(method)) return false;
    if (turnId && turnId === job.previousTurnId) return true; // duplicate original completion
    if (method === 'turn/started' && turnId) job.turnId ||= turnId;
    if (p.item?.type === 'contextCompaction' && turnId) {
      job.turnId ||= turnId;
      if (turnId === job.turnId) job.itemSeen = true;
    }
    if (!turnId || turnId !== job.turnId) return true;
    if (method === 'error' && !p.willRetry) job.error = p.error?.message;
    if (method === 'item/completed' && p.item?.type === 'contextCompaction') job.itemCompleted = true;
    if (method === 'turn/completed') {
      job.turnCompleted = true;
      if (p.turn?.error || p.turn?.status !== 'completed') {
        const detail = p.turn?.error?.message || job.error;
        this.complete({ status: 'failed', message: `原生 compact 未完成${detail ? '：' + detail : '；后续请求继续使用大小保护。'}` }); return true;
      }
    }
    if (job.itemCompleted && job.turnCompleted) this.complete({ status: 'completed' });
    return true;
  }
  private remember(turnId?: string) {
    if (turnId) this.finishedTurns.add(turnId);
    if (this.finishedTurns.size > 32) this.finishedTurns.delete(this.finishedTurns.values().next().value!);
  }
  private complete(result: AutoCompactionResult) {
    const job = this.job; if (!job) return;
    clearTimeout(job.timer); this.job = undefined;
    if (result.status === 'uncertain') this.uncertain = job;
    else this.remember(job.turnId);
    job.resolve({ ...result, turnId: job.turnId });
  }
  async assertReady() {
    if (this.closed) throw new Error('上下文压缩所属的 CLI 连接已关闭，请重新连接会话');
    if (this.job) throw new Error('正在压缩上下文，消息可加入等待队列');
    if (!this.uncertain) return;
    // Require a known native turn as well as acknowledgement before trusting an
    // idle read: an accepted but not yet started operation may still be queued.
    const uncertain = this.uncertain;
    if (uncertain.acknowledged && uncertain.turnId) {
      const state = await this.rpc.request('thread/read', { threadId: this.threadId() }, 5000);
      if (this.closed) throw new Error('CLI 连接已关闭，请重新连接会话');
      if (!this.uncertain) return;
      if (['idle', 'notLoaded'].includes(state.thread?.status?.type)) {
        this.remember(this.uncertain?.turnId); this.uncertain = undefined; return;
      }
    }
    throw new Error('尚未确认上下文压缩已结束，请稍后重试或重新连接会话。');
  }
  async cancel() {
    const turnId = this.activeTurnId;
    if (turnId) await this.rpc.request('turn/interrupt', { threadId: this.threadId(), turnId }, 5000);
    // Before turn/started, closing the runtime is the only reliable cancellation.
    return !!turnId;
  }
  close() {
    this.closed = true; this.detachCheck?.();
    this.complete({ status: 'closed' });
  }
}
