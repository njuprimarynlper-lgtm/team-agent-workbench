import { z } from 'zod';

const key = z.string().min(1).max(100).regex(/^[a-z0-9][a-z0-9._-]*$/);
const label = z.string().trim().min(1).max(120);
const description = z.string().trim().max(2000);
export const toolboxMcpUrlSchema = z.string().trim().min(1).max(2048);
const toolName = z.string().min(1).max(128).regex(/^[A-Za-z0-9_.-]+$/);
const version = z.string().max(32).regex(/^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/);
const entryFields = { id: key, label };
const mcpEntry = z.object({ ...entryFields, type: z.literal('mcp'), transport: z.literal('streamable-http'), url: toolboxMcpUrlSchema, tool: toolName }).strict();
const skillEntry = z.object({ ...entryFields, type: z.literal('skill'), path: z.string().min(1).max(512), requires: z.array(key).max(16).default([]) }).strict();

const manifestV1 = z.object({
  schemaVersion: z.literal(1), id: key, name: label, version, description: description.optional(),
  entries: z.array(z.discriminatedUnion('type', [mcpEntry, skillEntry])).min(1).max(32),
}).strict().superRefine((manifest, ctx) => {
  const ids = new Set<string>(), mcpIds = new Set<string>();
  manifest.entries.forEach((entry, index) => {
    if (ids.has(entry.id)) ctx.addIssue({ code: 'custom', path: ['entries', index, 'id'], message: '工具入口编号重复' });
    ids.add(entry.id);
    if (entry.type === 'mcp') mcpIds.add(entry.id);
  });
  manifest.entries.forEach((entry, index) => {
    if (entry.type === 'skill' && entry.requires.some(id => !mcpIds.has(id))) ctx.addIssue({ code: 'custom', path: ['entries', index, 'requires'], message: 'Skill 依赖须引用同一清单的 MCP 入口' });
  });
});

const mcpServer = z.object({ id: z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/), url: toolboxMcpUrlSchema }).strict();
const manifestV2 = z.object({
  schemaVersion: z.literal(2), id: key, name: label, version, description: description.optional(),
  mcpServers: z.array(mcpServer).max(16).default([]),
}).strict().superRefine(({ mcpServers }, ctx) => {
  const ids = new Set<string>();
  mcpServers.forEach((server, index) => {
    if (ids.has(server.id)) ctx.addIssue({ code: 'custom', path: ['mcpServers', index, 'id'], message: 'MCP 服务编号重复' });
    ids.add(server.id);
  });
});

export const toolboxManifestSchema = z.discriminatedUnion('schemaVersion', [manifestV1, manifestV2]);
export type ToolboxPackageMcpServer = z.infer<typeof mcpServer>;

export const toolboxCardInput = z.object({ cardId: key });
export const toolboxMcpDiscoverInput = z.object({ url: toolboxMcpUrlSchema });
export const toolboxMcpAddInput = toolboxMcpDiscoverInput.extend({ tools: z.array(toolName).min(1).max(32) });
export const toolboxImportInput = z.object({ kind: z.enum(['manifest', 'skill']) });
export const toolboxRequestInput = z.object({ requestId: z.uuid() });
export const toolboxMcpRunInput = toolboxCardInput.extend({ entryId: key, requestId: z.uuid(), args: z.record(z.string(), z.unknown()) });
export const toolboxSkillUseInput = toolboxCardInput.extend({ entryId: key, sessionId: z.uuid(), text: z.string().trim().min(1).max(16000) });

export type ToolboxEntry = {
  id: string; label: string; error?: string;
} & ({
  type: 'mcp'; url: string; tool: string; description?: string; inputSchema?: Record<string, unknown>;
} | {
  type: 'skill'; name: string; description: string; requires: string[]; isolated?: true;
});
export type ToolboxCard = {
  id: string; name: string; version: string; description?: string; entries: ToolboxEntry[];
};
export type ToolboxRun = {
  id: string; cardId: string; entryId: string; label: string;
  status: 'running' | 'completed' | 'failed' | 'canceled' | 'interrupted';
  startedAt: string; finishedAt?: string; result?: unknown; error?: string;
};
