import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronRight, FileSpreadsheet, FileText, Folder, FolderOpen, Link, MessageSquare, Search, Users, X } from 'lucide-react';
import { weLinkConversationKey as conversationKey, type WeLinkLinkedSource, type WeLinkPickedSource } from '../shared/welink';
import { contextualError } from './contextual-error';
import { useWeLinkPickerAuth, WeLinkPickerAuthPanel, type WeLinkPickerCall as PickerCall } from './welink-picker-auth';
import { useWeLinkSidebarResize, WeLinkSidebarSplitter } from './welink-sidebar-resize';
import './welink-picker.css';

export type { WeLinkPickedSource } from '../shared/welink';

type Conversation = WeLinkPickedSource['conversation'];
type Message = WeLinkPickedSource['messages'][number];
type FileReference = WeLinkPickedSource['files'][number];
type MessagePage = { messages: Message[]; nextCursor?: string };
type DirectoryEntry = { id: string; name: string; kind: 'folder' | 'file'; size?: number; updatedAt?: string };
type DirectoryPage = { spaceId: string; folderId?: string; entries: DirectoryEntry[]; nextOffset?: number };
type SpaceReview = { spaceId: string; root: DirectoryPage; token: string };

type PickerProps = {
  sessionId: string;
  sessionTitle: string;
  api?: Pick<typeof window.workbench, 'call'>;
  linked?: readonly WeLinkLinkedSource[];
  onClose: () => void;
  onCommit: (sources: WeLinkPickedSource[]) => void | Promise<void>;
};

type LinkedFile = Pick<FileReference, 'spaceId' | 'id'>;
const fileKey = (file: LinkedFile) => JSON.stringify([file.spaceId, file.id]);
const kindLabel = (conversation: Conversation) => conversation.kind === 'group' ? '群聊' : '联系人';
const sourceIcon = (conversation: Conversation) => conversation.kind === 'group' ? Users : MessageSquare;
const entryIcon = (entry: DirectoryEntry) => entry.kind === 'folder' ? Folder : /\.xlsx?$/i.test(entry.name) ? FileSpreadsheet : FileText;

function toggleItemBy<T>(items: T[], item: T, key: (value: T) => string) {
  const match = items.find(candidate => key(candidate) === key(item));
  return match ? items.filter(candidate => candidate !== match) : [...items, item];
}

const messageTypeLabels: Record<string, string> = {
  FILE_MSG: '文件', PICTURE_MSG: '图片', IMAGE_MSG: '图片', IMAGESPAN_MSG: '图文', CARD_MSG: '卡片', VOICE_MSG: '语音', VIDEO_MSG: '视频',
};
const formatTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function messageTime(timestamp: string | undefined) {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? '' : formatTime.format(date);
}

function messageType(message: Message) {
  const type = message.type;
  return !type || /^(0|text(?:_msg)?|文本|文本消息)$/i.test(type) ? '' : messageTypeLabels[type] || type;
}

function messageSender(message: Message, conversation: Conversation) {
  return message.senderName || (conversation.kind === 'person' && message.sender === conversation.id ? conversation.name : message.sender || '未知发送者');
}

function messageBody(message: Message) {
  return message.text || (messageType(message) ? `此${messageType(message)}消息没有可显示的文字。` : '此消息没有可显示的文字。');
}

function readError(error: unknown, operation: string) {
  return contextualError(error, { domain: 'local', operation }, {
    UNCLASSIFIED_FAILURE: `${operation}失败，请稍后重试。`,
  });
}

function useModal(ref: React.RefObject<HTMLDialogElement | null>) {
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const launcher = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (launcher instanceof HTMLElement && launcher.isConnected) launcher.focus({ preventScroll: true });
    };
  }, [ref]);
}

function overBackdrop(event: React.MouseEvent<HTMLDialogElement>) {
  if (event.target !== event.currentTarget) return false;
  const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
  return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom;
}

function useBackdropDismiss(dismiss: () => void) {
  const startedOutside = useRef(false);
  return {
    onPointerDown: (event: React.PointerEvent<HTMLDialogElement>) => {
      startedOutside.current = event.button === 0 && overBackdrop(event);
    },
    onClick: (event: React.MouseEvent<HTMLDialogElement>) => {
      const close = startedOutside.current && overBackdrop(event);
      startedOutside.current = false;
      if (close) dismiss();
    },
  };
}

