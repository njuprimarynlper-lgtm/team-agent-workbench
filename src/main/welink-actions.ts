import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { atomicJson } from '../core/store';
import { createWeLinkCli, type WeLinkCli } from '../core/welink-cli';
import type { Workbench } from '../core/workbench';
import { weLinkConversationIdentitySchema, weLinkConversationKey, weLinkConversationSchema } from '../shared/welink';

const localSessionId = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(?:-[1-5])?$/i);
const numericId = z.string().regex(/^[1-9]\d{0,19}$/);
const oneboxFolderId = z.union([numericId, z.literal('0')]);
const pageSize = z.number().int().min(1).max(100).optional();
const session = z.object({ id: localSessionId });
const group = session.extend({ groupId: numericId });
const search = session.extend({ query: z.string().trim().max(200) });
const messages = session.extend({
  conversation: weLinkConversationIdentitySchema,
  before: numericId.optional(),
  limit: pageSize,
});
const saveConversation = session.extend({ conversation: weLinkConversationSchema });
const removeConversation = session.extend({ conversation: weLinkConversationIdentitySchema });
const conversationsFileSchema = z.object({ version: z.literal(1), conversations: z.array(weLinkConversationSchema) });
const verify = group.extend({ input: z.string().trim().min(1).max(1500) });
const bind = group.extend({ token: z.uuid() });
const directory = group.extend({
  spaceId: numericId,
  folderId: oneboxFolderId.optional(),
  offset: z.number().int().nonnegative().optional(),
  limit: pageSize,
});

const bindingSchema = z.object({ owner: z.string(), groupId: numericId, spaceId: numericId });
const bindingFileSchema = z.object({ version: z.literal(1), bindings: z.array(bindingSchema) });
type Binding = z.infer<typeof bindingSchema>;
type BindingWorkbench = Pick<Workbench, 'store' | 'memberUsageOwner' | 'accountEpoch'>;
type Review = { token: string; owner: string; epoch: number; spaceId: string; expiresAt: number };
type ReadCli = Pick<WeLinkCli, 'searchConversations' | 'listMessages' | 'listOnebox'>;
type WeLinkActionOptions = { cli?: ReadCli; appDataRoot?: string };

export const welinkCli = createWeLinkCli();
const reviews = new WeakMap<Workbench, Map<string, Review>>();
const fileWrites = new Map<string, Promise<unknown>>();
const reviewTtlMs = 5 * 60 * 1000;

function bindingOwner(workbench: BindingWorkbench) {
  const owner = workbench.memberUsageOwner();
  return owner ? createHash('sha256').update(owner).digest('hex') : 'local';
}

function bindingFile(workbench: BindingWorkbench) {
  return path.resolve(workbench.store.root, 'welink-group-spaces.json');
}

async function readBindings(file: string): Promise<Binding[]> {
  try {
    return bindingFileSchema.parse(JSON.parse(await fs.readFile(file, 'utf8'))).bindings;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error('群空间绑定记录无法读取，原文件已保留，请查看日志', { cause: error });
  }
}

function serializeWrite<T>(file: string, write: () => Promise<T>): Promise<T> {
  const key = process.platform === 'win32' ? file.toLowerCase() : file;
  const next = (fileWrites.get(key) || Promise.resolve()).catch(() => {}).then(write);
  fileWrites.set(key, next);
  const release = () => { if (fileWrites.get(key) === next) fileWrites.delete(key); };
  void next.then(release, release);
  return next;
}

async function readSavedConversations(file: string) {
  try {
    return conversationsFileSchema.parse(JSON.parse(await fs.readFile(file, 'utf8'))).conversations;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error('已保存的 WeLink 对话无法读取，原文件已保留，请查看日志', { cause: error });
  }
}

function accountChanged() {
  return new Error('当前账号已改变，请重新打开 WeLink 资料选择');
}

export async function getWeLinkGroupSpace(workbench: BindingWorkbench, groupId: string) {
  const validGroupId = numericId.parse(groupId);
  const epoch = workbench.accountEpoch;
  const owner = bindingOwner(workbench);
  const bindings = await readBindings(bindingFile(workbench));
  if (workbench.accountEpoch !== epoch || bindingOwner(workbench) !== owner) throw accountChanged();
  const found = bindings.find(binding => binding.owner === owner && binding.groupId === validGroupId);
  return found ? { spaceId: found.spaceId } : null;
}

export function parseWeLinkGroupSpace(value: string) {
  const input = value.trim();
  if (numericId.safeParse(input).success) return input;
  const url = URL.parse(input);
  if (url?.protocol === 'https:' && !url.username && !url.password && !url.port && !url.search) {
    if (url.hostname === 'clouddrive.huawei.com' && /^\/[fp]\//.test(url.pathname)) {
      throw new Error('这是单文件分享链接，请粘贴群空间首页网址');
    }
    if (url.hostname === 'onebox.huawei.com' && url.pathname === '/') {
      const spaceId = /^#\/?eSpaceGroupFile\/1\/0\/([1-9]\d{0,19})\/?$/.exec(url.hash)?.[1];
      if (spaceId) return spaceId;
    }
  }
  throw new Error('请输入群空间首页的完整网址，或纯数字空间 ID');
}

