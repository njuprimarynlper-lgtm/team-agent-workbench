import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { findWindowsCliOnPath, isFile } from './cli-path';

export type WeLinkConversationKind = 'group' | 'person';
export type WeLinkConversation = { id: string; kind: WeLinkConversationKind; name: string; description?: string };
export type WeLinkMessage = { id: string; sender: string; senderName?: string; text: string; timestamp?: string; type?: string };
export type WeLinkMessagePage = { messages: WeLinkMessage[]; nextCursor?: string };
export type WeLinkOneboxEntry = { id: string; name: string; kind: 'file' | 'folder'; size?: number; updatedAt?: string };
export type WeLinkOneboxPage = { spaceId: string; folderId: string; entries: WeLinkOneboxEntry[]; nextOffset?: number };

type CliRun = (args: string[], timeout?: number, signal?: AbortSignal) => Promise<string>;
type Fields = Record<string, unknown>;
type JsonSource = { source?: string };

const exec = promisify(execFile);
const accountPattern = /^[a-z0-9][a-z0-9_.@-]{0,127}$/i;
const directHosts = ['open.inner.welink.huawei.com', 'weem-ai.his.huawei.com', 'clouddrive.huawei.com', 'clouddrive-kwe.huawei.com', 'onebox.huawei.com'];
const invalidResponse = () => new WeLinkCliError('unsupported', 'WeLink CLI 返回的数据无法读取，请更新客户端后重试');

export async function findWeLinkExecutable() {
  if (process.platform !== 'win32') return 'welink-cli';
  const installed = process.env.LOCALAPPDATA
    && path.join(process.env.LOCALAPPDATA, 'WeLinkCLI', 'npm-global', 'node_modules', '@welink', 'welink-cli', 'welink-cli.exe');
  const bundled = process.resourcesPath
    && path.join(process.resourcesPath, 'providers', 'welink', 'welink-cli.exe');
  for (const candidate of [installed, bundled]) {
    if (candidate && await isFile(candidate)) return candidate;
  }
  return findWindowsCliOnPath('welink-cli', process.env, process.cwd(), file => path.extname(file).toLowerCase() !== '.exe');
}

export function weLinkCliEnvironment() {
  const env = { ...process.env };
  const bypass: string[] = [];
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() !== 'no_proxy') continue;
    bypass.push(...(env[key] || '').split(',').map(part => part.trim()).filter(Boolean));
    delete env[key];
  }
  // Leave the workbench's proxy settings intact. The CLI accesses these internal hosts directly.
  const noProxy = [...new Set([...bypass, ...directHosts])].join(',');
  return { ...env, NO_PROXY: noProxy, ...(process.platform === 'win32' ? {} : { no_proxy: noProxy }) };
}

type WeLinkCliFailure = 'login-required' | 'unavailable' | 'forbidden' | 'network' | 'unsupported' | 'qr-unreadable' | 'failed';

export class WeLinkCliError extends Error {
  readonly code?: 'WELINK_LOGIN_REQUIRED';

  constructor(readonly reason: WeLinkCliFailure, message: string) {
    super(message);
    if (reason === 'login-required') this.code = 'WELINK_LOGIN_REQUIRED';
  }
}

