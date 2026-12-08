import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { CodexMcp } from '../src/core/codex-mcp';
import type { CodexStorage } from '../src/core/codex-storage';
import type { AgentRpc } from '../src/core/rpc';
import { readToolboxSkill, resolveToolboxSkill, useToolboxSkill } from '../src/core/toolbox-skill';
import type { AgentCapabilityCatalog, AgentCapabilityOption } from '../src/shared/types';

const skillText = (name: string, description = 'Opens a report') => `---\nname: ${name}\ndescription: ${description}\n---\n# Skill instructions\n`;

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-toolbox-skill-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const make = async (parent = 'source', name = 'report-review', contents: string | Buffer = skillText(name)) => {
    const directory = path.join(root, parent, name);
    await fs.mkdir(directory, { recursive: true });
    const file = path.join(directory, 'SKILL.md');
    await fs.writeFile(file, contents);
    return { directory, file };
  };
  return { root, make };
}

test('Skill import reads BOM and CRLF YAML metadata without interpreting the body or scripts', async t => {
  const { make } = await fixture(t);
  const extra = Buffer.concat([
    Buffer.from('\uFEFF---\r\nname: "report-review"\r\ndescription: >-\r\n  Review metrics: compare each value\r\n  against the approved range.\r\nmetadata:\r\n  owner: Radio team\r\n---\r\n'),
    Buffer.from([0xff]),
  ]);
  const { directory } = await make('source', 'report-review', extra);
  const scriptMarker = path.join(directory, 'executed');
  await fs.writeFile(path.join(directory, 'setup.cjs'), `require('node:fs').writeFileSync(${JSON.stringify(scriptMarker)}, 'ran');`);
  assert.deepEqual(await readToolboxSkill(directory), {
    directory: await fs.realpath(directory),
    name: 'report-review',
    description: 'Review metrics: compare each value against the approved range.',
  });
  await assert.rejects(fs.stat(scriptMarker), { code: 'ENOENT' });
});

test('Skill import rejects missing, malformed, relocated or incomplete frontmatter', async t => {
  const { root, make } = await fixture(t);
  await assert.rejects(readToolboxSkill(root), /SKILL.md/);
  const invalid = [
    ['unclosed', '---\nname: report-review\ndescription: open'],
    ['no-frontmatter', '# Heading\n---\nname: report-review\ndescription: report\n---'],
    ['duplicate', '---\nname: report-review\nname: report-review\ndescription: report\n---'],
    ['empty-description', skillText('report-review', '"  "')],
    ['wrong-name', skillText('another-skill')],
    ['large-header', '---\nname: report-review\n#' + 'a'.repeat(65536) + '\ndescription: report\n---'],
  ];
  for (const [parent, source] of invalid) {
    const { directory } = await make(parent, 'report-review', source);
    await assert.rejects(readToolboxSkill(directory), /SKILL.md/);
  }
});

test('Skill import and session discovery agree on the canonical directory through aliases', async t => {
  const { root, make } = await fixture(t);
  const imported = await make();
  const alias = path.join(root, 'directory-alias');
  await fs.symlink(imported.directory, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const skill = await readToolboxSkill(alias);
  assert.equal(skill.directory, await fs.realpath(imported.directory));
  assert.equal((await resolveToolboxSkill(skill, catalog([skillOption('aliased', { path: path.join(alias, 'SKILL.md') })]))).id, 'aliased');
});

test('Skill import rejects a SKILL.md symlink outside the selected directory', async t => {
  const { root, make } = await fixture(t);
  const outside = await make('outside');
  const directory = path.join(root, 'report-review');
  await fs.mkdir(directory);
  try { await fs.symlink(outside.file, path.join(directory, 'SKILL.md'), 'file'); }
  catch (error) {
    if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code || '')) {
      t.skip('Creating Windows file symlinks requires Developer Mode or administrator privileges.');
      return;
    }
    throw error;
  }
  await assert.rejects(readToolboxSkill(directory), /目录内/);
});

function skillOption(id: string, fields: Partial<AgentCapabilityOption> = {}): AgentCapabilityOption {
  return { id, kind: 'skill', name: 'Report review', invocation: 'report-review', description: '', enabled: true, ...fields };
}
function catalog(skills: AgentCapabilityOption[], provider: AgentCapabilityCatalog['provider'] = 'codex'): AgentCapabilityCatalog {
  return { provider, skills, plugins: [], checkedAt: '2026-03-01T12:00:00Z' };
}

