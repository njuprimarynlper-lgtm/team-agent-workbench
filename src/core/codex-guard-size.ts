import type { ResponseBody } from './codex-guard-history';

const itemKinds = () => ({ user: 0, assistant: 0, instructions: 0, toolCalls: 0, toolOutputs: 0, reasoning: 0, other: 0 });
type ItemKind = keyof ReturnType<typeof itemKinds>;
type LargestItem = { index: number; kind: ItemKind; bytes: number; tool?: string; imageCount?: number; imageBytes?: number };

export type GuardSizeDiagnostic = {
  kind: 'inference' | 'compact';
  threadId?: string;
  turnId?: string;
  budgetBytes: number;
  inputBytes: number;
  activeBytes: number;
  fixedBytes: number;
  candidateBytes: number;
  active: ReturnType<typeof itemKinds>;
  largest: LargestItem[];
};

export type RejectedSize = Pick<GuardSizeDiagnostic, 'inputBytes' | 'activeBytes' | 'fixedBytes' | 'candidateBytes'> & {
  body: ResponseBody;
  activeStart: number;
};

const toolCall = (item: any) => item?.type === 'function_call' || item?.type === 'custom_tool_call';
const toolName = (name: unknown) => typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(name)
  && !/^(?:sk-|eyJ)/i.test(name) ? name : undefined;
const nativeId = (id: unknown) => typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? id : undefined;

function itemKind(item: any): ItemKind {
  if (toolCall(item)) return 'toolCalls';
  if (item?.type === 'function_call_output' || item?.type === 'custom_tool_call_output') return 'toolOutputs';
  if (item?.type === 'reasoning') return 'reasoning';
  if (!item?.type || item.type === 'message') {
    if (item?.role === 'user' || item?.role === 'assistant') return item.role;
    if (item?.role === 'system' || item?.role === 'developer') return 'instructions';
  }
  return 'other';
}

export function describeRejectedSize(size: RejectedSize, kind: GuardSizeDiagnostic['kind'], budgetBytes: number, thread: unknown, turn: unknown): GuardSizeDiagnostic {
  const { body, activeStart, inputBytes, activeBytes, fixedBytes, candidateBytes } = size;
  const active = itemKinds(), largest: LargestItem[] = [];
  const calls = new Map<string, string>();
  const items = body.input || [];
  for (const [index, item] of items.entries()) {
    if (toolCall(item) && typeof item.call_id === 'string') {
      const name = toolName(item.name);
      if (name) calls.set(item.call_id, name);
    }
    if (index < activeStart) continue;
    const kind = itemKind(item), bytes = Buffer.byteLength(JSON.stringify(item));
    active[kind] += bytes;
    if (largest.length === 3 && bytes <= largest[2].bytes) continue;
    const tool = kind === 'toolCalls' || kind === 'toolOutputs' ? calls.get(item.call_id) : undefined;
    const parts = kind === 'toolOutputs' ? item.output : item?.content;
    const images = Array.isArray(parts) ? parts.filter(part => part?.type === 'input_image' || part?.type === 'image') : [];
    largest.push({ index, kind, bytes, ...(tool ? { tool } : {}),
      ...(images.length ? { imageCount: images.length, imageBytes: images.reduce((total, part) => total + Buffer.byteLength(JSON.stringify(part)), 0) } : {}) });
    largest.sort((a, b) => b.bytes - a.bytes);
    if (largest.length > 3) largest.pop();
  }
  // Only mapped identifiers and counters leave the guard. The parsed request
  // never reaches the logging callback.
  return { kind, threadId: nativeId(thread), turnId: nativeId(turn), budgetBytes, inputBytes, activeBytes, fixedBytes, candidateBytes, active, largest };
}
