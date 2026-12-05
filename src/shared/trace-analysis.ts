import { z } from 'zod';

export const traceStages = [
  { name: '提取问题', agent: '分析 Agent' },
  { name: '复核问题', agent: '复核 Agent' },
  { name: '生成归因链', agent: '分析 Agent' },
  { name: '复核归因链', agent: '复核 Agent' },
] as const;

const text = z.string().trim().min(1).max(2400);
export const traceEvidenceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('trajectory'), index: z.number().int().nonnegative() }),
  z.object({ kind: z.literal('gold'), cell: z.string().regex(/^[A-Z]{1,3}[1-9]\d{0,6}$/) }),
]);
const references = z.array(traceEvidenceSchema).max(12);
const basis = z.enum(['observed', 'inferred', 'uncertain']);
const verdict = z.enum(['passed', 'revised', 'insufficient']);
export const traceIssueSchema = z.object({
  judgment: z.enum(['correct', 'incorrect', 'uncertain']),
  title: text, index: z.number().int().nonnegative().nullable(), observation: text,
  reason: text, nextCheck: text, references,
}).refine(issue => issue.judgment !== 'incorrect' || issue.index !== null && issue.references.some(ref => ref.kind === 'trajectory' && ref.index === issue.index), '错误判断必须引用对应的轨迹步骤');

const chainNode = z.object({ text, basis, references })
  .refine(node => node.basis === 'uncertain' || node.references.length > 0, '有结论的节点需要引用证据');
export const traceChainsSchema = z.object({
  reference: z.array(chainNode).min(1).max(12), original: z.array(chainNode).min(1).max(12),
  divergence: text, index: z.number().int().nonnegative().nullable(),
});
const checks = z.array(z.object({ target: text, verdict, reason: text, references })).min(1).max(16);
export const traceIssueReviewSchema = z.object({ verdict, checks, revision: traceIssueSchema.nullable() })
  .refine(review => review.verdict === 'revised' ? !!review.revision : !review.revision, '只有需修订的复核应返回修订稿');
export const traceChainReviewSchema = z.object({ verdict, checks, revision: traceChainsSchema.nullable() })
  .refine(review => review.verdict === 'revised' ? !!review.revision : !review.revision, '只有需修订的复核应返回修订稿');

export type TraceEvidence = z.infer<typeof traceEvidenceSchema>;
export type TraceIssue = z.infer<typeof traceIssueSchema>;
export type TraceChains = z.infer<typeof traceChainsSchema>;
export type TraceIssueReview = z.infer<typeof traceIssueReviewSchema>;
export type TraceChainReview = z.infer<typeof traceChainReviewSchema>;
export type TraceVerdict = z.infer<typeof verdict>;
export type TraceRowOption = { id: string; sheet: string; row: number; preview: string };
export type TraceFileSelection =
  | { id: string; kind: 'trajectory'; name: string; count: number; generatedIndices: boolean }
  | { id: string; kind: 'gold'; name: string; rows: TraceRowOption[] };
export type TraceRunStatus = 'running' | 'completed' | 'failed' | 'canceled' | 'interrupted';
export type TraceRunSummary = {
  id: string; createdAt: string; updatedAt: string; title: string; trajectoryFile: string; goldFile: string;
  source: { sheet: string; row: number }; status: TraceRunStatus; stage: number;
};
export type TraceRun = TraceRunSummary & {
  error?: string; issue?: TraceIssue; issueReview?: TraceIssueReview; chains?: TraceChains; chainReview?: TraceChainReview;
};
export type TraceEvidenceDetail = { label: string; text: string };

export const traceReviewLabels: Record<TraceVerdict, string> = { passed: '通过', revised: '需修订', insufficient: '证据不足' };
export const traceBasisLabels: Record<z.infer<typeof basis>, string> = { observed: '材料支持', inferred: '机理推断', uncertain: '证据不足' };
export const traceStatusLabels: Record<TraceRunStatus, string> = { running: '运行中', completed: '已完成', failed: '失败', canceled: '已取消', interrupted: '已中断' };
export const traceJudgmentLabels: Record<TraceIssue['judgment'], string> = { correct: '原答正确', incorrect: '原答错误', uncertain: '暂无法判定' };
