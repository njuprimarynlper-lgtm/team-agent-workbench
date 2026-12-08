import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ToolboxCatalog } from '../src/core/toolbox-catalog';
import { readToolboxPackageSkill, stageToolboxPackage } from '../src/core/toolbox-package';

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-toolbox-'));
  const calls: unknown[] = [];
  const server = http.createServer(async (req, res) => {
    if (req.method === 'DELETE') { res.writeHead(200).end(); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (!body.id) { res.writeHead(202).end(); return; }
    let result;
    if (body.method === 'initialize') result = { protocolVersion: body.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } };
    else if (body.method === 'tools/list') result = { tools: [{ name: 'query', title: '查询指标', inputSchema: {
      type: 'object', properties: { cell: { type: 'integer' } }, required: ['cell'], additionalProperties: false,
    } }] };
    else if (body.method === 'tools/call') {
      calls.push(body.params);
      if (body.params.arguments.cell === 666) return;
      result = { content: [{ type: 'text', text: String(body.params.arguments.cell) }] };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true });
  });
  const address = server.address();
  assert(address && typeof address !== 'string');
  return { root, calls, url: 'http://127.0.0.1:' + address.port + '/mcp', catalog: new ToolboxCatalog(root) };
}

test('a discovered MCP tool runs with validated input and survives reopening the catalog', async t => {
  const { root, catalog, calls, url } = await fixture(t);
  const tools = await catalog.discover(url);
  assert.deepEqual(tools.map(tool => tool.name), ['query']);
  const card = await catalog.addMcp(url, ['query']);
  const input = { cardId: card.id, entryId: card.entries[0].id, requestId: randomUUID(), args: { cell: 17 } };
  await assert.rejects(catalog.run({ ...input, args: { cell: '17' } }), /参数不符合要求/);
  assert.equal(calls.length, 0);
  const run = await catalog.run(input);
  assert.equal(run.status, 'completed');
  assert.deepEqual(run.result, { content: [{ type: 'text', text: '17' }] });
  const reopened = new ToolboxCatalog(root);
  assert.equal((await reopened.list())[0].id, card.id);
  assert.deepEqual(await reopened.history(), [run]);
  assert.deepEqual(await reopened.run(input), run);
  assert.equal(calls.length, 1);
});

