import React, { useEffect, useState } from 'react';
import { ChevronRight, Folder, FolderOpen, FolderPlus, MessageSquarePlus, Settings2, X } from 'lucide-react';
import type { AgentSession } from '../shared/types';
import { projectFolderDirectory, projectFolderTrail, type ProjectFolder } from '../shared/project-folders';
import { uiErrorMessage } from '../shared/user-failure';

type Call = <T = unknown>(action: string, payload?: unknown) => Promise<T>;

export function projectFolderLabel(folders: ProjectFolder[], id?: string) {
  return projectFolderTrail(folders, id).map(folder => folder.name).join(' / ');
}

export function ProjectFolderOptions({ folders }: { folders: ProjectFolder[] }) {
  return <><option value="">项目根级</option>{folders.map(folder => <option key={folder.id} value={folder.id}>
    {projectFolderLabel(folders, folder.id)}
  </option>)}</>;
}

export function ProjectFolderTree({ folders, selectedId, focusedId, choose, sessions }: {
  folders: ProjectFolder[]; selectedId?: string; focusedId?: string; choose: (folder: ProjectFolder) => void;
  sessions: (folderId: string) => React.ReactNode;
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  useEffect(() => {
    const trail = projectFolderTrail(folders, focusedId);
    if (trail.length) setExpanded(current => ({ ...current, ...Object.fromEntries(trail.map(folder => [folder.id, true])) }));
  }, [focusedId]);
  const render = (parentId: string | undefined, ancestors: Set<string>): React.ReactNode => folders
    .filter(folder => folder.parentId === parentId && !ancestors.has(folder.id))
    .map(folder => {
      const open = expanded[folder.id] ?? false, current = folder.id === selectedId;
      const Icon = open || current ? FolderOpen : Folder;
      return <div className="project-folder-node" key={folder.id}>
        <div className={'project-folder-row' + (current ? ' selected' : '')}>
          <button type="button" className="icon" aria-label={`${open ? '折叠' : '展开'}文件夹：${folder.name}`} aria-expanded={open}
            onClick={() => setExpanded(value => ({ ...value, [folder.id]: !open }))}><ChevronRight size={14}/></button>
          <button type="button" className="project-folder-select" title={folder.name} aria-current={current ? 'page' : undefined}
            onClick={() => { setExpanded(value => ({ ...value, [folder.id]: true })); choose(folder); }}><Icon size={15}/><span>{folder.name}</span></button>
        </div>
        {open && <div className="project-folder-children">
          {render(folder.id, new Set([...ancestors, folder.id]))}
          {sessions(folder.id)}
        </div>}
      </div>;
    });
  return <div className="project-folder-tree" aria-label="项目文件夹">{render(undefined, new Set())}</div>;
}

export function ProjectFolderPane({ projectName, folder, folders, projectPath, sessions, sessionCount, choose, root, edit, createChild, createSession }: {
  projectName: string; folder: ProjectFolder; folders: ProjectFolder[]; projectPath?: string;
  sessions: React.ReactNode; sessionCount: number; choose: (folder: ProjectFolder) => void; root: () => void;
  edit: () => void; createChild: () => void; createSession: () => void;
}) {
  const trail = projectFolderTrail(folders, folder.id), ancestors = trail.slice(0, -1);
  const children = folders.filter(item => item.parentId === folder.id);
  const directory = projectFolderDirectory(folders, folder.id, projectPath);
  const source = folders.find(item => item.id === directory.folderId);
  return <section className="project-folder-pane" aria-label={`文件夹 ${folder.name}`}>
    <nav className="project-folder-breadcrumb" aria-label="文件夹层级">
      <button type="button" className="text-button" onClick={root}>{projectName}</button>
      {ancestors.map(item => <React.Fragment key={item.id}><ChevronRight size={14}/><button type="button" className="text-button" onClick={() => choose(item)}>{item.name}</button></React.Fragment>)}
      <ChevronRight size={14}/><span aria-current="page">{folder.name}</span>
    </nav>
    <header className="project-folder-pane-heading">
      <div className="project-folder-pane-icon"><FolderOpen size={25}/></div>
      <h2>{folder.name}</h2>
      <div className="project-folder-pane-actions">
        <button type="button" className="secondary" onClick={edit}><Settings2 size={16}/>文件夹设置</button>
        <button type="button" className="secondary" onClick={createChild}><FolderPlus size={16}/>新建子文件夹</button>
        <button type="button" className="primary" onClick={createSession}><MessageSquarePlus size={16}/>新建 Codex 会话</button>
      </div>
    </header>
    <div className="project-folder-path">
      <span className="muted small">工作目录{directory.path && (source ? source.id === folder.id ? ' · 由此文件夹指定' : ` · 继承自 ${source.name}` : ' · 继承自项目')}</span>
      <strong className="break">{directory.path || '新会话使用独立工作目录'}</strong>
    </div>
    {children.length > 0 && <section className="project-folder-pane-section"><h3>子文件夹</h3>
      <div className="project-folder-pane-children">{children.map(child => <button type="button" className="secondary" key={child.id} onClick={() => choose(child)}>
        <Folder size={17}/><span>{child.name}</span><ChevronRight size={15}/>
      </button>)}</div>
    </section>}
    <section className="project-folder-pane-section"><h3>会话</h3>
      {sessionCount > 0 ? sessions : <p className="muted small">此文件夹还没有打开的会话。</p>}
    </section>
  </section>;
}

export function ProjectFolderDialog({ projectId, folder, parent, inheritedPath, call, close, saved }: {
  projectId: string; folder?: ProjectFolder; parent?: ProjectFolder; inheritedPath?: string; call: Call;
  close: () => void; saved: (folder: ProjectFolder) => void;
}) {
  const [name, setName] = useState(folder?.name || ''), [path, setPath] = useState(folder?.path || '');
  const [operation, setOperation] = useState<'save' | 'choose' | ''>(''), [error, setError] = useState('');
  const title = folder ? '文件夹设置' : parent ? '新建子文件夹' : '新建文件夹';
  const choosePath = async () => {
    setOperation('choose'); setError('');
    try {
      const value = await call<string>('choose.directory');
      if (value) setPath(value);
    } catch (reason) { setError(uiErrorMessage(reason, { domain: 'local', operation: '选择本机目录' })); }
    finally { setOperation(''); }
  };
  return <div className="modal-backdrop"><section className="modal" role="dialog" aria-modal="true" aria-label={title}>
    <header><h2>{title}</h2><button type="button" className="icon" aria-label="关闭窗口" disabled={!!operation} onClick={close}><X size={18}/></button></header>
    <form onSubmit={async event => {
      event.preventDefault();
      if (!name.trim() || operation) return;
      setOperation('save'); setError('');
      try { saved(await call<ProjectFolder>('project.folder.save', { projectId, id: folder?.id, parentId: folder?.parentId || parent?.id, name: name.trim(), path: path.trim() || undefined })); }
      catch (reason) { setError(uiErrorMessage(reason, { domain: 'local', operation: '保存项目文件夹' })); }
      finally { setOperation(''); }
    }}>
      <div className="modal-body">
        {parent && <p className="muted small">上级文件夹 · {parent.name}</p>}
        <label className="field">文件夹名称<input autoFocus value={name} maxLength={60} disabled={!!operation} onChange={event => setName(event.target.value)}/></label>
        <label className="field">本机工作目录（选填）<div className="row">
          <input aria-label="本机工作目录（选填）" value={path} disabled={!!operation} placeholder={inheritedPath || '输入绝对路径，留空继承上级目录'} onChange={event => setPath(event.target.value)}/>
          <button type="button" className="secondary" disabled={!!operation} onClick={() => void choosePath()}><FolderOpen size={15}/>{operation === 'choose' ? '正在选择…' : '选择目录'}</button>
        </div></label>
        <p className="muted small">留空时使用最近一级设置的目录。修改目录后，跟随此文件夹的会话会在下一次从工作台发送时应用。</p>
        {error && <div className="inline-error" role="alert">{error}</div>}
      </div>
      <footer><button type="button" className="secondary" disabled={!!operation} onClick={close}>取消</button>
        <button className="primary" disabled={!!operation || !name.trim()}>{operation === 'save' ? '正在保存…' : '保存文件夹'}</button></footer>
    </form>
  </section></div>;
}

export function ProjectSessionFolderDialog({ projectId, session, folders, currentFolderId, projectPath, call, close, moved }: {
  projectId: string; session: AgentSession; folders: ProjectFolder[]; currentFolderId?: string; projectPath?: string; call: Call;
  close: () => void; moved: () => void;
}) {
  const [folderId, setFolderId] = useState(currentFolderId || ''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const path = projectFolderDirectory(folders, folderId || undefined, projectPath).path;
  return <div className="modal-backdrop"><section className="modal personal-dialog" role="dialog" aria-modal="true" aria-label="移动到项目文件夹">
    <header><h2>移动到项目文件夹</h2><button type="button" className="icon" aria-label="关闭窗口" disabled={busy} onClick={close}><X size={18}/></button></header>
    <div className="modal-body">
      <div className="personal-move-summary"><Folder size={22}/><div><b>{session.title}</b><small>保留对话历史和发送草稿</small></div></div>
      <label className="field">目标文件夹<select aria-label="目标文件夹" value={folderId} disabled={busy} onChange={event => setFolderId(event.target.value)}><ProjectFolderOptions folders={folders}/></select></label>
      <dl className="project-folder-move-path">
        <div><dt>当前工作目录</dt><dd>{session.cwd}</dd></div>
        <div><dt>下次在工作台发送时使用的目录</dt><dd>{path || session.cwd}</dd></div>
      </dl>
      {error && <div className="inline-error" role="alert">{error}</div>}
    </div>
    <footer><button type="button" className="secondary" disabled={busy} onClick={close}>取消</button>
      <button type="button" className="primary" disabled={busy || folderId === (currentFolderId || '')} onClick={async () => {
        setBusy(true); setError('');
        try { await call('project.folder.move', { projectId, sessionId: session.id, folderId: folderId || undefined }); moved(); }
        catch (reason) { setError(uiErrorMessage(reason, { domain: 'local', operation: '移动会话' })); }
        finally { setBusy(false); }
      }}>{busy ? '正在移动…' : '移动会话'}</button></footer>
  </section></div>;
}
