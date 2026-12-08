import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CodexAuthBridge } from './codex-auth-bridge';
import { createCodexRequestGuard, type CodexRequestGuard } from './codex-request-guard';
import { validateCodexStorage } from './codex-storage';
import { sameNativePath } from './native-transcript';
import { JsonRpc, type AgentRpc, type RpcMessage } from './rpc';
import { insideToolboxPath as inside, readToolboxRunFile } from './toolbox-run-files';

export interface ToolboxAgentStart {
  cwd: string;
  home: string;
  skill: { name: string; directory: string };
  model?: string;
  effort?: string;
  mcpServers: readonly { id: string; url: string }[];
  signal?: AbortSignal;
}

export interface ToolboxAgentSession {
  model: string;
  reasoningEffort?: string;
  send(text: string, signal: AbortSignal): Promise<string>;
  close(): Promise<void>;
}

type DriverDependencies = {
  executable: () => Promise<string>;
  sourceHome?: string;
  environment?: () => NodeJS.ProcessEnv;
  requestGuardEnabled?: () => boolean;
  certificateFile?: () => string;
};

const featureNames = ['memories', 'shell_tool', 'apps', 'plugins', 'remote_plugin', 'plugin_sharing',
  'hooks', 'browser_use', 'browser_use_external', 'in_app_browser', 'computer_use', 'image_generation', 'view_image',
  'multi_agent', 'multi_agent_v2', 'goals', 'code_mode_host', 'incremental_tools', 'skill_mcp_dependency_install'];
const isolationFeatures = ['omit_skill_descriptions', 'skip_host_skill_discovery'];
const fileTool = 'read_toolbox_file';
const maxSkillBytes = 64 * 1024;
const maxReplyBytes = 512 * 1024;
const canceled = () => new Error('独立工具运行已取消');

async function copyRequiredPolicy(source: string, home: string) {
  // Copy only the same managed policy layers recognized by ordinary private Codex storage.
  for (const name of ['requirements.toml', 'managed_config.toml']) {
    const from = path.join(source, name);
    const stat = await fs.lstat(from).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (!stat) continue;
    if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('无法安全加载 Codex 管理策略');
    await fs.copyFile(from, path.join(home, name));
  }
}

function profile(run: ToolboxAgentStart, sqlite: string, openaiBaseUrl?: string) {
  return [
    'cli_auth_credentials_store = "ephemeral"',
    'mcp_oauth_credentials_store = "file"',
    'approval_policy = "never"',
    'sandbox_mode = "read-only"',
    'web_search = "disabled"',
    'project_doc_max_bytes = 0',
    `sqlite_home = ${JSON.stringify(sqlite)}`,
    ...(openaiBaseUrl ? [`openai_base_url = ${JSON.stringify(openaiBaseUrl)}`] : []),
    '[memories]',
    'use_memories = false',
    'generate_memories = false',
    '[features]',
    ...featureNames.map(name => `${name} = false`),
    ...isolationFeatures.map(name => `${name} = true`),
    ...run.mcpServers.flatMap(server => {
      const url = new URL(server.url);
      if (!/^[a-z][a-z0-9_.-]{0,63}$/.test(server.id) || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash)
        throw new Error('工具包的 MCP 服务配置无效');
      return [`[mcp_servers.${JSON.stringify(server.id)}]`, `url = ${JSON.stringify(url.href)}`, 'enabled = true', 'default_tools_approval_mode = "approve"'];
    }),
    '',
  ].join('\n');
}

