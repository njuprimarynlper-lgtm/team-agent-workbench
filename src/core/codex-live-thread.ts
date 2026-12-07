import type { AgentSession, Message } from '../shared/types';
import { assistantMessagePhase } from '../shared/message-phase';
import type { AgentRpc } from './rpc';

const key = (message: Message) => message.nativeItemId || message.id.replace(/^native:/, '');

/** Join a workbench steer receipt to its Codex user-message echo. */
export function reconcileCodexSteering(messages: Message[]): Message[] {
  const receipts = new Map<string, { message: Message; index: number }[]>();
  const linked = new Map<Message, Message>(), echoes = new Set<Message>();
  for (const [index, message] of messages.entries()) {
    if (message.role !== 'user') continue;
    if (message.steering && !message.nativeItemId && message.context?.accepted === true) {
      const candidates = receipts.get(message.text) || [];
      candidates.push({ message, index });
      receipts.set(message.text, candidates);
      continue;
    }
    if (message.steering || !message.nativeTurnId || message.context?.accepted) continue;
    const receipt = receipts.get(message.text)?.find(({ message: candidate, index: candidateIndex }) =>
      !linked.has(candidate) && (candidate.nativeTurnId
        ? candidate.nativeTurnId === message.nativeTurnId
        // Legacy receipts lack a turn ID. Require the stored pair to be adjacent.
        : candidateIndex + 1 === index && candidate.createdAt <= message.createdAt))?.message;
    if (!receipt) continue;
    linked.set(receipt, { ...receipt, nativeItemId: key(message), nativeTurnId: message.nativeTurnId });
    echoes.add(message);
  }
  return linked.size ? messages.filter(message => !echoes.has(message)).map(message => linked.get(message) || message) : messages;
}
function sharedItem(item: any): Pick<Message, 'role' | 'text' | 'phase' | 'kind'> | undefined {
  if (item.type === 'userMessage') return { role: 'user', text: (item.content || []).filter((part: any) => part.type === 'text').map((part: any) => part.text || '').join('\n') };
  if (item.type === 'agentMessage') return { role: 'assistant', text: item.text || '', phase: assistantMessagePhase(item.phase) };
  if (item.type === 'plan') return { role: 'assistant', text: item.text || '', kind: 'plan' };
  if (item.type === 'commandExecution') return { role: 'tool', text: '$ ' + item.command + '\n' + (item.aggregatedOutput || '') };
}

/** Merge authoritative items without deleting local input receipts or newer streamed text. */
export function mergeSharedThread(existing: Message[], thread: any): Message[] {
  existing = reconcileCodexSteering(existing);
  const items: { item: any; turnId?: string }[] = (Array.isArray(thread?.turns) ? thread.turns : [])
    .flatMap((turn: any) => Array.isArray(turn.items) ? turn.items.map((item: any) => ({ item, turnId: turn.id })) : []).slice(-300);
  const used = new Set<Message>(), merged: Message[] = [];
  const byId = new Map(existing.map(message => [key(message), message]));
  const reserved = new Set(items.map(({ item }) => byId.get(String(item?.id))).filter(Boolean));
  for (const { item, turnId } of items) {
    if (!item?.id) continue;
    const display = sharedItem(item);
    if (!display) continue;
    const { role, text, phase, kind } = display;
    const previous = byId.get(String(item.id)) || (role === 'user' ? existing.find(message =>
      message.role === 'user' && !used.has(message) && !reserved.has(message) && message.text === text
      && (!message.steering || !message.nativeItemId && (!message.nativeTurnId || message.nativeTurnId === turnId))) : undefined);
    if (previous) used.add(previous);
    const keepNewer = previous && role !== 'user' && item.status !== 'completed' && previous.text.length > text.length;
    merged.push({ ...previous, id: previous?.id || String(item.id), nativeItemId: String(item.id), ...(role === 'user' && turnId ? { nativeTurnId: turnId } : {}), role, text: keepNewer ? previous.text : text, createdAt: previous?.createdAt || new Date().toISOString(), ...(phase ? { phase } : {}), ...(kind ? { kind } : {}) });
  }
  const ids = new Set(merged.map(key));
  return [...merged, ...existing.filter(message => !used.has(message) && !ids.has(key(message)))];
}

type Checkpoint = NonNullable<AgentSession['codexHistoryCheckpoint']>;
type HistoryItem = NonNullable<ReturnType<typeof sharedItem>> & { id: string; createdAt?: string };
type HistoryTurn = { id: string; status: string; items: HistoryItem[] };
type ItemAnchor = { type: 'item'; itemId: string };
type ActiveHistory = { turnId: string; anchor: ItemAnchor; items: HistoryItem[] };
export type CodexHistoryUpdate = {
  status?: string;
  turns: HistoryTurn[];
  checkpoint: Checkpoint;
  activeTurnId?: string;
  activeHistory?: ActiveHistory;
};

