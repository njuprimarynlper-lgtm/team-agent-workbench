import fs from 'node:fs/promises';
import path from 'node:path';
import { sameNativePath } from './native-transcript';

export function insideToolboxPath(root: string, file: string) {
  const relative = path.relative(root, file);
  return !!relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

export async function readToolboxRunFile(cwd: string, value: unknown) {
  const input = value as { path?: unknown; offset?: unknown } | undefined;
  const requested = input?.path, offset = input?.offset ?? 0;
  if (typeof requested !== 'string' || requested.length > 300 || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) throw Error('读取参数无效');
  const segments = requested.split('/');
  if (segments.length < 2 || !['inputs', 'package'].includes(segments[0])
    || segments.some(part => !part || part === '.' || part === '..' || /[\\:\x00-\x1f]/.test(part))) throw Error('读取路径不属于本次运行');
  const root = path.join(cwd, segments[0]);
  const file = await fs.realpath(path.join(cwd, ...segments));
  if (!sameNativePath(await fs.realpath(root), root) || !insideToolboxPath(root, file) || !(await fs.stat(file)).isFile()) throw Error('读取路径不属于本次运行');
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    if (offset > size) throw Error('读取位置超出文件大小');
    const page = 16 * 1024;
    const bytes = Buffer.alloc(Math.min(page + 4, size - offset));
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, offset);
    let end = Math.min(page, bytesRead);
    while (end > 0 && end < bytesRead && (bytes[end] & 0xc0) === 0x80) end--;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, end));
    if (text.includes('\0')) throw Error('只支持 UTF-8 文本文件');
    return JSON.stringify({ text, nextOffset: offset + end < size ? offset + end : null });
  } finally { await handle.close(); }
}
