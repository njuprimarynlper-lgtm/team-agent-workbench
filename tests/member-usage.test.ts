import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { MemberUsageSync } from '../src/core/member-usage';
import { usageDay, usageRange, type UsageReport } from '../src/shared/member-usage';

test('offline counts survive restart and preserve submissions made during an upload', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-member-usage-'));
  const sunday = Date.parse('2026-11-29T15:59:59Z'), monday = sunday + 1000;
  const receipt = randomUUID();
  try {
    const usage = new MemberUsageSync(root);
    await usage.record('alice', 'tasks', receipt, sunday);
    await usage.record('alice', 'tasks', receipt, monday);
    await usage.record('alice', 'steers', undefined, monday);
    await usage.record('bob', 'tasks', undefined, monday);
    await usage.sync('alice', () => false, async () => assert.fail('uploaded while offline'));
    await assert.rejects(usage.sync('alice', () => true, async () => { throw new Error('connection lost'); }), /connection lost/);

    const restarted = new MemberUsageSync(root), uploads: UsageReport[] = [];
    await restarted.sync('alice', () => true, async report => {
      uploads.push(report);
      if (uploads.length === 1) await restarted.record('alice', 'tasks', undefined, monday);
      return true;
    });
    assert.deepEqual(uploads[0].days, [
      { day: usageDay(sunday), tasks: 1, steers: 0 },
      { day: usageDay(monday), tasks: 0, steers: 1 },
    ]);
    assert.deepEqual(uploads[1], { deviceId: uploads[0].deviceId, days: [{ day: usageDay(monday), tasks: 1, steers: 1 }] });
    await restarted.sync('alice', () => true, async () => assert.fail('already acknowledged'));
    await restarted.sync('bob', () => true, async report => {
      assert.notEqual(report.deviceId, uploads[0].deviceId);
      assert.deepEqual(report.days, [{ day: usageDay(monday), tasks: 1, steers: 0 }]);
      return true;
    });
    assert.deepEqual(usageRange('week', monday), { today: '2026-11-30', from: '2026-11-30', weekStart: '2026-11-30' });
  } finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }); }
});
