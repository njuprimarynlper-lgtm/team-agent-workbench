import { z } from 'zod';

export type WeLinkAuthState =
  | { state: 'authenticated' | 'login-required' | 'starting' | 'verifying' | 'expired' | 'cancelled' }
  | { state: 'qr'; matrix: string[]; expiresAt: number }
  | { state: 'error'; reason: 'unavailable' | 'forbidden' | 'network' | 'unsupported' | 'qr-unreadable' | 'busy' | 'failed' };

const numericId = z.string().regex(/^[1-9]\d{0,19}$/);
const label = z.string().trim().min(1).max(500).regex(/^[^\r\n\u0000]+$/);
const groupConversation = z.object({ kind: z.literal('group'), id: numericId });
const personConversation = z.object({ kind: z.literal('person'), id: z.string().regex(/^[a-z0-9][a-z0-9_.@-]{0,127}$/i) });
const conversationDetails = { name: label, description: z.string().max(5_000).optional() };
export const weLinkConversationIdentitySchema = z.discriminatedUnion('kind', [groupConversation, personConversation]);
export const weLinkConversationSchema = z.discriminatedUnion('kind', [
  groupConversation.extend(conversationDetails),
  personConversation.extend(conversationDetails),
]);
export const weLinkMessageSchema = z.object({
  id: numericId,
  sender: z.string().max(500),
  senderName: z.string().max(500).optional(),
  text: z.string().max(250_000),
  timestamp: z.iso.datetime().optional(),
  type: z.string().max(100).optional(),
});
const fileSchema = z.object({
  id: numericId,
  spaceId: numericId,
  folderId: z.union([numericId, z.literal('0')]).optional(),
  name: label,
  path: z.string().min(1).max(4_096),
});
const pickedSourceSchema = z.object({
  conversation: weLinkConversationSchema,
  messages: z.array(weLinkMessageSchema).max(300),
  files: z.array(fileSchema).max(100),
}).refine(value => value.messages.length > 0 || value.files.length > 0, '请选择消息或文件')
  .refine(value => value.conversation.kind === 'group' || !value.files.length, '联系人对话没有群空间文件');
export const weLinkAttachSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(?:-[1-5])?$/i),
  sources: z.array(pickedSourceSchema).min(1).max(40),
})
  .refine(({ sources }) => {
    const keys = sources.map(source => weLinkConversationKey(source.conversation));
    return new Set(keys).size === keys.length;
  }, 'WeLink 对话重复');

export type WeLinkPickedSource = z.infer<typeof pickedSourceSchema>;
export type WeLinkConversation = WeLinkPickedSource['conversation'];
export type WeLinkLinkedSource = {
  conversation: WeLinkConversation;
  messages: Pick<WeLinkPickedSource['messages'][number], 'id'>[];
  files: Pick<WeLinkPickedSource['files'][number], 'spaceId' | 'id'>[];
};
export type WeLinkOrigin = { conversation: WeLinkConversation } & (
  { kind: 'messages'; messageIds: string[] } |
  { kind: 'file'; file: WeLinkPickedSource['files'][number] }
);

export function weLinkConversationKey(conversation: Pick<WeLinkConversation, 'kind' | 'id'>) {
  return `${conversation.kind}/${conversation.id}`;
}

export function weLinkFileKey(file: Pick<WeLinkPickedSource['files'][number], 'spaceId' | 'id'>) {
  return `${file.spaceId}/${file.id}`;
}

export function sortWeLinkMessages(messages: WeLinkPickedSource['messages']) {
  return messages.sort((a, b) => {
    const time = (a.timestamp || '').localeCompare(b.timestamp || '');
    return time || a.id.length - b.id.length || a.id.localeCompare(b.id);
  });
}
