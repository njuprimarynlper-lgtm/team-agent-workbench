import type { QuestionCommand, QuestionFile, QuestionList, QuestionMember, TeamQuestion } from '../shared/questions';
import { attachmentPath } from '../shared/attachments';
import type { GroupCommand } from '../shared/team-groups';
import type { ContentEdit, ContentMerge, ContentMetadata } from '../shared/content';
import type { SharedServerRoute } from '../shared/egress';
import type { AccountSnapshot } from '../shared/account-data';
import { SftpConnection } from './sftp';
import { LocalFileConnection } from './local-files';
import type { ConnectionProfile, RemoteBinding, TransferPhase } from '../shared/types';
import type { ProjectBrief } from '../shared/project-brief';
import type { AssignmentCreate, AssignmentStatusChange, AssignmentUpload } from '../shared/assignments';

export class SharedFiles {
  private backend: SftpConnection | LocalFileConnection;
  private projectAccess?: (id: string) => boolean;
  private operations = new Map<string, Set<Promise<unknown>>>();
  setProjectAccess(check: (id: string) => boolean) { this.projectAccess = check; }
  projectConnected(id: string) { return this.connected && (this.projectAccess?.(id) ?? true); }
  private assertProject(id: string) { if (!this.projectConnected(id)) throw new Error('此项目尚未连接中央节点。请打开项目同步状态，恢复同步；若节点已断开，请重新登录。'); }
  private async access<T>(binding: RemoteBinding, action: () => Promise<T>): Promise<T> {
    this.assertProject(binding.project.id);
    const jobs = this.operations.get(binding.project.id) || new Set<Promise<unknown>>();
    this.operations.set(binding.project.id, jobs);
    const job = action(); jobs.add(job);
    try { return await job; } finally { jobs.delete(job); if (!jobs.size) this.operations.delete(binding.project.id); }
  }
  async settleProject(id: string) { await Promise.allSettled([...(this.operations.get(id) || [])]); }
  constructor(private changed: () => void) { this.backend = new SftpConnection(() => this.changed()); }
  get profile() { return this.backend.profile; }
  get workspaces() { return this.backend.workspaces; }
  get workspace() { return this.backend.workspace; }
  get connected() { return this.backend.connected; }
  async connect(profile: ConnectionProfile, password: string, trust: (s: string) => Promise<boolean>) {
    this.disconnect(); this.backend = profile.mode === 'local' ? new LocalFileConnection(() => this.changed()) : new SftpConnection(() => this.changed());
    return this.backend.connect(profile, password, trust);
  }
  adoptConnection(source: SharedFiles) {
    if (source === this || !source.connected || !source.profile) throw new Error('中央节点连接不可用，请重新连接并验证成员身份');
    const profile = source.profile;
    this.disconnect(); this.backend = source.backend;
    source.changed = () => this.changed();
    source.backend = new SftpConnection(() => source.changed());
    return profile;
  }
  disconnect() { this.backend.disconnect(); }
  openEgressTunnel(host: string, port: number, signal: AbortSignal, expectedServer?: SharedServerRoute) {
    if (!(this.backend instanceof SftpConnection)) throw new Error('本地共享目录不支持中转，请登录共享服务器');
    if (expectedServer && this.profile && (this.profile.host.toLowerCase() !== expectedServer.host.toLowerCase() || this.profile.port !== expectedServer.port || this.profile.fingerprint !== expectedServer.fingerprint)) throw new Error('当前共享服务器与中转接入码不匹配，请登录接入码对应的服务器');
    return this.backend.openEgressTunnel(host, port, signal);
  }
  passwordStatus() { return this.backend.passwordStatus(); }
  changePassword(oldPassword: string, newPassword: string) { return this.backend.changePassword(oldPassword, newPassword); }
  accountData(write?: AccountSnapshot) { return this.backend.accountData(write); }
  submitUsage(report: import('../shared/member-usage').UsageReport) { return this.backend.submitUsage(report); }
  memberDirections(directions?: unknown) { return this.backend.memberDirections(directions); }
  accountFile(hash: string, local: string, upload: boolean) { return this.backend.accountFile(hash, local, upload); }
  channel(binding?: RemoteBinding) { if (binding) this.assertProject(binding.project.id); return this.backend.channel(binding); }
  binding(id: string) { return this.backend.binding(id); }
  verifyWorkspace(target: string) { return this.backend.verifyWorkspace(target); }
  loadManifest() { return this.backend.loadManifest(); }
  groupCommand(command: GroupCommand) { return this.backend.groupCommand(command); }
  createProject(name: string, groupName?: string, brief?: ProjectBrief, id?: string) { return this.backend.createProject(name, groupName, brief, id); }
  contentList(binding: RemoteBinding) { return this.access(binding, () => this.backend.contentList(binding)); }
  resultDirectories(binding: RemoteBinding, command?: import('../shared/result-directories').ResultDirectoryCommand) { return this.access(binding, () => this.backend.resultDirectories(binding, command)); }
  moveResults(binding: RemoteBinding, change: import('../shared/result-directories').ResultDirectoryMove) { return this.access(binding, () => this.backend.moveResults(binding, change)); }
  contentPublicationSupport(binding: RemoteBinding) { return this.access(binding, () => this.backend.contentPublicationSupport(binding)); }
  contentHistory(binding: RemoteBinding, id?: string, revision?: number, summary = false) { return this.access(binding, () => this.backend.contentHistory(binding, id, revision, summary)); }
  contentMerge(binding: RemoteBinding, change: ContentMerge) { return this.access(binding, () => this.backend.contentMerge(binding, change)); }
  questionRequest(binding: RemoteBinding, command?: QuestionCommand | 'members'): Promise<TeamQuestion[] | TeamQuestion | QuestionMember[]> { return this.access(binding, () => this.backend.questionRequest(binding, command)); }
  questionList(binding: RemoteBinding, cursor?: string, known?: Record<string, number>): Promise<QuestionList | TeamQuestion[]> {
    return this.access(binding, () => this.backend instanceof SftpConnection ? this.backend.questionList(binding, cursor, known) : this.backend.questionRequest(binding) as Promise<TeamQuestion[]>);
  }
  questionUpload(binding: RemoteBinding, questionId: string, sha256: string, local: string): Promise<Pick<QuestionFile, 'size' | 'sha256' | 'storage'>> {
    return this.access(binding, () => this.backend instanceof SftpConnection
      ? this.backend.questionUpload(binding, questionId, sha256, local) : this.backend.uploadAttachment(binding, local, sha256, () => {}));
  }
  questionPreview(binding: RemoteBinding, questionId: string, file: QuestionFile) {
    return this.access(binding, () => this.backend instanceof SftpConnection && file.storage === 'question'
      ? this.backend.questionFile(binding, questionId, file) : this.backend.preview(binding, attachmentPath({ ...binding, username: file.owner }, file.sha256), file.name));
  }
  questionDownload(binding: RemoteBinding, questionId: string, file: QuestionFile, local: string) {
    return this.access(binding, () => this.backend instanceof SftpConnection && file.storage === 'question'
      ? this.backend.questionFile(binding, questionId, file, local) : this.backend.download(binding, attachmentPath({ ...binding, username: file.owner }, file.sha256), local, () => {}, file));
  }
  assignmentMembers(binding: RemoteBinding) { return this.access(binding, () => this.backend.assignmentMembers(binding)); }
  assignmentList(binding: RemoteBinding) { return this.access(binding, () => this.backend.assignmentList(binding)); }
  assignmentCreate(binding: RemoteBinding, input: AssignmentCreate) { return this.access(binding, () => this.backend.assignmentCreate(binding, input)); }
  assignmentUpload(binding: RemoteBinding, taskId: string, file: AssignmentUpload, local: string) { return this.access(binding, () => this.backend.assignmentUpload(binding, taskId, file, local)); }
  assignmentDownload(binding: RemoteBinding, taskId: string, fileId: string, local: string) { return this.access(binding, () => this.backend.assignmentDownload(binding, taskId, fileId, local)); }
  assignmentStatus(binding: RemoteBinding, input: AssignmentStatusChange) { return this.access(binding, () => this.backend.assignmentStatus(binding, input)); }
  contentAdopt(binding: RemoteBinding, target: string) { return this.access(binding, () => this.backend.contentAdopt(binding, target)); }
  contentEdit(binding: RemoteBinding, change: ContentEdit) { return this.access(binding, () => this.backend.contentEdit(binding, change)); }
  contentReap(binding: RemoteBinding) { return this.access(binding, () => this.backend.contentReap(binding)); }
  contentReplace(binding: RemoteBinding, change: ContentEdit, file: string) { return this.access(binding, () => this.backend.contentReplace(binding, change, file)); }
  projectBrief(binding: RemoteBinding) { return this.access(binding, () => this.backend.projectBrief(binding)); }
  saveProjectBrief(binding: RemoteBinding, brief: ProjectBrief, revision: number) { return this.access(binding, () => this.backend.saveProjectBrief(binding, brief, revision)); }
  ensurePersonalFolder(binding: RemoteBinding, target: string) { return this.access(binding, () => this.backend.ensurePersonalFolder(binding, target)); }
  list(binding: RemoteBinding, target: string) { return this.access(binding, () => this.backend.list(binding, target)); }
  preview(binding: RemoteBinding, target: string, displayName?: string) { return this.access(binding, () => this.backend.preview(binding, target, displayName)); }
  uploadAttachment(binding: RemoteBinding, local: string, hash: string, progress: (bytes: number, total: number) => void, requestId?: string, phase?: (value: TransferPhase) => Promise<void> | void) { return this.access(binding, () => this.backend.uploadAttachment(binding, local, hash, progress, requestId, phase)); }
  downloadInfo(binding: RemoteBinding, target: string) { return this.access(binding, () => this.backend.downloadInfo(binding, target)); }
  download(binding: RemoteBinding, target: string, local: string, progress?: (bytes: number, total: number) => void, expected?: { sha256: string; size: number }) { return this.access(binding, () => this.backend.download(binding, target, local, progress, expected)); }
  upload(binding: RemoteBinding, local: string, target: string, progress: (bytes: number, total: number) => void, metadata?: ContentMetadata, hash?: string, requestId?: string, phase?: (value: TransferPhase) => Promise<void> | void) { return this.access(binding, () => this.backend.upload(binding, local, target, progress, metadata, hash, requestId, phase)); }
}
