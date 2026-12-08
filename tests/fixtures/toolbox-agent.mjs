import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const home = process.env.CODEX_HOME;
const events = readline.createInterface({ input: process.stdin });
const threadId = 'isolated-thread';
const write = message => process.stdout.write(JSON.stringify(message) + '\n');
const notify = (method, params) => write({ method, params: { threadId, ...params } });
const answer = (id, result = {}) => write({ id, result });
const fail = id => write({ id, error: { code: -32602, message: 'Unexpected test request' } });
let count = 0;
let turn;
const notices = new Map();

events.on('line', line => {
  const { id, method, params, result } = JSON.parse(line);
  if (method === 'initialized') return;
  if (method === 'initialize' || method === 'configRequirements/read') return answer(id);
  if (method === 'getAuthStatus') return answer(id, { requiresOpenaiAuth: false });
  if (method === 'config/read') {
    const text = fs.readFileSync(path.join(home, 'config.toml'), 'utf8');
    const features = Object.fromEntries(text.split('[features]\n')[1].split('\n[')[0].trim().split('\n').map(row => {
      const [key, value] = row.split(' = ');
      return [key, value === 'true'];
    }));
    if (process.env.TOOLBOX_FIXTURE_MODE === 'bad-memory') features.memories = true;
    return answer(id, { config: {
      features, memories: { use_memories: false, generate_memories: false }, project_doc_max_bytes: 0,
      web_search: 'disabled', cli_auth_credentials_store: 'ephemeral', mcp_oauth_credentials_store: 'file',
      mcp_servers: text.includes('[mcp_servers."example.server"]') ? { 'example.server': {
        enabled: true, url: 'http://127.0.0.1:12345/mcp', default_tools_approval_mode: text.includes('default_tools_approval_mode = "approve"') ? 'approve' : 'prompt',
      } } : {},
    } });
  }
  if (method === 'thread/start') {
    if (params.history || params.threadId || !params.ephemeral || params.environments?.length || params.selectedCapabilityRoots?.length
      || params.dynamicTools?.length !== 1 || fs.existsSync(path.join(home, 'AGENTS.md')) || fs.existsSync(path.join(home, 'memories')) || fs.existsSync(path.join(home, 'skills')))
      return fail(id);
    return answer(id, { thread: { id: threadId, ephemeral: true, environments: [] }, sandbox: { type: 'readOnly', networkAccess: false }, cwd: params.cwd,
      approvalPolicy: 'never', model: params.model || 'fixture-model', reasoningEffort: 'low' });
  }
  if (method === 'thread/memory/read') return answer(id, { summary: null });
  if (method === 'turn/start') {
    if (params.threadId !== threadId || params.environments?.length) return fail(id);
    const turnId = `turn-${++count}`;
    turn = { turnId, input: params.input };
    notify('turn/started', { turn: { id: turnId } });
    answer(id, { turn: { id: turnId } });
    if (process.env.TOOLBOX_FIXTURE_MODE === 'hold') return;
    notify('item/agentMessage/delta', { turnId, delta: '进度' });
    for (const [name, file] of [['read-ok', 'inputs/data.txt'], ['read-bad', 'inputs/../../home/config.toml']]) {
      write({ id: name, method: 'item/tool/call', params: { threadId, turnId, tool: 'read_toolbox_file', arguments: { path: file } } });
    }
    return;
  }
  if (id === 'read-ok' || id === 'read-bad') {
    notices.set(id, result);
    if (notices.size !== 2) return;
    const { turnId, input } = turn;
    const text = JSON.stringify({ input, historyLength: count, visible: notices.get('read-ok'), outside: notices.get('read-bad') });
    notices.clear();
    notify('item/completed', { turnId, item: { type: 'agentMessage', phase: 'final_answer', text } });
    notify('turn/completed', { turn: { id: turnId, status: 'completed', items: [] } });
    return;
  }
  return fail(id);
});