export function WeLinkSourcePreview({ source, onClose }: { source: WeLinkPickedSource; onClose: () => void }) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const messages = [...source.messages].sort((a, b) => (a.timestamp || '').localeCompare(b.timestamp || ''));
  useModal(dialog);
  const backdrop = useBackdropDismiss(onClose);
  return <dialog ref={dialog} className="modal welink-source-preview" aria-labelledby={title} {...backdrop} onCancel={event => { event.preventDefault(); onClose(); }}>
    <header><h2 id={title}>{source.conversation.name}</h2><button type="button" className="icon" aria-label="关闭资料预览" onClick={onClose}><X size={18}/></button></header>
    <div className="modal-body">
      {messages.length > 0 && <section><h3>聊天记录 · 从早到晚</h3><ul>{messages.map(message => <li key={message.id}>
        <small>{[messageTime(message.timestamp), messageSender(message, source.conversation), messageType(message)].filter(Boolean).join(' · ')}</small>
        <p>{messageBody(message)}</p>
      </li>)}</ul></section>}
      {source.files.length > 0 && <section><h3>群空间文件</h3><ul>{source.files.map(file => <li key={fileKey(file)}><span>{file.name}</span><p><small>{file.path}</small></p></li>)}</ul></section>}
    </div>
  </dialog>;
}

function ChatMessage({ conversation, message, picked, linked, disabled, onToggle }: {
  conversation: Conversation; message: Message; picked: boolean; linked: boolean; disabled: boolean; onToggle: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const sender = messageSender(message, conversation);
  const time = messageTime(message.timestamp);
  const type = messageType(message);
  const body = messageBody(message);
  const long = body.length > 260 || body.split('\n').length > 5;
  return <article className="welink-item">
    <label className="welink-select">
      <input type="checkbox" checked={picked || linked} disabled={disabled || linked} aria-label={`选择消息：${sender} ${body.slice(0, 90)}`} onChange={onToggle}/>
      <span className="welink-message">
        <span className="welink-message-meta"><strong>{sender}</strong>{time && <time dateTime={message.timestamp}>{time}</time>}{type && <span className="welink-kind">{type}</span>}{linked && <span>已关联</span>}</span>
        <span className={`welink-message-text${long && !expanded ? ' is-collapsed' : ''}`}>{body}</span>
      </span>
    </label>
    {long && <button type="button" className="text-button welink-expand" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? '收起全文' : '展开全文'}</button>}
  </article>;
}

function Directory({ spaceId, folders, page, picked, linked, disabled, onToggle, onOpen, onBack, onMore }: {
  spaceId: string; folders: DirectoryEntry[]; page: DirectoryPage; picked: FileReference[]; linked: LinkedFile[]; disabled: boolean;
  onToggle: (file: FileReference) => void; onOpen: (folder: DirectoryEntry) => void; onBack: () => void; onMore: () => void;
}) {
  const folderNames = folders.map(folder => folder.name);
  const currentFolder = folders.at(-1);
  const selected = new Set(picked.map(fileKey));
  const attached = new Set(linked.map(fileKey));
  return <>
    <div className="welink-section-heading">
      <nav className="welink-path" aria-label="群空间目录">
        {currentFolder ? <><button type="button" className="text-button" disabled={disabled} onClick={onBack}>返回上一级</button><ChevronRight size={12}/>{folderNames.join(' / ')}</> : <><FolderOpen size={15}/>根目录</>}
      </nav>
    </div>
    {page.entries.map(entry => {
      const Icon = entryIcon(entry);
      if (entry.kind === 'folder') return <div className="welink-item" key={`folder-${entry.id}`}>
        <button type="button" className="welink-folder" disabled={disabled} aria-label={`打开文件夹：${entry.name}`} onClick={() => onOpen(entry)}>
          <span className="welink-entry-icon"><Icon size={16}/></span><span className="welink-entry-name">{entry.name}</span><ChevronRight size={14}/>
        </button>
      </div>;
      const file = { id: entry.id, name: entry.name, spaceId, folderId: currentFolder?.id, path: ['根目录', ...folderNames, entry.name].join(' / ') };
      const used = attached.has(fileKey(file));
      return <div className="welink-item welink-file" key={`file-${entry.id}`}>
        <label className="welink-select">
          <input type="checkbox" aria-label={`选择文件：${entry.name}`} checked={used || selected.has(fileKey(file))} disabled={disabled || used} onChange={() => onToggle(file)}/>
          <span className="welink-entry-icon"><Icon size={16}/></span><span className="welink-entry-name">{entry.name}</span>{used && <span className="welink-file-status">已关联</span>}
        </label>
      </div>;
    })}
    {!page.entries.length && <p className="welink-empty">这个目录为空。</p>}
    {page.nextOffset !== undefined && <div className="welink-page"><button type="button" className="text-button" disabled={disabled} onClick={onMore}>加载更多文件和文件夹</button></div>}
  </>;
}