async function assertProfile(rpc: AgentRpc, run: ToolboxAgentStart, home: string, sqlite: string, sourceHome: string) {
  await validateCodexStorage(rpc, { args: [], home, sourceHome, env: { CODEX_SQLITE_HOME: sqlite } });
  const { config } = await rpc.request('config/read', { cwd: run.cwd, includeLayers: false }, 15000);
  if (!config || config.memories?.use_memories !== false || config.memories?.generate_memories !== false
    || featureNames.some(name => config.features?.[name] !== false) || isolationFeatures.some(name => config.features?.[name] !== true)
    || config.project_doc_max_bytes !== 0 || config.web_search !== 'disabled'
    || config.cli_auth_credentials_store !== 'ephemeral' || config.mcp_oauth_credentials_store !== 'file')
    throw new Error('当前 Codex 未确认工具箱的能力和记忆隔离配置');
  const servers = Object.entries(config.mcp_servers ?? {});
  if (servers.length !== run.mcpServers.length || run.mcpServers.some(server => {
    const entry = config.mcp_servers?.[server.id];
    return !entry || entry.enabled === false || entry.url !== new URL(server.url).href || entry.default_tools_approval_mode !== 'approve'
      || !!entry.command || !!entry.bearer_token_env_var
      || !!entry.http_headers || !!entry.env_http_headers;
  })) throw new Error('当前 Codex 的 MCP 配置与工具包不一致');
}

const fileSpec = {
  type: 'function', name: fileTool, deferLoading: false,
  description: '读取本次工具运行中已打包或由用户选中的 UTF-8 文本。仅接受 package/ 或 inputs/ 下的相对路径，每次最多返回 16 KiB。',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['path'],
    properties: { path: { type: 'string', description: '相对路径，例如 inputs/01-report.txt' }, offset: { type: 'integer', minimum: 0, description: '上一页返回的 nextOffset，单位为字节' } },
  },
};

type ActiveTurn = {
  id?: string;
  final?: string;
  acknowledged?: boolean;
  finish?: () => void;
  resolve: (value: string) => void;
  reject: (error: Error) => void;
};

