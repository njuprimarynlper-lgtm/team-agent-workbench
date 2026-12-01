import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AdminState } from '../admin/types';
import { usageCountsSchema, usageDaySchema, usageRange, usageReportSchema, type MemberUsageSummary, type UsagePeriod, type UsageReport } from '../shared/member-usage';
import { diskPath } from './local-space';
import { atomicJson } from './store';

const devicesSchema = z.record(z.string().uuid(), z.record(usageDaySchema, usageCountsSchema));

async function usageFile(root: string, username: string) {
  const id = createHash('sha256').update(username).digest('hex');
  return diskPath(root, '/.workbench-local/usage/' + id + '.json', true);
}

async function readDevices(file: string): Promise<z.infer<typeof devicesSchema>> {
  try { return devicesSchema.parse(JSON.parse(await fs.readFile(file, 'utf8'))); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw error; }
}

export async function writeLocalUsage(root: string, username: string, raw: UsageReport) {
  const { deviceId, days } = usageReportSchema.parse(raw);
  const file = await usageFile(root, username), devices = await readDevices(file);
  const saved = devices[deviceId] ||= {};
  for (const { day, tasks, steers } of days) {
    const previous = saved[day];
    if (!previous || tasks >= previous.tasks && steers >= previous.steers) saved[day] = { tasks, steers };
  }
  await atomicJson(file, devices);
  return true;
}

export async function readLocalUsage(root: string, users: AdminState['users'], period: UsagePeriod): Promise<MemberUsageSummary> {
  const { today, weekStart, from } = usageRange(period);
  let dailyActive = 0, weeklyActive = 0;
  const members = [];
  for (const user of Object.values(users)) {
    if (user.provisioning) continue;
    const devices = await readDevices(await usageFile(root, user.username));
    let tasks = 0, steers = 0, todayUsed = false, weekUsed = false;
    for (const days of Object.values(devices)) for (const [day, counts] of Object.entries(days)) {
      if (day > today) continue;
      if (day >= from) { tasks += counts.tasks; steers += counts.steers; }
      if (counts.tasks + counts.steers > 0) {
        todayUsed ||= day === today;
        weekUsed ||= day >= weekStart;
      }
    }
    if (todayUsed) dailyActive++;
    if (weekUsed) weeklyActive++;
    members.push({ username: user.username, name: user.name || user.username, tasks, steers });
  }
  return { today, from, dailyActive, weeklyActive, totalTasks: members.reduce((total, row) => total + row.tasks, 0), members };
}
