import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EgressView } from '../src/admin/egress-view';
import { EgressMonitorPanel } from '../src/admin/egress-monitor';
import type { AdminEgressSnapshot } from '../src/shared/egress';

const now = new Date().toISOString();
const snapshot: AdminEgressSnapshot = {
  config: { enabled: true, listenHost: '127.0.0.1', listenPort: 18443, publicHost: 'localhost', upstreamMode: 'direct', upstreamHost: '', upstreamPort: 0, upstreamUsername: '', codex: true, cursor: true, claude: true },
  running: true, fingerprint: '', inviteCode: '', hasUpstreamPassword: false, activeConnections: 0,
  events: [{ id: 'record', at: now, username: 'previous-member', provider: 'cursor', target: 'example.invalid', status: 'closed', bytesUp: 1, bytesDown: 2 }],
  monitor: {
    startedAt: now, sampledAt: now, bytesUp: 0, bytesDown: 0, upPerSecond: 0, downPerSecond: 0, connections: 0, failures: 0, rejections: 0, activeTunnels: 0, members: [], history: [],
    cliReports: (['codex', 'cursor', 'claude'] as const).map(provider => ({ provider, clientId: provider, sessionId: provider, username: `live-${provider}-member`, address: '127.0.0.1', updatedAt: now, connection: { state: 'connected' } })),
  },
};

test('network egress only offers Codex and Claude Code and preserves legacy diagnostics', () => {
  const html = renderToStaticMarkup(<EgressView snapshot={snapshot} remote={{ busy: false, connected: false, verified: false }} refresh={async () => {}}/>);
  assert.match(html, /Codex、Claude Code/);
  assert.match(html, /type="checkbox"[^>]*\/>Codex<\/label>/);
  assert.match(html, /type="checkbox"[^>]*\/>Claude Code<\/label>/);
  assert.doesNotMatch(html, /type="checkbox"[^>]*\/>Cursor<\/label>/);
  assert.match(html, /测试 Codex.*测试 Claude Code/);
  assert.doesNotMatch(html, /测试 Cursor|live-cursor-member/);
  assert.match(html, /previous-member<\/td><td>Cursor<\/td>/);
  assert.equal(snapshot.config.cursor, true);
});

test('live monitor treats legacy-only reports as no visible CLI reports', () => {
  const monitor = { ...snapshot.monitor!, cliReports: snapshot.monitor!.cliReports.filter(report => report.provider === 'cursor') };
  const html = renderToStaticMarkup(<EgressMonitorPanel snapshot={{ ...snapshot, monitor }}/>);
  assert.match(html, /暂无上报/);
  assert.doesNotMatch(html, /live-cursor-member|>Cursor</);
});