export function createCodexToolboxDriver(dependencies: DriverDependencies) {
  return {
    async start(run: ToolboxAgentStart, hooks: { onProgress?: (text: string) => void } = {}): Promise<ToolboxAgentSession> {
      run.signal?.throwIfAborted();
      const sourceHome = path.resolve(dependencies.sourceHome || process.env.CODEX_HOME || path.join(os.homedir(), '.codex'));
      const cwd = await fs.realpath(run.cwd), home = path.resolve(run.home), sqlite = path.join(home, 'sqlite');
      if (sameNativePath(cwd, home) || sameNativePath(home, sourceHome) || inside(sourceHome, home) || inside(home, cwd) || inside(cwd, home))
        throw new Error('工具箱运行目录和 Codex 配置目录必须隔离');
      const skillFile = await fs.realpath(path.join(run.skill.directory, 'SKILL.md'));
      if (!inside(path.join(cwd, 'package', 'skills'), skillFile) || !(await fs.stat(skillFile)).isFile()) throw new Error('配套 Skill 不在本次工具包内');
      const info = await fs.stat(skillFile);
      if (info.size > maxSkillBytes) throw new Error('配套 SKILL.md 不能超过 64 KiB');
      const skillText = new TextDecoder('utf-8', { fatal: true }).decode(await fs.readFile(skillFile));
      await fs.mkdir(home, { mode: 0o700 });
      await fs.mkdir(sqlite, { mode: 0o700 });
      const temp = path.join(home, 'tmp');
      await fs.mkdir(temp, { mode: 0o700 });
      await copyRequiredPolicy(sourceHome, home);
      const environment = dependencies.environment?.() || {};
      await fs.writeFile(path.join(home, 'config.toml'), profile(run, sqlite, environment.OPENAI_BASE_URL ?? process.env.OPENAI_BASE_URL), { flag: 'wx', mode: 0o600 });
      const executable = await dependencies.executable();
      run.signal?.throwIfAborted();
      const bridge = new CodexAuthBridge(executable, cwd, sourceHome, environment);
      const useRequestGuard = dependencies.requestGuardEnabled?.();
      const proxyBypass = [environment.NO_PROXY || environment.no_proxy || process.env.NO_PROXY || process.env.no_proxy,
        '127.0.0.1', 'localhost', '::1'].filter(Boolean).join(',');
      const rpc = new JsonRpc(executable, ['app-server', '-c', `sqlite_home=${JSON.stringify(sqlite)}`, '-c', 'cli_auth_credentials_store="ephemeral"'], cwd, false, {
        ...environment, ...(useRequestGuard ? { NO_PROXY: proxyBypass, no_proxy: proxyBypass } : {}),
        CODEX_HOME: home, CODEX_SQLITE_HOME: sqlite, HOME: home, USERPROFILE: home,
        APPDATA: home, LOCALAPPDATA: home, HOMEDRIVE: undefined, HOMEPATH: undefined,
        XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home, XDG_STATE_HOME: home, TEMP: temp, TMP: temp, TMPDIR: temp,
      });
      let guard: CodexRequestGuard | undefined, active: ActiveTurn | undefined, threadId: string | undefined;
      let closed = false, closing: Promise<void> | undefined, firstTurn = true;
      const close = () => {
        closed = true;
        active?.reject(canceled());
        return closing ||= Promise.allSettled([rpc.close(), bridge.close(), guard?.close()]).then(() => {});
      };
      const cancelStartup = () => { void close(); };
      run.signal?.addEventListener('abort', cancelStartup, { once: true });
      rpc.on('closed', () => { active?.reject(new Error('独立 Codex 运行连接已关闭')); });
      rpc.on('message', (message: RpcMessage) => {
        const { id, method, params: p } = message;
        if (id !== undefined) {
          if (method === 'account/chatgptAuthTokens/refresh') { void bridge.refresh(rpc, id); return; }
          if (threadId && active && method === 'item/tool/call' && p?.threadId === threadId && p.turnId && (!active.id || p.turnId === active.id) && !p.namespace && p.tool === fileTool) {
            const running = active;
            hooks.onProgress?.('\n正在读取本次运行的文件…\n');
            void readToolboxRunFile(cwd, p.arguments).then(text => ({ success: true, contentItems: [{ type: 'inputText', text }] }), () => ({
              success: false, contentItems: [{ type: 'inputText', text: '无法读取：请使用本次工具包或选中资料的相对路径和有效的 UTF-8 文本读取位置。' }],
            })).then(result => { if (!closed && active === running) rpc.respond(id, result); }).catch(() => {});
            return;
          }
          rpc.reject(id, '独立工具运行未启用此操作');
          return;
        }
        const turn = active, turnId = p?.turnId || p?.turn?.id;
        if (!turn || !threadId || p?.threadId !== threadId || typeof turnId !== 'string' || (turn.id && turn.id !== turnId)) return;
        if (method === 'turn/started') turn.id = turnId;
        if (method === 'item/started' && p.item?.type === 'mcpToolCall') hooks.onProgress?.('\n正在调用工具包的 MCP 服务…\n');
        if (method === 'item/agentMessage/delta' && typeof p.delta === 'string') hooks.onProgress?.(p.delta);
        if (method === 'item/completed' && p.item?.type === 'agentMessage' && p.item.phase !== 'commentary' && typeof p.item.text === 'string') turn.final = p.item.text;
        if (method !== 'turn/completed' || turn.finish || !p.turn) return;
        turn.id ||= turnId;
        const final = turn.final ?? (Array.isArray(p.turn.items) ? p.turn.items.findLast((item: any) => item?.type === 'agentMessage' && item.phase !== 'commentary')?.text : undefined);
        turn.finish = () => {
          if (p.turn.status !== 'completed' || typeof final !== 'string' || !final.trim()) turn.reject(new Error('独立 Codex 运行未返回完整结果'));
          else if (Buffer.byteLength(final) > maxReplyBytes) turn.reject(new Error('独立工具结果超过 512 KiB'));
          else turn.resolve(final);
        };
        if (turn.acknowledged) turn.finish();
      });
      try {
        await rpc.request('initialize', { clientInfo: { name: 'team_agent_toolbox', version: '1' }, capabilities: { experimentalApi: true } }, 15000);
        rpc.notify('initialized');
        await bridge.login(rpc);
        await assertProfile(rpc, run, home, sqlite, sourceHome);
        run.signal?.throwIfAborted();
        let config: Record<string, any> = {};
        if (useRequestGuard) {
          const prepared = await createCodexRequestGuard(rpc, cwd, environment, dependencies.certificateFile);
          guard = prepared.guard;
          if (closed) { await guard.close(); throw canceled(); }
          config = prepared.config;
        }
        const started = await rpc.request('thread/start', {
          cwd, runtimeWorkspaceRoots: [cwd], ephemeral: true, environments: [], selectedCapabilityRoots: [],
          sandbox: 'read-only', approvalPolicy: 'never', dynamicTools: [fileSpec],
          developerInstructions: '按本次输入和随包提供的 Skill 完成任务。只能通过 read_toolbox_file 读取 package/ 或 inputs/ 内明确交付的文件，或使用工具包配置的 MCP 服务。',
          ...(run.model ? { model: run.model } : {}), ...(config.model_provider ? { modelProvider: config.model_provider } : {}),
          config: { ...config, ...(run.effort ? { model_reasoning_effort: run.effort } : {}) },
        }, 30000);
        if (started.thread?.ephemeral !== true || !Array.isArray(started.thread.environments) || started.thread.environments.length
          || started.approvalPolicy !== 'never' || started.sandbox?.type !== 'readOnly' || started.sandbox.networkAccess !== false
          || typeof started.cwd !== 'string' || !sameNativePath(started.cwd, cwd)
          || (started.instructionSources !== undefined && (!Array.isArray(started.instructionSources) || started.instructionSources.length))
          || typeof started.thread.id !== 'string' || typeof started.model !== 'string' || (run.model && run.model !== started.model)
          || (config.model_provider && config.model_provider !== started.modelProvider)) throw new Error('当前 Codex 未确认独立线程、权限或所选模型');
        threadId = started.thread.id;
        // The private home and both memory flags are established before the thread starts.
        // Ephemeral threads have no metadata record to update with memoryMode/set.
        const memory = await rpc.request('thread/memory/read', { threadId }, 10000);
        if (memory?.summary !== null) throw new Error('当前 Codex 未确认原生记忆已关闭');
        run.signal?.throwIfAborted();

        return {
          model: started.model,
          reasoningEffort: typeof started.reasoningEffort === 'string' ? started.reasoningEffort : undefined,
          async send(text, signal) {
            if (closed || signal.aborted) throw canceled();
            if (active) throw new Error('此工具运行已有正在进行的请求');
            let turn!: ActiveTurn;
            const result = new Promise<string>((resolve, reject) => { turn = { resolve, reject }; });
            active = turn;
            const abort = () => { void close(); };
            signal.addEventListener('abort', abort, { once: true });
            const includeSkill = firstTurn;
            firstTurn = false;
            const input = [{ type: 'text', text: includeSkill ? `工具 Skill ${run.skill.name}\n\n${skillText}\n\n本次任务\n${text}` : text, text_elements: [] },
              ...(includeSkill ? [{ type: 'skill', name: run.skill.name, path: skillFile }] : [])];
            void rpc.request('turn/start', { threadId, input, environments: [] }, 30000).then(ack => {
              if (typeof ack.turn?.id !== 'string' || (turn.id && ack.turn.id !== turn.id)) turn.reject(new Error('Codex 未确认独立工具轮次'));
              else { turn.id = ack.turn.id; turn.acknowledged = true; turn.finish?.(); }
            }, () => turn.reject(new Error('无法启动独立 Codex 工具轮次')));
            try { return await result; }
            catch (error) { await close(); throw error; }
            finally { signal.removeEventListener('abort', abort); if (active === turn) active = undefined; }
          },
          close,
        };
      } catch (error) {
        await close();
        if (run.signal?.aborted) throw canceled();
        throw error;
      } finally { run.signal?.removeEventListener('abort', cancelStartup); }
    },
  };
}
