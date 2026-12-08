import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ToolboxAgent } from '../src/core/toolbox-agent';
import { ToolboxCatalog } from '../src/core/toolbox-catalog';
import type { ToolboxAgentStart, ToolboxAgentSession } from '../src/core/toolbox-agent-driver';
import { toolboxAgentChoice } from '../src/shared/toolbox-agent';

async function until<T>(read: () => Promise<T>, check: (value: T) => boolean) {
  const limit = Date.now() + 5000;
  for (;;) {
    const value = await read();
    if (check(value)) return value;
    if (Date.now() >= limit) throw Error('Timed out waiting for an independent toolbox run');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

async function fixture(start: (spec: ToolboxAgentStart, hooks: { onProgress?: (text: string) => void }) => Promise<ToolboxAgentSession>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'toolbox-agent-test-'));
  const packageRoot = path.join(root, 'imported'), skill = path.join(packageRoot, 'skills', 'fixture');
  await fs.mkdir(skill, { recursive: true });
  await fs.writeFile(path.join(skill, 'SKILL.md'), '---\nname: fixture\ndescription: Isolated tool fixture\n---\nPACKAGE_MARKER');
  await fs.writeFile(path.join(packageRoot, 'toolbox.json'), JSON.stringify({ schemaVersion: 2, id: 'test.fixture', name: 'Fixture', version: '1.0.0' }));
  const catalog = new ToolboxCatalog(root);
  await catalog.importManifest(path.join(packageRoot, 'toolbox.json'));
  const deps = { catalog, drivers: { codex: { start }, claude: { start } },
    models: async (provider: 'codex' | 'claude') => ({ models: (provider === 'codex' ? ['test-model', 'default-choice', 'card-choice', 'run-choice'] : ['sonnet', 'opus']).map(id => ({ id, name: id })) }) };
  const runner = new ToolboxAgent(root, deps);
  const close = async () => { await runner.close(); await fs.rm(root, { recursive: true, force: true }); };
  return { root, runner, deps, close };
}

test('toolbox sends only explicit task inputs and keeps follow-ups in a single fresh run', async () => {
  const received: { spec: ToolboxAgentStart; prompts: string[]; closed: boolean }[] = [];
  const { root, runner, deps, close } = await fixture(async (spec, hooks) => {
    const execution = { spec, prompts: [] as string[], closed: false };
    received.push(execution);
    assert.match(await fs.readFile(path.join(spec.skill.directory, 'SKILL.md'), 'utf8'), /PACKAGE_MARKER/);
    await assert.rejects(fs.stat(spec.home), { code: 'ENOENT' });
    return { model: spec.model || 'default-engine-model', reasoningEffort: spec.effort, async send(text) {
      execution.prompts.push(text);
      hooks.onProgress?.('working');
      return 'RUN_RESULT_MARKER';
    }, async close() { execution.closed = true; } };
  });
  try {
    const handoff = path.join(root, 'handoff.md'), memory = path.join(root, 'agent-memory.md'), input = path.join(root, 'input.txt');
    await fs.writeFile(handoff, 'OTHER_WORKBENCH_MEMORY_MARKER');
    await fs.writeFile(memory, 'OTHER_AGENT_MEMORY_MARKER');
    await fs.writeFile(input, 'EXPLICIT_FILE_MARKER');
    const files = await runner.pick('window-1', [input]);
    const request = { cardId: 'test.fixture', entryId: 'fixture', text: 'FIRST_TASK', fileIds: files.map(file => file.id) };
    await assert.rejects(runner.start('window-2', request), /所选文件已失效/);
    await runner.configure(undefined, { provider: 'codex', model: 'default-choice' });
    await runner.configure(request.cardId, { provider: 'codex', model: 'card-choice' });
    await assert.rejects(runner.start('window-1', { ...request, choice: { provider: 'codex', model: 'unchecked-model' } }), /支持工具箱独立运行/);
    const initial = await runner.start('window-1', { ...request, choice: { provider: 'codex', model: 'run-choice', effort: 'low' } });
    const ready = await until(() => runner.get(initial.id), run => run.status === 'ready');
    assert.equal(ready.choice.model, 'run-choice');
    assert.deepEqual(ready.messages, [{ role: 'user', text: 'FIRST_TASK' }, { role: 'assistant', text: 'RUN_RESULT_MARKER' }]);
    assert.match(received[0].prompts[0], /^FIRST_TASK\n\n.*\n.*inputs\/1-input\.txt/);
    assert(!received[0].prompts[0].includes(root));
    assert.equal(await fs.readFile(path.join(received[0].spec.cwd, 'inputs', '1-input.txt'), 'utf8'), 'EXPLICIT_FILE_MARKER');
    await runner.followup(initial.id, 'SAME_RUN_FOLLOW_UP');
    await until(() => runner.get(initial.id), run => run.status === 'ready');
    assert.equal(received.length, 1);
    assert.equal(received[0].prompts[1], 'SAME_RUN_FOLLOW_UP');
    assert.equal((await runner.finish(initial.id)).status, 'completed');
    assert.equal(received[0].closed, true);
    await assert.rejects(fs.stat(received[0].spec.cwd), { code: 'ENOENT' });
    const second = await runner.start('window-1', { ...request, text: 'SECOND_TASK', fileIds: [] });
    const secondReady = await until(() => runner.get(second.id), run => run.status === 'ready');
    assert.equal(secondReady.choice.model, 'card-choice');
    assert.notEqual(received[0].spec.home, received[1].spec.home);
    assert.deepEqual(received[1].prompts, ['SECOND_TASK']);
    assert.equal((await runner.options(request.cardId)).defaults.model, 'default-choice');
    assert.equal(await fs.readFile(handoff, 'utf8'), 'OTHER_WORKBENCH_MEMORY_MARKER');
    assert.equal(await fs.readFile(memory, 'utf8'), 'OTHER_AGENT_MEMORY_MARKER');
    const restarted = new ToolboxAgent(root, deps);
    assert.equal((await restarted.get(second.id)).status, 'interrupted');
    assert.equal((await restarted.get(initial.id)).status, 'completed');
  } finally { await close(); }
});

