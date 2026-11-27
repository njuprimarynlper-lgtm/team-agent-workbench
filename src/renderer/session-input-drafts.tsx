import { contextualError } from './contextual-error';
import React, { useSyncExternalStore } from 'react';
import type { SessionInput } from '../shared/types';

const emptyInput: SessionInput = { text: '', sourceIds: [], answers: {}, capabilities: [] };
const loginRetryDelays = [300, 500, 750, 1000, 1500, 2000, 2500, 2500];
const saveFailure = (error: unknown) => contextualError(error, { domain: 'local', operation: '保存输入草稿' }, {
  STORAGE_FULL: '草稿没保存：这台电脑的磁盘已满。请先保留此窗口，释放空间后再保存草稿。',
  FILE_ACCESS_DENIED: '草稿没保存：Windows 不允许写入草稿文件。请先保留此窗口，检查文件权限后再保存。',
  UNCLASSIFIED_FAILURE: '这次没能保存草稿。输入还在这个窗口里，请先保留窗口，再试一次保存。',
});
/** Account-view scoped: a keystroke notifies only the matching composer. */
export class SessionInputDrafts {
  private listeners = new Map<string, Set<() => void>>();
  private errors = new Map<string, string>();
  private revisions = new Map<string, number>();
  private statusListeners = new Set<() => void>();
  unsavedCount() { return this.errors.size; }
  subscribeStatus(listener: () => void) { this.statusListeners.add(listener); return () => { this.statusListeners.delete(listener); }; }
  private pending = new Map<string, Promise<void>>();
  private saves = new Map<string, () => Promise<unknown>>();
  constructor(readonly inputs: Record<string, SessionInput> = {}, private onError?: (id: string, error: string) => void) {}
  read(id: string, initial?: SessionInput) { return this.inputs[id] || initial || emptyInput; }
  subscribe(id: string, listener: () => void) {
    const listeners = this.listeners.get(id) || new Set(); this.listeners.set(id, listeners); listeners.add(listener);
    return () => { listeners.delete(listener); if (!listeners.size) this.listeners.delete(id); };
  }
  private emit(id: string) { this.listeners.get(id)?.forEach(listener => listener()); this.statusListeners.forEach(listener => listener()); }
  error(id: string) { return this.errors.get(id) || ''; }
  private setError(id: string, error: string) {
    if (this.error(id) === error) return;
    if (error) this.errors.set(id, error); else this.errors.delete(id);
    this.emit(id); this.onError?.(id, error);
  }
  retainUnsettled() {
    for (const id of Object.keys(this.inputs)) if (!this.pending.has(id) && !this.errors.has(id)) {
      delete this.inputs[id]; this.saves.delete(id);
    }
  }
  private async retryLogin(save: () => Promise<unknown>, current: () => boolean) {
    for (let attempt = 0; current(); attempt++) {
      try {
        await save();
        return;
      } catch (error) {
        if (!current()) return;
        if ((error as Error).message === '正在登录，请等待账号切换完成' && attempt < loginRetryDelays.length) {
          await new Promise(resolve => setTimeout(resolve, loginRetryDelays[attempt]));
          continue;
        }
        throw error;
      }
    }
  }
  private async persist(id: string, revision: number, save: () => Promise<unknown>) {
    try {
      await this.retryLogin(save, () => this.revisions.get(id) === revision);
      if (this.revisions.get(id) === revision) this.setError(id, '');
    } catch (error) {
      if (this.revisions.get(id) === revision) this.setError(id, saveFailure(error));
      throw error;
    }
  }
  private track(id: string, revision: number, save: () => Promise<unknown>) {
    const pending = this.persist(id, revision, save);
    this.pending.set(id, pending);
    void pending.finally(() => { if (this.pending.get(id) === pending) this.pending.delete(id); }).catch(() => {});
    return pending;
  }
  async flush(id: string, save: () => Promise<unknown>) {
    let revision = this.revisions.get(id);
    try {
      while (this.pending.has(id)) {
        try { await this.pending.get(id); }
        catch (error) { if (this.revisions.get(id) === revision) throw error; }
        revision = this.revisions.get(id);
      }
      if (this.errors.has(id) && revision !== undefined) await this.track(id, revision, this.saves.get(id)!);
      await this.retryLogin(save, () => this.revisions.get(id) === revision);
      if (this.revisions.get(id) === revision) this.setError(id, '');
    } catch (error) {
      if (revision !== undefined && this.revisions.get(id) === revision) this.setError(id, saveFailure(error));
      throw error;
    }
  }
  write(id: string, input: SessionInput, save: () => Promise<unknown>) {
    const revision = (this.revisions.get(id) || 0) + 1; this.revisions.set(id, revision);
    this.inputs[id] = input; this.setError(id, ''); this.emit(id);
    this.saves.set(id, save);
    void this.track(id, revision, save).catch(() => {});
  }
}

export function useSessionInputDraft(drafts: SessionInputDrafts, id: string, initial?: SessionInput) {
  const read = () => drafts.read(id, initial), readError = () => drafts.error(id);
  const input = useSyncExternalStore(listener => drafts.subscribe(id, listener), read, read);
  const error = useSyncExternalStore(listener => drafts.subscribe(id, listener), readError, readError);
  return { input, error };
}

export function SessionInputDraft({ drafts, id, initial, children }: {
  drafts: SessionInputDrafts; id: string; initial?: SessionInput;
  children: (input: SessionInput, error: string) => React.ReactNode;
}) {
  const { input, error } = useSessionInputDraft(drafts, id, initial);
  return <>{children(input, error)}</>;
}


/** Only the save-error count subscribes globally; typing still updates its own composer. */
export function InputDraftSaveStatus({ drafts, children }: { drafts: SessionInputDrafts; children: React.ReactNode }) {
  const count = useSyncExternalStore(listener => drafts.subscribeStatus(listener), () => drafts.unsavedCount(), () => drafts.unsavedCount());
  return count ? <span className="inline-error">{count} 份输入草稿未保存</span> : <>{children}</>;
}
