import fs from 'node:fs/promises';
import path from 'node:path';
import { safeFilename } from './paths';
import { readAnalysisTraceSource, type GoldRow, type TraceInput } from './trace-analysis-input';
import { traceDownstreamRootErrors, traceVisibleJudgmentItems, type TraceOutputPackage, type TraceRun } from '../shared/trace-analysis';

type GoldColumns = { question?: string; result?: string; metadata: string[] };
const columnOf = (cell: string) => cell.replace(/\d+$/, '');
const questionHeader = /^(?:问题|题目|题目描述|问题描述|题干|query|prompt|question)$/i;
const resultHeader = /^(?:答案|参考答案|参考结果|标准答案|正确答案|金标|金标答案|金标结果|标准结果|groundtruth|gold(?:answer|result)?|expected(?:answer|result)?|reference(?:answer|result)?|answer)$/i;
const metadataHeader = /^(?:题号|序号|编号|id|index|no)$/i;

export function traceGoldColumns(rows: GoldRow[], row: GoldRow): GoldColumns {
  let best: GoldColumns = { metadata: [] };
  let bestScore = 0;
  for (const candidate of rows) {
    if (candidate.id.split(':')[0] !== row.id.split(':')[0] || candidate.row >= row.row) continue;
    const labels = candidate.cells.map(cell => ({ column: columnOf(cell.cell), label: cell.text.replace(/[\s_-]/g, '') }));
    const question = labels.find(cell => questionHeader.test(cell.label));
    const result = labels.find(cell => resultHeader.test(cell.label));
    const metadata = labels.filter(cell => metadataHeader.test(cell.label)).map(cell => cell.column);
    const score = (result ? 4 : 0) + (question ? 2 : 0) + (metadata.length ? 1 : 0);
    if (score > bestScore) {
      best = { question: question?.column, result: result?.column, metadata };
      bestScore = score;
    }
    if (score === 7) break;
  }
  return best;
}

function trajectoryQuestion(trace: TraceInput): string | null {
  for (const step of trace.steps) {
    try {
      const message = JSON.parse(step.text);
      if (message?.role !== 'user') continue;
      const content = message.content;
      const text = typeof content === 'string' ? content :
        Array.isArray(content) ? content.flatMap(block => typeof block?.text === 'string' ? [block.text] : []).join('\n') : '';
      if (text.trim()) return text;
    } catch { /* A plain-text step has no role metadata. */ }
  }
  return null;
}

export function traceConsumerData(run: TraceRun, trace: TraceInput, gold: GoldRow, columns: GoldColumns, trajectoryPath: string) {
  const questionCell = gold.cells.find(cell => columnOf(cell.cell) === columns.question);
  const resultCell = gold.cells.find(cell => columnOf(cell.cell) === columns.result);
  const resultCells = resultCell ? [resultCell] : gold.cells.filter(cell =>
    cell !== questionCell && !columns.metadata.includes(columnOf(cell.cell)) && !/^\s*(?:第\s*)?\d+(?:\s*题)?\s*$/.test(cell.text));
  return {
    schemaVersion: 1,
    question: questionCell?.text ?? trajectoryQuestion(trace),
    goldResult: resultCells.map(cell => cell.text).join('\n') || null,
    goldSource: { sheet: gold.sheet, row: gold.row, questionCell: questionCell?.cell ?? null, resultCells: resultCells.map(cell => cell.cell), cells: gold.cells },
    trajectoryPath,
    generatedTrajectoryIndices: trace.generatedIndices,
    issues: traceVisibleJudgmentItems(run.judgment?.items ?? []).map(({ number, item }) => ({ number, ...item })),
    ...traceDownstreamRootErrors(run),
  };
}

export function traceOutputDirectory(value: string): string {
  const directory = value.trim();
  if (!path.isAbsolute(directory) || directory.includes('\0')) throw new Error('请输入本机的绝对输出目录');
  return path.resolve(directory);
}

export async function writeTraceOutputPackage(options: {
  run: TraceRun; trace: TraceInput; gold: GoldRow; goldColumns: GoldColumns; trajectoryFile?: string;
  outputDirectory: string; report: string;
}): Promise<TraceOutputPackage> {
  if (!options.trajectoryFile) throw new Error('此历史记录没有保存原轨迹路径，请从原轨迹重新发起分析');
  const { trace, bytes } = await readAnalysisTraceSource(options.trajectoryFile).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') throw new Error('原轨迹文件已移动或删除，无法导出原始轨迹');
    throw error;
  });
  if (trace.generatedIndices !== options.trace.generatedIndices || trace.steps.length !== options.trace.steps.length ||
    trace.steps.some((step, i) => step.index !== options.trace.steps[i].index || step.text !== options.trace.steps[i].text)) {
    throw new Error('原轨迹内容已变化，无法将它与这份分析一起导出');
  }
  const base = traceOutputDirectory(options.outputDirectory);
  await fs.mkdir(base, { recursive: true });
  const stem = path.parse(options.run.trajectoryFile).name.replace(/\s+/g, '-');
  const directory = await fs.mkdtemp(path.join(base, safeFilename(stem) + '-'));
  const trajectoryPath = path.join(directory, 'trajectory.json');
  const reportPath = path.join(directory, 'report.md');
  const dataPath = path.join(directory, 'downstream.json');
  try {
    await fs.writeFile(trajectoryPath, bytes, { flag: 'wx' });
    await fs.writeFile(reportPath, options.report, { flag: 'wx', encoding: 'utf8' });
    const data = traceConsumerData(options.run, options.trace, options.gold, options.goldColumns, './trajectory.json');
    await fs.writeFile(dataPath, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', encoding: 'utf8' });
    return { directory, trajectoryPath, reportPath, dataPath };
  } catch (error) {
    await Promise.allSettled([trajectoryPath, reportPath, dataPath].map(file => fs.unlink(file)));
    await fs.rmdir(directory).catch(() => {});
    throw error;
  }
}
