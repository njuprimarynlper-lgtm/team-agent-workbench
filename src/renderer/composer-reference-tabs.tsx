import { contextualError } from './contextual-error';
import { ErrorLogLink } from './error-notice';
import { uiErrorMessage } from '../shared/user-failure';
import { usePopupDismiss } from './popup-dismiss';
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, FileText, MessageSquare, X } from 'lucide-react';
import type { AgentSession, FilePreview, SourceFile, WorkbenchAPI } from '../shared/types';
import { resultLabelTitle } from '../shared/result-labels';
import { sortWeLinkMessages, weLinkConversationKey, weLinkFileKey, type WeLinkPickedSource } from '../shared/welink';
import { composerReferenceLayout, pendingComposerReferences, toggleComposerReference } from './composer-references';
import { Markdown } from './markdown';
import { isPathReference } from '../shared/session-context';

export interface ComposerReferenceControls {
  sourceIds: string[];
  select: (ids: string[]) => void;
  detach: (source: SourceFile) => Promise<void>;
  detachWeLink?: (sources: SourceFile[]) => Promise<void>;
  detaching?: boolean;
}

type PendingReference = ReturnType<typeof pendingComposerReferences>[number];
type Reference = {
  key: string;
  title: string;
  selected: boolean;
  partiallySelected: boolean;
  automatic: boolean;
  removable: boolean;
} & (
  { kind: 'file'; source: SourceFile } |
  { kind: 'welink'; members: PendingReference[] }
);
type ReferencePreview = { kind: 'file'; value: FilePreview } | { kind: 'welink'; value: WeLinkPickedSource };

function groupReferences(pending: PendingReference[], canDetachWeLink: boolean): Reference[] {
  const items = new Map<string, Reference>();
  for (const item of pending) {
    const { source } = item;
    if (!source.welink) {
      items.set(source.id, { ...item, key: source.id, title: resultLabelTitle(source.name), kind: 'file', partiallySelected: false });
      continue;
    }
    const { conversation } = source.welink;
    const key = `welink:${weLinkConversationKey(conversation)}`;
    const group = items.get(key);
    if (group?.kind === 'welink') {
      group.members.push(item);
    } else {
      items.set(key, {
        key, title: conversation.name, kind: 'welink', members: [item],
        selected: false, partiallySelected: false, automatic: false, removable: false,
      });
    }
  }
  return [...items.values()].map(item => {
    if (item.kind === 'file') return item;
    const selected = item.members.every(member => member.selected);
    return {
      ...item, selected, partiallySelected: !selected && item.members.some(member => member.selected),
      automatic: item.members.every(member => member.automatic),
      removable: canDetachWeLink && item.members.every(member => member.removable),
    };
  });
}

const weLinkTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function WeLinkReferencePreview({ source }: { source: WeLinkPickedSource }) {
  const { conversation, files } = source;
  const messages = sortWeLinkMessages([...source.messages]);
  return <div className="composer-welink-preview">
    {messages.length > 0 && <section>
      <h3>聊天记录 · 从早到晚</h3>
      <ol>{messages.map(message => {
        const sender = message.senderName || (conversation.kind === 'person' && message.sender === conversation.id ? conversation.name : message.sender);
        return <li key={message.id}>
          <small>{sender || '未知发送者'}{message.timestamp && <> · <time dateTime={message.timestamp}>{weLinkTime.format(new Date(message.timestamp))}</time></>}</small>
          <p>{message.text || '此消息没有可显示的文字。'}</p>
        </li>;
      })}</ol>
    </section>}
    {files.length > 0 && <section>
      <h3>群空间文件</h3>
      <ul>{files.map(file => <li key={weLinkFileKey(file)}><span>{file.name}</span><p><small>{file.path}</small></p></li>)}</ul>
    </section>}
  </div>;
}