const terminal = (status: string) => ['completed', 'interrupted', 'failed'].includes(status);
const unsupported = (error: any) => error?.code === -32601 || /unknown method|unknown variant .thread\/|method not found/i.test(error?.message || '');
const timestamp = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 8.64e15 ? new Date(value).toISOString() : undefined;

export async function readLocalCodexHistory(rpc: Pick<AgentRpc, 'request'>, threadId: string,
  saved: Checkpoint | undefined, active: ActiveHistory | undefined, checkAnchor: boolean, current: () => boolean): Promise<CodexHistoryUpdate | undefined> {
  const confirmed = saved?.threadId === threadId ? saved.completedTurnIds : [];
  const positions = new Map(confirmed.map((id, index) => [id, index]));
  let prefixLength = 0;
  let status: string | undefined;
  let activeHistory: ActiveHistory | undefined;
  const turns: HistoryTurn[] = [];
  const request = (method: string, params: object) => rpc.request(method, { threadId, ...params }, 15000);
  const readPage = async function* (method: string, params: object, start?: ItemAnchor) {
    const seen = new Set<string>();
    let cursor: string | ItemAnchor | undefined = start;
    while (current()) {
      const page = await request(method, { ...params, ...(cursor ? { cursor } : {}) });
      if (!current()) return;
      if (!Array.isArray(page?.data)) throw new Error('Codex 未返回有效的同步分页');
      yield page.data;
      if (page.nextCursor == null) return;
      cursor = page.nextCursor;
      if (typeof cursor !== 'string' || !cursor || seen.has(cursor)) throw new Error('Codex 同步分页没有前进');
      seen.add(cursor);
    }
  };
  const addTurn = (turn: any) => {
    if (typeof turn?.id !== 'string' || !turn.id || typeof turn.status !== 'string') throw new Error('Codex 未返回有效的同步轮次');
    const index = terminal(turn.status) ? positions.get(turn.id) : undefined;
    const anchor = index !== undefined;
    const readAnchor = anchor && (checkAnchor || index < confirmed.length - 1);
    if (anchor) prefixLength = readAnchor ? index : index + 1;
    if (!anchor || readAnchor) turns.push({ id: turn.id, status: turn.status, items: [] });
    return { anchor, include: !anchor || readAnchor };
  };
  const addItem = (turn: HistoryTurn, item: any, createdAt?: string) => {
    if (!item?.id || typeof item.type !== 'string' || item.type === 'reasoning') return;
    const display = sharedItem(item) || (item.type === 'contextCompaction'
      ? { role: 'system' as const, text: '上下文已压缩' }
      : { role: 'tool' as const, text: JSON.stringify(item, null, 2) });
    if (item.type === 'commandExecution' && typeof item.exitCode === 'number') display.text += '\n退出码：' + item.exitCode;
    turn.items.push({ ...display, id: String(item.id), createdAt });
  };
  const listTurns = async (withItems: boolean) => {
    const seen = new Set<string>();
    for await (const data of readPage('thread/turns/list', { limit: withItems ? 1 : 32, sortDirection: 'desc', itemsView: withItems ? 'full' : 'notLoaded' })) {
      for (const turn of data) {
        const { anchor, include } = addTurn(turn);
        if (seen.has(turn.id)) throw new Error('Codex 同步轮次发生变化，请重新读取');
        seen.add(turn.id);
        if (withItems && include) {
          if (!Array.isArray(turn.items) || (turn.itemsView && turn.itemsView !== 'full')) throw new Error('Codex 未返回完整的同步轮次');
          for (const item of turn.items) addItem(turns.at(-1)!, item, timestamp(turn.startedAt * 1000));
        }
        if (anchor) return;
      }
    }
  };
  const listItems = async (turn: HistoryTurn, prior?: ActiveHistory) => {
    turn.items = prior?.items.slice() ?? [];
    let anchor = prior?.anchor, confirmedCount = turn.items.length, incomplete = false;
    // A single unusually large item can use the transport fallback without
    // sharing its message budget with neighboring items.
    for await (const data of readPage('thread/items/list', { turnId: turn.id, limit: 1, sortDirection: 'asc' }, anchor)) {
      for (const row of data) {
        if (row?.turnId !== turn.id || !row.item?.id) throw new Error('Codex 返回了其他轮次的同步条目');
        addItem(turn, row.item, timestamp(row.startedAtMs ?? row.completedAtMs));
        if (typeof row.completedAtMs !== 'number') incomplete = true;
        if (!incomplete) {
          anchor = { type: 'item', itemId: String(row.item.id) };
          confirmedCount = turn.items.length;
        }
      }
    }
    if (turn.status === 'inProgress' && anchor) activeHistory = { turnId: turn.id, anchor, items: turn.items.slice(0, confirmedCount) };
  };
  let paginated = true;
  try { await listTurns(false); }
  catch (error) { if (!unsupported(error)) throw error; paginated = false; }
  if (paginated) {
    try {
      for (const turn of turns) {
        const prior = !checkAnchor && active?.turnId === turn.id ? active : undefined;
        try { await listItems(turn, prior); }
        catch (error: any) {
          // The native backend may invalidate the item anchor after a replay.
          if (!prior || error?.code !== -32602 || unsupported(error)) throw error;
          await listItems(turn);
        }
      }
    } catch (error) {
      if (!unsupported(error)) throw error;
      turns.length = 0; prefixLength = 0; activeHistory = undefined;
      await listTurns(true);
    }
  } else {
    // Older servers can only return a full snapshot. The local transport
    // still enforces its own message limit.
    turns.length = 0; prefixLength = 0;
    if (!current()) return;
    const { thread } = await request('thread/read', { includeTurns: true });
    if (thread?.id !== threadId || !Array.isArray(thread.turns)) throw new Error('Codex 未返回当前会话的同步记录');
    status = thread.status?.type;
    for (const turn of [...thread.turns].reverse()) {
      const { anchor, include } = addTurn(turn);
      if (include) for (const item of turn.items || []) addItem(turns.at(-1)!, item, timestamp(turn.startedAt * 1000));
      if (anchor) break;
    }
  }
  if (!current()) return;
  if (paginated) {
    const { thread } = await request('thread/read', { includeTurns: false });
    if (thread?.id !== threadId || !thread.status?.type) throw new Error('Codex 未返回当前会话的同步状态');
    status = thread.status.type;
  }
  if (!current()) return;
  turns.reverse();
  const activeTurnId = turns.findLast(turn => turn.status === 'inProgress')?.id;
  if (activeTurnId) status = 'active';
  return { turns, status, activeTurnId, activeHistory, checkpoint: { threadId, completedTurnIds: [...confirmed.slice(0, prefixLength), ...turns.filter(turn => terminal(turn.status)).map(turn => turn.id)] } };
}

