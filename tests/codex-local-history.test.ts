import test from 'node:test';
import assert from 'node:assert/strict';
import { localHistoryCandidates, type ResponseBody } from '../src/core/codex-guard-history';

function msg(role: string, content: string, turnId?: string) {
  return { type: 'message', role, content, ...(turnId && { internal_chat_message_metadata_passthrough: { turn_id: turnId } }) };
}
function reasoning(id: string) {
  return { type: 'reasoning', id, content: null, summary: [{ type: 'summary_text', text: 'finding ' + id }], encrypted_content: 'cipher ' + id };
}
const candidates = (input: any[], extra: ResponseBody = {}) => [...localHistoryCandidates({ ...extra, input })].map(c => c.input!);

test('the first local candidate preserves five complete turns, the active turn and readable old summaries in chronological position', () => {
  const developer = msg('developer', 'instructions');
  const turns = Array.from({ length: 8 }, (_, i) => [msg('user', 'question ' + i), reasoning(String(i)), msg('assistant', 'answer ' + i)]);
  const current = [msg('user', 'current', 'current'), reasoning('active'), msg('assistant', 'progress', 'current'), msg('user', 'steer', 'current')];
  const body = { instructions: 'system', tools: [{ name: 'test' }], input: [developer, ...turns.flat(), ...current] };
  const source = JSON.stringify(body);
  const all = [...localHistoryCandidates(body)];
  assert(all.length > 1 && all.length <= 8);
  const first = all[0].input!;
  assert.equal(all[0].tools, body.tools);
  assert.equal(all[0].instructions, body.instructions);
  assert.equal(first[0], developer);
  assert.deepEqual(first.slice(-19), [...turns.slice(-5).flat(), ...current]);
  assert.equal(first[1], turns[0][0]);
  assert.equal(first[2].type, 'message'); assert.equal(first[2].role, 'assistant');
  assert.match(first[2].content[0].text, /历史推理摘要.*\nfinding 0/u);
  assert.equal(first[3], turns[0][2]);
  assert(!JSON.stringify(first).includes('cipher 2'));
  for (const c of all) assert.deepEqual(c.input!.slice(-current.length), current);
  assert.equal(JSON.stringify(body), source);
});

test('unknown reasoning fields, point-in-time configuration, unknown media and system messages stay pinned even in the smallest candidate', () => {
  const pinned = [
    { ...reasoning('text'), content: [{ type: 'reasoning_text', text: 'must keep' }] },
    { ...reasoning('empty-array'), content: [] }, { ...reasoning('future'), future_attribute: 123 },
    { ...reasoning('pending'), status: 'in_progress' }, { ...reasoning('unknown-status'), status: null },
    { ...reasoning('metadata'), internal_chat_message_metadata_passthrough: { turn_id: 'old', extra: true } },
    { type: 'configuration_update', text: 'settings' }, msg('system', 'system message'),
    { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'image', future_attribute: true }] },
    msg('user', '<subagent_notification>notice</subagent_notification>')
  ];
  const active = msg('user', 'current', 'new');
  const all = candidates([msg('user', 'old', 'old'), reasoning('removable'), ...pinned, msg('assistant', 'old done', 'old'), active]);
  assert(all.length > 0);
  for (const input of all) {
    assert.deepEqual(input.filter(i => pinned.includes(i)), pinned);
    assert.equal(input.at(-1), active);
  }
});

test('a call with a late return in the current turn protects the complete initiating turn and all intervening items', () => {
  const call = { type: 'function_call', name: 'lookup', call_id: 'x', arguments: '{}' };
  const result = { type: 'function_call_output', call_id: 'x', output: 'reply' };
  const joined = [msg('user', 'request', 'open'), reasoning('needed'), call, msg('assistant', 'pending', 'open'),
    msg('user', 'follow-up', 'active'), result, reasoning('current')];
  const before = [msg('user', 'old task', 'old'), reasoning('old'), msg('assistant', 'old done', 'old')];
  const all = candidates([...before, ...joined]);
  assert(all.length > 0);
  for (const input of all) assert.deepEqual(input.slice(-joined.length), joined);
  const unfinished = joined.filter(item => item !== result);
  for (const input of candidates([...before, ...unfinished])) assert.deepEqual(input.slice(-unfinished.length), unfinished);
});

test('metadata-free steering, references and inconsistent tool histories cannot cause partial replay', () => {
  const active = [msg('user', 'active'), { ...msg('assistant', 'progress'), phase: 'commentary' }, reasoning('partial'), msg('user', 'steer')];
  const past = [msg('user', 'past'), reasoning('old'), msg('assistant', 'done')];
  const input = [...past, ...active];
  for (const result of candidates(input)) assert.deepEqual(result.slice(-active.length), active);
  assert.deepEqual(candidates(active), []);
  assert.deepEqual(candidates(input, { previous_response_id: 'resp1' }), []);
  assert.deepEqual(candidates(input, { conversation: { id: 'c' } }), []);
  assert.deepEqual(candidates([...input, { type: 'item_reference', id: 'x' }]), []);
  assert.deepEqual(candidates([...input, { type: 'function_call_output', call_id: 'missing', output: 'orphan' }]), []);
  assert.deepEqual(candidates([...input, { type: 'function_call', call_id: 'x', arguments: '{}' },
    { type: 'custom_tool_call_output', call_id: 'x', output: 'mismatched kind' }]), []);
});

test('a rollout beginning in a partial tool exchange retains both ends ahead of its first safe turn boundary', () => {
  const partial = [reasoning('partial prefix'), { type: 'custom_tool_call', call_id: 'x', name: 'print', input: 'x' },
    msg('user', 'follow-up', 'first'), { type: 'custom_tool_call_output', call_id: 'x', output: 'printed' }, msg('assistant', 'done', 'first')];
  const closed = [msg('user', 'closed', 'second'), reasoning('old'), msg('assistant', 'done', 'second')];
  const all = candidates([...partial, ...closed, msg('user', 'latest', 'third')]);
  assert(all.length > 0);
  for (const input of all) assert.deepEqual(input.slice(0, partial.length), partial);
});

test('validated old images are a final fallback; paired results, active images and explicitly unfinished calls retain their boundaries', () => {
  const image = { type: 'input_image', image_url: 'old' };
  const oldImage = { type: 'message', role: 'user', content: [image] };
  const call = { type: 'function_call', call_id: 'finished', name: 'inspect', arguments: '{}' };
  const result = { type: 'function_call_output', call_id: 'finished', output: [image] };
  const unfinishedCall = { ...call, call_id: 'pending', status: 'in_progress' };
  const unfinishedResult = { ...result, call_id: 'pending' };
  const current = { type: 'message', role: 'user', content: [{ ...image, image_url: 'current' }] };
  const all = candidates([oldImage, reasoning('earlier'), call, result, unfinishedCall, unfinishedResult, msg('assistant', 'done'), current]);
  assert(all.length > 1);
  assert(all[0].includes(oldImage) && all[0].includes(result));
  assert(!all.at(-1)!.includes(oldImage) && !all.at(-1)!.includes(result));
  for (const input of all) {
    assert.equal(input.includes(call), input.includes(result));
    assert(input.includes(unfinishedCall) && input.includes(unfinishedResult));
    assert.equal(input.at(-1), current);
  }
});
