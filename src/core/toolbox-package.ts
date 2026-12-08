import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { readToolboxSkill } from './toolbox-skill';

const packageEntryLimit = 2048;
const packageByteLimit = 64 * 1024 * 1024;
const packageDepthLimit = 24;

function isInside(root: string, file: string) {
  const relative = path.relative(root, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

export async function verifyToolboxPackageRoot(packageRoot: string) {
  const info = await fs.lstat(packageRoot).catch(() => undefined);
  if (!info?.isDirectory() || path.relative(packageRoot, await fs.realpath(packageRoot))) {
    throw Error('工具包目录已移动，或通过链接指向其他目录，请重新导入');
  }
}

async function copyPackageFile(source: string, destination: string, size: number, signal?: AbortSignal) {
  const input = await fs.open(source, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const info = await input.stat();
    if (!info.isFile() || info.size !== size || path.relative(source, await fs.realpath(source))) {
      throw Error('工具包文件在准备运行时发生变化，请重试');
    }
    const output = await fs.open(destination, 'wx', 0o600 | (info.mode & 0o100));
    try {
      let remaining = size;
      const buffer = Buffer.allocUnsafe(Math.min(size, 64 * 1024));
      while (remaining > 0) {
        signal?.throwIfAborted();
        const { bytesRead } = await input.read(buffer, 0, Math.min(remaining, buffer.length), null);
        if (!bytesRead) throw Error('工具包文件在准备运行时发生变化，请重试');
        await output.writeFile(buffer.subarray(0, bytesRead));
        remaining -= bytesRead;
      }
    } finally { await output.close(); }
  } finally { await input.close(); }
}

async function walkPackage(root: string, destination?: string, signal?: AbortSignal) {
  let entries = 0, bytes = 0;
  async function visit(directory: string, target: string | undefined, depth: number) {
    signal?.throwIfAborted();
    if (depth > packageDepthLimit) throw Error('工具包目录深度超过 24 层');
    if (path.relative(directory, await fs.realpath(directory))) throw Error('工具包目录不能包含链接');
    const files = await fs.opendir(directory);
    for await (const entry of files) {
      signal?.throwIfAborted();
      if (++entries > packageEntryLimit) throw Error('工具包超过 2048 个文件或目录');
      const source = path.join(directory, entry.name);
      const output = target && path.join(target, entry.name);
      const info = await fs.lstat(source);
      if (info.isDirectory()) {
        if (output) await fs.mkdir(output, { mode: 0o700 });
        await visit(source, output, depth + 1);
      } else if (info.isFile()) {
        bytes += info.size;
        if (bytes > packageByteLimit) throw Error('工具包超过 64 MiB');
        if (output) await copyPackageFile(source, output, info.size, signal);
      } else throw Error('工具包只能包含普通文件及目录，不能包含符号链接或其他特殊文件');
    }
  }
  await visit(root, destination, 0);
}

export async function discoverToolboxPackageSkills(packageRoot: string) {
  await verifyToolboxPackageRoot(packageRoot);
  await walkPackage(packageRoot);
  const directory = path.join(packageRoot, 'skills');
  if (!(await fs.lstat(directory).catch(() => undefined))?.isDirectory()) throw Error('工具包须提供 skills/<skill-name>/SKILL.md');
  const entries = (await fs.readdir(directory, { withFileTypes: true })).filter(entry => entry.isDirectory());
  if (!entries.length || entries.length > 32) throw Error('工具包须提供 1 至 32 个配套 Skill');
  entries.sort((a, b) => a.name.localeCompare(b.name));
  return Promise.all(entries.map(entry => readToolboxPackageSkill(packageRoot, entry.name)));
}

export async function readToolboxPackageSkill(packageRoot: string, name: string) {
  const directory = path.join(await fs.realpath(packageRoot), 'skills', name);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name.length > 64
    || path.relative(directory, await fs.realpath(directory).catch(() => ''))
    || !(await fs.lstat(path.join(directory, 'SKILL.md')).catch(() => undefined))?.isFile()) {
    throw Error('包内 Skill 已移动，或包含指向其他目录的链接，请重新导入');
  }
  return readToolboxSkill(directory);
}

/** Copy into a new run directory without following links or retaining file aliases. */
export async function stageToolboxPackage(packageRoot: string, destination: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  await verifyToolboxPackageRoot(packageRoot);
  const target = path.join(await fs.realpath(path.dirname(destination)), path.basename(destination));
  if (isInside(packageRoot, target)) throw Error('运行目录必须位于工具包目录之外');
  await fs.mkdir(target, { mode: 0o700 });
  await walkPackage(packageRoot, target, signal);
}
