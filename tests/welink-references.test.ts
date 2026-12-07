import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import type { WeLinkCli } from '../src/core/welink-cli';
import { prepareWeLinkReferences, previewWeLinkReferences } from '../src/core/welink-references';
import type { SourceFile } from '../src/shared/types';
import type { WeLinkConversation, WeLinkPickedSource } from '../src/shared/welink';

const group = { kind: 'group', id: '41', name: 'Planning' } satisfies WeLinkConversation;
const person = { kind: 'person', id: '41', name: 'Alex' } satisfies WeLinkConversation;
const firstFile = { spaceId: '91', id: '9007199254740993', name: 'plan.txt', path: '/plan.txt' };
const secondFile = { spaceId: '91', id: '9007199254740994', name: 'notes.txt', path: '/notes.txt' };

function message(id: string, timestamp = '2026-12-01T10:00:00.000Z') {
  return { id, timestamp, sender: 'Alex', text: 'Selected message ' + id };
}

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'welink-references-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'session-1', 'sources');
  const downloads: { spaceId: string; fileId: string }[] = [];
  let failingFile: string | undefined;
  const downloader: Pick<WeLinkCli, 'withOneboxDownload'> = {
    async withOneboxDownload(input, useFile) {
      downloads.push(input);
      if (input.fileId === failingFile) throw new Error('Fixture download failed');
      const downloadDir = await fs.mkdtemp(path.join(root, 'download-'));
      try {
        const file = path.join(downloadDir, `onebox-${input.fileId}.txt`);
        await fs.writeFile(file, 'Frozen Onebox file ' + input.fileId);
        return await useFile(file);
      } finally {
        await fs.rm(downloadDir, { recursive: true, force: true });
      }
    },
  };
  const boundSpace = async (groupId: string) => groupId === group.id ? firstFile.spaceId : undefined;
  const prepare = (selections: WeLinkPickedSource[], sources: SourceFile[] = [], target = directory) =>
    prepareWeLinkReferences(target, selections, sources, boundSpace, downloader);
  return { root, directory, downloader, downloads, prepare, failDownload: (fileId?: string) => { failingFile = fileId; } };
}

test('WeLink freezes a batch of group messages, contact messages, and Onebox files for preview', async t => {
  const { directory, downloads, prepare } = await fixture(t);
  const ordered = [
    message('99', '2026-12-01T09:00:00.000Z'),
    message('2'), message('10'), message('18014398509481984000'), message('18014398509481984001'),
  ];
  const directMessage = message('2');
  const { created, reused } = await prepare([
    { conversation: group, messages: [...ordered].reverse().concat(ordered[1]), files: [firstFile, firstFile] },
    { conversation: person, messages: [directMessage], files: [] },
  ]);

  assert.deepEqual(reused, []);
  assert.equal(created.length, 3);
  assert.deepEqual(downloads, [{ spaceId: firstFile.spaceId, fileId: firstFile.id }]);
  for (const source of created) {
    assert.equal(source.userAttachment, true);
    assert.equal(path.dirname(path.dirname(source.localPath)), directory);
    const contents = await fs.readFile(source.localPath);
    assert.equal(source.size, contents.length);
    assert.equal(source.sha256, createHash('sha256').update(contents).digest('hex'));
  }

  const groupMessages = created.find(source => source.welink?.conversation.kind === 'group' && source.welink.kind === 'messages');
  const groupFile = created.find(source => source.welink?.kind === 'file');
  const contactMessages = created.find(source => source.welink?.conversation.kind === 'person');
  assert.ok(groupMessages?.welink?.kind === 'messages');
  assert.ok(groupFile?.welink?.kind === 'file');
  assert.ok(contactMessages);
  assert.deepEqual(groupMessages.welink.messageIds, ordered.map(({ id }) => id));
  assert.deepEqual(JSON.parse(await fs.readFile(groupMessages.localPath, 'utf8')), { conversation: group, messages: ordered });
  assert.equal(await fs.readFile(groupFile.localPath, 'utf8'), 'Frozen Onebox file ' + firstFile.id);
  assert.deepEqual(await previewWeLinkReferences([groupFile, groupMessages]), {
    conversation: group,
    messages: ordered,
    files: [{ ...firstFile, name: `onebox-${firstFile.id}.txt` }],
  });
  assert.deepEqual(await previewWeLinkReferences([contactMessages]), { conversation: person, messages: [directMessage], files: [] });
  await assert.rejects(previewWeLinkReferences([groupMessages, contactMessages]), /同一 WeLink 对话/);
});

