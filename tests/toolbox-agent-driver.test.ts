import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createCodexToolboxDriver } from '../src/core/toolbox-agent-driver';

const executable = async () => path.join(process.cwd(), 'tests', 'fixtures', 'toolbox-agent.mjs');

async function fixture(root: string) {
  const cwd = path.join(root, 'workspace'), home = path.join(root, 'home');
  const sourceHome = path.join(root, 'source');
  const directory = path.join(cwd, 'package', 'skills', 'fixture-skill');
  await fs.mkdir(directory, { recursive: true });
  await fs.mkdir(path.join(cwd, 'inputs'));
  await fs.mkdir(path.join(sourceHome, 'memories'), { recursive: true });
  await fs.writeFile(path.join(sourceHome, 'memories', 'MEMORY.md'), 'PERSONAL_MEMORY_MARKER');
  await fs.writeFile(path.join(sourceHome, 'AGENTS.md'), 'PERSONAL_INSTRUCTIONS_MARKER');
  await fs.writeFile(path.join(sourceHome, 'config.toml'), '[features]\nmemories = true\n');
  await fs.writeFile(path.join(cwd, 'inputs', 'data.txt'), '出现在明确选中的文件');
  await fs.writeFile(path.join(directory, 'SKILL.md'), '---\nname: fixture-skill\ndescription: a sample\n---\nPACKAGED_SKILL_MARKER');
  const driver = createCodexToolboxDriver({ executable, sourceHome });
  return { driver, sourceHome, cwd, home, skill: { name: 'fixture-skill', directory }, mcpServers: [{ id: 'example.server', url: 'http://127.0.0.1:12345/mcp' }] };
}

test('independent Codex loads the packaged Skill and exposes only run-local file reads', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'toolbox-driver-test-'));
  try {
    const { driver, ...run } = await fixture(root);
    const progress: string[] = [];
    const session = await driver.start({ ...run, model: 'fixture-model', effort: 'low' }, { onProgress: text => progress.push(text) });
    try {
      const signal = new AbortController().signal;
      assert.equal(session.model, 'fixture-model');
      assert.equal(session.reasoningEffort, 'low');
      const first = JSON.parse(await session.send('FIRST_RUN_INPUT', signal));
      assert.match(first.input[0].text, /PACKAGED_SKILL_MARKER/);
      assert.match(first.input[0].text, /FIRST_RUN_INPUT/);
      assert.doesNotMatch(first.input[0].text, /PERSONAL_.*_MARKER/);
      assert.deepEqual(first.input[1], { type: 'skill', name: 'fixture-skill', path: await fs.realpath(path.join(run.skill.directory, 'SKILL.md')) });
      assert.equal(JSON.parse(first.visible.contentItems[0].text).text, '出现在明确选中的文件');
      assert.equal(first.outside.success, false);
      const followup = JSON.parse(await session.send('FOLLOW_UP_INPUT', signal));
      assert.equal(followup.historyLength, 2);
      assert.equal(followup.input[0].text, 'FOLLOW_UP_INPUT');
      assert.deepEqual(progress, ['进度', '\n正在读取本次运行的文件…\n', '\n正在读取本次运行的文件…\n',
        '进度', '\n正在读取本次运行的文件…\n', '\n正在读取本次运行的文件…\n']);
    } finally { await session.close(); }
    const fresh = await driver.start({ ...run, home: path.join(root, 'new-home') });
    try {
      const result = JSON.parse(await fresh.send('NEW_RUN', new AbortController().signal));
      assert.equal(result.historyLength, 1);
      assert.doesNotMatch(result.input[0].text, /FIRST_RUN_INPUT|FOLLOW_UP_INPUT/);
    } finally { await fresh.close(); }
    assert.match(await fs.readFile(path.join(run.sourceHome, 'memories', 'MEMORY.md'), 'utf8'), /^PERSONAL_MEMORY_MARKER$/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('independent Codex refuses unverified memory configuration before opening a thread', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'toolbox-driver-test-'));
  try {
    const { driver: _, ...run } = await fixture(root);
    const driver = createCodexToolboxDriver({ executable, sourceHome: run.sourceHome, environment: () => ({ TOOLBOX_FIXTURE_MODE: 'bad-memory' }) });
    await assert.rejects(driver.start(run), /未确认工具箱的能力和记忆隔离/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