test('canceling an acknowledged tool call records the uncertain result and never replays it', async t => {
  const { catalog, calls, url } = await fixture(t);
  const card = await catalog.addMcp(url, ['query']);
  const id = randomUUID();
  const input = { cardId: card.id, entryId: card.entries[0].id, requestId: id, args: { cell: 666 } };
  const pending = catalog.run(input);
  const deadline = Date.now() + 8000;
  try {
    while (!calls.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(calls.length, 1);
    assert.equal((await catalog.history())[0].status, 'running');
  } finally { assert(catalog.cancel(id)); }
  const run = await pending;
  assert.equal(run.status, 'canceled');
  assert.match(run.error!, /可能已收到/);
  assert.equal((await catalog.run(input)).status, 'canceled');
  assert.equal(calls.length, 1);
});

test('manifest imports MCP and Skill together, rejects escaping paths, and updates the same card by version', async t => {
  const { root, catalog, url } = await fixture(t);
  const directory = path.join(root, 'package');
  const skill = path.join(directory, 'skills', 'radio-review');
  const file = path.join(directory, 'toolbox.json');
  await fs.mkdir(skill, { recursive: true });
  await fs.writeFile(path.join(skill, 'SKILL.md'), '---\nname: radio-review\ndescription: 核查小区。\n---\n');
  const entries = [
    { id: 'query', type: 'mcp', label: '查询指标', transport: 'streamable-http', url, tool: 'query' },
    { id: 'review', type: 'skill', label: '核查', path: 'skills/radio-review', requires: ['query'] },
  ];
  const update = (version: string, name: string, items: unknown[] = entries) => fs.writeFile(file, JSON.stringify({ schemaVersion: 1, id: 'example.radio', name, version, entries: items }));
  await update('1.0.0', '小区核查');
  const card = await catalog.importManifest(file);
  assert.deepEqual(card.entries.map(entry => entry.type), ['mcp', 'skill']);
  assert(!JSON.stringify(card).includes(skill));
  assert.deepEqual((await catalog.skill(card.id, 'review')).requiredMcp, [{ url, tool: 'query' }]);
  await update('1.0.0', '同版本变更');
  await assert.rejects(catalog.importManifest(file), /提高版本号/);
  await update('1.1.0', '错误路径', [entries[0], { ...entries[1], path: '../radio-review' }]);
  await assert.rejects(catalog.importManifest(file), /相对于清单目录/);
  assert.equal((await catalog.list())[0].name, '小区核查');
  await update('1.1.0', '新版核查');
  const updated = await catalog.importManifest(file);
  assert.equal(updated.id, card.id);
  assert.equal(updated.name, '新版核查');
  await catalog.remove(card.id);
  assert.deepEqual(await catalog.list(), []);
});

async function packageFixture(root: string, id: string, content: string, mcpServers: {id: string; url: string}[] = []) {
  const directory = path.join(root, id);
  const skill = path.join(directory, 'skills', 'radio-review');
  const manifest = path.join(directory, 'toolbox.json');
  const fields = { schemaVersion: 2, id, name: '无线核查', version: '1.0.0', mcpServers };
  await fs.mkdir(path.join(skill, 'references'), { recursive: true });
  await fs.writeFile(manifest, JSON.stringify(fields));
  await fs.writeFile(path.join(skill, 'SKILL.md'), '---\nname: radio-review\ndescription: 核查小区。\n---\n' + content);
  await fs.writeFile(path.join(skill, 'references', 'input.txt'), content);
  return { directory, skill, manifest, fields };
}

test('isolated packages discover bundled skills and MCP endpoints without declaring methods, and stage separate same-name skills', async t => {
  const { root, catalog, url, calls } = await fixture(t);
  const first = await packageFixture(root, 'example.first', 'first', [{ id: 'kpi', url }]);
  const second = await packageFixture(root, 'example.second', 'second');
  for (const [source, expected] of [[first, 'first'], [second, 'second']] as const) {
    const card = await catalog.importManifest(source.manifest);
    assert.deepEqual(card.entries.map(entry => [entry.id, entry.type, 'isolated' in entry && entry.isolated]), [['radio-review', 'skill', true]]);
    assert(!JSON.stringify(card).includes(source.directory));
    assert(!JSON.stringify(card).includes(url));
    await assert.rejects(catalog.skill(card.id, 'radio-review'), /独立运行/);
    const reopened = new ToolboxCatalog(root);
    const selected = await reopened.isolatedSkill(card.id, 'radio-review');
    assert.deepEqual(selected.mcpServers, source.fields.mcpServers);
    const staged = path.join(root, 'run-' + expected);
    await stageToolboxPackage(selected.packageRoot, staged);
    const skill = await readToolboxPackageSkill(staged, selected.skill.name);
    assert.equal(await fs.readFile(path.join(skill.directory, 'references', 'input.txt'), 'utf8'), expected);
  }
  assert.equal(calls.length, 0);
  const edited = { ...first.fields, mcpServers: [{ id: 'kpi', url: url + '/new' }] };
  await fs.writeFile(first.manifest, JSON.stringify(edited));
  await assert.rejects(catalog.isolatedSkill(first.fields.id, 'radio-review'), /清单已变化/);
  assert.match((await catalog.refresh(first.fields.id)).entries[0].error!, /清单已变化/);
  await assert.rejects(catalog.importManifest(first.manifest), /提高版本号/);
  await fs.writeFile(first.manifest, JSON.stringify({ ...edited, version: '1.0.1' }));
  assert.equal((await catalog.importManifest(first.manifest)).version, '1.0.1');
  assert.deepEqual((await catalog.isolatedSkill(first.fields.id, 'radio-review')).mcpServers, edited.mcpServers);
});

test('isolated packages reject junctions on import and when taking the run snapshot', async t => {
  const { root, catalog } = await fixture(t);
  const bundled = await packageFixture(root, 'example.link', 'fixture');
  const outside = path.join(root, 'outside');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'secret.txt'), 'do not copy');
  const card = await catalog.importManifest(bundled.manifest);
  const selected = await catalog.isolatedSkill(card.id, 'radio-review');
  await fs.symlink(outside, path.join(bundled.skill, 'external'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(catalog.importManifest(bundled.manifest), /符号链接/);
  await assert.rejects(stageToolboxPackage(selected.packageRoot, path.join(root, 'run-link')), /符号链接/);
  await assert.rejects(stageToolboxPackage(selected.packageRoot, path.join(bundled.directory, 'recursive-copy')), /运行目录.*之外/);
});