test('WeLink retries reuse intact snapshots and freeze only newly selected messages', async t => {
  const { directory, downloads, prepare } = await fixture(t);
  const earlier = message('2', '2026-12-01T09:00:00.000Z');
  const later = message('3');
  const selection = { conversation: group, messages: [later], files: [firstFile] };
  const first = await prepare([selection]);
  const originalDirectories = await fs.readdir(directory);
  const retry = await prepare([selection], first.created);
  assert.deepEqual(retry.created, []);
  assert.deepEqual(retry.reused, first.created);
  assert.deepEqual(await fs.readdir(directory), originalDirectories);

  const next = await prepare([{ ...selection, messages: [later, earlier] }], first.created);
  assert.equal(next.created.length, 1);
  assert.deepEqual(next.reused, first.created);
  assert.deepEqual(await previewWeLinkReferences(next.created), { conversation: group, messages: [earlier], files: [] });
  const preview = await previewWeLinkReferences([...next.reused, ...next.created]);
  assert.deepEqual(preview.messages, [earlier, later]);
  assert.equal(downloads.length, 1);
});

test('WeLink reuses a replacement Onebox snapshot after the original is missing', async t => {
  const { downloads, prepare } = await fixture(t);
  const selection = { conversation: group, messages: [], files: [firstFile] };
  const first = await prepare([selection]);
  assert.equal(first.created.length, 1);
  await fs.unlink(first.created[0].localPath);
  const replacement = await prepare([selection], first.created);
  assert.equal(replacement.created.length, 1);
  assert.deepEqual(replacement.reused, []);
  const retry = await prepare([selection], [...first.created, ...replacement.created]);
  assert.deepEqual(retry.created, []);
  assert.deepEqual(retry.reused, replacement.created);
  assert.equal(downloads.length, 2);
});

test('WeLink reselects an exact subset of a hidden message snapshot and detects changes before preview', async t => {
  const { prepare } = await fixture(t);
  const selected = message('2');
  const old = await prepare([{ conversation: group, messages: [selected, message('3')], files: [] }]);
  assert.equal(old.created.length, 1);
  const hidden = { ...old.created[0], hiddenFromComposer: true };
  const reselected = await prepare([{ conversation: group, messages: [selected], files: [] }], [hidden]);
  assert.deepEqual(reselected.reused, []);
  assert.equal(reselected.created.length, 1);
  assert.deepEqual(await previewWeLinkReferences(reselected.created), { conversation: group, messages: [selected], files: [] });
  assert.equal((await previewWeLinkReferences([hidden])).messages.length, 2);

  const { localPath } = reselected.created[0];
  const body = await fs.readFile(localPath, 'utf8');
  await fs.writeFile(localPath, body.replace('Selected', 'Modified'));
  await assert.rejects(previewWeLinkReferences(reselected.created), /聊天快照已缺失或变化/);
});

test('WeLink rejects a stale group binding anywhere in a batch before staging or downloading', async t => {
  const { directory, downloader, downloads } = await fixture(t);
  const boundSpace = async (groupId: string) => groupId === group.id ? '91' : '92';
  await assert.rejects(prepareWeLinkReferences(directory, [
    { conversation: group, messages: [message('2')], files: [firstFile] },
    { conversation: { ...group, id: '42' }, messages: [], files: [secondFile] },
  ], [], boundSpace, downloader), /群空间绑定已变化/);
  assert.deepEqual(downloads, []);
  await assert.rejects(fs.stat(directory), { code: 'ENOENT' });
});

test('WeLink discards the whole staged batch when the second download fails', async t => {
  const { directory, downloads, failDownload, prepare } = await fixture(t);
  const selection = { conversation: group, messages: [message('2')], files: [firstFile, secondFile] };
  const previous = await prepare([{ ...selection, messages: [message('1')], files: [] }]);
  const originalDirectories = await fs.readdir(directory);
  failDownload(secondFile.id);
  await assert.rejects(prepare([selection], previous.created), /Fixture download failed/);
  assert.deepEqual(downloads.map(({ fileId }) => fileId), [firstFile.id, secondFile.id]);
  assert.deepEqual(await fs.readdir(directory), originalDirectories);
  assert.deepEqual((await previewWeLinkReferences(previous.created)).messages, [message('1')]);

  failDownload();
  const retried = await prepare([selection], previous.created);
  assert.equal(retried.created.length, 3);
  assert.equal((await previewWeLinkReferences(retried.created)).files.length, 2);
});

test('WeLink prepares independent snapshots for different session source directories', async t => {
  const { root, downloads, prepare } = await fixture(t);
  const selections = [{ conversation: group, messages: [message('2')], files: [firstFile] }];
  const first = await prepare(selections);
  const second = await prepare(selections, [], path.join(root, 'session-2', 'sources'));
  assert.deepEqual(second.reused, []);
  assert.deepEqual(await previewWeLinkReferences(second.created), await previewWeLinkReferences(first.created));
  assert.ok(second.created.every(source => first.created.every(other => source.id !== other.id && source.localPath !== other.localPath)));
  assert.equal(downloads.length, 2);
});
