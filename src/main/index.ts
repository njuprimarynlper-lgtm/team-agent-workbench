import { attachResultsSchema } from '../shared/session-results';
import { ToolboxCatalog } from '../core/toolbox-catalog';
import { useToolboxSkill } from '../core/toolbox-skill';
import { ToolboxAgent } from '../core/toolbox-agent';
import { createCodexToolboxDriver } from '../core/toolbox-agent-driver';
import { createClaudeToolboxDriver } from '../core/toolbox-claude-driver';
import { resolveProvider } from '../core/providers';
import { claudeToolboxEfforts, supportsToolboxAgent, toolboxAgentConfigureInput, toolboxAgentFollowupInput, toolboxAgentOptionsInput, toolboxAgentRunInput, toolboxAgentStartInput } from '../shared/toolbox-agent';
import { visibleAgentProviders } from '../shared/visible-agents';
import { toolboxCardInput, toolboxImportInput, toolboxMcpAddInput, toolboxMcpDiscoverInput, toolboxMcpRunInput, toolboxRequestInput, toolboxSkillUseInput } from '../shared/toolbox';
import { installLogging, handleLogAction, logOperation } from './logging';
import { accountLogScope, logContext } from '../core/logging';
import { transcriptPageSize } from '../shared/transcript-page';
import { saveAgentSettings } from '../core/agent-settings';
import { reusableProjectConnections, connectedProjectSelection, separateProjectWindow, projectCreationInputSchema, projectCreateSchema, type ProjectCreationIntent } from '../shared/project-connection';
import { assertPersonalRelay, isNativeSessionRecordAction } from '../core/personal-relay';
import { PERSONAL_PROJECT_ID, isPersonalBinding } from '../shared/personal-workspace';
import { restoredWorkspaceSelection, workspaceSelection } from '../shared/workspace-selection';
import { newAccountPasswordSchema } from '../shared/accounts';
import { clientWindowTitle } from '../shared/client-version';
import { preparationCategoriesSchema } from '../shared/result-rules';
import { resultStatusSchema } from '../shared/result-model';
import { PROJECT_AI_RECOMMENDATIONS_ENABLED } from '../shared/rsi';
import { ownDataDirectory } from '../shared/single-instance';
import { runtimeAssets } from '../shared/runtime-assets';
import { draftDeleteIdsSchema } from '../shared/draft-delete';
import { preparationDirectionsSchema } from '../shared/preparation-directions';
import { contentDeleteSelectionsSchema, contentEditSchema, contributionCategorySchema, resultReferenceSchema } from '../shared/content';
import { errorMessage } from '../shared/errors';
import { publicFailure, publicErrorState } from './public-failures';
import { showStartupFailure, showRecordSaveFailure } from './startup-failure';
import { rendererEntry } from './renderer-entry';
import { app, BrowserWindow, Notification, ipcMain, dialog, shell, clipboard, safeStorage, Tray, Menu, nativeImage, powerMonitor } from 'electron';
import { scheduledTaskInputSchema } from '../shared/scheduled-task';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { resultDirectoryCommandSchema, resultDirectoryMoveSchema, resultFolderIdSchema, resultFolderSelectionsSchema } from '../shared/result-directories';
import { serverIdentityKey } from '../shared/server-identity';
import { Workbench } from '../core/workbench';
import { traceBatchLimit, traceEvidenceSchema } from '../shared/trace-analysis';
import { getWeLinkGroupSpace, handleWeLinkAction } from './welink-actions';
import { WeLinkAuthActions } from './welink-auth-actions';
import { weLinkAttachSchema } from '../shared/welink';
import { previewWeLinkReferences } from '../core/welink-references';
import { CodexDesktopService } from '../core/codex-desktop-service';
import { mcpServerInputSchema } from '../core/codex-mcp';
import { SharedFiles } from '../core/shared-files';
import { readTeamCache, refreshTeamCache } from '../core/team-cache';
import { atomicJson } from '../core/store';
import { AccountWorkspacePool, migrateAccountWorkspace } from '../core/account-workspaces';
import { accountIdentity } from '../shared/account-data';
import { scopeAccountSnapshot } from '../shared/account-scope';
import { compactSnapshotContent } from '../shared/snapshot-content';
import { settingsSchema, profileSchema } from '../core/config';
import { historyMarkdown, packageDraft, freezeFile, hashFile } from '../core/artifacts';
import { safeFilename } from '../core/paths';
import type { WorkbenchEvent, Snapshot } from '../shared/types';
import { projectBriefSchema } from '../shared/project-brief';
import { projectFolderIdSchema, projectFolderInputSchema } from '../shared/project-folders';
import { projectOrganizationSchema } from '../shared/project-organization';
import { assignmentAllFiles, assignmentCreateSchema, assignmentStatusSchema } from '../shared/assignments';
import { checkedSessionFile, listSessionFiles, previewSessionFile, previewSessionSource } from '../core/session-files';
import { ServerIdentityStore } from '../core/server-identities';
import { EgressClientProxy } from '../core/egress';
import { decodeEgressInvite, userEgressInputSchema } from '../core/egress-config';
import { taskbarAttention, taskbarShouldAlert, type TaskbarAttention } from '../shared/taskbar-attention';
import { planExecuteSchema, planReviseSchema } from '../shared/session-mode';
type DataContext = { workbench: Workbench; toolbox: ToolboxCatalog; toolboxAgent: ToolboxAgent; egress: EgressClientProxy; egressSecretFile: string; broadcast: () => void; notice: (message: string, failure?: import('../shared/user-failure').UserFailure) => void };
type SidebarPanes = { workgroups?: number; files?: number; sessions?: number };
type WindowContext = DataContext & { projectLinkTarget?: string; projectDirectorySetupTarget?: string; projectCreation?: ProjectCreationIntent; selectedProjectId?: string; slot: number; sidebarProjectHeight?: number; sidebarPanes?: SidebarPanes; release: () => Promise<void> };
async function saveFrozenAttachment(owner: BrowserWindow, file: { name: string; localPath: string; sha256: string; size: number }) {
  const stat = await fs.lstat(file.localPath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== file.size || await hashFile(file.localPath) !== file.sha256) throw new Error('附件快照已缺失或变化，无法下载');
  const selected = await dialog.showSaveDialog(owner, { defaultPath: safeFilename(file.name) });
  if (!selected.filePath) return false;
  await fs.copyFile(file.localPath, selected.filePath);
  return true;
}
const windows = new Set<BrowserWindow>(), contexts = new Map<BrowserWindow, WindowContext>(), activeSlots = new Set<number>(), closingWindows = new Set<BrowserWindow>();
const weLinkAuth = new WeLinkAuthActions();
function liveConnectionContexts() { return [...contexts.entries()].filter(([window, context]) => !switchingWindows.has(window) && !closingWindows.has(window) && context.workbench.remote.connected).map(([, context]) => context); }
function broadcastConnections() { for (const window of windows) if (!window.isDestroyed()) window.webContents.send('workbench:event', { type: 'state' }); }
const taskbarSeen = new WeakMap<BrowserWindow, TaskbarAttention>();
const switchingWindows = new Set<BrowserWindow>();
let accountRouting: Promise<unknown> = Promise.resolve();
function routeAccount<T>(operation: () => Promise<T>): Promise<T> { const next = accountRouting.catch(() => {}).then(operation); accountRouting = next; return next; }
let quitting = false; let closing = false; let windowsReady = false; let openingWindow = false;
let sharedServerEndpoint: { host: string; port: number } | undefined;
let pendingWindowRequests = 0;
const entry = rendererEntry(__dirname, runtimeAssets);
app.setName('Team Agent User');
if (process.platform === 'win32') app.setAppUserModelId('local.teamagent.user');
app.setPath('userData', process.env.WORKBENCH_DATA_DIR || path.join(app.getPath('appData'), 'TeamAgentUser'));
const applicationLogs = installLogging(app.getPath('userData'), 'user');
const serverIdentities = new ServerIdentityStore(path.join(app.getPath('userData'), 'server-identities.json'));
async function closeDataContext(context: DataContext) { await context.toolboxAgent.close(); await context.workbench.close(); await context.egress.stop(); }
const accountWorkspaces = new AccountWorkspacePool<DataContext>(async (profile, seedRoot) => createDataContext(await migrateAccountWorkspace(app.getPath('userData'), profile, seedRoot)), closeDataContext);
async function syncServerIdentities(clearKey?: string) {
  const identities = serverIdentities.snapshot();
  await Promise.all([...new Map([...contexts.values()].map(context => [context.workbench, context])).values()].map(async context => {
    const settings = context.workbench.store.settings;
    settings.trustedServerIdentities = { ...identities };
    if (clearKey) {
      if (context.workbench.remote.profile && serverIdentityKey(context.workbench.remote.profile.host, context.workbench.remote.profile.port) === clearKey) context.workbench.remote.disconnect();
      settings.connections = settings.connections.map(profile => serverIdentityKey(profile.host, profile.port) === clearKey ? { ...profile, fingerprint: '' } : profile);
      if (settings.workspaceSnapshot && serverIdentityKey(settings.workspaceSnapshot.profile.host, settings.workspaceSnapshot.profile.port) === clearKey) settings.workspaceSnapshot.profile.fingerprint = '';
    }
    await context.workbench.store.save(); context.broadcast();
  }));
}
const personalWindows = new Set<BrowserWindow>();
let personalContext: DataContext | undefined;
let personalRelay: DataContext | undefined;
function actionContext(action: string, raw: any, owner: BrowserWindow, preferPersonal = false): DataContext {
  const team = contexts.get(owner)!;
  if (action === 'toolbox.skill.use') return actionContext('session.send', { id: raw?.sessionId }, owner, preferPersonal);
  if (action.startsWith('toolbox.')) return personalContext || team;
  if (personalContext && action.startsWith('scheduledTask.') && raw?.id && (personalContext.workbench.scheduled.ownsTask(raw.id) || personalContext.workbench.scheduled.ownsRun(raw.id))) return personalContext;
  if (personalContext && action === 'scheduledTask.deleteRuns' && Array.isArray(raw?.ids)) {
    const count = raw.ids.filter((id: string) => personalContext!.workbench.scheduled.ownsRun(id)).length;
    if (count && count !== raw.ids.length) throw Error('请分别删除不同账号的运行记录');
    if (count) return personalContext;
  }
  preferPersonal ||= personalWindows.has(owner);
  if (personalContext && !['project.link', 'project.create', 'project.initialize', 'local.move'].includes(action) && raw?.projectId && personalContext.workbench.projectSync.projects().some(project => project.id === raw.projectId)) return personalContext;
  if (!personalContext || action === 'snapshot' || action === 'workspace.select' || action === 'layout.sidebar' || action.startsWith('account.') || action === 'local.move' || /^(remote\.|group\.|project\.|assignment\.|question\.|rsi\.|content\.|team\.|directions\.)/.test(action)) return team;
  if (action.startsWith('local.')) return personalContext;
  if (raw?.projectId && personalContext.workbench.projectSync.projects().some(project => project.id === raw.projectId)) return personalContext;
  if (Array.isArray(raw?.ids)) { const localIds = new Set([...personalContext.workbench.store.sessions, ...personalContext.workbench.store.drafts].map(item => item.id)); if (raw.ids.some((id: string) => localIds.has(id)) && !raw.ids.every((id: string) => localIds.has(id))) throw new Error('请分别处理未分项目和团队项目中的记录'); if (raw.ids.every((id: string) => localIds.has(id))) return personalContext; }
  const requestedId = action.startsWith('sidechat.') ? raw?.parentId : raw?.id || raw?.parentId || raw?.sessionId;
  const sessionId = team.workbench.sideChatParentId(requestedId) || personalContext.workbench.sideChatParentId(requestedId) || requestedId;
  if (sessionId && /^session\.file/.test(action) && !team.workbench.store.sessions.some(session => session.id === sessionId) && personalContext.workbench.scheduled.ownsSession(sessionId)) return personalContext;
  if (sessionId && !preferPersonal && team.workbench.store.conclusions.some(item => item.id === sessionId)) return team;
  if (sessionId && (personalContext.workbench.store.sessions.some(item => item.id === sessionId) || personalContext.workbench.store.drafts.some(item => item.id === sessionId) || personalContext.workbench.store.conclusions.some(item => item.id === sessionId))) return personalContext;
  if (raw?.projectId && raw.projectId !== PERSONAL_PROJECT_ID) return team;
  if (raw?.id && (team.workbench.store.sessions.some(item => item.id === raw.id) || team.workbench.store.drafts.some(item => item.id === raw.id))) return team;
  if (raw?.projectId === PERSONAL_PROJECT_ID || preferPersonal) return personalContext;
  return team;
}
async function alignPersonalRelay(team: DataContext, action: string, raw: any) {
  if (action.startsWith('toolbox.')) return;
  // Importing history must not inherit, validate, or switch the model's relay.
  if (!personalContext || action.startsWith('welink.') || action === 'settings.agent.save' || isNativeSessionRecordAction(action) || action === 'session.codexDesktop.disable' || action === 'session.codexDesktop.cancel') return;
  const local = personalContext.workbench;
  if (!local.store.settings.egress && team.workbench.store.settings.egress) {
    const settings = structuredClone(team.workbench.store.settings.egress), accessCode = await readProtected(team.egressSecretFile);
    await applyClientEgress(personalContext, { settings, accessCode });
  }
  const central = local.store.settings.egress?.viaSharedServer;
  const draft = local.store.drafts.find(item => item.id === raw?.id);
  const requestedSessionId = draft?.sessionId || (action.startsWith('sidechat.') ? raw?.parentId : raw?.id || raw?.parentId || raw?.sessionId);
  const session = action === 'rsi.run' ? local.store.sessions.filter(item => item.purpose === 'work' && !item.closedAt).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] : local.store.sessions.find(item => item.id === (local.sideChatParentId(requestedSessionId) || requestedSessionId));
  const route = raw?.networkRoute || session?.networkRoute || (local.store.settings.egress?.enabled ? 'management' : 'direct');
  const executing = /^(session\.(create|send|enqueue|editLast|queue\.(?:sideChat|steer|retry)|retry|mode|model|network|permission|native|codexDesktop|desktopSync)|draft\.(prepare|retry|reorganize)|conclusion\.merge\.prepare|subsession\.create|sidechat\.(create|send)|provider\.(auth|catalog|login$)|rsi\.run|egress\.test)/.test(action);
  if (central && executing && route === 'management') {
    const identity = team.workbench.remote.connected && team.workbench.remote.profile ? accountIdentity(team.workbench.remote.profile) : undefined;
    assertPersonalRelay(route, central, identity, session);
    if (personalRelay && personalRelay !== team && local.store.sessions.some(item => item.networkRoute === 'management' && (['starting', 'running', 'approval'].includes(item.status) || (local.activity.busy || local.rsi.busy)))) throw new Error('本机会话正在使用另一个中央账号中转，请先结束任务');
    personalRelay = team;
    if (session && !session.relayAccount && session.networkRoute === 'management') { session.relayAccount = identity; await local.store.save(); }
  }
  personalContext.egress.sharedServerConnectionChanged(!!personalRelay?.workbench.remote.connected);
}
const id = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(?:-[1-5])?$/i), text = z.string().max(2 * 1024 * 1024), provider = z.enum(['codex', 'cursor', 'claude']);
const sessionInput = z.object({ id });
const capability = z.object({ id: z.string().min(1).max(500), kind: z.enum(['skill', 'plugin']), name: z.string().min(1).max(200) });
async function chooseFiles(owner: BrowserWindow) { return (await dialog.showOpenDialog(owner, { title: '选择要共享的文件', properties: ['openFile', 'multiSelections'] })).filePaths; }
async function dispatch(action: string, raw: unknown, owner: BrowserWindow, preferPersonal = false): Promise<unknown> {
  if (!PROJECT_AI_RECOMMENDATIONS_ENABLED && action.startsWith('rsi.')) throw new Error('此操作暂不可用');
  const active = contexts.get(owner);
  const context = actionContext(action, raw, owner, preferPersonal); if (!context) throw new Error('当前窗口的独立工作台尚未就绪');
  const { workbench, egress, broadcast, notice } = context;
  if (context === personalContext && active) await alignPersonalRelay(active, action, raw);
  if (!['snapshot', 'remote.connect', 'project.connection.open'].includes(action)) workbench.assertAccountReady();
  const setupActions = new Set(['project.create', 'project.connection.setup.dismiss', 'project.directory.prompt.dismiss', 'project.connection.disconnect', 'project.connection.retry', 'snapshot', 'workspace.select', 'local.move', 'project.creation.dismiss', 'group.control', 'team.cache.read', 'content.updates', 'content.updates.read', 'content.updates.clear', 'content.updates.dismiss', 'settings.save', 'settings.agent.save', 'layout.sidebar', 'providers.detect', 'provider.auth', 'provider.login.cancel', 'choose.directory', 'choose.executable', 'choose.certificate', 'guard.connection.test', 'server.identity.forget', 'remote.connect', 'project.connection.open', 'remote.disconnect', 'provider.login', 'open.data', 'open.link', 'copy', 'session.stop', 'session.completion.read', 'remote.manifest', 'session.history', 'handoff.read', 'egress.configure', 'egress.test']);
  if (!setupActions.has(action) && !action.startsWith('toolbox.')) workbench.assertWorkspace();
  switch (action) {
    case 'toolbox.catalog.list': return context.toolbox.list();
    case 'toolbox.catalog.discover': return context.toolbox.discover(toolboxMcpDiscoverInput.parse(raw).url);
    case 'toolbox.catalog.addMcp': {
      const { url, tools } = toolboxMcpAddInput.parse(raw);
      return context.toolbox.addMcp(url, tools);
    }
    case 'toolbox.catalog.import': {
      const { kind } = toolboxImportInput.parse(raw);
      const result = await dialog.showOpenDialog(owner, kind === 'skill'
        ? { title: '选择包含 SKILL.md 的目录', properties: ['openDirectory'] }
        : { title: '选择 toolbox.json', properties: ['openFile'], filters: [{ name: '工具箱接入清单', extensions: ['json'] }] });
      const selected = result.filePaths[0];
      if (!selected || result.canceled) return null;
      return kind === 'skill' ? context.toolbox.addSkill(selected) : context.toolbox.importManifest(selected);
    }
    case 'toolbox.catalog.refresh': return context.toolbox.refresh(toolboxCardInput.parse(raw).cardId);
    case 'toolbox.catalog.remove': return context.toolbox.remove(toolboxCardInput.parse(raw).cardId);
    case 'toolbox.agent.options': return context.toolboxAgent.options(toolboxAgentOptionsInput.parse(raw).cardId);
    case 'toolbox.agent.configure': {
      const { cardId, choice } = toolboxAgentConfigureInput.parse(raw);
      return context.toolboxAgent.configure(cardId, choice);
    }
    case 'toolbox.agent.pick': {
      const selected = await dialog.showOpenDialog(owner, { title: '选择本次工具运行的 UTF-8 参考文件', properties: ['openFile', 'multiSelections'],
        filters: [{ name: '文本资料', extensions: ['txt', 'md', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml', 'log', 'xml', 'ini', 'toml'] }] });
      return selected.canceled ? [] : context.toolboxAgent.pick(String(owner.id), selected.filePaths);
    }
    case 'toolbox.agent.start': return context.toolboxAgent.start(String(owner.id), toolboxAgentStartInput.parse(raw));
    case 'toolbox.agent.list': return context.toolboxAgent.list();
    case 'toolbox.agent.get': return context.toolboxAgent.get(toolboxAgentRunInput.parse(raw).id);
    case 'toolbox.agent.followup': {
      const { id, text } = toolboxAgentFollowupInput.parse(raw);
      return context.toolboxAgent.followup(id, text);
    }
    case 'toolbox.agent.cancel': return context.toolboxAgent.cancel(toolboxAgentRunInput.parse(raw).id);
    case 'toolbox.agent.finish': return context.toolboxAgent.finish(toolboxAgentRunInput.parse(raw).id);
    case 'toolbox.mcp.run': return context.toolbox.run(toolboxMcpRunInput.parse(raw));
    case 'toolbox.mcp.cancel': return context.toolbox.cancel(toolboxRequestInput.parse(raw).requestId);
    case 'toolbox.mcp.history': return context.toolbox.history();
    case 'toolbox.skill.use': {
      const p = toolboxSkillUseInput.parse(raw);
      workbench.assertWorkspace();
      if (!supportsToolboxAgent(workbench.session(p.sessionId).provider)) throw Error('请选择 Codex 或 Claude Code 会话使用工具箱 Skill');
      if (active && context === personalContext) await alignPersonalRelay(active, 'session.send', { id: p.sessionId });
      const { skill, requiredMcp } = await (personalContext || active || context).toolbox.skill(p.cardId, p.entryId);
      const selection = await useToolboxSkill(workbench, p.sessionId, skill, requiredMcp);
      return dispatch('session.send', { id: p.sessionId, text: p.text, capabilities: [selection] }, owner, preferPersonal);
    }
    case 'toolbox.trace.pick': {
      const { kind } = z.object({ kind: z.enum(['trajectory', 'gold']) }).parse(raw);
      const trajectory = kind === 'trajectory';
      const { filePaths } = await dialog.showOpenDialog(owner, {
        title: trajectory ? '选择答题轨迹' : '选择金标工作簿',
        properties: ['openFile'],
        filters: trajectory ? [{ name: '答题轨迹', extensions: ['json'] }] : [{ name: '金标工作簿', extensions: ['xlsx'] }],
      });
      return filePaths[0] ? workbench.traceAnalysis.pick(kind, filePaths[0]) : null;
    }
    case 'toolbox.trace.list': return workbench.traceAnalysis.list();
    case 'toolbox.trace.get': return workbench.traceAnalysis.get(z.object({ id: z.uuid() }).parse(raw).id);
    case 'toolbox.trace.pick-many': {
      const { filePaths } = await dialog.showOpenDialog(owner, {
        title: '批量选择答题轨迹', properties: ['openFile', 'multiSelections'],
        filters: [{ name: '答题轨迹', extensions: ['json'] }],
      });
      return workbench.traceAnalysis.pickTrajectories(filePaths);
    }
    case 'toolbox.trace.batch-start': {
      const p = z.object({
        goldId: z.uuid(), entries: z.array(z.object({ trajectoryId: z.uuid(), rowId: z.string().regex(/^\d+:\d+$/) })).min(2).max(traceBatchLimit),
        outputDirectory: z.string().trim().min(1).optional(),
      }).parse(raw);
      return workbench.traceAnalysis.startBatch(p.goldId, p.entries, p.outputDirectory);
    }
    case 'toolbox.trace.batch-list': return workbench.traceAnalysis.listBatches();
    case 'toolbox.trace.batch-get': return workbench.traceAnalysis.getBatch(z.object({ id: z.uuid() }).parse(raw).id);
    case 'toolbox.trace.batch-cancel': return workbench.traceAnalysis.cancelBatch(z.object({ id: z.uuid() }).parse(raw).id);
    case 'toolbox.trace.batch-resume': return workbench.traceAnalysis.resumeBatch(z.object({ id: z.uuid() }).parse(raw).id);
    case 'toolbox.trace.start': {
      const p = z.object({ trajectoryId: z.uuid(), goldId: z.uuid(), rowId: z.string().regex(/^\d+:\d+$/), outputDirectory: z.string().trim().min(1).optional() }).parse(raw);
      return workbench.traceAnalysis.start(p.trajectoryId, p.goldId, p.rowId, p.outputDirectory);
    }
    case 'toolbox.trace.retry': return workbench.traceAnalysis.retry(z.object({ id: z.uuid() }).parse(raw).id);
    case 'toolbox.trace.cancel': workbench.traceAnalysis.cancel(z.object({ id: z.uuid() }).parse(raw).id); return true;
    case 'toolbox.trace.evidence': {
      const p = z.object({ id: z.uuid(), reference: traceEvidenceSchema }).parse(raw);
      return workbench.traceAnalysis.evidence(p.id, p.reference);
    }
    case 'toolbox.trace.export-package': {
      const p = z.object({ id: z.uuid(), outputDirectory: z.string().trim().min(1) }).parse(raw);
      return workbench.traceAnalysis.exportPackage(p.id, p.outputDirectory);
    }
    case 'toolbox.trace.export': {
      const p = z.object({ id: z.uuid(), format: z.enum(['md', 'json']) }).parse(raw);
      const content = await workbench.traceAnalysis.report(p.id, p.format);
      const report = await workbench.traceAnalysis.get(p.id);
      const { canceled, filePath } = await dialog.showSaveDialog(owner, {
        title: '导出错误轨迹分析报告', defaultPath: safeFilename(report.title + '-错误轨迹分析') + '.' + p.format,
        filters: [{ name: p.format === 'md' ? 'Markdown' : 'JSON', extensions: [p.format] }],
      });
      if (canceled || !filePath) return false;
      await fs.writeFile(filePath, content, 'utf8');
      return true;
    }
    case 'welink.searchConversations':
    case 'welink.listSavedConversations':
    case 'welink.saveConversation':
    case 'welink.removeSavedConversation':
    case 'welink.listMessages':
    case 'welink.getGroupSpace':
    case 'welink.verifyGroupSpace':
    case 'welink.bindGroupSpace':
    case 'welink.listOnebox':
      return handleWeLinkAction(action, raw, workbench, { appDataRoot: app.getPath('userData') });
    case 'welink.attach': {
      const { id, sources } = weLinkAttachSchema.parse(raw);
      return workbench.attachWeLink(id, sources, async groupId => (await getWeLinkGroupSpace(workbench, groupId))?.spaceId);
    }
    case 'welink.preview': {
      const { id: sessionId, sourceIds } = z.object({ id, sourceIds: z.array(z.uuid()).min(1) }).parse(raw);
      const available = new Map(workbench.welinkSession(sessionId).sources.map(source => [source.id, source]));
      const selected = [...new Set(sourceIds)].map(sourceId => {
        const source = available.get(sourceId);
        if (!source?.welink) throw new Error('WeLink 资料不属于当前会话，或已移除');
        return source;
      });
      return previewWeLinkReferences(selected);
    }
    case 'welink.detach': {
      const params = z.object({ id, sourceId: z.uuid() }).parse(raw);
      workbench.welinkSession(params.id);
      return workbench.detachPendingSource(params.id, params.sourceId, true);
    }
    case 'workspace.select': {
      const p = z.object({ personal: z.boolean(), projectId: z.string().optional() }).parse(raw);
      return routeAccount(async () => {
        if (contexts.get(owner) !== active || owner.isDestroyed()) throw new Error('窗口已改变，请重新选择项目');
        const profile = active!.workbench.snapshot().connection?.profile || active!.workbench.snapshot().settings.workspaceSnapshot?.profile;
        const selectedProjectId = workspaceSelection(p.personal, p.projectId, personalContext?.workbench.projectSync.projects() || [], profile);
        await atomicJson(windowStateFile(active!.slot), { profile, selectedProjectId, sidebarProjectHeight: active!.sidebarProjectHeight, sidebarPanes: active!.sidebarPanes });
        active!.selectedProjectId = selectedProjectId;
        if (p.personal) personalWindows.add(owner); else personalWindows.delete(owner);
        return true;
      });
    }
    case 'local.group.save': { const p = z.object({ id: id.optional(), name: z.string().max(120) }).parse(raw); return workbench.savePersonalGroup(p.name, p.id); }
    case 'local.group.delete': return workbench.dissolvePersonalGroup(z.object({ id }).parse(raw).id);
    case 'local.session.group': { const p = z.object({ id, groupId: id.optional() }).parse(raw); return workbench.assignPersonalGroup(p.id, p.groupId); }
    case 'local.move': {
      const p = z.object({ projectId: z.string().min(1), sessionId: id.optional(), groupId: id.optional(), folderId: projectFolderIdSchema.optional() }).parse(raw);
      const local = personalContext!.workbench;
      const source = p.groupId || local.store.sessions.some(session => session.id === p.sessionId) ? local : workbench;
      return source === local && !local.projectSync.projects().some(project => project.id === p.projectId)
        ? local.movePersonalTo(workbench, p.projectId, p)
        : source.moveWithinLocal(p.projectId, p);
    }
    case 'scheduledTask.list': {
      const p = z.object({ projectId: z.string().optional() }).parse(raw || {});
      return [...new Set([contexts.get(owner)?.workbench, personalContext?.workbench].filter(Boolean))].flatMap(value => value!.scheduled.list(p.projectId));
    }
    case 'scheduledTask.location': { const p = z.object({ projectId: z.string() }).parse(raw); return workbench.scheduledLocation(p.projectId); }
    case 'scheduledTask.pickAttachments': { const p = z.object({ projectId: z.string() }).parse(raw); workbench.assertCanWork(workbench.projectBinding(p.projectId)); return workbench.scheduled.stage(await chooseFiles(owner)); }
    case 'scheduledTask.save': { const p = z.object({ id: z.string().uuid().optional(), input: scheduledTaskInputSchema }).parse(raw); const target = actionContext(action, { id: p.id, projectId: p.input.projectId }, owner); return target.workbench.scheduled.saveTask(p.input, p.id); }
    case 'scheduledTask.attach': { const p = z.object({ id: z.string().uuid() }).parse(raw); return workbench.scheduled.attachments(p.id, await chooseFiles(owner)); }
    case 'scheduledTask.detach': { const p = z.object({ id: z.string().uuid(), sourceId: z.string().uuid() }).parse(raw); return workbench.scheduled.attachments(p.id, [], p.sourceId); }
    case 'scheduledTask.pause': { const p = z.object({ id: z.string().uuid(), paused: z.boolean() }).parse(raw); return workbench.scheduled.pause(p.id, p.paused); }
    case 'scheduledTask.runNow': return workbench.scheduled.runNow(z.object({ id: z.string().uuid() }).parse(raw).id);
    case 'scheduledTask.delete': { const p = z.object({ id: z.string().uuid(), deleteHistory: z.boolean().default(false) }).parse(raw); return workbench.scheduled.remove(p.id, p.deleteHistory); }
    case 'scheduledTask.runs': {
      const p = z.object({ projectId: z.string().optional(), taskId: z.string().uuid().optional(), offset: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(100).default(30) }).parse(raw || {});
      const all = [...new Set([contexts.get(owner)?.workbench, personalContext?.workbench].filter(Boolean))].flatMap(value => value!.scheduled.runs(p.projectId, p.taskId, 0, Number.MAX_SAFE_INTEGER).items).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
      return { items: all.slice(p.offset, p.offset + p.limit), total: all.length };
    }
    case 'scheduledTask.open': return workbench.scheduled.open(z.object({ id: z.string().uuid() }).parse(raw).id);
    case 'scheduledTask.historyPage': { const p = z.object({ id: z.string().uuid(), before: z.number().int().nonnegative(), limit: z.number().int().min(1).max(transcriptPageSize).default(transcriptPageSize) }).parse(raw); return workbench.scheduled.page(p.id, p.before, p.limit); }
    case 'scheduledTask.continue': return workbench.scheduled.continueRun(z.object({ id: z.string().uuid() }).parse(raw).id);
    case 'scheduledTask.stop': return workbench.scheduled.stop(z.object({ id: z.string().uuid() }).parse(raw).id);
    case 'scheduledTask.deleteRuns': return workbench.scheduled.deleteRuns(z.object({ ids: z.array(z.string().uuid()).min(1).max(100) }).parse(raw).ids);
    case 'snapshot': {
      const known = z.object({ accountKey: z.string(), sessions: z.record(z.string(), z.string().max(100)).optional() }).optional().parse(raw);
      const snapshot = switchingWindows.has(owner) ? scopeAccountSnapshot({ ...workbench.snapshot(), accountChanging: true }) : workbench.snapshot();
      const local = personalContext?.workbench.snapshot();
      const full = { ...snapshot, projectLinkTarget: active!.projectLinkTarget, projectDirectorySetupTarget: active!.projectDirectorySetupTarget, projectSync: { ...snapshot.projectSync, ...local?.projectSync }, workspaceReady: true, selectedProjectId: active!.selectedProjectId, projectCreation: active!.projectCreation,
        reusableConnections: reusableProjectConnections(liveConnectionContexts().map(value => value.workbench.remote.profile!)),
        sideChats: [...(local?.sideChats || []), ...(snapshot.sideChats || [])], sessions: [...(local?.sessions || []), ...snapshot.sessions], drafts: [...(local?.drafts || []), ...snapshot.drafts],
        inputs: { ...snapshot.inputs, ...local?.inputs }, activeTurns: { ...snapshot.activeTurns, ...local?.activeTurns },
        activity: { ...snapshot.activity, jobs: [...(snapshot.activity?.jobs || []), ...(local?.activity?.jobs || [])] },
        personal: local && { localRecordSaveFailure: local.localRecordSaveFailure, settings: local.settings, providers: local.providers, auth: local.auth, egress: personalContext!.egress.status() },
        settings: { ...snapshot.settings, personalGroups: local?.settings.personalGroups || [], sidebarProjectHeight: active!.sidebarProjectHeight, sidebarPanes: active!.sidebarPanes, defaultServer: sharedServerEndpoint }, egress: egress.status() };
      return compactSnapshotContent(full as Snapshot, known?.accountKey, known?.sessions, true);
    }
    case 'localRecord.retrySave': return workbench.retryBackgroundRecordSave();
    case 'project.connection.open': { const p = z.object({ localProjectId: z.string().optional(), key: z.string().min(1), projectId: z.string().optional(), createProject: projectCreationInputSchema.optional() }).parse(raw); return openProjectConnection(owner, p.key, p.projectId, p.createProject, p.localProjectId); }
    case 'project.connection.retry': { const p = z.object({ projectId: z.string().min(1) }).parse(raw); await workbench.connectProject(p.projectId); return true; }
    case 'project.connection.disconnect': { const p = z.object({ projectId: z.string().min(1) }).parse(raw); await workbench.disconnectProject(p.projectId); return true; }
    case 'project.connection.setup.dismiss': { active!.projectLinkTarget = undefined; return true; }
    case 'project.directory.prompt.dismiss': { const p = z.object({ projectId: z.string().min(1), contextKey: z.string().max(4096), skip: z.boolean().default(false) }).parse(raw); active!.projectDirectorySetupTarget = undefined; if (p.skip) await workbench.dismissProjectDirectoryPrompt(p.projectId, p.contextKey); return true; }
    case 'project.creation.dismiss': { const p = z.object({ id: z.string() }).parse(raw); if (active!.projectCreation?.id === p.id) { active!.projectCreation = undefined; broadcast(); } return true; }
    case 'egress.configure': {
      await applyClientEgress(context, await prepareClientEgress(context, userEgressInputSchema.parse(raw)));
      if (workbench.store.settings.egress?.enabled) void egress.probe().catch(() => {}); broadcast(); return egress.status();
    }
    case 'egress.test': {
      const input = z.object({ networkRoute: z.enum(['direct', 'management']).optional(), provider: z.enum(['codex', 'cursor', 'claude']).optional() }).optional().parse(raw);
      const route = input?.networkRoute;
      if (route === 'direct') return { enabled: false, configured: true, running: true, available: true, detail: '使用本机网络（沿用电脑代理设置）', hasAccessCode: false };
      if (route === 'management' && !egress.status().enabled) throw new Error('该会话的管理端出口尚未启用');
      // Codex/Claude may use custom API endpoints; retain their native checks.
      await egress.probe(input?.provider === 'cursor' ? 'cursor' : undefined); broadcast(); return egress.status();
    }
    case 'settings.agent.save': {
      await saveAgentSettings(workbench.store, raw, provider => workbench.accounts.invalidate(provider));
      broadcast(); return true;
    }
    case 'settings.save': {
      const next: import('../shared/types').Settings = settingsSchema.parse(raw);
      // Settings forms must not overwrite newer local inbox/alias changes with a stale snapshot.
      for (const key of ['contentSeen', 'contentUpdates', 'contentAliases', 'dismissedContentUpdateIds', 'egress', 'projectDirectories', 'projectFolders', 'betaFeatures', 'personalGroups'] as const) Object.assign(next, { [key]: workbench.store.settings[key] });
      for (const p of ['codex', 'cursor', 'claude'] as const) if (next.providerPaths[p] !== workbench.store.settings.providerPaths[p]) workbench.accounts.invalidate(p);
      next.verifiedLocalWorkspace = workbench.store.settings.verifiedLocalWorkspace; next.workspaceSnapshot = workbench.store.settings.workspaceSnapshot; workbench.store.settings = next; await workbench.store.save(); broadcast(); return true;
    }
    case 'layout.sidebar': {
      const pane = z.number().int().min(80).max(2000);
      const p = z.object({ height: z.number().int().min(180).max(4000).optional(), workgroups: pane.optional(), files: pane.optional(), sessions: pane.optional() }).refine(value => value.height !== undefined || value.workgroups !== undefined || value.files !== undefined || value.sessions !== undefined).parse(raw);
      return routeAccount(async () => {
        if (contexts.get(owner) !== active || owner.isDestroyed()) throw new Error('窗口已改变，请重新调整布局');
        if (p.height !== undefined) active!.sidebarProjectHeight = p.height;
        active!.sidebarPanes = { ...active!.sidebarPanes, ...(p.workgroups !== undefined ? { workgroups: p.workgroups } : {}), ...(p.files !== undefined ? { files: p.files } : {}), ...(p.sessions !== undefined ? { sessions: p.sessions } : {}) };
        await atomicJson(windowStateFile(active!.slot), { profile: active!.workbench.store.settings.workspaceSnapshot?.profile, sidebarProjectHeight: active!.sidebarProjectHeight, sidebarPanes: active!.sidebarPanes, selectedProjectId: active!.selectedProjectId });
        return true;
      });
    }
    case 'beta.set': { const p = z.object({ feature: z.enum(['sessionHandoff', 'subsessions', 'cursorDesktopSync']), enabled: z.boolean() }).parse(raw); return workbench.setBetaFeature(p.feature, p.enabled); }
    case 'providers.detect': {
      const input = z.object({ providers: z.array(z.enum(visibleAgentProviders)).min(1).max(visibleAgentProviders.length) }).strict().optional().parse(raw);
      return workbench.detect(input?.providers);
    }
    case 'account.sync': await workbench.accountSync.sync(); return workbench.accountSync.state;
    case 'account.sync.resolve': { const p = z.object({ key: z.string(), token: z.string(), choice: z.enum(['local', 'remote', 'merged', 'both']), fields: z.array(z.object({ path: z.array(z.string()).max(20), text: text })).max(100).optional() }).parse(raw); await workbench.accountSync.resolve(p.key, p.choice, p.token, p.fields); return workbench.accountSync.state; }
    case 'account.sync.undo': { await workbench.accountSync.undo(z.object({ id: z.string().uuid() }).parse(raw).id); return workbench.accountSync.state; }
    case 'directions.list': return refreshTeamCache(workbench, { action }, () => workbench.listDirections());
    case 'directions.save': return workbench.saveDirections(z.object({ directions: z.unknown() }).parse(raw).directions);
    case 'workspace.research': return workbench.researchWorkspace();
    case 'project.directory.save': { const p = z.object({ projectId: z.string().min(1), directory: z.string().max(32768), contextKey: z.string().max(4096) }).parse(raw); return workbench.saveProjectDirectory(p.projectId, p.directory, p.contextKey); }
    case 'project.directory.impact': return workbench.projectDirectoryImpact(z.object({ projectId: z.string().min(1) }).parse(raw).projectId);
    case 'project.folder.save': return workbench.saveProjectFolder(projectFolderInputSchema.parse(raw));
    case 'project.folder.move': {
      const p = z.object({ projectId: z.string().min(1), sessionId: id, folderId: projectFolderIdSchema.optional() }).parse(raw);
      return workbench.moveSessionToProjectFolder(p.projectId, p.sessionId, p.folderId);
    }
    case 'session.directory.mode': { const p = z.object({ id, mode: z.enum(['project', 'fixed']) }).parse(raw); return workbench.setSessionDirectoryMode(p.id, p.mode); }
    case 'provider.auth': {
      const p = z.object({ provider, cwd: z.string().optional(), networkRoute: z.enum(['direct', 'management']).optional() }).parse(raw);
      return workbench.accounts.check(p.provider, p.cwd || workbench.store.settings.localWorkspace || app.getPath('home'), p.networkRoute);
    }
    case 'provider.login.cancel': workbench.accounts.cancel(z.object({ provider }).parse(raw).provider); return true;
    case 'provider.catalog': { const p = z.object({ provider, cwd: text.min(1), networkRoute: z.enum(['direct', 'management']).optional(), forceRefresh: z.boolean().optional() }).parse(raw); return workbench.catalog(p.provider, p.cwd, p.networkRoute, p.forceRefresh); }
    case 'session.capabilities': { const p = z.object({ id, forceRefresh: z.boolean().optional(), kind: z.enum(['skill', 'plugin']).optional() }).parse(raw); return workbench.capabilities(p.id, p.forceRefresh, p.kind); }
    case 'session.modes': return workbench.modes(z.object({ id }).parse(raw).id);
    case 'session.compact': return workbench.compactSession(z.object({ id }).parse(raw).id);
    case 'session.mode': { const p = z.object({ id, mode: z.enum(['default', 'plan', 'ask']) }).parse(raw); return workbench.changeMode(p.id, p.mode); }
    case 'session.plan.confirmRetry': { const p = planExecuteSchema.parse(raw); return workbench.confirmPlanRetry(p.id, p.messageId); }
    case 'session.plan.execute': { const p = planExecuteSchema.parse(raw); return workbench.executePlan(p.id, p.messageId); }
    case 'session.plan.revise': { const p = planReviseSchema.parse(raw); return workbench.revisePlan(p.id, p.messageId, p.text); }
    case 'session.tools.configuration': { const p = z.object({ id, kind: z.enum(['mcp', 'skill', 'plugin']) }).parse(raw); const file = await workbench.toolConfiguration(p.id, p.kind); const error = await shell.openPath(file); if (error) throw new Error('无法打开配置，请检查本机文件关联。'); return true; }
    case 'session.skills.configure': { const p = z.object({ id, skillId: z.string().min(1).max(1000), enabled: z.boolean() }).parse(raw); return workbench.configureSkill(p.id, p.skillId, p.enabled); }
    case 'session.mcp': { const p = z.object({ id, refresh: z.boolean().optional() }).parse(raw); return workbench.mcpCatalog(p.id, p.refresh); }
    case 'session.mcp.add': { const p = z.object({ id, server: mcpServerInputSchema }).parse(raw); return workbench.mcpWrite(p.id, p.server); }
    case 'session.mcp.toggle': { const p = z.object({ id, name: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), enabled: z.boolean() }).parse(raw); return workbench.mcpWrite(p.id, { name: p.name, enabled: p.enabled }); }
    case 'session.mcp.editable': { const p = z.object({ id, name: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/) }).parse(raw); return workbench.mcpEditable(p.id, p.name); }
    case 'session.mcp.update': { const p = z.object({ id, server: mcpServerInputSchema }).parse(raw); return workbench.mcpWrite(p.id, { operation: 'update', server: p.server }); }
    case 'session.mcp.remove': { const p = z.object({ id, name: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/) }).parse(raw); return workbench.mcpWrite(p.id, { operation: 'remove', name: p.name }); }
    case 'session.mcp.login': {
      const p = z.object({ id, name: z.string().min(1).max(200) }).parse(raw);
      const url = await workbench.mcpLogin(p.id, p.name); if (typeof url === 'string') await shell.openExternal(url); return true;
    }
    case 'provider.permissions': { const p = z.object({ provider, cwd: text.min(1), networkRoute: z.enum(['direct', 'management']).optional() }).parse(raw); return workbench.inspectPermissions(p.provider, p.cwd, p.networkRoute); }
    case 'provider.cursorReview': return workbench.configureCursorReview(z.object({ cwd: text.min(1) }).parse(raw).cwd);
    case 'session.permissions': { const p = z.object({ id, mode: z.enum(['inherit', 'review', 'auto', 'full']), stop: z.boolean().optional() }).parse(raw); return workbench.changePermissions(p.id, p.mode, p.stop); }
    case 'session.model': { const p = z.object({ id, model: z.string().trim().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/), stop: z.boolean().optional() }).parse(raw); return workbench.changeModel(p.id, p.model, p.stop); }
    case 'session.reasoningEffort': { const p = z.object({ id, effort: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/).nullable() }).parse(raw); return workbench.changeReasoningEffort(p.id, p.effort); }
    case 'session.network': { const p = z.object({ id, networkRoute: z.enum(['direct', 'management']) }).parse(raw); return workbench.changeNetworkRoute(p.id, p.networkRoute, workbench.personal && workbench.store.settings.egress?.viaSharedServer && active?.workbench.remote.profile ? accountIdentity(active.workbench.remote.profile) : undefined); }
    case 'guard.connection.test': {
      const p = z.object({ certificateFile: z.string().trim().max(32768).optional(), cwd: z.string().optional(), networkRoute: z.enum(['direct', 'management']).optional(), providerPath: z.string().optional(), sessionId: id.optional() }).parse(raw);
      return workbench.checkGuardConnection(p.certificateFile, p.cwd, p.networkRoute, p.providerPath, p.sessionId);
    }
    case 'choose.certificate': return (await dialog.showOpenDialog(owner, { title: '选择企业 CA 证书', properties: ['openFile'], filters: [{ name: 'CA 证书', extensions: ['pem', 'crt', 'cer'] }] })).filePaths[0] || '';
    case 'choose.directory': return (await dialog.showOpenDialog(owner, { properties: ['openDirectory'] })).filePaths[0] || '';
    case 'choose.executable': return (await dialog.showOpenDialog(owner, { title: '选择 CLI 程序（不是编辑器）', properties: ['openFile'], filters: [{ name: 'CLI', extensions: ['exe', 'cmd', 'ps1'] }] })).filePaths[0] || '';
    case 'remote.connect': {
      const p = z.object({ localProjectId: z.string().optional(), profile: profileSchema, password: z.string().min(1).max(4096), newPassword: newAccountPasswordSchema.optional(), localPath: z.string().default(''), egress: userEgressInputSchema.optional(), projectId: z.string().optional(), expectedConnection: z.string().optional(), createProject: projectCreationInputSchema.optional() }).parse(raw);
      const key = serverIdentityKey(p.profile.host, p.profile.port);
      const profile = { ...p.profile, fingerprint: p.profile.mode === 'local' ? p.profile.fingerprint : serverIdentities.get(key) };
      return loginWindow(owner, profile, p.password, p.localPath, async fingerprint => {
        const accepted = (await dialog.showMessageBox(owner, {
        type: 'question', title: '首次连接中央节点', message: p.profile.name || '团队中央节点',
        detail: `这是本机第一次连接 ${p.profile.host}:${p.profile.port}，请确认服务器地址填写正确。`,
        buttons: ['取消', '继续登录'], defaultId: 0, cancelId: 0,
        })).response === 1;
        if (accepted) {
          await serverIdentities.remember(key, fingerprint); await syncServerIdentities();
        }
        return accepted;
      }, p.egress, p.newPassword, p.projectId, p.expectedConnection, p.createProject, p.localProjectId);
    }
    case 'server.identity.forget': {
      const p = z.object({ host: z.string().min(1), port: z.number().int().min(1).max(65535) }).parse(raw), key = serverIdentityKey(p.host, p.port);
      await serverIdentities.forget(key); await syncServerIdentities(key); return true;
    }
    case 'project.create': { const p = projectCreateSchema.parse(raw); return workbench.createManagedProject(p.name, p.brief, p.requestId); }
    case 'project.initialize': { const p = z.object({ name: z.string().min(1).max(180), groupName: z.string().min(1).max(80), contextKey: z.string().max(4096), brief: projectBriefSchema }).parse(raw); return workbench.initializeProject(p.name, p.groupName, p.brief, p.contextKey); }
    case 'remote.password': { const p = z.object({ oldPassword: z.string().min(1).max(4096), newPassword: newAccountPasswordSchema }).parse(raw); return workbench.remote.changePassword(p.oldPassword, p.newPassword); }
    case 'remote.disconnect': if (personalRelay === active && personalContext?.workbench.store.sessions.some(session => session.networkRoute === 'management' && (['starting', 'running', 'approval'].includes(session.status) || (personalContext?.workbench.activity.busy || personalContext?.workbench.rsi.busy)))) throw new Error('请先结束使用中央中转的本机会话，再断开连接'); workbench.remote.disconnect(); broadcastConnections(); return true;
    case 'team.cache.read': return readTeamCache(workbench, raw);
    case 'group.control': { const command = raw as any; return ['details', 'directory'].includes(command?.action) ? refreshTeamCache(workbench, { ...command, action: 'group.' + command.action }, () => workbench.groupCommand(command)) : workbench.groupCommand(command); }
    case 'remote.manifest': return workbench.refreshGroups();
    case 'remote.list': { const p = z.object({ projectId: z.string(), path: text }).parse(raw); return workbench.remote.list(workbench.remote.binding(p.projectId), p.path); }
    case 'remote.preview': { const p = z.object({ projectId: z.string(), path: text }).parse(raw); return workbench.remote.preview(workbench.remote.binding(p.projectId), p.path); }
    case 'remote.download': {
      const p = z.object({ projectId: z.string(), path: text }).parse(raw); const binding = workbench.remote.binding(p.projectId);
      const result = await dialog.showSaveDialog(owner, { defaultPath: path.posix.basename(p.path) }); if (!result.filePath) return false;
      await workbench.queue.enqueueDownload(binding, p.path, result.filePath); notice('文件已加入下载队列，可在传输记录查看结果'); return true;
    }
    case 'remote.upload': { const p = z.object({ projectId: z.string(), folder: text }).parse(raw); const binding = workbench.remote.binding(p.projectId); const files = await chooseFiles(owner); if (!files.length) return 0; await workbench.uploadFiles(binding, p.folder, files); return files.length; }
    case 'session.create': {
      const p = z.object({ provider, cwd: text, projectId: z.string().optional(), projectFolderId: projectFolderIdSchema.optional(), personalGroupId: id.optional(), model: z.string().min(1).max(256).regex(/^[^\x00-\x1f]+$/).optional(), reasoningEffort: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/).optional(), permissionMode: z.enum(['inherit', 'review', 'auto', 'full']).optional(), includeBrief: z.boolean().default(true), networkRoute: z.enum(['direct', 'management']).optional(), desktopSync: z.boolean().default(false) }).parse(raw);
      if (p.projectFolderId && (!p.projectId || p.provider !== 'codex')) throw new Error('请选择文件夹所属的项目并使用 Codex 创建会话');
      if ((p.networkRoute || (workbench.store.settings.egress?.enabled ? 'management' : 'direct')) === 'management') {
        const directory = p.projectFolderId ? await workbench.getProjectFolderDirectory(p.projectId!, p.projectFolderId) : p.cwd.trim();
        await workbench.requireAuth(p.provider, directory || await workbench.researchWorkspace(), 'management');
      }
      const session = await workbench.createSession(p.provider, p.cwd, p.projectId, 'work', undefined, p.model, p.permissionMode, p.includeBrief, p.networkRoute, p.desktopSync, p.personalGroupId, false, undefined, p.projectFolderId, p.reasoningEffort);
      if (workbench.personal) { if (session.networkRoute === 'management' && workbench.store.settings.egress?.viaSharedServer && active?.workbench.remote.profile) session.relayAccount = accountIdentity(active.workbench.remote.profile); await workbench.store.save(); }
      return session; }
    case 'session.native.list': return workbench.listNativeSessions(z.object({ provider: z.enum(['codex', 'cursor']) }).parse(raw).provider);
    case 'session.native.link': { const p = z.object({ provider: z.enum(['codex', 'cursor']), nativeId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i), projectId: z.string().min(1) }).parse(raw); return workbench.linkNativeSession(p.provider, p.nativeId, p.projectId); }
    case 'session.native.linkMany': { const nativeId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i); const p = z.object({ provider: z.enum(['codex', 'cursor']), nativeIds: z.array(nativeId).min(1).max(50).optional(), selections: z.array(z.object({ nativeId, hostId: z.string().min(1).max(300).optional() })).min(1).max(50).optional(), projectId: z.string().min(1) }).refine(value => !!value.nativeIds !== !!value.selections, '请选择要导入的会话').parse(raw); return p.selections ? workbench.linkNativeSelections(p.provider, p.selections, p.projectId) : workbench.linkNativeSessions(p.provider, p.nativeIds!, p.projectId); }
    case 'session.native.refresh': return workbench.refreshNativeTranscript(sessionInput.parse(raw).id);
    case 'session.codexDesktop.open': return workbench.openCodexDesktop(sessionInput.parse(raw).id);
    case 'session.codexDesktop.reconnect': return workbench.reconnectCodexDesktop(sessionInput.parse(raw).id);
    case 'session.desktopSync.restore': return workbench.restoreDesktopSync(sessionInput.parse(raw).id);
    case 'session.cursorDesktop.list': { const p=z.object({cwd:z.string().default(''),launch:z.boolean().default(false)}).parse(raw); return workbench.listCursorDesktopSessions(p.cwd,p.launch); }
    case 'session.cursorDesktop.linkMany': { const p=z.object({nativeIds:z.array(z.string().uuid()).min(1).max(50),projectId:z.string().min(1)}).parse(raw); return workbench.linkCursorDesktopSessions(p.nativeIds,p.projectId); }
    case 'session.cursorNative.focus': return workbench.focusCursorNative(sessionInput.parse(raw).id);
    case 'session.cursorNative.settings': {
      const input=z.object({id:z.string(),kind:z.enum(['model','mode','permission']).optional(),value:z.string().min(1).max(256).optional(),revision:z.string().max(24000).optional(),cancel:z.boolean().optional()}).parse(raw);
      return workbench.cursorNativeSettings(input.id,input.kind,input.value,input.revision,input.cancel);
    }
    case 'session.cursorNative.queue': { const p=z.object({id,action:z.enum(['cancel','resume','reconcile','confirm','withdraw']),requestId:z.string().uuid().optional(),nativeMessageId:z.string().uuid().optional()}).parse(raw);return workbench.cursorQueueAction(p.id,p.action,p.requestId,p.nativeMessageId); }
    case 'session.codexDesktop.sync': return workbench.syncCodexDesktop(sessionInput.parse(raw).id);
    case 'session.codexDesktop.createSync': return workbench.createCodexSyncSession(sessionInput.parse(raw).id);
    case 'session.codexDesktop.check': return workbench.checkCodexSync(sessionInput.parse(raw).id);
    case 'session.codexDesktop.cancel': return workbench.cancelCodexSync(sessionInput.parse(raw).id);
    case 'session.codexDesktop.disable': return workbench.disableCodexDesktop(sessionInput.parse(raw).id);
    case 'sidechat.create': { const p = z.object({ parentId: id, selectedText: z.string().max(128 * 1024).default('') }).parse(raw); return workbench.createSideChat(p.parentId, p.selectedText); }
    case 'sidechat.draft': { const p = z.object({ id, parentId: id, text: z.string().max(128 * 1024), references: z.object({ sourceIds: z.array(id).max(1000), capabilities: z.array(capability).max(20).optional() }).optional() }).parse(raw); return workbench.sideChatDraft(p.id, p.text, p.references); }
    case 'sidechat.send': { const p = z.object({ id, parentId: id, text: z.string().max(128 * 1024), references: z.object({ sourceIds: z.array(id).max(1000), capabilities: z.array(capability).max(20).optional() }).optional() }).parse(raw); return workbench.sendSideChat(p.id, p.text, p.references); }
    case 'sidechat.stop': return workbench.stopSideChat(z.object({ id, parentId: id }).parse(raw).id);
    case 'sidechat.close': return workbench.closeSideChat(z.object({ id, parentId: id }).parse(raw).id);
    case 'sidechat.answer': { const p = z.object({ id, parentId: id, requestId: z.string(), option: z.string(), answers: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional() }).parse(raw); return workbench.answerSideChat(p.id, p.requestId, p.option, p.answers); }
    case 'subsession.create': { const p = z.object({ parentId: id, focus: z.string().trim().max(120).default('子会话'), selectedText: z.string().max(128 * 1024).default('') }).parse(raw); return workbench.forkSubsession(p.parentId, p.focus, p.selectedText); }
    case 'subsession.promote': return workbench.promoteSubsession(sessionInput.parse(raw).id);
    case 'sidechat.historyPage':
    case 'subsession.historyPage': {
      const p = z.object({ id, before: z.number().int().nonnegative(), limit: z.number().int().min(1).max(transcriptPageSize) }).parse(raw);
      return action === 'sidechat.historyPage' ? workbench.sideChatHistoryPage(p.id, p.before, p.limit) : workbench.subsessionHistoryPage(p.id, p.before, p.limit);
    }
    case 'session.transcriptPage': {
      const p = z.object({ id, before: z.number().int().nonnegative(), limit: z.number().int().min(1).max(transcriptPageSize) }).parse(raw);
      return workbench.sessionTranscriptPage(p.id, p.before, p.limit);
    }
    case 'sidechat.transcriptPage': {
      const p = z.object({ id, before: z.number().int().nonnegative(), limit: z.number().int().min(1).max(transcriptPageSize) }).parse(raw);
      return workbench.sideChatTranscriptPage(p.id, p.before, p.limit);
    }
    case 'subsession.history': return workbench.subsessionHistory(sessionInput.parse(raw).id);
    case 'subsession.report.preview': return workbench.previewSubsessionReport(sessionInput.parse(raw).id);
    case 'subsession.report.publish': { const p = z.object({ id, sourceHash: z.string().regex(/^[a-f0-9]{64}$/), body: z.string().min(1).max(128 * 1024) }).parse(raw); return workbench.publishSubsessionReport(p.id, p.sourceHash, p.body); }
    case 'subsession.report.review': { const p = z.object({ parentId: id, childId: id, reportId: id }).parse(raw); return workbench.reviewSubsessionReport(p.parentId, p.childId, p.reportId); }
    case 'subsession.report.attach': { const p = z.object({ parentId: id, childId: id, reportId: id }).parse(raw); return workbench.attachSubsessionReport(p.parentId, p.childId, p.reportId); }
    case 'session.completion.read': { const p = z.object({ id, completionId: z.string().uuid() }).parse(raw); return workbench.readSessionCompletion(p.id, p.completionId); }
    case 'session.record.save': return workbench.retrySessionSave(sessionInput.parse(raw).id);
    case 'session.rename': { const p = z.object({ id, title: z.string().trim().min(1).max(120) }).parse(raw); return workbench.renameSession(p.id, p.title); }
    case 'project.link': { const p = z.object({ projectId: z.string(), groupName: z.string().min(1) }).parse(raw); return personalContext!.workbench.linkLocalProject(active!.workbench, p.projectId, p.groupName); }
    case 'project.brief': return workbench.projectSync.read(z.object({ projectId: z.string() }).parse(raw).projectId);
    case 'project.brief.save': { const p = z.object({ projectId: z.string(), brief: projectBriefSchema, revision: z.number().int().nonnegative() }).parse(raw); workbench.assertCanWork(workbench.projectBinding(p.projectId)); return workbench.projectSync.save(p.projectId, p.brief, p.revision); }
    case 'project.sync.undo': { const p = z.object({ projectId: z.string(), id: z.string().uuid() }).parse(raw); return workbench.projectSync.undo(p.projectId, p.id); }
    case 'project.sync.resolve': { const p = z.object({ projectId: z.string(), token: z.string(), choice: z.enum(['local', 'remote', 'merged']), fields: z.array(z.object({ path: z.array(z.string()), text })).optional() }).parse(raw); return workbench.projectSync.resolve(p.projectId, p.token, p.choice, p.fields); }
    case 'result.directory.list': {
      const p = z.object({ projectId: z.string(), scope: z.enum(['personal', 'team']) }).parse(raw);
      return p.scope === 'personal' ? workbench.personalResultDirectories(p.projectId) : refreshTeamCache(workbench, { action: 'result.directory.list', projectId: p.projectId }, () => workbench.remote.resultDirectories(workbench.projectBinding(p.projectId)));
    }
    case 'result.directory.change': {
      const p = z.object({ projectId: z.string(), scope: z.enum(['personal', 'team']), command: resultDirectoryCommandSchema }).parse(raw);
      return p.scope === 'personal' ? workbench.changePersonalResultDirectory(p.projectId, p.command) : refreshTeamCache(workbench, { action: 'result.directory.list', projectId: p.projectId }, () => workbench.remote.resultDirectories(workbench.projectBinding(p.projectId), p.command));
    }
    case 'result.directory.move': {
      const p = z.object({ projectId: z.string(), scope: z.enum(['personal', 'team']), change: resultDirectoryMoveSchema }).parse(raw);
      return p.scope === 'personal' ? workbench.movePersonalResults(p.projectId, p.change) : workbench.remote.moveResults(workbench.projectBinding(p.projectId), p.change);
    }
    case 'content.list': { const p = z.object({ projectId: z.string() }).parse(raw); return refreshTeamCache(workbench, { action, ...p }, () => workbench.remote.contentList(workbench.remote.binding(p.projectId))); }
    case 'content.history': { const p = z.object({ projectId: z.string(), id: z.string().uuid().optional(), revision: z.number().int().positive().optional() }).parse(raw); return p.id ? workbench.remote.contentHistory(workbench.remote.binding(p.projectId), p.id, p.revision) : refreshTeamCache(workbench, { action, projectId: p.projectId }, () => workbench.remote.contentHistory(workbench.remote.binding(p.projectId))); }
    case 'conclusion.publish': { const p = z.object({ folderId: resultFolderIdSchema.optional(), id: z.string().uuid(), version: z.number().int().positive().optional(), expectedTeamRevision: z.number().int().positive().optional(), disclose: z.array(resultReferenceSchema).max(30).default([]) }).parse(raw); return workbench.publishConclusion(p.id, p.disclose, p.version, p.folderId, p.expectedTeamRevision); }
    case 'content.alias.save': { const p = z.object({ projectId: z.string(), contentId: id, alias: z.string().trim().max(200) }).parse(raw); return workbench.saveContentAlias(p.projectId, p.contentId, p.alias); }
    case 'rsi.settings': { const p = z.object({ projectId: text }).parse(raw); return { ...await workbench.rsi.settings(p.projectId), cwd: workbench.store.root }; }
    case 'rsi.shadow.configure': { const p = z.object({ projectId: text, config: z.unknown() }).parse(raw); return workbench.rsi.configureShadow(p.projectId, p.config); }
    case 'rsi.preference': { const p = z.object({ projectId: text, text: z.string().max(2000) }).parse(raw); return workbench.rsi.personalPreference(p.projectId, p.text); }
    case 'rsi.reuse': { const p = z.object({ projectId: text, sourceProjectId: text, policyId: text }).parse(raw); return workbench.rsi.reuse(p.projectId, p.sourceProjectId, p.policyId); }
    case 'rsi.view': return workbench.rsi.view(z.object({ projectId: text }).parse(raw).projectId);
    case 'rsi.inbox': return workbench.rsi.inbox(z.object({ projectId: text }).parse(raw).projectId);
    case 'rsi.configure': { const p = z.object({ projectId: text, config: z.unknown() }).parse(raw); return workbench.rsi.configure(p.projectId, p.config); }
    case 'rsi.collect': return workbench.rsi.collect(z.object({ projectId: text }).parse(raw).projectId);
    case 'rsi.run': { const p = z.object({ projectId: text, operation: z.enum(['recommend', 'learn', 'evaluate']), candidateId: text.optional() }).parse(raw); await workbench.rsi.start(p.projectId, p.operation, 'manual', p.candidateId); return true; }
    case 'rsi.feedback': { const p = z.object({ projectId: text, reaction: z.unknown() }).parse(raw); return workbench.feedbackRecommendation(p.projectId, p.reaction); }
    case 'rsi.case': { const p = z.object({ projectId: text, value: z.unknown() }).parse(raw); return workbench.rsi.addCase(p.projectId, p.value); }
    case 'rsi.evaluation.review': { const p = z.object({ projectId: text, evaluationId: text, review: z.unknown() }).parse(raw); return workbench.rsi.reviewEvaluation(p.projectId, p.evaluationId, p.review); }
    case 'rsi.publish': { const p = z.object({ projectId: text, candidateId: text }).parse(raw); return workbench.rsi.publish(p.projectId, p.candidateId); }
    case 'rsi.rollback': return workbench.rsi.rollback(z.object({ projectId: text }).parse(raw).projectId);
    case 'activity.project': { const p = z.object({ projectId: z.string() }).parse(raw); for (const current of contexts.values()) if (current.workbench !== workbench) current.workbench.activity.removeWindow(String(owner.id)); await workbench.setActivityProject(String(owner.id), p.projectId); return true; }
    case 'activity.presented':
    case 'activity.ignore': { const p = z.object({ id, jobIds: z.array(z.string()).max(1000) }).parse(raw); return workbench.markActivity(p.id, p.jobIds, action === 'activity.ignore'); }
    case 'activity.apply': { const p = z.object({ id, choices: z.array(z.object({ jobId: z.string(), attach: z.boolean(), save: z.boolean() })).max(100) }).parse(raw); return workbench.applyActivity(p.id, p.choices); }
    case 'content.sync': return workbench.syncContentUpdates();
    case 'content.updates': return workbench.contentUpdates();
    case 'content.updates.read': { const p = z.object({ eventIds: z.array(z.string()).max(10000).optional(), processed: z.boolean().optional() }).parse(raw || {}); return workbench.markContentUpdates(p.eventIds, p.processed); }
    case 'content.updates.clear': return workbench.clearReadContentUpdates();
    case 'content.updates.dismiss': return workbench.dismissContentUpdates(z.object({ eventIds: z.array(z.string()) }).parse(raw).eventIds);
    case 'conclusion.list': { const p = z.object({ projectId: z.string(), includeArchived: z.boolean().optional() }).parse(raw); return workbench.conclusions(p.projectId, p.includeArchived).map(item => ({ ...item, uploadState: workbench.conclusionUploadState(item.id) })); }
    case 'question.members': { const p = z.object({ projectId: z.string() }).parse(raw); return refreshTeamCache(workbench, { action, ...p }, () => workbench.questions.members(p.projectId)); }
    case 'question.sync': return workbench.questions.sync();
    case 'question.create': { const p = z.object({ sessionId: id, question: z.unknown() }).parse(raw); return workbench.questions.create(p.sessionId, p.question); }
    case 'question.close': { const p = z.object({ projectId: z.string(), id }).parse(raw); return workbench.questions.closeQuestion(p.projectId, p.id); }
    case 'question.read': { const p = z.object({ id, revision: z.number().int().positive() }).parse(raw); return workbench.questions.read(p.id, p.revision); }
    case 'question.link': { const p = z.object({ projectId: z.string(), id, sessionId: id }).parse(raw); return workbench.questions.link(p.projectId, p.id, p.sessionId); }
    case 'question.answer': { const p = z.object({ projectId: z.string(), id, answerId: id, body: z.string().trim().min(1).max(12000) }).parse(raw); return workbench.questions.answer(p.projectId, p.id, p.answerId, p.body); }
    case 'question.files.stage': return workbench.questions.stage(await chooseFiles(owner));
    case 'question.files.remove': return workbench.questions.unstage(z.object({ id }).parse(raw).id);
    case 'question.file.preview':
    case 'question.file.download': {
      const p = z.object({ projectId: z.string(), id, sha256: z.string().regex(/^[a-f0-9]{64}$/), name: z.string().min(1).max(240) }).parse(raw);
      const located = workbench.questions.locateFile(p.projectId, p.id, p.sha256, p.name);
      if (action === 'question.file.preview') return workbench.remote.questionPreview(located.binding, p.id, located.file);
      const selected = await dialog.showSaveDialog(owner, { defaultPath: safeFilename(located.file.name) }); if (!selected.filePath) return false;
      const temporary = path.join(workbench.store.root, 'downloads', randomUUID(), safeFilename(located.file.name));
      try { await workbench.remote.questionDownload(located.binding, p.id, located.file, temporary); await fs.copyFile(temporary, selected.filePath); }
      finally { await fs.unlink(temporary).catch(() => {}); }
      notice('附件已下载'); return true;
    }
    case 'question.follow': { const p = z.object({ projectId: z.string(), id, followId: id, body: z.string(), target: z.string().trim().min(1).max(160).optional(), fileIds: z.array(id).max(30).optional() }).parse(raw); return workbench.questions.follow(p.projectId, p.id, p.followId, p.body, p.target, p.fileIds || []); }
    case 'question.import': { const p = z.object({ projectId: z.string(), id, sessionId: id, answerId: id }).parse(raw); return workbench.questions.importReply(p.projectId, p.id, p.sessionId, p.answerId); }
    case 'question.auto': { const p = z.object({ projectId: z.string(), id, sessionId: id, peer: z.string().trim().min(1).max(160) }).parse(raw); return workbench.questions.startAuto(p.projectId, p.id, p.peer, p.sessionId); }
    case 'question.auto.stop': { const p = z.object({ projectId: z.string(), id, peer: z.string().trim().min(1).max(160) }).parse(raw); return workbench.questions.stopAuto(p.projectId, p.id, p.peer); }
    case 'question.fill': { const p = z.object({ projectId: z.string(), id, peer: z.string().trim().min(1).max(160) }).parse(raw); return workbench.questions.fillDraft(p.projectId, p.id, p.peer); }
    case 'assignment.list': { const p = z.object({ projectId: z.string() }).parse(raw); return refreshTeamCache(workbench, { action, ...p }, () => workbench.remote.assignmentList(workbench.remote.binding(p.projectId))); }
    case 'assignment.members': { const p = z.object({ projectId: z.string() }).parse(raw); return refreshTeamCache(workbench, { action, ...p }, () => workbench.remote.assignmentMembers(workbench.remote.binding(p.projectId))); }
    case 'assignment.create': { const p = z.object({ projectId: z.string(), task: assignmentCreateSchema }).parse(raw); return workbench.createAssignment(p.projectId, p.task); }
    case 'assignment.files.pick': { const p = z.object({ projectId: z.string(), taskId: id, selectionId: id.optional() }).parse(raw); return workbench.selectAssignmentFiles(p.projectId, p.taskId, await chooseFiles(owner), p.selectionId); }
    case 'assignment.file.download': {
      const p = z.object({ projectId: z.string(), taskId: id, fileId: z.string().regex(/^[a-f0-9]{64}$/) }).parse(raw), binding = workbench.remote.binding(p.projectId);
      const task = (await workbench.remote.assignmentList(binding)).find(item => item.id === p.taskId), file = task && assignmentAllFiles(task).find(item => item.id === p.fileId);
      if (!file) throw new Error('任务附件不存在或无权访问');
      const selected = await dialog.showSaveDialog(owner, { defaultPath: safeFilename(file.name) }); if (!selected.filePath) return false;
      const temporary = path.join(workbench.store.root, 'downloads', randomUUID(), safeFilename(file.name));
      try { await workbench.remote.assignmentDownload(binding, p.taskId, p.fileId, temporary); await fs.copyFile(temporary, selected.filePath); }
      finally { await fs.unlink(temporary).catch(() => {}); }
      return true;
    }
    case 'assignment.status': { const p = z.object({ projectId: z.string(), change: assignmentStatusSchema }).parse(raw); return workbench.updateAssignment(p.projectId, p.change); }
    case 'assignment.start': { const p = z.object({ projectId: z.string(), taskId: id, revision: z.number().int().positive(), provider, cwd: text, model: z.string().min(1).max(256).optional(), reasoningEffort: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/).optional(), permissionMode: z.enum(['inherit', 'review', 'auto', 'full']).optional(), includeBrief: z.boolean().default(true), networkRoute: z.enum(['direct', 'management']).optional(), desktopSync: z.boolean().default(false) }).parse(raw); if ((p.networkRoute || (workbench.store.settings.egress?.enabled ? 'management' : 'direct')) === 'management') await workbench.requireAuth(p.provider, p.cwd.trim() || await workbench.researchWorkspace(), 'management'); return workbench.startAssignment(p.projectId, p.taskId, p.revision, p.provider, p.cwd, p.model, p.permissionMode, p.includeBrief, p.networkRoute, p.desktopSync, p.reasoningEffort); }
    case 'conclusion.match': { const p = z.object({ projectId: z.string(), query: text.min(1) }).parse(raw); return workbench.matchConclusions(p.projectId, p.query); }
    case 'conclusion.create': { const p = z.object({ folderId: resultFolderIdSchema.optional(), projectId: z.string(), title: z.string().trim().min(1).max(200), content: text.min(1), category: contributionCategorySchema.optional(), resultStatus: resultStatusSchema.optional(), resultOwner: z.string().max(160).optional(), fileIds: z.array(id).max(30).optional() }).parse(raw); return workbench.createConclusion(p.projectId, p.title, p.content, p.category, p.resultStatus, p.resultOwner, p.fileIds, p.folderId); }
    case 'conclusion.files.stage': return workbench.stageConclusionFiles(await chooseFiles(owner));
    case 'conclusion.files.add': { const p = z.object({ id }).parse(raw); return workbench.addConclusionFiles(p.id, await chooseFiles(owner)); }
    case 'conclusion.files.remove': { const p = z.object({ id: id.optional(), fileId: id }).parse(raw); return workbench.removeConclusionFile(p.id, p.fileId); }
    case 'conclusion.file.preview': {
      const p = z.object({ id: id.optional(), fileId: id }).parse(raw), file = workbench.conclusionFile(p.id, p.fileId);
      const { previewSessionFile } = await import('../core/session-files');
      return { ...await previewSessionFile({ cwd: path.dirname(file.localPath), outputFiles: [], messages: [] } as any, file.localPath), name: file.name };
    }
    case 'conclusion.file.download': {
      const p = z.object({ id: id.optional(), fileId: id }).parse(raw);
      return saveFrozenAttachment(owner, workbench.conclusionFile(p.id, p.fileId));
    }
    case 'conclusion.save': { const p = z.object({ id, title: z.string().trim().min(1).max(200), content: text.min(1), category: contributionCategorySchema.optional(), resultStatus: resultStatusSchema.optional(), version: z.number().int().positive().optional(), resultOwner: z.string().max(160).optional() }).parse(raw); return workbench.saveConclusion(p.id, p.title, p.content, p.category, p.resultStatus, p.version, p.resultOwner); }
    case 'conclusion.alias.save': { const p = z.object({ id, alias: z.string().trim().max(200) }).parse(raw); return workbench.saveConclusionAlias(p.id, p.alias); }
    case 'content.deletion.conclusions': return workbench.deletedContentConclusions(z.object({ eventId: z.string() }).parse(raw).eventId);
    case 'content.deletion.resolve': { const p = z.object({ eventId: z.string(), selections: z.array(z.object({ id, version: z.number().int().positive() })).max(1000) }).parse(raw); return workbench.resolveContentDeletion(p.eventId, p.selections); }
    case 'conclusion.archive': { const p = z.object({ id, archived: z.boolean() }).parse(raw); return workbench.archiveConclusion(p.id, p.archived); }
    case 'conclusion.delete': { const p = z.object({ id, version: z.number().int().positive() }).parse(raw); return workbench.deleteConclusion(p.id, p.version); }
    case 'conclusion.deletePreview': return workbench.previewConclusionDeletion(z.object({ selections: z.array(z.object({ id, version: z.number().int().positive() })).min(1).max(1000) }).parse(raw).selections);
    case 'conclusion.deleteMany': { const p = z.object({ selections: z.array(z.object({ id, version: z.number().int().positive() })).min(1).max(1000), syncTeam: z.boolean().default(false), publications: z.array(z.object({ localId: id, projectId: z.string(), title: z.string().default(''), status: z.enum(['linked', 'missing', 'reference', 'error']), contentId: id.optional(), revision: z.number().int().positive().optional() })).max(1000).default([]) }).parse(raw); return workbench.deleteConclusions(p.selections, p.syncTeam, p.publications); }
    case 'content.updates.delete': return workbench.deleteContentUpdates(z.object({ eventIds: z.array(z.string()).min(1).max(10000) }).parse(raw).eventIds);
    case 'conclusion.import': { const p = z.object({ folderId: resultFolderIdSchema.optional(), projectId: z.string(), contentId: id, expectedRevision: z.number().int().positive().optional() }).parse(raw); return workbench.importContentConclusion(p.projectId, p.contentId, p.expectedRevision, p.folderId); }
    case 'conclusion.merge.prepare': { const p = z.object({ projectId: z.string(), sessionId: id, sourceIds: z.array(id).min(1).max(20), instruction: z.string().max(8000).default('') }).parse(raw); return workbench.prepareConclusionMerge(p.projectId, p.sessionId, p.sourceIds, p.instruction); }
    case 'conclusion.merge.commit': { const p = z.object({ folderId: resultFolderIdSchema.optional(), id, replaceIds: z.array(id).max(20).default([]), confirmDuplicateTodos: z.boolean().optional() }).parse(raw); return workbench.commitConclusionMerge(p.id, p.replaceIds, p.confirmDuplicateTodos, p.folderId); }
    case 'conclusion.merge.submit': { const p = z.object({ id, confirmDuplicateTodos: z.boolean().optional(), folderId: resultFolderIdSchema.optional() }).parse(raw); return workbench.submitConclusionMerge(p.id, p.confirmDuplicateTodos, p.folderId); }
    case 'content.merge.prepare': { const p = z.object({ projectId: z.string(), sessionId: id, sourceIds: z.array(z.string().uuid()).min(2).max(20) }).parse(raw); return workbench.prepareContentMerge(p.projectId, p.sessionId, p.sourceIds); }
    case 'content.merge.save': { const p = z.object({ id, title: z.string().max(200), body: text }).parse(raw); return workbench.saveContentMerge(p.id, p.title, p.body); }
    case 'content.merge.commit': { const p = z.object({ id, replaceIds: z.array(id).max(20).default([]), confirmDuplicateTodos: z.boolean().optional(), folderId: resultFolderIdSchema.optional() }).parse(raw); return workbench.commitContentMerge(p.id, p.replaceIds, p.confirmDuplicateTodos, p.folderId); }
    case 'content.merge.personal': { const p = z.object({ folderId: resultFolderIdSchema.optional(), id, confirmDuplicateTodos: z.boolean().optional() }).parse(raw); return workbench.saveContentMergePersonal(p.id, p.confirmDuplicateTodos, p.folderId); }
    case 'content.adopt': { const p = z.object({ projectId: z.string(), path: text }).parse(raw); return workbench.remote.contentAdopt(workbench.remote.binding(p.projectId), p.path); }
    case 'content.edit': { const p = z.object({ projectId: z.string(), change: contentEditSchema }).parse(raw); return workbench.editSharedContent(p.projectId, p.change); }
    case 'content.deleteMany': { const p = z.object({ projectId: z.string(), selections: contentDeleteSelectionsSchema }).parse(raw); return workbench.deleteSharedContents(p.projectId, p.selections); }
    case 'content.reap': { const p = z.object({ projectId: z.string() }).parse(raw); return workbench.reapProjectFiles(p.projectId); }
    case 'content.replace': {
      const p = z.object({ projectId: z.string(), change: contentEditSchema }).parse(raw), binding = workbench.remote.binding(p.projectId);
      const current = (await workbench.remote.contentList(binding)).find(item => item.id === p.change.id);
      if (!current || current.revision !== p.change.revision) throw new Error('成果已更新或删除，请刷新后重新选择替换文件');
      if (current.author !== binding.username) throw new Error('只有提交者可以替换成果文件；管理员可以更改路径或删除');
      const file = (await dialog.showOpenDialog(owner, { title: '选择替换文件（保存为新修订）', properties: ['openFile'] })).filePaths[0];
      if (!file) return false;
      const snapshot = await freezeFile(file, path.join(workbench.store.root, 'uploads', 'replacements'));
      try { await workbench.remote.contentReplace(binding, p.change, snapshot.localPath); return true; } finally { await fs.rm(snapshot.localPath, { force: true }); }
    }
    case 'session.resultCandidates': { const p = z.object({ id, scope: z.enum(['personal', 'team']), refresh: z.boolean().default(false) }).parse(raw); return workbench.resultReferences.candidates(p.id, p.scope, p.refresh); }
    case 'session.attachResults': { const p = attachResultsSchema.parse(raw); return workbench.resultReferences.attach(p.id, p.references); }
    case 'session.attachContent': { const p = z.object({ id, contentId: z.string().uuid(), expectedRevision: z.number().int().positive().optional() }).parse(raw); return workbench.attachContent(p.id, p.contentId, p.expectedRevision); }
    case 'session.attachConclusion': { const p = z.object({ id, conclusionId: z.string().uuid(), expectedVersion: z.number().int().positive().optional() }).parse(raw); return workbench.attachConclusion(p.id, p.conclusionId, p.expectedVersion); }
    case 'session.detachPendingSource': { const p = z.object({ id, sourceId: z.string().uuid() }).parse(raw); return workbench.detachPendingSource(p.id, p.sourceId); }
    case 'session.source.preview': { const p = z.object({ id, sourceId: z.string().uuid() }).parse(raw); return previewSessionSource(workbench.composerSession(p.id), p.sourceId); }
    case 'session.projectContext': return workbench.refreshProjectContext(sessionInput.parse(raw).id);
    case 'draft.revise': return workbench.reviseDraft(sessionInput.parse(raw).id);
    case 'draft.git': { const p = z.object({ id, include: z.boolean() }).parse(raw); const draft = workbench.draft(p.id); if (draft.submitted) throw new Error('已提交的快照不能修改'); draft.includeGit = p.include; await workbench.store.save(); broadcast(); return true; }
    case 'cache.clean': return workbench.cleanUploadCache();
    case 'session.editLast': {
      const p = z.object({ id, messageId: z.string().min(1).max(500), text: text.min(1) }).parse(raw);
      return workbench.editLastTurn(p.id, p.messageId, p.text);
    }
    case 'session.editRecovery': {
      const p = z.object({ id, restore: z.boolean() }).parse(raw);
      return workbench.resolveHistoryEdit(p.id, p.restore);
    }
    case 'session.send': {
      const p = z.object({ id, text: text.min(1), sourceIds: z.array(z.string()).default([]), capabilities: z.array(capability).max(20).default([]) }).parse(raw); const s = workbench.session(p.id); workbench.assertCanWork(s.binding);
      if (workbench.shouldQueueInput(p.id)) return workbench.enqueueInput(p.id, { text: p.text, sourceIds: p.sourceIds, capabilities: p.capabilities, answers: {} });
      if (!s.cursorNative && !s.codexDesktop) await workbench.requireAuth(s.provider, s.cwd, s.networkRoute);
      if (s.title === '新会话') s.title = p.text.trim().slice(0, 40);
      return new Promise<boolean>((resolve, reject) => {
        let submitted = false;
        void workbench.send(p.id, p.text, p.sourceIds, p.capabilities, () => { submitted = true; resolve(true); }).then(started => { if (!started && !submitted) reject(new Error(s.error || '任务未能提交给 CLI，请重试')); }).catch(error => { const failure = publicFailure(error, 'session.send'); notice(failure.message, failure); if (!submitted) reject(error); });
      });
    }
    case 'session.enqueue': {
      const p = z.object({ id, text: text.min(1), sourceIds: z.array(z.string()).default([]), capabilities: z.array(capability).max(20).default([]), expectedTurnId: z.string().min(1).max(200).optional(), nextTurnOnly: z.boolean().optional() }).parse(raw);
      return workbench.enqueueInput(p.id, { text: p.text, sourceIds: p.sourceIds, capabilities: p.capabilities, nextTurnOnly: p.nextTurnOnly, answers: {} }, p.expectedTurnId);
    }
    case 'session.queue.beginEdit':
    case 'session.queue.saveEdit':
    case 'session.queue.cancelEdit': {
      const p = z.object({ id, itemId: id, draft: z.object({ text, sourceIds: z.array(z.string()), capabilities: z.array(capability).max(20).optional(), answers: z.record(z.string(), z.string()), nextTurnOnly: z.boolean().optional(), editingQueueItemId: id.optional() }) }).parse(raw);
      if (action === 'session.queue.beginEdit') return workbench.inputQueue.beginEdit(p.id, p.itemId, p.draft);
      return workbench.inputQueue.finishEdit(p.id, p.itemId, p.draft, action === 'session.queue.cancelEdit');
    }
    case 'session.queue.retry': { const p = z.object({ id, itemId: id }).parse(raw); return workbench.inputQueue.pump(p.id, p.itemId); }
    case 'session.queue.sideChat': { const p = z.object({ id, itemId: id }).parse(raw); return workbench.moveQueueToSideChat(p.id, p.itemId); }
    case 'session.queue.undo':
    case 'session.queue.requeue': {
      const p = z.object({ id, itemId: id }).parse(raw);
      return action === 'session.queue.undo' ? workbench.inputQueue.undoRemove(p.id, p.itemId) : workbench.inputQueue.requeue(p.id, p.itemId);
    }
    case 'session.queue.edit': {
      const p = z.object({ id, itemId: id, text: text.min(1) }).parse(raw);
      return workbench.inputQueue.update(p.id, p.itemId, p.text);
    }
    case 'session.queue.remove': {
      const p = z.object({ id, itemId: id }).parse(raw); return workbench.inputQueue.update(p.id, p.itemId);
    }
    case 'session.queue.move': {
      const p = z.object({ id, itemId: id, beforeId: id.optional() }).parse(raw); return workbench.inputQueue.move(p.id, p.itemId, p.beforeId);
    }
    case 'session.queue.pause':
    case 'session.queue.resume': return workbench.inputQueue.pause(sessionInput.parse(raw).id, action === 'session.queue.pause');
    case 'session.queue.steer': {
      const p = z.object({ id, itemId: id, expectedTurnId: z.string().min(1).max(200) }).parse(raw);
      return workbench.inputQueue.steer(p.id, p.itemId, p.expectedTurnId);
    }
    case 'session.steer': {
      const p = z.object({ id, expectedTurnId: z.string().min(1).max(200).optional(), text: text.min(1), sourceIds: z.array(z.string()).default([]), capabilities: z.array(capability).max(20).default([]) }).parse(raw);
      return workbench.steerOrQueue(p.id, p.expectedTurnId, p.text, p.sourceIds, p.capabilities);
    }
    case 'session.input': { const p = z.object({ id, input: z.object({ editingQueueItemId: id.optional(), nextTurnOnly: z.boolean().optional(), text, sourceIds: z.array(z.string()), answers: z.record(z.string(), z.string()), capabilities: z.array(capability).max(20).optional() }) }).parse(raw); await workbench.saveInput(p.id, p.input); return true; }
    case 'session.input.flush': { workbench.composerSession(sessionInput.parse(raw).id); await workbench.store.flushInputs(); return true; }
    case 'session.stop': return workbench.stop(sessionInput.parse(raw).id);
    case 'session.close': return workbench.closeSession(sessionInput.parse(raw).id);
    case 'session.delete': return workbench.deleteSession(sessionInput.parse(raw).id);
    case 'journal.project': return workbench.projectJournal(sessionInput.parse(raw).id);
    case 'session.reopen': return workbench.reopenSession(sessionInput.parse(raw).id);
    case 'session.connection.restore': { const p = z.object({ id }).strict().parse(raw); return workbench.reconnectSession(p.id); }
    case 'session.answer': { const p = z.object({ id, requestId: z.string(), option: z.string(), answers: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional() }).parse(raw); return workbench.answer(p.id, p.requestId, p.option, p.answers); }
    case 'session.attachLocal': { const p = sessionInput.parse(raw); return workbench.attachLocal(p.id, await chooseFiles(owner)); }
    case 'session.attachRemote': { const p = z.object({ id, projectId: z.string(), path: text }).parse(raw); return workbench.attachRemote(p.id, p.projectId, p.path); }
    case 'session.autoUpload': { const p = z.object({ id, enabled: z.boolean() }).parse(raw); const s = workbench.session(p.id); if (p.enabled && (workbench.personal || !s.binding || s.purpose !== 'work')) throw new Error('只有绑定远端项目的工作会话可开启自动上传'); if (p.enabled && s.sources.some(source => source.sourcePath.startsWith('session-handoff:') || source.sourcePath.startsWith('subsession-report:'))) throw new Error('当前会话引用了个人会话内容，不能开启轨迹自动上传；如需分享轨迹，请先预览并手动确认'); s.autoUpload = p.enabled; await workbench.store.save(); broadcast(); return true; }
    case 'session.history': return historyMarkdown(workbench.session(sessionInput.parse(raw).id));
    case 'session.uploadTrajectory': return workbench.archive(sessionInput.parse(raw).id);
    case 'handoff.read': return workbench.readHandoff(sessionInput.parse(raw).id);
    case 'handoff.list': return workbench.listSessionHandoffs(sessionInput.parse(raw).id);
    case 'handoff.attach': { const p = z.object({ id, sourceId: id, sha256: z.string().regex(/^[a-f0-9]{64}$/) }).parse(raw); return workbench.attachSessionHandoff(p.id, p.sourceId, p.sha256); }
    case 'handoff.save': { const p = z.object({ id, text, expectedText: text.optional() }).parse(raw); return workbench.saveHandoff(p.id, p.text, p.expectedText); }
    case 'draft.prepare': { const p = z.object({ id, categories: preparationCategoriesSchema.optional(), scope: z.enum(['incremental', 'full']).optional(), directions: preparationDirectionsSchema.optional() }).parse(raw); return workbench.prepare(p.id, [], p.categories, p.scope, p.directions); }
    case 'draft.reorganize': { const p = z.object({ id, categories: preparationCategoriesSchema.optional(), scope: z.enum(['incremental', 'full']), directions: preparationDirectionsSchema.optional() }).parse(raw); return workbench.reorganizePreparation(p.id, p.scope, p.categories, p.directions); }
    case 'draft.confirmEmpty': return workbench.confirmEmptyPreparation(sessionInput.parse(raw).id);
    case 'draft.retry': return workbench.retryPreparation(sessionInput.parse(raw).id);
    case 'draft.cancel': return workbench.cancelPreparation(sessionInput.parse(raw).id);
    case 'draft.delete': return workbench.deleteDraft(sessionInput.parse(raw).id);
    case 'draft.deleteMany': return workbench.deleteDrafts(z.object({ ids: draftDeleteIdsSchema }).parse(raw).ids);
    case 'draft.supplement': { const p = z.object({ id, supplement: text, repoUrlOverride: z.string().max(2048) }).parse(raw); return workbench.saveDraftSupplement(p.id, p.supplement, p.repoUrlOverride); }
    case 'draft.artifact.edit': { const p = z.object({ id, artifactId: z.string(), title: z.string().trim().min(1).max(120).optional(), body: text.min(1).optional(), updateTarget: resultReferenceSchema.nullable().optional(), organization: projectOrganizationSchema.optional() }).refine(value => !!value.organization || !!value.title && !!value.body, '请填写有效标题和正文').parse(raw); return workbench.editDraftArtifact(p.id, p.artifactId, p.title, p.body, p.updateTarget, p.organization); }
    case 'draft.category': { const p = z.object({ id, category: contributionCategorySchema, artifactId: z.string().optional() }).parse(raw); return workbench.changeDraftCategory(p.id, p.category, p.artifactId); }
    case 'draft.artifactSelection': { const p = z.object({ id, artifactId: z.string(), selected: z.boolean() }).parse(raw); return workbench.selectDraftArtifact(p.id, p.artifactId, p.selected); }
    case 'draft.renameResult': { const p = z.object({ id, artifactId: z.string().optional(), title: z.string().trim().min(1).max(120) }).parse(raw); return workbench.renameDraftResult(p.id, p.title, p.artifactId); }
    case 'draft.save': { const p = z.object({ id, title: z.string().max(120), body: text, repoUrl: z.string().max(2048), target: z.string().optional() }).parse(raw); return workbench.saveDraft(p.id, p.title, p.body, p.repoUrl, p.target); }
    case 'draft.attach': { const p = z.object({ id, artifactId: z.string().optional() }).parse(raw); return workbench.addDraftFiles(p.id, await chooseFiles(owner), p.artifactId); }
    case 'draft.attachment.select': { const p = z.object({ id, artifactId: z.string(), fileId: id, selected: z.boolean() }).parse(raw); return workbench.selectDraftAttachment(p.id, p.artifactId, p.fileId, p.selected); }
    case 'draft.attachment.preview': {
      const p = z.object({ id, fileId: id }).parse(raw), draft = workbench.draft(p.id), file = draft.files.find(file => file.id === p.fileId);
      if (!file) throw new Error('附件不存在');
      const { previewSessionFile } = await import('../core/session-files');
      return { ...await previewSessionFile({ cwd: path.dirname(file.localPath), outputFiles: [], messages: [] } as any, file.localPath), name: file.name };
    }
    case 'draft.attachment.download': {
      const p = z.object({ id, fileId: id }).parse(raw), draft = workbench.draft(p.id), file = draft.files.find(file => file.id === p.fileId);
      if (!file) throw new Error('附件不存在');
      return saveFrozenAttachment(owner, file);
    }
    case 'content.attachment.preview':
    case 'content.attachment.download': {
      const p = z.object({ projectId: z.string(), contentId: id, sha256: z.string().regex(/^[a-f0-9]{64}$/) }).parse(raw), binding = workbench.remote.binding(p.projectId);
      const item = (await workbench.remote.contentList(binding)).find(item => item.id === p.contentId), file = item?.attachments?.find(file => file.sha256 === p.sha256);
      if (!file) throw new Error('附件所属成果已更新或删除，请刷新');
      if (item?.files?.attachments[file.sha256] && item.files.attachments[file.sha256] !== 'ok') throw new Error('此附件缺失或暂不可访问，请刷新后检查');
      if (action === 'content.attachment.preview') return workbench.remote.preview(binding, file.path, file.name);
      const name = safeFilename(file.name);
      const result = await dialog.showSaveDialog(owner, { defaultPath: name }); if (!result.filePath) return false;
      const temporary = path.join(workbench.store.root, 'downloads', randomUUID(), name);
      await workbench.remote.download(binding, file.path, temporary);
      const { hashFile } = await import('../core/artifacts');
      if (await hashFile(temporary) !== file.sha256) throw new Error('附件校验失败，未写入所选位置');
      await fs.copyFile(temporary, result.filePath); await fs.unlink(temporary); notice('附件已下载'); return true;
    }
    case 'draft.submit': { const p = z.object({ folders: resultFolderSelectionsSchema.optional(), id, target: z.string().optional() }).parse(raw); return workbench.submitDraft(p.id, p.target, p.folders); }
    case 'draft.personal.save': { const p = z.object({ folders: resultFolderSelectionsSchema.optional(), id, artifactIds: z.array(id).min(1).max(5) }).parse(raw); return workbench.saveDraftPersonal(p.id, p.artifactIds, p.folders); }
    case 'draft.export': {
      const d = workbench.draft(sessionInput.parse(raw).id); const target = await dialog.showSaveDialog(owner, { defaultPath: 'contribution.zip', filters: [{ name: '成果包', extensions: ['zip'] }] }); if (!target.filePath) return false;
      const zip = await packageDraft(d, workbench.store.root); await fs.copyFile(zip, target.filePath); return true;
    }
    case 'transfer.retry': return workbench.queue.retry(sessionInput.parse(raw).id);
    case 'transfer.retrySave': return workbench.queue.retrySave(sessionInput.parse(raw).id);
    case 'provider.login': {
      const p = z.object({ provider, cwd: z.string().optional(), networkRoute: z.enum(['direct', 'management']).optional() }).parse(raw);
      await workbench.accounts.login(p.provider, p.cwd || workbench.store.settings.localWorkspace || app.getPath('home'), p.networkRoute);
      return true;
    }
    case 'copy': clipboard.writeText(text.parse(raw)); return true;
    case 'session.files': return listSessionFiles(await workbench.sessionForFiles(sessionInput.parse(raw).id));
    case 'session.file.preview': { const p = z.object({ id, path: text }).parse(raw); return previewSessionFile(await workbench.sessionForFiles(p.id), p.path); }
    case 'session.file.open': {
      const p = z.object({ id, path: text, reveal: z.boolean().default(false) }).parse(raw);
      const { target } = await checkedSessionFile(await workbench.sessionForFiles(p.id), p.path);
      if (process.env.WORKBENCH_TEST === '1') return target;
      if (p.reveal) { shell.showItemInFolder(target); return target; }
      if (/\.(exe|com|bat|cmd|ps1|sh|msi|vbs|vbe|js|jse|wsf|wsh|scr|lnk|url|reg|hta)$/i.test(target)) throw new Error('脚本和程序请在页面预览或使用“打开所在文件夹”');
      const error = await shell.openPath(target); if (error) throw new Error('无法打开文件：' + error); return target;
    }
    case 'open.link': { const url = new URL(text.parse(raw)); if (!['https:', 'http:'].includes(url.protocol)) throw new Error('只允许打开网页链接'); await shell.openExternal(url.href); return true; }
    case 'open.data': await shell.openPath(workbench.store.root); return true;
    default: throw new Error('未知操作：' + action);
  }
}
function latestWindow() {
  const list = [...windows];
  for (let index = list.length - 1; index >= 0; index -= 1) if (!list[index].isDestroyed() && list[index].isFocused()) return list[index];
  for (let index = list.length - 1; index >= 0; index -= 1) if (!list[index].isDestroyed()) return list[index];
}
function claimSlot(preferred?: number) { let slot = preferred && !activeSlots.has(preferred) ? preferred : 1; while (activeSlots.has(slot)) slot += 1; activeSlots.add(slot); return slot; }
function instanceRoot(slot: number) { return slot === 1 ? app.getPath('userData') : path.join(app.getPath('userData'), 'instances', String(slot)); }
function windowStateFile(slot: number) { return path.join(app.getPath('userData'), 'window-state', slot + '.json'); }
const serverEndpointSchema = z.object({ host: z.string().min(1), port: z.number().int().min(1).max(65535) });
function serverEndpointFile() { return path.join(app.getPath('userData'), 'server-endpoint.json'); }
function usableServer(profile: { mode?: string; host?: string; port?: number } | undefined) { return profile && profile.mode !== 'local' && profile.host && profile.port ? { host: profile.host, port: profile.port } : undefined; }
async function loadSharedServerEndpoint() {
  try { return serverEndpointSchema.parse(JSON.parse(await fs.readFile(serverEndpointFile(), 'utf8'))); }
  catch (error: any) { if (error.code !== 'ENOENT') { /* Keep looking through saved connections. */ } }
  const found: { host: string; port: number }[] = [];
  const consider = (profile: { mode?: string; host?: string; port?: number } | undefined) => { const endpoint = usableServer(profile); if (endpoint) found.push(endpoint); };
  try {
    const settings = JSON.parse(await fs.readFile(path.join(app.getPath('userData'), 'settings.json'), 'utf8'));
    for (const connection of settings.connections || []) consider(connection);
    consider(settings.workspaceSnapshot?.profile);
  } catch { /* A new installation has no saved server yet. */ }
  try {
    const directory = path.join(app.getPath('userData'), 'window-state');
    for (const name of await fs.readdir(directory)) {
      if (!/^[1-9]\d*\.json$/.test(name)) continue;
      try { consider(JSON.parse(await fs.readFile(path.join(directory, name), 'utf8')).profile); } catch { /* Skip an unreadable window record. */ }
    }
  } catch { /* No window records yet. */ }
  const endpoint = found.at(-1);
  if (endpoint) await atomicJson(serverEndpointFile(), endpoint);
  return endpoint;
}
async function rememberServerEndpoint(host: string, port: number) {
  const endpoint = serverEndpointSchema.parse({ host, port });
  if (sharedServerEndpoint?.host === endpoint.host && sharedServerEndpoint.port === endpoint.port) return;
  sharedServerEndpoint = endpoint;
  await atomicJson(serverEndpointFile(), endpoint);
}
async function storedWindowState(slot: number): Promise<{ profile?: import('../shared/types').ConnectionProfile; sidebarProjectHeight?: number; sidebarPanes?: SidebarPanes; selectedProjectId?: string }> {
  try { const state = JSON.parse(await fs.readFile(windowStateFile(slot), 'utf8')); return { selectedProjectId: state.selectedProjectId, profile: state.profile ? profileSchema.parse(state.profile) : undefined, sidebarProjectHeight: state.sidebarProjectHeight, sidebarPanes: state.sidebarPanes }; }
  catch (error: any) { if (error.code !== 'ENOENT') throw error; }
  try { const settings = JSON.parse(await fs.readFile(path.join(instanceRoot(slot), 'settings.json'), 'utf8')); const snapshot = settings.workspaceSnapshot || settings.offlineAuthorization; return { profile: snapshot?.profile ? profileSchema.parse(snapshot.profile) : undefined, sidebarProjectHeight: settings.sidebarProjectHeight }; }
  catch (error: any) { if (error.code !== 'ENOENT') throw error; return {}; }
}
async function openProjectConnection(owner: BrowserWindow, key: string, projectId?: string, createProject?: { name: string }, localProjectId?: string) {
  if (localProjectId && !personalContext?.workbench.projectSync.projects().some(p => p.id === localProjectId)) throw new Error('本机项目已不存在');
  if (projectId && createProject) throw new Error('请选择打开已有项目或创建新项目');
  return routeAccount(async () => {
    const source = liveConnectionContexts().find(context => context.workbench.remote.profile && accountIdentity(context.workbench.remote.profile) === key);
    if (!source) throw new Error('中央节点连接已断开，请重新连接');
    await source.workbench.refreshGroups();
    const profile = source.workbench.remote.profile;
    if (!profile || ![...contexts.values()].some(context => context.workbench === source.workbench) || !source.workbench.remote.connected || accountIdentity(profile) !== key) throw new Error('连接已改变，请重新选择');
    if (owner.isDestroyed() || closingWindows.has(owner) || closing) throw new Error('窗口正在关闭');
    const selection = connectedProjectSelection({ ...profile, projects: source.workbench.connectableProjects() }, projectId, source.workbench.remote.workspaces);
    const selectedProjectId = localProjectId || selection.projectId;
    if (selection.projectId) await source.workbench.connectProject(selection.projectId);
    if (contexts.get(owner)?.workbench === source.workbench) {
      contexts.get(owner)!.projectLinkTarget = localProjectId; source.broadcast();
      if (createProject) { contexts.get(owner)!.projectCreation = { id: randomUUID(), ...createProject }; source.broadcast(); }
      return { newWindow: false, projectId: selectedProjectId, notice: selection.notice };
    }
    const window = await createWindow(undefined, true, { profile, projectId: selectedProjectId, projectCreation: createProject ? { id: randomUUID(), ...createProject } : undefined });
    contexts.get(window)!.projectLinkTarget = localProjectId; source.broadcast();
    if (process.env.WORKBENCH_TEST !== '1') { window.show(); window.focus(); }
    return { newWindow: true, projectId: selectedProjectId, notice: selection.notice };
  });
}
async function loginWindow(window: BrowserWindow, profile: import('../shared/types').ConnectionProfile, password: string, localPath: string, trust: (fingerprint: string) => Promise<boolean>, egressInput?: z.infer<typeof userEgressInputSchema>, newPassword?: string, projectId?: string, expectedConnection?: string, createProject?: { name: string }, localProjectId?: string) {
  if (localProjectId && !personalContext?.workbench.projectSync.projects().some(p => p.id === localProjectId)) throw new Error('本机项目已不存在');
  if (projectId && createProject) throw new Error('请选择打开已有项目或创建新项目');
  if (switchingWindows.has(window)) throw new Error('正在登录，请等待结果');
  let destination = window;
  let previous = contexts.get(window)!;
  const currentProfile = previous.workbench.store.settings.workspaceSnapshot?.profile;
  switchingWindows.add(window); previous.broadcast();
  const verified = new SharedFiles(() => {});
  let acquired: Awaited<ReturnType<typeof accountWorkspaces.acquire>> | undefined;
  try {
    const requestedEgress = egressInput ? await prepareClientEgress(previous, egressInput) : undefined;
    if (requestedEgress?.settings?.enabled && requestedEgress.settings.viaSharedServer && profile.mode === 'local') throw new Error('本地共享目录不支持中转，请登录共享服务器');
    // Authenticate before selecting any other account's local records. Failure leaves
    // the old context, its live tasks and the window's persisted selection untouched.
    const result = await verified.connect({ ...profile, projects: [], manifestPath: '', workPath: '' }, password, trust);
    if ((await verified.passwordStatus()).required) {
      if (!newPassword) throw new Error('PASSWORD_CHANGE_REQUIRED：首次登录，请设置新密码');
      await verified.changePassword(password, newPassword);
    }
    await verified.loadManifest();
    if (expectedConnection && accountIdentity(result) !== expectedConnection) throw new Error('此项目的中央节点或账号已改变，请重新打开项目设置');

    return await routeAccount(async () => {
      if (window.isDestroyed() || destination.isDestroyed() || closingWindows.has(window) || closingWindows.has(destination) || closing) throw new Error('窗口正在关闭，请重新连接中央节点');
      const seedRoot = previous.workbench.store.root;
      if (separateProjectWindow(currentProfile, result)) { destination = await createWindow(undefined, true); previous = contexts.get(destination)!; switchingWindows.add(destination); }
      acquired = await accountWorkspaces.acquire(result, seedRoot);
      const target = acquired.value;
      const firstAccountLink = !target.workbench.store.settings.workspaceSnapshot;
      // Apply login choices to the authenticated account, never to the account
      // whose window happened to open the login dialog.
      if (requestedEgress) await applyClientEgress(target, requestedEgress);
      if (!target.workbench.remote.connected) await target.workbench.configureWorkspace(result, '', localPath, trust, verified);
      // An already open account keeps its live SSH transfers and CLI runtimes. The
      // temporary connection above still verifies this login's password and server.
      const selection = connectedProjectSelection({ ...result, projects: target.workbench.connectableProjects() }, projectId, target.workbench.remote.workspaces);
      if (selection.projectId) await target.workbench.connectProject(selection.projectId);
      target.egress.setUsername(result.username);
      if (target.workbench.store.settings.egress?.enabled) void target.egress.probe().catch(() => {});
      if (window.isDestroyed() || destination.isDestroyed() || closingWindows.has(window) || closingWindows.has(destination) || closing) throw new Error('窗口正在关闭，请重新连接中央节点');
      await atomicJson(windowStateFile(previous.slot), { profile: target.workbench.remote.profile || result, sidebarProjectHeight: previous.sidebarProjectHeight, sidebarPanes: previous.sidebarPanes, selectedProjectId: localProjectId || selection.projectId });
      try { await previous.release(); }
      catch (error) { await atomicJson(windowStateFile(previous.slot), { profile: previous.workbench.store.settings.workspaceSnapshot?.profile, sidebarProjectHeight: previous.sidebarProjectHeight, sidebarPanes: previous.sidebarPanes, selectedProjectId: previous.selectedProjectId }); throw error; }
      weLinkAuth.release(destination);
      contexts.set(destination, { ...target, projectLinkTarget: localProjectId, projectDirectorySetupTarget: firstAccountLink ? selection.projectId : undefined, projectCreation: createProject ? { id: randomUUID(), ...createProject } : undefined, slot: previous.slot, selectedProjectId: localProjectId || selection.projectId, sidebarProjectHeight: previous.sidebarProjectHeight, sidebarPanes: previous.sidebarPanes, release: acquired.release }); acquired = undefined;
      const signedIn = target.workbench.remote.profile || result;
      if (signedIn.mode !== 'local' && signedIn.host) await rememberServerEndpoint(signedIn.host, signedIn.port);
      target.broadcast();
      if (process.env.WORKBENCH_TEST !== '1') { destination.show(); destination.focus(); }
      return { ...signedIn, selectedProjectId: localProjectId || selection.projectId, connectionNotice: selection.notice };
    });
  } catch (error) { if (destination !== window) await closeWindow(destination); throw error; } finally {
    verified.disconnect();
    try { if (acquired) await acquired.release(); }
    finally { switchingWindows.delete(window); switchingWindows.delete(destination); contexts.get(window)?.broadcast(); contexts.get(destination)?.broadcast(); broadcastConnections(); }
  }
}
async function readProtected(file: string) {
  try { const data = await fs.readFile(file); return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(data) : data.toString('utf8'); }
  catch { return ''; }
}
async function writeProtected(file: string, value: string) {
  await fs.mkdir(path.dirname(file), { recursive: true }); const data = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(value) : Buffer.from(value, 'utf8'); await fs.writeFile(file, data, { mode: 0o600 });
}
async function prepareClientEgress(context: DataContext, input: z.infer<typeof userEgressInputSchema>) {
  let settings = context.workbench.store.settings.egress, accessCode = await readProtected(context.egressSecretFile);
  const viaSharedServer = input.viaSharedServer ?? settings?.viaSharedServer ?? false;
  if (input.inviteCode?.trim()) {
    const invite = decodeEgressInvite(input.inviteCode);
    settings = { enabled: input.enabled, viaSharedServer: invite.version === 2 || viaSharedServer, host: invite.host, port: invite.port, certificateFingerprint: invite.fingerprint, ...(invite.version === 2 ? { sharedServer: invite.sharedServer } : {}) }; accessCode = invite.accessCode;
  } else if (settings) settings = { ...settings, enabled: input.enabled, viaSharedServer };
  else if (input.enabled) throw new Error('请粘贴管理端生成的接入码');
  if (input.enabled && !accessCode) throw new Error('已保存的接入信息不完整，请重新粘贴接入码');
  return { settings, accessCode };
}
async function applyClientEgress(context: DataContext, next: Awaited<ReturnType<typeof prepareClientEgress>>) {
  const { workbench, egress } = context, { settings, accessCode } = next, previous = workbench.store.settings.egress;
  const normalize = (value: typeof settings) => value ? { enabled: value.enabled, host: value.host, port: value.port, certificateFingerprint: value.certificateFingerprint, viaSharedServer: !!value.viaSharedServer, sharedServer: value.sharedServer } : undefined;
  if (JSON.stringify(normalize(previous)) === JSON.stringify(normalize(settings)) && accessCode === await readProtected(context.egressSecretFile)) return;
  await workbench.networkChanged();
  if (accessCode) await writeProtected(context.egressSecretFile, accessCode);
  workbench.store.settings.egress = settings; await workbench.store.save();
  const username = workbench.remote.profile?.username || workbench.store.settings.workspaceSnapshot?.profile.username || '';
  await egress.configure(settings ? { ...settings, accessCode, username } : undefined);
  context.broadcast();
}
async function datasetMetadata(slot: number) {
  const root = instanceRoot(slot);
  try {
    const { profile } = await storedWindowState(slot);
    const username = profile ? accountIdentity(profile) : '';
    const counts = await Promise.all(['sessions.json', 'drafts.json', 'transfers.json', 'conclusions.json'].map(async name => {
      try { const value = JSON.parse(await fs.readFile(path.join(root, name), 'utf8')); return Array.isArray(value) ? value.length : 0; } catch { return 0; }
    }));
    return { slot, username, records: counts.reduce((sum, count) => sum + count, 0) };
  } catch { return { slot, username: '', records: 0 }; }
}
async function storedDatasetSlots() {
  let slots = [1];
  try {
    const entries = await fs.readdir(path.join(app.getPath('userData'), 'instances'), { withFileTypes: true });
    slots.push(...entries.filter(entry => entry.isDirectory() && /^\d+$/.test(entry.name)).map(entry => Number(entry.name)).filter(slot => slot > 1));
  } catch { /* No additional account data yet. */ }
  try { slots.push(...(await fs.readdir(path.join(app.getPath('userData'), 'window-state'))).filter(name => /^[1-9]\d*\.json$/.test(name)).map(name => Number(name.slice(0, -5)))); } catch { /* No migrated window preferences yet. */ }
  const datasets = await Promise.all([...new Set(slots)].sort((a, b) => a - b).map(datasetMetadata));
  const preferredByAccount = new Map<string, { slot: number; records: number }>();
  for (const dataset of datasets) {
    if (!dataset.username) continue;
    const current = preferredByAccount.get(dataset.username);
    if (!current || dataset.records > current.records || dataset.records === current.records && dataset.slot < current.slot) preferredByAccount.set(dataset.username, dataset);
  }
  return datasets.filter(dataset => (dataset.username || dataset.records) && (!dataset.username || preferredByAccount.get(dataset.username)?.slot === dataset.slot)).map(dataset => dataset.slot);
}
function syncTaskbar(window: BrowserWindow, workbench: Workbench) {
  try {
    if (window.isDestroyed()) return;
    const next = taskbarAttention(workbench.questions.view(), workbench.contentUpdates(), [...workbench.store.sessions, ...(personalContext?.workbench.store.sessions || [])]);
    const previous = taskbarSeen.get(window);
    taskbarSeen.set(window, next);
    if (taskbarShouldAlert(previous, next) && !window.isFocused()) window.flashFrame(true);
  } catch (error) { applicationLogs.record('diagnostic', 'taskbar.update', {}, { level: 'warning', detail: errorMessage(error) }); }
}
async function createDataContext(root: string, personal = false): Promise<DataContext> {
  let workbench: Workbench;
  const emit = (event: WorkbenchEvent) => { const displayed = publicErrorState(event, 'session.status', applicationLogs, root); for (const [window, context] of contexts) if ((personal || context.workbench === workbench) && !window.isDestroyed()) window.webContents.send('workbench:event', displayed); };
  const pendingMessages = new Map<string, { session: import('../shared/types').AgentSession; ids: Set<string>; sideChatId?: string }>();
  let deltaTimer: NodeJS.Timeout | undefined;
  const emitSessionDelta = (session: import('../shared/types').AgentSession, messageId?: string, sideChatId?: string) => {
    const key = sideChatId || session.id;
    let pending = pendingMessages.get(key);
    if (!pending) { pending = { session, ids: new Set(), sideChatId }; pendingMessages.set(key, pending); }
    pending.session = session;
    if (messageId) pending.ids.add(messageId);
    if (!deltaTimer) deltaTimer = setTimeout(() => {
      deltaTimer = undefined;
      const batch = [...pendingMessages]; pendingMessages.clear();
      for (const [id, pending] of batch) {
        if (!pending.sideChatId && !workbench.store.sessions.some(item => item.id === id)) continue;
        const { messages, sources: _sources, ...metadata } = pending.session;
        const changed = messages.filter(message => pending.ids.has(message.id));
        emit(pending.sideChatId ? { type: 'sidechat-delta', chatId: pending.sideChatId, session: { ...metadata, messageCount: messages.length }, messages: changed } : { type: 'session-delta', session: { ...metadata, messageCount: messages.length }, messages: changed });
      }
    }, 80);
  };
  let emitTimer: NodeJS.Timeout | undefined;
  const broadcast = () => { egress?.sharedServerConnectionChanged(personal ? !!personalRelay?.workbench.remote.connected : !!workbench?.remote.connected); if (!personal) personalContext?.egress.sharedServerConnectionChanged(!!personalRelay?.workbench.remote.connected); if (!emitTimer) emitTimer = setTimeout(() => { emitTimer = undefined; emit({ type: 'state' }); for (const [window, context] of contexts) if ((personal || context.workbench === workbench) && !window.isDestroyed()) syncTaskbar(window, context.workbench); }, 80); };
  const notice = (message: string, failure?: import('../shared/user-failure').UserFailure) => { emit({ type: 'notice', message, ...(failure ? { failure } : {}) });
    if (/^(定时任务完成|定时任务结束|定时任务待处理|收到求助|收到求助答复|求助已关闭|收到提问|收到问题答复|问题已关闭)：/.test(message) && Notification.isSupported()) {
      const notification = new Notification({ title: message.startsWith('定时任务') ? '团队工作台 · 定时任务与授权' : '团队工作台 · 寻求帮助', body: message });
      notification.on('click', () => { for (const [window, context] of contexts) if ((personal || context.workbench === workbench) && !window.isDestroyed()) { window.show(); window.focus(); window.webContents.send('workbench:event', { type: message.startsWith('定时任务') ? 'scheduled-tasks' : 'questions' }); break; } });
      notification.show();
    } if (message.startsWith('待授权：')) for (const [window, context] of contexts) if ((personal || context.workbench === workbench) && !window.isDestroyed() && !window.isFocused()) window.flashFrame(true); };
  let egress: EgressClientProxy | undefined;
  workbench = new Workbench(root, broadcast, notice, undefined, (route, session) => {
    if (route === 'direct') return {};
    if (personal) assertPersonalRelay(route || (workbench.store.settings.egress?.enabled ? 'management' : 'direct'), workbench.store.settings.egress?.viaSharedServer, personalRelay?.workbench.remote.connected && personalRelay.workbench.remote.profile ? accountIdentity(personalRelay.workbench.remote.profile) : undefined, session);
    const environment = egress?.environment() || {};
    if (route === 'management' && !environment.HTTPS_PROXY) throw new Error('该会话的管理端出口未启动，请先恢复管理端连接');
    return environment;
  },
    (session, value) => { if (session.networkRoute === 'management') egress?.reportCliStatus(session.provider, session.id, value, session.binding?.username || ''); },new CodexDesktopService({workerFile:path.join(__dirname,runtimeAssets,'codex-desktop-worker.cjs'),
      diagnosticLogs: { root: applicationLogs.root, account: accountLogScope(path.join(applicationLogs.root, 'personal')).account! } }), undefined, personal, emitSessionDelta);
  try {
    if (!personal && personalContext) workbench.includePersonalUsage(personalContext.workbench);
    await workbench.init();
    workbench.store.settings.trustedServerIdentities = serverIdentities.snapshot();
    const egressSecretFile = path.join(root, 'egress-access.bin'), settings = workbench.store.settings.egress, accessCode = await readProtected(egressSecretFile);
    const username = workbench.store.settings.connections.at(-1)?.username || workbench.store.settings.workspaceSnapshot?.profile.username || '';
    egress = new EgressClientProxy(settings ? { ...settings, accessCode, username } : undefined, (host, port, signal, expectedServer) => (personal ? personalRelay?.workbench.remote : workbench.remote)?.openEgressTunnel(host, port, signal, expectedServer) || Promise.reject(new Error('请先登录中央节点'))); egress.on('changed', broadcast);
    if (settings?.enabled && accessCode) { await egress.start().catch(() => {}); if (!settings.viaSharedServer || workbench.remote.connected) void egress.probe().catch(() => {}); }
    const toolbox = new ToolboxCatalog(root);
    const claude = createClaudeToolboxDriver({ executable: () => resolveProvider('claude', workbench.store.settings.providerPaths.claude) });
    const toolboxAgent = new ToolboxAgent(root, {
      catalog: toolbox,
      drivers: { claude, codex: createCodexToolboxDriver({ executable: () => resolveProvider('codex', workbench.store.settings.providerPaths.codex),
        requestGuardEnabled: () => workbench.store.settings.codexRequestGuard ?? true,
        certificateFile: () => workbench.store.settings.codexCaCertificate || '' }) },
      models: async selected => {
        if (selected === 'claude') {
          await claude.inspect();
          const catalog = await workbench.catalog(selected, root, 'direct');
          const reasoningEfforts = claudeToolboxEfforts.map(id => ({ id }));
          return { ...catalog, models: catalog.models.map(model => ({ ...model, reasoningEfforts })), defaultModel: 'sonnet' };
        }
        const catalog = await workbench.catalog('codex', root, 'direct');
        const verifiedModels = ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-5.4'];
        const models = catalog.models.filter(model => verifiedModels.includes(model.id));
        const defaultModel = models.find(model => model.id === catalog.defaultModel)?.id
          || verifiedModels.find(id => models.some(model => model.id === id));
        return { models, defaultModel, modelError: catalog.modelError || (!models.length ? '当前 Codex 账号没有可用于独立运行的模型，请到 Agent 管理核对登录和 CLI 版本。' : undefined) };
      },
    });
    return { workbench, toolbox, toolboxAgent, egress, egressSecretFile, broadcast, notice };
  } catch (error) { await workbench.close().catch(() => {}); await egress?.stop().catch(() => {}); throw error; }
}
async function createWindow(preferredSlot?: number, fresh = false, reuse?: { profile: import('../shared/types').ConnectionProfile; projectId?: string; projectCreation?: ProjectCreationIntent }) {
  const slot = claimSlot(preferredSlot);
  const window = new BrowserWindow({ width: 1520, height: 980, minWidth: 1100, minHeight: 720, backgroundColor: '#f5f6f8', show: process.env.WORKBENCH_TEST !== '1', title: clientWindowTitle('用户版'), webPreferences: { preload: path.join(__dirname, runtimeAssets, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true } });
  windows.add(window);
  try {
    const { profile, selectedProjectId, sidebarProjectHeight, sidebarPanes } = reuse ? { profile: reuse.profile, selectedProjectId: reuse.projectId } : fresh ? {} : await storedWindowState(slot);
    if (profile) {
      const acquired = await accountWorkspaces.acquire(profile, instanceRoot(slot));
      contexts.set(window, { ...acquired.value, projectCreation: reuse?.projectCreation, selectedProjectId, slot, sidebarProjectHeight, sidebarPanes, release: acquired.release });
      if (reuse && !acquired.value.workbench.remote.connected) throw new Error('中央节点连接已断开，请重新连接');
    } else {
      const context = await createDataContext(path.join(app.getPath('userData'), 'window-state', String(slot)));
      contexts.set(window, { ...context, selectedProjectId, slot, sidebarProjectHeight, sidebarPanes, release: () => closeDataContext(context) });
    }
    const context = contexts.get(window)!;
    const localProjects = personalContext?.workbench.projectSync.projects() || [];
    context.selectedProjectId = restoredWorkspaceSelection(selectedProjectId, localProjects, context.workbench.snapshot().settings.workspaceSnapshot?.profile.projects || []);
    if (context.selectedProjectId === PERSONAL_PROJECT_ID || localProjects.some(project => project.id === context.selectedProjectId)) personalWindows.add(window);
    await atomicJson(windowStateFile(slot), { profile, selectedProjectId: context.selectedProjectId, sidebarProjectHeight, sidebarPanes });
  } catch (error) { await contexts.get(window)?.release().catch(() => {}); contexts.delete(window); windows.delete(window); activeSlots.delete(slot); window.destroy(); throw error; }
  window.setMenuBarVisibility(false);
  window.on('focus', () => window.flashFrame(false));
  window.on('close', event => {
    if (quitting || closingWindows.has(window)) return;
    event.preventDefault();
    void requestWindowClose(window);
  });
  window.on('closed', () => {
    weLinkAuth.release(window);
    for (const current of contexts.values()) current.workbench.activity.removeWindow(String(window.id));
    personalWindows.delete(window);
    windows.delete(window); const context = contexts.get(window); contexts.delete(window);
    if (context) { activeSlots.delete(context.slot); if (!quitting && !closingWindows.has(window)) void context.release().finally(broadcastConnections).catch(error => applicationLogs.record('diagnostic', 'account.window.close', {}, { level: 'error', detail: errorMessage(error) })); }
    broadcastConnections();
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('render-process-gone', () => weLinkAuth.release(window));
  window.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) weLinkAuth.release(window);
  });
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  await window.loadFile(entry);
  const ready = contexts.get(window);
  if (ready) syncTaskbar(window, ready.workbench);
  return window;
}
function queueLauncherWindow() {
  if (quitting || closing) return;
  pendingWindowRequests += 1;
  void drainAdditionalWindows();
}
function drainAdditionalWindows() {
  if (!windowsReady || openingWindow || quitting || closing) return;
  openingWindow = true;
  void (async () => {
    try {
      while (pendingWindowRequests > 0 && !quitting && !closing) {
        pendingWindowRequests -= 1;
        try {
          await routeAccount(async () => {
            if (quitting || closing) return;
            const storedSlot = (await storedDatasetSlots()).find(slot => !activeSlots.has(slot));
            // Each launch opens a window. When all accounts are already open,
            // start at login instead of reusing an unrelated old slot's identity.
            await createWindow(storedSlot, storedSlot === undefined);
          });
        } catch (error: any) { await showStartupFailure('工作台窗口启动失败', error, app.getPath('userData')); }
      }
    }
    finally { openingWindow = false; }
  })();
}
if (ownDataDirectory(latestWindow, queueLauncherWindow)) app.whenReady().then(async () => {
  ipcMain.handle('workbench', async (event, action, payload) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner || !windows.has(owner) || event.senderFrame?.url !== pathToFileURL(entry).href) return { ok: false, error: '不允许的调用来源' };
    let finishLog: ReturnType<typeof logOperation> | undefined;
    try {
      const requested = z.string().parse(action), preferPersonal = requested.startsWith('personal:'), operation = preferPersonal ? requested.slice(9) : requested, context = contexts.get(owner)!;
      const executing = actionContext(operation, payload, owner, preferPersonal);
      if (operation.startsWith('welink.auth.')) {
        if (closingWindows.has(owner) || closing || switchingWindows.has(owner)) throw new Error('当前窗口正在关闭或切换账号，请完成后重试');
        if (operation !== 'welink.auth.cancel') executing.workbench.assertAccountReady();
        const value = await weLinkAuth.handle(operation, payload, owner, executing.workbench, context);
        return { ok: true, value };
      }
      if (operation.startsWith('logs.')) {
        const selected = executing.workbench.store.sessions.find(item => item.id === payload?.sessionId);
        return { ok: true, value: await handleLogAction(operation, payload, owner, app.getPath('userData'), executing.workbench.store.root,
          id => { const session = executing.workbench.store.sessions.find(item => item.id === id); return !!session && !['starting', 'running', 'approval'].includes(session.status); },
          { projectId: selected?.binding?.project.id, provider: selected?.provider, route: selected?.networkRoute, traceIncomplete: selected?.traceIncomplete,
            providers: executing.workbench.providers.map(({ provider, version, path: executable, available }) => ({ provider, version, path: executable.replaceAll(app.getPath('home'), '%USERPROFILE%'), available })) }) };
      }
      const observedSession = executing.workbench.store.sessions.find(item => item.id === payload?.sessionId || item.id === payload?.id || item.id === payload?.parentId);
      const related = [payload?.ids, payload?.results, payload?.selections].flatMap(value => Array.isArray(value) ? value.slice(0, 50).map(item => typeof item === 'string' ? item : item?.id || item?.reference?.id || item?.jobId) : []);
      finishLog = logOperation(app.getPath('userData'), executing.workbench.store.root, operation, { projectId: observedSession?.binding?.project.id || payload?.projectId, sessionId: observedSession?.id, provider: observedSession?.provider, route: observedSession?.networkRoute, entityId: payload?.contentId || payload?.conclusionId || payload?.recommendationId || payload?.jobId || (!observedSession ? payload?.id : undefined), relatedIds: related });
      if ((closingWindows.has(owner) || closing) && operation !== 'snapshot') throw new Error('窗口正在关闭，请等待完成');
      if (switchingWindows.has(owner) && operation !== 'snapshot') throw new Error('正在登录，请等待账号切换完成');
      if (['session.input', 'session.input.flush'].includes(operation) && payload?.expectedAccountKey !== undefined) {
        const profile = executing.workbench.store.settings.workspaceSnapshot?.profile;
        if (!profile || accountIdentity(profile) !== payload.expectedAccountKey) throw new Error('账号已改变，输入未写入其他账号；请切回原账号重试');
      }
      const operationId = finishLog.operationId;
      const value = await executing.workbench.withUsageAccount(context.workbench.memberUsageOwner(),
        () => logContext.run({ operationId }, () => executing.workbench.runAccountOperation(operation, () => dispatch(operation, payload, owner, preferPersonal))));
      if (!['snapshot', 'remote.connect', 'project.connection.open'].includes(operation) && contexts.get(owner) !== context) throw new Error('账号已改变，未返回上一个账号的操作结果，请刷新后重试');
      finishLog?.();
      return { ok: true, value: publicErrorState(value, operation, applicationLogs, executing.workbench.store.root) };
    } catch (e: any) { finishLog?.(e); const failure = publicFailure(e, String(action), finishLog?.logRef); return { ok: false, error: failure.message, failure }; }
  });
  const legacySettings = await fs.readFile(path.join(app.getPath('userData'), 'settings.json'), 'utf8').then(value => JSON.parse(value)).catch((error: any) => { if (error.code === 'ENOENT') return {}; throw error; });
  await serverIdentities.init(legacySettings.trustedServerIdentities || {});
  sharedServerEndpoint = await loadSharedServerEndpoint();
  personalContext = await createDataContext(path.join(app.getPath('userData'), 'personal'), true);
  await routeAccount(() => createWindow());
  windowsReady = true;
  void drainAdditionalWindows();
}).catch(async error => { applicationLogs.record('diagnostic', 'app.start_failed', {}, { level: 'error', detail: errorMessage(error), stack: error.stack }); await applicationLogs.close(); await showStartupFailure('工作台启动失败', error, app.getPath('userData')); app.quit(); });
app.on('window-all-closed', () => { if (!closing && !taskTray) void finishQuit(); });
let taskTray: Tray | undefined;
let closePrompt: Promise<void> | undefined;
app.whenReady().then(() => {
  const services = () => [...new Set([personalContext, ...contexts.values()].filter(Boolean).map(context => context!.workbench.scheduled))];
  powerMonitor.on('suspend', () => services().forEach(service => service.suspend()));
  powerMonitor.on('resume', () => services().forEach(service => void service.resumeAfterSleep().catch(error => applicationLogs.record('diagnostic', 'scheduled.resume', {}, { level: 'error', detail: errorMessage(error) }))));
});
function scheduledBackgroundCount() {
  const services = new Set([...contexts.values(), personalContext].filter((context): context is DataContext => !!context).map(context => context.workbench.scheduled));
  return [...services].reduce((count, service) => count + Math.max(service.list().filter(task => (!task.paused && !!task.nextRunAt) || !!task.activeRun).length, service.activeCount), 0);
}
async function closeWithoutBackground(window: BrowserWindow) {
  if (![...windows].some(other => other !== window && !other.isDestroyed() && other.isVisible())) await finishQuit();
  else await closeWindow(window);
}
async function requestWindowClose(window: BrowserWindow) {
  if (closing || closePrompt || window.isDestroyed()) return;
  const count = scheduledBackgroundCount();
  if (!count) { await closeWithoutBackground(window); return; }
  closePrompt = (async () => {
    const choice = await dialog.showMessageBox(window, {
      type: 'question', title: '关闭工作台', message: `有 ${count} 项定时任务仍需工作台运行`,
      detail: '留在后台会关闭窗口并继续执行定时任务。退出工作台会停止任务，退出期间错过的计划不会补跑。',
      buttons: ['留在后台继续运行', '退出工作台', '取消'], defaultId: 0, cancelId: 2, noLink: true,
    });
    if (window.isDestroyed() || choice.response === 2) return;
    if (choice.response === 1) { await finishQuit(); return; }
    if (choice.response === 0) {
      if (!scheduledBackgroundCount()) await closeWithoutBackground(window);
      else { dismissWindow(window); ensureTaskTray(); }
    }
  })().catch(error => { applicationLogs.record('diagnostic', 'app.close_prompt_failed', {}, { level: 'error', detail: errorMessage(error) }); }).finally(() => { closePrompt = undefined; });
  await closePrompt;
}
function ensureTaskTray() {
  if (taskTray) return;
  // Electron nativeImage does not decode SVG consistently on Windows; use a small RGBA clock.
  const pixels = Buffer.alloc(32 * 32 * 4);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    const i = (y * 32 + x) * 4, d = Math.hypot(x - 16, y - 16);
    const white = d >= 10 && d <= 12 || x >= 15 && x <= 17 && y >= 8 && y <= 17 || y >= 15 && y <= 17 && x >= 16 && x <= 24;
    pixels.set(white ? [255, 255, 255, 255] : [36, 122, 83, 255], i);
  }
  taskTray = new Tray(nativeImage.createFromBitmap(pixels, { width: 32, height: 32 }));
  taskTray.setToolTip('团队工作台 · 定时任务后台运行中');
  const open = () => { for (const window of windows) if (!window.isDestroyed()) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); return; } void createWindow(); };
  taskTray.on('double-click', open);
  taskTray.setContextMenu(Menu.buildFromTemplate([{ label: '打开工作台', click: open }, { type: 'separator' }, { label: '退出工作台（停止定时任务）', click: () => void finishQuit() }]));
}
function dismissWindow(window: BrowserWindow) {
  if (window.isDestroyed()) return;
  window.hide();
}
async function reportCloseFailure(error: unknown) {
  applicationLogs.record('diagnostic', 'storage.close_failed', {}, { level: 'error', detail: errorMessage(error), stack: error instanceof Error ? error.stack : undefined });
  await showRecordSaveFailure(app.getPath('userData'));
}
async function closeWindow(window: BrowserWindow) {
  if (closingWindows.has(window)) return;
  const context = contexts.get(window); if (!context) { if (!window.isDestroyed()) window.destroy(); return; }
  closingWindows.add(window);
  for (const current of contexts.values()) current.workbench.activity.removeWindow(String(window.id));
  contexts.delete(window); activeSlots.delete(context.slot); windows.delete(window);
  dismissWindow(window);
  if (!window.isDestroyed()) window.destroy();
  try { await routeAccount(() => context.release()); }
  catch (error) { await reportCloseFailure(error); }
  finally { closingWindows.delete(window); broadcastConnections(); }
}
async function finishQuit() {
  if (closing) return; closing = true;
  taskTray?.destroy(); taskTray = undefined;
  const pending = [...contexts.entries()];
  for (const [window, context] of pending) {
    closingWindows.add(window); activeSlots.delete(context.slot); windows.delete(window); contexts.delete(window);
    for (const [, current] of pending) current.workbench.activity.removeWindow(String(window.id));
  }
  for (const [window] of pending) { dismissWindow(window); if (!window.isDestroyed()) window.destroy(); }
  try { await routeAccount(async () => { for (const [, context] of pending) await context.release(); if (personalContext) await closeDataContext(personalContext); }); }
  catch (error) { await reportCloseFailure(error); }
  finally { applicationLogs.record('diagnostic', 'app.stopped'); await applicationLogs.close(); quitting = true; for (const [window] of pending) closingWindows.delete(window); closing = false; app.quit(); }
}
app.on('before-quit', event => { if (!quitting && contexts.size) { event.preventDefault(); void finishQuit(); } });
