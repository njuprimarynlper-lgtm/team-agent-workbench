import { z } from 'zod';
import { canFollowProjectDirectory, projectDirectoryKey } from './project-directory';
import type { AgentSession, ConnectionProfile, Settings } from './types';

export const projectFolderIdSchema = z.string().uuid();
export const projectFolderSchema = z.object({
  id: projectFolderIdSchema,
  parentId: projectFolderIdSchema.optional(),
  name: z.string().trim().min(1, '请输入文件夹名称').max(60).regex(/^[^\x00-\x1f\x7f]+$/, '文件夹名称不能包含控制字符'),
  path: z.string().trim().max(32768).optional(),
});

export const projectFolderInputSchema = projectFolderSchema.partial({ id: true }).extend({ projectId: z.string().min(1) });
export type ProjectFolder = z.infer<typeof projectFolderSchema>;
export type ProjectFolderInput = z.infer<typeof projectFolderInputSchema>;

export function projectFolders(settings: Settings, profile: ConnectionProfile, projectId: string): ProjectFolder[] {
  return settings.projectFolders?.[projectDirectoryKey(profile, projectId)] || [];
}

export function mergeProjectFolders(older: readonly ProjectFolder[] = [], current: readonly ProjectFolder[] = []) {
  return [...new Map([...older, ...current].map(folder => [folder.id, folder])).values()];
}

export function projectFolderTrail(folders: readonly ProjectFolder[], folderId?: string): ProjectFolder[] {
  const visited = new Set<string>();
  const trail: ProjectFolder[] = [];
  while (folderId && !visited.has(folderId)) {
    const folder = folders.find(item => item.id === folderId);
    if (!folder) break;
    trail.push(folder);
    visited.add(folderId);
    folderId = folder.parentId;
  }
  return trail.reverse();
}

export function projectFolderDirectory(folders: readonly ProjectFolder[], folderId?: string, projectPath?: string) {
  const source = projectFolderTrail(folders, folderId).reverse().find(folder => !!folder.path);
  return { path: source?.path || projectPath, folderId: source?.id };
}

export function canUseProjectFolder(session: AgentSession) {
  return session.purpose === 'work' && session.provider === 'codex' && !session.scheduledRun?.managed && canFollowProjectDirectory(session);
}