function SpaceDirectory({ call, groupId, spaceId, folders, initialPage, picked, linked, disabled, onToggle, onOpen, onBack }: {
  call: PickerCall; groupId: string; spaceId: string; folders: DirectoryEntry[]; initialPage?: DirectoryPage; picked: FileReference[]; linked: LinkedFile[]; disabled: boolean;
  onToggle: (file: FileReference) => void; onOpen: (folder: DirectoryEntry) => void; onBack: () => void;
}) {
  const folderId = folders.at(-1)?.id;
  const [state, setState] = useState<{ page?: DirectoryPage; loading: boolean; error?: string }>({ page: initialPage, loading: !initialPage });
  const mounted = useRef(false);
  const load = useCallback(async (previous?: DirectoryPage) => {
    setState({ page: previous, loading: true });
    try {
      const result = await call<DirectoryPage>('listOnebox', { groupId, spaceId, folderId, offset: previous?.nextOffset, limit: 50 });
      if (!mounted.current) return;
      const entries = new Map((previous?.entries || []).map(entry => [`${entry.kind}:${entry.id}`, entry]));
      for (const entry of result.entries) entries.set(`${entry.kind}:${entry.id}`, entry);
      setState({ page: { ...result, entries: [...entries.values()] }, loading: false });
    } catch (error) {
      if (mounted.current) setState({ page: previous, loading: false, error: readError(error, '读取群空间目录') });
    }
  }, [call, groupId, spaceId, folderId]);
  useEffect(() => {
    mounted.current = true;
    if (!initialPage) void load();
    return () => { mounted.current = false; };
  }, [initialPage, load]);
  return <>
    {state.page && <Directory spaceId={spaceId} folders={folders} page={state.page} picked={picked} linked={linked} disabled={disabled}
      onToggle={onToggle} onOpen={onOpen} onBack={onBack} onMore={() => { if (!state.loading) void load(state.page); }}/>}
    {!state.page && folderId && <button type="button" className="text-button" disabled={disabled} onClick={onBack}>返回上一级</button>}
    {state.loading && <p className="welink-status" role="status">正在读取群空间目录…</p>}
    {state.error && <p className="welink-error" role="alert">{state.error} <button type="button" className="text-button" onClick={() => void load(state.page)}>重试</button></p>}
  </>;
}

