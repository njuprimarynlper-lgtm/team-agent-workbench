import fs from 'node:fs/promises';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { DOMParser } from '@xmldom/xmldom';

type ArchiveEntry = { path: string; uncompressedSize: number; stream(): NodeJS.ReadableStream & AsyncIterable<Buffer> };
// Use the pinned ZIP directory reader directly. The package entry also loads adapters for remote archives.
const unzipDirectory = require('unzipper/lib/Open/directory') as (source: {
  stream(offset: number, length?: number): PassThrough;
  size(): Promise<number>;
}) => Promise<{ files: ArchiveEntry[] }>;
export type TraceStep = { index: number; text: string };
export type TraceInput = { steps: TraceStep[]; generatedIndices: boolean };
export type GoldRow = { id: string; sheet: string; row: number; cells: { cell: string; text: string }[] };

const archiveLimit = 20 * 1024 * 1024;
const entryLimit = 10 * 1024 * 1024;
const xmlLimit = 24 * 1024 * 1024;

async function readInput(file: string, extension: string) {
  if (path.extname(file).toLowerCase() !== extension) throw new Error('请选择 ' + extension + ' 格式的文件');
  const handle = await fs.open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > archiveLimit) throw new Error('请选择 20 MiB 以内的普通文件');
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw new Error('文件在读取期间发生变化，请重新选择');
    return bytes.subarray(0, offset);
  } finally { await handle.close(); }
}

export async function readAnalysisTrace(file: string): Promise<TraceInput> {
  return (await readAnalysisTraceSource(file)).trace;
}

export async function readAnalysisTraceSource(file: string) {
  const bytes = await readInput(file, '.json');
  let input: unknown;
  try { input = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')); }
  catch { throw new Error('轨迹文件不是有效的 JSON'); }
  const names = ['steps', 'trajectory', 'conversation_trajectory', 'messages', 'events', 'conversation', 'turns'];
  const findSteps = (value: unknown, depth = 0): unknown[] | undefined => {
    if (Array.isArray(value)) return value;
    if (!value || typeof value !== 'object' || depth > 2) return;
    for (const name of names) {
      const found = findSteps((value as Record<string, unknown>)[name], depth + 1);
      if (found) return found;
    }
  };
  const rows = findSteps(input);
  if (!rows?.length || rows.length > 20_000) throw new Error('轨迹中没有可分析的步骤，或步骤数超过 20,000 条');
  const indices = rows.map(row => row && typeof row === 'object' ? (row as Record<string, unknown>).index : undefined);
  const generatedIndices = indices.every(value => value === undefined);
  const used = new Set<number>();
  const steps = rows.map((row, position) => {
    const rawIndex = indices[position];
    const index = generatedIndices ? position + 1 : typeof rawIndex === 'string' && /^\d+$/.test(rawIndex) ? Number(rawIndex) : rawIndex;
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || used.has(index)) throw new Error('轨迹步骤编号缺失、重复或无效，请检查 index 字段');
    used.add(index);
    return { index, text: typeof row === 'string' ? row : JSON.stringify(row) };
  });
  return { trace: { steps, generatedIndices }, bytes };
}

function children(node: Node, name: string): Element[] {
  return Array.from(node.childNodes).filter((child): child is Element => child.nodeType === 1 && (child as Element).localName === name);
}

function parseXml(xml: string): Document {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('工作簿 XML 包含不支持的声明');
  const fail = () => { throw new Error('工作簿 XML 格式无效'); };
  return new DOMParser({ errorHandler: { warning: fail, error: fail, fatalError: fail } }).parseFromString(xml, 'text/xml');
}

function richText(node: Element) {
  return children(node, 't').concat(children(node, 'r').flatMap(run => children(run, 't'))).map(text => text.textContent || '').join('');
}

