import fs from 'node:fs/promises';
import path from 'node:path';
import type { AgentCapabilityCatalog, AgentCapabilitySelection } from '../shared/types';
import type { Workbench } from './workbench';

const { CORE_SCHEMA, load } = require('js-yaml') as {
  CORE_SCHEMA: unknown; load(text: string, options: { schema: unknown }): unknown;
};

export interface ToolboxSkill { name: string; description: string; directory: string }
export interface ToolboxSkillMcp { url: string; tool: string }

const MAX_FRONTMATTER_BYTES = 64 * 1024;
const skillName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const samePath = (a: string, b: string) => path.relative(a, b) === '';

async function skillFile(directory: string) {
  const file = await fs.realpath(path.join(directory, 'SKILL.md')).catch(() => '');
  const relative = file ? path.relative(directory, file) : '';
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)
    || !(await fs.stat(file).catch(() => undefined))?.isFile()) {
    throw new Error('Skill 目录必须包含目录内的 SKILL.md 普通文件');
  }
  return file;
}

async function loadFrontmatter(file: string): Promise<Record<string, unknown>> {
  const handle = await fs.open(file, 'r').catch(() => { throw new Error('无法读取 SKILL.md'); });
  try {
    const { size } = await handle.stat();
    const bytes = Buffer.alloc(MAX_FRONTMATTER_BYTES);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    // Locate the delimiters before decoding YAML, so an unread or partial Markdown body cannot affect the metadata.
    const prefix = bytes.subarray(0, length).toString('latin1');
    const opening = /^(?:\xEF\xBB\xBF)?---[ \t]*\r?\n/.exec(prefix);
    const closing = opening && /^---[ \t]*(?:\r?\n|(?![\s\S]))/m.exec(prefix.slice(opening[0].length));
    if (!opening || !closing || (!closing[0].endsWith('\n') && size > length)) {
      throw new Error('SKILL.md 开头缺少完整的 YAML 元数据');
    }
    try {
      const header = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(opening[0].length, opening[0].length + closing.index));
      const fields = load(header, { schema: CORE_SCHEMA });
      if (!fields || Array.isArray(fields) || typeof fields !== 'object') throw new Error();
      return fields as Record<string, unknown>;
    } catch {
      throw new Error('SKILL.md 的 YAML 元数据格式无效');
    }
  } finally { await handle.close(); }
}

export async function readToolboxSkill(directory: string): Promise<ToolboxSkill> {
  if (!path.isAbsolute(directory)) throw new Error('请选择 Skill 的本地目录');
  const root = await fs.realpath(directory).catch(() => '');
  if (!root || !(await fs.stat(root).catch(() => undefined))?.isDirectory()) throw new Error('Skill 目录不存在或无法读取');
  const fields = await loadFrontmatter(await skillFile(root));
  const name = typeof fields.name === 'string' ? fields.name.trim() : '';
  const description = typeof fields.description === 'string' ? fields.description.trim() : '';
  if (name.length > 64 || !skillName.test(name)) throw new Error('SKILL.md 的 name 必须由小写字母、数字及分隔连字符组成，且不超过 64 个字符');
  if (path.basename(root) !== name) throw new Error('SKILL.md 的 name 必须与 Skill 目录名一致');
  if (!description || [...description].length > 1024) throw new Error('SKILL.md 必须提供 1–1024 个字符的 description');
  return { name, description, directory: root };
}

export async function resolveToolboxSkill(skill: ToolboxSkill, catalog: AgentCapabilityCatalog): Promise<AgentCapabilitySelection> {
  if (catalog.skillError) throw new Error(catalog.skillError);
  const candidates = catalog.skills.filter(item => item.kind === 'skill' && item.invocation === skill.name);
  if (!candidates.length) throw new Error(`当前会话未发现 Skill “${skill.name}”。请按该 AI 的方式配置此 Skill 目录后重试。`);
  const expectedFile = await skillFile(skill.directory);
  const sameFile = await Promise.all(candidates.map(async item => {
    if (!item.path || !path.isAbsolute(item.path)) return false;
    const discovered = await fs.realpath(item.path).catch(() => '');
    return !!discovered && (samePath(discovered, expectedFile) || samePath(discovered, skill.directory));
  }));
  const matches = candidates.filter((_, i) => sameFile[i]);
  // The Cursor ACP command list exposes an invocation name but no install path.
  const selection = matches.find(item => item.enabled) || matches[0]
    || (catalog.provider === 'cursor' && candidates.length === 1 && !candidates[0].path ? candidates[0] : undefined);
  if (!selection) throw new Error(`当前会话发现了同名 Skill “${skill.name}”，但安装路径与导入目录不一致。请核对 Skill 配置。`);
  if (!selection.enabled) throw new Error(selection.unavailableReason || `Skill “${skill.name}”已停用，请在当前 AI 的配置中启用后重试。`);
  return { id: selection.id, kind: selection.kind, name: selection.name };
}

type SkillSession = Pick<Workbench, 'capabilities' | 'verifyToolboxSkillMcp'>;

export async function useToolboxSkill(workbench: SkillSession, sessionId: string, skill: ToolboxSkill, requiredMcp: readonly ToolboxSkillMcp[]): Promise<AgentCapabilitySelection> {
  const current = await readToolboxSkill(skill.directory);
  if (current.name !== skill.name || !samePath(current.directory, skill.directory)) throw new Error('Skill 导入目录已变化，请重新添加此 Skill');
  const selection = await resolveToolboxSkill(current, await workbench.capabilities(sessionId, true, 'skill'));
  if (requiredMcp.length) await workbench.verifyToolboxSkillMcp(sessionId, requiredMcp);
  return selection;
}