function GroupSpace({ call, conversation, picked, linked, disabled, onToggle, onNavigate }: {
  call: PickerCall; conversation: Conversation; picked: FileReference[]; linked: LinkedFile[]; disabled: boolean; onToggle: (file: FileReference) => void; onNavigate: () => void;
}) {
  const inputId = useId();
  const [lookupAttempt, setLookupAttempt] = useState(0);
  const [binding, setBinding] = useState<{ loading: boolean; spaceId?: string; root?: DirectoryPage; error?: string }>({ loading: true });
  const [folders, setFolders] = useState<DirectoryEntry[]>([]);
  const [entry, setEntry] = useState('');
  const [review, setReview] = useState<SpaceReview>();
  const [working, setWorking] = useState(false);
  const [formError, setFormError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const mounted = useRef(false);
  const focusNext = useRef<'' | 'input' | 'confirm'>('');
  const groupId = conversation.id;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    let current = true;
    setBinding({ loading: true });
    void call<{ spaceId: string } | null>('getGroupSpace', { groupId }).then(value => {
      if (current) setBinding({ loading: false, spaceId: value?.spaceId });
    }, error => {
      if (current) setBinding({ loading: false, error: readError(error, '读取群空间绑定') });
    });
    return () => { current = false; };
  }, [call, groupId, lookupAttempt]);

  useLayoutEffect(() => {
    if (focusNext.current === 'input') input.current?.focus();
    if (focusNext.current === 'confirm') confirm.current?.focus();
    focusNext.current = '';
  }, [review, working]);

  const verify = async () => {
    if (!entry.trim() || working || disabled) return;
    setWorking(true);
    setFormError('');
    try {
      const result = await call<SpaceReview>('verifyGroupSpace', { groupId, input: entry.trim() });
      if (!mounted.current) return;
      focusNext.current = 'confirm';
      setReview(result);
    } catch (error) {
      if (!mounted.current) return;
      focusNext.current = 'input';
      setFormError(readError(error, '核对群空间目录'));
    } finally { if (mounted.current) setWorking(false); }
  };

  const bind = async () => {
    if (!review || working || disabled) return;
    setWorking(true);
    setFormError('');
    try {
      await call('bindGroupSpace', { groupId, token: review.token });
      if (!mounted.current) return;
      setBinding({ loading: false, spaceId: review.spaceId, root: review.root });
      setReview(undefined);
      onNavigate();
    } catch (error) {
      if (!mounted.current) return;
      focusNext.current = 'confirm';
      setFormError(readError(error, '保存群空间绑定'));
    } finally { if (mounted.current) setWorking(false); }
  };

  const navigate = (next: DirectoryEntry[]) => {
    setFolders(next);
    onNavigate();
  };

  if (binding.loading) return <p className="welink-status" role="status">正在读取群空间绑定…</p>;
  if (binding.error) return <p className="welink-error" role="alert">{binding.error} <button type="button" className="text-button" onClick={() => setLookupAttempt(attempt => attempt + 1)}>重试</button></p>;
  if (binding.spaceId) return <SpaceDirectory key={folders.at(-1)?.id || 'root'} call={call} groupId={groupId} spaceId={binding.spaceId} folders={folders} initialPage={!folders.length ? binding.root : undefined} picked={picked} linked={linked} disabled={disabled}
    onToggle={onToggle} onOpen={folder => navigate([...folders, folder])} onBack={() => navigate(folders.slice(0, -1))}/>;

  if (review) return <section className="welink-bind">
    <header><FolderOpen size={19}/><div><h4>核对群空间</h4><p>Onebox 空间 {review.spaceId}</p></div></header>
    <div>
      <strong>根目录预览</strong>
      {review.root.entries.length ? <ul className="welink-bind-sample">{review.root.entries.slice(0, 4).map(entry => {
        const Icon = entryIcon(entry);
        return <li key={entry.id}><Icon size={15}/>{entry.name}</li>;
      })}</ul> : <p>根目录为空。</p>}
      <p>请确认该空间属于「{conversation.name}」。</p>
      {formError && <p className="welink-error" role="alert">{formError}</p>}
      <div className="welink-bind-actions">
        <button type="button" ref={confirm} className="primary" disabled={working || disabled} onClick={() => void bind()}>{working ? '正在绑定…' : '确认绑定到此群'}</button>
        <button type="button" className="text-button" disabled={working || disabled} onClick={() => { focusNext.current = 'input'; setReview(undefined); setFormError(''); }}>重新输入</button>
      </div>
    </div>
  </section>;

  return <section className="welink-bind">
    <header><Link size={19}/><div><h4>首次绑定群空间</h4><p>核对目录后保存到本机。</p></div></header>
    <form onSubmit={event => { event.preventDefault(); void verify(); }}>
      <label htmlFor={inputId}>群空间首页网址或空间 ID</label>
      <input id={inputId} ref={input} type="text" value={entry} spellCheck={false} autoComplete="off" placeholder="粘贴 Onebox 群空间网址，或输入空间 ID"
        disabled={working || disabled} onChange={event => { setEntry(event.target.value); setFormError(''); }}/>
      <p>从 WeLink 打开此群的群空间并复制首页网址。</p>
      {formError && <p className="welink-error" role="alert">{formError}</p>}
      <div className="welink-bind-actions"><button type="submit" className="secondary" disabled={working || disabled || !entry.trim()}><FolderOpen size={15}/>{working ? '正在核对…' : '核对目录'}</button></div>
    </form>
  </section>;
}

type View = 'chat' | 'space';
type ChatState = { page?: MessagePage; loading: boolean; error?: string };
type ConversationList = { opened: Conversation[]; active: string };
type SearchResults = { loading: boolean; matches: Conversation[]; error?: string };

function updateConversationList(opened: Conversation[], previous: ConversationList, preferred = previous.active): ConversationList {
  const index = previous.opened.findIndex(source => conversationKey(source) === previous.active);
  const active = opened.find(source => conversationKey(source) === preferred) || opened[Math.max(0, Math.min(index, opened.length - 1))];
  return { opened, active: active ? conversationKey(active) : '' };
}

