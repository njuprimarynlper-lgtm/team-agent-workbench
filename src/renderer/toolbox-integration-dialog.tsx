import React, { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';
import { uiErrorMessage } from '../shared/user-failure';
import { ErrorLogLink } from './error-notice';

export const formatError = (failure: unknown, operation: string) => uiErrorMessage(failure, { operation, domain: 'local' });

export function IntegrationAlert({ error }: { error: string }) {
  return <div className="inline-error" role="alert">{error} <ErrorLogLink message={error}/></div>;
}

export function IntegrationDialog({ title, close, busy = false, children }: React.PropsWithChildren<{
  title: string; close(): void; busy?: boolean;
}>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => { element?.close(); };
  }, []);
  return <dialog ref={dialog} className="toolbox-integration-dialog" aria-labelledby={titleId} onCancel={event => {
    event.preventDefault();
    if (!busy) close();
  }}>
    <header><h2 id={titleId}>{title}</h2><button type="button" className="icon" aria-label="关闭窗口" disabled={busy} onClick={close}><X size={18}/></button></header>
    {children}
  </dialog>;
}