function pendingReviews(workbench: Workbench) {
  let pending = reviews.get(workbench);
  if (!pending) reviews.set(workbench, pending = new Map());
  const now = Date.now();
  for (const [key, review] of pending) if (review.expiresAt <= now) pending.delete(key);
  return pending;
}

export async function handleWeLinkAction(action: string, raw: unknown, workbench: Workbench,
  { cli = welinkCli, appDataRoot = workbench.store.root }: WeLinkActionOptions = {}): Promise<unknown> {
  const { id } = session.parse(raw);
  const epoch = workbench.accountEpoch;
  const owner = bindingOwner(workbench);
  const currentSession = () => {
    if (workbench.accountEpoch !== epoch || bindingOwner(workbench) !== owner) throw accountChanged();
    workbench.welinkSession(id);
  };
  currentSession();

  let value: unknown;
  switch (action) {
    case 'welink.listSavedConversations':
      value = await readSavedConversations(path.resolve(appDataRoot, 'welink-conversations.json'));
      break;
    case 'welink.saveConversation':
    case 'welink.removeSavedConversation': {
      const add = action === 'welink.saveConversation' ? saveConversation.parse(raw).conversation : undefined;
      const key = weLinkConversationKey(add ?? removeConversation.parse(raw).conversation);
      const file = path.resolve(appDataRoot, 'welink-conversations.json');
      value = await serializeWrite(file, async () => {
        const saved = await readSavedConversations(file);
        currentSession();
        const index = saved.findIndex(item => weLinkConversationKey(item) === key);
        if (index >= 0) {
          if (add) saved[index] = add;
          else saved.splice(index, 1);
        } else if (add) saved.push(add);
        else return saved;
        await atomicJson(file, { version: 1, conversations: saved });
        return saved;
      });
      break;
    }
    case 'welink.searchConversations': {
      const { query } = search.parse(raw);
      const results = await Promise.all((['group', 'person'] as const).map(kind => cli.searchConversations({ query, kind })));
      value = results.flat();
      break;
    }
    case 'welink.listMessages':
      value = await cli.listMessages(messages.parse(raw));
      break;
    case 'welink.getGroupSpace':
      value = await getWeLinkGroupSpace(workbench, group.parse(raw).groupId);
      break;
    case 'welink.verifyGroupSpace': {
      const { groupId, input } = verify.parse(raw);
      const spaceId = parseWeLinkGroupSpace(input);
      const root = await cli.listOnebox({ spaceId, limit: 50 });
      currentSession();
      const token = randomUUID();
      const key = JSON.stringify([id, groupId]);
      pendingReviews(workbench).set(key, { token, owner, epoch, spaceId, expiresAt: Date.now() + reviewTtlMs });
      value = { spaceId, root, token };
      break;
    }
    case 'welink.bindGroupSpace': {
      const { groupId, token } = bind.parse(raw);
      const file = bindingFile(workbench);
      const key = JSON.stringify([id, groupId]);
      value = await serializeWrite(file, async () => {
        currentSession();
        const pending = pendingReviews(workbench);
        const review = pending.get(key);
        if (!review || review.token !== token || review.owner !== owner || review.epoch !== epoch) {
          throw new Error('群空间核对已失效，请重新核对目录');
        }
        const bindings = await readBindings(file);
        currentSession();
        if (review.expiresAt <= Date.now() || pending.get(key) !== review) throw new Error('群空间核对已失效，请重新核对目录');
        const prior = bindings.find(binding => binding.owner === owner && binding.groupId === groupId);
        if (prior && prior.spaceId !== review.spaceId) throw new Error('这个群已绑定其他群空间，请重新打开群空间');
        if (!prior) {
          await atomicJson(file, { version: 1, bindings: [...bindings, { owner, groupId, spaceId: review.spaceId }] });
        }
        if (pending.get(key) === review) pending.delete(key);
        return { spaceId: review.spaceId };
      });
      break;
    }
    case 'welink.listOnebox': {
      const { groupId, spaceId, folderId, offset, limit } = directory.parse(raw);
      const binding = await getWeLinkGroupSpace(workbench, groupId);
      currentSession();
      if (binding?.spaceId !== spaceId) throw new Error('请先核对并绑定此群的群空间');
      value = await cli.listOnebox({ spaceId, folderId, offset, limit });
      break;
    }
    default:
      throw new Error('此 WeLink 操作不可用');
  }
  currentSession();
  return value;
}
