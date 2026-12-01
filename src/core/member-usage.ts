import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { atomicJson } from './store';
import { usageBatchSize, usageCountsSchema, usageDay, usageDaySchema, type UsageCounts, type UsageReport } from '../shared/member-usage';

const ledgerSchema = z.object({
  deviceId: z.string().uuid(),
  days: z.record(usageDaySchema, usageCountsSchema.extend({ uploaded: z.number().int().nonnegative() })),
  nativeReceipts: z.array(z.string().uuid()),
});
type Ledger = z.infer<typeof ledgerSchema>;
const revision = (counts: UsageCounts) => counts.tasks + counts.steers;

export class MemberUsageSync {
  private writes: Promise<unknown> = Promise.resolve();
  private uploading?: Promise<void>;

  constructor(private root: string) {}

  private file(owner: string) {
    const hash = createHash('sha256').update(owner).digest('hex');
    return path.join(this.root, 'usage', hash + '.json');
  }

  private async read(file: string): Promise<Ledger | undefined> {
    try { return ledgerSchema.parse(JSON.parse(await fs.readFile(file, 'utf8'))); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }

  private serialize<T>(operation: () => Promise<T>) {
    const result = this.writes.then(operation);
    this.writes = result.catch(() => {});
    return result;
  }

  record(owner: string, kind: keyof UsageCounts, receipt?: string, at = Date.now()) {
    const file = this.file(owner), day = usageDay(at);
    return this.serialize(async () => {
      const ledger = await this.read(file) || { deviceId: randomUUID(), days: {}, nativeReceipts: [] };
      if (receipt && ledger.nativeReceipts.includes(receipt)) return;
      const row = ledger.days[day] ||= { tasks: 0, steers: 0, uploaded: 0 };
      row[kind]++;
      if (receipt) ledger.nativeReceipts.push(receipt);
      await atomicJson(file, ledger);
    });
  }

  sync(owner: string, current: () => boolean, upload: (report: UsageReport) => Promise<boolean>) {
    if (this.uploading) return this.uploading;
    const file = this.file(owner);
    const job = (async () => {
      while (current()) {
        const ledger = await this.serialize(() => this.read(file));
        if (!ledger || !current()) return;
        const days = Object.entries(ledger.days)
          .filter(([, counts]) => revision(counts) > counts.uploaded)
          .slice(0, usageBatchSize)
          .map(([day, { tasks, steers }]) => ({ day, tasks, steers }));
        if (!days.length) return;
        if (await upload({ deviceId: ledger.deviceId, days }) !== true) throw new Error('中央节点未确认使用统计报表');
        await this.serialize(async () => {
          const latest = await this.read(file);
          if (!latest || latest.deviceId !== ledger.deviceId) return;
          for (const row of days) {
            const entry = latest.days[row.day];
            if (entry) entry.uploaded = Math.max(entry.uploaded, revision(row));
          }
          await atomicJson(file, latest);
        });
      }
    })().finally(() => { if (this.uploading === job) this.uploading = undefined; });
    this.uploading = job;
    return job;
  }

  async settle() { await this.writes; }
}
