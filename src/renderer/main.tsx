import { ErrorLogLink, getRememberedFailure, rememberFailure } from './error-notice';
import { contextualError } from './contextual-error';
import { submissionMayHaveArrived } from './submission-failure';
import './failure-bootstrap';
import { ScheduledTasksPage } from './scheduled-tasks';
import { Toolbox } from './toolbox';
import { BriefcaseBusiness } from 'lucide-react';
import { LogsPanel } from './logs-panel';
import { installRendererErrorCapture } from './logging-errors';
installRendererErrorCapture(window.workbench);
import { usePopupDismiss } from './popup-dismiss';
import { GuardConnectionError } from './codex-request-guard';
import { AgentSettings } from './agent-settings';
import { parseGuardNetworkProblem, guardNetworkMessage } from '../shared/guard-network';
import { teamAccessKey } from '../shared/team-cache';
import { cachedTeamRead } from './team-cache';
import { MarkdownEditor } from './markdown-editor';
import { SessionDirectoryStatus } from './project-directory';
import { DirectoryMoveNotice } from './directory-move-notice';
import './directory-move-notice.css';
import './session-input-queue.css';
import { ProjectRefreshButton } from './project-refresh';
import { CentralNodeMenu } from './central-node-menu';
import { PortInput, validPort } from './port-input';
import './central-node-menu.css';
import type { ProjectLoginResult } from '../shared/project-connection';
import { projectConnectionError, projectCreationInputSchema } from '../shared/project-connection';
import { needsCentralConnection } from '../shared/central-connection';
import { uiErrorMessage, userFailure } from '../shared/user-failure';
import { cliConnectionLabel } from '../shared/cli-connection';
import { CentralConnectionError, CentralReconnectAction } from './central-connection-error';
import { projectWorkSessions } from '../shared/project-session-scope';
import './project-connection.css';
import { ProjectConnectionEntry, ProjectCentralConnection, LocalProjectConnection } from './project-connection';
import { PERSONAL_PROJECT_ID, personalProfile, isPersonalBinding } from '../shared/personal-workspace';
import { PersonalSection, SessionOrganization, PersonalMoveDialog, type MoveSelection } from './personal-workspace';
import './personal-workspace.css';
import { newAccountPasswordSchema } from '../shared/accounts';
import { sessionTranscriptPages } from './transcript-pages';
import { sessionMessageCount } from '../shared/transcript-page';
import { SessionTranscript } from './session-transcript';
import { createSnapshotRefresh, createStateEventRefresh } from './snapshot-refresh';
import { applySessionDelta, applySideChatDelta, mergeNewerSessions } from './session-delta';
import { hydrateSnapshotContent, knownSessionContent } from '../shared/snapshot-content';
import { SessionTurnProgress } from './turn-timing';
import './session-transcript.css';
import { clientVersion, clientWindowTitle } from '../shared/client-version';
import { QuestionFeed, QuestionPanel, questionAutoLock, questionUnread } from './team-questions';
import './team-questions.css';
import { ProjectInteractionPanel, useRsiInbox, pendingRecommendations } from './project-interactions';
import { PROJECT_AI_RECOMMENDATIONS_ENABLED } from '../shared/rsi';
import './project-interactions.css';
import { cursorSharedSessionUnavailable } from '../shared/cursor-session-consistency';
import { CursorNativeQueue } from './cursor-native-record';
import { CodexDesktopOption, NativeDesktopControls, NativeDesktopStatus } from './native-desktop-controls';
import { SessionMoreMenu } from './session-more-menu';
import { WeLinkPicker } from './welink-picker';
import { weLinkConversationKey, type WeLinkLinkedSource, type WeLinkPickedSource } from '../shared/welink';
import { SessionSyncFrame } from './session-sync-frame';
import { SessionName } from './session-name';
import './session-name.css';
import './team-groups.css';
import { activityText } from '../shared/submission';
import { TransferRecords } from './transfer-records';
import { resultPreview } from '../shared/result-reading';
import type { SourceFile } from '../shared/types';
import { SharedContentLibrary } from './shared-content';
import { AccountSyncStatus } from './account-sync';
import { ContentUpdatesPanel, type ContentUpdateFilters } from './content-updates';
import { ActivityRecommendations, type ActivityPanelHandle } from './activity-recommendations';
import { SummaryUpdateStatus } from './summary-update-status';
import './activity-recommendations.css';
import { ConclusionLibrary } from './conclusions';
import { ProjectResults, type ResultScope } from './project-results';
import { projectDirectory, projectDirectoryKey } from '../shared/project-directory';
import { ProjectDirectoryDialog, ProjectSettingsDialog } from './project-directory';
import { canUseProjectFolder, projectFolderDirectory, projectFolders, type ProjectFolder } from '../shared/project-folders';
import { ProjectFolderDialog, ProjectFolderPane, ProjectFolderTree, ProjectSessionFolderDialog, projectFolderLabel } from './project-folders';
import './project-folders.css';
import { SidebarProjectItem } from './sidebar-project-item';
import { LocalHistoryProjects, LocalHistoryNotice } from './local-history-projects';
import { PreparationOptionsModal } from './preparation-options';
import { accountIdentity } from '../shared/account-data';
import { AssignmentsPanel } from './assignments';
import { SessionFilesDialog } from './session-files';
import { ClosedSessionsDialog } from './closed-sessions';
import type { ProjectAssignment } from '../shared/assignments';
import { attachedConclusion, conclusionTitle } from '../shared/conclusion-context';
import { resultLabelTitle } from '../shared/result-labels';
import { sessionMessageText } from '../shared/session-context-text';
import { acceptedSessionContext, isPersonalHandoffSource, uniqueSources } from '../shared/session-context';
import { TeamGroupDialog } from './team-groups';
import { ProjectBriefEditor } from './project-brief-editor';
import React, { useState, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { installFontSizeShortcuts } from './font-size-shortcuts';
import { Markdown } from './markdown';
import { editableTurnMessage } from '../shared/editable-turn';
import { ConversationMessage } from './conversation-message';
import { Users, Handshake, Bot, FolderInput, Folder, FolderOpen, FolderPlus, FileText, Plus, ArrowUp, ArrowUpDown, ArrowLeft, RefreshCw, Upload, Download, Link, X, Check, ChevronRight, MessageSquare, Layers, Server, Unplug, Search, Square, ShieldCheck, FileArchive, PanelRightClose, Sparkles, Copy, Terminal, CircleHelp, BellRing, Puzzle, ClipboardList, Compass, Clock3, Ellipsis, ScrollText } from 'lucide-react';
import { NativeSessionPicker } from './native-sessions';
import './native-sessions.css';
import type { AgentCapabilitySelection, AgentSession, Message, ConclusionMatch, ConnectionProfile, ContentUpdate, Draft, FilePreview, Project, Provider, ProviderAuth, RemoteEntry, Settings, Snapshot, WorkspaceAccess } from '../shared/types';
import './styles.css';
import 'katex/dist/katex.min.css';
import './result-card.css';
import { DraftEditor, draftStatus } from './draft-editor';
import { DraftTaskList } from './draft-list';
import { DraftDeleteDialog } from './draft-delete';
import type { DraftDeleteResult } from '../shared/draft-delete';
import { preparationCheckpoint } from '../shared/preparation-progress';
import { needsPreparationConfirmation } from '../shared/preparation-review';
import { ModelPicker } from './model-picker';
import { ProviderConnectionSettings } from './provider-connection';
import { newSessionBlockedReason } from './new-session-readiness';
import type { ProviderConnectionCheck } from './provider-connection-check';
import { PermissionPicker } from './permissions';
import { ComposerSettings } from './composer-settings';
import { ComposerMode } from './composer-mode';
import { AgentCustomization } from './agent-customization';
import { PlanMessage } from './plan-message';
import { ComposerCapabilities } from './composer-capabilities';
import { isCompactCommand } from './composer-command';
import { ComposerActions, followUpAction } from './composer-actions';
import { submitOptimisticInput } from './composer-input';
import { InputDraftSaveStatus, SessionInputDraft, SessionInputDrafts } from './session-input-drafts';
import { PendingSessionMessage, PendingQueueMessage, type PendingMessage } from './pending-session-message';
import { SessionStatusIndicator, useSessionCompletionRead } from './session-status';
import './session-status.css';
import { SessionInputQueue, queueDraftAction } from './session-input-queue';
import type { PermissionMode, SessionNetworkRoute } from '../shared/types';
import type { UserEgressStatus } from '../shared/egress';
import { useAutosave } from './autosave';
import type { SessionInput } from '../shared/types';
import { ProviderAuthPanel, canUseProvider } from './provider-auth';
import { ProjectOnboarding } from './project-onboarding';
import { RequestCard, isQuestionRequest, isPlanRequest } from './request-card';
import { projectSetupIdentity } from '../shared/project-brief';
import { serverIdentityKey } from '../shared/server-identity';
import { snapshotAccountKey } from '../shared/account-scope';
import { DirectionsBoard } from './directions';
import { CliConnectionNotice } from './cli-connection-notice';
import { SessionTree } from './subsession-chat';
import { SubsessionWorkspace } from './subsession-workspace';
import { SideChatPanel } from './side-chat';
import type { SideChat } from '../shared/types';
import { SelectionActions } from './selection-actions';
import { subsessionParentId, subsessionFamily, sessionMoveFamilyIds, quoteSessionText, childForSelectedParent } from '../shared/subsessions';
import type { InteractionTab } from './project-interactions';
import './subsession-chat.css';
import './session-toolbar.css';
import './session-sync-frame.css';
import { BetaFeaturesModal, betaFeatureStates } from './beta-features';
import './cli-connection-notice.css';
import { contentAliasKey, titleSubject } from '../shared/content';
import { clampComposerHeight, COMPOSER_HEIGHT_STEP, composerHeightAfterDrag, DEFAULT_COMPOSER_HEIGHT, maxComposerHeight, MIN_COMPOSER_HEIGHT } from './composer-resize';
import './conversation-typography.css';
import './turn-timing.css';
import './desktop-interactions.css';
import './sidebar-projects.css';
import { useConversationScroll } from './conversation-scroll';
document.title = clientWindowTitle('用户版');
let personalSelected = true;
const rawApi = window.workbench;
const api = { ...rawApi, call: <T = unknown,>(action: string, payload?: unknown) => rawApi.call<T>(personalSelected && !['snapshot', 'workspace.select', 'remote.connect', 'remote.disconnect', 'remote.password', 'layout.sidebar', 'local.move'].includes(action) ? 'personal:' + action : action, payload) };
const bytes = (n: number) => n < 1024 ? n + ' B' : n < 1024 ** 2 ? (n / 1024).toFixed(1) + ' KB' : (n / 1024 ** 2).toFixed(1) + ' MB';
const providerLabel = (p: Provider) => p === 'codex' ? 'Codex · GPT' : p === 'claude' ? 'Claude Code' : 'Cursor';
const providerGlyph = (p: Provider) => p === 'codex' ? 'G' : p === 'claude' ? 'A' : 'C';
const statusLabels = { idle: '就绪', starting: '连接 CLI', running: '处理中', approval: '等待操作确认', error: '需要处理' };
// Temporarily hide the central project file browser without removing file access elsewhere.
const SHOW_SIDEBAR_PROJECT_FILES = false;
const DEFAULT_SIDEBAR_PANES = { workgroups: 236, files: 220, sessions: 240 };
const MIN_SIDEBAR_PANE_HEIGHT = 80, MAX_SIDEBAR_PANE_HEIGHT = 2000;
type SidebarPaneName = keyof typeof DEFAULT_SIDEBAR_PANES;
function ComposerResizeHandle({ height, resize }: { height: number; resize: (height: number) => void }) {
  const limit = maxComposerHeight();
  const begin = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    const startY = event.clientY, start = height, viewport = window.innerHeight;
    const apply = (clientY: number) => resize(composerHeightAfterDrag(start, startY, clientY, viewport));
    const move = (next: PointerEvent) => apply(next.clientY);
    const finish = (next: PointerEvent) => { apply(next.clientY); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', finish); window.removeEventListener('pointercancel', finish); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', finish); window.addEventListener('pointercancel', finish);
  };
  return <button type="button" className="composer-resize" role="separator" aria-label="调整输入框高度" aria-orientation="horizontal" aria-valuemin={MIN_COMPOSER_HEIGHT} aria-valuemax={limit} aria-valuenow={height} title="向上拖动加高，向下拖动降低；双击恢复默认" onPointerDown={begin} onDoubleClick={() => resize(DEFAULT_COMPOSER_HEIGHT)} onKeyDown={event => { if (event.key === 'ArrowUp' || event.key === 'ArrowDown') { event.preventDefault(); resize(clampComposerHeight(height + (event.key === 'ArrowUp' ? COMPOSER_HEIGHT_STEP : -COMPOSER_HEIGHT_STEP))); } }}><span/></button>;
}
function SidebarSplitter({ label, controls, value, fallback, resize, begin }: { label: string; controls: string; value: number; fallback: number; resize: (height: number, persist?: boolean) => void; begin: (event: React.PointerEvent<HTMLButtonElement>) => void }) {
  return <button type="button" className="sidebar-splitter" role="separator" aria-label={label} aria-orientation="horizontal" aria-controls={controls} aria-valuemin={MIN_SIDEBAR_PANE_HEIGHT} aria-valuemax={MAX_SIDEBAR_PANE_HEIGHT} aria-valuenow={value} title="上下拖动调整区域高度；双击恢复默认" onPointerDown={begin} onDoubleClick={() => resize(fallback, true)} onKeyDown={event => { if (event.key === 'ArrowUp' || event.key === 'ArrowDown') { event.preventDefault(); resize(value + (event.key === 'ArrowUp' ? -24 : 24), true); } }}><span/></button>;
}
function Modal({ title, children, close, wide = false }: { title: string; children: React.ReactNode; close: () => void; wide?: boolean }) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    if (!panel.current?.contains(previous)) panel.current?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  const keyDown = (event: React.KeyboardEvent) => {
    if (event.defaultPrevented || [...document.querySelectorAll('.modal')].at(-1) !== panel.current) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    if (event.key !== 'Tab') return;
    const items = [...(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), summary, a[href], [tabindex="0"]') || [])].filter(item => item.getClientRects().length > 0);
    const first = items[0], last = items.at(-1);
    if (!first) { event.preventDefault(); return; }
    if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };
  return <div className="modal-backdrop"><section ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} className={'modal ' + (wide ? 'wide' : '')} onKeyDown={keyDown}><header><h2>{title}</h2><button className="icon" aria-label="关闭窗口" onClick={close}><X size={19}/></button></header>{children}</section></div>;
}
function SessionNetworkModal({ session, auth, egress, activeTaskCount, busy, busyChanged, close }: { session: AgentSession; auth: ProviderAuth; egress?: UserEgressStatus; activeTaskCount: number; busy: boolean; busyChanged: (busy: boolean) => void; close: () => void }) {
  const [route, setRoute] = useState<SessionNetworkRoute>(session.networkRoute || 'direct');
  return <Modal title="网络与登录" wide close={close}><div className="modal-body"><p className="muted small">{session.title} · {providerLabel(session.provider)}</p><ProviderConnectionSettings provider={session.provider} cwd={session.cwd} auth={auth} egress={egress} sessionRoute={route} savedRoute={session.networkRoute || 'direct'} sessionId={session.id} routeChanged={setRoute} activeTaskCount={activeTaskCount} busyChanged={busyChanged}/></div><footer><button className="secondary" disabled={busy} onClick={close}>返回会话</button></footer></Modal>;
}
function ConclusionMatchModal({ matches, close, confirm, skip }: { matches: ConclusionMatch[]; close: () => void; confirm: (ids: string[]) => Promise<void>; skip: () => Promise<void> }) {
  const [selected, setSelected] = useState(matches.slice(0, 5).map(item => item.conclusion.id)), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const run = async (action: () => Promise<void>) => { setBusy(true); setError(''); try { await action(); } catch (e: any) { setError(uiErrorMessage(e)); } finally { setBusy(false); } };
  return <Modal title="选择这次会话要参考的项目成果" close={close} wide><div className="modal-body"><p className="muted">根据你刚才的问题，以下项目成果可能有帮助。只会把你勾选的内容带入本次会话。</p>{error && <div className="inline-error" role="alert">{error} <ErrorLogLink message={error}/></div>}<div className="conclusion-match-list">{matches.map(match => <label className="conclusion-match-option" key={match.conclusion.id}><input type="checkbox" aria-label={`带入成果：${conclusionTitle(match.conclusion)}`} checked={selected.includes(match.conclusion.id)} disabled={busy} onChange={event => setSelected(current => event.target.checked ? [...new Set([...current, match.conclusion.id])] : current.filter(id => id !== match.conclusion.id))}/><span><b>{conclusionTitle(match.conclusion)}</b>{match.conclusion.titleAlias && <small>原名：{match.conclusion.title}</small>}<small>{match.reasons.join('；')} · v{match.conclusion.version}</small><p>{resultPreview(match.conclusion.content)}</p></span></label>)}</div></div><footer><button className="secondary" disabled={busy} onClick={() => void run(skip)}>不带入成果，直接发送</button><button className="primary" disabled={busy || !selected.length} onClick={() => void run(() => confirm(selected))}>{busy ? '正在带入…' : `带入 ${selected.length} 条并发送`}</button></footer></Modal>;
}
function App() {
  const [state, setState] = useState<Snapshot>(), [error, setError] = useState('');
  const [draftErrors, setDraftErrors] = useState<Record<string, { account: string; message: string }>>({});
  const accountDrafts = useRef(new Map<string, SessionInputDrafts>()), previousAccount = useRef('');
  const stateRef = useRef<Snapshot | undefined>(undefined);
  const forceFullSnapshot = useRef(false);
  stateRef.current = state;
  const refreshRef = useRef<() => Promise<void>>(undefined);
  const viewAccount = useRef('');
  refreshRef.current ||= createSnapshotRefresh<Snapshot>(
    () => {
      const current = forceFullSnapshot.current ? undefined : stateRef.current;
      forceFullSnapshot.current = false;
      return api.call<Snapshot>('snapshot', current && !current.accountChanging ? { accountKey: snapshotAccountKey(current), sessions: knownSessionContent(current) } : undefined);
    },
    next => { React.startTransition(() => setState(current => {
      const hydrated = hydrateSnapshotContent(next, current);
      if (!hydrated) { setTimeout(() => { forceFullSnapshot.current = true; void refreshRef.current?.(); }, 0); return current; }
      return mergeNewerSessions(hydrated, current);
    })); setError(''); },
    error => setError(contextualError(error, { domain: 'local', operation: '读取工作台状态' }, { UNCLASSIFIED_FAILURE: stateRef.current ? '这次没能更新会话状态，已经显示的消息还在。点“重新读取状态”再试。' : '工作台没能启动，暂时没读出本机数据。点“重试启动”再试。' })));
  const refresh = refreshRef.current;
  useEffect(() => {
    void refresh();
    const events = createStateEventRefresh(refresh);
    const unsubscribe = api.subscribe(event => {
      if (event.type === 'state') events.request();
      if (event.type === 'session-delta') React.startTransition(() => setState(current => applySessionDelta(current, event)));
      if (event.type === 'sidechat-delta') React.startTransition(() => setState(current => applySideChatDelta(current, event)));
    });
    return () => { events.cancel(); unsubscribe(); };
  }, []);
  // A saved profile can change before login finishes writing its local snapshot.
  // Keep the login dialog mounted until that transition has committed.
  if (state && !state.accountChanging) viewAccount.current = snapshotAccountKey(state);
  const account = viewAccount.current;
  useEffect(() => {
    if (previousAccount.current !== account) accountDrafts.current.get(previousAccount.current)?.retainUnsettled();
    previousAccount.current = account;
  }, [account]);
  if (!state) return <div className="boot"><Layers size={34}/><p>{error || '正在启动团队工作台…'}</p>{error && <><button className="secondary" onClick={() => void refresh()}>重试启动</button><ErrorLogLink message={error}/></>}</div>;
  // Remount the entire account view: selections, dialogs, previews and callbacks
  // from the previous account must not become state in the next account's view.
  let inputDrafts = accountDrafts.current.get(account);
  if (!inputDrafts) {
    inputDrafts = new SessionInputDrafts({}, (id, message) => setDraftErrors(current => {
      const next = { ...current }, key = account + ':' + id;
      if (message) next[key] = { account, message }; else delete next[key];
      return next;
    }));
    accountDrafts.current.set(account, inputDrafts);
  }
  const otherAccountError = Object.values(draftErrors).find(value => value.account !== account);
  return <><AccountWorkspace key={account} state={state} refresh={refresh} inputDrafts={inputDrafts}/>
    {error && <div className="toast" role="alert" style={{ bottom: 'auto', top: 60, zIndex: 1200 }}><span>{error}</span><button className="secondary compact" onClick={() => void refresh()}>重新读取状态</button><ErrorLogLink message={error}/></div>}
    {otherAccountError && <div className="toast account-draft-warning" role="alert">另一个账号的输入尚未保存，草稿暂存在当前窗口。请切回原账号重试。{otherAccountError.message}</div>}</>;
}
function AccountWorkspace({ state, refresh, inputDrafts }: { state: Snapshot; refresh: () => Promise<void>; inputDrafts: SessionInputDrafts }) {
  const [questionPanel, setQuestionPanel] = useState('session');
  const [interactionTab, setInteractionTab] = useState<InteractionTab | ''>('');
  const openInteraction = (tab: InteractionTab) => { setInteractionTab(tab); setPreview(undefined); };
  const [notice, setNotice] = useState('');
  const [view, setView] = useState<'updates' | 'sessions' | 'toolbox' | 'drafts' | 'transfers' | 'results' | 'assignments' | 'directions' | 'scheduled'>('sessions'); const activeView = useRef(view); const [sessionId, setSessionId] = useState('');
  const [toolboxVisit, setToolboxVisit] = useState(0);
  const activityPanel = useRef<ActivityPanelHandle>(null); const selectedSession = useRef('');
  const [resultsScope, setResultsScope] = useState<ResultScope>('team');
  const [projectId, setProjectId] = useState(state.selectedProjectId || PERSONAL_PROJECT_ID); const [personalGroup, setPersonalGroup] = useState('');
  const [folderSelection, setFolderSelection] = useState<{ contextKey: string; id: string }>();
  const [folderDialog, setFolderDialog] = useState<{ contextKey: string; id?: string; parentId?: string }>();
  const [newSessionFolder, setNewSessionFolder] = useState<{ contextKey: string; id: string }>();
  const [folderMoveId, setFolderMoveId] = useState('');
  const [directorySetupProjectId, setDirectorySetupProjectId] = useState(state.projectDirectorySetupTarget || state.projectLinkTarget || '');
  useEffect(() => { if (state.projectDirectorySetupTarget) setDirectorySetupProjectId(state.projectDirectorySetupTarget); }, [state.projectDirectorySetupTarget]);
  useEffect(() => { if (state.projectLinkTarget) setDirectorySetupProjectId(state.projectLinkTarget); }, [state.projectLinkTarget]);
  const [organizing, setOrganizing] = useState<AgentSession>(); const [moving, setMoving] = useState<MoveSelection>(); const [remoteDir, setRemoteDir] = useState(''); const [entries, setEntries] = useState<RemoteEntry[]>([]); const [fileError, setFileError] = useState(''); const [loadingFiles, setLoadingFiles] = useState(false);
  const [preview, setPreview] = useState<FilePreview>(); const [previewOrigin, setPreviewOrigin] = useState(''); const [search, setSearch] = useState('');
  const [connectionTarget, setConnectionTarget] = useState<{ profile?: ConnectionProfile; projectId?: string; localProjectId?: string }>();
  const [connectionRecovery, setConnectionRecovery] = useState(false);
  const [centralLoginRequest, setCentralLoginRequest] = useState(0);
  const openCentralPanel = () => {
    if (connection?.connected && project && project.id !== PERSONAL_PROJECT_ID) openProjectConnectionSettings(project.id);
    else setCentralLoginRequest(value => value + 1);
  };
  const [newConnection, setNewConnection] = useState(false), [creatingWithConnection, setCreatingWithConnection] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false); const [betaOpen, setBetaOpen] = useState(false); const [connectOpen, setConnectOpen] = useState(false); const [newOpen, setNewOpen] = useState(false); const [nativeProvider, setNativeProvider] = useState<'codex' | 'cursor' | ''>('');
  const [logsOpen, setLogsOpen] = useState(false);
  const [busy, setBusy] = useState(false); const localInputs = useRef(inputDrafts.inputs); const [sendingIds, setSendingIds] = useState<string[]>([]); const submittingInputs = useRef(new Set<string>()); const swappingQueueDrafts = useRef(new Set<string>()); const matchingInputs = useRef(new Set<string>());
  const [pendingMessages, setPendingMessages] = useState<Record<string, PendingMessage>>({});
  const [failedInputs, setFailedInputs] = useState<Record<string, { input: SessionInput; error: string; uncertain?: boolean }>>({});
  const [handoff, setHandoff] = useState<{ id: string; text: string }>(); const [handoffPickerId, setHandoffPickerId] = useState(''); const [journalId, setJournalId] = useState(''); const [deletingSession, setDeletingSession] = useState<AgentSession>(); const [history, setHistory] = useState<{ id: string; text: string }>();
  const [moreOpen, setMoreOpen] = useState(false); const moreRoot = useRef<HTMLDivElement>(null);
  usePopupDismiss(moreOpen, moreRoot, () => setMoreOpen(false));
  const [scheduledFocus, setScheduledFocus] = useState<{ id: string; projectId: string }>();
  const [subsessionId, setSubsessionId] = useState('');
  const visibleSubsessionId = useRef(subsessionId); visibleSubsessionId.current = subsessionId;
  const closedSubsession = (id: string) => {
    if (visibleSubsessionId.current !== id) return;
    setSubsessionId(''); setInteractionTab(tab => tab === 'subsessions' ? '' : tab);
    setNotice('子会话已关闭，可在“已关闭会话”中查看或重新打开');
  };
  const [sideChatId, setSideChatId] = useState(''), [creatingSideChat, setCreatingSideChat] = useState(false);
  const creatingSideChats = useRef(new Set<string>());
  const creatingSubsessions = useRef(new Set<string>());
  const [draftId, setDraftId] = useState(''), [draftReturnToList, setDraftReturnToList] = useState(false);
  const [deletingDraft, setDeletingDraft] = useState<Draft>();
  const [activityResult, setActivityResult] = useState<ContentUpdate>();
  const [updateFilters, setUpdateFilters] = useState<ContentUpdateFilters>({ scope: 'pending', filter: 'all' });
  const [networkSessionId, setNetworkSessionId] = useState('');
  const [networkBusy, setNetworkBusy] = useState(false);
  const [sessionFiles, setSessionFiles] = useState<{ id: string; path?: string }>();
  const [referenceSessionId, setReferenceSessionId] = useState('');
  const [welinkSessionId, setWelinkSessionId] = useState('');
  const [assignments, setAssignments] = useState<ProjectAssignment[]>([]), [assignmentError, setAssignmentError] = useState(''), [assignmentLoading, setAssignmentLoading] = useState(false), [startingAssignment, setStartingAssignment] = useState<ProjectAssignment>();
  const assignmentSequence = useRef(0);
  const [libraryFocus, setLibraryFocus] = useState<{ projectId: string; path: string }>(); const [contentUpdates, setContentUpdates] = useState<ContentUpdate[]>([]);
  const [conclusionFocus, setConclusionFocus] = useState<{ projectId: string; id: string }>();
  const [conclusionMatch, setConclusionMatch] = useState<{ sessionId: string; text: string; sourceIds: string[]; capabilities: AgentCapabilitySelection[]; matches: ConclusionMatch[] }>();
  const [detachingSourceId, setDetachingSourceId] = useState('');
  const [dismissedUpdateIds, setDismissedUpdateIds] = useState<string[]>([]);
  const [closedHistory, setClosedHistory] = useState<{ sessionId?: string }>(), [closingSession, setClosingSession] = useState<AgentSession>();
  const [preparingSession, setPreparingSession] = useState<AgentSession>();
  const [projectSettings, setProjectSettings] = useState<{ id: string; contextKey: string; tab?: 'central' }>();
  const [toolsSessionId, setToolsSessionId] = useState<string>();
  const [emptyProjectMembers, setEmptyProjectMembers] = useState<string>();
  const [onboarding, setOnboarding] = useState<{ groupName: string; contextKey: string }>();
  const [groupsError, setGroupsError] = useState(''), [groupsBusy, setGroupsBusy] = useState(false); const groupsLoading = useRef(false);
  const [fileRefreshVersion, setFileRefreshVersion] = useState(0);
  const fileRequest = useRef(0), previewRequest = useRef(0);
  const sidebarLayoutLoaded = useRef(false), workgroupList = useRef<HTMLDivElement>(null), fileList = useRef<HTMLDivElement>(null), sessionList = useRef<HTMLDivElement>(null);
  const [sidebarPanes, setSidebarPanes] = useState(DEFAULT_SIDEBAR_PANES);
  const [composerHeight, setComposerHeight] = useState(DEFAULT_COMPOSER_HEIGHT);
  const resizeComposer = (height: number) => setComposerHeight(clampComposerHeight(height));
  const resizeSidebarPane = (pane: SidebarPaneName, height: number, persist = false) => {
    const next = Math.round(Math.max(MIN_SIDEBAR_PANE_HEIGHT, Math.min(height, MAX_SIDEBAR_PANE_HEIGHT)));
    setSidebarPanes(current => ({ ...current, [pane]: next }));
    if (persist) void api.call('layout.sidebar', { [pane]: next }).catch((error: Error) => setNotice(uiErrorMessage(error, { domain: 'local', operation: '保存左侧布局' })));
  };
  const beginSidebarResize = (pane: SidebarPaneName, event: React.PointerEvent<HTMLButtonElement>) => {
    const list = pane === 'workgroups' ? workgroupList.current : pane === 'files' ? fileList.current : sessionList.current;
    if (!list) return; const top = list.getBoundingClientRect().top; event.preventDefault();
    const move = (next: PointerEvent) => resizeSidebarPane(pane, next.clientY - top);
    const finish = (next: PointerEvent) => { resizeSidebarPane(pane, next.clientY - top, true); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', finish); window.removeEventListener('pointercancel', finish); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', finish); window.addEventListener('pointercancel', finish);
  };
  const run = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => { try { return await fn(); } catch (error) { setNotice(uiErrorMessage(error)); return undefined; } };
  const closeSession = async (target: AgentSession) => { await api.call('session.close', { id: target.id }); closedSubsession(target.id); };
  const requestSessionClose = (target: AgentSession) => { if (['running', 'starting', 'approval'].includes(target.status)) setClosingSession(target); else void run(() => closeSession(target)); };
  useEffect(() => { activeView.current = view; }, [view]);
  useEffect(() => api.subscribe(event => { if (event.type === 'scheduled-tasks') { setScheduledFocus({ id: '', projectId: '' }); setView('scheduled'); } if (event.type === 'questions') setView('updates'); if (event.type === 'notice' && !(activeView.current === 'drafts' && /整理(?:完成|失败)/.test(event.message))) { if (event.failure) rememberFailure(event.failure); setNotice(event.message); } }), []);
  useEffect(() => { if (state) setContentUpdates([...(state.settings.contentUpdates || [])].sort((a, b) => Date.parse(b.detectedAt) - Date.parse(a.detectedAt))); }, [state?.settings.contentUpdates]);
  useEffect(() => { if (!notice || needsCentralConnection(notice)) return; const timer = setTimeout(() => setNotice(''), 8000); return () => clearTimeout(timer); }, [notice]);
  useEffect(() => { if (view === 'drafts' && /整理(?:完成|失败)/.test(notice)) setNotice(''); }, [view, notice]);
  useEffect(() => { if (!state || sidebarLayoutLoaded.current) return; sidebarLayoutLoaded.current = true; const saved = state.settings.sidebarPanes; setSidebarPanes({ workgroups: saved?.workgroups || DEFAULT_SIDEBAR_PANES.workgroups, files: saved?.files || DEFAULT_SIDEBAR_PANES.files, sessions: saved?.sessions || DEFAULT_SIDEBAR_PANES.sessions }); }, [state]);
  const connection = state?.connection, teamProjects = connection?.connected ? connection.profile.projects : state?.settings.workspaceSnapshot?.profile.projects || [];
  const connectProject = (profile?: ConnectionProfile, targetId?: string, localProjectId?: string) => { setConnectionRecovery(false); setCreatingWithConnection(false); setConnectionTarget({ profile, projectId: targetId, localProjectId }); setNewConnection(false); setProjectSettings(undefined); setConnectOpen(true); };
  const startProjectCreate = () => { setConnectionRecovery(false); setConnectionTarget(undefined); setNewConnection(false); setCreatingWithConnection(true); setConnectOpen(true); };
  const localProjects = state.personal?.settings.workspaceSnapshot?.profile.projects.filter(p => p.id !== PERSONAL_PROJECT_ID) || [];
  const historicalProjects = teamProjects.filter(p => state.projectSync?.[p.id]?.historyOnly);
  const historicalProjectIds = new Set(historicalProjects.map(project => project.id));
  const sharedTeamProjects = teamProjects.filter(p => !state.projectSync?.[p.id]?.historyOnly);
  const historyOnly = historicalProjects.some(p => p.id === projectId);
  const projects = [personalProfile.projects[0], ...localProjects, ...teamProjects], project = projects.find(p => p.id === projectId);
  const personal = projectId === PERSONAL_PROJECT_ID || localProjects.some(p => p.id === projectId); personalSelected = personal;
  useEffect(() => { void api.call('logs.interaction', { view, projectId: project?.id }).catch(() => {}); }, [view, project?.id]);
  useEffect(() => { if (interactionTab) void api.call('logs.interaction', { view: interactionTab, projectId: project?.id }).catch(() => {}); }, [interactionTab, project?.id]);
  const projectConnected = !!state.projectConnections?.[projectId]?.connected;
  const recommendations = useRsiInbox(PROJECT_AI_RECOMMENDATIONS_ENABLED && project && project.id !== PERSONAL_PROJECT_ID && !historyOnly && !state.accountChanging ? project.id : undefined, api);
  useEffect(() => { if (historyOnly) setView(value => value === 'assignments' ? 'sessions' : value); if (interactionTab === 'sidechats' && state.sideChats?.some(value => value.id === sideChatId && value.projectId === projectId)) return; if (interactionTab === 'subsessions' && state.sessions.some(value => value.id === subsessionId && value.binding?.project.id === projectId)) return; if (!historyOnly && interactionTab === 'questions' && state.questions?.items.some(item => item.id === questionPanel && item.projectId === projectId)) return; setQuestionPanel('session'); setSubsessionId(''); setInteractionTab(''); }, [projectId, historyOnly]);
  const ownState = personal && state.personal ? state.personal : state;
  const activeSettings = ownState.settings, activeAuth = ownState.auth, activeProviders = ownState.providers, activeEgress = ownState.egress;
  const personalSessions = state.sessions.filter(session => session.purpose === 'work' && isPersonalBinding(session.binding));
  const personalGroups = state.settings.personalGroups || [];
  const movingSession = state.sessions.find(item => item.id === moving?.sessionId);
  const movingFamily = moving ? sessionMoveFamilyIds(state.sessions, moving.sessionId ? [moving.sessionId] : personalSessions.filter(item => item.personalGroupId === moving.groupId).map(item => item.id)) : new Set<string>();
  const moveProjects = (movingSession && !isPersonalBinding(movingSession.binding) ? teamProjects : [...localProjects, ...teamProjects]).filter(item => item.id !== movingSession?.binding?.project.id);
  useEffect(() => { void api.call('workspace.select', { personal, projectId }).catch((error: Error) => setNotice(uiErrorMessage(error))); }, [personal, projectId]);
  useEffect(() => { if (personalGroup && personalGroup !== '*' && !personalGroups.some(group => group.id === personalGroup)) setPersonalGroup(''); }, [JSON.stringify(personalGroups)]);
  const teamDirectoryProfile = connection?.connected ? connection.profile : state?.settings.workspaceSnapshot?.profile;
  const directoryProfile = personal ? state.personal?.settings.workspaceSnapshot?.profile || personalProfile : teamDirectoryProfile;
  const projectContextKey = directoryProfile && project ? projectDirectoryKey(directoryProfile, project.id) : '';
  const currentProjectDirectory = state && directoryProfile && project ? project.id === PERSONAL_PROJECT_ID ? '' : projectDirectory(activeSettings, directoryProfile, project.id) ?? '' : undefined;
  const supportsProjectFolders = !!project && project.id !== PERSONAL_PROJECT_ID && !!directoryProfile && !historyOnly;
  const folders = supportsProjectFolders ? projectFolders(activeSettings, directoryProfile!, project!.id) : [];
  const folderById = (id?: string) => folders.find(folder => folder.id === id);
  const activeFolder = folderSelection && folderSelection.contextKey === projectContextKey ? folderById(folderSelection.id) : undefined;
  const creationFolder = newSessionFolder && newSessionFolder.contextKey === projectContextKey ? folderById(newSessionFolder.id) : undefined;
  const editingFolder = folderDialog?.contextKey === projectContextKey ? folderById(folderDialog.id) : undefined;
  const parentFolder = folderDialog?.contextKey === projectContextKey ? folderById(editingFolder?.parentId || folderDialog.parentId) : undefined;
  const folderMoveSession = state.sessions.find(item => item.id === folderMoveId && item.binding?.project.id === project?.id);
  const chooseFolder = (folder: ProjectFolder) => {
    setFolderSelection({ contextKey: projectContextKey, id: folder.id });
    setSubsessionId(''); setInteractionTab(''); setPreview(undefined); setView('sessions');
  };
  const openNewSession = (folder?: ProjectFolder) => {
    setNewSessionFolder(folder ? { contextKey: projectContextKey, id: folder.id } : undefined);
    setNewOpen(true);
  };
  const moveDestination = (targetId: string) => {
    const local = localProjects.some(item => item.id === targetId);
    const settings = local ? state.personal?.settings : state.settings;
    const profile = local ? state.personal?.settings.workspaceSnapshot?.profile : teamDirectoryProfile;
    return settings && profile ? {
      folders: projectFolders(settings, profile, targetId),
      path: projectDirectory(settings, profile, targetId),
    } : { folders: [] };
  };
  const openProjectConnectionSettings = (id: string) => {
    const profile = localProjects.some(p => p.id === id) ? state.personal?.settings.workspaceSnapshot?.profile : teamDirectoryProfile;
    if (!profile) return;
    setProjectId(id); setProjectSettings({ id, contextKey: projectDirectoryKey(profile, id), tab: 'central' });
  };
  useEffect(() => {
    if (!state.projectLinkTarget) return;
    openProjectConnectionSettings(state.projectLinkTarget);
    void rawApi.call('project.connection.setup.dismiss');
  }, [state.projectLinkTarget]);
  const settingsProject = directoryProfile && projectSettings && projects.find(p => p.id === projectSettings.id && projectDirectoryKey(directoryProfile, p.id) === projectSettings.contextKey);
  const knownWorkspaces = connection?.connected ? connection.workspaces || [] : state?.settings.workspaceSnapshot?.workspaces || [];
  const workspaces: WorkspaceAccess[] = [...knownWorkspaces, ...sharedTeamProjects.filter(p => p.groupName && !knownWorkspaces.some(w => w.groupName === p.groupName)).filter((p, i, all) => all.findIndex(other => other.groupName === p.groupName) === i).map(p => ({ groupName: p.groupName!, groupLabel: p.groupLabel || p.groupName!, canCreateProject: false, isEmpty: false, path: p.remoteRoot, canonicalPath: p.remoteRoot }))];
  const teamAccessScope = teamAccessKey(teamDirectoryProfile, knownWorkspaces);
  const projectAdmin = !historyOnly && !!workspaces.find(w => w.groupName === project?.groupName)?.canCreateProject;
  const refreshAssignments = async () => {
    const sequence = ++assignmentSequence.current;
    if (personal || historyOnly || !project) { setAssignments([]); setAssignmentLoading(false); return; }
    setAssignmentLoading(true);
    try { await cachedTeamRead<ProjectAssignment[]>(rawApi, { action: 'assignment.list', projectId: project.id }, items => { if (sequence === assignmentSequence.current) setAssignments(items || []); }); if (sequence === assignmentSequence.current) setAssignmentError(''); }
    catch (error: any) { if (sequence === assignmentSequence.current) setAssignmentError(uiErrorMessage(error, { domain: 'central', operation: '读取项目任务' })); }
    finally { if (sequence === assignmentSequence.current) setAssignmentLoading(false); }
  };
  useEffect(() => {
    setAssignments([]); setAssignmentError(''); void refreshAssignments();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void refreshAssignments(); }, 60000);
    return () => { assignmentSequence.current++; clearInterval(timer); };
  }, [project?.id, projectAdmin, historyOnly, snapshotAccountKey(state), teamAccessScope]);
  const myPendingTasks = assignments.filter(task => task.assignee === teamDirectoryProfile?.username && !task.deletedAt && !task.purgedAt && ['assigned', 'in_progress', 'pending_review'].includes(task.status));
  const onboardingWorkspace = workspaces.find(w => w.groupName === onboarding?.groupName && connection && projectSetupIdentity(connection.profile, w.groupName!) === onboarding?.contextKey);
  useEffect(() => setOnboarding(undefined), [connection?.profile.id, connection?.profile.username, connection?.profile.host, connection?.profile.port]);
  const betaFeatures = activeSettings.betaFeatures?.[personal ? accountIdentity(personalProfile) : snapshotAccountKey(state)] || {};
  const { sessionHandoff: sessionHandoffBetaEnabled, cursorDesktopSync: cursorDesktopBetaEnabled } = betaFeatureStates(betaFeatures);
  const session = state?.sessions.find(s => s.id === sessionId), draft = state?.drafts.find(d => d.id === draftId);
  const questionPanelSession = useRef('');
  useEffect(() => {
    if (!session?.id) return;
    if (questionPanelSession.current === session.id) return;
    const previous = questionPanelSession.current;
    questionPanelSession.current = session.id;
    if (!previous || interactionTab !== 'questions') return;
    const username = connection?.profile.username || state.settings.workspaceSnapshot?.profile.username || '';
    const mine = (state.questions?.items || []).filter(q => q.projectId === session.binding?.project.id && (q.sessionId === session.id || q.recipients.some(r => r.username === username && r.sessionId === session.id)));
    const still = mine.some(q => q.id === questionPanel);
    setQuestionPanel(still ? questionPanel : mine.length === 1 ? mine[0].id : 'session');
  }, [session?.id, questionPanel, state.questions, connection?.profile.username, state.settings.workspaceSnapshot?.profile.username]);
  const autoLock = session ? questionAutoLock(state.questions, session.id) : undefined;
  useSessionCompletionRead(view === 'sessions' && !activeFolder && !state.accountChanging ? session : undefined,
    (id, completionId) => api.call('session.completion.read', { id, completionId }),
    error => setNotice(uiErrorMessage(error, { domain: 'local', operation: '保存会话已读状态' })));
  selectedSession.current = session?.id || '';
  const networkSession = state?.sessions.find(s => s.id === networkSessionId);
  const networkActiveTasks = state?.sessions.filter(s => s.networkRoute === 'management' && ['starting', 'running', 'approval'].includes(s.status)).length || 0;
  const referenceSession = state.sessions.find(s => s.id === referenceSessionId);
  const welinkSession = state.sessions.find(s => s.id === welinkSessionId && !s.closedAt);
  const referenceHashes = referenceSession ? acceptedSessionContext(referenceSession).sourceHashes : {};
  const includedSources = uniqueSources(referenceSession?.sources || []).filter(source => referenceHashes[source.id] === source.sha256);
  const workSessions = projectWorkSessions(state.sessions, project, sharedTeamProjects, personal, personalGroup, historicalProjectIds);
  const preparingCount = state?.drafts.filter(d => !d.submitted && d.generation === 'running').length || 0;
  const readyCount = state?.drafts.filter(needsPreparationConfirmation).length || 0;
  const sessionDraft = state?.drafts.find(d => d.sessionId === sessionId && !d.submitted);
  const visibleSessions = (() => {
    const candidates = workSessions.filter(value => !value.closedAt);
    const included = new Set(candidates.map(value => value.id));
    for (const value of candidates) {
      let parent = subsessionParentId(value);
      while (parent && !included.has(parent)) {
        const ancestor = workSessions.find(item => item.id === parent); if (!ancestor) break;
        included.add(parent); parent = subsessionParentId(ancestor);
      }
    }
    return workSessions.filter(value => included.has(value.id));
  })();
  const folderForSession = (value?: AgentSession) => {
    const visited = new Set<string>();
    while (value && !visited.has(value.id)) {
      if (value.projectFolderId && folderById(value.projectFolderId)) return value.projectFolderId;
      visited.add(value.id);
      value = workSessions.find(item => item.id === subsessionParentId(value!));
    }
    return undefined;
  };
  const rootSessions = folders.length ? visibleSessions.filter(item => !folderForSession(item)) : visibleSessions;
  const sessionsInFolder = (folderId: string) => visibleSessions.filter(item => folderForSession(item) === folderId);
  const sessionFolderName = projectFolderLabel(folders, folderForSession(session));
  const selectedChild = state.sessions.find(value => value.id === subsessionId && value.binding?.project.id === projectId);
  const mergeSessions = project ? workSessions.filter(s => s.binding?.project.id === project.id).sort((a, b) => a.id === sessionId ? -1 : b.id === sessionId ? 1 : 0) : [];
  const attachSessions = project ? workSessions.filter(s => s.binding?.project.id === project.id && !s.closedAt) : [];
  const waitingSessions = state?.sessions.filter(s => s.approvals.length > 0 && !s.closedAt && s.status !== 'error' && s.status !== 'starting') || [];
  const waitingQuestions = waitingSessions.filter(s => s.approvals.some(isQuestionRequest));
  const waitingPlans = waitingSessions.filter(s => s.approvals.some(isPlanRequest));
  const waitingApprovals = waitingSessions.filter(s => s.approvals.some(a => !isQuestionRequest(a) && !isPlanRequest(a)));
  useEffect(() => { if (!visibleSessions.some(s => s.id === sessionId)) setSessionId(visibleSessions.find(value => !subsessionParentId(value))?.id || visibleSessions[0]?.id || ''); }, [JSON.stringify(visibleSessions.map(s => s.id))]);
  const currentInput = localInputs.current[sessionId] || state?.inputs[sessionId] || { text: '', sourceIds: [], answers: {}, capabilities: [] };
  const selectedSources = currentInput.sourceIds;
  const inputAction = (id: string, action: string, payload: { id: string; input?: SessionInput }) => {
    const session = state.sessions.find(item => item.id === id);
    return rawApi.call((isPersonalBinding(session?.binding) ? 'personal:' : '') + action,
      { ...payload, expectedAccountKey: session?.binding ? accountIdentity(session.binding) : snapshotAccountKey(state) });
  };
  const flushInput = (id: string) => inputDrafts.flush(id, () => inputAction(id, 'session.input.flush', { id }));
  useEffect(() => () => { if (sessionId) void flushInput(sessionId).catch(() => {}); }, [sessionId]);
  const editInput = (id: string, patch: Partial<SessionInput>) => {
    const value = { ...(localInputs.current[id] || state?.inputs[id] || { text: '', sourceIds: [], answers: {} }), ...patch, ...(patch.text === '' ? { nextTurnOnly: false } : {}) };
    inputDrafts.write(id, value, () => inputAction(id, 'session.input', { id, input: value }));
  };
  const setComposer = (text: string) => editInput(sessionId, { text });
  const setSelectedSources = (sourceIds: string[]) => editInput(sessionId, { sourceIds });
  const detachPendingSource = async (source: SourceFile, weLinkGroup = false) => {
    if (!session || detachingSourceId) return;
    const id = session.id; setDetachingSourceId(source.id);
    try {
      const result = await api.call<{ sourceIds: string[] }>(weLinkGroup ? 'welink.detach' : 'session.detachPendingSource', { id, sourceId: source.id });
      const removed = new Set(result.sourceIds), current = localInputs.current[id] || state?.inputs[id];
      if (current) editInput(id, { sourceIds: current.sourceIds.filter(value => !removed.has(value)) });
      setNotice(`已从当前输入移除“${source.name}”`);
    } finally { setDetachingSourceId(''); }
  };
  const attachWeLink = async (targetId: string, selections: WeLinkPickedSource[]) => {
    const files = await rawApi.call<SourceFile[]>('welink.attach', { id: targetId, sources: selections });
    const draft = localInputs.current[targetId] || state.inputs[targetId];
    editInput(targetId, { sourceIds: [...new Set([...(draft?.sourceIds || []), ...files.map(source => source.id)])] });
    await flushInput(targetId);
    setNotice('WeLink 资料已关联，可随下一条消息发送');
  };
  const setSelectedCapabilities = (capabilities: AgentCapabilitySelection[]) => editInput(sessionId, { capabilities });
  useEffect(() => { if (!projects.some(p => p.id === projectId)) setProjectId(projects[0]?.id || ''); }, [connection?.connected, JSON.stringify(projects)]);
  useEffect(() => { setPreview(undefined); previewRequest.current++; setRemoteDir(project?.remoteRoot || ''); }, [projectId, connection?.profile.id, connection?.profile.username]);
  const loadGroups = async (interactive = false) => {
    if (groupsLoading.current) return;
    if (!connection?.connected) return;
    groupsLoading.current = true; setGroupsBusy(true);
    try { await rawApi.call('remote.manifest'); setGroupsError(''); if (interactive) { setFileRefreshVersion(version => version + 1); setNotice('项目列表已刷新'); } }
    catch (e: any) { setGroupsError(uiErrorMessage(e, { domain: 'central', operation: '读取项目列表' })); }
    finally { groupsLoading.current = false; setGroupsBusy(false); }
  };
  useEffect(() => { const timer = setInterval(() => { if (document.visibilityState === 'visible') void loadGroups(); }, 30000); return () => clearInterval(timer); }, [connection?.connected, connection?.profile.id, connection?.profile.username]);
  useEffect(() => {
    if (!connection?.connected || historyOnly) return;
    void api.call('activity.project', { projectId }).catch(e => setNotice(uiErrorMessage(e)));
  }, [projectId, historyOnly, projectConnected, connection?.connected, connection?.profile.id, connection?.profile.username]);
  useEffect(() => setGroupsError(''), [connection?.profile.id, connection?.profile.username, connection?.connected]);
  const loadFiles = async () => {
    const n = ++fileRequest.current; if (!SHOW_SIDEBAR_PROJECT_FILES || personal || historyOnly || !projectConnected || !state?.workspaceReady || !project || !remoteDir) { setEntries([]); setFileError(''); setLoadingFiles(false); return; }
    setLoadingFiles(true); setFileError('');
    try { const items = await api.call<RemoteEntry[]>('remote.list', { projectId: project.id, path: remoteDir }); if (fileRequest.current === n) setEntries(items); }
    catch (e: any) { if (fileRequest.current === n) { setFileError(uiErrorMessage(e, { domain: 'central', operation: '读取项目文件' })); setEntries([]); } }
    finally { if (fileRequest.current === n) setLoadingFiles(false); }
  };
  useEffect(() => { void loadFiles(); return () => { fileRequest.current++; }; }, [remoteDir, projectId, projectConnected, state?.workspaceReady, fileRefreshVersion]);
  useEffect(() => { if (!SHOW_SIDEBAR_PROJECT_FILES) return; const timer = setInterval(() => { if (document.visibilityState === 'visible' && projectConnected) void loadFiles(); }, 30000); return () => clearInterval(timer); }, [remoteDir, projectId, projectConnected, state?.workspaceReady]);
  const scrolling = useConversationScroll(sessionId, `${session?.approvals.length}:${session && sessionMessageCount(session)}:${session?.messages.at(-1)?.text}:${pendingMessages[sessionId]?.phase}:${pendingMessages[sessionId]?.text}`, view === 'sessions'), scroller = scrolling.ref;
  const selectSession = (s: AgentSession) => { setFolderSelection(undefined); if (s.scheduledRun?.managed) { setScheduledFocus({ id: s.scheduledRun.runId, projectId: s.binding!.project.id }); setView('scheduled'); return; } setSessionId(s.id); setSubsessionId(previous => childForSelectedParent(state.sessions, s.id, previous)); setView('sessions'); if (s.binding && projects.some(p => p.id === s.binding!.project.id)) { setProjectId(s.binding.project.id); if (isPersonalBinding(s.binding)) setPersonalGroup(s.personalGroupId || ''); } if (s.nativeLive && !['starting', 'running', 'approval'].includes(s.status)) void api.call('session.native.refresh', { id: s.id }).then(() => refresh(), () => {}); };
  useEffect(() => {
    const created = (event: Event) => {
      const detail = (event as CustomEvent<{ sourceId: string; session: AgentSession }>).detail;
      const next = detail?.session;
      if (!next?.codexSyncSourceId || next.codexSyncSourceId !== detail.sourceId || next.desktopSyncState !== 'connected' || next.desktopSyncPending) return;
      void refresh().then(() => {
        if (selectedSession.current === detail.sourceId || subsessionId === detail.sourceId) selectSession(next);
        setNotice('新同步会话已创建并连接。原对话和输入草稿保留在原会话中。');
      }).catch(() => setNotice('新同步会话已创建，请刷新会话列表查看，无需重复创建。'));
    };
    const network = (event: Event) => setNetworkSessionId((event as CustomEvent<string>).detail);
    window.addEventListener('workbench:codex-sync-created', created);
    window.addEventListener('workbench:session-network', network);
    return () => { window.removeEventListener('workbench:codex-sync-created', created); window.removeEventListener('workbench:session-network', network); };
  }, [refresh, selectSession, subsessionId]);
  const startAssignedTask = (task: ProjectAssignment) => {
    const existing = state?.sessions.find(session => session.assignment?.id === task.id && session.binding?.project.id === task.projectId && !session.closedAt);
    if (existing) { selectSession(existing); return; }
    setStartingAssignment(task); openNewSession();
  };
  const viewShared = (targetProjectId: string, targetPath: string) => { setActivityResult(undefined); setProjectId(targetProjectId); setLibraryFocus({ projectId: targetProjectId, path: targetPath }); setResultsScope('team'); setView('results'); };
  const viewActivityResult = (item: ContentUpdate) => { setProjectId(item.projectId); setLibraryFocus(undefined); setActivityResult(item); setResultsScope('team'); setView('results'); };
  const openResults = (scope: ResultScope = resultsScope) => { setActivityResult(undefined); setLibraryFocus(undefined); setConclusionFocus(undefined); setResultsScope(scope); setView('results'); };
  const unreadContentUpdates = contentUpdates.filter(item => !item.readAt);
  const unreadDynamics = unreadContentUpdates.length + (state.questions?.items.filter(q => questionUnread(q, state.questions!)).length || 0);
  const visibleUpdateToast = unreadContentUpdates.find(item => !['new', 'updated', 'merged'].includes(item.change) && !dismissedUpdateIds.includes(item.eventId) && !state?.settings.dismissedContentUpdateIds?.includes(item.eventId));
  const openSubsession = (child: AgentSession) => {
    if (!subsessionParentId(child)) { selectSession(child); return; }
    let root = child; const seen = new Set<string>();
    while (subsessionParentId(root) && !seen.has(root.id)) { seen.add(root.id); const parent = state.sessions.find(value => value.id === subsessionParentId(root)); if (!parent) break; root = parent; }
    selectSession(root); setSubsessionId(child.id); openInteraction('subsessions');
  };
  const finishSessionMove = async (result: { count: number; projectId: string; sessionId: string }) => {
    setMoving(undefined); setFolderSelection(undefined); setProjectId(result.projectId);
    const refreshed = await refresh().then(() => true, () => false);
    let root = state.sessions.find(item => item.id === result.sessionId);
    const seen = new Set<string>();
    while (root && subsessionParentId(root) && !seen.has(root.id)) {
      seen.add(root.id);
      const parent = state.sessions.find(item => item.id === subsessionParentId(root!));
      if (!parent) break;
      root = parent;
    }
    setSessionId(root?.id || result.sessionId);
    if (root && root.id !== result.sessionId) { setSubsessionId(result.sessionId); openInteraction('subsessions'); }
    setClosedHistory(undefined); setView('sessions');
    setNotice(refreshed ? `已将 ${result.count} 条会话迁入目标项目，历史和整理草稿已保留` : '会话已迁移。列表暂未刷新，请重新打开目标项目查看。');
  };
  const createSideChat = async (parent: AgentSession, selectedText = '') => {
    if (creatingSideChats.current.has(parent.id)) return;
    creatingSideChats.current.add(parent.id); setCreatingSideChat(true); openInteraction('sidechats');
    try {
      const chat = await api.call<SideChat>('sidechat.create', { parentId: parent.id, selectedText });
      await refresh(); setSideChatId(chat.id); setNotice('');
    } catch (reason: any) { setNotice(uiErrorMessage(reason)); }
    finally { creatingSideChats.current.delete(parent.id); setCreatingSideChat(creatingSideChats.current.size > 0); }
  };
  const openQueueSideChat = async (session: AgentSession, itemId: string) => {
    const chat = await api.call<SideChat>('session.queue.sideChat', { id: session.id, itemId });
    await refresh(); setSideChatId(chat.id); openInteraction('sidechats');
  };
  const createSubsession = async (parent: AgentSession) => {
    if (creatingSubsessions.current.has(parent.id)) return;
    creatingSubsessions.current.add(parent.id); setNotice('正在固定上下文并创建子会话…');
    try {
      const child = await api.call<AgentSession>('subsession.create', { parentId: parent.id, focus: parent.title.slice(0, 90) + ' · 子会话 ' + (state.sessions.filter(value => subsessionParentId(value) === parent.id).length + 1) });
      await refresh(); openSubsession(child); setNotice('子会话已创建，后续回复与父会话独立。');
    } catch (reason: any) { setNotice(uiErrorMessage(reason)); }
    finally { creatingSubsessions.current.delete(parent.id); }
  };
  const promoteSubsession = (child: AgentSession) => void run(async () => {
    const promoted = await api.call<AgentSession>('subsession.promote', { id: child.id });
    await refresh(); setSubsessionId(''); selectSession(promoted); setNotice('已升级为独立会话，保留其下级子会话。');
  });
  const quoteIntoSession = (target: AgentSession, text: string) => {
    const input = localInputs.current[target.id] || state.inputs[target.id] || { text: '', sourceIds: [], answers: {} };
    editInput(target.id, { text: input.text + (input.text ? '\n\n' : '') + quoteSessionText(text), nextTurnOnly: true });
    setNotice('已加入下一轮输入，可补充问题后发送。');
  };
  const sendInput = async (id: string, sent: SessionInput, enqueue = false, steerTurn?: string) => {
    if (submittingInputs.current.has(id)) return;
    submittingInputs.current.add(id);
    setSendingIds(ids => [...ids, id]);
    setPendingMessages(messages => ({ ...messages, [id]: { text: sent.text, beforeMessageCount: state?.sessions.find(session => session.id === id)?.messageCount ?? state?.sessions.find(session => session.id === id)?.messages.length ?? 0, phase: steerTurn ? 'steering' : enqueue ? 'queueing' : 'submitting' } }));
    setFailedInputs(current => { if (current[id]?.input.text !== sent.text) return current; const next = { ...current }; delete next[id]; return next; });
    scrolling.latest();
    let submissionAttempted = false;
    try {
      await flushInput(id);
      submissionAttempted = true;
      const accepted = await submitOptimisticInput(api, id, sent, () => localInputs.current[id] || state?.inputs[id] || sent, input => editInput(id, input), enqueue, steerTurn);
      if (!accepted) throw new Error('消息未能送达，请检查后重试');
      return accepted;
    } catch (error) {
      const failure = userFailure(error, { domain: 'cli', operation: enqueue ? '加入待发送队列' : steerTurn ? '提交本轮补充' : '提交消息' });
      if (failure.outcome === 'accepted') {
        const current = localInputs.current[id] || state?.inputs[id];
        if (current && JSON.stringify(current) === JSON.stringify(sent)) editInput(id, { text: '', sourceIds: [], answers: {} });
        setNotice(failure.message); return true;
      }
      const uncertain = submissionMayHaveArrived(failure, submissionAttempted);
      setFailedInputs(current => ({ ...current, [id]: { input: structuredClone(sent), error: failure.message, uncertain } })); return false;
    }
    finally { submittingInputs.current.delete(id); setSendingIds(ids => ids.filter(x => x !== id)); setPendingMessages(messages => { const next = { ...messages }; delete next[id]; return next; }); }
  };
  const lockQueueDraft = (id: string, lock: boolean) => {
    if (lock) {
      if (submittingInputs.current.has(id)) return false;
      swappingQueueDrafts.current.add(id); submittingInputs.current.add(id); setSendingIds(ids => [...ids, id]);
    } else {
      swappingQueueDrafts.current.delete(id); submittingInputs.current.delete(id); setSendingIds(ids => ids.filter(value => value !== id));
    }
    return true;
  };
  const finishQueueEdit = async (id: string, draft: SessionInput, cancel: boolean) => {
    if (!draft.editingQueueItemId || !lockQueueDraft(id, true)) return;
    try { await flushInput(id); await queueDraftAction(api, id, draft.editingQueueItemId, draft, cancel ? 'cancelEdit' : 'saveEdit', input => editInput(id, input)); await refresh(); }
    catch (error: any) { setNotice(uiErrorMessage(error)); }
    finally { lockQueueDraft(id, false); }
  };
  const compactingInputs = useRef(new Set<string>());
  const compactInput = async (id: string, command: string) => {
    if (compactingInputs.current.has(id) || submittingInputs.current.has(id)) return;
    compactingInputs.current.add(id);
    try {
      if (!await run(() => api.call<boolean>('session.compact', { id }))) return;
      const current = localInputs.current[id] || state.inputs[id];
      if (current?.text === command && !current.editingQueueItemId) editInput(id, { text: '' });
      setNotice('Codex 上下文压缩已完成。');
    } finally { compactingInputs.current.delete(id); }
  };
  const send = async (invert = false) => {
    const currentInput = localInputs.current[sessionId] || state.inputs[sessionId] || { text: '', sourceIds: [], answers: {} };
    const composer = currentInput.text;
    if (detachingSourceId || !session || session.closedAt || !composer.trim() || submittingInputs.current.has(session.id) || matchingInputs.current.has(session.id)) return;
    if (currentInput.editingQueueItemId) { await finishQueueEdit(session.id, currentInput, false); return; }
    if (session.provider === 'codex' && !session.codexRemote && isCompactCommand(composer)) { await compactInput(session.id, composer); return; }
    const turnId = state?.activeTurns?.[session.id], mode = followUpAction(session, turnId, currentInput, activeSettings.followUpMode, invert);
    if (mode === 'wait') return;
    if (mode === 'queue' || mode === 'steer') { await sendInput(session.id, { ...currentInput }, true, mode === 'steer' ? turnId : undefined); return; }
    if (activityPanel.current?.beforeSend()) return;
    const sent = { ...currentInput };
    if (!session.cursorNative && !sessionMessageCount(session) && session.binding) {
      matchingInputs.current.add(session.id);
      setPendingMessages(messages => ({ ...messages, [session.id]: { text: sent.text, beforeMessageCount: sessionMessageCount(session), phase: 'matching' } }));
      try {
        const candidates = await run(() => api.call<ConclusionMatch[]>('conclusion.match', { projectId: session.binding!.project.id, query: sent.text }));
        const matches = candidates?.filter(match => !attachedConclusion(session, match.conclusion.id, match.conclusion.version));
        if (matches?.length) { setPendingMessages(messages => { const next = { ...messages }; delete next[session.id]; return next; }); setConclusionMatch({ sessionId: session.id, text: sent.text, sourceIds: sent.sourceIds, capabilities: sent.capabilities || [], matches }); return; }
      } finally { matchingInputs.current.delete(session.id); }
    }
    await sendInput(session.id, sent);
  };
  const placeQuestion = (sessionId: string, text: string) => {
    const target = state?.sessions.find(item => item.id === sessionId);
    if (!target || target.closedAt) throw new Error('这条会话已关闭，无法填入回复');
    const input = localInputs.current[sessionId] || state?.inputs[sessionId] || { text: '', sourceIds: [], answers: {} };
    // Keep unsent edits and selections; never send or steer the running turn.
    if (!input.text.includes(text)) editInput(sessionId, { text: input.text + (input.text ? '\n\n' : '') + text, nextTurnOnly: true });
    openSubsession(target);
    setNotice('回复已填入对话框，确认后发送。');
  };
  const openFile = async (item: RemoteEntry) => {
    if (item.kind === 'directory') { setRemoteDir(item.path); return; }
    if (item.kind === 'link') { setNotice('第一版不直接打开符号链接，请管理员提供实际目录或文件入口'); return; }
    const n = ++previewRequest.current; const selectedProject = projectId;
    const result = await run(() => api.call<FilePreview>('remote.preview', { projectId: selectedProject, path: item.path }));
    if (result && n === previewRequest.current) { setPreview(result); setPreviewOrigin(selectedProject); }
  };
  // Typing changes the composer, not the conversation. Keep the transcript's
  // callback stable until its session snapshot changes, while actions use the
  // latest workspace state when invoked.
  const transcriptActions = useRef({ quote: quoteIntoSession, sideChat: createSideChat });
  transcriptActions.current.quote = quoteIntoSession;
  transcriptActions.current.sideChat = createSideChat;
  const editableMessageId = session && !autoLock ? editableTurnMessage(session)?.id : undefined;
  const parentHistory = React.useMemo(() => sessionTranscriptPages(api, session), [session?.id, session?.fork, session?.messageCount, session?.messages.length]);
  const renderTranscriptMessage = React.useMemo(() => session ? (m: Message, inherited = false) => <ConversationMessage key={m.id} message={m} provider={session.provider} editLast={!inherited && editableMessageId === m.id ? async text => { if (!await api.call('session.editLast', { id: session.id, messageId: m.id, text })) throw Error('未能确认发送，请核对会话记录'); await refresh(); } : undefined} quote={!session.closedAt ? text => transcriptActions.current.quote(session, text) : undefined} sideChat={!session.closedAt && session.provider === 'codex' ? text => void transcriptActions.current.sideChat(session, text) : undefined} text={m.role === 'system' && parseGuardNetworkProblem(m.text) ? guardNetworkMessage(parseGuardNetworkProblem(m.text)!) : sessionMessageText(session, m)} sessionId={session.id} openFile={path => setSessionFiles({ id: session.id, path })} pendingLabel={m.role === 'user' && m.context?.questionRunId && m.context.accepted === false ? session.error || (session.codexRemote ? '已放入对话，正在连接远程 Codex…' : '已放入对话，正在连接本地 CLI…') : undefined}>{m.kind === 'plan' || m.kind === 'planSteps' ? <PlanMessage session={session} message={m} render={text => <Markdown text={text} sessionId={session.id} openFile={path => setSessionFiles({ id: session.id, path })} conversation/>}/> : undefined}</ConversationMessage> : (_m: Message) => null, [session, editableMessageId]);
  if (!state) return <div className="boot"><Layers size={34}/><p>正在启动团队工作台…</p></div>;
  const sessionScopeLabel = projectId === PERSONAL_PROJECT_ID ? personalGroup === '*' ? '未分项目' : personalGroups.find(group => group.id === personalGroup)?.name || '未分组' : project?.name;
  const organizeSession = (value: AgentSession) => setOrganizing(value);
  const activeOrganizedSession = organizing && (state.sessions.find(item => item.id === organizing.id) || organizing);
  const canMoveFolder = (value: AgentSession) => supportsProjectFolders && value.binding?.project.id === projectId && canUseProjectFolder(value) && (folders.length > 0 || !!value.projectFolderId);
  const renderSessionTree = (sessions: AgentSession[]) => <SessionTree manage={organizeSession} closeSession={requestSessionClose}
    rename={async (id, title) => { await api.call('session.rename', { id, title }); await refresh(); }}
    sessions={sessions} selectedId={activeFolder ? '' : sessionId} childId={subsessionId}
    open={value => subsessionParentId(value) ? openSubsession(value) : selectSession(value)}
    create={value => void createSubsession(value)} promote={promoteSubsession}
    organize={value => <button className="icon" aria-label={'管理会话归属：' + value.title} title="管理会话归属" onClick={() => organizeSession(value)}><FolderInput size={14}/></button>}/>;
  const projectSessionPanel = <div className="project-session-panel">
    <div className="session-heading">
      <h3>会话</h3><span className="session-project-caption" title={sessionScopeLabel}>{sessionScopeLabel}</span>
      <div className="row">
        <button className="icon" title="接入 Codex 会话" aria-label="接入 Codex 会话" disabled={!project} onClick={() => setNativeProvider('codex')}><span className="provider-icon codex">G</span></button>
        <button className="icon" title="接入 Cursor 会话" aria-label="接入 Cursor 会话" disabled={!project} onClick={() => setNativeProvider('cursor')}><span className="provider-icon cursor">C</span></button>
        {supportsProjectFolders && <button className="icon" title="新建文件夹" aria-label="新建文件夹" onClick={() => setFolderDialog({ contextKey: projectContextKey })}><FolderPlus size={16}/></button>}
        <button className="icon" title="新建会话" disabled={!project || currentProjectDirectory === undefined} onClick={() => openNewSession()}><Plus size={18}/></button>
      </div>
    </div>
    <div className="session-list" id="sidebar-session-list" ref={sessionList}>
      {folders.length > 0 && <ProjectFolderTree key={projectContextKey} folders={folders} selectedId={activeFolder?.id}
        focusedId={activeFolder?.id || folderForSession(selectedChild || session)} choose={chooseFolder} sessions={id => renderSessionTree(sessionsInFolder(id))}/>}
      {renderSessionTree(rootSessions)}
      {!visibleSessions.length && !folders.length && <p className="muted small pad">没有打开的会话。</p>}
    </div>
    <button className="closed-toggle text-button" aria-label={`已关闭会话（${workSessions.filter(s => s.closedAt).length}）`} aria-haspopup="dialog" onClick={() => setClosedHistory({})}>已关闭会话<span className="muted">（{workSessions.filter(s => s.closedAt).length}）</span></button>
    {personal && <button className="text-button personal-results-link" onClick={() => openResults('personal')}>个人成果库</button>}
  </div>;
  return <div className="app">
    <nav className="rail">
      <div className="brand-mark" data-tooltip="团队工作台"><Layers size={25}/></div>
      <button className={'rail-feature ' + (view === 'assignments' ? 'active' : '')} title={projectAdmin ? '项目任务' : '我的任务'} aria-label={projectAdmin ? '项目任务' : '我的任务'} disabled={personal || !project} onClick={() => { setView('assignments'); void refreshAssignments(); }}><ClipboardList size={22}/><span>任务</span>{myPendingTasks.length > 0 && <b>{Math.min(myPendingTasks.length, 99)}</b>}</button>
      <button className={'rail-feature ' + (view === 'updates' ? 'active' : '')} title="团队动态" data-tooltip="团队动态" aria-label="团队动态" onClick={() => setView('updates')}><BellRing size={22}/><span>动态</span>{unreadDynamics > 0 && <b aria-label={`${unreadDynamics} 条待处理团队动态`}>{Math.min(unreadDynamics, 99)}</b>}</button>
      <button className={'rail-feature ' + (view === 'sessions' ? 'active' : '')} title="工作会话" data-tooltip="工作会话" aria-label="工作会话" onClick={() => setView('sessions')}><MessageSquare size={22}/><span>工作会话</span></button>
      <button type="button" className={'rail-feature ' + (view === 'toolbox' ? 'active' : '')} title="工具箱" data-tooltip="工具箱" aria-label="工具箱" aria-current={view === 'toolbox' ? 'page' : undefined} onClick={() => { setView('toolbox'); setToolboxVisit(visit => visit + 1); }}><BriefcaseBusiness size={22}/><span>工具箱</span></button>
      <button className={'rail-feature ' + (view === 'results' ? 'active' : '')} title="项目成果库" data-tooltip="项目成果库" aria-label="项目成果库" disabled={!project} onClick={() => openResults(resultsScope)}><FileText size={22}/><span>项目成果库</span></button>
      <button className={'rail-feature ' + (view === 'scheduled' ? 'active' : '')} title="定时任务" aria-label="定时任务" onClick={() => { setScheduledFocus(undefined); setView('scheduled'); }}><Clock3 size={22}/><span>定时任务</span></button>
      <div className="rail-more" ref={moreRoot}><button type="button" className={'rail-feature ' + (['drafts', 'transfers', 'directions'].includes(view) ? 'active' : '')} aria-label="更多功能" aria-expanded={moreOpen} aria-haspopup="menu" onClick={() => setMoreOpen(value => !value)}><Ellipsis size={23}/><span>更多</span>{(preparingCount > 0 || readyCount > 0) && <span className="preparation-nav-badge" aria-label="成果提醒">{preparingCount ? '整理中' : '待确认'}</span>}</button>{moreOpen && <div className="rail-more-menu" role="menu" onClick={event => { if ((event.target as HTMLElement).closest('button')) setMoreOpen(false); }}>
        <div className="rail-more-menu-heading">更多功能</div>
        <button role="menuitem" aria-label="日志与分析" onClick={() => setLogsOpen(true)}><span className="rail-more-icon" aria-hidden="true"><ScrollText size={18}/></span><span className="rail-more-copy"><span className="rail-more-title">日志与分析</span><small>收集故障诊断与工作流记录</small></span></button>
        <button role="menuitem" className={view === 'drafts' ? 'active' : ''} aria-label="打开成果整理" onClick={() => { setDraftId(''); setDraftReturnToList(false); setView('drafts'); }}><span className="rail-more-icon"><FileArchive size={18}/></span><span className="rail-more-copy"><span className="rail-more-title">成果整理{(preparingCount > 0 || readyCount > 0) && <span className="rail-more-status">{preparingCount ? '整理中' : '待确认'}</span>}</span><small>查看整理进度与待确认成果</small></span></button>
        <button role="menuitem" aria-label="传输记录" className={view === 'transfers' ? 'active' : ''} onClick={() => setView('transfers')}><span className="rail-more-icon"><ArrowUpDown size={18}/></span><span className="rail-more-copy"><span className="rail-more-title">传输记录</span><small>查看上传、下载与处理进度</small></span></button>
        <button role="menuitem" aria-label="成员名片" className={view === 'directions' ? 'active' : ''} onClick={() => setView('directions')}><span className="rail-more-icon"><Compass size={18}/></span><span className="rail-more-copy"><span className="rail-more-title">成员名片</span><small>查看成员方向与协作信息</small></span></button>
      </div>}</div>
      <div className="rail-spacer"/>
      <button className="rail-feature" title="修改密码" aria-label="修改密码" disabled={!connection?.connected} onClick={() => setPasswordOpen(true)}><ShieldCheck size={22}/><span>改密码</span></button>
      <button className="rail-feature" title="agent管理" data-tooltip="agent管理" aria-label="agent管理" onClick={() => setSettingsOpen(true)}><Bot size={22}/><span>agent管理</span></button>
      <span className="avatar" title="当前账号" data-tooltip="当前账号">我</span>
    </nav>
    <div className="shell"><header className="topbar"><div><strong>团队工作台 <span className="version" aria-label="客户端版本">用户版 · v{clientVersion}</span></strong></div><div className="topbar-actions"><CentralNodeMenu connection={connection} busy={!!state.accountChanging} loginRequest={centralLoginRequest} renderLogin={({ fresh, close, setBusy }) => <ConnectModal inline nodeOnly fresh={fresh} settings={state.settings} connection={connection} connections={state.reusableConnections || []} close={close} run={run} onBusyChange={setBusy} onConnected={(_selected, message) => { close(); setGroupsError(''); setNotice(message || '中央节点连接已就绪，可在左侧查看项目'); void refresh(); }}/>} /><button className="beta-entry" aria-label="Beta 功能" onClick={() => setBetaOpen(true)}><Sparkles size={14}/>Beta 功能{(sessionHandoffBetaEnabled || cursorDesktopBetaEnabled) && <span className="beta-entry-dot" aria-label="有功能已开启"/>}</button><button className="primary compact" onClick={startProjectCreate}><Plus size={14}/>创建项目</button></div></header>
    <div className={'body' + (view === 'toolbox' ? ' toolbox-view' : '')}><aside className="sidebar sidebar-separated"><div className="sidebar-project-pane" id="sidebar-project-pane"><div className="sidebar-head"><h3>项目</h3><div className="row"><ProjectRefreshButton connected={!!connection?.connected} busy={groupsBusy || !!state.accountChanging} refresh={() => void loadGroups(true)}/></div></div>
      {groupsError && <CentralConnectionError message={groupsError} reconnect={() => setCentralLoginRequest(value => value + 1)}/>}

      <div className="workgroup-list" id="sidebar-workgroup-list" aria-label="项目列表" ref={workgroupList} style={{ height: sidebarPanes.workgroups }}><PersonalSection groups={personalGroups} sessions={personalSessions.filter(item => item.binding?.project.id === PERSONAL_PROJECT_ID)} active={projectId === PERSONAL_PROJECT_ID} selected={personalGroup} select={groupId => { setProjectId(PERSONAL_PROJECT_ID); setPersonalGroup(groupId); setView('sessions'); }} move={setMoving} call={api.call} changed={refresh}/>
        {[...localProjects, ...sharedTeamProjects].map(p => <section className="workgroup project-card" key={p.id}><SidebarProjectItem project={p} role={workspaces.find(w => w.groupName === p.groupName)?.role} connection={<ProjectConnectionEntry local={localProjects.some(local => local.id === p.id)} connected={!!state.projectConnections?.[p.id]?.connected} state={state.projectConnections?.[p.id]} open={() => openProjectConnectionSettings(p.id)}/>} conflict={!!state.projectSync?.[p.id]?.conflict} selected={p.id === projectId} select={() => { setFolderSelection(undefined); setProjectId(p.id); }} settings={() => { setProjectId(p.id); const profile = localProjects.some(local => local.id === p.id) ? state.personal!.settings.workspaceSnapshot!.profile : teamDirectoryProfile!; setProjectSettings({ id: p.id, contextKey: projectDirectoryKey(profile, p.id) }); }} call={localProjects.some(local => local.id === p.id) ? api.call : rawApi.call} pending={p.id === projectId ? pendingRecommendations(recommendations.inbox) : 0} recommendations={() => openInteraction('recommendations')}/></section>)}
        {workspaces.filter(w => !sharedTeamProjects.some(p => p.groupName === w.groupName)).map(w => <section className="workgroup project-card" key={w.groupName}><div className="workgroup-title"><b>{w.groupLabel || w.groupName}</b><span className="spacer"/><button className="icon" aria-label={'项目成员：' + (w.groupLabel || w.groupName)} disabled={!connection?.connected} onClick={() => setEmptyProjectMembers(w.groupName)}><Users size={14}/></button></div>{w.accessError ? <p className="inline-error">{w.accessError}</p> : <><p className="muted small">项目资料待完善</p>{!connection?.connected && <button className="text-button" onClick={() => connectProject(teamDirectoryProfile)}>连接中央节点</button>}{w.canCreateProject && connection?.connected && <button className="text-button" onClick={() => setOnboarding({ groupName: w.groupName!, contextKey: projectSetupIdentity(connection.profile, w.groupName!) })}>完善项目资料</button>}</>}</section>)}
        <LocalHistoryProjects projects={historicalProjects} selectedId={projectId} select={id => { setProjectId(id); setView('sessions'); }} settings={id => { setProjectId(id); setProjectSettings({ id, contextKey: projectDirectoryKey(teamDirectoryProfile!, id) }); }} call={rawApi.call}/>
      </div>
      {!personal && !historyOnly && SHOW_SIDEBAR_PROJECT_FILES && (project ? <><div className="path-row"><button className="icon" title="上一级" disabled={remoteDir === project.remoteRoot} onClick={() => setRemoteDir(remoteDir.slice(0, remoteDir.lastIndexOf('/')) || project.remoteRoot)}><ArrowLeft size={14}/></button><span title={remoteDir}>{remoteDir.replace(project.remoteRoot, '') || '/'}</span><button className="icon" title="上传文件到当前目录" onClick={() => void run(async () => { const count = await api.call<number>('remote.upload', { projectId, folder: remoteDir }); if (count > 0) { setNotice('文件已加入上传队列'); setView('transfers'); } })}><Upload size={15}/></button></div><label className="search"><Search size={14}/><input placeholder="筛选当前目录" value={search} onChange={e => setSearch(e.target.value)}/></label><div className="file-list" id="sidebar-file-list" ref={fileList} style={{ height: sidebarPanes.files }}>{fileError && <CentralConnectionError message={fileError} reconnect={openCentralPanel}/> }{!loadingFiles && !entries.length && !fileError && <div className="muted small pad">此目录还没有文件</div>}{entries.filter(f => f.name.toLowerCase().includes(search.toLowerCase())).map(f => <button key={f.path} className={'file-row ' + (preview?.path === f.path ? 'selected' : '')} onClick={() => void openFile(f)} title={f.path}>{f.kind === 'directory' ? <Folder size={17}/> : <FileText size={17}/>}<span>{f.name}</span>{f.kind === 'directory' ? <ChevronRight size={13}/> : <small>{bytes(f.size)}</small>}</button>)}</div><SidebarSplitter label="调整项目文件高度" controls="sidebar-file-list" value={sidebarPanes.files} fallback={DEFAULT_SIDEBAR_PANES.files} resize={(height, persist) => resizeSidebarPane('files', height, persist)} begin={event => beginSidebarResize('files', event)}/></> : <div className="remote-empty"><Server size={29}/><p>{connection?.connected ? groupsError ? '项目列表读取失败' : workspaces.length ? '选择项目' : '还没有加入项目' : '连接后显示项目'}</p>{connection?.connected && !groupsError && !workspaces.length && <span>请联系项目创建者添加此账号。<br/>加入后点击上方刷新即可。</span>}{connection?.connected && !teamProjects.length && <button className="primary" onClick={startProjectCreate}>创建项目</button>}{!connection?.connected && <button className="text-button central-connection-link" onClick={openCentralPanel}>查看连接</button>}</div>)}
      </div>
      <SidebarSplitter label="调整项目列表高度" controls="sidebar-workgroup-list" value={sidebarPanes.workgroups} fallback={DEFAULT_SIDEBAR_PANES.workgroups} resize={(height, persist) => resizeSidebarPane('workgroups', height, persist)} begin={event => beginSidebarResize('workgroups', event)}/>
      {projectSessionPanel}
    </aside>
    <main className="main-content">
    {view === 'toolbox' && <Toolbox api={api} visit={toolboxVisit} sessions={state.sessions} selectedSessionId={session?.id} onOpenSession={value => subsessionParentId(value) ? openSubsession(value) : selectSession(value)}/>}
    {historyOnly && view !== 'toolbox' && <LocalHistoryNotice/>}

    {view === 'sessions' && project && myPendingTasks.length > 0 && <div className="callout assignment-welcome"><ClipboardList size={20}/><div><b>你有 {myPendingTasks.length} 项待办任务</b><small>{myPendingTasks[0].title} · 查看任务要求、工作进展与验收状态。</small></div><button className="primary compact" onClick={() => setView('assignments')}>查看我的任务</button></div>}
    {view === 'assignments' && !personal && project && <AssignmentsPanel key={project.id + ':' + snapshotAccountKey(state) + teamAccessScope} project={project} admin={projectAdmin} username={teamDirectoryProfile?.username || ''} items={assignments} loading={assignmentLoading} loadError={assignmentError} refresh={refreshAssignments} start={startAssignedTask} sessions={mergeSessions} aliases={state.settings.contentAliases || {}}/>}
    {view === 'updates' && !projectConnected && <div className="central-offline-note">连接后更新团队动态<button className="text-button central-connection-link" onClick={openCentralPanel}>查看连接</button></div>}
    {view === 'updates' && <QuestionFeed inbox={state.questions} projects={projects} open={id => { const question = state.questions?.items.find(item => item.id === id); if (question && question.projectId !== projectId) { setProjectId(question.projectId); } setQuestionPanel(id); openInteraction('questions'); }}/>}
    {view === 'updates' && <ContentUpdatesPanel updates={contentUpdates} aliases={state.settings.contentAliases || {}} view={viewActivityResult}
      filters={updateFilters} filtersChanged={setUpdateFilters}
      changed={async () => { setContentUpdates(await api.call<ContentUpdate[]>('content.updates')); await refresh(); }}/>}
    {view === 'directions' && <DirectionsBoard key={snapshotAccountKey(state) + teamAccessScope} username={teamDirectoryProfile?.username || ''} connected={!!connection?.connected} connect={openCentralPanel}/>}
    {view === 'results' && project && <ProjectResults projectName={project.name} scope={personal || historyOnly ? 'personal' : resultsScope} changeScope={scope => { if ((personal || historyOnly) && scope === 'team') { setNotice(historyOnly ? '恢复原项目访问后，才能查看团队成果。' : '先将会话迁移到团队项目，再查看对应团队成果'); return; } openResults(scope); }}>
    {(personal || historyOnly || resultsScope === 'personal') && <ConclusionLibrary username={teamDirectoryProfile?.username || ''} projects={projects} embedded refreshToken={[state.accountSync?.syncedAt || '', ...(state.publishingConclusions || []), ...state.transfers.filter(task => task.binding.project.id === project.id).map(task => `${task.id}:${task.status}`)].join('|')} key={project.id} project={project} sessions={mergeSessions} notice={setNotice}
      mergeStarted={next => { setDraftReturnToList(false); setDraftId(next.id); setView('drafts'); void refresh(); }}
      focusId={conclusionFocus?.projectId === project.id ? conclusionFocus.id : undefined} focusHandled={() => setConclusionFocus(undefined)}/>}
    {!personal && !historyOnly && resultsScope === 'team' && <SharedContentLibrary embedded key={snapshotAccountKey(state) + teamAccessScope + ':' + project.id + ':' + (activityResult?.projectId === project.id ? activityResult.eventId : 'all')} project={project} username={teamDirectoryProfile?.username || ''} admin={projectAdmin} aliases={state.settings.contentAliases || {}} aliasSaved={refresh} notice={setNotice} mergeSessions={mergeSessions}
      activity={activityResult?.projectId === project.id ? contentUpdates.find(item => item.eventId === activityResult.eventId) || activityResult : undefined}
      activityChanged={async () => { setContentUpdates(await api.call<ContentUpdate[]>('content.updates')); await refresh(); }}
      resultId={activityResult?.projectId === project.id ? activityResult.id : undefined} returnToUpdates={() => { setActivityResult(undefined); setView('updates'); }}
      mergeStarted={next => { setDraftReturnToList(false); setDraftId(next.id); setView('drafts'); void refresh(); }} focusPath={libraryFocus?.projectId === project.id ? libraryFocus.path : undefined} focusHandled={() => setLibraryFocus(undefined)} attachSessions={attachSessions}
      attach={async (item, sessionIds) => {
        const names: string[] = [];
        for (const targetId of sessionIds) {
          const target = state.sessions.find(value => value.id === targetId); if (!target) continue;
          const source = await api.call<SourceFile>('session.attachContent', { id: targetId, contentId: item.id, expectedRevision: item.revision });
          const input = localInputs.current[targetId] || state.inputs[targetId] || { text: '', sourceIds: [], answers: {} };
          editInput(targetId, { sourceIds: [...new Set([...input.sourceIds, source.id])] }); names.push(target.title);
        }
        setContentUpdates(await api.call<ContentUpdate[]>('content.updates'));
        const displayTitle = state.settings.contentAliases?.[contentAliasKey(project.id, item.id)] || titleSubject(item.title) || item.title;
        setNotice(`已将“${displayTitle}”加入会话：${names.join('、')}；同时保存到“个人成果库”`);
      }}
    />}
    </ProjectResults>}

    {waitingQuestions.length > 0 && <div className="pending-approvals pending-questions" role="status" aria-label="待回答提醒"><MessageSquare size={17}/><b>{waitingQuestions.reduce((n, s) => n + s.approvals.filter(isQuestionRequest).reduce((total, request) => total + (request.questions?.length || 1), 0), 0)} 个问题需要你回答</b>{waitingQuestions.map(s => <button className="secondary compact" key={s.id} onClick={() => { if (s.purpose === 'prepare') { const d = state.drafts.find(d => d.prepareSessionId === s.id); if (d) { setDraftReturnToList(false); setDraftId(d.id); setView('drafts'); } } else selectSession(s); }}>{s.purpose === 'prepare' ? '成果整理' : s.title} · 查看问题</button>)}</div>}
    {waitingPlans.length > 0 && <div className="pending-approvals" role="status" aria-label="待确认计划"><FileText size={17}/><b>{waitingPlans.length} 个会话的计划等待确认</b>{waitingPlans.map(s => <button className="secondary compact" key={s.id} onClick={() => selectSession(s)}>{s.title} · 查看计划</button>)}</div>}
    {waitingApprovals.length > 0 && <div className="pending-approvals" role="status" aria-label="待授权提醒"><ShieldCheck size={17}/><b>{waitingApprovals.reduce((n, s) => n + s.approvals.filter(a => !isQuestionRequest(a) && !isPlanRequest(a)).length, 0)} 项操作等待你的授权</b>{waitingApprovals.map(s => <button className="secondary compact" key={s.id} onClick={() => { if (s.purpose === 'prepare') { const d = state.drafts.find(d => d.prepareSessionId === s.id); if (d) { setDraftReturnToList(false); setDraftId(d.id); setView('drafts'); } } else selectSession(s); }}>{s.purpose === 'prepare' ? '成果整理' : s.title} · 查看授权</button>)}</div>}
    {view === 'sessions' && (activeFolder && project ? <ProjectFolderPane projectName={project.name} folder={activeFolder} folders={folders} projectPath={currentProjectDirectory}
      sessions={renderSessionTree(sessionsInFolder(activeFolder.id))} sessionCount={sessionsInFolder(activeFolder.id).length}
      choose={chooseFolder} root={() => setFolderSelection(undefined)} edit={() => setFolderDialog({ contextKey: projectContextKey, id: activeFolder.id })}
      createChild={() => setFolderDialog({ contextKey: projectContextKey, parentId: activeFolder.id })} createSession={() => openNewSession(activeFolder)}/>
    : session ? <><div className="session-toolbar"><div><div role="heading" aria-level={2}><SessionName key={session.id} title={session.title} save={async title => { await api.call('session.rename', { id: session.id, title }); await refresh(); }}/></div><span className="session-metadata" title={session.codexRemote?.cwd || session.cwd}>{providerLabel(session.provider)} <span className="separator">/</span> {session.binding?.project.name || '本地会话'}{sessionFolderName && <> <span className="separator">/</span> {sessionFolderName}</>} <span className="separator">/</span> {session.closedAt ? '已关闭' : session.stoppedAt && ['starting', 'running', 'approval'].includes(session.status) ? '正在停止' : session.status === 'idle' && session.stoppedAt ? '已停止' : session.status === 'approval' && session.approvals.some(isQuestionRequest) ? '等待回答' : session.status === 'approval' && session.approvals.some(isPlanRequest) ? '等待确认计划' : session.cliConnection?.state === 'reconnecting' ? '重连中' : session.cliConnection?.state === 'failed' ? cliConnectionLabel(session.cliConnection) : statusLabels[session.status]}<NativeDesktopStatus session={session} detailsOnly/><SessionDirectoryStatus session={session}/></span></div>
        <div className="row session-toolbar-actions">
          <button className="secondary compact" disabled={historyOnly || isPersonalBinding(session.binding)} title={historyOnly ? '恢复原项目访问后才能向团队寻求帮助' : isPersonalBinding(session.binding) ? '迁入团队项目后可向团队寻求帮助' : '向项目成员寻求帮助'} onClick={() => { setQuestionPanel('session'); openInteraction('questions'); }}><Handshake size={14}/>寻求帮助</button>
          <button aria-label="整理成果" className="primary compact" disabled={!!session.cursorNative || session.purpose === 'prepare' || busy} title={session.cursorNative ? '此 Beta 暂不支持成果整理' : undefined} onClick={() => { if (sessionDraft) { setDraftReturnToList(false); setDraftId(sessionDraft.id); setView('drafts'); } else setPreparingSession(session); }}><Sparkles size={14}/>整理成果{sessionDraft && <span className="session-draft-status">{draftStatus(sessionDraft, state.transfers.find(t => t.id === sessionDraft.submitted))}</span>}</button>
          <SessionMoreMenu key={'more-' + session.id}>
            <div className="session-menu-group">
              <button type="button" onClick={() => setSessionFiles({ id: session.id })}><FolderOpen size={14}/>会话文件</button>
              {canMoveFolder(session) && <button type="button" onClick={() => setFolderMoveId(session.id)}><FolderInput size={14}/>移动到项目文件夹</button>}
              <button type="button" onClick={() => setReferenceSessionId(session.id)}><FileText size={14}/>AI 参考内容</button>
              {!historyOnly && !session.closedAt && !session.codexRemote && session.purpose === 'work' && <button type="button" onClick={event => {
                event.currentTarget.closest('details')?.querySelector('summary')?.focus();
                setWelinkSessionId(session.id);
              }}><MessageSquare size={14}/>关联 WeLink 资料</button>}
              <button type="button" onClick={() => void run(async () => setHistory({ id: session.id, text: await api.call<string>('session.history', { id: session.id }) }))}><Upload size={14}/>{isPersonalBinding(session.binding) ? '会话记录' : '轨迹上传'}</button>
            </div>
            {session.provider !== 'claude' && <div className="session-menu-group">
              <NativeDesktopControls session={session} run={run} showStatus={false}/>
              {session.provider === 'cursor' && !session.cursorNative && !session.closedAt && <button type="button" onClick={() => setToolsSessionId(session.id)}>Cursor 自定义</button>}
            </div>}
            <div className="session-menu-group">
              {session.closedAt ? <><button type="button" onClick={() => void run(async () => { await api.call('session.reopen', { id: session.id }); setClosedHistory(undefined); })}>重新打开会话</button><button type="button" className="danger" onClick={() => setDeletingSession(session)}>删除会话</button></> : <button type="button" onClick={() => requestSessionClose(session)}><X size={14}/>关闭会话</button>}
            </div>
          </SessionMoreMenu>
        </div>
      </div>
      <CliConnectionNotice value={session.cursorNative || session.failure?.networkProblem || parseGuardNetworkProblem(session.error || '') ? undefined : session.cliConnection} provider={session.provider} configure={() => setNetworkSessionId(session.id)}/><div className="messages" data-transcript-scroll tabIndex={0} ref={scroller} onScroll={scrolling.onScroll}>{!sessionMessageCount(session) && !pendingMessages[session.id] && <div className="session-welcome"><div className="welcome-symbol"><MessageSquare size={26}/></div><h2>开始这次工作</h2><code>{session.codexRemote?.cwd || session.cwd}</code></div>}<SelectionActions sessionId={session.id} add={!session.closedAt ? text => quoteIntoSession(session, text) : undefined} sideChat={!session.closedAt && session.provider === 'codex' ? text => void createSideChat(session, text) : undefined}><SessionTranscript key={session.id} session={session} renderMessage={renderTranscriptMessage} inherited={parentHistory} readingEarlier={scrolling.readingEarlier}/></SelectionActions><CursorNativeQueue key={session.id} session={session}/>{pendingMessages[session.id] && <PendingSessionMessage pending={pendingMessages[session.id]} messages={session.messages} session={session}/>} {session.error && <GuardConnectionError key={session.id} message={session.error} failure={session.failure} configure={() => setSettingsOpen(true)} configureNetwork={() => setNetworkSessionId(session.id)} testConnection={networkRoute => api.call("guard.connection.test", { sessionId: session.id, networkRoute })}><><CentralConnectionError message={session.error} reconnect={openCentralPanel}/><ErrorLogLink failure={session.failure} message={session.error}/></></GuardConnectionError> }{session.failure?.code === 'LOCAL_RECORD_SAVE_FAILED_AFTER_SUBMISSION' && <p className="inline-error" role="alert">{session.failure.message} <button className="secondary compact" onClick={() => void run(() => api.call('session.record.save', { id: session.id }))}>重试保存</button> <ErrorLogLink failure={session.failure}/></p>}{!session.cursorNative && !session.codexDesktop && !session.codexRemote && ["unauthenticated", "error", "logging-in"].includes(state.auth[session.provider].status) && state.auth[session.provider].cwd === session.cwd && state.auth[session.provider].networkRoute === session.networkRoute && <ProviderAuthPanel provider={session.provider} auth={activeAuth[session.provider]} cwd={session.cwd} networkRoute={session.networkRoute} autoCheck={false}/>}<SessionTurnProgress session={session}/>
      {failedInputs[session.id] && <div className="send-failure" role="alert"><span>{failedInputs[session.id].uncertain ? '' : '消息没有发出：'}{failedInputs[session.id].error} <ErrorLogLink message={failedInputs[session.id].error}/></span>{failedInputs[session.id].uncertain && session.cursorNative && <button className="secondary compact" onClick={() => void run(() => api.call('session.cursorNative.focus', { id: session.id }))}>在 Cursor 桌面版中打开</button>}<button className="text-button" disabled={sendingIds.includes(session.id)} onClick={() => { const failed = failedInputs[session.id]; const draft = localInputs.current[session.id] || currentInput; if ((draft.text.trim() || draft.sourceIds.length || draft.capabilities?.length) && JSON.stringify(draft) !== JSON.stringify(failed.input)) { setNotice('输入框中有新的草稿，请先保存草稿后再恢复上一条消息。'); return; } editInput(session.id, failed.input); setFailedInputs(current => { const next = { ...current }; delete next[session.id]; return next; }); }}>{failedInputs[session.id].uncertain ? `${session.provider === 'cursor' ? 'Cursor 桌面版中' : '此会话中'}没有这条消息，恢复草稿` : '恢复草稿'}</button></div>}{scrolling.away && <button className="scroll-latest" onClick={scrolling.latest}>↓ 回到最新消息</button>}{session.status === 'error' && session.approvals.length > 0 && <button className="secondary" onClick={() => void run(() => api.call('session.connection.restore', { id: session.id }))}>恢复会话连接</button>}{session.approvals.map(a => <RequestCard key={a.id} request={a} disabled={session.status === 'error' || session.status === 'starting'} onAnswer={(option, answers) => void run(() => api.call('session.answer', { id: session.id, requestId: a.id, option, answers }))}/>)}</div>
      {!session.closedAt && <SessionInputDraft drafts={inputDrafts} id={session.id} initial={state.inputs[session.id]}>{(currentInput, inputError) => { const follow = followUpAction(session, state.activeTurns?.[session.id], currentInput, activeSettings.followUpMode); const composer = currentInput.text, selectedSources = currentInput.sourceIds, selectedCapabilities = currentInput.capabilities || []; return <div className="composer-wrap"><DirectoryMoveNotice key={'directory-' + session.id} session={session} api={api} changed={refresh}/>{selectedCapabilities.length > 0 && <div className="capability-chips" aria-label="下一条消息使用的能力"><span>下一条消息</span>{selectedCapabilities.map(item => <button key={item.id} title="点击移除" onClick={() => setSelectedCapabilities(selectedCapabilities.filter(value => value.id !== item.id))}><Puzzle size={11}/>{item.name}<X size={11}/></button>)}</div>}{!session.cursorNative && <ActivityRecommendations key={'activity-' + session.id} ref={activityPanel} session={session} jobs={state.activity?.jobs || []} changed={refresh} view={viewActivityResult}
          sourcesAdded={ids => { const input = localInputs.current[session.id] || state.inputs[session.id] || currentInput; editInput(session.id, { sourceIds: [...new Set([...input.sourceIds, ...ids])] }); }}
          send={async () => { if (selectedSession.current !== session.id) return; const input = localInputs.current[session.id] || state.inputs[session.id] || currentInput; if (input.text.trim()) await sendInput(session.id, input); }}/>}<PendingQueueMessage pending={pendingMessages[session.id]}/><SessionInputQueue key={'queue-' + session.id} session={session} activeTurnId={state.activeTurns?.[session.id]} api={api} changed={refresh} locked={!!autoLock || sendingIds.includes(session.id)} lockDraft={lock => lockQueueDraft(session.id, lock)} draft={currentInput} replace={input => editInput(session.id, input)} followUpMode={activeSettings.followUpMode} sideChat={session.provider === 'codex' ? itemId => openQueueSideChat(session, itemId) : undefined}/><SessionSyncFrame key={'sync-' + session.id} session={session} api={api} changed={refresh} beforeCreate={() => flushInput(session.id)} locked={!!autoLock || sendingIds.includes(session.id)} references={{ sourceIds: selectedSources, select: setSelectedSources, detach: detachPendingSource, detachWeLink: sources => detachPendingSource(sources[0], true), detaching: !!detachingSourceId }}><div className="composer"><ComposerResizeHandle height={composerHeight} resize={resizeComposer}/><MarkdownEditor aria-label="任务输入" readOnly={swappingQueueDrafts.current.has(session.id)} style={{ height: composerHeight }} disabled={!!autoLock} placeholder={autoLock ? `正在与${autoLock.name}自动对话，不能手动发送` : currentInput.editingQueueItemId ? '编辑排队消息…' : follow === 'steer' ? '补充本轮要求…' : follow === 'queue' ? '输入下一条消息，回车加入队列…' : "描述你的任务…"} value={composer} onChange={e => setComposer(e.target.value)} onBlur={() => { void flushInput(session.id).catch(() => {}); }} onKeyDown={e => { if (autoLock) return; if (e.key === 'Escape' && currentInput.editingQueueItemId && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); void finishQueueEdit(session.id, currentInput, true); return; } if (e.key === 'ArrowUp' && !composer && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !e.nativeEvent.isComposing) { const previous = session.messages.findLast(message => message.role === 'user'); if (previous) { e.preventDefault(); setComposer(sessionMessageText(session, previous)); } return; } if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) { e.preventDefault(); if (!e.repeat) void send(e.ctrlKey || e.metaKey); } }}/><div className="composer-bottom"><ComposerCapabilities key={'capabilities-' + session.id} openSettings={() => setToolsSessionId(session.id)} session={session} selected={selectedCapabilities} change={setSelectedCapabilities} text={composer} changeText={setComposer} changed={refresh}
          compact={session.provider === 'codex' && session.purpose === 'work' && !session.codexRemote && !autoLock && !currentInput.editingQueueItemId ? () => void compactInput(session.id, composer) : undefined}
          attach={() => void run(async () => { const files = await api.call<any[]>('session.attachLocal', { id: session.id }); editInput(session.id, { sourceIds: [...new Set([...(localInputs.current[session.id]?.sourceIds || selectedSources), ...files.map(f => f.id)])] }); })}
          handoff={sessionHandoffBetaEnabled ? () => setHandoffPickerId(session.id) : undefined}/>{session.provider === 'claude' && session.binding && <button className="text-button" title="查看项目内各会话最近 5 条日志，详细摘要按需读取" onClick={() => setJournalId(session.id)}>项目会话日志</button>}{session.provider !== 'claude' && !session.cursorNative && <ComposerMode key={'mode-' + session.id} session={session}/>}<ComposerSettings key={session.id} session={session} networkEnabled={activeEgress?.enabled} authCheckedAt={activeAuth[session.provider].checkedAt} openConnection={() => setNetworkSessionId(session.id)}/><div className="spacer"/><ComposerActions session={session} activeTurnId={state.activeTurns?.[session.id]} text={composer} followUpMode={activeSettings.followUpMode} nextTurnOnly={currentInput.nextTurnOnly} busy={sendingIds.includes(session.id)} locked={!!autoLock} send={() => { if (!autoLock) void send(); }} stop={() => void run(() => api.call('session.stop', { id: session.id }))} resume={() => { if (!autoLock) void sendInput(session.id, { text: '请继续', sourceIds: [], answers: {} }); }}/></div></div></SessionSyncFrame>{inputError && <div className="inline-error" role="alert">{inputError} <button className="text-button" onClick={() => void flushInput(session.id).catch(() => {})}>保存输入草稿</button><ErrorLogLink message={inputError}/></div>}{sendingIds.includes(session.id) && <div className="composer-submit-status" role="status"><span className="status-pulse"/>{swappingQueueDrafts.current.has(session.id) ? "正在更新草稿…" : session.stoppedAt ? "正在结束已停止的发送…" : "正在发送…"}</div>}</div>; }}</SessionInputDraft>}</> : personal ? <div className="personal-empty" aria-label="空白工作台"><MessageSquare size={26}/><p>暂无会话</p></div> : <div className="welcome"><span className="eyebrow">YOUR WORK, CONNECTED.</span><h1>个人探索，<br/><em>团队共享。</em></h1><button className="primary large" disabled={!project || currentProjectDirectory === undefined} onClick={() => openNewSession()}><Plus size={18}/>新建工作会话</button><div className="welcome-cards">{state.providers.map(p => <div key={p.provider}><span className={'provider-icon ' + p.provider}>{providerGlyph(p.provider)}</span><b>{providerLabel(p.provider)}</b><span className={p.available ? 'green small' : 'muted small'}>{p.available ? '已检测到 CLI' : '待配置 CLI'}</span></div>)}</div><button className="text-button" onClick={() => setSettingsOpen(true)}>打开 agent管理 <ChevronRight size={14}/></button></div>)}
    {view === 'scheduled' && <ScheduledTasksPage api={api} snapshot={state} projects={projects} selectedProjectId={projectId} chooseProject={setProjectId} focusRun={scheduledFocus} openSession={value => { void refresh().then(() => selectSession(value)); }}/>}
    {view === 'drafts' && <div className="workspace-page draft-page">{draft ? <DraftEditor key={draft.id} projects={projects} draft={draft} transfers={state.transfers.filter(t => draft.artifacts?.some(item => item.submitted === t.id) || t.id === draft.submitted)} sourceSession={state.sessions.find(s => s.id === draft.sessionId)} sourceTitle={draft.sourceSessionTitle || state.sessions.find(s => s.id === draft.sessionId)?.title} session={state.sessions.find(s => s.id === draft.prepareSessionId)} run={run} notice={setNotice} returnToList={draftReturnToList} reorganized={next => { setDraftId(next.id); void refresh(); }} viewShared={viewShared} viewConclusion={(targetProjectId, conclusionId) => { setProjectId(targetProjectId); setConclusionFocus({ projectId: targetProjectId, id: conclusionId }); setResultsScope('personal'); setView('results'); }} close={() => { if (draftReturnToList) { setDraftId(''); return; } if (draft.conclusionMergeProjectId) { setProjectId(draft.conclusionMergeProjectId); openResults('personal'); return; } if (draft.mergeProjectId) { setProjectId(draft.mergeProjectId); openResults('team'); return; } const source = state.sessions.find(s => s.id === draft.sessionId); if (source) { if (source.closedAt) { if (source.binding) setProjectId(source.binding.project.id); if (isPersonalBinding(source.binding)) setPersonalGroup(source.personalGroupId || ''); setClosedHistory({ sessionId: source.id }); setView('sessions'); } else selectSession(source); } else setView('sessions'); }}/> : <><div className="page-title draft-page-title"><div><span className="eyebrow">LOCAL PREPARATION</span><h1>成果整理</h1><p className="muted small">查看整理草稿，审阅后再选择保存到个人成果库或提交团队。</p></div><span className="muted small">共 {state.drafts.length} 项</span></div>{state.drafts.length ? <DraftTaskList remove={setDeletingDraft} removeMany={async ids => { const result = await api.call<DraftDeleteResult>('draft.deleteMany', { ids }); let refreshed = true; try { await refresh(); } catch { refreshed = false; setNotice(`已删除 ${result.deletedIds.length} 条整理记录，但列表暂未刷新。请重新打开成果整理核对；不要重复删除，未完成项目仍保留。`); } if (refreshed && !result.failures.length) setNotice(`已删除 ${result.deletedIds.length} 条整理记录，已保存成果和增量进度保留`); return result; }} drafts={state.drafts} sessions={state.sessions} transfers={state.transfers} open={selected => { setDraftReturnToList(true); setDraftId(selected.id); }}/> : <div className="page-empty"><FileArchive size={38}/><h2>还没有整理任务</h2><p>从工作会话中点击“整理成果”。</p><button className="secondary" onClick={() => setView('sessions')}>返回工作会话</button></div>}</>}</div>}
    {view === 'transfers' && <div className="workspace-page"><div className="page-title"><div><span className="eyebrow">TRANSFER CENTER</span><h1>传输记录</h1></div></div><div className="row"><span className="muted small">上传缓存：{bytes(state.transfers.filter(t => t.kind !== 'download' && !t.cacheCleared).reduce((n, t) => n + t.total, 0))}</span><button className="secondary compact" onClick={() => void run(async () => { const result = await api.call<{ count: number; bytes: number }>('cache.clean'); setNotice(`已清理 ${result.count} 个成功上传的缓存，释放 ${bytes(result.bytes)}；会话和草稿仍保留`); })}>清理成功上传缓存</button></div>{!state.transfers.length && <div className="page-empty"><Upload size={38}/><h2>没有传输任务</h2></div>}<TransferRecords transfers={state.transfers} retry={id => void run(() => api.call('transfer.retry', { id }))}/></div>}
    </main>
    {project && <ProjectInteractionPanel key={project.id} projectName={project.name} active={preview ? '' : interactionTab} select={openInteraction} close={() => setInteractionTab('')} team={!personal} sideChatCount={(state.sideChats || []).filter(chat => chat.projectId === project.id).length} sideChats={<SideChatPanel activeTurns={state.activeTurns} followUpMode={activeSettings.followUpMode} openSettings={setToolsSessionId} active={interactionTab === 'sidechats' && !preview} chats={(state.sideChats || []).filter(chat => chat.projectId === project.id)} selectedId={sideChatId} select={setSideChatId} onEmpty={() => setInteractionTab(tab => tab === 'sidechats' ? '' : tab)} api={api} changed={refresh} creating={creatingSideChat}/>} subsessions={<SubsessionWorkspace composerTools={(child, input) => <ComposerCapabilities session={child} selected={input.capabilities || []} change={capabilities => editInput(child.id, { capabilities })} text={input.text} changeText={text => editInput(child.id, { text })} changed={refresh} openSettings={() => setToolsSessionId(child.id)} attach={() => void run(async () => {
      const files = await api.call<SourceFile[]>('session.attachLocal', { id: child.id });
      editInput(child.id, { sourceIds: [...new Set([...(localInputs.current[child.id]?.sourceIds || input.sourceIds), ...files.map(file => file.id)])] });
    })}/>} followUpMode={activeSettings.followUpMode} queueSideChat={openQueueSideChat} inputDrafts={inputDrafts} flush={flushInput} configureAgent={() => setSettingsOpen(true)} configureNetwork={setNetworkSessionId} session={selectedChild} sessions={state.sessions} input={selectedChild ? localInputs.current[selectedChild.id] || state.inputs[selectedChild.id] : undefined} edit={editInput} api={api} active={interactionTab === 'subsessions' && !preview} open={openSubsession} sideChat={(parent, text) => void createSideChat(parent, text)} promote={promoteSubsession} remove={setDeletingSession} closed={closedSubsession} activeTurnId={selectedChild ? state.activeTurns?.[selectedChild.id] : undefined} locked={!!(selectedChild && questionAutoLock(state.questions, selectedChild.id))} changed={refresh}/>} inbox={recommendations.inbox} error={recommendations.error} call={rawApi.call} reload={recommendations.reload} questionCount={state.questions?.items.filter(item => item.projectId === project.id && questionUnread(item, state.questions!)).length || 0} questions={<QuestionPanel embedded active={interactionTab === 'questions' && !preview} projectId={project.id} inbox={state.questions} selectedId={questionPanel} session={session?.binding?.project.id === project.id ? session : undefined} username={connection?.profile.username || state.settings.workspaceSnapshot?.profile.username || ''} sessions={state.sessions} connected={projectConnected} select={setQuestionPanel} close={() => setInteractionTab('')} changed={refresh} onPlace={placeQuestion}/>}/>}
    {toolsSessionId && state.sessions.find(s => s.id === toolsSessionId && !s.closedAt) && <AgentCustomization key={toolsSessionId} session={state.sessions.find(s => s.id === toolsSessionId)!} close={() => setToolsSessionId(undefined)}/>}
    {preview && <aside className="inspector"><header><div><span className="eyebrow">FILE PREVIEW</span><h3>{preview.name}</h3></div><button className="icon" title="关闭预览" onClick={() => setPreview(undefined)}><PanelRightClose size={18}/></button></header><div className="file-meta"><code>{preview.path}</code><span>{bytes(preview.size)} · {connection?.profile.mode === 'local' ? '本地共享文件' : '远端文件'}</span></div><div className="preview-content">{preview.type === 'image' ? <img src={preview.content} alt={preview.name}/> : preview.type === 'text' ? /\.md$/i.test(preview.name) ? <Markdown text={preview.content}/> : <pre>{preview.content}</pre> : <div className="page-empty"><FileArchive size={34}/><p>此格式请下载后查看</p></div>}{preview.truncated && <p className="muted small">仅显示前 512 KB，下载可获取完整文件。</p>}</div><footer>{projectAdmin && <button className="secondary" onClick={() => void run(async () => { await api.call('content.adopt', { projectId: previewOrigin, path: preview.path }); setPreview(undefined); setProjectId(previewOrigin); openResults('team'); setNotice('已加入团队成果库，可直接点击“编辑成果”进行编辑、替换或删除'); })}>加入团队成果库</button>}<button className="primary" disabled={!session || !!session.closedAt || session.purpose === 'prepare' || previewOrigin !== session.binding?.project.id} onClick={() => void run(async () => { const file = await api.call<any>('session.attachRemote', { id: session!.id, projectId: previewOrigin, path: preview.path }); setSelectedSources([...(localInputs.current[session!.id]?.sourceIds || selectedSources), file.id]); setNotice('已下载快照并选入当前会话，下次发送时引用'); })}><Link size={15}/>加入当前会话</button><button className="secondary" onClick={() => void run(() => api.call('remote.download', { projectId: previewOrigin, path: preview.path }))}><Download size={15}/>下载</button></footer></aside>}
    </div><footer className="statusbar"><InputDraftSaveStatus drafts={inputDrafts}>{ownState.localRecordSaveFailure ? <span className="inline-error">会话记录待保存 <button className="text-button" onClick={() => void run(async () => { await api.call('localRecord.retrySave'); await refresh(); setNotice('待保存的后台记录已存好。'); })}>重试保存记录</button><ErrorLogLink failure={ownState.localRecordSaveFailure}/></span> : state.sessions.some(item => item.failure?.code === 'LOCAL_RECORD_SAVE_FAILED_AFTER_SUBMISSION') ? <span className="inline-error">会话记录待保存</span> : <AccountSyncStatus state={state.accountSync} connected={!!connection?.connected}/>}</InputDraftSaveStatus><span>{workSessions.filter(s => ['running', 'starting'].includes(s.status)).length} 个会话运行中 · {state.drafts.filter(d => d.generation === 'running').length} 项成果整理中</span><span className="spacer"/><span>{state.egress?.enabled ? (state.egress.available ? '管理端网络出口可用' : '管理端网络出口已启用') : 'CLI 使用本机网络'}</span></footer></div>
    {notice && !(view === 'sessions' && session?.failure?.message === notice) && <div className="toast"><span>{notice}</span>{getRememberedFailure(notice) && <ErrorLogLink message={notice}/>}{/^(收到求助|收到求助答复|求助已关闭|收到提问|收到问题答复|问题已关闭)：/.test(notice) && <button className="secondary compact" onClick={() => { setView('updates'); setNotice(''); }}>查看求助</button>}<CentralReconnectAction message={notice} reconnect={openCentralPanel}/><button className="icon" title="关闭提示" onClick={() => setNotice('')}><X size={16}/></button></div>}
    {visibleUpdateToast && <div className="toast content-update-toast" role="status"><span>{activityText(visibleUpdateToast, state.settings.contentAliases?.[contentAliasKey(visibleUpdateToast.projectId, visibleUpdateToast.id)] || titleSubject(visibleUpdateToast.title) || visibleUpdateToast.title)}{visibleUpdateToast.projectId !== projectId ? ` · ${visibleUpdateToast.submission?.destination.projectName || visibleUpdateToast.projectName}` : ''}{unreadContentUpdates.length > 1 ? `，另有 ${unreadContentUpdates.length - 1} 条待处理动态` : ''}</span>{visibleUpdateToast.change !== 'deleted' && (visibleUpdateToast.path || visibleUpdateToast.change === 'superseded') && <button className="primary compact" onClick={() => viewActivityResult(visibleUpdateToast)}>查看</button>}<button className="secondary compact" onClick={() => setView('updates')}>处理动态</button><button className="icon" title="关闭本轮动态提示" onClick={() => { const eventIds = unreadContentUpdates.map(item => item.eventId); setDismissedUpdateIds(current => [...new Set([...current, ...eventIds])]); void run(() => api.call('content.updates.dismiss', { eventIds })); }}><X size={16}/></button></div>}
    {journalId && <ProjectJournalDialog id={journalId} close={() => setJournalId('')}/>}
    {closedHistory && <ClosedSessionsDialog sessions={workSessions} initialId={closedHistory.sessionId} api={api} close={() => setClosedHistory(undefined)} remove={setDeletingSession} reopen={async target => { const reopened = await api.call<AgentSession>('session.reopen', { id: target.id }); await refresh(); openSubsession(reopened); setClosedHistory(undefined); }}/>}
    {deletingSession && <Modal title="删除会话" close={() => setDeletingSession(undefined)}><div className="modal-body"><p>删除“{deletingSession.title}”及其尚未升级的 {Math.max(0, subsessionFamily(state.sessions, deletingSession.id).length - 1)} 个下级子会话和对应日志。正在运行的下级会话会停止。已升级为独立会话的分支会保留。其他会话的日志总览和摘要副本会同步清理。项目文件、已保存的成果和其他会话已有的对话记录保留。</p></div><footer><button className="secondary" onClick={() => setDeletingSession(undefined)}>取消</button><button className="primary" onClick={() => void run(async () => { await api.call('session.delete', { id: deletingSession.id }); setDeletingSession(undefined); })}>删除会话及日志</button></footer></Modal>}
    {closingSession && <Modal title="停止并关闭会话" close={() => setClosingSession(undefined)}><div className="modal-body"><p>“{closingSession.title}”正在运行。关闭将停止当前任务，已保存的对话和阶段摘要仍可重新打开。正在执行的操作可能已经产生部分改动。</p></div><footer><button className="secondary" onClick={() => setClosingSession(undefined)}>继续工作</button><button className="primary" onClick={() => { const target = closingSession; setClosingSession(undefined); void run(() => closeSession(target)); }}>停止并关闭</button></footer></Modal>}
    {deletingDraft && <DraftDeleteDialog draft={deletingDraft} close={() => setDeletingDraft(undefined)} remove={async () => { await api.call('draft.delete', { id: deletingDraft.id }); setDeletingDraft(undefined); setNotice('整理记录已删除，成果和增量进度已保留'); await refresh(); }}/>}
    {preparingSession && <PreparationOptionsModal session={preparingSession} baseline={preparationCheckpoint(preparingSession, state.drafts)} close={() => setPreparingSession(undefined)} started={async (scope, categories, directions) => { const d = await api.call<Draft>('draft.prepare', { id: preparingSession.id, scope, categories, directions }); setDraftReturnToList(false); setDraftId(d.id); setView('drafts'); await refresh(); }}/>}
    {connectOpen && <ConnectModal reauthenticate={connectionRecovery} createProject={creatingWithConnection} settings={state.settings} connection={connection} connections={state.reusableConnections || []} initialProfile={connectionTarget?.profile || ((creatingWithConnection || !personal) && !newConnection ? teamDirectoryProfile : undefined)} projectId={connectionTarget?.projectId} localProjectId={connectionTarget?.localProjectId} fresh={newConnection} close={() => { setConnectOpen(false); setConnectionRecovery(false); setConnectionTarget(undefined); setNewConnection(false); setCreatingWithConnection(false); }} run={run} onConnected={(selected, message) => { if (selected && selected !== PERSONAL_PROJECT_ID && (!projects.some(project => project.id === selected) || connectionTarget?.localProjectId === selected)) setDirectorySetupProjectId(selected); setConnectOpen(false); setConnectionRecovery(false); setConnectionTarget(undefined); setNewConnection(false); setCreatingWithConnection(false); setGroupsError(''); if (selected && !creatingWithConnection) setProjectId(selected); setNotice(message || '连接已就绪'); void refresh(); }}/> }
    {onboarding && onboardingWorkspace && connection?.connected && <ProjectOnboarding key={onboarding.contextKey} profile={connection.profile} workspace={onboardingWorkspace} close={() => setOnboarding(undefined)} created={async p => { await refresh(); setProjectId(p.id); setDirectorySetupProjectId(p.id); setOnboarding(undefined); setNotice('项目已在中央节点创建，可以开始工作'); }}/>}
    {emptyProjectMembers && <TeamGroupDialog key={snapshotAccountKey(state) + teamAccessScope} groupId={emptyProjectMembers} call={command => rawApi.call('group.control', command)} close={() => setEmptyProjectMembers(undefined)} changed={refresh}/>}
    {state.projectCreation && <ProjectBriefEditor key={state.projectCreation.id} initialName={state.projectCreation.name} connectionLabel={teamDirectoryProfile ? `${teamDirectoryProfile.host}:${teamDirectoryProfile.port} · ${teamDirectoryProfile.username}` : undefined} admin close={() => { void run(async () => { await rawApi.call('project.creation.dismiss', { id: state.projectCreation!.id }); await refresh(); }); }} saved={async p => { await rawApi.call('project.creation.dismiss', { id: state.projectCreation!.id }); await refresh(); if (p) { setProjectId(p.id); setDirectorySetupProjectId(p.id); } setNotice('项目已在中央节点创建，可以开始工作'); }}/>}
    {settingsProject && projectSettings && <ProjectSettingsDialog key={projectSettings.contextKey + ':' + (projectSettings.tab || '')} initialTab={projectSettings.tab} project={settingsProject} admin contextKey={projectSettings.contextKey} directory={projectDirectory(activeSettings, directoryProfile!, settingsProject.id)} syncState={state.projectSync?.[settingsProject.id]} central={state.projectSync?.[settingsProject.id]?.historyOnly ? <p className="modal-body muted small">本地历史项目。恢复原项目访问后才能使用共享内容；本机会话保持原项目归属。</p> : personal ? <LocalProjectConnection create={() => { setProjectSettings(undefined); startProjectCreate(); }}/> : <ProjectCentralConnection profile={teamDirectoryProfile!} connected={!!state.projectConnections?.[settingsProject.id]?.connected} state={state.projectConnections?.[settingsProject.id]} retry={connection?.connected ? async () => { await rawApi.call('project.connection.retry', { projectId: settingsProject.id }); await refresh(); } : undefined} configure={() => connectProject(teamDirectoryProfile!, settingsProject.id)} disconnect={async () => { await rawApi.call('project.connection.disconnect', { projectId: settingsProject.id }); await refresh(); }}/>} members={!state.projectSync?.[settingsProject.id]?.historyOnly && settingsProject.groupName ? { accessKey: teamAccessScope, groupId: settingsProject.groupName, groupLabel: workspaces.find(w => w.groupName === settingsProject.groupName)?.groupLabel || settingsProject.groupName, connected: !!state.projectConnections?.[settingsProject.id]?.connected, call: command => rawApi.call('group.control', command), changed: refresh } : undefined} close={() => setProjectSettings(undefined)} directorySaved={refresh} briefSaved={async revision => { await refresh(); setNotice(`项目资料已保存为本机 v${revision}${state.projectSync?.[settingsProject.id]?.historyOnly ? '，仅保存在本机' : '，后台自动同步'}`); }}/> }
    {logsOpen && <LogsPanel api={api} sessions={state.sessions.filter(item => personalSelected ? isPersonalBinding(item.binding) : !isPersonalBinding(item.binding))} close={() => setLogsOpen(false)}/>}
    {settingsOpen && (
      <SettingsModal toolSessions={state.sessions.filter(s => s.purpose === "work" && !s.closedAt && s.binding?.project.id === project?.id)} openTools={provider => { const target = state.sessions.find(s => s.id === session?.id && s.provider === provider && !s.closedAt) || state.sessions.find(s => s.provider === provider && s.purpose === "work" && !s.closedAt && s.binding?.project.id === project?.id); if (target) { setSettingsOpen(false); setToolsSessionId(target.id); } }} settings={activeSettings} providers={activeProviders} auth={activeAuth} close={() => setSettingsOpen(false)}/>
    )}
    {activeOrganizedSession && <SessionOrganization session={activeOrganizedSession} groups={personalGroups} call={api.call} changed={refresh}
      folderName={projectFolderLabel(folders, folderForSession(activeOrganizedSession))}
      moveFolder={canMoveFolder(activeOrganizedSession) ? () => { setOrganizing(undefined); setFolderMoveId(activeOrganizedSession.id); } : undefined}
      close={() => setOrganizing(undefined)} move={selection => { setOrganizing(undefined); setMoving(selection); }}/>}
    {moving && <PersonalMoveDialog selection={{ ...moving, count: state.sessions.filter(s => s.purpose === 'work' && movingFamily.has(s.id)).length }}
      projects={moveProjects} destination={moveDestination} folderEligible={state.sessions.filter(item => item.purpose === 'work' && movingFamily.has(item.id)).every(canUseProjectFolder)}
      beforeMove={async () => {
        const draftsToSave = state.sessions.filter(item => !item.closedAt && movingFamily.has(item.id) && Object.hasOwn(localInputs.current, item.id));
        await Promise.all(draftsToSave.map(item => flushInput(item.id)));
      }} call={api.call}
      close={() => setMoving(undefined)} moved={finishSessionMove}/>}
    {project && supportsProjectFolders && folderDialog?.contextKey === projectContextKey && <ProjectFolderDialog
      key={projectContextKey + ':' + (folderDialog.id || '') + ':' + (folderDialog.parentId || '')} projectId={project.id}
      folder={editingFolder} parent={parentFolder} inheritedPath={projectFolderDirectory(folders, parentFolder?.id, currentProjectDirectory).path}
      call={api.call} close={() => setFolderDialog(undefined)} saved={folder => {
        setFolderDialog(undefined); chooseFolder(folder);
        void refresh().catch(() => setNotice('文件夹已保存。列表暂未刷新，请重新打开项目查看。'));
      }}/>}
    {project && folderMoveSession && canMoveFolder(folderMoveSession) && <ProjectSessionFolderDialog key={folderMoveSession.id}
      projectId={project.id} session={folderMoveSession} folders={folders} currentFolderId={folderForSession(folderMoveSession)}
      projectPath={currentProjectDirectory} call={api.call} close={() => setFolderMoveId('')} moved={() => {
        setFolderMoveId(''); setNotice('会话归属已更新，工作目录在下一次从工作台发送时应用。');
        void refresh().catch(() => setNotice('会话已移动。列表暂未刷新，请重新打开项目查看。'));
      }}/>}
    {passwordOpen && <PasswordModal close={() => setPasswordOpen(false)} saved={() => { setPasswordOpen(false); setNotice('密码已修改，下次登录请使用新密码'); }}/>}
    {betaOpen && <BetaFeaturesModal features={betaFeatures} close={() => setBetaOpen(false)} changed={refresh}/>}

    {sessionFiles && <SessionFilesDialog key={sessionFiles.id + sessionFiles.path} sessionId={sessionFiles.id} initialPath={sessionFiles.path} cwd={state.sessions.find(item => item.id === sessionFiles.id)?.cwd} close={() => setSessionFiles(undefined)}/>}
    {networkSession && <SessionNetworkModal key={networkSession.id} session={networkSession} auth={isPersonalBinding(networkSession.binding) && state.personal ? state.personal.auth[networkSession.provider] : state.auth[networkSession.provider]} egress={activeEgress} activeTaskCount={networkActiveTasks} busy={networkBusy} busyChanged={setNetworkBusy} close={() => { if (!networkBusy) setNetworkSessionId(''); }}/>}
    {directorySetupProjectId === projectId && projectId !== PERSONAL_PROJECT_ID && !historyOnly && project && directoryProfile && projectContextKey && projectDirectory(activeSettings, directoryProfile, project.id) === undefined && !settingsProject && !connectOpen && !settingsOpen && !betaOpen && !newOpen && !folderDialog && !folderMoveSession && !state.projectCreation && !onboarding && !handoff && !history && !closedHistory && <ProjectDirectoryDialog key={projectContextKey} projectId={project.id} projectName={project.name} contextKey={projectContextKey} saved={async () => { setDirectorySetupProjectId(''); await rawApi.call('project.directory.prompt.dismiss', { projectId: project.id, contextKey: projectContextKey }).catch(() => {}); await refresh(); }} skip={() => { setDirectorySetupProjectId(''); void rawApi.call('project.directory.prompt.dismiss', { projectId: project.id, contextKey: projectContextKey, skip: true }).catch(() => {}); }}/>}
    {newOpen && <NewSessionModal key={projectContextKey + ':' + personalGroup + ':' + (creationFolder?.id || '')}
      personalGroupId={projectId === PERSONAL_PROJECT_ID && personalGroup !== '*' ? personalGroup || undefined : undefined} projectFolder={creationFolder}
      cursorDesktopBeta={cursorDesktopBetaEnabled} directory={(creationFolder ? projectFolderDirectory(folders, creationFolder.id, currentProjectDirectory).path : currentProjectDirectory) || ''}
      auth={activeAuth} egress={activeEgress} activeTaskCount={networkActiveTasks} projectId={projectId} assignment={startingAssignment}
      close={() => { setNewOpen(false); setNewSessionFolder(undefined); setStartingAssignment(undefined); }}
      run={run} created={s => { setFolderSelection(undefined); setClosedHistory(undefined); setSessionId(s.id); setView('sessions'); setNewOpen(false); setNewSessionFolder(undefined); setStartingAssignment(undefined); void refresh(); void refreshAssignments(); }}/>}
    {nativeProvider && projectId && <NativeSessionPicker cursorDesktopBeta={cursorDesktopBetaEnabled} directory={currentProjectDirectory || ''} key={nativeProvider} provider={nativeProvider} projectId={projectId} close={() => setNativeProvider('')} linked={sessions => { const session = sessions[0]; if (!session) return; setFolderSelection(undefined); setNativeProvider(''); setClosedHistory(undefined); if (session.binding && projects.some(item => item.id === session.binding!.project.id)) setProjectId(session.binding.project.id); setSessionId(session.id); setView('sessions'); setNotice(sessions.length > 1 ? `已导入 ${sessions.length} 条会话` : '已导入这条会话'); void refresh(); }}/>}
    {conclusionMatch && <ConclusionMatchModal matches={conclusionMatch.matches} close={() => setConclusionMatch(undefined)}
      skip={async () => { const pending = conclusionMatch; setConclusionMatch(undefined); await sendInput(pending.sessionId, { text: pending.text, sourceIds: pending.sourceIds, answers: {}, capabilities: pending.capabilities }); }}
      confirm={async ids => { const pending = conclusionMatch, sourceIds = [...pending.sourceIds]; for (const conclusionId of ids) { const source = await api.call<SourceFile>('session.attachConclusion', { id: pending.sessionId, conclusionId, expectedVersion: pending.matches.find(match => match.conclusion.id === conclusionId)?.conclusion.version }); sourceIds.push(source.id); } const sent = { text: pending.text, sourceIds: [...new Set(sourceIds)], answers: {}, capabilities: pending.capabilities }; editInput(pending.sessionId, sent); setConclusionMatch(undefined); await sendInput(pending.sessionId, sent); }}/>}
    {welinkSession && <WeLinkPicker key={welinkSession.id} sessionId={welinkSession.id} sessionTitle={welinkSession.title} api={rawApi}
      linked={linkedWeLinkSources(welinkSession, (localInputs.current[welinkSession.id] || state.inputs[welinkSession.id])?.sourceIds || [])}
      onClose={() => setWelinkSessionId('')} onCommit={selections => attachWeLink(welinkSession.id, selections)}/>}
    {referenceSession && <Modal title="AI 参考内容" close={() => setReferenceSessionId('')}>
      <div className="modal-body">
        <p className="muted small">已带入的资料会保留在当前对话中，无需再次选择。阶段摘要和日志由后台自动维护。</p>
        {includedSources.length > 0 ? <ul className="session-reference-list" aria-label="已带入的参考资料">{includedSources.map(source => <li key={source.id}><FileText size={13}/><span>{resultLabelTitle(source.name)}</span><small>已带入</small></li>)}</ul> : <p className="muted small">尚未带入成果或参考文件。</p>}
        <button className="secondary compact" title="AI 自动记录的本地摘要，不会直接上传" onClick={() => void run(async () => { const text = await api.call<string>('handoff.read', { id: referenceSession.id }); setReferenceSessionId(''); setHandoff({ id: referenceSession.id, text }); })}><FileText size={14}/>查看阶段摘要</button>
        <SummaryUpdateStatus session={referenceSession}/>
      </div>
      <footer><button className="secondary" onClick={() => setReferenceSessionId('')}>关闭</button></footer>
    </Modal>}
    {handoff && <AgentNotesPanel key={handoff.id} handoff={handoff} close={() => setHandoff(undefined)}/>}
    {handoffPickerId && <SessionHandoffPicker key={handoffPickerId} targetId={handoffPickerId} close={() => setHandoffPickerId('')} attached={source => { const current = localInputs.current[handoffPickerId] || state.inputs[handoffPickerId]; const old = state.sessions.find(item => item.id === handoffPickerId)?.sources.filter(item => item.sourcePath === source.sourcePath && item.id !== source.id).map(item => item.id) || []; editInput(handoffPickerId, { sourceIds: [...new Set([...(current?.sourceIds || []).filter(id => !old.includes(id)), source.id])] }); setNotice(state.sessions.find(item => item.id === handoffPickerId)?.autoUpload ? '个人会话摘要已选入下一条消息；此会话的轨迹自动上传已关闭' : '个人会话摘要已选入下一条消息，发送后才会进入模型上下文'); setHandoffPickerId(''); }}/>}

    {history && <Modal title={isPersonalBinding(state.sessions.find(s => s.id === history.id)?.binding) ? '会话记录' : '轨迹上传'} wide close={() => setHistory(undefined)}><div className="modal-body">{!isPersonalBinding(state.sessions.find(s => s.id === history.id)?.binding) && <><p className="muted">上传本会话的对话和工具记录，并同时上传仍在本机的会话文件。本组成员可查看。</p>{state.sessions.find(s => s.id === history.id)?.sources.some(isPersonalHandoffSource) && <p className="inline-error">本会话引用过个人会话摘要。轨迹可能含有相关对话内容；请先核对下方预览，再决定是否手动上传。自动上传已关闭。</p>}<label className="check-row"><input type="checkbox" disabled={isPersonalBinding(state.sessions.find(s => s.id === history.id)?.binding) || !state.sessions.find(s => s.id === history.id)?.binding || !!state.sessions.find(s => s.id === history.id)?.sources.some(isPersonalHandoffSource)} checked={!!state.sessions.find(s => s.id === history.id)?.autoUpload} onChange={e => void run(() => api.call('session.autoUpload', { id: history.id, enabled: e.target.checked }))}/>此会话自动上传</label><label className="field">自动上传最短间隔<select aria-label="轨迹自动上传间隔" value={state.settings.autoUploadMinutes || 15} onChange={e => void run(() => api.call('settings.save', { ...state.settings, autoUploadMinutes: Number(e.target.value) }))}>{[1, 5, 15, 30, 60].map(n => <option value={n} key={n}>{n} 分钟</option>)}</select></label><p className="muted small">最近成功上传：{state.sessions.find(s => s.id === history.id)?.lastArchiveAt ? new Date(state.sessions.find(s => s.id === history.id)!.lastArchiveAt!).toLocaleString() : '尚无成功记录'}。</p></>}<div className="history-preview"><Markdown text={history.text}/></div></div><footer>{isPersonalBinding(state.sessions.find(s => s.id === history.id)?.binding) ? <button className="secondary" onClick={() => setHistory(undefined)}>关闭</button> : <button className="primary" disabled={isPersonalBinding(state.sessions.find(s => s.id === history.id)?.binding) || !state.sessions.find(s => s.id === history.id)?.binding} onClick={() => void run(async () => { await api.call('session.uploadTrajectory', { id: history.id }); setHistory(undefined); setView('transfers'); })}><Upload size={15}/>确认上传轨迹</button>}</footer></Modal>}
  </div>;
}
type Run = <T>(fn: () => Promise<T>) => Promise<T | undefined>;
function PasswordModal({ close, saved }: { close: () => void; saved: () => void }) {
  const [oldPassword, setOldPassword] = useState(''), [next, setNext] = useState(''), [repeat, setRepeat] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  return <Modal title="修改密码" close={() => { if (!busy) close(); }}><div className="modal-body"><label className="field">原密码<input aria-label="原密码" type="password" autoComplete="current-password" value={oldPassword} onChange={e => setOldPassword(e.target.value)}/></label><NewPasswordFields value={next} repeat={repeat} change={setNext} confirm={setRepeat}/>{error && <div className="inline-error" role="alert">{error} <ErrorLogLink message={error}/></div>}</div><footer><button className="secondary" disabled={busy} onClick={close}>取消</button><button className="primary" disabled={busy || !oldPassword || !next || next !== repeat} onClick={async () => { setBusy(true); setError(''); try { newAccountPasswordSchema.parse(next); await api.call('remote.password', { oldPassword, newPassword: next }); saved(); } catch (e: any) { setError(uiErrorMessage(e)); } finally { setBusy(false); } }}>保存密码</button></footer></Modal>;
}
function NewPasswordFields({ value, repeat, change, confirm }: { value: string; repeat: string; change: (v: string) => void; confirm: (v: string) => void }) {
  return <><label className="field">新密码<input aria-label="新密码" type="password" autoComplete="new-password" value={value} onChange={e => change(e.target.value)}/></label><label className="field">确认新密码<input aria-label="确认新密码" type="password" autoComplete="new-password" value={repeat} onChange={e => confirm(e.target.value)}/></label></>;
}
function ConnectModal({ reauthenticate = false, createProject = false, inline = false, nodeOnly = false, settings, connection, connections, initialProfile, projectId, localProjectId, fresh, close, run, onConnected, onBusyChange }: { reauthenticate?: boolean; createProject?: boolean; inline?: boolean; nodeOnly?: boolean; settings: Settings; connection: Snapshot['connection']; connections: NonNullable<Snapshot['reusableConnections']>; initialProfile?: ConnectionProfile; projectId?: string; localProjectId?: string; fresh?: boolean; close: () => void; run: Run; onConnected: (projectId?: string, notice?: string) => void; onBusyChange?: (busy: boolean) => void }) {
  const savedProfile = initialProfile || (!fresh ? connection?.profile || settings.workspaceSnapshot?.profile || settings.connections.at(-1) : undefined);
  const empty: ConnectionProfile = { id: crypto.randomUUID(), name: '团队中央节点', host: settings.defaultServer?.host || '', port: settings.defaultServer?.port || 22, username: '', fingerprint: '', manifestPath: '', projects: [], workPath: '' };
  const [profile, setProfile] = useState(savedProfile?.host ? savedProfile : empty);
  const [choice, setChoice] = useState(!reauthenticate && savedProfile && connections.some(item => item.key === accountIdentity(savedProfile)) ? accountIdentity(savedProfile) : 'new');
  const [selectedProject, setSelectedProject] = useState(projectId || savedProfile?.projects[0]?.id || '');
  const reusable = connections.find(item => item.key === choice);
  const choices = projectId && initialProfile ? connections.filter(item => item.key === accountIdentity(initialProfile)) : connections;
  const [projectName, setProjectName] = useState('');
  const [password, setPassword] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => { onBusyChange?.(busy); return () => onBusyChange?.(false); }, [busy, onBusyChange]);
  const [required, setRequired] = useState(false), [next, setNext] = useState(''), [repeat, setRepeat] = useState('');
  const local = profile.mode === 'local';
  const update = (key: keyof ConnectionProfile, value: unknown) => { setRequired(false); setNext(''); setRepeat(''); setProfile({ ...profile, [key]: value, ...(['host', 'port'].includes(key) ? { fingerprint: '' } : {}) }); };
  const rememberedFingerprint = !local && profile.host ? settings.trustedServerIdentities?.[serverIdentityKey(profile.host, profile.port)] || '' : '';
  const effectiveFingerprint = profile.fingerprint || rememberedFingerprint;
  const [connectionErrorCode, setConnectionErrorCode] = useState('');
  const identityChanged = !!error && (connectionErrorCode === 'CENTRAL_IDENTITY_CHANGED' || error.includes('服务器身份发生变化'));
  const canConnect = !busy && (!createProject || projectCreationInputSchema.safeParse({ name: projectName }).success) && (!required || (!!next && next === repeat)) && !!profile.host && !!profile.username && (!!reusable || !!password) && (local ? !!profile.localRoot?.trim() : validPort(profile.port));
  const connect = async () => {
    if (!canConnect) return;
    setBusy(true); setError('');
    try {
      if (reusable) {
        const opened = await rawApi.call<{ newWindow: boolean; projectId?: string; notice?: string }>('project.connection.open', { key: reusable.key, localProjectId, projectId: nodeOnly || createProject || localProjectId ? undefined : projectId || selectedProject || undefined, ...(createProject ? { createProject: { name: projectName } } : {}) });
        onConnected(opened.newWindow ? undefined : opened.projectId || PERSONAL_PROJECT_ID, opened.notice); return;
      }
      if (required) newAccountPasswordSchema.parse(next);
      const connected = await api.call<ProjectLoginResult>('remote.connect', { localProjectId, profile: { ...profile, fingerprint: effectiveFingerprint, projects: [], workPath: '', manifestPath: '' }, password, projectId: nodeOnly ? undefined : projectId, ...(createProject ? { createProject: { name: projectName } } : {}), expectedConnection: projectId && initialProfile ? accountIdentity(initialProfile) : undefined, ...(required ? { newPassword: next } : {}) });
      setPassword('');
      const current = connection?.profile || settings.workspaceSnapshot?.profile;
      onConnected(!current || accountIdentity(current) === accountIdentity(connected) ? connected.selectedProjectId || PERSONAL_PROJECT_ID : undefined, connected.connectionNotice);
    } catch (e: any) {
      setConnectionErrorCode(e.code || e.failure?.code || '');
      if (e.code === 'PASSWORD_CHANGE_REQUIRED' || e.failure?.code === 'PASSWORD_CHANGE_REQUIRED' || e.message.includes('PASSWORD_CHANGE_REQUIRED')) { setRequired(true); setError(''); }
      else setError(projectConnectionError(e));
    } finally { setBusy(false); }
  };
  const content = <><div className="modal-body">
    {nodeOnly && <p className="central-node-login-help">登录后自动同步你有权访问的项目。</p>}
    {createProject && <label className="field">项目名称<input aria-label="项目名称" autoFocus maxLength={24} placeholder="24 字以内，支持中文、字母、数字及 _·-" disabled={busy} value={projectName} onChange={event => setProjectName(event.target.value)}/></label>}
    {error && <div className="inline-error" role="alert"><span>{error} <ErrorLogLink message={error}/></span>{identityChanged && <button className="text-button" type="button" onClick={() => void run(async () => { await api.call('server.identity.forget', { host: profile.host, port: profile.port }); setProfile({ ...profile, fingerprint: '' }); setError(''); })}>重新确认</button>}</div>}
    {(!nodeOnly || choices.length > 0) && <label className="field">连接方式<select aria-label="选择中央节点连接" disabled={busy} value={choice} onChange={event => { const key = event.target.value, node = connections.find(item => item.key === key); setChoice(key); setProfile(node ? node.profile : projectId && savedProfile ? savedProfile : empty); setSelectedProject(node?.profile.projects[0]?.id || ''); setPassword(''); setRequired(false); setNext(''); setRepeat(''); setError(''); }}><option value="new">新建 SSH 连接</option>{choices.map(node => <option key={node.key} value={node.key}>复用 {node.profile.host}:{node.profile.port} · {node.profile.username}</option>)}</select></label>}
    {reusable ? <><p className="muted small">复用已登录的连接，无需再次输入密码。不同节点在独立窗口中打开。</p>{!nodeOnly && !projectId && !localProjectId && !createProject && <label className="field">项目<select aria-label="连接目标项目" value={selectedProject} onChange={event => setSelectedProject(event.target.value)}>{reusable.profile.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}{!reusable.profile.projects.length && <option value="">连接后创建项目</option>}</select></label>}</> : <fieldset className="connection-fields" disabled={busy}>
    {local && !profile.localRoot?.trim() && <div className="inline-error" role="alert">本地测试连接缺少共享目录，请重新生成联调配置。</div>}
    {!local && <div className="connection-server-details"><div className="form-grid">
      <label className="field">中央节点地址<input disabled={!!projectId} value={profile.host} onChange={e => update('host', e.target.value)}/></label><label className="field">SFTP 端口<PortInput aria-label="SFTP 端口" disabled={!!projectId} value={profile.port} onChange={value => update('port', value)}/><small>1–65535</small></label>
    </div></div>}
    <div className="form-grid">

      <label className="field">{'成员账号'}<input aria-label={'成员账号'} disabled={!!projectId} value={profile.username} onChange={e => update('username', e.target.value)}/></label>
      <label className="field">登录密码<input aria-label="登录密码" type="password" autoComplete="off" value={password} onChange={e => setPassword(e.target.value)}/></label>
    </div>
    {required && <><p role="alert">首次登录，请先设置新密码后进入工作台。</p><NewPasswordFields value={next} repeat={repeat} change={setNext} confirm={setRepeat}/></>}
    </fieldset>}
  </div><footer><span className="spacer"/><button type="button" className="secondary" disabled={busy} onClick={close}>{nodeOnly || createProject || connection?.connected ? '取消' : '跳过'}</button><button type={inline ? 'submit' : 'button'} className="primary" disabled={!canConnect} onClick={inline ? undefined : connect}>{busy ? '正在连接…' : createProject ? '下一步' : reusable ? '使用此连接' : nodeOnly ? '连接并查看项目' : '连接'}</button></footer></>;
  return inline ? <form className="central-node-login" onSubmit={event => { event.preventDefault(); void connect(); }}>{content}</form> : <Modal title={createProject ? '创建项目 · 连接中央节点' : reauthenticate ? '重新连接中央节点' : projectId ? '项目中央节点' : '连接中央节点'} close={() => { if (!busy) close(); }} wide>{content}</Modal>;
}