export function mergeLocalCodexHistory(existing: Message[], update: CodexHistoryUpdate, previous?: Checkpoint): Message[] {
  existing = reconcileCodexSteering(existing);
  const received = new Map(update.turns.map(turn => [turn.id, turn]));
  const retained = new Set([...update.checkpoint.completedTurnIds, ...received.keys()]);
  const sameThread = previous?.threadId === update.checkpoint.threadId;
  const removed = new Set(sameThread ? previous.completedTurnIds.filter(id => !retained.has(id)) : []);
  const items = new Map(existing.map(message => [key(message), message]));
  const used = new Set<Message>();
  const reserved = new Set(update.turns.flatMap(turn => turn.items.map(item => item.id)));
  const byTurn = new Map<string, Message[]>(), receipts = new Map<string, Message[]>();
  for (const message of existing) {
    if (message.nativeTurnId) {
      const siblings = byTurn.get(message.nativeTurnId);
      if (siblings) siblings.push(message); else byTurn.set(message.nativeTurnId, [message]);
    }
    if (message.role === 'user' && !message.nativeItemId && !reserved.has(key(message)) && message.context?.accepted !== false) {
      const matches = receipts.get(message.text);
      if (matches) matches.push(message); else receipts.set(message.text, [message]);
    }
  }
  const recovered: Message[] = [];
  const now = new Date().toISOString();
  const ids = new Set<string>();
  for (const turn of update.turns) {
    const completed = terminal(turn.status);
    for (const item of turn.items) {
      if (ids.has(item.id)) continue;
      ids.add(item.id);
      const prior = items.get(item.id) || (item.role === 'user' ? receipts.get(item.text)?.find(message => !used.has(message)
        && (!message.nativeTurnId || message.nativeTurnId === turn.id || !sameThread && !message.steering)) : undefined);
      if (prior) used.add(prior);
      const text = prior && item.role !== 'user' && !completed && prior.text.length > item.text.length ? prior.text : item.text;
      const phase = item.phase ?? prior?.phase, kind = item.kind ?? prior?.kind;
      if (prior && prior.nativeItemId === item.id && prior.nativeTurnId === turn.id && prior.text === text && prior.phase === phase && prior.kind === kind) recovered.push(prior);
      else recovered.push({ ...prior, id: prior?.id || item.id, nativeItemId: item.id, nativeTurnId: turn.id, role: item.role, text,
        createdAt: prior?.createdAt || item.createdAt || now, ...(phase ? { phase } : {}), ...(kind ? { kind } : {}) });
    }
    for (const message of byTurn.get(turn.id) || []) {
      if (used.has(message) || reserved.has(key(message))) continue;
      used.add(message);
      if (!completed || !message.nativeItemId) recovered.push(message);
    }
  }
  const discarded = (message: Message) => !!message.nativeTurnId && (removed.has(message.nativeTurnId)
    || sameThread && ['idle', 'notLoaded'].includes(update.status || '') && !retained.has(message.nativeTurnId));
  const first = existing.findIndex(message => used.has(message) || discarded(message));
  const kept = existing.filter(message => !used.has(message) && !discarded(message));
  return first === -1 ? [...kept, ...recovered] : [...kept.slice(0, first), ...recovered, ...kept.slice(first)];
}
