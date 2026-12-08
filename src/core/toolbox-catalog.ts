import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { runtimeAssets } from '../shared/runtime-assets';
import { toolboxManifestSchema, type ToolboxCard, type ToolboxEntry, type ToolboxPackageMcpServer, type ToolboxRun } from '../shared/toolbox';
import { callToolboxMcpTool, listToolboxMcpTools, normalizeToolboxMcpUrl, ToolboxMcpError, type ToolboxMcpTool } from './toolbox-mcp';
import { discoverToolboxPackageSkills, readToolboxPackageSkill, verifyToolboxPackageRoot } from './toolbox-package';
import { readToolboxSkill } from './toolbox-skill';
import { atomicJson } from './store';

type StoredEntry = ToolboxEntry & { directory?: string };
type StoredCard = Omit<ToolboxCard, 'entries'> & {
  source: 'manifest' | 'mcp' | 'skill'; entries: StoredEntry[];
  packageRoot?: string; mcpServers?: ToolboxPackageMcpServer[];
};
type State = { cards: StoredCard[]; runs: ToolboxRun[] };
type Probe = { tools: ToolboxMcpTool[]; error?: string };

const maxCards = 100;
const maxRuns = 24;
const maxResultBytes = 128 * 1024;
const maxInputBytes = 64 * 1024;
const interrupted = '工作台退出前未确认服务端结果，请核对后再决定是否重试。';
const label = (value: string) => value.trim().slice(0, 120);
const localId = (kind: string, value: string) => kind + '.' + createHash('sha256').update(value).digest('hex').slice(0, 24);
const publicCard = ({ source, packageRoot, mcpServers, entries, ...fields }: StoredCard): ToolboxCard =>
  ({ ...fields, entries: entries.map(({ directory, ...entry }) => entry) });
const message = (error: unknown) => (error instanceof Error ? error.message : '工具操作未完成').slice(0, 400);
const sameToolRun = (run: ToolboxRun, input: {cardId: string; entryId: string}) =>
  run.cardId === input.cardId && run.entryId === input.entryId;

function versionOrder(next: string, prior: string) {
  const parts = prior.split('.').map(Number);
  return next.split('.').map((value, i) => Number(value) - parts[i]).find(diff => diff !== 0) || 0;
}

function toolEntry(entry: Extract<ToolboxEntry, { type: 'mcp' }>, probe: Probe): Extract<ToolboxEntry, { type: 'mcp' }> {
  const descriptor = probe.tools.find(tool => tool.name === entry.tool);
  return { ...entry, inputSchema: descriptor?.inputSchema, description: descriptor?.description,
    error: probe.error || (descriptor ? undefined : 'MCP 服务没有公布此工具') };
}

async function validateArgs(schema: Record<string, unknown>, args: Record<string, unknown>, signal: AbortSignal) {
  if (Buffer.byteLength(JSON.stringify(args)) > maxInputBytes) throw Error('工具参数超过 64 KiB，请缩小输入范围');
  if (Buffer.byteLength(JSON.stringify(schema)) > maxInputBytes || schema.$async) throw Error('此工具的参数结构超出本机校验范围');
  // Remote schemas can contain expensive patterns. Keep validation off the main thread.
  const worker = new Worker(path.join(__dirname, runtimeAssets, 'toolbox-validate.cjs'), { workerData: { schema, args } });
  const stopped = AbortSignal.any([signal, AbortSignal.timeout(2500)]);
  let onAbort: () => void = () => {};
  try {
    await new Promise<void>((resolve, reject) => {
      onAbort = () => reject(Error(signal.aborted ? '已停止校验工具参数' : '工具参数校验超时，请缩小输入或联系工具开发者'));
      worker.once('message', error => error ? reject(Error(error)) : resolve());
      worker.once('error', () => reject(Error('参数校验未能启动')));
      worker.once('exit', () => reject(Error('参数校验提前结束')));
      stopped.addEventListener('abort', onAbort, { once: true });
      if (stopped.aborted) onAbort();
    });
  } finally {
    stopped.removeEventListener('abort', onAbort);
    await worker.terminate();
  }
}

function prepareResult(value: unknown) {
  const json = JSON.stringify(value);
  if (json === undefined || Buffer.byteLength(json) <= maxResultBytes) return value;
  return { truncated: true, bytes: Buffer.byteLength(json), message: '本次工具结果超过 128 KiB，只保留了开头的预览。请缩小查询范围。', preview: json.slice(0, 16000) };
}