function SettingsModal({ toolSessions, openTools, settings, providers, auth, close }: { toolSessions: AgentSession[]; openTools: (provider: Provider) => void; settings: Settings; providers: Snapshot['providers']; auth: Snapshot['auth']; close: () => void }) {
  return <Modal title="agent管理" close={close} wide><AgentSettings toolSessions={toolSessions} openTools={openTools} settings={settings} providers={providers} auth={auth} api={api}/></Modal>;
}
function NewSessionModal({ personalGroupId, projectFolder, cursorDesktopBeta = false, directory, auth, egress, activeTaskCount, projectId, assignment, close, run, created }: { personalGroupId?: string; projectFolder?: ProjectFolder; cursorDesktopBeta?: boolean; egress?: Snapshot['egress']; activeTaskCount: number; assignment?: ProjectAssignment; directory: string; auth: Snapshot['auth']; projectId: string; close: () => void; run: Run; created: (s: AgentSession) => void }) {
  const [permissionMode, setPermissionMode] = useState<PermissionMode>('inherit');
  const [networkRoute, setNetworkRoute] = useState<SessionNetworkRoute>(egress?.enabled ? 'management' : 'direct');
  const [includeBrief, setIncludeBrief] = useState(true);
  const [localDirectory, setLocalDirectory] = useState('');
  const chosenDirectory = projectId === PERSONAL_PROJECT_ID ? localDirectory : directory;
  const [researchCwd, setResearchCwd] = useState('');
  const [networkBusy, setNetworkBusy] = useState(false), [networkPending, setNetworkPending] = useState(false);
  const [networkCheck, setNetworkCheck] = useState<{ provider: Provider; cwd: string; networkRoute: SessionNetworkRoute; result: ProviderConnectionCheck }>();
  const [workspaceError, setWorkspaceError] = useState('');
  useEffect(() => {
    if (chosenDirectory) return;
    let active = true;
    void api.call<string>('workspace.research').then(value => { if (active) setResearchCwd(value); }, error => { if (active) setWorkspaceError(uiErrorMessage(error, { domain: 'local', operation: '准备本机工作目录' })); });
    return () => { active = false; };
  }, [chosenDirectory]);
  const [selected, setSelected] = useState<Provider>('codex'), [busy, setBusy] = useState(false), [model, setModel] = useState('');
  const [reasoningEffort, setReasoningEffort] = useState<string>();
  const [desktopSync, setDesktopSync] = useState(false);
  const desktopSyncSelected = selected === 'codex' && desktopSync && networkRoute === 'direct';
  const authCwd = chosenDirectory || researchCwd;
  const checked = networkCheck?.provider === selected && networkCheck.cwd === authCwd && networkCheck.networkRoute === networkRoute ? networkCheck.result : undefined;
  const latestAuth = auth[selected].networkRoute === networkRoute && auth[selected].cwd === authCwd ? auth[selected] : undefined;
  const selectedAuth = latestAuth?.checkedAt && latestAuth.checkedAt >= (checked?.auth.checkedAt || '') ? latestAuth : checked?.auth;
  const blockedReason = newSessionBlockedReason({ projectId, networkPending, networkBusy, busy, managementRoute: networkRoute === 'management', provider: selected, cwd: authCwd, checked: checked && { provider: selected, cwd: authCwd, auth: checked.auth }, latestAuth });
  useEffect(() => { if (selected === 'cursor' && permissionMode === 'auto') setPermissionMode('inherit'); }, [selected, permissionMode]);
  useEffect(() => setModel(''), [selected, authCwd]);
  useEffect(() => setReasoningEffort(undefined), [selected, authCwd, networkRoute]);
  return <Modal title={projectFolder ? "新建 Codex 会话" : "新建工作会话"} close={close} wide><div className="modal-body">{assignment && <div className="callout"><div><b>开始任务：{assignment.title}</b><small>将带入任务说明和 {assignment.references.length} 条关联成果。创建后可检查输入草稿，再发送给 AI。</small></div></div>}
    {projectFolder ? <p className="muted small">文件夹 · {projectFolder.name}</p> : <div className="provider-picker">{(['codex', 'cursor', 'claude'] as Provider[]).map(p => <button aria-label={providerLabel(p)} disabled={networkBusy && networkPending} className={selected === p ? 'selected' : ''} key={p} onClick={() => setSelected(p)}><span className={'provider-icon ' + p}>{providerGlyph(p)}</span>{providerLabel(p)}{selected === p && <Check size={15}/>}</button>)}</div>}
    {selected === 'codex' && <CodexDesktopOption checked={desktopSync} networkRoute={networkRoute} changed={setDesktopSync}/>}
    <div className="new-session-grid"><div>
      {!(selected === 'cursor' && desktopSyncSelected) && <ProviderConnectionSettings key={selected + authCwd} provider={selected} auth={auth[selected]} cwd={authCwd} egress={egress} sessionRoute={networkRoute} routeChanged={route => { setNetworkRoute(route); setNetworkCheck(undefined); setModel(''); }} activeTaskCount={activeTaskCount} busyChanged={setNetworkBusy} pendingChanged={pending => { setNetworkPending(pending); if (pending) setNetworkCheck(undefined); }} showCatalog={false} checked={result => setNetworkCheck({ provider: selected, cwd: authCwd, networkRoute, result })}/>}
      {projectId === PERSONAL_PROJECT_ID && <label className="field">本地工作目录<div className="row"><input aria-label="本地工作目录" value={localDirectory} placeholder="留空则使用独立工作目录" onChange={event => setLocalDirectory(event.target.value)}/><button className="secondary" onClick={() => void run(async () => { const value = await api.call<string>('choose.directory'); if (value) setLocalDirectory(value); })}>选择目录</button></div></label>}<p className="muted small break">工作目录：{chosenDirectory || '本次会话自动使用独立目录'}{projectId === PERSONAL_PROJECT_ID ? '。会话创建后可添加本地文件作为参考。' : projectFolder ? '。目录来自项目文件夹设置。' : '。可点击左侧项目旁的设置按钮修改代码目录。'}</p>
      {workspaceError && <div className="inline-error" role="alert">{workspaceError}</div>}
      {projectId !== PERSONAL_PROJECT_ID && <label className="check-row"><input type="checkbox" checked={includeBrief} onChange={e => setIncludeBrief(e.target.checked)}/>默认引用项目资料（已完善时）</label>}
      {selected === 'cursor' && cursorDesktopBeta && <p className="muted small">如需 Cursor 桌面版联动，请从会话区的 Cursor 接入入口选择“桌面版会话”。这里创建独立的 Cursor CLI 会话。</p>}
    </div>{!(selected === 'cursor' && desktopSyncSelected) && <ModelPicker key={selected + authCwd + networkRoute} provider={selected} cwd={authCwd} networkRoute={networkRoute} ready={!!authCwd && !networkBusy && !networkPending && !!canUseProvider(selectedAuth)} initialCatalog={checked?.catalog} model={model} changed={setModel} reasoningEffort={reasoningEffort} reasoningEffortChanged={setReasoningEffort}/>}</div>
    {!(selected === 'cursor' && desktopSyncSelected) && <PermissionPicker key={selected + authCwd} provider={selected} cwd={authCwd} networkRoute={networkRoute} mode={permissionMode} changed={setPermissionMode}/>}
  </div><footer>{blockedReason && <span id="new-session-blocker" className="new-session-blocker" role="status">{blockedReason}</span>}<button className="secondary" onClick={close}>取消</button><button className="primary" disabled={!!blockedReason} aria-describedby={blockedReason ? 'new-session-blocker' : undefined} onClick={() => void run(async () => { setBusy(true); try { const s = await api.call<AgentSession>(assignment ? 'assignment.start' : 'session.create', { provider: selected, cwd: authCwd, model: model || undefined, reasoningEffort, permissionMode, includeBrief, projectId, personalGroupId, projectFolderId: projectFolder?.id, networkRoute, desktopSync: desktopSyncSelected, ...(assignment ? { taskId: assignment.id, revision: assignment.revision } : {}) }); created(s); } finally { setBusy(false); } })}>创建会话</button></footer></Modal>;
}
function AgentNotesPanel({ handoff, close }: { handoff: { id: string; text: string }; close: () => void }) {
  const key = useRef('handoff:' + handoff.id + ':' + crypto.randomUUID());
  const expected = useRef(handoff.text);
  const editor = useAutosave(key.current, handoff.text, async text => { await api.call('handoff.save', { id: handoff.id, text, expectedText: expected.current }); expected.current = text; });
  const [error, setError] = useState(''), [editing, setEditing] = useState(false);
  const previewText = editor.value.replace(/^#\s+阶段摘要\s*/u, '');
  const finish = async () => { try { await editor.flush(); close(); } catch (error) { setError('阶段摘要尚未保存，窗口已保留。' + uiErrorMessage(error, { domain: 'local', operation: '保存阶段摘要' })); } };
  return <Modal title="阶段摘要" wide close={() => void finish()}><div className="modal-body"><p className="agent-notes-explanation">这里汇总本次会话的目标、进展、决定、验证和下一步。可手工更正；整理成果时会参考，也可由你选择带入同项目的其他会话。摘要仅保存在本机。</p>{error && <div role="alert" className="inline-error">{error} <ErrorLogLink message={error}/></div>}{editing ? <><label className="field">更正阶段摘要<MarkdownEditor className="editor handoff-editor" aria-label="阶段摘要正文" value={editor.value} onChange={e => editor.change(e.target.value)}/></label><p className="muted small">更正后需重新整理，已有结果不会自动变化。</p><p role="status">{editor.status}</p>{editor.status.startsWith('保存失败') && <button className="secondary" onClick={editor.retry}>重试保存</button>}</> : <div className="agent-notes-preview" aria-label="阶段摘要预览"><Markdown text={previewText || '目前还没有阶段摘要。'}/></div>}</div><footer>{!editing && <button className="secondary" onClick={() => setEditing(true)}>更正摘要</button>}<button className="primary" onClick={() => void finish()}>{editing ? '保存并返回' : '返回会话'}</button></footer></Modal>;
}
installFontSizeShortcuts();
createRoot(document.getElementById('root')!).render(<App/>);

interface SessionHandoffOption { id: string; title: string; createdAt: string; closedAt?: string; updatedAt: string; sha256: string; text: string; error?: string }
function linkedWeLinkSources(session: AgentSession, selectedIds: string[]) {
  const groups = new Map<string, WeLinkLinkedSource>();
  const selected = new Set(selectedIds);
  for (const source of session.sources) {
    const origin = source.welink;
    if (!origin || !selected.has(source.id) || source.hiddenFromComposer || source.supersededBy) continue;
    const key = weLinkConversationKey(origin.conversation);
    const group = groups.get(key) || { conversation: origin.conversation, messages: [], files: [] };
    if (origin.kind === 'file') group.files.push(origin.file);
    else group.messages.push(...origin.messageIds.map(id => ({ id })));
    groups.set(key, group);
  }
  return [...groups.values()];
}

function SessionHandoffPicker({ targetId, close, attached }: { targetId: string; close: () => void; attached: (source: SourceFile) => void }) {
  const [items, setItems] = useState<SessionHandoffOption[]>([]), [selectedId, setSelectedId] = useState(''), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const load = async () => { setLoading(true); setError(''); try { const next = await api.call<SessionHandoffOption[]>('handoff.list', { id: targetId }); setItems(next); setSelectedId(id => next.some(item => item.id === id) ? id : next[0]?.id || ''); } catch (e: any) { setError(uiErrorMessage(e)); } finally { setLoading(false); } };
  useEffect(() => { void load(); }, [targetId]);
  const selected = items.find(item => item.id === selectedId);
  return <Modal title="引用其他会话的阶段摘要" close={close} wide><div className="modal-body"><p className="agent-notes-explanation">选择自己在当前项目中的其他会话。摘要仅作个人会话参考；先核对，再选入下一条消息。成果整理不会直接读取这份会话间快照。</p>{error && <div className="inline-error" role="alert">{error} <ErrorLogLink message={error}/></div>}{loading ? <p className="muted">正在读取会话摘要…</p> : !items.length ? <p className="muted">这个项目还没有其他工作会话。</p> : <div className="session-handoff-picker"><div className="session-handoff-list" aria-label="可引用的会话">{items.map(item => <button key={item.id} className={item.id === selectedId ? 'selected' : ''} onClick={() => setSelectedId(item.id)}><b>{item.title}</b><small>{item.error ? '无法引用 · ' + item.error : (item.closedAt ? '已关闭' : '进行中') + ' · 摘要更新于 ' + new Date(item.updatedAt).toLocaleString('zh-CN')}</small></button>)}</div><div className="session-handoff-preview" aria-label="来源会话摘要预览">{selected && <><div className="muted small">来源会话：{selected.title}</div>{selected.error ? <p className="inline-error">{selected.error}</p> : <Markdown text={selected.text}/> }</>}</div></div>}</div><footer><button className="secondary" disabled={busy} onClick={close}>取消</button><button className="secondary" disabled={loading || busy} onClick={() => void load()}>刷新摘要</button><button className="primary" disabled={!selected || !!selected.error || busy || loading} onClick={async () => { if (!selected || selected.error) return; setBusy(true); setError(''); try { const source = await api.call<SourceFile>('handoff.attach', { id: targetId, sourceId: selected.id, sha256: selected.sha256 }); attached(source); } catch (e: any) { setError(uiErrorMessage(e)); } finally { setBusy(false); } }}>{busy ? '正在加入…' : '加入当前会话'}</button></footer></Modal>;
}

function ProjectJournalDialog({ id, close }: { id: string; close: () => void }) {
  const [value, setValue] = useState<{ text: string; path: string }>();
  const [error, setError] = useState(''), [loading, setLoading] = useState(false);
  const load = async () => { setLoading(true); setError(''); try { setValue(await api.call('journal.project', { id })); } catch (error: any) { setError(uiErrorMessage(error)); } finally { setLoading(false); } };
  useEffect(() => { void load(); }, [id]);
  return <Modal title="项目会话日志" close={close} wide><div className="modal-body"><p className="muted">每个未关闭的会话保留最近 5 轮。自动上下文只提供同一项目其他会话的变化；未分项目通过此处手动查看。详细摘要按需读取。</p>{error && <p className="inline-error">{error} <ErrorLogLink message={error}/></p>}{value ? <Markdown text={value.text}/> : <p>正在读取…</p>}</div><footer><button className="secondary" disabled={loading} onClick={() => void load()}>刷新日志</button><button className="primary" onClick={close}>关闭</button></footer></Modal>;
}
