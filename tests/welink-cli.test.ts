import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { WeLinkCli } from '../src/core/welink-cli';

test('WeLink group and person search preserve IDs and select the messaging account', async () => {
  const cli = new WeLinkCli(async args => {
    assert.equal(args[0], 'search');
    assert.equal(args[2], '--text=-demo');
    return args[1] === 'group'
      ? '{"search_group_cli":{"code":"200","data":[{"groupId":1020151792455119071,"groupName":"示例群"}]},"verify-sign":{"code":"200"}}'
      : '{"search_cli_person":{"code":"200","data":[{"uid":"opaque","employeeNumber":"00800001","chineseName":"示例","welinkId":"a00800001"}]}}';
  });
  const [group] = await cli.searchConversations({ kind: 'group', query: ' -demo ' });
  const [person] = await cli.searchConversations({ kind: 'person', query: '-demo' });
  assert.equal(group.id, '1020151792455119071');
  assert.equal(person.id, 'a00800001');
  assert.equal(person.name, '示例');
});

test('WeLink history pages use exact numeric cursors and show readable message summaries', async () => {
  const conversation = { kind: 'group' as const, id: '1020151792455119071' };
  const cli = new WeLinkCli(async args => {
    assert.deepEqual(args.slice(0, 6), ['im', 'query-history-message', '--group-id', conversation.id, '--query-count', '2']);
    assert.deepEqual(args.slice(-2), ['--query-direction', '0']);
    if (args[7] === '0') {
      return '{"resultCode":"0","respData":{"minMsgId":9007199254740993,"msgTotalCount":2,"chatInfo":['
        + '{"msgId":9007199254740994,"sender":"a00800001","content":"hello","contentType":"TEXT_MSG","serverSendTime":1730000000000},'
        + '{"msgId":9007199254740993,"sender":"a00800002","content":"/:um_begin{https://example.invalid/token|file|1024|示例.txt|x}/:um_end","contentType":"FILE_MSG"}]}}';
    }
    assert.equal(args[7], '9007199254740993');
    return '{"resultCode":"0","respData":{"minMsgId":0,"maxMsgId":0,"msgTotalCount":0}}';
  });

  const first = await cli.listMessages({ conversation, limit: 2 });
  assert.equal(first.nextCursor, '9007199254740993');
  assert.deepEqual(first.messages.map(message => message.text), ['hello', '示例.txt']);
  assert.equal(first.messages[0].timestamp, new Date(1730000000000).toISOString());
  const older = await cli.listMessages({ conversation, before: first.nextCursor, limit: 2 });
  assert.deepEqual(older.messages, []);
  assert.equal(older.nextCursor, undefined);
});

test('Onebox lists typed entries and advances by the number of entries actually returned', async () => {
  const cli = new WeLinkCli(async args => {
    assert.deepEqual(args, ['onebox', 'folder-list', '--space-id', '7', '--folder-id', '0', '--limit', '4', '--offset', '3']);
    return '{"totalCount":10,"files":[{"id":9007199254740995,"name":"示例.txt","size":42}],"folders":[{"id":6,"name":"示例目录"}]}';
  });
  const page = await cli.listOnebox({ spaceId: '7', offset: 3, limit: 4 });
  assert.deepEqual(page.entries.map(({ id, name, kind, size }) => ({ id, name, kind, size })), [
    { id: '6', name: '示例目录', kind: 'folder', size: undefined },
    { id: '9007199254740995', name: '示例.txt', kind: 'file', size: 42 },
  ]);
  assert.equal(page.nextOffset, 5);
});

test('Onebox makes the selected download available only for the duration of the attachment callback', async () => {
  let output = '';
  const cli = new WeLinkCli(async (args, timeout) => {
    assert.deepEqual(args.slice(0, 7), ['onebox', 'file-download', '--space-id', '7', '--file-id', '9', '--output']);
    assert.ok(timeout && timeout > 0);
    output = args[7];
    await fs.writeFile(path.join(output, '示例.txt'), 'bytes');
    return 'Downloaded';
  });

  const bytes = await cli.withOneboxDownload({ spaceId: '7', fileId: '9' }, local => fs.readFile(local, 'utf8'));
  assert.equal(bytes, 'bytes');
  await assert.rejects(fs.stat(output), { code: 'ENOENT' });

  await assert.rejects(cli.withOneboxDownload({ spaceId: '7', fileId: '9' }, async () => {
    throw new Error('attachment failed');
  }), /attachment failed/);
  await assert.rejects(fs.stat(output), { code: 'ENOENT' });
});

test('WeLink service errors leave private payload details out of the UI', async () => {
  const cli = new WeLinkCli(async () => '{"verify-sign":{"code":"401","message":"private token and keyword"}}');
  await assert.rejects(cli.searchConversations({ kind: 'group', query: 'keyword' }), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /重新登录/);
    assert.doesNotMatch(error.message, /private|keyword/);
    return true;
  });
});


test('WeLink matches batched sender names by account and keeps only text from inline images', async () => {
  const cli = new WeLinkCli(async args => {
    if (args[0] === 'im') {
      return JSON.stringify({ resultCode: '0', respData: { chatInfo: [
        { msgId: '100', sender: 'a00800001', contentType: 'IMAGESPAN_MSG', content: 'before/:um_begin{https://example.invalid/secret|image}/:um_endafter' },
        { msgId: '99', sender: 'b00800002', contentType: 'TEXT_MSG', content: 'hello' },
        { msgId: '98', sender: 'a00800001', contentType: 'IMAGESPAN_MSG', content: '/:um_begin{https://example.invalid/secret' },
        { msgId: '97', sender: 'c00800003', contentType: 'TEXT_MSG', content: 'no display name' },
      ] } });
    }
    assert.deepEqual(args, ['contact', 'detail', 'a00800001', 'b00800002', 'c00800003']);
    return JSON.stringify({ code: '0', users: [
      { personAccount: 'b00800002', englishName: 'User B' },
      { personAccount: 'A00800001', chineseName: '示例甲' },
      { personAccount: 'unrequested', chineseName: '不可见' },
    ] });
  });
  const page = await cli.listMessages({ conversation: { kind: 'group', id: '7' } });
  assert.deepEqual(page.messages.map(({ sender, senderName, text }) => ({ sender, senderName, text })), [
    { sender: 'a00800001', senderName: '示例甲', text: 'beforeafter' },
    { sender: 'b00800002', senderName: 'User B', text: 'hello' },
    { sender: 'a00800001', senderName: '示例甲', text: '[图片]' },
    { sender: 'c00800003', senderName: undefined, text: 'no display name' },
  ]);
});