export function WeLinkPicker({ sessionId, sessionTitle, api = window.workbench, linked = [], onClose, onCommit }: PickerProps) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const tabButtons = useRef<Partial<Record<View, HTMLButtonElement>>>({});
  const scrollPositions = useRef(new Map<string, number>());
  const focusActive = useRef(false);
  const mounted = useRef(false);
  const composing = useRef(false);
  const searchTimer = useRef<number | undefined>(undefined);
  const searchGeneration = useRef(0);
  const savingList = useRef(false);
  const chatRequests = useRef(new Set<string>());
  const committing = useRef(false);
  const [query, setQuery] = useState('');
  const [searchStatus, setSearchStatus] = useState<SearchResults>({ loading: false, matches: [] });
  const [searchOpen, setSearchOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(-1);
  const [sourceList, setSourceList] = useState<ConversationList>({ opened: [], active: '' });
  const [listStatus, setListStatus] = useState<{ loading: boolean; saving?: boolean; error?: string }>({ loading: true });
  const [listAttempt, setListAttempt] = useState(0);
  const [tab, setTab] = useState<View>('chat');
  const [chats, setChats] = useState<Record<string, ChatState>>({});
  const [picked, setPicked] = useState<WeLinkPickedSource[]>([]);
  const [preview, setPreview] = useState<WeLinkPickedSource>();
  const [busy, setBusy] = useState(false);
  const [commitError, setCommitError] = useState('');

  const activeKey = sourceList.active;
  const active = sourceList.opened.find(source => conversationKey(source) === activeKey);
  const view = active?.kind === 'group' ? tab : 'chat';
  const chat = chats[activeKey];
  const currentPicked = picked.find(source => conversationKey(source.conversation) === activeKey);
  const currentLinked = linked.find(source => conversationKey(source.conversation) === activeKey);
  const scrollKey = `${view}:${activeKey}`;
  const rawCall = useCallback<PickerCall>((action, payload) => api.call(`welink.${action}`, { ...payload, id: sessionId }), [api, sessionId]);
  const auth = useWeLinkPickerAuth(rawCall);
  const call = auth.call;
  const authReady = auth.state.state === 'authenticated';
  const blocked = busy || !authReady;
  const resize = useWeLinkSidebarResize(authReady);
  const popupOpen = searchOpen && Boolean(query.trim()) && !blocked;
  const resultsId = `${id}-search-results`;

  useModal(dialog);
  useEffect(() => {
    if (authReady) searchInput.current?.focus({ preventScroll: true });
  }, [authReady]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      ++searchGeneration.current;
      window.clearTimeout(searchTimer.current);
    };
  }, []);
  useEffect(() => {
    if (!authReady) return;
    let current = true;
    setListStatus({ loading: true });
    void rawCall<Conversation[]>('listSavedConversations', {}).then(opened => {
      if (!current) return;
      setSourceList(previous => updateConversationList(opened, previous));
      setListStatus({ loading: false });
    }, error => {
      if (current) setListStatus({ loading: false, error: readError(error, '读取已保存的 WeLink 对话') });
    });
    return () => { current = false; };
  }, [authReady, rawCall, listAttempt]);
  useLayoutEffect(() => {
    if (pane.current) pane.current.scrollTop = scrollPositions.current.get(scrollKey) || 0;
  }, [scrollKey]);
  useLayoutEffect(() => {
    if (active?.kind !== 'group') setTab('chat');
  }, [active?.kind]);
  useLayoutEffect(() => {
    if (!focusActive.current) return;
    focusActive.current = false;
    (sidebar.current?.querySelector<HTMLElement>('button[aria-current="true"]') || searchInput.current)?.focus({ preventScroll: true });
  }, [sourceList]);
  useLayoutEffect(() => {
    if (popupOpen && highlighted >= 0) document.getElementById(`${resultsId}-${highlighted}`)?.scrollIntoView({ block: 'nearest' });
  }, [popupOpen, highlighted, resultsId]);

  const search = (term: string, immediately = false) => {
    window.clearTimeout(searchTimer.current);
    const generation = ++searchGeneration.current;
    const text = term.trim();
    setSearchOpen(Boolean(text));
    setHighlighted(-1);
    setSearchStatus({ loading: Boolean(text), matches: [] });
    if (!text) return;
    searchTimer.current = window.setTimeout(async () => {
      try {
        const matches = await call<Conversation[]>('searchConversations', { query: text });
        if (generation !== searchGeneration.current) return;
        setSearchStatus({ loading: false, matches: [...new Map(matches.map(source => [conversationKey(source), source])).values()] });
      } catch (error) {
        if (generation === searchGeneration.current) setSearchStatus({ loading: false, matches: [], error: readError(error, '搜索 WeLink 对话') });
      }
    }, immediately ? 0 : 300);
  };

  const updateSavedConversations = async (conversation: Conversation, remove = false) => {
    if (blocked || listStatus.loading || savingList.current) return;
    savingList.current = true;
    const selectedFromSearch = searchGeneration.current;
    setListStatus({ loading: false, saving: true });
    try {
      const opened = await rawCall<Conversation[]>(remove ? 'removeSavedConversation' : 'saveConversation', {
        conversation: remove ? { kind: conversation.kind, id: conversation.id } : conversation,
      });
      if (!mounted.current) return;
      if (remove) focusActive.current = true;
      else {
        setTab('chat');
        if (searchGeneration.current === selectedFromSearch) {
          search('');
          setQuery('');
          searchInput.current?.focus({ preventScroll: true });
        }
      }
      setSourceList(previous => updateConversationList(opened, previous, remove ? previous.active : conversationKey(conversation)));
      setListStatus({ loading: false });
    } catch (error) {
      if (mounted.current) setListStatus({ loading: false, error: readError(error, remove ? '移除 WeLink 对话' : '保存 WeLink 对话') });
    } finally { savingList.current = false; }
  };

  const loadChat = useCallback(async (conversation: Conversation, previous?: MessagePage) => {
    const key = conversationKey(conversation);
    if (chatRequests.current.has(key)) return;
    chatRequests.current.add(key);
    setChats(current => ({ ...current, [key]: { page: previous, loading: true } }));
    try {
      const page = await call<MessagePage>('listMessages', { conversation: { id: conversation.id, kind: conversation.kind }, before: previous?.nextCursor, limit: 20 });
      if (!mounted.current) return;
      const unique = new Map((previous?.messages || []).map(message => [message.id, message]));
      for (const message of page.messages) unique.set(message.id, message);
      setChats(current => ({ ...current, [key]: { page: { ...page, messages: [...unique.values()] }, loading: false } }));
    } catch (error) {
      if (mounted.current) {
        const message = readError(error, '读取 WeLink 聊天记录');
        setChats(current => ({ ...current, [key]: { page: previous, loading: false, error: message } }));
      }
    } finally { chatRequests.current.delete(key); }
  }, [call]);

  useEffect(() => {
    if (authReady && active && view === 'chat' && !chat) void loadChat(active);
  }, [authReady, active, view, chat, loadChat]);

  const toggleItem = (change: { message: Message } | { file: FileReference }) => {
    if (!active) return;
    setPicked(current => {
      const source = current.find(item => conversationKey(item.conversation) === activeKey) || { conversation: active, messages: [], files: [] };
      const messages = 'message' in change ? toggleItemBy(source.messages, change.message, message => message.id) : source.messages;
      const files = 'file' in change ? toggleItemBy(source.files, change.file, fileKey) : source.files;
      const next = { ...source, messages, files };
      if (!messages.length && !files.length) return current.filter(item => item !== source);
      return current.includes(source) ? current.map(item => item === source ? next : item) : [...current, next];
    });
  };

  const submit = async () => {
    if (!authReady || !picked.length || committing.current) return;
    committing.current = true;
    setBusy(true);
    setCommitError('');
    try {
      await onCommit(picked);
      if (mounted.current) onClose();
    } catch (error) {
      if (mounted.current && !auth.requireLogin(error)) setCommitError(readError(error, '关联 WeLink 资料'));
    } finally {
      committing.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const dismiss = () => { if (!committing.current) onClose(); };
  const backdrop = useBackdropDismiss(dismiss);
  const searchLabel = '搜索群名、姓名或工号';
  const searchMessage = searchStatus.error || (searchStatus.loading ? '正在搜索 WeLink 对话…' : !searchStatus.matches.length ? '没有匹配的群聊或联系人。' : '');
  const savedKeys = new Set(sourceList.opened.map(conversationKey));
  const canChangeList = !blocked && !listStatus.loading && !listStatus.saving;
  const options = active?.kind === 'group' ? (['chat', 'space'] as const) : (['chat'] as const);

  return <>
    <dialog ref={dialog} className="modal wide welink-picker" data-session-id={sessionId} aria-labelledby={`${id}-title`} {...backdrop}
      onCancel={event => { event.preventDefault(); dismiss(); }}>
      <header><h2 id={`${id}-title`}>关联 WeLink 资料 · {sessionTitle}</h2><button type="button" className="icon" disabled={busy} aria-label="关闭选择器" onClick={dismiss}><X size={18}/></button></header>
      {!authReady && <WeLinkPickerAuthPanel state={auth.state} recheck={auth.recheck} refresh={auth.refresh}/>}
      <form className="welink-search" hidden={!authReady}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setSearchOpen(false); }}
        onSubmit={event => {
          event.preventDefault();
          if (blocked || composing.current) return;
          searchInput.current?.focus({ preventScroll: true });
          search(query, true);
        }}>
        <div className="welink-search-field">
          <label><Search size={16}/><input ref={searchInput} type="search" role="combobox" aria-autocomplete="list" aria-expanded={popupOpen}
            aria-controls={popupOpen ? resultsId : undefined} aria-activedescendant={popupOpen && highlighted >= 0 ? `${resultsId}-${highlighted}` : undefined}
            value={query} aria-label={searchLabel} placeholder={searchLabel} autoComplete="off" maxLength={200} disabled={blocked}
            onFocus={() => { if (query.trim()) setSearchOpen(true); }}
            onCompositionStart={() => { composing.current = true; setSearchOpen(false); ++searchGeneration.current; window.clearTimeout(searchTimer.current); }}
            onCompositionEnd={event => { composing.current = false; search(event.currentTarget.value); }}
            onChange={event => { setQuery(event.target.value); if (!composing.current) search(event.target.value); }}
            onKeyDown={event => {
              if (composing.current || event.nativeEvent.isComposing) return;
              if (event.key === 'Escape' && popupOpen) {
                event.preventDefault(); event.stopPropagation(); setSearchOpen(false);
              } else if (event.key === 'Enter' && popupOpen && highlighted >= 0) {
                event.preventDefault();
                if (canChangeList) void updateSavedConversations(searchStatus.matches[highlighted]);
              } else if (searchStatus.matches.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
                event.preventDefault();
                const last = searchStatus.matches.length - 1;
                setSearchOpen(true);
                setHighlighted(index => event.key === 'ArrowDown' ? (index < last ? index + 1 : 0) : (index > 0 ? index - 1 : last));
              }
            }}/></label>
          {popupOpen && <div className="welink-search-popup">
            {searchMessage && <p className={`welink-search-feedback${searchStatus.error ? ' is-error' : ''}`} role="status">{searchMessage}</p>}
            <div className="welink-search-results" id={resultsId} role="listbox" aria-label="WeLink 搜索结果" aria-busy={searchStatus.loading}>
              {searchStatus.matches.map((source, index) => {
                const key = conversationKey(source);
                const Icon = sourceIcon(source);
                const saved = savedKeys.has(key);
                return <div key={key} id={`${resultsId}-${index}`} className="welink-search-option" role="option" aria-selected={highlighted === index}
                  aria-disabled={!canChangeList} data-saved={saved || undefined} onMouseDown={event => event.preventDefault()}
                  onClick={() => { if (canChangeList) void updateSavedConversations(source); }}>
                  <Icon size={16}/><span><strong>{source.name}</strong><small>{kindLabel(source)}{source.description && ` · ${source.description}`}</small></span>
                  {saved && <small className="welink-search-saved">已添加</small>}
                </div>;
              })}
            </div>
          </div>}
        </div>
        <button type="submit" className="secondary" disabled={blocked || !query.trim()}>搜索</button>
      </form>
      <div ref={resize.body} style={resize.style} className={'welink-picker-body' + (resize.dragging ? ' is-resizing' : '')} hidden={!authReady}>
        <aside id={`${id}-sidebar`} className="welink-sidebar" ref={sidebar} aria-label="WeLink 对话">
          <h3>WeLink 对话 <small aria-live="polite">{sourceList.opened.length} 个</small></h3>
          {listStatus.loading && <p className="welink-sidebar-status" role="status">正在读取已保存的对话…</p>}
          {listStatus.error && <p className="welink-error" role="alert">{listStatus.error} <button type="button" className="text-button" onClick={() => setListAttempt(attempt => attempt + 1)}>刷新列表</button></p>}
          <div className="welink-conversations">{sourceList.opened.map(source => {
            const key = conversationKey(source);
            const Icon = sourceIcon(source);
            const description = source.kind === 'person' ? source.description || (source.id !== source.name ? source.id : '') : '';
            return <div className="welink-conversation" key={key}>
              <button type="button" className="welink-conversation-title" aria-current={key === activeKey} disabled={busy} title={source.name}
                onClick={() => setSourceList(current => ({ ...current, active: key }))}>
                <Icon size={16}/><span><strong>{source.name}</strong><small>{kindLabel(source)}{description && ` · ${description}`}</small></span>
              </button>
              <button type="button" className="icon" disabled={!canChangeList} aria-label={`移除${kindLabel(source)}「${source.name}」`} title="从对话列表移除，保留已选资料" onClick={() => void updateSavedConversations(source, true)}><X size={14}/></button>
            </div>;
          })}</div>
        </aside>
        <WeLinkSidebarSplitter resize={resize} controls={`${id}-sidebar`}/>
        <section className="welink-detail" aria-label="会话资料">
          {active && <>
            <div className="welink-detail-heading"><h3>{active.name}</h3><span className="welink-kind">{kindLabel(active)}</span></div>
            <div className="welink-tabs" role="tablist" aria-label="资料类型" onKeyDown={event => {
              if (options.length < 2 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const next = event.key === 'Home' ? 'chat' : event.key === 'End' ? 'space' : view === 'chat' ? 'space' : 'chat';
              setTab(next);
              tabButtons.current[next]?.focus();
            }}>
              {options.map(option => <button type="button" role="tab" key={option} id={`${id}-${option}`} aria-controls={`${id}-pane`} aria-selected={option === view} tabIndex={option === view ? 0 : -1} disabled={busy}
                ref={element => { if (element) tabButtons.current[option] = element; }} onClick={() => setTab(option)}>
                {option === 'chat' ? <><MessageSquare size={15}/>聊天记录</> : <><FolderOpen size={15}/>群空间</>}
              </button>)}
            </div>
          </>}
          <div ref={pane} className="welink-pane" tabIndex={0} id={`${id}-pane`} role={active ? 'tabpanel' : undefined} aria-labelledby={active ? `${id}-${view}` : undefined} onScroll={event => {
            const content = event.currentTarget;
            scrollPositions.current.set(scrollKey, content.scrollTop);
            if (!blocked && view === 'chat' && active && chat?.page?.nextCursor && !chat.loading && !chat.error && content.scrollHeight - content.scrollTop - content.clientHeight <= 48) void loadChat(active, chat.page);
          }}>
            {!active && !listStatus.loading && <div className="welink-start"><strong>搜索群聊或联系人</strong><p>从搜索结果中选择要保存的对话。</p></div>}
            {active && view === 'chat' && <>
              <div className="welink-section-heading"><strong>聊天记录</strong><small>北京时间 · 最新在前</small></div>
              <div key={activeKey}>{chat?.page?.messages.map(message => <ChatMessage key={message.id} conversation={active} message={message} picked={Boolean(currentPicked?.messages.some(item => item.id === message.id))}
                linked={Boolean(currentLinked?.messages.some(item => item.id === message.id))} disabled={busy} onToggle={() => toggleItem({ message })}/>)}</div>
              {(!chat || chat.loading) && <p className="welink-status" role="status">正在读取聊天记录…</p>}
              {chat?.error && <p className="welink-error" role="alert">{chat.error} <button type="button" className="text-button" disabled={busy} onClick={() => void loadChat(active, chat.page)}>重试</button></p>}
              {chat?.page && !chat.loading && !chat.error && (chat.page.messages.length || chat.page.nextCursor ? <div className="welink-page">
                <span role="status">已显示 {chat.page.messages.length} 条消息</span>{chat.page.nextCursor && <button type="button" className="text-button" disabled={busy} onClick={() => void loadChat(active, chat.page)}>加载更早消息</button>}
              </div> : <p className="welink-empty">没有可读取的聊天记录。</p>)}
            </>}
            {active && view === 'space' && <GroupSpace key={activeKey} call={call} conversation={active} picked={currentPicked?.files || []} linked={currentLinked?.files || []} disabled={busy}
              onToggle={file => toggleItem({ file })} onNavigate={() => { if (pane.current) { pane.current.scrollTop = 0; pane.current.focus({ preventScroll: true }); } }}/>}
          </div>
        </section>
      </div>
      {picked.length > 0 && <div className="welink-picked" aria-label="待关联的来源">{picked.map(source => {
        const Icon = sourceIcon(source.conversation);
        return <span className="welink-picked-chip" key={conversationKey(source.conversation)}>
          <button type="button" className="text-button" disabled={blocked} title={`${source.conversation.name} · ${source.messages.length} 条消息 · ${source.files.length} 个文件`} onClick={() => setPreview(source)}><Icon size={14}/><span>{source.conversation.name}</span></button>
          <button type="button" className="icon" disabled={blocked} aria-label={`移除「${source.conversation.name}」的待选资料`} onClick={() => {
            setPicked(current => current.filter(item => item !== source));
            searchInput.current?.focus({ preventScroll: true });
          }}><X size={12}/></button>
        </span>;
      })}</div>}
      {commitError && <p className="welink-error" role="alert">{commitError}</p>}
      <footer>
        <div className="welink-picker-summary"><span aria-live="polite">已选 {picked.length} 个来源</span><small title={sessionTitle}>关联到「{sessionTitle}」</small></div>
        <button type="button" className="secondary" disabled={busy} onClick={dismiss}>取消</button>
        <button type="button" className="primary" disabled={!picked.length || blocked} onClick={() => void submit()}>{busy ? '正在关联…' : picked.length ? `关联 ${picked.length} 个来源` : '关联到当前会话'}</button>
      </footer>
    </dialog>
    {preview && <WeLinkSourcePreview source={preview} onClose={() => setPreview(undefined)}/>}
  </>;
}
