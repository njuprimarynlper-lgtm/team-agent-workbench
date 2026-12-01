import { z } from 'zod';

export const usageBatchSize = 60;
const count = z.number().int().min(0).max(2_147_483_647);
export const usageCountsSchema = z.object({ tasks: count, steers: count }).strict();
export const usageDaySchema = z.iso.date();
export const usageReportSchema = z.object({
  deviceId: z.string().uuid(),
  days: z.array(usageCountsSchema.extend({ day: usageDaySchema })).min(1).max(usageBatchSize),
}).strict().refine(value => new Set(value.days.map(row => row.day)).size === value.days.length, '统计日期重复');
export const usagePeriodSchema = z.enum(['today', 'week', 'last30']);
export type UsageCounts = z.infer<typeof usageCountsSchema>;
export type UsageReport = z.infer<typeof usageReportSchema>;
export type UsagePeriod = z.infer<typeof usagePeriodSchema>;
export type MemberUsageRow = UsageCounts & { username: string; name: string };
export type MemberUsageSummary = {
  today: string; from: string; dailyActive: number; weeklyActive: number;
  totalTasks: number; members: MemberUsageRow[];
};

const dayMs = 86_400_000;
export function usageDay(at = Date.now()) {
  return new Date(at + 8 * 3_600_000).toISOString().slice(0, 10);
}

export function usageRange(period: UsagePeriod, at = Date.now()) {
  const shifted = at + 8 * 3_600_000;
  const offset = (new Date(shifted).getUTCDay() + 6) % 7;
  const today = usageDay(at), weekStart = usageDay(at - offset * dayMs);
  return { today, weekStart, from: period === 'today' ? today : period === 'week' ? weekStart : usageDay(at - 29 * dayMs) };
}
