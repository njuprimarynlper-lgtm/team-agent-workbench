import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AgentRuntime } from '../src/core/agents';
import { codexPermissionParams, cursorPermissionArgs } from '../src/core/permissions';
import type { AgentSession } from '../src/shared/types';

test('background permission presets cannot inherit preparation or full-access settings', () => {
  assert.equal(codexPermissionParams({ purpose: 'background', permissionMode: 'full' }).sandbox, 'read-only');
  assert.deepEqual(cursorPermissionArgs({ purpose: 'background', permissionMode: 'inherit' }), ['acp']);
});

for (const { provider, withTool } of [
  { provider: 'codex', withTool: false }, { provider: 'cursor', withTool: false }, { provider: 'codex', withTool: true },
] as const) test(provider + (withTool ? ': only the scoped material tool is available to the current thread' : ': background protocol requests read-only mode and refuses tools without notifying the user'), { timeout: 6000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-background-protocol-'));
  const s: AgentSession = { id: randomUUID(), title: '后台', purpose: 'background', provider, cwd: root, status: 'idle', messages: [], sources: [], approvals: [], autoUpload: false, createdAt: '', handoffPath: path.join(root, 'unused.md') };
  let complete!: () => void, notifications = 0;
  const done = new Promise<void>(resolve => { complete = resolve; });
  let reads = 0;
  const tool = withTool ? {
    spec: { name: 'read_trace_material', description: 'Read selected local material', inputSchema: { type: 'object' } },
    read(input: unknown) { reads++; assert.deepEqual(input, { path: 'local.json' }); return 'material'; },
  } : undefined;
  const runtime = new AgentRuntime(s, path.resolve('tests/fixtures/background-agent.mjs'), { changed: () => {}, event: () => {}, done: complete, needsApproval: () => { notifications++; } }, undefined, { TEST_BACKGROUND_PROVIDER: provider }, undefined, false, false, undefined, tool);
  try {
    await runtime.ensureStarted(); await runtime.prompt('仅返回 JSON'); await done;
    assert.equal(s.error, undefined); assert.equal(notifications, 0); assert.equal(s.approvals.length, 0);
    const response = JSON.parse(s.messages.filter(m => m.role === 'assistant').map(m => m.text).join(''));
    assert.deepEqual(response, withTool ? {
      refused: true, materialRead: { success: true, contentItems: [{ type: 'inputText', text: 'material' }] },
    } : { refused: true });
    assert.equal(reads, withTool ? 1 : 0);
    assert.equal(s.nativeId, 'background-thread');
  } finally { await runtime.close(); assert(root.startsWith(path.join(os.tmpdir(), 'wb-background-protocol-'))); await fs.rm(root, { recursive: true, force: true }); }
});
