import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { finished } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import test, { type TestContext } from 'node:test';
import { ZipArchive } from 'archiver';
import type { BackgroundTextConversation } from '../src/core/background-text';
import { TraceAnalysis } from '../src/core/trace-analysis';

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'teamagent-trace-batch-'));
  const services: TraceAnalysis[] = [];
  t.after(async () => {
    await Promise.all(services.map(service => service.close()));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const create = (factory: () => BackgroundTextConversation) => {
    const service = new TraceAnalysis(directory, factory);
    services.push(service);
    return service;
  };
  const trajectories = await Promise.all([4, 5, 6].map(async question => {
    const file = path.join(directory, 'conversation_trajectory' + question + '.json');
    await fs.writeFile(file, JSON.stringify([{ index: 1, role: 'user', content: '问题 ' + question }]));
    return file;
  }));
  const goldFile = path.join(directory, 'gold.xlsx');
  const workbook = new ZipArchive();
  const stream = createWriteStream(goldFile);
  const written = finished(stream);
  workbook.pipe(stream);
  workbook.append('<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" r:id="rId1"/></sheets></workbook>', { name: 'xl/workbook.xml' });
  workbook.append('<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>', { name: 'xl/_rels/workbook.xml.rels' });
  const cell = (ref: string, value: string) => '<c r="' + ref + '" t="inlineStr"><is><t>' + value + '</t></is></c>';
  const row = (number: number, values: string[]) => '<row r="' + number + '">' +
    values.map((value, column) => cell(String.fromCharCode(65 + column) + number, value)).join('') + '</row>';
  workbook.append('<worksheet><sheetData>' + row(1, ['题号', '题目', '答案']) +
    [4, 5, 6].map((question, i) => row(i + 2, [String(question), '供核对的问题 ' + question, '金标结论 ' + question])).join('') +
    '</sheetData></worksheet>', { name: 'xl/worksheets/sheet1.xml' });
  await workbook.finalize();
  await written;
  return { directory, trajectories, goldFile, create };
}

function gate() {
  let unblock!: () => void;
  const waiting = new Promise<void>(resolve => { unblock = resolve; });
  const wait = async (signal: AbortSignal) => {
    signal.throwIfAborted();
    let rejectAbort: () => void = () => {};
    try {
      await Promise.race([waiting, new Promise<never>((_, reject) => {
        rejectAbort = () => reject(signal.reason);
        signal.addEventListener('abort', rejectAbort, { once: true });
      })]);
    } finally { signal.removeEventListener('abort', rejectAbort); }
  };
  return { unblock, wait };
}

function agents(beforeJudgment?: (file: string, signal: AbortSignal) => Promise<void>) {
  const started: string[] = [];
  const events: string[] = [];
  const passed = { verdict: 'passed', checks: [{ target: '核对证据', verdict: 'passed', reason: '记录吻合', references: [] }], revision: null };
  const factory = (): BackgroundTextConversation => {
    let judgmentFile: string | undefined;
    return {
      async ask(prompt, signal) {
        if (prompt.includes('待检查结果（只读数据）\n')) return JSON.stringify(passed);
        if (prompt.includes('提取问题。')) {
          const context = prompt.match(/答题轨迹路径（只读数据）\n([^\n]+)/);
          assert(context, 'new analysis conversation must specify source trajectory');
          judgmentFile = path.basename(JSON.parse(context[1]).path as string);
          started.push(judgmentFile);
          events.push('start ' + judgmentFile);
          await beforeJudgment?.(judgmentFile, signal);
          return JSON.stringify({ items: [{ judgment: 'correct', title: '匹配金标', index: 1, observation: '回答与金标相符。', references: [{ kind: 'trajectory', index: 1 }] }] });
        }
        assert.match(prompt, /工具与 Skill 执行错误。/);
        return JSON.stringify({ coverage: 'complete', items: [], chain: null, businessLinks: [] });
      },
      async close() { if (judgmentFile) events.push('close ' + judgmentFile); },
    };
  };
  return { started, events, factory };
}

async function waitFor<T>(find: () => Promise<T | undefined>, label: string) {
  const expires = Date.now() + 5000;
  do {
    const found = await find();
    if (found !== undefined) return found;
    await delay(12);
  } while (Date.now() < expires);
  assert.fail('Timed out waiting for ' + label);
}

async function select(service: TraceAnalysis, trajectories: string[], goldFile: string) {
  const { files, errors } = await service.pickTrajectories(trajectories);
  assert.deepEqual(errors, []);
  const gold = await service.pick('gold', goldFile);
  assert.equal(gold.kind, 'gold');
  const entries = files.map((file, i) => ({ trajectoryId: file.id, rowId: gold.rows[i + 1].id }));
  return { gold, entries, files };
}

test('multi-pick preserves good files and a malformed batch pairing starts no runs', async t => {
  const { directory, trajectories, goldFile, create } = await fixture(t);
  const fake = agents();
  const service = create(fake.factory);
  const invalid = path.join(directory, 'invalid.json');
  await fs.writeFile(invalid, '{');
  const picked = await service.pickTrajectories([trajectories[0], invalid, trajectories[2]]);
  assert.deepEqual(picked.files.map(item => item.name), [path.basename(trajectories[0]), path.basename(trajectories[2])]);
  assert.deepEqual(picked.errors.map(item => item.name), ['invalid.json']);
  const gold = await service.pick('gold', goldFile);
  assert.equal(gold.kind, 'gold');
  assert.deepEqual(gold.rows.map(row => row.questionNumber), [undefined, 4, 5, 6]);
  const reselectedGold = await service.pick('gold', goldFile);
  assert.notEqual(reselectedGold.id, gold.id, 'reselecting the workbook must not replace existing selected rows');
  const valid = { trajectoryId: picked.files[0].id, rowId: gold.rows[1].id };
  await assert.rejects(async () => service.startBatch(gold.id, [valid, { trajectoryId: picked.files[1].id, rowId: '0:9999' }]));
  await assert.rejects(async () => service.startBatch(gold.id, [valid, { ...valid, rowId: gold.rows[2].id }]));
  const repeated = await service.pick('trajectory', trajectories[0]);
  await assert.rejects(async () => service.startBatch(gold.id, [valid, { trajectoryId: repeated.id, rowId: gold.rows[2].id }]));
  assert.deepEqual(await service.listBatches(), []);
  assert.deepEqual(await service.list(), []);
  assert.deepEqual(fake.started, []);
});

test('batch runs serially, continues after an item fails and uses each confirmed gold row for export', async t => {
  const { directory, trajectories, goldFile, create } = await fixture(t);
  const first = gate();
  const names = trajectories.map(file => path.basename(file));
  const fake = agents(async (file, signal) => {
    if (file === names[0]) await first.wait(signal);
    if (file === names[1]) throw new Error('Fixture failed to produce a result');
  });
  const service = create(fake.factory);
  const { gold, entries } = await select(service, trajectories, goldFile);
  // Explicitly map the first trajectory to question 6 and the last to question 4. The backend
  // must use the confirmed row, not the number inferred from the filename by the renderer.
  [entries[0].rowId, entries[2].rowId] = [entries[2].rowId, entries[0].rowId];
  const output = path.join(directory, 'results');
  const batch = await service.startBatch(gold.id, entries, output);
  await waitFor(async () => fake.started.length || undefined, 'first job running without status requests');
  const running = await waitFor(async () => {
    const view = await service.getBatch(batch.id);
    return view.runs[0].status === 'running' && fake.started.length ? view : undefined;
  }, 'first serial run');
  assert.equal(running.count, 3);
  assert.equal(running.status, 'running');
  assert.deepEqual(running.runs.map(run => run.status), ['running', 'queued', 'queued']);
  assert.deepEqual(running.runs.map(run => run.source.row), [4, 3, 2]);
  assert.deepEqual(running.runs.map(run => run.batchId), [batch.id, batch.id, batch.id]);
  assert.deepEqual(fake.started, [names[0]]);
  await assert.rejects(async () => service.start(entries[2].trajectoryId, gold.id, entries[2].rowId));
  first.unblock();
  await waitFor(async () => fake.started.includes(names[2]) || undefined, 'third job starting without status requests');
  const done = await waitFor(async () => {
    const view = await service.getBatch(batch.id);
    return view.status === 'completed' ? view : undefined;
  }, 'remaining serial runs');
  assert.deepEqual(done.runs.map(run => run.id), running.runs.map(run => run.id));
  assert.deepEqual(done.runs.map(run => run.status), ['completed', 'failed', 'completed']);
  assert.match(done.runs[1].error ?? '', /Fixture failed/);
  assert.equal(done.runs[1].output, undefined);
  assert.deepEqual(fake.events, names.flatMap(file => ['start ' + file, 'close ' + file]));
  assert.equal((await service.listBatches())[0].id, batch.id);
  for (const [offset, question] of [[0, 6], [2, 4]] as const) {
    const run = done.runs[offset];
    assert(run.output);
    const data = JSON.parse(await fs.readFile(run.output.dataPath, 'utf8'));
    assert.equal(data.question, '供核对的问题 ' + question);
    assert.equal(data.goldResult, '金标结论 ' + question);
    assert.deepEqual(await fs.readFile(run.output.trajectoryPath), await fs.readFile(trajectories[offset]));
    assert.equal(path.resolve(path.dirname(run.output.dataPath), data.trajectoryPath), run.output.trajectoryPath);
  }
});

test('canceling a batch cancels the active item and skips the pending items', async t => {
  const { trajectories, goldFile, create } = await fixture(t);
  const hold = gate();
  const fake = agents((_file, signal) => hold.wait(signal));
  const service = create(fake.factory);
  const { gold, entries } = await select(service, trajectories, goldFile);
  const batch = await service.startBatch(gold.id, entries);
  await waitFor(async () => fake.started.length || undefined, 'first job entering agent');
  await service.cancelBatch(batch.id);
  const stopped = await waitFor(async () => {
    const view = await service.getBatch(batch.id);
    return view.status === 'canceled' ? view : undefined;
  }, 'batch cancel');
  assert.deepEqual(stopped.runs.map(run => run.status), ['canceled', 'canceled', 'canceled']);
  assert.deepEqual(fake.started, [path.basename(trajectories[0])]);
});

test('canceling one item does not mark the batch stopped', async t => {
  const { trajectories, goldFile, create } = await fixture(t);
  const hold = gate();
  const firstName = path.basename(trajectories[0]);
  const fake = agents((file, signal) => file === firstName ? hold.wait(signal) : Promise.resolve());
  const service = create(fake.factory);
  const { gold, entries } = await select(service, trajectories.slice(0, 2), goldFile);
  const batch = await service.startBatch(gold.id, entries);
  await waitFor(async () => fake.started.length || undefined, 'first job entering agent');
  service.cancel(batch.runs[0].id);
  const done = await waitFor(async () => {
    const view = await service.getBatch(batch.id);
    return view.status === 'completed' ? view : undefined;
  }, 'second job to finish');
  assert.deepEqual(done.runs.map(run => run.status), ['canceled', 'completed']);
});

test('after closing and reopening, resume completes pending work without rerunning completed items', async t => {
  const { trajectories, goldFile, create } = await fixture(t);
  const hold = gate();
  const names = trajectories.map(file => path.basename(file));
  const fake = agents(async (file, signal) => { if (file === names[1]) await hold.wait(signal); });
  const service = create(fake.factory);
  const { gold, entries } = await select(service, trajectories, goldFile);
  const batch = await service.startBatch(gold.id, entries);
  await waitFor(async () => fake.started.includes(names[1]) || undefined, 'second item entering agent');
  await service.close();

  const remaining = agents();
  const reopened = create(remaining.factory);
  const pending = await reopened.getBatch(batch.id);
  assert.equal(pending.status, 'interrupted');
  assert.deepEqual(pending.runs.map(item => item.status), ['completed', 'interrupted', 'queued']);
  assert.deepEqual(remaining.started, []);
  await reopened.resumeBatch(batch.id);
  const done = await waitFor(async () => {
    const view = await reopened.getBatch(batch.id);
    return view.status === 'completed' ? view : undefined;
  }, 'queue to resume');
  assert.deepEqual(done.runs.map(run => run.status), ['completed', 'completed', 'completed']);
  assert.deepEqual(done.runs.map(run => run.id), batch.runs.map(run => run.id));
  assert.deepEqual(remaining.started, names.slice(1));
});