test('handoff chooses the imported Skill path and rejects a different same-name or disabled Skill', async t => {
  const { make } = await fixture(t);
  const imported = await make(), other = await make('other');
  const skill = await readToolboxSkill(imported.directory);
  const correct = skillOption('imported', { path: imported.file }), different = skillOption('different', { path: other.file });
  assert.deepEqual(await resolveToolboxSkill(skill, catalog([different, correct])), { id: 'imported', kind: 'skill', name: 'Report review' });
  await assert.rejects(resolveToolboxSkill(skill, catalog([different])), /安装路径/);
  await assert.rejects(resolveToolboxSkill(skill, catalog([{ ...correct, enabled: false, unavailableReason: '管理员停用' }, different])), /管理员停用/);
  await assert.rejects(resolveToolboxSkill(skill, { ...catalog([]), skillError: '请刷新会话' }), /请刷新会话/);
  await assert.rejects(resolveToolboxSkill(skill, catalog([skillOption('unknown-path')])), /安装路径/);
  await assert.rejects(resolveToolboxSkill(skill, catalog([skillOption('cursor-command', { path: imported.file })], 'cursor')), /Codex 或 Claude Code/);
});

test('handoff refreshes native Skill discovery and gates combined packages on session MCP requirements', async t => {
  const { make } = await fixture(t);
  const imported = await make();
  const skill = await readToolboxSkill(imported.directory);
  const required = [{ url: 'https://example.com/mcp', tool: 'read_report' }];
  const seen: unknown[] = [];
  const selected = await useToolboxSkill({
    capabilities: async (...args) => { seen.push(args); return catalog([skillOption('skill:report-review', { path: imported.file })]); },
    verifyToolboxSkillMcp: async (...args) => { seen.push(args); },
  }, 'session-id', skill, required);
  assert.equal(selected.id, 'skill:report-review');
  assert.deepEqual(seen, [['session-id', true, 'skill'], ['session-id', required]]);
  await assert.rejects(useToolboxSkill({
    capabilities: async () => catalog([skillOption('skill:report-review', { path: imported.file })]),
    verifyToolboxSkillMcp: async () => { throw new Error('缺少 MCP 工具'); },
  }, 'session-id', skill, required), /缺少 MCP 工具/);
});

test('Codex Skill dependencies require a discovered native tool from the exact configured endpoint', async () => {
  type Inventory = { name: string; runtimeStatus?: string; authStatus?: string; tools: Record<string, unknown> }[];
  let inventory: Inventory = [{ name: 'other', tools: { read_report: {} } }];
  const methods: string[] = [];
  const rpc = { request: async (method: string, params: unknown) => {
    methods.push(method);
    if (method === 'config/read') {
      assert.deepEqual(params, { cwd: 'my-cwd', includeLayers: false });
      return { config: { mcp_servers: {
        report: { url: 'https://EXAMPLE.com:443/mcp', http_headers: { Authorization: 'excluded' } },
        other: { url: 'https://other.example.com/mcp' },
      } } };
    }
    assert.equal(method, 'mcpServerStatus/list');
    assert.equal((params as { threadId: string }).threadId, 'native-thread');
    return { data: inventory };
  } };
  const mcp = new CodexMcp(rpc as unknown as AgentRpc, {} as CodexStorage, async () => { throw new Error('must not write config'); }, () => 'native-thread');
  const required = [{ url: 'https://example.com/mcp', tool: 'read_report' }];
  await assert.rejects(mcp.verifyToolboxDependencies('my-cwd', required), /尚未发现 MCP 工具“read_report”/);
  await assert.rejects(mcp.verifyToolboxDependencies('my-cwd', [{ ...required[0], url: 'https://example.com/different' }]), /未配置工具“read_report”所需的 MCP 地址/);
  inventory.push({ name: 'report', authStatus: 'notLoggedIn', tools: { read_report: {} } });
  await assert.rejects(mcp.verifyToolboxDependencies('my-cwd', required), /尚未登录/);
  inventory[1].authStatus = 'oauth';
  await mcp.verifyToolboxDependencies('my-cwd', required);
  assert.deepEqual(new Set(methods), new Set(['config/read', 'mcpServerStatus/list']));
});
