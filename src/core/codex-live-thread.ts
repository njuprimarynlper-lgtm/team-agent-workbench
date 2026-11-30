import type { Message } from '../shared/types';
import { assistantMessagePhase } from '../shared/message-phase';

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
