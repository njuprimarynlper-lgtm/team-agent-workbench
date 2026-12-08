import { z } from 'zod';
import type { ModelOption } from './types';

const cardId = z.string().min(1).max(100).regex(/^[a-z0-9][a-z0-9._-]*$/);
const taskText = z.string().trim().min(1).max(16000);
const provider = z.enum(['codex', 'claude']);
export const claudeToolboxEfforts: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max'];
export const toolboxAgentChoice = z.object({
  provider, model: z.string().trim().min(1).max(200).optional(),
  effort: z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']).optional(),
}).strict().refine(choice => choice.provider !== 'claude' || !choice.effort || claudeToolboxEfforts.includes(choice.effort),
  { path: ['effort'], message: 'Claude Code 支持 low、medium、high、xhigh 和 max' });
export const toolboxAgentOptionsInput = z.object({ cardId: cardId.optional() }).strict();
export const toolboxAgentConfigureInput = toolboxAgentOptionsInput.extend({ choice: toolboxAgentChoice.nullable() });
export const toolboxAgentStartInput = z.object({ cardId, entryId: cardId, text: taskText, fileIds: z.array(z.uuid()).max(8), choice: toolboxAgentChoice.optional() }).strict();
export const toolboxAgentRunInput = z.object({ id: z.uuid() }).strict();
export const toolboxAgentFollowupInput = toolboxAgentRunInput.extend({ text: taskText });

export type ToolboxAgentChoice = z.infer<typeof toolboxAgentChoice>;
export const toolboxAgentProviders = provider.options;
export const toolboxAgentLabels = { codex: 'Codex', claude: 'Claude Code' } as const;
export const supportsToolboxAgent = (provider: string): provider is ToolboxAgentChoice['provider'] => Object.hasOwn(toolboxAgentLabels, provider);
export type ToolboxAgentOptions = {
  defaults: ToolboxAgentChoice;
  card?: ToolboxAgentChoice;
  providers: { id: ToolboxAgentChoice['provider']; label: string; models: ModelOption[]; error?: string }[];
};
export type ToolboxAgentFile = { id: string; name: string };
export type ToolboxAgentRun = {
  id: string; cardId: string; entryId: string; label: string; choice: ToolboxAgentChoice;
  status: 'running' | 'ready' | 'completed' | 'failed' | 'canceled' | 'interrupted';
  startedAt: string; finishedAt?: string; error?: string; progress?: string;
  messages: { role: 'user' | 'assistant'; text: string }[];
  files: ToolboxAgentFile[];
};
