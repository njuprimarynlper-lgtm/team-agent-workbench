import type { LogScope } from '../shared/logs';
import type { GuardSizeDiagnostic } from './codex-guard-size';
import { accountLogScope, logsFor, redactLogText } from './logging';

export const codexSizeLogName = 'codex.request.size_rejected';

export function codexSizeLogScope(data: GuardSizeDiagnostic): LogScope {
  return { provider: 'codex', turnId: data.turnId, relatedIds: data.threadId ? [data.threadId] : undefined };
}

export function codexSizeLogFields(data: GuardSizeDiagnostic) {
  const { threadId, turnId, ...sizes } = data;
  return { level: 'warning' as const, outcome: 'rejected', code: 'CODEX_REQUEST_TOO_LARGE', detail: redactLogText(JSON.stringify(sizes)) };
}

export function recordCodexSizeRejection(root: string, data: GuardSizeDiagnostic, scope?: LogScope) {
  return logsFor(root).record('diagnostic', codexSizeLogName, accountLogScope(root, { ...scope, ...codexSizeLogScope(data) }), codexSizeLogFields(data));
}