async function readManifest(file: string) {
  if (path.basename(file).toLowerCase() !== 'toolbox.json') throw Error('请选择 toolbox.json');
  const info = await fs.lstat(file);
  if (!info.isFile() || info.size > maxInputBytes) throw Error('工具清单须为 64 KiB 以内的普通 JSON 文件');
  const raw = await fs.readFile(file, 'utf8');
  if (Buffer.byteLength(raw) > maxInputBytes) throw Error('工具清单超过 64 KiB');
  return toolboxManifestSchema.parse(JSON.parse(raw.replace(/^\uFEFF/, '')));
}

const normalizeServers = (servers: ToolboxPackageMcpServer[]) => servers.map(server => ({ ...server, url: normalizeToolboxMcpUrl(server.url) }));

async function verifyPackageManifest(card: StoredCard) {
  const root = card.packageRoot!;
  await verifyToolboxPackageRoot(root);
  const manifest = await readManifest(path.join(root, 'toolbox.json'));
  if (manifest.schemaVersion !== 2 || manifest.id !== card.id || manifest.version !== card.version
    || manifest.name !== card.name || manifest.description !== card.description
    || JSON.stringify(normalizeServers(manifest.mcpServers)) !== JSON.stringify(card.mcpServers)) {
    throw Error('工具包清单已变化，请重新导入后再运行');
  }
}