export function weLinkCommandFailure(diagnostic = '', code?: unknown) {
  if (code === 'ENOENT') return new WeLinkCliError('unavailable', '找不到 WeLink CLI，请先安装 WeLink CLI');
  if (String(code) === '403' || /permission denied|access denied|forbidden|无权限|\bstatus[: ]+403\b/i.test(diagnostic)) {
    return new WeLinkCliError('forbidden', '当前 WeLink 账号没有权限读取此内容');
  }
  if (String(code) === '401') return new WeLinkCliError('login-required', 'WeLink CLI 登录已失效，请重新登录后重试');
  if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return new WeLinkCliError('failed', 'WeLink CLI 返回的数据过大，请缩小查询范围');
  if (code === 'ETIMEDOUT' || /timed? ?out|timeout|failed to connect|network error|econn|curl error|failure when receiving data|could not resolve|certificate (?:problem|verify failed)|\bstatus[: ]+5\d\d\b|连接.*失败|网络错误/i.test(diagnostic)) {
    return new WeLinkCliError('network', '连接 WeLink 失败，请检查网络后重试');
  }
  if (/not (?:logged in|authenticated)|unauthori[sz]ed|(?:login|authentication) required|(?:access |refresh )?token (?:has )?(?:expired|invalid)|refresh token (?:is )?(?:invalid|missing)|please run[: ]+['"]?welink-cli auth login|登录.*(?:失效|过期)|\bstatus[: ]+401\b/i.test(diagnostic)) {
    return new WeLinkCliError('login-required', 'WeLink CLI 登录已失效，请重新登录后重试');
  }
  if (/unknown (?:command|subcommand|option)|unrecognized (?:command|option)|the following arguments were not expected/i.test(diagnostic)) {
    return new WeLinkCliError('unsupported', '当前 WeLink CLI 版本不支持此操作，请更新后重试');
  }
  return new WeLinkCliError('failed', 'WeLink CLI 无法完成此操作，请重试');
}

export async function runWeLinkCli(args: string[], timeout = 20_000, signal?: AbortSignal) {
  const executable = await findWeLinkExecutable();
  if (!executable) throw weLinkCommandFailure('', 'ENOENT');
  try {
    const { stdout } = await exec(executable, args, {
      env: weLinkCliEnvironment(), windowsHide: true, timeout, signal, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8',
    });
    return stdout;
  } catch (cause) {
    const error = cause as { stdout?: string; stderr?: string; code?: unknown; killed?: boolean };
    // Process errors can include search terms, messages and local paths. Expose categorized errors only.
    if (error.killed && typeof error.code !== 'string') throw weLinkCommandFailure('', 'ETIMEDOUT');
    throw weLinkCommandFailure((error.stderr || '') + '\n' + (error.stdout || ''), error.code);
  }
}

function fields(value: unknown): Fields | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Fields : undefined;
}

function string(value: unknown) {
  return typeof value === 'string' ? value : '';
}

function integer(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}

