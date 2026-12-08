import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';

const required = ['--restricted', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands'];
const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log(process.env.TOOLBOX_FIXTURE_OLD ? '--print' : [...required, '--setting-sources', '--tools', '--settings', '--system-prompt'].join('\n'));
} else {
  if (required.some(flag => !args.includes(flag)) || !args.includes('--setting-sources=') || !args.includes('--tools=')) process.exit(2);
  const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
  const config = JSON.parse(await fs.readFile(args[args.indexOf('--mcp-config') + 1], 'utf8'));
  const files = config.mcpServers.teamagent_toolbox_files;
  const profile = process.env.CLAUDE_CONFIG_DIR;
  const forbidden = await Promise.all(['settings.json', '.credentials.json', 'CLAUDE.md', 'projects'].map(name => fs.stat(path.join(profile, name)).then(() => name, () => null)));
  if (settings.autoMemoryEnabled !== false || forbidden.some(Boolean) || !files?.url) process.exit(3);
  const tools = ['mcp__teamagent_toolbox_files__read_toolbox_file', 'mcp__fixture__query'];
  const session_id = 'native-fixture';
  const history = [];
  const send = value => console.log(JSON.stringify(value));
  const callFile = async (file, offset) => {
    const response = await fetch(files.url, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'read_toolbox_file', arguments: { path: file, offset } } }) });
    return (await response.json()).result;
  };
  const lines = readline.createInterface({ input: process.stdin });
  for await (const line of lines) {
    const event = JSON.parse(line);
    if (event.type !== 'user') continue;
    const text = event.message.content[0].text;
    if (text.includes('WAIT_FOR_ABORT')) continue;
    if (text.includes('REPORT_BAD_TOOL')) {
      send({ type: 'system', subtype: 'init', session_id, model: 'fixture-claude-resolved', tools: [...tools, 'Bash'] });
      continue;
    }
    history.push(text);
    send({ type: 'system', subtype: 'init', session_id, model: 'fixture-claude-resolved', tools,
      mcp_servers: Object.keys(config.mcpServers).map(name => ({ name, status: 'connected' })) });
    send({ type: 'stream_event', session_id, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'working' } } });
    const file = await callFile('inputs/report.txt', 0);
    const outside = await callFile('inputs/../../source/CLAUDE.md', 0);
    const available = Object.keys(config.mcpServers);
    send({ type: 'result', session_id, is_error: false, result: JSON.stringify({ history, file, outside, available,
      credentialForwarded: process.env.ANTHROPIC_AUTH_TOKEN === 'fixture-only-credential',
      unwantedSetting: !!process.env.TOOLBOX_UNWANTED_SETTING,
    }) });
  }
}
