import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LogsPanel } from '../../src/renderer/logs-panel';
import type { AgentSession } from '../../src/shared/types';
import type { LogRef } from '../../src/shared/logs';
import '../../src/renderer/styles.css';

const calls: { action: string; payload?: any }[] = [];
Object.assign(window, { logPanelCalls: calls });
const sessions = [
  { id: '11111111-1111-4111-8111-111111111111', title: '项目一会话', status: 'idle', binding: { project: { id: 'project-one', name: '项目一' } } },
  { id: '22222222-2222-4222-8222-222222222222', title: '项目二会话', status: 'idle', binding: { project: { id: 'project-two', name: '项目二' } } },
] as AgentSession[];
const record = { schema: 1, id: '33333333-3333-4333-8333-333333333333', at: '2026-11-27T00:30:00Z', category: 'diagnostic', version: '2.3.53', instance: 'fixture', level: 'error', name: 'renderer.error', detail: '演示错误详情' };
const coverage = { malformed: 0, missingFiles: 0, legacyScopeSkipped: 0, scannedBytes: 0, truncated: false };
const api = { async call<T>(action: string, payload?: unknown): Promise<T> {
  calls.push({ action, payload: structuredClone(payload) });
  if (action === 'logs.query') return { items: [record], coverage } as T;
  if (action === 'logs.get') return { record, coverage } as T;
  if (action === 'logs.status') return { diagnostic: { bytes: 0, limit: 30 * 1024 ** 2, days: 14 }, workflow: { bytes: 0, limit: 20 * 1024 ** 2, days: 90 }, traces: { bytes: 0, sessions: 0 }, queued: 0, queueBytes: 0, suppressed: 0 } as T;
  if (action === 'logs.export') return { path: 'diagnostics.zip' } as T;
  throw Error('Unexpected fixture API: ' + action);
} };
function App() {
  const [logRef, setLogRef] = useState<LogRef>();
  return <><button onClick={() => setLogRef({ id: record.id, operationId: 'specific-operation' })}>定位演示错误</button><LogsPanel api={api} sessions={sessions} close={() => {}} logRef={logRef}/></>;
}
createRoot(document.getElementById('root')!).render(<App/>);