function parseReply(output: string): Fields {
  // Node 22+ exposes the original numeric token, before JSON.parse rounds 64-bit IDs.
  const unround = (_key: string, value: unknown, context?: JsonSource) => {
    if (typeof value === 'number' && !Number.isSafeInteger(value) && context?.source && /^-?\d+$/.test(context.source)) {
      return context.source;
    }
    return value;
  };
  const start = output.search(/^\s*\{/m);
  let reply: Fields | undefined;
  if (start >= 0) {
    try {
      reply = fields(JSON.parse(output.slice(start).trim(), unround));
    } catch {
      throw invalidResponse();
    }
  }
  if (reply) {
    checkServiceFailure(reply);
    return reply;
  }
  const failure = weLinkCommandFailure(output.split(/\r?\n/).filter(line => /^(?:error|failed):?\s/i.test(line.trim())).join('\n'));
  if (failure.reason !== 'failed') throw failure;
  throw invalidResponse();
}

function stringId(value: unknown) {
  return typeof value === 'string' ? value : integer(value)?.toString() || '';
}

function isNumericId(value: unknown, rootAllowed = false): value is string {
  return typeof value === 'string' && (/^[1-9]\d{0,19}$/.test(value) || (rootAllowed && value === '0'));
}

function requireNumericId(value: unknown, label: string, rootAllowed = false) {
  if (isNumericId(value, rootAllowed)) return value;
  throw new Error('无效的 WeLink ' + label);
}

function pageLimit(value = 20) {
  if (!Number.isInteger(value) || value < 1 || value > 100) throw new Error('每页最多读取 100 条 WeLink 记录');
  return value;
}

function rows(value: unknown): Fields[] {
  if (!Array.isArray(value)) throw invalidResponse();
  return value.map(entry => {
    const row = fields(entry);
    if (!row) throw invalidResponse();
    return row;
  });
}

function assertCode(reply: Fields, success: string, codeKey = 'code', detailKey = 'message') {
  if (String(reply[codeKey]) !== success) throw weLinkCommandFailure(string(reply[detailKey]), reply[codeKey]);
}

function checkServiceFailure(reply: Fields) {
  const code = reply.resultCode ?? reply.code ?? reply.errorCode;
  const detail = string(reply.resultContext ?? reply.message ?? reply.errorMessage);
  if (String(code) === '401' || String(code) === '403') throw weLinkCommandFailure(detail, code);
  if (code !== undefined && String(code) !== '0' && String(code) !== '200' && detail) {
    const failure = weLinkCommandFailure(detail, code);
    if (failure.reason !== 'failed') throw failure;
  }
}

function timestamp(value: unknown) {
  const epoch = integer(value);
  if (epoch === undefined || epoch < 1) return;
  const date = new Date(epoch < 100_000_000_000 ? epoch * 1000 : epoch);
  if (Number.isFinite(date.getTime())) return date.toISOString();
}

function messageText(type: string, content: string) {
  if (!type || type === 'TEXT_MSG') return content;
  if (type === 'FILE_MSG') {
    // The CLI returns a framed, pipe-delimited transport record. Field four is the displayed file name.
    const framed = /^\/:um_begin\{([\s\S]*)\}\/:um_end$/.exec(content);
    const name = framed?.[1].split('|')[3]?.trim();
    return name || '[文件]';
  }
  if (type === 'CARD_MSG') {
    try {
      const card = fields(JSON.parse(content));
      return string(card?.title).trim() || string(card?.titleEn).trim() || '[卡片]';
    } catch {
      return '[卡片]';
    }
  }
  if (type === 'IMAGESPAN_MSG') {
    // The formatted image is an inline transport record. Keep the surrounding human-written text.
    const text = content.replace(/\/:um_begin\{[^{}]*\}\/:um_end/g, '').trim();
    return text && text !== content.trim() && !/\/:um_(?:begin|end)/.test(text) ? text : '[图片]';
  }
  if (type === 'PICTURE_MSG') return '[图片]';
  if (type === 'VOICE_MSG' || type === 'SOUND_MSG') return '[语音]';
  if (type === 'VIDEO_MSG') return '[视频]';
  return '[WeLink 消息]';
}

export class WeLinkCli {
  constructor(private readonly run: CliRun = runWeLinkCli) {}

  async verifyLogin(signal: AbortSignal): Promise<void> {
    const status = await this.run(['auth', 'status'], 5_000, signal);
    if (/^\s*(?:status:\s*)?not (?:authenticated|logged in)\b/im.test(status)) {
      throw weLinkCommandFailure('Not authenticated');
    }
    // Status reports the cached credential, which may have expired or need refresh.
    const reply = parseReply(await this.run(['im', 'query-recent-conversation', '--count', '1'], 15_000, signal));
    if (reply.resultCode !== undefined) {
      assertCode(reply, '0', 'resultCode', 'resultContext');
      return;
    }
    const error = fields(reply.error);
    const code = error?.error_code;
    if (typeof code !== 'string' && typeof code !== 'number') throw invalidResponse();
    if (code !== 'IM.0000') throw weLinkCommandFailure(string(error?.error_msg), code);
    if (!Array.isArray(reply.conversation_info)) throw invalidResponse();
  }

  async searchConversations(input: { query: string; kind: WeLinkConversationKind; limit?: number }): Promise<WeLinkConversation[]> {
    const query = input.query.trim();
    if (!query) return [];
    if (query.length > 200 || query.includes('\0')) throw new Error('无效的 WeLink 搜索词');
    const limit = pageLimit(input.limit);
    const kind = input.kind;
    if (kind !== 'person' && kind !== 'group') throw new Error('无效的 WeLink 会话类型');
    const reply = parseReply(await this.run(['search', kind, '--text=' + query, '--page-size', String(limit)]));
    const signature = fields(reply['verify-sign']);
    if (signature) {
      const detail = string(signature.message);
      if (String(signature.code) === '401' && /(?:invalid|failed|bad) sign(?:ature)?\b|sign(?:ature)? (?:verification |validation )?(?:failed|invalid)/i.test(detail)) {
        throw weLinkCommandFailure(detail);
      }
      assertCode(signature, '200');
    }
    const group = kind === 'group';
    const payload = fields(reply[group ? 'search_group_cli' : 'search_cli_person']);
    if (!payload) throw invalidResponse();
    assertCode(payload, '200');
    const conversations = rows(payload.data).flatMap(row => {
      const id = stringId(group ? row.groupId : row.welinkId).trim();
      if (group ? !isNumericId(id) : !accountPattern.test(id)) return [];
      const name = group ? string(row.groupName) || string(row.groupNameEn)
        : string(row.chineseName) || string(row.englishName);
      const description = group ? string(row.remark) : [string(row.employeeNumber), string(row.departmentName) || string(row.deptName)].filter(Boolean).join(' · ');
      return [{ id, kind, name: name.trim() || id, description: description.trim() || undefined }];
    });
    return [...new Map(conversations.map(item => [item.id, item])).values()];
  }

  // Match account IDs because CLI contact results can be incomplete or returned in a different order.
  private async fillSenderNames(messages: WeLinkMessage[]) {
    const accounts = new Set(messages.map(message => message.sender.toLowerCase()).filter(account => accountPattern.test(account)));
    if (!accounts.size) return;
    try {
      const reply = parseReply(await this.run(['contact', 'detail', ...accounts], 5_000));
      assertCode(reply, '0');
      const names = new Map<string, string>();
      for (const contact of rows(reply.users)) {
        const account = string(contact.personAccount).toLowerCase();
        const name = string(contact.chineseName).trim() || string(contact.englishName).trim();
        if (accounts.has(account) && name) names.set(account, name);
      }
      for (const message of messages) {
        const name = names.get(message.sender.toLowerCase());
        if (name) message.senderName = name;
      }
    } catch {
      // Sender names are optional. Keep the history and original account IDs when directory lookup fails.
    }
  }

  async listMessages(input: { conversation: Pick<WeLinkConversation, 'id' | 'kind'>; before?: string; limit?: number }): Promise<WeLinkMessagePage> {
    const { id, kind } = input.conversation;
    if (kind !== 'person' && kind !== 'group') throw new Error('无效的 WeLink 会话类型');
    const group = kind === 'group';
    if (group) requireNumericId(id, '群聊 ID');
    else if (typeof id !== 'string' || !accountPattern.test(id)) throw new Error('无效的 WeLink 联系人账号');
    const limit = pageLimit(input.limit);
    const before = input.before === undefined ? '0' : requireNumericId(input.before, '消息 ID');
    const reply = parseReply(await this.run([
      'im', 'query-history-message', group ? '--group-id' : '--user-account', id,
      '--query-count', String(limit), '--message-id', before, '--query-direction', '0',
    ]));
    assertCode(reply, '0', 'resultCode', 'resultContext');
    const data = fields(reply.respData);
    if (!data) throw invalidResponse();
    const records = data.chatInfo === undefined && data.msgTotalCount === 0 ? [] : rows(data.chatInfo);
    const messages = new Map<string, WeLinkMessage>();
    const cursor = BigInt(before);
    for (const row of records) {
      const id = stringId(row.msgId);
      if (!isNumericId(id)) throw invalidResponse();
      if (cursor !== 0n && BigInt(id) >= cursor) continue;
      const type = string(row.contentType);
      messages.set(id, { id, sender: string(row.sender), text: messageText(type, string(row.content)), timestamp: timestamp(row.serverSendTime), type: type || undefined });
    }
    const page = [...messages.values()];
    const nextCursor = records.length >= limit ? page.at(-1)?.id : undefined;
    await this.fillSenderNames(page);
    return { messages: page, nextCursor };
  }

  async listOnebox(input: { spaceId: string; folderId?: string; offset?: number; limit?: number }): Promise<WeLinkOneboxPage> {
    const spaceId = requireNumericId(input.spaceId, '空间 ID');
    const folderId = requireNumericId(input.folderId ?? '0', '目录 ID', true);
    const offset = input.offset ?? 0;
    const limit = pageLimit(input.limit);
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('无效的 WeLink 目录页码');
    const reply = parseReply(await this.run([
      'onebox', 'folder-list', '--space-id', spaceId, '--folder-id', folderId, '--limit', String(limit), '--offset', String(offset),
    ]));
    const total = integer(reply.totalCount);
    if (total === undefined || total < 0) throw invalidResponse();
    const files = rows(reply.files);
    const folders = rows(reply.folders);
    const entry = (row: Fields, kind: WeLinkOneboxEntry['kind']): WeLinkOneboxEntry => {
      const id = stringId(row.id);
      const name = string(row.name);
      if (!isNumericId(id) || !name) throw invalidResponse();
      return { id, name, kind, size: kind === 'file' ? integer(row.size) : undefined, updatedAt: timestamp(row.modifiedAt) };
    };
    const entries = [...folders.map(row => entry(row, 'folder')), ...files.map(row => entry(row, 'file'))];
    const next = offset + entries.length;
    if (!entries.length && offset < total) throw invalidResponse();
    return { spaceId, folderId, entries, nextOffset: next < total ? next : undefined };
  }

  async withOneboxDownload<T>(input: { spaceId: string; fileId: string }, useFile: (file: string) => Promise<T>): Promise<T> {
    const spaceId = requireNumericId(input.spaceId, '空间 ID');
    const fileId = requireNumericId(input.fileId, '文件 ID');
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'team-agent-welink-'));
    try {
      await this.run([
        'onebox', 'file-download', '--space-id', spaceId, '--file-id', fileId, '--output', directory,
      ], 120_000);
      const files = await fs.readdir(directory, { withFileTypes: true });
      if (files.length !== 1 || !files[0].isFile()) throw new Error('WeLink CLI 没有下载可用的文件');
      return await useFile(path.join(directory, files[0].name));
    } finally {
      // The attachment consumer may have already committed its local state when cleanup runs.
      await fs.rm(directory, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    }
  }
}

export function createWeLinkCli() {
  return new WeLinkCli();
}