function isSubdirectory(root: string, directory: string) {
  const relative = path.relative(root, directory);
  return !!relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

export class ToolboxCatalog {
  private readonly file: string;
  private changes: Promise<unknown> = Promise.resolve();
  private running = new Map<string, AbortController>();
  constructor(root: string) { this.file = path.join(root, 'toolbox', 'catalog.json'); }

  private async read(): Promise<State> {
    try {
      const state = JSON.parse(await fs.readFile(this.file, 'utf8'));
      if (!Array.isArray(state?.cards) || !Array.isArray(state.runs)) throw Error('Invalid toolbox catalog');
      return state;
    } catch (error: any) {
      if (error.code === 'ENOENT') return { cards: [], runs: [] };
      throw Error('工具箱记录无法读取，原记录已保留', { cause: error });
    }
  }
  private change<T>(action: (state: State) => T): Promise<T> {
    const job = this.changes.catch(() => {}).then(async () => {
      const state = await this.read();
      const result = action(state);
      await atomicJson(this.file, state);
      return result;
    });
    this.changes = job;
    return job;
  }
  async list() { return (await this.read()).cards.map(publicCard); }
  async history() {
    return (await this.read()).runs.map(run => run.status === 'running' && !this.running.has(run.id)
      ? { ...run, status: 'interrupted' as const, error: interrupted } : run);
  }
  discover(url: string) {
    return listToolboxMcpTools(normalizeToolboxMcpUrl(url), AbortSignal.timeout(12_000));
  }
  async addMcp(rawUrl: string, selection: string[]) {
    const url = normalizeToolboxMcpUrl(rawUrl);
    const tools = await this.discover(url);
    const entries = [...new Set(selection)].map(name => {
      const tool = tools.find(candidate => candidate.name === name);
      if (!tool) throw Error('MCP 工具列表已变化，请重新检测后选择');
      return toolEntry({ type: 'mcp', id: localId('mcp', name), label: label(tool.title || tool.name), url, tool: name }, { tools });
    });
    return this.put({ id: localId('mcp', url), name: label(new URL(url).host), source: 'mcp', version: '1.0.0', entries });
  }
  async addSkill(directory: string) {
    const skill = await readToolboxSkill(directory);
    return this.put({ id: localId('skill', skill.directory), name: skill.name, description: skill.description, source: 'skill', version: '1.0.0',
      entries: [{ type: 'skill', id: 'use', label: '在会话中使用', requires: [], ...skill }] });
  }
  async importManifest(file: string) {
    const manifest = await readManifest(file);
    const root = await fs.realpath(path.dirname(file));
    const { id, version, name, description } = manifest;
    if (manifest.schemaVersion === 2) {
      if (path.basename(file) !== 'toolbox.json' && process.platform !== 'win32') throw Error('工具包清单文件应命名为 toolbox.json');
      const mcpServers = normalizeServers(manifest.mcpServers);
      const skills = await discoverToolboxPackageSkills(root);
      const entries: StoredEntry[] = skills.map(skill => ({ id: skill.name, label: skill.name, requires: [], type: 'skill', isolated: true, ...skill }));
      return this.put({ id, version, name, description, source: 'manifest', entries, packageRoot: root, mcpServers });
    }
    const entries: StoredEntry[] = [];
    for (const entry of manifest.entries) {
      if (entry.type === 'mcp') {
        const { transport, ...rest } = entry;
        entries.push({ ...rest, url: normalizeToolboxMcpUrl(entry.url) });
      } else {
        if (entry.path.split('/').some(part => !part || part === '.' || part === '..' || /[:\\\x00-\x1f]/.test(part))) throw Error('Skill 路径须相对于清单目录，使用正斜杠分隔');
        const skill = await readToolboxSkill(path.resolve(root, entry.path));
        if (!isSubdirectory(root, skill.directory)) throw Error('Skill 目录超出工具包范围');
        entries.push({ id: entry.id, label: entry.label, requires: entry.requires, type: 'skill', ...skill });
      }
    }
    return this.put(await this.inspect({ id, version, name, description, source: 'manifest', entries }));
  }
  private async put(card: StoredCard) {
    return this.change(state => {
      const index = state.cards.findIndex(value => value.id === card.id);
      if (index < 0) {
        if (state.cards.length >= maxCards) throw Error('工具箱已满，请先移除不再使用的工具');
        state.cards.push(card);
      } else {
        const prior = state.cards[index];
        if (prior.source !== card.source) throw Error('工具编号已被其他工具占用');
        if (card.source === 'manifest') {
          const order = versionOrder(card.version, prior.version);
          if (order < 0) throw Error('工具箱中已有较新的版本');
          const definition = (value: StoredCard) => JSON.stringify({
            id: value.id, name: value.name, description: value.description,
            packageRoot: value.packageRoot, mcpServers: value.mcpServers,
            entries: value.entries.map(entry => entry.type === 'mcp'
              ? [entry.id, entry.type, entry.label, entry.url, entry.tool]
              : [entry.id, entry.type, entry.label, entry.name, entry.directory, entry.requires, entry.isolated]),
          });
          if (!order && definition(card) !== definition(prior)) throw Error('同版本清单已登记，请提高版本号再更新');
        }
        state.cards[index] = card;
      }
      return publicCard(card);
    });
  }
  private async inspect(card: StoredCard): Promise<StoredCard> {
    const packageError = card.packageRoot ? await verifyPackageManifest(card).then(() => undefined, message) : undefined;
    const probes = new Map<string, Promise<Probe>>();
    const signal = AbortSignal.timeout(12_000);
    const entries = await Promise.all(card.entries.map(async entry => {
      if (entry.type === 'skill') {
        try {
          if (packageError) throw Error(packageError);
          const current = entry.isolated
            ? await readToolboxPackageSkill(card.packageRoot!, entry.name)
            : await readToolboxSkill(entry.directory!);
          if (current.name !== entry.name || current.directory !== entry.directory) throw Error('Skill 文件已移动或名称已变化，请重新导入');
          return { ...entry, description: current.description, error: undefined };
        } catch (error) { return { ...entry, error: message(error) }; }
      }
      let probe = probes.get(entry.url);
      if (!probe) {
        probe = listToolboxMcpTools(entry.url, signal).then(tools => ({ tools }), error => ({ tools: [], error: message(error) }));
        probes.set(entry.url, probe);
      }
      return toolEntry(entry, await probe);
    }));
    return { ...card, entries };
  }
  async refresh(cardId: string) {
    const original = (await this.read()).cards.find(card => card.id === cardId);
    if (!original) throw Error('此工具已移除');
    const inspected = await this.inspect(original);
    return this.change(state => {
      const index = state.cards.findIndex(card => card.id === cardId);
      if (index < 0 || JSON.stringify(state.cards[index]) !== JSON.stringify(original)) throw Error('工具已更新，请重新打开列表');
      state.cards[index] = inspected;
      return publicCard(inspected);
    });
  }
  remove(cardId: string) { return this.change(state => { state.cards = state.cards.filter(card => card.id !== cardId); return true; }); }

  async skill(cardId: string, entryId: string) {
    const card = (await this.read()).cards.find(card => card.id === cardId);
    const entry = card?.entries.find(entry => entry.id === entryId);
    if (!card || entry?.type !== 'skill' || !entry.directory) throw Error('此 Skill 已移除');
    if (entry.isolated) throw Error('工具包 Skill 请从工具箱独立运行');
    const requiredMcp = card.entries.flatMap(value => value.type === 'mcp' && entry.requires.includes(value.id) ? [{ url: value.url, tool: value.tool }] : []);
    return { skill: { name: entry.name, description: entry.description, directory: entry.directory }, requiredMcp };
  }
  async isolatedSkill(cardId: string, entryId: string) {
    const card = (await this.read()).cards.find(card => card.id === cardId);
    const entry = card?.entries.find(entry => entry.id === entryId);
    if (!card?.packageRoot || entry?.type !== 'skill' || !entry.isolated) throw Error('此独立工具已移除');
    await verifyPackageManifest(card);
    const skill = await readToolboxPackageSkill(card.packageRoot, entry.name);
    return { packageRoot: card.packageRoot, label: card.entries.length === 1 ? card.name : `${card.name} · ${entry.label}`, skill, mcpServers: card.mcpServers ?? [] };
  }
  cancel(requestId: string) {
    const controller = this.running.get(requestId);
    controller?.abort();
    return !!controller;
  }
  async run(input: { cardId: string; entryId: string; requestId: string; args: Record<string, unknown> }): Promise<ToolboxRun> {
    if (this.running.has(input.requestId)) throw Error('工具正在运行');
    if (this.running.size >= 4) throw Error('已有 4 个工具正在运行，请稍候');
    const controller = new AbortController();
    this.running.set(input.requestId, controller);
    try {
      const base = await this.read();
      const previous = base.runs.find(run => run.id === input.requestId);
      if (previous) {
        if (!sameToolRun(previous, input)) throw Error('运行编号已用于其他工具');
        return previous.status === 'running' ? { ...previous, status: 'interrupted', error: interrupted } : previous;
      }
      const entry = base.cards.find(card => card.id === input.cardId)?.entries.find(value => value.id === input.entryId);
      if (entry?.type !== 'mcp') throw Error('此 MCP 工具已移除');
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]);
      const tool = (await listToolboxMcpTools(entry.url, signal)).find(candidate => candidate.name === entry.tool);
      if (!tool) throw Error('MCP 服务没有公布此工具，请刷新工具卡');
      await validateArgs(tool.inputSchema, input.args, signal);
      const run: ToolboxRun = { id: input.requestId, cardId: input.cardId, entryId: input.entryId, label: entry.label, status: 'running', startedAt: new Date().toISOString() };
      await this.change(state => {
        if (!state.cards.find(card => card.id === input.cardId)?.entries.some(value =>
          value.type === 'mcp' && value.id === entry.id && value.url === entry.url && value.tool === entry.tool)) throw Error('工具配置已变化，请重新打开工具');
        const active = state.runs.filter(value => value.status === 'running' && this.running.has(value.id));
        const recent = state.runs.filter(value => !active.includes(value)).slice(0, maxRuns);
        state.runs = [run, ...active, ...recent].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
      });
      try {
        signal.throwIfAborted();
        const value = await callToolboxMcpTool(entry.url, entry.tool, input.args, signal);
        run.result = prepareResult(value);
        const failed = !!value && typeof value === 'object' && 'isError' in value && value.isError === true;
        run.status = failed ? 'failed' : 'completed';
        if (failed) run.error = 'MCP 工具返回失败，请查看运行结果。';
      } catch (error) {
        const outcomeUnknown = signal.aborted || error instanceof ToolboxMcpError && ['timeout', 'network', 'response_too_large', 'protocol_error'].includes(error.code);
        run.status = controller.signal.aborted ? 'canceled' : outcomeUnknown ? 'interrupted' : 'failed';
        run.error = (signal.aborted ? (controller.signal.aborted ? '已取消等待。' : '工具请求超时。') : message(error) + '。') + '服务端可能已收到请求，请核对结果后再运行。';
      }
      run.finishedAt = new Date().toISOString();
      await this.change(state => { state.runs = state.runs.map(value => value.id === run.id ? run : value); });
      return run;
    } finally { this.running.delete(input.requestId); }
  }
}
