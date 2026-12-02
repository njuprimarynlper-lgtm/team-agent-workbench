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
const ownerHash = (owner: string) => createHash('sha256').update(owner).digest('hex');
const claimedLedgerName = /^[a-f0-9]{64}\.[a-f0-9-]{36}\.json$/;

export class MemberUsageSync {
  private writes: Promise<unknown> = Promise.resolve();
  private uploading = new Map<string, Promise<void>>();
  private readonly directory: string;

  constructor(root: string) { this.directory = path.join(root, 'usage'); }

  private file(owner?: string) {
    return path.join(this.directory, owner === undefined ? 'unassigned.json' : ownerHash(owner) + '.json');
  }

  private async claimedFiles(owner?: string) {
    const prefix = owner === undefined ? '' : ownerHash(owner) + '.';
    const entries = await fs.readdir(this.directory, { withFileTypes: true }).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    });
    return entries.filter(entry => entry.isFile() && claimedLedgerName.test(entry.name) && entry.name.startsWith(prefix))
      .map(entry => path.join(this.directory, entry.name));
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

  record(owner: string | undefined, kind: keyof UsageCounts, receipt?: string, at = Date.now()) {
    const file = this.file(owner), day = usageDay(at);
    return this.serialize(async () => {
      const ledger = await this.read(file) || { deviceId: randomUUID(), days: {}, nativeReceipts: [] };
      if (receipt) {
        if (ledger.nativeReceipts.includes(receipt)) return;
        if (owner === undefined) {
          for (const claim of await this.claimedFiles()) {
            if ((await this.read(claim))?.nativeReceipts.includes(receipt)) return;
          }
        }
      }
      const row = ledger.days[day] ||= { tasks: 0, steers: 0, uploaded: 0 };
      row[kind]++;
      if (receipt) ledger.nativeReceipts.push(receipt);
      await atomicJson(file, ledger);
    });
  }

  sync(owner: string, current: () => boolean, upload: (report: UsageReport) => Promise<boolean>) {
    const active = this.uploading.get(owner);
    if (active) return active;
    const job = (async () => {
      const claimed = await this.serialize(async () => {
        if (!current()) return [];
        const unassigned = this.file();
        const pending = await this.read(unassigned);
        if (pending && current()) {
          // The rename commits attribution before any upload. The original
          // device and counters survive lost acknowledgements and restarts.
          const claimed = path.join(this.directory, `${ownerHash(owner)}.${pending.deviceId}.json`);
          await fs.rename(unassigned, claimed);
        }
        return this.claimedFiles(owner);
      });
      for (const file of claimed) await this.flush(file, current, upload);
      await this.flush(this.file(owner), current, upload);
    })().finally(() => { this.uploading.delete(owner); });
    this.uploading.set(owner, job);
    return job;
  }

  private async flush(file: string, current: () => boolean, upload: (report: UsageReport) => Promise<boolean>) {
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
  }

  async settle() { await this.writes; }
}
