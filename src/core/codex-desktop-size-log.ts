import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { logVersion } from './logging';
import { codexSizeLogFields, codexSizeLogName, codexSizeLogScope } from './codex-guard-logging';
import type { GuardSizeDiagnostic } from './codex-request-guard';
import { logLimits, type LogRecord } from '../shared/logs';

export interface CodexDesktopDiagnosticLogs { root: string; account: string }

const compress = promisify(gzip);
const shardName = /^diagnostic-(\d{13})-c0de-[a-f0-9-]{36}\.jsonl\.gz(\.pending)?$/;
const shardLimit = 64;
const batchBytes = 64 * 1024;
const queueBytes = 2 * 1024 * 1024;
const oneDay = 86400000;

/** Publish immutable shards for the main log store to read even if no Workbench is running. */
export function createCodexDesktopSizeLogger(options?: CodexDesktopDiagnosticLogs) {
  if (!options || typeof options.root !== 'string' || !path.isAbsolute(options.root) || typeof options.account !== 'string' || !/^[a-f0-9]{24}$/.test(options.account)) return;
  const { root, account } = options, directory = path.join(root, 'logs'), instance = randomUUID();
  const pending: { line: string; bytes: number }[] = [];
  let bytes = 0, flushing = false, timer: NodeJS.Timeout | undefined;

  async function publish(lines: string) {
    const info = await fs.lstat(root);
    if (!info.isDirectory() || info.isSymbolicLink()) return;
    await fs.mkdir(directory).catch(error => { if (error.code !== 'EEXIST') throw error; });
    const logs = await fs.lstat(directory);
    if (!logs.isDirectory() || logs.isSymbolicLink()) return;
    const now = Date.now(), file = path.join(directory, `diagnostic-${now}-c0de-${randomUUID()}.jsonl.gz`);
    const temporary = file + '.pending';
    try {
      await fs.writeFile(temporary, await compress(lines), { flag: 'wx', mode: 0o600 });
      await fs.rename(temporary, file);
    } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }

    // The normal store applies its overall size/time limits too. Cap this
    // producer independently because the desktop can outlive Workbench.
    const shards = (await fs.readdir(directory, { withFileTypes: true })).flatMap(entry => {
      const match = entry.isFile() && shardName.exec(entry.name);
      return match ? [{ name: entry.name, at: Number(match[1]), pending: !!match[2] }] : [];
    }).sort((a, b) => b.at - a.at || b.name.localeCompare(a.name));
    let retained = 0;
    for (const shard of shards) {
      const age = now - shard.at;
      if (shard.pending ? age < oneDay : age < oneDay * logLimits.diagnostic.days && retained++ < shardLimit) continue;
      await fs.rm(path.join(directory, shard.name), { force: true });
    }
  }

  function schedule() {
    if (!timer && !flushing && pending.length) timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, 250);
  }
  async function flush() {
    flushing = true;
    try {
      while (pending.length) {
        let count = 0, size = 0;
        while (count < pending.length && size + pending[count].bytes <= batchBytes) size += pending[count++].bytes;
        const lines = pending.splice(0, count).map(value => value.line).join('');
        bytes -= size;
        await publish(lines).catch(() => { /* Never change the result of the rejected inference. */ });
      }
    } finally { flushing = false; schedule(); }
  }

  return (diagnostic: GuardSizeDiagnostic) => {
    const record: LogRecord = { schema: 1, id: randomUUID(), version: logVersion, instance, at: new Date().toISOString(),
      category: 'diagnostic', name: codexSizeLogName, account, origin: 'ai', route: 'direct',
      ...codexSizeLogScope(diagnostic), ...codexSizeLogFields(diagnostic) };
    const line = JSON.stringify(record) + '\n', size = Buffer.byteLength(line);
    if (size > 16_384 || bytes + size > queueBytes) return;
    pending.push({ line, bytes: size });
    bytes += size;
    schedule();
  };
}