test('toolbox cancellation aborts the active driver and cleans its local snapshot', async () => {
  let workspace = '', terminated = false;
  const { runner, close } = await fixture(async spec => {
    workspace = spec.cwd;
    return { model: 'test-model', async close() { terminated = true; }, send(_text, signal) {
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    } };
  });
  try {
    const run = await runner.start('window-1', { cardId: 'test.fixture', entryId: 'fixture', text: 'Cancel me', fileIds: [] });
    await until(() => runner.get(run.id), value => value.progress === 'Agent 正在处理任务…');
    assert.equal((await runner.cancel(run.id)).status, 'canceled');
    assert.equal(terminated, true);
    await assert.rejects(fs.stat(workspace), { code: 'ENOENT' });
    await assert.rejects(runner.followup(run.id, 'Cannot resume'), /无法继续追问/);
  } finally { await close(); }
});

test('toolbox sends Claude Code choices to its own driver and keeps Codex as a separate default', async () => {
  const { runner, deps, close } = await fixture(async () => { throw Error('The Codex driver should not start'); });
  deps.drivers.claude.start = async spec => {
    assert.equal(spec.model, 'opus');
    assert.equal(spec.effort, 'high');
    let model = 'opus';
    return { get model() { return model; }, reasoningEffort: 'high', async close() {},
      async send(input) { assert.equal(input, 'CLAUDE_ONLY'); model = 'claude-opus-runtime'; return 'CLAUDE_REPLY'; } };
  };
  try {
    const first = await runner.options('test.fixture');
    assert.deepEqual(first.providers.map(provider => provider.id), ['codex', 'claude']);
    assert.equal(toolboxAgentChoice.safeParse({ provider: 'cursor' }).success, false);
    assert.equal(toolboxAgentChoice.safeParse({ provider: 'claude', effort: 'ultra' }).success, false);
    await runner.configure('test.fixture', { provider: 'claude', model: 'opus', effort: 'high' });
    const reopened = await runner.options('test.fixture');
    assert.deepEqual(reopened.defaults, { provider: 'codex' });
    assert.deepEqual(reopened.card, { provider: 'claude', model: 'opus', effort: 'high' });
    const run = await runner.start('window-1', { cardId: 'test.fixture', entryId: 'fixture', text: 'CLAUDE_ONLY', fileIds: [] });
    assert.equal(run.choice.provider, 'claude');
    const ready = await until(() => runner.get(run.id), item => item.status === 'ready');
    assert.equal(ready.choice.model, 'claude-opus-runtime');
    assert.equal(ready.messages.at(-1)?.text, 'CLAUDE_REPLY');
  } finally { await close(); }
});
