import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ModelOption } from '../shared/types';
import { toolboxAgentChoice, toolboxAgentLabels, toolboxAgentProviders, type ToolboxAgentChoice, type ToolboxAgentFile, type ToolboxAgentOptions, type ToolboxAgentRun, type toolboxAgentStartInput } from '../shared/toolbox-agent';
import { z } from 'zod';
import type { ToolboxCatalog } from './toolbox-catalog';
import { readToolboxPackageSkill, stageToolboxPackage } from './toolbox-package';
import type { ToolboxAgentSession, ToolboxAgentStart } from './toolbox-agent-driver';
import { atomicJson } from './store';

type Provider = ToolboxAgentChoice['provider'];
type Driver = { start(run: ToolboxAgentStart, hooks: { onProgress?: (text: string) => void }): Promise<ToolboxAgentSession> };
type Preferences = { defaults?: ToolboxAgentChoice; cards: Record<string, ToolboxAgentChoice> };
type SelectedFile = ToolboxAgentFile & { path: string; identity: string; size: number; owner: string; expires: number };
type ActiveRun = {
  run: ToolboxAgentRun; controller: AbortController; session?: ToolboxAgentSession; directory?: string;
  task?: Promise<void>; cleanup?: Promise<void>; idleTimer?: NodeJS.Timeout; output?: string;
};
type RunInput = z.infer<typeof toolboxAgentStartInput>;
type Dependencies = {
  catalog: Pick<ToolboxCatalog, 'isolatedSkill'>; drivers: Record<Provider, Driver>;
  models: (provider: Provider) => Promise<{ models: ModelOption[]; defaultModel?: string; modelError?: string }>;
};

