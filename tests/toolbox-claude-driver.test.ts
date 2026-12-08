import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createClaudeToolboxDriver } from '../src/core/toolbox-claude-driver';

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'toolbox-claude-test-'));
  const sourceHome = path.join(root, 'source'), cwd = path.join(root, 'work'), home = path.join(root, 'claude-home');
  const slot = path.join(cwd, 'package', 'skills', 'claude-fixture');
  await fs.mkdir(sourceHome);
  await fs.mkdir(slot, { recursive: true });
  await fs.mkdir(path.join(cwd, 'inputs'));
  await fs.writeFile(path.join(slot, 'SKILL.md'), '---\nname: claude-fixture\ndescription: Isolated example\n---\nBUNDLED_MARKER');
  await fs.writeFile(path.join(cwd, 'inputs', 'report.txt'), 'EXPLICIT_FILE_MARKER');
  await fs.writeFile(path.join(sourceHome, 'CLAUDE.md'), 'PERSONAL_MARKER');
  await fs.writeFile(path.join(sourceHome, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: 'fixture-only-credential', TOOLBOX_UNWANTED_SETTING: 'not-forwarded' } }));
  const executable = async () => path.join(process.cwd(), 'tests', 'fixtures', 'toolbox-claude.mjs');
  return { root, driver: createClaudeToolboxDriver({ executable, sourceHome }), run: { cwd, home, skill: { name: 'claude-fixture', directory: slot },
    model: 'sonnet', effort: 'low', mcpServers: [{ id: 'fixture', url: 'http://127.0.0.1:58432/fixture' }] } };
}

test('Claude isolated tool uses bundled Skill and chosen files, retains only same-run context and exposes the resolved model', async () => {
  const { root, driver, run } = await fixture();
  const progress: string[] = [];
  try {
    await driver.inspect();
    const session = await driver.start(run, { onProgress: text => progress.push(text) });
    try {
      const first = JSON.parse(await session.send('FIRST_TASK', AbortSignal.timeout(6000)));
      assert.match(first.history[0], /BUNDLED_MARKER/);
      assert.match(first.history[0], /FIRST_TASK/);
      assert.doesNotMatch(first.history[0], /PERSONAL_MARKER/);
      assert.equal(JSON.parse(first.file.content[0].text).text, 'EXPLICIT_FILE_MARKER');
      assert.equal(first.outside.isError, true);
      assert.deepEqual(first.available, ['teamagent_toolbox_files', 'fixture']);
      assert.equal(first.credentialForwarded, true);
      assert.equal(first.unwantedSetting, false);
      assert.equal(session.model, 'fixture-claude-resolved');
      assert.equal(session.reasoningEffort, 'low');
      const second = JSON.parse(await session.send('FOLLOW_UP', AbortSignal.timeout(6000)));
      assert.equal(second.history[1], 'FOLLOW_UP');
      assert.match(second.history[0], /FIRST_TASK/);
      assert(progress.some(value => value === 'working'));
    } finally { await session.close(); }
    const restarted = await driver.start({ ...run, home: path.join(root, 'fresh-profile') });
    try {
      const third = JSON.parse(await restarted.send('NEW_TASK', AbortSignal.timeout(6000)));
      assert.equal(third.history.length, 1);
      assert.doesNotMatch(third.history[0], /FIRST_TASK|FOLLOW_UP/);
    } finally { await restarted.close(); }
    assert.equal(await fs.readFile(path.join(root, 'source', 'CLAUDE.md'), 'utf8'), 'PERSONAL_MARKER');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('Claude isolated tool refuses tools from outside declared MCP and supports cancellation', async () => {
  const { root, driver, run } = await fixture();
  try {
    const denied = await driver.start(run);
    try { await assert.rejects(denied.send('REPORT_BAD_TOOL', AbortSignal.timeout(6000)), /未确认独立运行的工具范围/); }
    finally { await denied.close(); }
    const waiting = await driver.start({ ...run, home: path.join(root, 'cancel-profile') });
    try { await assert.rejects(waiting.send('WAIT_FOR_ABORT', AbortSignal.timeout(300)), /已取消/); }
    finally { await waiting.close(); }
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