export async function readAnalysisGold(file: string): Promise<GoldRow[]> {
  const bytes = await readInput(file, '.xlsx');
  let archive: Awaited<ReturnType<typeof unzipDirectory>>;
  try {
    archive = await unzipDirectory({
      stream(offset, length) {
        const input = new PassThrough();
        input.end(bytes.subarray(offset, length === undefined ? undefined : offset + length));
        return input;
      },
      size: async () => bytes.length,
    });
  }
  catch { throw new Error('无法读取 XLSX 工作簿'); }
  if (archive.files.length > 2000) throw new Error('工作簿中的文件条目过多');
  const entries = new Map<string, ArchiveEntry>();
  for (const entry of archive.files) {
    if (entries.has(entry.path)) throw new Error('工作簿包含重复文件条目');
    entries.set(entry.path, entry);
  }
  let total = 0;
  const read = async (name: string, optional = false) => {
    const entry = entries.get(name);
    if (!entry && optional) return;
    if (!entry || entry.uncompressedSize > entryLimit) throw new Error('缺少工作簿内容，或工作表过大');
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of entry.stream()) {
      size += chunk.length;
      total += chunk.length;
      if (size > entryLimit || total > xmlLimit) throw new Error('工作簿展开后过大，请拆分并重试');
      chunks.push(chunk);
    }
    if (size !== entry.uncompressedSize) throw new Error('工作簿内容长度与索引不一致');
    return parseXml(Buffer.concat(chunks, size).toString('utf8'));
  };
  const workbook = (await read('xl/workbook.xml'))!;
  const relationships = (await read('xl/_rels/workbook.xml.rels'))!;
  const strings = await read('xl/sharedStrings.xml', true);
  const shared = strings ? children(strings.documentElement, 'si').map(richText) : [];
  const targets = new Map(children(relationships.documentElement, 'Relationship')
    .filter(rel => rel.getAttribute('Type')?.endsWith('/worksheet') && rel.getAttribute('TargetMode') !== 'External')
    .map(rel => [rel.getAttribute('Id'), rel.getAttribute('Target')]));
  const sheets = children(children(workbook.documentElement, 'sheets')[0] || workbook.documentElement, 'sheet');
  if (sheets.length > 40) throw new Error('工作表超过 40 张，请拆分后重试');
  const rows: GoldRow[] = [];
  for (const [sheetIndex, sheet] of sheets.entries()) {
    const target = targets.get(sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') || sheet.getAttribute('r:id'));
    if (!target) continue;
    const resolved = path.posix.normalize(target.startsWith('/') ? target.slice(1) : 'xl/' + target);
    if (!/^xl\/worksheets\/[^/]+\.xml$/i.test(resolved)) throw new Error('无法读取工作表位置');
    const data = (await read(resolved))!;
    const sheetData = children(data.documentElement, 'sheetData')[0];
    if (!sheetData) continue;
    for (const row of children(sheetData, 'row')) {
      const number = Number(row.getAttribute('r'));
      if (!Number.isSafeInteger(number) || number < 1 || number > 1048576) continue;
      const cells = children(row, 'c').flatMap(cell => {
        const ref = cell.getAttribute('r');
        const type = cell.getAttribute('t');
        const value = children(cell, 'v')[0]?.textContent || '';
        const text = (type === 's' && /^\d+$/.test(value) ? shared[Number(value)] || '' : type === 'inlineStr' ? children(cell, 'is').map(richText).join('') : value).trim();
        return ref && /^[A-Z]{1,3}[1-9]\d{0,6}$/.test(ref) && text ? [{ cell: ref, text }] : [];
      });
      if (cells.length) rows.push({ id: sheetIndex + ':' + number, sheet: sheet.getAttribute('name') || 'Sheet' + (sheetIndex + 1), row: number, cells });
      if (rows.length > 2000) throw new Error('金标行数超过 2,000 行，请保留待分析题目后重试');
    }
  }
  if (!rows.length) throw new Error('金标工作簿中没有可读取的内容');
  return rows;
}