const defaultChoice: ToolboxAgentChoice = { provider: 'codex' };
const zPreferences = z.object({ defaults: toolboxAgentChoice.optional(), cards: z.record(z.string(), toolboxAgentChoice) });
const maxRuns = 24, maxActive = 4, maxTurns = 12, maxFileBytes = 16 * 1024 * 1024;
const idleTimeout = 15 * 60_000, turnTimeout = 10 * 60_000;
const ended = (status: ToolboxAgentRun['status']) => status !== 'running' && status !== 'ready';
const errorText = (error: unknown) => error instanceof Error ? error.message.slice(0, 400) : '工具任务未完成';
const fileIdentity = (stat: { dev: number; ino: number; size: number; mtimeMs: number }) => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}`;

async function readJson(file: string) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error: any) { if (error?.code === 'ENOENT') return; throw new Error('无法读取工具箱运行记录或设置，原文件已保留'); }
}

export class ToolboxAgent {
  private readonly directory: string;
  private readonly workDirectory: string;
  private readonly files = new Map<string, SelectedFile>();
  private readonly active = new Map<string, ActiveRun>();
  private writes: Promise<unknown> = Promise.resolve();
  private closing = false;

  constructor(root: string, private readonly deps: Dependencies) {
    this.directory = path.join(root, 'toolbox');
    this.workDirectory = path.join(this.directory, 'execution');
  }

  private write<T>(action: () => Promise<T>) {
    const job = this.writes.catch(() => {}).then(action);
    this.writes = job;
    return job;
  }

  private async preferences(): Promise<Preferences> {
    const raw = await readJson(path.join(this.directory, 'agent-settings.json'));
    if (raw === undefined) return { cards: {} };
    return zPreferences.parse(raw);
  }

  async options(cardId?: string): Promise<ToolboxAgentOptions> {
    const prefs = await this.preferences();
    const providers = await Promise.all(toolboxAgentProviders.map(async id => {
      const loaded = await this.deps.models(id).catch(error => ({ models: [], defaultModel: undefined, modelError: errorText(error) }));
      const models = loaded.defaultModel ? loaded.models.map(model => ({ ...model, isDefault: model.id === loaded.defaultModel })) : loaded.models;
      return { id, label: toolboxAgentLabels[id], models, error: loaded.modelError };
    }));
    const available = providers.find(provider => provider.models.length && !provider.error);
    return { defaults: prefs.defaults || (available ? { provider: available.id } : defaultChoice),
      card: cardId && Object.hasOwn(prefs.cards, cardId) ? prefs.cards[cardId] : undefined, providers };
  }

  async configure(cardId: string | undefined, choice: ToolboxAgentChoice | null) {
    return this.write(async () => {
      const prefs = await this.preferences();
      if (cardId !== undefined) {
        if (choice) {
          if (!Object.hasOwn(prefs.cards, cardId) && Object.keys(prefs.cards).length >= 200) throw Error('工具专用设置已达上限，请先清除不用的设置');
          Object.defineProperty(prefs.cards, cardId, { value: choice, enumerable: true, configurable: true, writable: true });
        } else delete prefs.cards[cardId];
      } else prefs.defaults = choice || undefined;
      await atomicJson(path.join(this.directory, 'agent-settings.json'), prefs);
      return true;
    });
  }

  async pick(owner: string, locations: string[]): Promise<ToolboxAgentFile[]> {
    if (locations.length > 8) throw Error('每次最多选择 8 个文件');
    for (const [id, file] of this.files) if (file.expires <= Date.now()) this.files.delete(id);
    if (this.files.size + locations.length > 160) throw Error('已选择的文件过多，请稍后重选');
    const selected = await Promise.all(locations.map(async location => {
      const file = await fs.realpath(location);
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.size > maxFileBytes) throw Error('请选择不超过 16 MiB 的普通文件');
      return { id: randomUUID(), name: path.basename(location), path: file, identity: fileIdentity(stat), size: stat.size, owner, expires: Date.now() + idleTimeout };
    }));
    for (const file of selected) this.files.set(file.id, file);
    return selected.map(({ id, name }) => ({ id, name }));
  }

  private async records(): Promise<ToolboxAgentRun[]> {
    const raw = await readJson(path.join(this.directory, 'agent-runs.json'));
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) throw Error('工具箱运行记录无法读取，原文件已保留');
    return raw;
  }

  private persist(run: ToolboxAgentRun) {
    const snapshot = structuredClone(run);
    return this.write(async () => {
      const stored = (await this.records()).filter(record => record.id !== snapshot.id);
      const records = [snapshot, ...stored].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
      await atomicJson(path.join(this.directory, 'agent-runs.json'), records.slice(0, maxRuns));
    });
  }

  private storedRun(run: ToolboxAgentRun) {
    return ended(run.status) ? run : { ...run, status: 'interrupted' as const, progress: undefined, error: '独立运行已断开，可以查看已有结果或重新运行。' };
  }

  async list(): Promise<ToolboxAgentRun[]> {
    const results = new Map((await this.records()).map(run => [run.id, this.storedRun(run)]));
    for (const job of this.active.values()) results.set(job.run.id, job.run);
    return [...results.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).map(run => ({ ...run, messages: [] }));
  }

  async get(id: string): Promise<ToolboxAgentRun> {
    const live = this.active.get(id);
    if (live) return structuredClone(live.run);
    const stored = (await this.records()).find(run => run.id === id);
    if (!stored) throw Error('找不到此工具运行记录');
    return this.storedRun(stored);
  }

  async start(owner: string, input: RunInput) {
    if (this.closing) throw Error('工具箱正在关闭');
    const { cardId, entryId, text } = input;
    const pending = await this.deps.catalog.isolatedSkill(cardId, entryId);
    const prefs = await this.preferences();
    const choice = input.choice || (Object.hasOwn(prefs.cards, cardId) ? prefs.cards[cardId] : prefs.defaults) || (await this.options()).defaults;
    const catalog = await this.deps.models(choice.provider);
    if (catalog.modelError) throw Error(catalog.modelError);
    const selectedModel = choice.model ? catalog.models.find(item => item.id === choice.model)
      : catalog.models.find(item => item.id === catalog.defaultModel) || catalog.models.find(item => item.isDefault) || catalog.models[0];
    if (!selectedModel) throw Error(`请选择支持工具箱独立运行的 ${toolboxAgentLabels[choice.provider]} 模型`);
    if (choice.effort && selectedModel.reasoningEfforts?.length && !selectedModel.reasoningEfforts.some(item => item.id === choice.effort))
      throw Error('所选模型不支持此思考强度，请重新选择');
    const model = selectedModel.id;
    if (this.closing || this.active.size >= maxActive) throw Error('工具箱当前有运行中的任务，请稍后再试');
    const selected = [...new Set(input.fileIds)].map(id => {
      const file = this.files.get(id);
      if (!file || file.owner !== owner || file.expires <= Date.now()) throw Error('所选文件已失效，请重新选择');
      return file;
    });
    if (selected.reduce((sum, file) => sum + file.size, 0) > 32 * 1024 * 1024) throw Error('所选文件合计超过 32 MiB');
    const run: ToolboxAgentRun = { id: randomUUID(), cardId, entryId, label: pending.label,
      choice: { ...choice, model }, status: 'running', startedAt: new Date().toISOString(), progress: '正在准备独立运行环境…',
      messages: [{ role: 'user', text }], files: selected.map(({ id, name }) => ({ id, name })) };
    const job: ActiveRun = { run, controller: new AbortController() };
    this.active.set(run.id, job);
    try { await this.persist(run); }
    catch (error) { this.active.delete(run.id); throw error; }
    job.task = this.runTurn(job, text, async signal => {
      await fs.mkdir(this.workDirectory, { recursive: true, mode: 0o700 });
      job.directory = await fs.mkdtemp(path.join(this.workDirectory, 'run-'));
      const cwd = path.join(job.directory, 'work'), home = path.join(job.directory, 'home');
      await fs.mkdir(cwd, { mode: 0o700 });
      const packageDir = path.join(cwd, 'package');
      await stageToolboxPackage(pending.packageRoot, packageDir, signal);
      const skill = await readToolboxPackageSkill(packageDir, pending.skill.name);
      await fs.mkdir(path.join(cwd, 'inputs'), { mode: 0o700 });
      const names: { name: string; path: string }[] = [];
      for (const [index, file] of selected.entries()) {
        signal.throwIfAborted();
        const current = await fs.lstat(file.path);
        if (!current.isFile() || fileIdentity(current) !== file.identity) throw Error(`文件已变化，请重新选择：${file.name}`);
        const local = `inputs/${index + 1}-${file.name.replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').slice(0, 120)}`;
        const destination = path.join(cwd, local);
        await fs.copyFile(file.path, destination);
        if (fileIdentity(await fs.lstat(file.path)) !== file.identity) throw Error(`文件已变化，请重新选择：${file.name}`);
        names.push({ name: file.name, path: local });
      }
      signal.throwIfAborted();
      job.session = await this.deps.drivers[choice.provider].start({ cwd, home, skill,
        model, effort: choice.effort, mcpServers: pending.mcpServers, signal }, { onProgress: progress => {
        if (job.controller.signal.aborted || run.status !== 'running') return;
        job.output = ((job.output || '') + progress).slice(-4000);
        run.progress = job.output;
      } });
      run.choice = toolboxAgentChoice.parse({ provider: choice.provider, model: job.session.model, effort: job.session.reasoningEffort });
      return names.length ? `${text}\n\n本次选中的资料（文件路径相对于独立运行目录）：\n${JSON.stringify(names)}` : text;
    });
    return structuredClone(run);
  }

  private async runTurn(job: ActiveRun, text: string, prepare?: (signal: AbortSignal) => Promise<string>) {
    const { run } = job;
    const timeout = AbortSignal.timeout(turnTimeout);
    const signal = AbortSignal.any([job.controller.signal, timeout]);
    job.output = undefined;
    try {
      signal.throwIfAborted();
      const prompt = prepare ? await prepare(signal) : text;
      signal.throwIfAborted();
      if (!job.session) throw Error('独立 Agent 未连接');
      run.progress = 'Agent 正在处理任务…';
      const result = await job.session.send(prompt, signal);
      signal.throwIfAborted();
      run.choice = toolboxAgentChoice.parse({ provider: run.choice.provider, model: job.session.model, effort: job.session.reasoningEffort });
      const answer = result.length > 64000 ? result.slice(0, 64000) + '\n\n[运行记录已截取到 64,000 个字符。]' : result;
      run.messages.push({ role: 'assistant', text: answer });
      run.progress = undefined;
      if (run.messages.length < maxTurns * 2) {
        await this.persist({ ...run, status: 'ready' });
        signal.throwIfAborted();
        run.status = 'ready';
        job.idleTimer = setTimeout(() => { void this.finish(run.id).catch(() => {}); }, idleTimeout);
        job.idleTimer.unref();
        return;
      }
      run.status = 'completed';
    } catch (error) {
      run.status = job.controller.signal.aborted ? 'canceled' : 'failed';
      run.error = timeout.aborted ? '独立运行超时，已结束本次任务。' : job.controller.signal.aborted ? undefined : errorText(error);
    }
    await this.finalize(job);
  }

  async followup(id: string, text: string) {
    const job = this.active.get(id);
    if (!job || job.run.status !== 'ready' || job.controller.signal.aborted || this.closing) throw Error('该运行无法继续追问，请开始新运行');
    clearTimeout(job.idleTimer);
    job.run.status = 'running';
    job.run.progress = 'Agent 正在处理追问…';
    job.run.messages.push({ role: 'user', text });
    job.task = this.runTurn(job, text, async () => { await this.persist(job.run); return text; });
    return structuredClone(job.run);
  }

  private finalize(job: ActiveRun) {
    return job.cleanup ||= (async () => {
      clearTimeout(job.idleTimer);
      const { run } = job;
      run.progress = undefined;
      run.finishedAt = new Date().toISOString();
      try {
        await job.session?.close();
        if (job.directory && path.dirname(job.directory) === this.workDirectory) await fs.rm(job.directory, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        run.error ||= '部分临时运行文件暂未清理。';
      }
      try { await this.persist(run); this.active.delete(run.id); }
      catch { run.error ||= '工具运行结果暂未写入本机记录。'; }
    })();
  }

  async cancel(id: string) {
    const job = this.active.get(id);
    if (!job) return this.get(id);
    job.controller.abort();
    await job.task;
    if (!ended(job.run.status)) { job.run.status = 'canceled'; await this.finalize(job); }
    await job.cleanup;
    return structuredClone(job.run);
  }

  async finish(id: string) {
    const job = this.active.get(id);
    if (!job) return this.get(id);
    if (job.run.status === 'running') throw Error('请等待 Agent 完成，或取消本轮运行');
    if (job.run.status === 'ready') { job.run.status = 'completed'; await this.finalize(job); }
    return structuredClone(job.run);
  }

  async close() {
    this.closing = true;
    this.files.clear();
    await Promise.allSettled([...this.active.keys()].map(id => this.cancel(id)));
  }
}