export function ComposerReferenceTabs({ session, api, controls, locked, removalLocked, syncOpen, onOpen }: {
  session: AgentSession; api: WorkbenchAPI; controls: ComposerReferenceControls;
  locked: boolean; removalLocked: boolean; syncOpen: boolean; onOpen: () => void;
}) {
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement | null>(null), request = useRef(0), removing = useRef(false);
  const [width, setWidth] = useState(0), [open, setOpen] = useState<string>(), [preview, setPreview] = useState<ReferencePreview>();
  const [loading, setLoading] = useState(false), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [removeError, setRemoveError] = useState('');
  const panelId = useId();
  const items = groupReferences(pendingComposerReferences(session, controls.sourceIds), !!controls.detachWeLink);
  const layout = composerReferenceLayout(width, items.length);
  const selected = items.find(item => item.key === open), disabled = locked || !!controls.detaching || busy;
  useLayoutEffect(() => {
    const element = root.current; if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    measure(); const observer = new ResizeObserver(measure); observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const close = (focus = false) => {
    request.current++; setOpen(undefined); setLoading(false); setError('');
    if (focus) (trigger.current?.isConnected ? trigger.current : root.current?.querySelector<HTMLButtonElement>('.composer-reference-more, .composer-reference-tab')
      || root.current?.closest('.session-composer-tabs')?.querySelector<HTMLButtonElement>('.session-sync-tab'))?.focus();
  };
  useEffect(() => { if (syncOpen) close(); }, [syncOpen]);
  useEffect(() => () => { request.current++; }, []);
  useEffect(() => { if (open && (open === 'all' ? !layout.hidden : !selected)) close(true); }, [open, !!selected, layout.hidden]);
  usePopupDismiss(!!open, root, reason => close(reason === 'escape'));
  const show = async (item: Reference, button: HTMLButtonElement | null) => {
    trigger.current = button; onOpen(); setOpen(item.key); setPreview(undefined); setError(''); setLoading(true);
    const sequence = ++request.current;
    try {
      if (item.kind === 'welink') {
        const sourceIds = item.members.map(({ source }) => source.id);
        const value = await api.call<WeLinkPickedSource>('welink.preview', { id: session.id, sourceIds });
        if (sequence === request.current) setPreview({ kind: 'welink', value });
      } else {
        const value = await api.call<FilePreview>('session.source.preview', { id: session.id, sourceId: item.source.id });
        if (sequence === request.current) setPreview({ kind: 'file', value });
      }
    } catch (reason) {
      if (sequence !== request.current) return;
      const fallback = `这次没能预览“${item.title}”。选择仍保留，点“重试预览”再试。`;
      if (item.kind === 'welink') {
        setError(contextualError(reason, { domain: 'local', operation: '预览 WeLink 资料' }, { UNCLASSIFIED_FAILURE: fallback }));
      } else {
        const { source } = item;
        setError(contextualError(reason, { domain: 'local', operation: '预览参考资料' }, {
          FILE_ACCESS_DENIED: `无法预览“${source.localPath?.replaceAll('\\', '/').split('/').pop() || source.name}”：Windows 拒绝读取。该资料仍已选中。请先检查文件权限，再点“重试预览”，以免发送时也读不到。`,
          UNCLASSIFIED_FAILURE: `这次没能预览“${source.name}”。选择仍保留，点“重试预览”再试。`,
        }));
      }
    } finally {
      if (sequence === request.current) setLoading(false);
    }
  };
  const toggle = (item: Reference) => {
    if (item.kind === 'file') {
      controls.select(toggleComposerReference(session, controls.sourceIds, item.source));
      return;
    }
    const ids = item.members
      .filter(member => !member.automatic && member.selected === item.selected)
      .reduce((ids, member) => toggleComposerReference(session, ids, member.source), controls.sourceIds);
    controls.select(ids);
  };
  const detach = async (item: Reference, tabRemoveButton?: HTMLButtonElement) => {
    if (!item.removable || removing.current || removalLocked || disabled) return;
    removing.current = true; setBusy(true); setRemoveError('');
    try {
      if (item.kind === 'welink') await controls.detachWeLink?.(item.members.map(({ source }) => source));
      else await controls.detach(item.source);
      if (open === item.key) close(!tabRemoveButton);
      if (tabRemoveButton && (document.activeElement === tabRemoveButton || document.activeElement === document.body))
        root.current?.closest('.session-sync-frame')?.querySelector('textarea')?.focus();
    }
    catch (reason) { setRemoveError(uiErrorMessage(reason, { domain: 'local', operation: '移除附件' })); }
    finally { removing.current = false; setBusy(false); }
  };
  const checkbox = (item: Reference) => <input type="checkbox" aria-label={`下一条消息引用：${item.title}`}
    checked={item.selected} disabled={item.automatic || disabled}
    ref={element => { if (element) element.indeterminate = item.partiallySelected; }}
    onChange={() => toggle(item)}/>;
  return <div ref={root} className="composer-references" aria-label="待发送的参考资料">
    {items.slice(0, layout.visible).reverse().map((item, index) => {
      const { title } = item;
      const status = item.selected ? '待发送' : item.partiallySelected ? '部分待发送' : '未选用';
      return <div key={item.key} className={'composer-reference-chip composer-edge-tab' + (item.selected || item.partiallySelected ? ' selected' : '')} style={{ width: layout.width, zIndex: index + 1 }}>
        <button type="button" className="composer-reference-tab" title={`${title} · ${status}`} aria-label={`查看参考资料：${title}`} aria-expanded={open === item.key} aria-controls={panelId} onClick={event => void show(item, event.currentTarget)}>{title}</button>
        {item.removable && <button type="button" className="composer-reference-remove" aria-label={`移除附件：${title}`} disabled={removalLocked || disabled} title={removalLocked ? '当前操作结束后可移除' : '移除' + title} onClick={event => void detach(item, event.currentTarget)}><X size={13}/></button>}
      </div>;
    })}
    {layout.hidden > 0 && <button type="button" className="composer-reference-more composer-edge-tab" style={{ zIndex: layout.visible + 1 }} aria-label={`更多参考资料，共 ${items.length} 份，已折叠 ${layout.hidden} 份`} aria-expanded={open === 'all'} aria-controls={panelId} title="查看全部参考资料" onClick={event => { trigger.current = event.currentTarget; if (open === 'all') close(); else { request.current++; onOpen(); setError(''); setLoading(false); setOpen('all'); } }}><span>更多 {layout.hidden}</span><ChevronDown size={11} aria-hidden="true"/></button>}
    {open && (open === 'all' || selected) && <section id={panelId} className="composer-reference-panel" aria-label={open === 'all' ? '全部待发送资料' : '参考资料详情'}>
      <header><b>{open === 'all' ? `参考资料 · ${items.length}` : selected?.title}</b><button type="button" className="text-button" aria-label="关闭参考资料" onClick={() => close(true)}>收起</button></header>
      {open === 'all' ? <div className="composer-reference-list">{items.map(item => <div className="composer-reference-row" key={item.key}>
        {checkbox(item)}
        <button type="button" className="composer-reference-name" title={item.title} onClick={event => void show(item, event.currentTarget)}>{item.kind === 'welink' ? <MessageSquare size={13}/> : <FileText size={13}/>}<span>{item.title}</span>{item.automatic && <small>自动</small>}</button>
        {item.removable && <button type="button" className="icon" disabled={removalLocked || disabled} aria-label={`撤销加入：${item.title}`} title={removalLocked ? '当前操作结束后可撤销' : '从此会话移除，下一条消息不会引用'} onClick={() => void detach(item)}><X size={13}/></button>}
      </div>)}</div> : selected && <>
        <label className="composer-reference-choice">{checkbox(selected)}<span>{selected.automatic ? '自动引用' : '随下一条消息发送'}</span></label>
        {selected.kind === 'file' && isPathReference(selected.source) && <p className="muted small composer-reference-path">仅关联路径，模型按需读取原文件当前内容。<br/><code>{selected.source.localPath}</code></p>}
        <div className="composer-reference-body">
          {loading && <p role="status">正在读取…</p>}
          {preview?.kind === 'welink' && <WeLinkReferencePreview source={preview.value}/>}
          {preview?.kind === 'file' && selected.kind === 'file' && <>
            {preview.value.type === 'text' ? /\.md$/i.test(selected.source.localPath) ? <Markdown text={preview.value.content}/> : <pre>{preview.value.content}</pre> : preview.value.type === 'image' ? <img src={preview.value.content} alt={preview.value.name}/> : <p>此格式暂不支持预览。</p>}
            {preview.value.truncated && <p className="muted small">仅预览前 512 KB。</p>}
          </>}
        </div>
        {selected.removable && <footer><button type="button" className="text-button" aria-label={`撤销加入：${selected.title}`} disabled={removalLocked || disabled} title={removalLocked ? '当前操作结束后可移除' : undefined} onClick={() => void detach(selected)}>{busy ? '正在移除…' : '移除引用'}</button></footer>}
      </>}
      {error && <p className="inline-error" role="alert">{error} {selected && <button type="button" className="text-button" disabled={loading} onClick={() => void show(selected, trigger.current)}>重试预览</button>} <ErrorLogLink message={error}/></p>}
    </section>}
    {removeError && <div className="composer-reference-remove-error" role="alert">{removeError} <ErrorLogLink message={removeError}/> <button type="button" className="text-button" onClick={() => setRemoveError('')}>关闭</button></div>}
  </div>;
}
