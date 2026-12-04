import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { sortWeLinkMessages, weLinkConversationKey, weLinkFileKey, weLinkMessageSchema, type WeLinkPickedSource } from '../shared/welink';
import type { SourceFile } from '../shared/types';
import { freezeFile, hashFile } from './artifacts';
import { createWeLinkCli, type WeLinkCli } from './welink-cli';

const cli = createWeLinkCli();
const messageSnapshot = z.object({ messages: z.array(weLinkMessageSchema) });

export async function prepareWeLinkReferences(
  directory: string,
  selections: WeLinkPickedSource[],
  sources: SourceFile[],
  boundSpace: (groupId: string) => Promise<string | undefined>,
  downloader: Pick<WeLinkCli, 'withOneboxDownload'> = cli,
) {
  for (const { conversation, files } of selections) {
    if (files.length) {
      const bound = await boundSpace(conversation.id);
      if (!bound || files.some(file => file.spaceId !== bound)) throw new Error('群空间绑定已变化，请重新选择文件');
    }
  }
  await fs.mkdir(directory, { recursive: true });
  const staging = await fs.mkdtemp(path.join(directory, 'welink-'));
  const discard = () => fs.rm(staging, { recursive: true, force: true }).catch(() => {});
  const created: SourceFile[] = [], reused = new Set<SourceFile>();
  try {
    for (const { conversation: { kind, id, name }, messages, files } of selections) {
      const conversation = { kind, id, name };
      const key = weLinkConversationKey(conversation);
      const previous = sources.filter(source => !source.supersededBy && source.welink && weLinkConversationKey(source.welink.conversation) === key);
      const knownMessages = new Set<string>();
      const pickedMessages = new Map(messages.map(message => [message.id, message]));
      for (const source of previous) {
        const origin = source.welink!;
        if (origin.kind !== 'messages' || !origin.messageIds.some(id => pickedMessages.has(id))) continue;
        // A hidden snapshot may contain additional selections from its original turn.
        // Preserve that immutable history and create a new snapshot for the exact selection.
        if (source.hiddenFromComposer || !await hasWeLinkSnapshot(source)) continue;
        for (const id of origin.messageIds) knownMessages.add(id);
        reused.add(source);
      }
      const freshMessages = sortWeLinkMessages([...pickedMessages.values()].filter(message => !knownMessages.has(message.id)));
      if (freshMessages.length) {
        const sourceId = randomUUID(), localPath = path.join(staging, sourceId + '-messages.json');
        const body = JSON.stringify({ conversation, messages: freshMessages }, null, 2) + '\n';
        await fs.writeFile(localPath, body, { flag: 'wx', mode: 0o600 });
        created.push({
          id: sourceId, name, localPath, sourcePath: `welink:${key}/messages/${sourceId}`,
          sha256: createHash('sha256').update(body).digest('hex'), size: Buffer.byteLength(body), fetchedAt: new Date().toISOString(), userAttachment: true,
          welink: { kind: 'messages', conversation, messageIds: freshMessages.map(message => message.id) },
        });
      }
      for (const file of new Map(files.map(file => [weLinkFileKey(file), file])).values()) {
        const matching = previous.filter(source => source.welink?.kind === 'file' && weLinkFileKey(source.welink.file) === weLinkFileKey(file));
        let existing: SourceFile | undefined;
        for (const candidate of matching.reverse()) {
          if (await hasWeLinkSnapshot(candidate)) { existing = candidate; break; }
        }
        if (existing) { reused.add(existing); continue; }
        const source = await downloader.withOneboxDownload({ spaceId: file.spaceId, fileId: file.id }, local => freezeFile(local, staging));
        source.sourcePath = `welink:${key}/onebox/${weLinkFileKey(file)}`;
        source.userAttachment = true;
        source.welink = { kind: 'file', conversation, file: { ...file, name: source.name } };
        created.push(source);
      }
    }
    if (!created.length) await discard();
    return { created, reused: [...reused], discard };
  } catch (error) {
    await discard();
    throw error;
  }
}

async function hasWeLinkSnapshot(source: SourceFile) {
  try {
    return (await fs.stat(source.localPath)).size === source.size && await hashFile(source.localPath) === source.sha256;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export async function previewWeLinkReferences(sources: SourceFile[]): Promise<WeLinkPickedSource> {
  const conversation = sources[0]?.welink?.conversation;
  if (!conversation) throw new Error('WeLink 资料已移除');
  const messages = new Map<string, WeLinkPickedSource['messages'][number]>();
  const files = new Map<string, WeLinkPickedSource['files'][number]>();
  for (const source of sources) {
    const origin = source.welink;
    if (!origin || weLinkConversationKey(origin.conversation) !== weLinkConversationKey(conversation)) throw new Error('请选择同一 WeLink 对话的资料');
    if (origin.kind === 'file') { files.set(weLinkFileKey(origin.file), origin.file); continue; }
    if (!await hasWeLinkSnapshot(source)) throw new Error('WeLink 聊天快照已缺失或变化，请重新关联');
    for (const message of messageSnapshot.parse(JSON.parse(await fs.readFile(source.localPath, 'utf8'))).messages) messages.set(message.id, message);
  }
  return { conversation, messages: sortWeLinkMessages([...messages.values()]), files: [...files.values()] };
}
