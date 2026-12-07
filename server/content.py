"""Root-owned storage worker. Authentication is the SSH-created file's OS UID.

No network listener, model, application password, or arbitrary command execution.
Canonical public files are read-only to SFTP users; all writes pass this allowlist.
"""
import contextlib
import datetime
import hashlib
import json
import os
import pathlib
import re
import shutil
import stat
import subprocess
import sys
import time
import uuid
import unicodedata
if "tg_handle" not in globals():
    exec(compile(pathlib.Path(__file__).with_name("group_ops.py").read_text(encoding="utf-8"), "group_ops.py", "exec"))


if "acl_apply" not in globals():
    exec(compile(pathlib.Path(__file__).with_name("acl_support.py").read_text(encoding="utf-8"), "acl_support.py", "exec"))

if "usage_submit" not in globals():
    exec(compile(pathlib.Path(__file__).with_name("usage.py").read_text(encoding="utf-8"), "usage.py", "exec"))

CONTRIBUTION_FOLDERS = {
    'project_goal': 'project-goals', 'project_material': 'project-materials', 'capability': 'capabilities', 'exploration': 'explorations', 'todo': 'todos',
    'experiment_result': 'experiments',
    'failed_direction': 'failed-directions',
    'finding': 'findings',
    'project_standard': 'project-standards',
    'method_exploration': 'method-explorations',
    'issue': 'issues',
    'baseline_change_proposal': 'baseline-change-proposals',
    'requirement': 'requirements', 'design': 'designs', 'verification': 'verifications',
    'troubleshooting': 'troubleshooting', 'guide': 'guides', 'research': 'research', 'comparison': 'comparisons',
}
CONTRIBUTION_FIELDS = {
    'project_goal': {'objective', 'acceptance', 'scope', 'constraints', 'evidence'},
    'project_material': {'subject', 'location', 'usage', 'scope'},
    'capability': {'statement', 'scope', 'verification', 'limitations', 'usage'},
    'exploration': {'approach', 'result', 'evidence', 'scope', 'uncertainty'},
    'todo': {'action', 'acceptance', 'trigger', 'impact', 'evidence'},
    'experiment_result': {'objective', 'change', 'environment', 'baseline', 'result', 'evidence', 'scope', 'limitations', 'nextSteps'},
    'failed_direction': {'objective', 'approach', 'failure', 'evidence', 'likelyCause', 'avoidWhen', 'reusableInsight'},
    'finding': {'statement', 'evidence', 'scope', 'uncertainty', 'nextSteps'},
    'project_standard': {'statement', 'evidence', 'scope'},
    'method_exploration': {'approach', 'uncertainty', 'nextSteps'},
    'issue': {'problem', 'trigger', 'impact', 'evidence', 'reproduction', 'workaround', 'nextAction'},
    'baseline_change_proposal': {'baselineItem', 'currentValue', 'proposedValue', 'rationale', 'evidence', 'impact', 'validationNeeded'},
    'requirement': {'statement', 'scope', 'evidence'}, 'design': {'approach', 'rationale', 'limitations'},
    'verification': {'result', 'evidence', 'limitations'}, 'troubleshooting': {'problem', 'likelyCause', 'workaround'},
    'guide': {'scope', 'approach', 'result'}, 'research': {'statement', 'evidence', 'scope'}, 'comparison': {'approach', 'evidence', 'limitations'},
}

RESULT_CATEGORIES = {'project_goal', 'project_material', 'capability', 'exploration', 'todo'}
RESULT_STATUSES = {'project_goal': {'pending', 'confirmed'}, 'project_material': set(), 'capability': {'available', 'limited'}, 'exploration': set(), 'todo': {'pending', 'in_progress', 'completed', 'cancelled'}}
RESULT_DEFAULTS = {'project_goal': 'pending', 'capability': 'limited', 'todo': 'pending'}
def result_category(item):
    category = item.get('category')
    if category in RESULT_CATEGORIES:
        return category
    if category in ('project_standard', 'requirement'):
        return 'project_goal'
    if category == 'research':
        return 'project_material'
    if category in ('issue', 'baseline_change_proposal'):
        return 'todo'
    if not category:
        label = re.match(r'^【([^】]+)】', item.get('title', ''))
        label = label.group(1) if label else ''
        if label in ('项目目标', '项目标准', '需求说明'):
            return 'project_goal'
        if label in ('项目资料', '调研发现'):
            return 'project_material'
        if label in ('待办事项', '问题与风险', '改进建议'):
            return 'todo'
        if label == '已有能力':
            return 'capability'
    return 'exploration'

def result_folder_id(value):
    if not isinstance(value, str) or (value not in RESULT_CATEGORIES and not re.fullmatch(r'[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}', value)):
        raise ValueError('目录标识无效')
    return value

def assert_result_folder(value, directories):
    result_folder_id(value)
    if value not in RESULT_CATEGORIES and not any(item['id'] == value and not item.get('deletedAt') for item in directories):
        raise ValueError('所选目录已删除或不存在，请重新选择保存位置')
    return value

def resolve_result_folder(value, directories):
    seen = set()
    while value and value not in seen:
        if value in RESULT_CATEGORIES:
            return value
        seen.add(value)
        item = next((entry for entry in directories if entry['id'] == value), None)
        if not item:
            break
        if not item.get('deletedAt'):
            return item['id']
        value = item['parentId']
    return 'exploration'

def result_folder_category(value, directories):
    value, seen = resolve_result_folder(value, directories), set()
    while value not in RESULT_CATEGORIES and value not in seen:
        seen.add(value)
        item = next((entry for entry in directories if entry['id'] == value), None)
        value = resolve_result_folder(item['parentId'], directories) if item else 'exploration'
    return value if value in RESULT_CATEGORIES else 'exploration'

def apply_result_folder(item, folder, directories):
    if item.get('kind', 'contribution') == 'contribution':
        category = result_folder_category(folder, directories)
        if category != result_category(item):
            item.update(category=category, resultStatus=RESULT_DEFAULTS.get(category), fields={})
        else:
            item['category'] = category

def result_directories_operation(directory, command, admin, gid):
    file = directory / '.workbench-result-directories.json'
    directories = read_json(file, [])
    if command is None:
        return directories
    if not isinstance(command, dict) or command.get('action') not in ('create', 'rename', 'delete'):
        raise ValueError('目录操作无效')
    action = command['action']
    if action != 'create' and not admin:
        raise PermissionError('只有本组组管理员可以修改或删除团队目录')
    identifier = result_folder_id(command.get('id'))
    if identifier in RESULT_CATEGORIES:
        raise ValueError('五类一级目录不能修改或删除')
    item = next((entry for entry in directories if entry['id'] == identifier), None)
    name = text(command.get('name'), 60).strip() if action != 'delete' else None
    if name is not None and (not name or re.search(r'[\x00-\x1f/\\]', name)):
        raise ValueError('请填写有效目录名称')
    if action == 'create':
        parent = assert_result_folder(command.get('parentId'), directories)
        if item:
            if not item.get('deletedAt') and item['parentId'] == parent and item['name'] == name:
                return directories
            raise ValueError('目录标识已存在，请刷新')
        cursor, seen = parent, set()
        while cursor not in RESULT_CATEGORIES:
            if cursor in seen or len(seen) >= 31:
                raise ValueError('目录层级过深或存在循环')
            seen.add(cursor)
            ancestor = next((entry for entry in directories if entry['id'] == cursor), None)
            if not ancestor:
                raise ValueError('上级目录不存在')
            cursor = resolve_result_folder(ancestor['parentId'], directories)
        if len([entry for entry in directories if not entry.get('deletedAt')]) >= 2000:
            raise ValueError('目录数量已达到上限')
        item = dict(id=identifier, parentId=parent, name=name, revision=1)
        directories.append(item)
    else:
        if not item or item.get('deletedAt') or type(command.get('revision')) is not int or command['revision'] != item['revision']:
            raise ValueError('目录已更新或删除，请刷新后再操作')
        item['revision'] += 1
        if action == 'delete':
            item['deletedAt'] = now()
        else:
            item['name'] = name
    if action != 'delete':
        parent = resolve_result_folder(item['parentId'], directories)
        if any(entry['id'] != item['id'] and not entry.get('deletedAt') and resolve_result_folder(entry['parentId'], directories) == parent and unicodedata.normalize('NFC', entry['name']).lower() == unicodedata.normalize('NFC', item['name']).lower() for entry in directories):
            raise ValueError('同一级已有这个名称的目录')
    else:
        parent = resolve_result_folder(identifier, directories)
        names = [unicodedata.normalize('NFC', entry['name']).lower() for entry in directories if not entry.get('deletedAt') and resolve_result_folder(entry['parentId'], directories) == parent]
        if len(names) != len(set(names)):
            raise ValueError('子目录移到上一级后会重名，请先重命名同名目录再删除')
    atom(file, directories, gid)
    return directories

def validate_result_status(category, status):
    if status is not None and status not in RESULT_STATUSES[result_category({'category': category})]:
        raise ValueError('所选状态不适用于这个分类')

def linked_result_tasks(root, project_id, result_id):
    tasks = read_json(safe(root, '.workbench/admin/assignments/' + project_id + '.json'), [])
    return [task for task in tasks if not task.get('purgedAt') and any(ref.get('id') == result_id for ref in task.get('references', []))]

MAX_FILE = 2 * 1024 ** 3
BRIEF_FIELDS = [('background', '项目背景'), ('objectives', '项目目标'), ('acceptance', '验收标准'), ('scope', '范围与非目标'), ('deliverables', '交付物与里程碑'), ('resources', '现有资料与入口'), ('constraints', '约束与风险'), ('collaboration', '协作约定')]

def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()

def safe(root, relative):
    if not isinstance(relative, str) or '\\' in relative or any(ord(c) < 32 for c in relative):
        raise ValueError('非法文件路径')
    parts = relative.lstrip('/').split('/')
    if any(p in ('', '.', '..') for p in parts):
        raise ValueError('非法文件路径')
    current = root
    for part in parts:
        current = current / part
        if current.is_symlink():
            raise PermissionError('不允许符号链接')
    return current

def atom(file, data, gid=None):
    file.parent.mkdir(parents=True, exist_ok=True)
    temp = file.parent / ('.' + uuid.uuid4().hex + '.tmp')
    try:
        with temp.open('x', encoding='utf-8') as handle:
            json.dump(data, handle, ensure_ascii=False)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(temp, 0o600 if gid is None else 0o640)
        if gid is not None:
            os.chown(temp, 0, gid)
        os.replace(temp, file)
    finally:
        temp.unlink(missing_ok=True)

def read_json(file, default=None):
    try:
        return json.loads(file.read_text(encoding='utf-8'))
    except FileNotFoundError:
        if default is not None:
            return default
        raise

def digest(file):
    h = hashlib.sha256()
    with file.open('rb') as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()

def text(value, maximum=2 * 1024 * 1024):
    if not isinstance(value, str) or len(value) > maximum or '\x00' in value:
        raise ValueError('无效文本或内容过长')
    return value

def submission_value(value, username, project, group_name, group, items, history):
    destination = dict(projectId=project['id'], projectName=project['name'], groupName=group_name, groupLabel=group.get('label') or group_name)
    if value is None:
        return dict(version=1, submittedBy=username, submittedAt=now(), destination=destination, sources=[dict(kind='unknown')])
    if not isinstance(value, dict) or type(value.get('version')) is not int or value['version'] != 1:
        raise ValueError('提交记录格式无效')
    claimed = value.get('destination')
    if value.get('submittedBy') != username or not isinstance(claimed, dict) or claimed.get('projectId') != project['id'] or claimed.get('groupName') != group_name:
        raise PermissionError('提交账号或目标与当前授权项目不一致')
    sources = value.get('sources')
    if not isinstance(sources, list) or not 1 <= len(sources) <= 30:
        raise ValueError('提交来源格式无效')
    normalized = []
    for source in sources:
        if not isinstance(source, dict) or source.get('kind') not in ('session', 'personal_result', 'team_result', 'manual', 'file', 'unknown'):
            raise ValueError('提交来源格式无效')
        result = dict(kind=source['kind'])
        for key in ('id', 'title', 'projectId', 'author'):
            if key in source:
                result[key] = text(source[key], 240 if key == 'title' else 200)
                if not result[key] or re.search(r'[\x00-\x1f]', result[key]):
                    raise ValueError('提交来源文本无效')
        if 'version' in source:
            if type(source['version']) is not int or source['version'] < 1:
                raise ValueError('提交来源版本无效')
            result['version'] = source['version']
        if 'capturedAt' in source:
            result['capturedAt'] = text(source['capturedAt'], 64)
        if 'snapshotHash' in source:
            if not isinstance(source['snapshotHash'], str) or not re.fullmatch(r'[a-f0-9]{64}', source['snapshotHash']):
                raise ValueError('提交快照标识无效')
            result['snapshotHash'] = source['snapshotHash']
        if result.get('projectId', project['id']) != project['id']:
            raise ValueError('提交来源不属于当前项目')
        if result['kind'] == 'team_result':
            original = next((item for item in items + history if item['id'] == result.get('id') and item['revision'] == result.get('version')), None)
            if not original:
                raise ValueError('提交的团队来源版本不存在')
            result.update(title=original['title'], author=original['author'])
        normalized.append(result)
    return dict(version=1, submittedBy=username, submittedAt=now(), destination=destination, sources=normalized)

def brief_value(value):
    if not isinstance(value, dict):
        raise ValueError('请填写项目资料')
    result = {key: text(value.get(key, ''), 6000).strip() for key, _ in BRIEF_FIELDS}
    if any(not result[key] for key, _ in BRIEF_FIELDS[:3]):
        raise ValueError('项目背景、目标、验收标准不能为空')
    return result

def public_dir(directory, gid):
    missing = []
    current = directory
    while not current.exists():
        missing.append(current)
        current = current.parent
    for target in list(reversed(missing)) + ([] if directory in missing else [directory]):
        target.mkdir(exist_ok=True)
        os.chown(target, 0, gid)
        acl_apply(['-b', '-k', str(target)])
        os.chmod(target, 0o2750)


def publish_bytes(file, payload, gid):
    public_dir(file.parent, gid)
    temp = file.parent / ('.' + uuid.uuid4().hex + '.tmp')
    try:
        with temp.open('xb') as output:
            output.write(payload)
            output.flush()
            os.fsync(output.fileno())
        os.chown(temp, 0, gid)
        os.chmod(temp, 0o640)
        os.replace(temp, file)
    finally:
        temp.unlink(missing_ok=True)

def member(state, username):
    user = state['users'].get(username)
    if not user or not user.get('enabled') or user.get('missing') or user.get('provisioning'):
        raise PermissionError('账号已停用或身份已改变，请重新登录')
    return user

def locate(root, state, user, project_id):
    for group_name in user.get('groups', []):
        group = state['groups'].get(group_name)
        if not group or not group.get('workspace') or group.get('provisioning') or group.get('deletedAt') or group.get('purgedAt'):
            continue
        base = safe(root, group['workspace'])
        for directory in base.iterdir():
            if directory.is_symlink() or not directory.is_dir() or directory.name.startswith('.'):
                continue
            marker = safe(root, directory.relative_to(root).as_posix() + '/.workbench-project.json')
            data = read_json(marker, {})
            if data.get('id') == project_id:
                return directory, data, group_name, group
    raise PermissionError('项目不存在或当前账号不属于此组')

def assignment_hashes(file):
    sha, md5, size = hashlib.sha256(), hashlib.md5(usedforsecurity=False), 0
    with file.open('rb') as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b''):
            sha.update(chunk); md5.update(chunk); size += len(chunk)
    return dict(sha256=sha.hexdigest(), md5=md5.hexdigest(), size=size)


def assignment_digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()


def assignment_stage(root, project_id, username, task_id, file_id):
    for identifier in [task_id, file_id]:
        if not isinstance(identifier, str) or str(uuid.UUID(identifier)) != identifier:
            raise ValueError('任务附件编号无效')
    owner = hashlib.sha256(username.encode()).hexdigest()
    legacy = safe(root, f'.workbench/admin/assignment-stage/{project_id}/{owner}/{task_id}/{file_id}')
    # Keep uploads staged by older workers available after an upgrade.
    if legacy.is_file() or legacy.with_name(legacy.name + '.json').is_file():
        return legacy
    key = assignment_digest([project_id, username, task_id, file_id])
    return safe(root, f'.workbench/admin/assignment-stage/{key[:2]}/{key}')


def assignment_blob(root, project_id, assignee, file):
    if not re.fullmatch(r'[a-f0-9]{32}', file.get('md5', '')) or not re.fullmatch(r'[a-f0-9]{64}', file.get('sha256', '')) or type(file.get('size')) is not int or not 0 <= file['size'] <= MAX_FILE:
        raise ValueError('任务附件身份无效')
    scope = assignment_digest([project_id, assignee, 'group-admins'])
    return safe(root, f'.workbench/admin/assignment-blobs/{scope}/{file["md5"]}/{file["sha256"]}-{file["size"]}')


def assignment_clear_stages(root, project_id, username, task_id, upload_ids):
    for identifier in upload_ids:
        staged = assignment_stage(root, project_id, username, task_id, identifier)
        for file in [staged, staged.with_name(staged.name + '.json')]:
            with contextlib.suppress(OSError):
                file.unlink(missing_ok=True)


def assignment_resolve(root, project_id, assignee, task_id, file):
    identifier = file.get('id', '')
    if not re.fullmatch(r'[a-f0-9]{64}', identifier):
        raise ValueError('任务附件编号无效')
    parent = safe(root, f'.workbench/admin/assignment-links/{project_id}/{task_id}')
    link, blob = parent / identifier, assignment_blob(root, project_id, assignee, file)
    if file.get('path') != '/' + link.relative_to(root).as_posix():
        raise ValueError('任务附件路径无效')
    # Only this root-owned leaf link may resolve; generic safe() remains symlink-denying.
    if link.is_symlink():
        if link.resolve() != blob.resolve():
            raise PermissionError('任务附件链接越界')
    elif os.name != 'nt' or not link.is_file() or not os.path.samefile(link, blob):
        raise PermissionError('任务附件链接无效')
    if assignment_hashes(blob) != {key: file[key] for key in ['sha256', 'md5', 'size']}:
        raise ValueError('任务附件存储校验失败')
    return blob


def assignment_store(root, project_id, assignee, task_id, source, name, sha, size, origin):
    name = text(name, 240)
    if not name or re.search(r'[/\\\x00-\x1f]', name):
        raise ValueError('附件名称无效')
    hashes = assignment_hashes(source)
    if hashes['sha256'] != sha or hashes['size'] != size or size > MAX_FILE:
        raise ValueError('任务附件快照校验失败')
    blob = assignment_blob(root, project_id, assignee, hashes)
    blob.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(blob.parent, 0o700)
    if not blob.exists():
        temp = blob.parent / ('.' + uuid.uuid4().hex)
        try:
            shutil.copyfile(source, temp); os.chmod(temp, 0o600); os.replace(temp, blob)
        finally:
            temp.unlink(missing_ok=True)
    if assignment_hashes(blob) != hashes:
        raise ValueError('去重文件已损坏，不会覆盖')
    identifier = assignment_digest([name, sha])
    parent = safe(root, f'.workbench/admin/assignment-links/{project_id}/{task_id}')
    parent.mkdir(parents=True, exist_ok=True); os.chmod(parent, 0o700)
    link = parent / identifier
    if not link.exists() and not link.is_symlink():
        if os.name == 'nt':
            os.link(blob, link)  # Windows business-rule tests; deployed Linux always uses symlinks.
        else:
            os.symlink(os.path.relpath(blob, parent), link)
    result = dict(id=identifier, name=name, **hashes, path='/' + link.relative_to(root).as_posix(), source=origin)
    assignment_resolve(root, project_id, assignee, task_id, result)
    return result


def assignment_snapshot(root, directory, project_id, assignee, identifier, username, selections, upload_ids, origin):
    content = read_json(directory / '.workbench-content.json', [])
    references = []
    candidates = []
    for selection in selections:
        item = next((value for value in content if value['id'] == selection['id'] and value['revision'] == selection['revision'] and value['kind'] in ('contribution', 'file')), None)
        if not item:
            raise ValueError('关联结论已更新或移除，请刷新后重新选择')
        if not safe(root, item['path']).is_file():
            raise ValueError('关联成果文件缺失或暂不可访问，请刷新后检查')
        if item['kind'] == 'file':
            source_file = safe(root, item['path'])
            relative = source_file.relative_to(directory)
            if any(part.startswith('.') for part in relative.parts):
                raise PermissionError('关联共享文件路径无效')
            candidates.append((source_file, source_file.name, item['sha256'], item['size'], item['title']))
        selected_hashes = selection.get('attachmentHashes')
        attachments = item.get('attachments', [])
        if selected_hashes is not None and (not isinstance(selected_hashes, list) or len(selected_hashes) > 30 or any(not any(entry['sha256'] == sha for entry in attachments) for sha in selected_hashes)):
            raise ValueError('关联附件已变化，请刷新后重新选择')
        for entry in attachments:
            if selected_hashes is not None and entry['sha256'] not in selected_hashes:
                continue
            expected = '/' + directory.relative_to(root).as_posix() + '/.workbench-attachments/'
            if not entry['path'].startswith(expected):
                raise PermissionError('关联附件路径无效')
            candidates.append((safe(root, entry['path']), entry['name'], entry['sha256'], entry['size'], item['title']))
        references.append(dict(id=item['id'], revision=item['revision'], title=item['title'], category=item.get('category'), kind=item['kind'], content=item['description'], author=item['author'], updatedAt=item['updatedAt']))
    for upload_id in upload_ids:
        staged = assignment_stage(root, project_id, username, identifier, upload_id)
        receipt = read_json(staged.with_name(staged.name + '.json'))
        if receipt['id'] != upload_id:
            raise ValueError('任务附件回执无效')
        candidates.append((staged, receipt['name'], receipt['sha256'], receipt['size'], origin))
    unique = {(entry[1], entry[2]): entry for entry in candidates}
    if len(unique) > 30:
        raise ValueError('单个任务最多关联 30 个文件')
    files = [assignment_store(root, project_id, assignee, identifier, *entry) for entry in unique.values()]
    return references, files


def assignment_all_files(task):
    return task.get('files', []) + [file for submission in task.get('submissions', []) for file in submission.get('files', [])]


def assignment_release(root, task, tasks):
    retained = [file for other in tasks if not other.get('purgedAt') and other['assignee'] == task['assignee'] and other['projectId'] == task['projectId'] for file in assignment_all_files(other)]
    unused = set()
    for file in {file['id']: file for file in assignment_all_files(task)}.values():
        blob = assignment_resolve(root, task['projectId'], task['assignee'], task['id'], file)
        parent = safe(root, f".workbench/admin/assignment-links/{task['projectId']}/{task['id']}")
        (parent / file['id']).unlink()
        if not any(all(other[key] == file[key] for key in ('sha256', 'md5', 'size')) for other in retained):
            unused.add(blob)
    for blob in unused:
        blob.unlink()



def question_directory(root, project_id, question_id=None):
    if not isinstance(project_id, str) or not re.fullmatch(r'project_[a-f0-9]{32}', project_id):
        raise ValueError('项目身份无效')
    directory = '.workbench/admin/questions/' + project_id
    if question_id is not None:
        if not isinstance(question_id, str) or not re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', question_id):
            raise ValueError('求助编号无效')
        directory += '/' + question_id
    return safe(root, directory)


def question_records(root, project_id, migrate=True):
    directory = question_directory(root, project_id)
    legacy = safe(root, directory.relative_to(root).as_posix() + '.json')
    old = read_json(legacy, [])
    if migrate and legacy.is_file():
        for question in old:
            target = question_directory(root, project_id, question['id']) / 'record.json'
            if not target.exists():
                target.parent.mkdir(parents=True, exist_ok=True)
                os.chmod(target.parent, 0o700)
                atom(target, question)
        legacy.unlink()
    if not directory.is_dir():
        return old
    expired = directory / 'expired'
    markers = [read_json(item) for item in expired.glob('*.json') if item.is_file() and not item.is_symlink()]
    removed = {entry['id'] for entry in markers}
    current = {item.parent.name: read_json(item) for item in directory.glob('*/record.json')
               if item.parent.name not in removed and not item.parent.is_symlink() and not item.is_symlink()}
    return markers + list(current.values()) + [item for item in old if not migrate and item['id'] not in current and item['id'] not in removed]


def save_question(root, question):
    directory = question_directory(root, question['projectId'], question['id'])
    directory.mkdir(parents=True, exist_ok=True)
    os.chmod(directory, 0o700)
    atom(directory / 'record.json', question)


def question_view(question, username):
    if question.get('expiredAt'):
        if hashlib.sha256(username.encode()).hexdigest() not in question['audience']:
            return None
        expired = {key: question[key] for key in ('id', 'projectId', 'expiredAt', 'closedAt', 'revision')}
        return dict(expired, title='求助已过期', body='', context='', author='', authorName='', sessionId='', recipients=[],
                    recipientCount=0, createdAt=expired['closedAt'], updatedAt=expired['expiredAt'], activityRevision=expired['revision'])
    result = json.loads(json.dumps(question))
    if not question.get('closedAt'):
        result['closeAt'] = retention_deadline(question_progress(question))
    if question['author'] == username:
        return result
    recipients = [recipient for recipient in result['recipients'] if recipient['username'] == username]
    if recipients:
        result['recipients'], result['sessionId'] = recipients, ''
        result['activityRevision'] = recipients[0]['activityRevision']
        if result.get('followUps'):
            result['followUps'] = [item for item in result['followUps'] if not item.get('target') or item['target'] == username]
        return result


def question_progress(question):
    if question.get('lastProgressAt'):
        return question['lastProgressAt']
    times = [question['createdAt']]
    times.extend(item['createdAt'] for item in question.get('followUps', []))
    times.extend(answer['createdAt'] for recipient in question['recipients'] for answer in recipient['answers'])
    return max((value for value in times if retention_time(value)), key=retention_time, default=None)


def close_question(question, stamp, automatic=False):
    question.update(closedAt=stamp, purgeAt=retention_deadline(stamp), closeReason='inactive' if automatic else 'manual')
    if automatic:
        question['revision'] += 1
        question['activityRevision'] = question['revision']
        question['updatedAt'] = stamp
        for recipient in question['recipients']:
            recipient['activityRevision'] = question['revision']


def advance_question(root, question, stamp, started=None):
    if question.get('expiredAt'):
        return question
    moment = retention_time(stamp)
    if not question.get('closedAt'):
        due = retention_deadline(question_progress(question))
        if due and moment >= retention_time(due):
            close_question(question, stamp, automatic=True)
            save_question(root, question)
        return question
    closed = retention_time(question['closedAt'])
    if not closed:
        return question
    purge_at = retention_time(question.get('purgeAt'))
    start = retention_time(started)
    if not purge_at and start:
        purge_at = retention_time(retention_deadline(max(closed, start).isoformat()))
        question['purgeAt'] = purge_at.isoformat()
        question['revision'] += 1
        save_question(root, question)
    if not purge_at or moment < purge_at:
        return question
    directory = question_directory(root, question['projectId'], question['id'])
    marker = dict(id=question['id'], projectId=question['projectId'], closedAt=question['closedAt'], expiredAt=stamp,
                  revision=question['revision'] + 1,
                  audience=[hashlib.sha256(username.encode()).hexdigest()
                            for username in [question['author']] + [recipient['username'] for recipient in question['recipients']]])
    destination = directory.parent / 'expired' / (question['id'] + '.json')
    destination.parent.mkdir(parents=True, exist_ok=True)
    atom(destination, marker)
    return marker


def question_blob(root, project_id, question_id, username, sha):
    if not re.fullmatch(r'[a-zA-Z0-9_.@-]{1,160}', username) or username in ('.', '..') or not re.fullmatch(r'[0-9a-f]{64}', sha):
        raise ValueError('求助附件身份无效')
    directory = question_directory(root, project_id, question_id)
    return safe(root, directory.relative_to(root).as_posix() + '/files/' + username + '/' + sha)


def question_attachment_copy(source, destination):
    destination.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(destination.parent, 0o700)
    temporary = destination.parent / ('.' + uuid.uuid4().hex + '.tmp')
    try:
        shutil.copyfile(source, temporary)
        os.chmod(temporary, 0o600)
        os.replace(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)


def question_command_files(root, directory, project_id, question_id, username, command):
    files = command.get('files', [])
    if not isinstance(files, list) or len(files) > 30:
        raise ValueError('求助附件格式无效')
    checked = {}
    for file in files:
        if not isinstance(file, dict) or file.get('owner') != username or type(file.get('size')) is not int or not 0 <= file['size'] <= MAX_FILE:
            raise ValueError('求助附件身份无效')
        name = file.get('name')
        sha = file.get('sha256')
        if not isinstance(name, str) or not 1 <= len(name) <= 240 or re.search(r'[/\\\x00-\x1f]', name) or not isinstance(sha, str):
            raise ValueError('求助附件名称无效')
        stored = question_blob(root, project_id, question_id, username, sha)
        source = stored if file.get('storage') == 'question' else safe(directory, '.workbench-attachments/' + username + '/' + sha)
        if not source.is_file() or source.stat().st_size != file['size'] or digest(source) != sha:
            raise ValueError('求助附件未上传或校验失败')
        if source != stored and not stored.exists():
            question_attachment_copy(source, stored)
        checked[(sha, name)] = dict(name=name, sha256=sha, size=file['size'], owner=username, storage='question')
    if len(checked) != len(files):
        raise ValueError('附件不能重复选择')
    return list(checked.values())


def question_attached_files(question):
    return ((question.get('files') or []) +
            [file for item in question.get('followUps', []) for file in item.get('files', [])] +
            [file for recipient in question['recipients'] for answer in recipient['answers'] for file in answer.get('files', [])])


def question_attachment_operation(root, user, username, request, project_id, incoming):
    question_id = request.get('questionId')
    if not isinstance(question_id, str):
        raise ValueError('求助编号无效')
    question_directory(root, project_id, question_id)
    question = next((item for item in question_records(root, project_id) if item['id'] == question_id), None)
    visible = question_view(question, username) if question else None
    sha = request.get('sha256')
    if not isinstance(sha, str):
        raise ValueError('求助附件身份无效')
    if question and not visible:
        raise PermissionError('求助不存在或无权访问')
    if question:
        question = advance_question(root, question, now())
        visible = question_view(question, username)
        if question.get('expiredAt'):
            raise ValueError('此求助已过期，记录和附件已清理')
    if request['op'] == 'question_file_upload':
        if question and question.get('closedAt'):
            raise ValueError('求助已关闭')
        stored = question_blob(root, project_id, question_id, username, sha)
        if not incoming or not incoming.is_file() or incoming.stat().st_size > MAX_FILE or digest(incoming) != sha:
            raise ValueError('求助附件校验失败')
        if not stored.exists():
            question_attachment_copy(incoming, stored)
        elif digest(stored) != sha:
            raise ValueError('求助附件存储校验失败')
        os.utime(stored, None)
        return dict(sha256=sha, size=stored.stat().st_size, storage='question')
    file = next((item for item in question_attached_files(visible) if item['sha256'] == sha and item['name'] == request.get('name')), None) if visible else None
    if not file:
        raise PermissionError('附件不存在或无权访问')
    source = question_blob(root, project_id, question_id, file['owner'], sha)
    if not source.is_file():
        raise ValueError('求助附件已过期或不存在')
    download_id = uuid.uuid4().hex
    login = user.get('systemUsername', username)
    outgoing = safe(root, '.workbench/outbox/' + login + '/' + sha + '-' + download_id + '.file')
    question_attachment_copy(source, outgoing)
    acl_apply(['-m', 'u:' + str(user['uid']) + ':r--', str(outgoing)])
    return dict(file, downloadId=download_id)


def question_operation(root, state, username, request, directory, project, group_name):
    # The worker invokes this under the same process-wide flock as account changes.
    eligible = {name: user for name, user in state['users'].items() if user.get('enabled') and not user.get('missing') and not user.get('provisioning') and group_name in user.get('groups', [])}
    command = request.get('command')
    if command == 'members':
        return [dict(username=name, name=user.get('name') or name) for name, user in eligible.items() if name != username]
    items = question_records(root, project['id'])
    def view(q):
        return question_view(q, username)
    if command is None:
        visible = [item for question in items if (item := view(question)) is not None]
        if request.get('syncVersion') == 1:
            revisions = sorted((item['id'], item['revision']) for item in visible)
            cursor = hashlib.sha256(json.dumps(revisions).encode()).hexdigest()
            if request.get('cursor') == cursor:
                return {'cursor': cursor, 'unchanged': True}
            known = request.get('known')
            if isinstance(known, dict) and len(known) <= 10000 and all(isinstance(key, str) and type(version) is int for key, version in known.items()):
                current = dict(revisions)
                return {'cursor': cursor, 'delta': True, 'removedIds': [key for key in known if key not in current],
                        'items': [item for item in visible if known.get(item['id']) != item['revision']]}
            return {'cursor': cursor, 'items': visible}
        return visible
    if not isinstance(command, dict):
        raise ValueError('求助操作格式无效')
    def identifier(key):
        value = command.get(key)
        if not isinstance(value, str) or not re.fullmatch(r'[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}', value):
            raise ValueError('求助或会话编号无效')
        return value
    def field(key, limit, required=True):
        value = command.get(key, '')
        if not isinstance(value, str) or len(value) > limit or required and not value.strip():
            raise ValueError('求助内容为空或过长')
        return value.strip() if key != 'context' else value
    kind, qid, stamp = command.get('kind'), identifier('id'), now()
    qid = qid.lower()
    q = next((q for q in items if q['id'] == qid), None)
    if q:
        if view(q) is None:
            raise PermissionError('求助不存在或无权访问')
        q = advance_question(root, q, stamp)
        if q.get('expiredAt'):
            raise ValueError('此求助已过期，记录和附件已清理')
    if kind == 'create':
        values = dict(title=field('title', 200), body=field('body', 12000, False), context=field('context', 24000, False), sessionId=identifier('sessionId'))
        names = command.get('recipients')
        if not isinstance(names, list) or not 1 <= len(names) <= 50 or any(not isinstance(name, str) or name not in eligible or name == username for name in names) or len(set(names)) != len(names):
            raise ValueError('请选择当前用户组的其他有效成员')
        if q:
            if q['author'] != username or any(q[key] != value for key, value in values.items()) or names != [r['username'] for r in q['recipients']]:
                raise ValueError('求助编号已使用')
            return view(q)
        q = dict(id=qid, projectId=project['id'], author=username, authorName=eligible[username].get('name') or username, **values,
                 createdAt=stamp, updatedAt=stamp, lastProgressAt=stamp, revision=1, activityRevision=1, recipientCount=len(names),
                 recipients=[dict(username=name, name=eligible[name].get('name') or name, state='pending', activityRevision=1, answers=[]) for name in names])
        files = question_command_files(root, directory, project['id'], qid, username, command)
        if files:
            q['files'] = files
    else:
        if not q or view(q) is None:
            raise PermissionError('求助不存在或无权访问')
        def named(target):
            return next((item for item in q['recipients'] if item['username'] == target), None)
        if kind == 'close':
            recipient = named(username)
            in_dialogue = bool(recipient and (recipient.get('sessionId') or recipient.get('answers') or recipient.get('state') != 'pending'))
            if q['author'] != username and not in_dialogue:
                raise PermissionError('只有求助人或已参与对话的回答者可以结束求助')
            if q.get('closedAt'):
                return view(q)
            close_question(q, stamp)
        elif kind == 'follow':
            if q['author'] != username:
                raise PermissionError('只有求助人可以继续同一求助')
            if q.get('closedAt'):
                raise ValueError('求助已关闭，不能继续补充')
            follow_id, body = identifier('followId'), field('body', 12000)
            target = command.get('target') or ''
            if target and not named(target):
                raise ValueError('后续信息的接收人不存在')
            follows = q.setdefault('followUps', [])
            previous = next((item for item in follows if item['id'] == follow_id), None)
            if previous:
                if previous['body'] != body or previous.get('target', '') != target:
                    raise ValueError('后续信息编号已使用')
                return view(q)
            item = dict(id=follow_id, body=body, createdAt=stamp)
            if target:
                item['target'] = target
                named(target).pop('endSuggestedAt', None)
            files = question_command_files(root, directory, project['id'], qid, username, command)
            if files:
                item['files'] = files
            follows.append(item)
        elif kind == 'suggest':
            if q.get('closedAt'):
                raise ValueError('求助已关闭')
            target = command.get('username')
            recipient = named(target) if isinstance(target, str) else None
            if not recipient:
                raise PermissionError('对话成员不存在')
            if username != q['author'] and username != target:
                raise PermissionError('只有求助人或这位回答者可以建议结束')
            if recipient.get('endSuggestedAt'):
                return view(q)
            recipient['endSuggestedAt'] = stamp
        elif kind == 'resume':
            if q['author'] != username:
                raise PermissionError('只有求助人可以继续自动对话')
            if q.get('closedAt'):
                raise ValueError('求助已关闭')
            target = command.get('username')
            recipient = named(target) if isinstance(target, str) else None
            if not recipient:
                raise PermissionError('对话成员不存在')
            if not recipient.get('endSuggestedAt'):
                return view(q)
            recipient.pop('endSuggestedAt', None)
        else:
            recipient = next((r for r in q['recipients'] if r['username'] == username), None)
            if not recipient:
                raise PermissionError('只有指定接收人可以回答')
            run_id = identifier('answerId') if kind == 'answer' else identifier('runId') if kind in ('run', 'reply', 'fail') else None
            if kind in ('reply', 'answer'):
                body = field('body', 12000 if kind == 'answer' else 48000)
                previous = next((a for a in recipient['answers'] if a['id'] == run_id), None)
                if previous:
                    if previous['body'] != body:
                        raise ValueError('答复编号已使用')
                    return view(q)
            if q.get('closedAt'):
                raise ValueError('求助已关闭，答案保留在自己的 Session 中，不再回传')
            if kind == 'answer':
                answer = dict(id=run_id, body=body, createdAt=stamp)
                files = question_command_files(root, directory, project['id'], qid, username, command)
                if files:
                    answer['files'] = files
                recipient['answers'].append(answer)
                recipient.pop('endSuggestedAt', None)
                if recipient['state'] != 'running':
                    recipient['state'] = 'replied'
            elif kind == 'link':
                session_id = identifier('sessionId')
                if recipient['state'] == 'running':
                    raise ValueError('此求助正在回答，不能更换关联')
                if recipient.get('sessionId') == session_id and not recipient.get('endSuggestedAt'):
                    return view(q)
                recipient.pop('endSuggestedAt', None)
                recipient.update(sessionId=session_id, state='linked')
            elif kind == 'run':
                if recipient.get('sessionId') != identifier('sessionId'):
                    raise ValueError('Session 关联已改变')
                if recipient.get('runId') == run_id:
                    return view(q)
                if recipient['state'] == 'running':
                    raise ValueError('此求助已在其他窗口回答中')
                recipient.update(runId=run_id, state='running')
            elif kind in ('reply', 'fail'):
                if recipient.get('runId') != run_id:
                    raise ValueError('答复不属于当前回答轮次')
                if kind == 'reply':
                    answer = dict(id=run_id, body=body, createdAt=stamp)
                    files = question_command_files(root, directory, project['id'], qid, username, command)
                    if files:
                        answer['files'] = files
                    recipient['answers'].append(answer)
                    recipient['state'] = 'replied'
                elif recipient['state'] == 'running':
                    recipient['state'] = 'linked'
                else:
                    return view(q)
            else:
                raise ValueError('不支持的求助操作')
        q['revision'] += 1
        if kind in ('reply', 'answer', 'close', 'follow', 'suggest', 'resume'):
            q['activityRevision'] = q['revision']
            for recipient in q['recipients']:
                dialogue = bool(recipient.get('sessionId') or recipient.get('answers') or recipient.get('state') != 'pending')
                target = command.get('target') or command.get('username') or ''
                if ((kind == 'close' and dialogue) or (kind == 'follow' and (not command.get('target') or recipient['username'] == command.get('target'))) or (kind in ('reply', 'answer') and recipient['username'] == username) or (kind in ('suggest', 'resume') and recipient['username'] == target)):
                    recipient['activityRevision'] = q['revision']
        q['updatedAt'] = stamp
        if kind in ('follow', 'answer', 'reply'):
            q['lastProgressAt'] = stamp
    save_question(root, q)
    return view(q)

def assignment_operation(root, state, username, request, directory, project, group_name, admin, incoming=None):
    op = request['op']
    eligible = {name: user for name, user in state['users'].items() if user.get('enabled') and not user.get('missing') and not user.get('provisioning') and group_name in user.get('groups', [])}
    if op == 'assignment_members':
        if not admin:
            raise PermissionError('只有本组组管理员可以选择任务负责人')
        return [dict(username=name, name=user.get('name') or name) for name, user in eligible.items()]
    if not re.fullmatch(r'project_[a-f0-9]{32}', project['id']):
        raise ValueError('项目身份无效')
    # Task records stay outside group-readable project folders. Only the worker exposes them.
    file = safe(root, '.workbench/admin/assignments/' + project['id'] + '.json')
    tasks = read_json(file, [])
    if op == 'assignment_file_upload':
        task = next((item for item in tasks if item['id'] == request.get('taskId')), None)
        if (task and (task.get('deletedAt') or task.get('purgedAt') or task['assignee'] != username or task['status'] != 'in_progress')) or (not task and not admin):
            raise PermissionError('只有组管理员可以添加派发附件，负责人可在进行中的任务里上传验收附件')
        data = request.get('file', {})
        staged = assignment_stage(root, project['id'], username, request.get('taskId'), data.get('id'))
        name = text(data.get('name'), 240)
        if not name or re.search(r'[/\\\x00-\x1f]', name) or not incoming or not incoming.is_file():
            raise ValueError('任务附件无效')
        hashes = assignment_hashes(incoming)
        if hashes['size'] > MAX_FILE or hashes['sha256'] != data.get('sha256') or hashes['size'] != data.get('size'):
            raise ValueError('任务附件快照校验失败')
        staged.parent.mkdir(parents=True, exist_ok=True); os.chmod(staged.parent, 0o700)
        if not staged.exists():
            shutil.copyfile(incoming, staged); os.chmod(staged, 0o600)
        if assignment_hashes(staged) != hashes:
            raise ValueError('附件编号已使用')
        receipt = dict(id=data['id'], name=name, projectId=project['id'], **hashes); atom(staged.with_name(staged.name + '.json'), receipt)
        return receipt
    if op == 'assignment_file_download':
        task = next((item for item in tasks if item['id'] == request.get('taskId')), None)
        if not task or task.get('purgedAt') or not admin and (task.get('deletedAt') or task['assignee'] != username):
            raise PermissionError('任务不存在或无权读取附件')
        attachment = next((item for item in assignment_all_files(task) if item['id'] == request.get('fileId')), None)
        if not attachment:
            raise ValueError('任务附件不存在')
        blob = assignment_resolve(root, project['id'], task['assignee'], task['id'], attachment)
        download_id = uuid.uuid4().hex; user = state['users'][username]
        outgoing = safe(root, '.workbench/outbox/' + user.get('systemUsername', username) + '/' + attachment['sha256'] + '-' + download_id + '.file')
        outgoing.parent.mkdir(parents=True, exist_ok=True); shutil.copyfile(blob, outgoing); os.chmod(outgoing, 0o600)
        acl_apply(['-m', 'u:' + str(user['uid']) + ':r--', str(outgoing)])
        return dict(attachment, downloadId=download_id)
    if op == 'assignment_list':
        return [task for task in tasks if not task.get('purgedAt') and (admin or not task.get('deletedAt') and task['assignee'] == username)]
    if op == 'assignment_create':
        if not admin:
            raise PermissionError('只有本组组管理员可以派发任务')
        raw = request.get('task')
        if not isinstance(raw, dict):
            raise ValueError('任务格式无效')
        identifier = text(raw.get('id'), 36)
        if not re.fullmatch(r'[a-fA-F0-9-]{36}', identifier) or str(uuid.UUID(identifier)) != identifier.lower():
            raise ValueError('任务编号无效')
        values = {key: text(raw.get(key, ''), limit).strip() for key, limit in [('title', 200), ('description', 12000), ('acceptance', 6000), ('assignee', 160)]}
        if not values['title'] or not values['description']:
            raise ValueError('请填写任务标题和任务说明')
        assignee = eligible.get(values['assignee'])
        if not assignee:
            raise ValueError('负责人已停用或不属于此项目组，请刷新成员')
        selections = raw.get('references', [])
        if not isinstance(selections, list) or len(selections) > 20 or any(not isinstance(item, dict) or not isinstance(item.get('id'), str) or type(item.get('revision')) is not int or item['revision'] < 1 for item in selections) or len({item['id'] for item in selections}) != len(selections):
            raise ValueError('关联结论列表无效')
        existing = next((task for task in tasks if task['id'] == identifier), None)
        upload_ids = raw.get('uploadIds', [])
        if not isinstance(upload_ids, list) or len(upload_ids) > 30 or any(not isinstance(value, str) for value in upload_ids) or len(set(upload_ids)) != len(upload_ids):
            raise ValueError('任务附件列表无效')
        for upload_id in upload_ids:
            assignment_stage(root, project['id'], username, identifier, upload_id)
        if existing:
            if existing.get('deletedAt') or existing.get('purgedAt'):
                raise ValueError('任务已删除，不能重新派发同一编号')
            if existing['createdBy'] != username or any(existing[key] != value for key, value in values.items()) or existing.get('referenceSelections', [dict(id=item['id'], revision=item['revision']) for item in existing['references']]) != selections or existing.get('uploadIds', []) != upload_ids:
                raise ValueError('任务编号已使用，请重新派发')
            assignment_clear_stages(root, project['id'], username, identifier, upload_ids)
            return existing
        references, files = assignment_snapshot(root, directory, project['id'], values['assignee'], identifier, username, selections, upload_ids, '派发人上传')
        stamp = now()
        task = dict(id=identifier, projectId=project['id'], **values, assigneeName=assignee.get('name') or values['assignee'], createdBy=username, createdAt=stamp, updatedAt=stamp, revision=1, status='assigned', references=references, referenceSelections=selections, files=files, uploadIds=upload_ids)
        tasks.insert(0, task); atom(file, tasks)
        assignment_clear_stages(root, project['id'], username, identifier, upload_ids)
        return task
    if op in ('assignment_status', 'assignment_lifecycle'):
        change = request.get('change', {})
        if not isinstance(change, dict):
            raise ValueError('任务操作格式无效')
        task = next((item for item in tasks if item['id'] == change.get('id')), None)
        if not task or task.get('purgedAt') or (not admin and task['assignee'] != username):
            raise PermissionError('任务不存在或无权访问')
        status = change.get('status')
        if status not in ('in_progress', 'pending_review', 'completed', 'cancelled', 'deleted', 'restored', 'purged'):
            raise ValueError('任务状态无效')
        if type(change.get('revision')) is not int or task['revision'] != change['revision']:
            raise ValueError('任务状态已更新，请刷新后重试')
        reason = text(change.get('reason', ''), 6000).strip()
        submission = change.get('submission')
        if submission is not None and not (status == 'pending_review' or status == 'completed' and task['status'] == 'in_progress'):
            raise ValueError('当前操作不能修改已提交的验收结果')
        if submission is not None:
            if not isinstance(submission, dict):
                raise ValueError('验收结果格式无效')
            summary = text(submission.get('summary', ''), 6000).strip()
            selections, upload_ids = submission.get('references', []), submission.get('uploadIds', [])
            if not summary:
                raise ValueError('请填写结果说明')
            if not isinstance(selections, list) or len(selections) > 20 or any(not isinstance(item, dict) or not isinstance(item.get('id'), str) or type(item.get('revision')) is not int or item['revision'] < 1 for item in selections) or len({item['id'] for item in selections}) != len(selections):
                raise ValueError('关联成果列表无效')
            if not isinstance(upload_ids, list) or len(upload_ids) > 30 or any(not isinstance(item, str) for item in upload_ids) or len(set(upload_ids)) != len(upload_ids):
                raise ValueError('验收附件列表无效')
            for upload_id in upload_ids:
                assignment_stage(root, project['id'], username, task['id'], upload_id)
        next_task = json.loads(json.dumps(task))
        terminal = task['status'] in ('completed', 'cancelled')
        action, stamp = status, now()
        def require_admin():
            if not admin:
                raise PermissionError('只有本组组管理员可以执行此操作')
        def require_assignee():
            if task['assignee'] != username:
                raise PermissionError('只有负责人可以提交任务结果或开始工作')
        def invalid():
            raise ValueError('当前任务状态不允许此操作')
        if status in ('deleted', 'restored', 'purged'):
            require_admin()
            if not terminal or (bool(task.get('deletedAt')) if status == 'deleted' else not task.get('deletedAt')):
                invalid()
            if status == 'deleted':
                next_task.update(deletedAt=stamp, deletedBy=username)
            elif status == 'restored':
                next_task.pop('deletedAt', None); next_task.pop('deletedBy', None)
            else:
                next_task.update(purgedAt=stamp, title='', description='', acceptance='', references=[], files=[], submissions=[], history=[])
                next_task.pop('referenceSelections', None); next_task.pop('uploadIds', None)
        else:
            if task.get('deletedAt') or terminal:
                invalid()
            if status == 'cancelled':
                require_admin()
                if not reason:
                    raise ValueError('请填写取消原因')
            elif status == 'pending_review':
                require_assignee()
                if task['status'] != 'in_progress' or submission is None:
                    invalid()
            elif status == 'completed':
                require_admin()
                if not (task['status'] == 'pending_review' or task['status'] == 'in_progress' and task['assignee'] == username and task['createdBy'] == username and submission is not None):
                    invalid()
            elif task['status'] == 'pending_review':
                require_admin()
                if not reason:
                    raise ValueError('请填写退回原因')
                action = 'rejected'
            else:
                require_assignee()
                if task['status'] == 'in_progress':
                    return task
            next_task['status'] = status
        if submission is not None:
            references, files = assignment_snapshot(root, directory, project['id'], task['assignee'], task['id'], username, selections, upload_ids, '负责人提交')
            next_task.setdefault('submissions', []).append(dict(summary=summary, references=references, files=files, submittedBy=username, submittedAt=stamp))
        next_task.update(revision=task['revision'] + 1, updatedAt=stamp)
        if status != 'purged':
            next_task.setdefault('history', []).append(dict(action=action, by=username, at=stamp, **({'note': reason} if reason else {})))
        tasks[tasks.index(task)] = next_task
        atom(file, tasks)
        if submission is not None:
            assignment_clear_stages(root, project['id'], username, task['id'], upload_ids)
        if status == 'purged':
            # Persist first; interrupted cleanup can leak storage but never deletes a live reference.
            with contextlib.suppress(OSError, ValueError):
                assignment_release(root, task, tasks)
        return next_task
    raise ValueError('不支持的任务操作')


DIRECTION_LIMIT = 12

def direction_text(value, maximum, label):
    if value is None:
        value = ''
    value = text(value, maximum).strip()
    if any(ord(char) < 32 for char in value):
        raise ValueError(label + '不能包含控制字符')
    return value

def normalize_directions(raw, previous):
    if not isinstance(raw, list) or len(raw) > DIRECTION_LIMIT:
        raise ValueError('每张名片最多填写 %d 条内容' % DIRECTION_LIMIT)
    prior = {item.get('id'): item for item in previous if isinstance(item, dict)}
    seen_ids, seen_titles, result, stamp = set(), set(), [], now()
    for item in raw:
        if not isinstance(item, dict):
            raise ValueError('名片条目格式无效')
        identifier = item.get('id')
        if not isinstance(identifier, str):
            raise ValueError('名片条目编号无效')
        try:
            identifier = str(uuid.UUID(identifier))
        except ValueError:
            raise ValueError('名片条目编号无效')
        if identifier in seen_ids:
            raise ValueError('名片条目编号重复')
        seen_ids.add(identifier)
        title = direction_text(item.get('title'), 40, '内容名称')
        if not title:
            raise ValueError('请填写内容名称')
        folded = title.casefold()
        if folded in seen_titles:
            raise ValueError('同一张名片的内容名称不能重复')
        seen_titles.add(folded)
        summary = direction_text(item.get('summary', ''), 160, '内容说明')
        old = prior.get(identifier)
        unchanged = isinstance(old, dict) and old.get('title') == title and old.get('summary') == summary and isinstance(old.get('updatedAt'), str)
        result.append(dict(id=identifier, title=title, summary=summary, updatedAt=old.get('updatedAt') if unchanged else stamp))
    return result

def direction_record(root, username):
    return safe(root, '.workbench/directions/' + hashlib.sha256(username.encode()).hexdigest() + '.json')

def publish_direction_file(file, record):
    atom(file, record)
    os.chown(file, 0, 0)
    os.chmod(file, 0o600)
    os.chown(file.parent, 0, 0)
    os.chmod(file.parent, 0o700)

def list_directions(root, state):
    members = []
    for username, user in sorted(state.get('users', {}).items()):
        if not user.get('enabled') or user.get('missing') or user.get('provisioning'):
            continue
        stored = read_json(direction_record(root, username), {})
        directions = stored.get('directions') if isinstance(stored, dict) and isinstance(stored.get('directions'), list) else []
        members.append(dict(username=username, updatedAt=stored.get('updatedAt') if isinstance(stored, dict) and isinstance(stored.get('updatedAt'), str) else '', directions=directions))
    return dict(version=1, members=members)

def save_directions(root, username, raw):
    file = direction_record(root, username)
    previous = read_json(file, {})
    stored = previous.get('directions') if isinstance(previous, dict) else []
    directions = normalize_directions(raw, stored if isinstance(stored, list) else [])
    record = dict(version=1, username=username, updatedAt=now(), directions=directions)
    publish_direction_file(file, record)
    return record

def handle(root, state, username, request, incoming=None):
    user = member(state, username)
    op = request.get('op')
    if op == 'password_status':
        return {'required': bool(user.get('mustChangePassword'))}
    if op == 'password_change':
        import ctypes
        import ctypes.util
        import hmac
        login = user.get('systemUsername', username)
        old, new = request.get('oldPassword'), request.get('newPassword')
        if not isinstance(old, str) or not isinstance(new, str) or not 1 <= len(old) <= 4096 or not 1 <= len(new) <= 4096 or any(c in new + old for c in '\r\n\x00:'):
            raise ValueError('密码不能为空，不能包含冒号、换行或空字符')
        shadow = subprocess.run(['getent', 'shadow', login], check=True, capture_output=True, text=True).stdout.split(':')[1]
        lib = ctypes.CDLL(ctypes.util.find_library('crypt') or 'libcrypt.so.1')
        lib.crypt.argtypes = [ctypes.c_char_p, ctypes.c_char_p]
        lib.crypt.restype = ctypes.c_char_p
        actual = lib.crypt(old.encode(), shadow.encode())
        if not actual or not hmac.compare_digest(actual, shadow.encode()):
            raise PermissionError('原密码错误')
        subprocess.run(['chpasswd'], input=login + ':' + new + '\n', text=True, capture_output=True, check=True)
        saved = read_json(safe(root, '.workbench/admin/state.json'))
        saved['users'][username]['mustChangePassword'] = False
        saved['users'][username]['accessVersion'] = uuid.uuid4().hex
        atom(safe(root, '.workbench/admin/state.json'), saved)
        return True
    if user.get('mustChangePassword'):
        raise PermissionError('首次登录请先设置新密码')
    if op == 'usage_submit':
        return usage_submit(root, username, user, request.get('report'))
    if op == 'team_group':
        return tg_handle(root, state, username, request.get('command'))
    if op in ('account_read', 'account_write', 'account_file_upload', 'account_file_download'):
        identity = hashlib.sha256(json.dumps([username, user.get('uid'), user.get('marker')]).encode()).hexdigest()
        file = safe(root, '.workbench/admin/accounts/' + identity + '.json')
        if op in ('account_file_upload', 'account_file_download'):
            sha = request.get('sha256')
            if not isinstance(sha, str) or not re.fullmatch(r'[a-f0-9]{64}', sha):
                raise ValueError('附件身份无效')
            blob = safe(root, '.workbench/admin/account-files/' + identity + '/' + sha)
            if op == 'account_file_upload':
                if not incoming or not incoming.is_file() or incoming.stat().st_size > MAX_FILE or digest(incoming) != sha:
                    raise ValueError('账号附件校验失败')
                blob.parent.mkdir(parents=True, exist_ok=True)
                os.chmod(blob.parent.parent, 0o700); os.chmod(blob.parent, 0o700)
                if not blob.exists():
                    temp = blob.parent / ('.' + uuid.uuid4().hex)
                    try:
                        shutil.copyfile(incoming, temp); os.chmod(temp, 0o600); os.replace(temp, blob)
                    finally:
                        temp.unlink(missing_ok=True)
                if digest(blob) != sha:
                    raise ValueError('账号附件存储校验失败')
                return dict(sha256=sha, size=blob.stat().st_size)
            if not blob.is_file():
                raise ValueError('账号附件不存在')
            login = user.get('systemUsername', username)
            download_id = uuid.uuid4().hex
            outgoing = safe(root, '.workbench/outbox/' + login + '/' + sha + '-' + download_id + '.file')
            outgoing.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(blob, outgoing)
            os.chmod(outgoing, 0o600)
            acl_apply(['-m', 'u:' + str(user['uid']) + ':r--', str(outgoing)])
            return dict(sha256=sha, size=blob.stat().st_size, downloadId=download_id)
        current = read_json(file, dict(revision=0, records={}))
        if op == 'account_read':
            return current
        records = request.get('records')
        if not isinstance(records, dict) or len(json.dumps(records, ensure_ascii=False).encode('utf-8')) > 2 * 1024 * 1024 or any(not re.fullmatch(r'(material|draft|alias|update|seen|dismissed|result-rules|directory):[^\x00-\x1f]{1,500}', key) for key in records):
            raise ValueError('账号资料格式无效或超过 2 MB')
        if type(request.get('revision')) is not int or request['revision'] != current['revision']:
            return dict(current, conflict=True)
        result = dict(revision=current['revision'] + 1, records=records)
        file.parent.mkdir(parents=True, exist_ok=True)
        os.chmod(file.parent, 0o700)
        atom(file, result)
        return result
    if op in ('directions_list', 'directions_save'):
        if op == 'directions_list':
            return list_directions(root, state)
        return save_directions(root, username, request.get('directions'))
    if op in ('create_project', 'create_project_v2'):
        group_name = request.get('groupName')
        group = state['groups'].get(group_name)
        if group_name not in user.get('groups', []) or group_name not in user.get('contentAdminGroups', []) or not group or not group.get('workspace') or group.get('deletedAt') or group.get('purgedAt'):
            raise PermissionError('只有本组管理者可以创建项目')
        name = text(request.get('name'), 180).strip()
        if not name or name.startswith('.') or name.endswith('.') or '/' in name or '\\' in name or len(name.encode()) > 180:
            raise ValueError('项目名不合法')
        brief = brief_value(request['brief']) if request.get('brief') is not None else None
        identifier = request.get('clientProjectId')
        if op == 'create_project_v2' and identifier is None:
            raise ValueError('项目标识不能为空')
        if identifier is not None:
            if not isinstance(identifier, str) or not re.fullmatch(r'project_[a-f0-9]{32}', identifier):
                raise ValueError('项目标识无效')
            for other_name, other_group in state['groups'].items():
                if not other_group.get('workspace'):
                    continue
                for marker in safe(root, other_group['workspace']).glob('*/.workbench-project.json'):
                    if marker.is_symlink() or marker.parent.is_symlink():
                        continue
                    existing = read_json(marker, {})
                    if existing.get('id') == identifier:
                        if other_name != group_name:
                            raise ValueError('项目已属于另一工作组')
                        return {'projectId': identifier}
        directory = safe(root, group['workspace'] + '/' + name)
        directory.mkdir(mode=0o700)  # Never adopt/overwrite a pre-existing project.
        project = {'version': 1, 'id': identifier or 'project_' + uuid.uuid4().hex, 'name': name, 'createdBy': username, 'createdAt': now(), 'briefRevision': 1 if brief else 0, 'brief': brief}
        try:
            for folder in ('submissions', 'trajectories', 'curated'):
                public_dir(directory / folder, group['gid'])
            if brief:
                save_brief_file(directory, project, brief, username, group['gid'])
            atom(directory / '.workbench-content.json', [], group['gid'])
            atom(directory / '.workbench-project.json', project, group['gid'])
            public_dir(directory, group['gid'])
        except Exception:
            # The root-reserved directory is not visible to members until complete.
            shutil.rmtree(directory)
            raise
        return {'projectId': project['id']}
    directory, project, group_name, group = locate(root, state, user, request.get('projectId'))
    admin = tg_role(state, group, username) in ('creator','manager')
    gid = group['gid']
    if op == 'content_capabilities':
        return {'publicationUpdate': 1}
    if op == 'result_directories':
        return result_directories_operation(directory, request.get('command'), admin, gid)
    if op == 'publish_attachment':
        sha = request.get('sha256')
        if not isinstance(sha, str) or not re.fullmatch(r'[a-f0-9]{64}', sha) or not incoming or not incoming.is_file() or incoming.stat().st_size > MAX_FILE or digest(incoming) != sha:
            raise ValueError('附件快照校验失败')
        file = safe(directory, '.workbench-attachments/' + username + '/' + sha)
        if file.exists():
            if digest(file) != sha:
                raise ValueError('附件存储校验失败，不会覆盖')
        else:
            public_dir(file.parent.parent, gid)
            public_dir(file.parent, gid)
            temp = file.parent / ('.' + uuid.uuid4().hex + '.tmp')
            try:
                shutil.copyfile(incoming, temp)
                os.chown(temp, 0, gid)
                os.chmod(temp, 0o640)
                os.replace(temp, file)
            finally:
                temp.unlink(missing_ok=True)
        return dict(path='/' + file.relative_to(root).as_posix(), sha256=sha, size=file.stat().st_size)
    if op == 'question':
        return question_operation(root, state, username, request, directory, project, group_name)
    if op in ('question_file_upload', 'question_file_download'):
        return question_attachment_operation(root, user, username, request, project['id'], incoming)
    if isinstance(op, str) and op.startswith('assignment_'):
        return assignment_operation(root, state, username, request, directory, project, group_name, admin, incoming)
    if op == 'save_brief':
        if not admin:
            raise PermissionError('只有本组组管理员可以修改项目资料')
        if request.get('revision') != project.get('briefRevision', 0):
            raise ValueError('项目资料已更新，请刷新后再保存')
        brief = brief_value(request.get('brief'))
        project['briefRevision'] = project.get('briefRevision', 0) + 1
        project['brief'] = brief
        project['briefUpdatedAt'] = now()
        save_brief_file(directory, project, brief, username, gid)
        atom(directory / '.workbench-project.json', project, gid)
        return project
    index = directory / '.workbench-content.json'
    items = read_json(index, [])
    history_index = directory / '.workbench-content-history.json'
    if op == 'move_results':
        change = request.get('change') or {}
        directories = read_json(directory / '.workbench-result-directories.json', [])
        folder = assert_result_folder(change.get('folderId'), directories)
        refs = change.get('items')
        if not isinstance(refs, list) or not 1 <= len(refs) <= 100 or any(not isinstance(ref, dict) for ref in refs) or len({ref.get('id') for ref in refs}) != len(refs):
            raise ValueError('请选择不重复的成果')
        selected = []
        for ref in refs:
            item = next((entry for entry in items if entry['id'] == ref.get('id')), None)
            if not item or type(ref.get('version')) is not int or item['revision'] != ref['version'] or type(ref.get('folderVersion', 0)) is not int or item.get('folderVersion', 0) != ref.get('folderVersion', 0):
                raise ValueError('成果或目录位置已更新，请刷新后再移动')
            if not admin and item['author'] != username:
                raise PermissionError('只能更改自己提交的成果路径，或由本组组管理员操作')
            if item.get('kind') == 'contribution' and result_category(item) == 'todo' and result_folder_category(folder, directories) != 'todo' and linked_result_tasks(root, project['id'], item['id']):
                raise ValueError('已关联项目任务的待办不能移出待办事项，请先处理关联任务')
            selected.append(item)
        import copy
        history, previous = read_json(history_index, []), []
        for item in selected:
            if item.get('kind') == 'contribution' and result_folder_category(folder, directories) != result_category(item):
                previous.append(copy.deepcopy(item))
                apply_result_folder(item, folder, directories)
                item.update(revision=item['revision'] + 1, updatedAt=now(), updatedBy=username)
            if item.get('folderId') != folder:
                item['folderId'] = folder
                item['folderVersion'] = item.get('folderVersion', 0) + 1
        if previous:
            atom(history_index, previous + history, gid)
        try:
            atom(index, items, gid)
        except Exception:
            if previous:
                atom(history_index, history, gid)
            raise
        return selected
    if op == 'content_task_links':
        # Expose only the existence of another member's private task.
        links = {item['id']: [] for item in items if item.get('kind') == 'contribution' and result_category(item) == 'todo'}
        tasks = read_json(safe(root, '.workbench/admin/assignments/' + project['id'] + '.json'), [])
        for task in tasks:
            if task.get('purgedAt'):
                continue
            visible = admin or task.get('assignee') == username
            summary = dict(id=task['id'], title=task.get('title', '') if visible else '关联任务', status=task['status'] if visible else 'linked', assignee=task.get('assignee', '') if visible else '')
            for reference in task.get('references', []):
                if reference.get('id') in links:
                    links[reference['id']].append(summary)
        return links
    if op == 'content_history':
        history = read_json(history_index, [])
        result_id = request.get('id')
        revision = request.get('revision')
        if result_id is not None and (not isinstance(result_id, str) or not re.fullmatch(r'[a-f0-9-]{36}', result_id)):
            raise ValueError('成果 ID 无效')
        if revision is not None and (type(revision) is not int or revision < 1):
            raise ValueError('成果版本无效')
        matches = [item for item in history if (result_id is None or item['id'] == result_id) and (revision is None or item['revision'] == revision)]
        if request.get('summary') is True:
            return [dict(item, description='', fields=None, attachments=[], sourceDetails=None) for item in matches]
        return matches
    if op == 'merge_content':
        if not admin:
            raise PermissionError('只有本组组管理员可以整理团队成果')
        change = request.get('change') or {}
        request_id = change.get('requestId')
        if request_id is not None and (not isinstance(request_id, str) or not re.fullmatch(r'[a-f0-9-]{36}', request_id)):
            raise ValueError('整理请求 ID 无效')
        prior = next((item for item in items if request_id and item.get('mergeRequestId') == request_id), None)
        if prior:
            replace_ids = change.get('replaceIds', [])
            if not isinstance(replace_ids, list) or any(not isinstance(source_id, str) for source_id in replace_ids) or set(ref['id'] for ref in prior.get('replaces', [])) != set(replace_ids):
                raise ValueError('这次整理已用另一组替代来源保存，请刷新')
            return prior
        folder_id = change.get('folderId')
        if folder_id is not None:
            assert_result_folder(folder_id, read_json(directory / '.workbench-result-directories.json', []))
        refs = change.get('sources')
        if not isinstance(refs, list) or not 2 <= len(refs) <= 20 or any(not isinstance(ref, dict) for ref in refs) or len({ref.get('id') for ref in refs}) != len(refs):
            raise ValueError('待整理成果列表无效')
        replace_ids = change.get('replaceIds', [])
        if not isinstance(replace_ids, list) or len(replace_ids) > 20 or any(not isinstance(source_id, str) for source_id in replace_ids) or len(set(replace_ids)) != len(replace_ids) or any(source_id not in {ref.get('id') for ref in refs} for source_id in replace_ids):
            raise ValueError('移入历史的成果必须属于本次整理来源，且不能重复')
        sources = []
        for ref in refs:
            source = next((item for item in items if item['id'] == ref.get('id')), None)
            if not source or source['revision'] != ref.get('revision') or source['kind'] != 'contribution':
                raise ValueError('待整理成果已更新或移出当前列表，请刷新')
            sources.append(source)
        title = text(change.get('title'), 200).strip()
        description = text(change.get('description')).strip()
        if not title or not description:
            raise ValueError('请填写成果标题和内容')
        category = change.get('category')
        if category is not None and category not in CONTRIBUTION_FOLDERS:
            raise ValueError('成果类别无效')
        source_categories = {result_category(source) for source in sources}
        if len(source_categories) != 1 or category and result_category({'category': category}) not in source_categories:
            raise ValueError('只能合并同一分类的文字成果，合并结果必须保留来源分类')
        for source in sources:
            if not safe(root, source['path']).is_file() or any(not safe(root, attachment['path']).is_file() for attachment in source.get('attachments') or []):
                raise ValueError('关联文件缺失或暂不可访问，请刷新并检查文件后再合并')
        category = next(iter(source_categories))
        if category == 'todo' and change.get('confirmDuplicateTodos') is not True:
            raise ValueError('请确认这些待办是同一事项的重复记录；独立事项请分别保留')
        if category == 'todo' and any(linked_result_tasks(root, project['id'], source['id']) for source in sources):
            raise ValueError('已关联项目任务的待办不能合并，请在项目任务中处理')
        extra = change.get('attachments') or []
        if not isinstance(extra, list) or len(extra) > 30:
            raise ValueError('附件列表无效')
        checked = []
        for attachment in extra:
            if not isinstance(attachment, dict):
                raise ValueError('附件格式无效')
            name = text(attachment.get('name'), 240)
            sha = attachment.get('sha256')
            if not name or re.search(r'[/\\\x00-\x1f]', name) or not isinstance(sha, str) or not re.fullmatch(r'[a-f0-9]{64}', sha):
                raise ValueError('附件格式无效')
            file = safe(directory, '.workbench-attachments/' + username + '/' + sha)
            if attachment.get('path') != '/' + file.relative_to(root).as_posix():
                raise PermissionError('附件不属于当前提交账号')
            if not file.is_file() or type(attachment.get('size')) is not int or file.stat().st_size != attachment['size'] or digest(file) != sha:
                raise ValueError('附件尚未上传成功或校验失败')
            checked.append({key: attachment[key] for key in ('name', 'path', 'sha256', 'size')})
        attachments = list({attachment['sha256']: attachment for attachment in [item for source in sources for item in source.get('attachments', [])] + checked}.values())
        if len(attachments) > 30:
            raise ValueError('合并后的附件超过 30 个，请分批整理')
        result_id = str(uuid.uuid4())
        timestamp = now()
        file = safe(directory, 'curated/' + CONTRIBUTION_FOLDERS[category] + '/' + result_id + '-v1.md')
        payload = ('# ' + title + '\n\n' + description).encode()
        refs = [dict(scope='team', projectId=project['id'], id=source['id'], version=source['revision']) for source in sources]
        result = dict(id=result_id, title=title, description=description, kind='contribution', path='/' + file.relative_to(root).as_posix(), author=username, state='curated', revision=1, createdAt=timestamp, updatedAt=timestamp, updatedBy=username, sha256=hashlib.sha256(payload).hexdigest(), size=len(payload), attachments=attachments, derivedFrom=refs, replaces=[ref for ref in refs if ref['id'] in replace_ids], sources=[source['id'] for source in sources], provenance=[dict(id=source['id'], revision=source['revision'], title=source['title'], author=source['author'], updatedAt=source['updatedAt']) for source in sources])
        result['submission'] = submission_value(dict(version=1, submittedBy=username, destination=dict(projectId=project['id'], groupName=group_name), sources=[dict(kind='team_result', id=source['id'], version=source['revision'], projectId=project['id']) for source in sources]), username, project, group_name, group, sources, [])
        if folder_id is not None:
            result['folderId'] = folder_id
        if request_id:
            result['mergeRequestId'] = request_id
        if category is not None:
            result['category'] = category
            result['resultStatus'] = RESULT_DEFAULTS.get(category)
        if folder_id is not None:
            apply_result_folder(result, folder_id, read_json(directory / '.workbench-result-directories.json', []))
        if 'sourceDetails' in change:
            result['sourceDetails'] = text(change['sourceDetails'], 8000)
        if 'sourceSessionTitle' in change:
            result['sourceSessionTitle'] = text(change['sourceSessionTitle'], 120)
        old_history = read_json(history_index, [])
        archived = [dict(source, supersededBy=dict(scope='team', projectId=project['id'], id=result_id, version=1), supersededAt=timestamp) for source in sources if source['id'] in replace_ids]
        publish_bytes(file, payload, gid)
        try:
            atom(history_index, archived + old_history, gid)
            try:
                atom(index, [result] + [item for item in items if item['id'] not in replace_ids], gid)
            except Exception:
                atom(history_index, old_history, gid)
                raise
        except Exception:
            file.unlink(missing_ok=True)
            raise
        return result
    if op == 'adopt_content':
        if not admin:
            raise PermissionError('只有组管理员可以纳入已有文件')
        target = request.get('target')
        file = safe(root, target)
        relative = file.relative_to(directory).as_posix()
        if any(p.startswith('.') for p in relative.split('/')) or relative == '项目说明.md' or not file.is_file():
            raise ValueError('请选择普通公共文件，管理文件请使用对应入口维护')
        existing = next((i for i in items if i['path'] == target), None)
        if existing:
            return existing
        size = file.stat().st_size
        parts = relative.split('/')
        item = dict(id=str(uuid.uuid4()), title=file.name, description=file.read_text(encoding='utf-8', errors='replace') if file.suffix.lower() in ('.md', '.txt') and size <= 512 * 1024 else '从已有公共文件纳入，由组管理员统一维护。', kind='file', path=target, author=parts[1] if len(parts) > 2 and parts[0] in ('submissions', 'trajectories') else '历史文件', state='curated', revision=1, createdAt=now(), updatedAt=now(), updatedBy=username, size=size, sha256=digest(file))
        items.insert(0, item); atom(index, items, gid)
        return item
    if op == 'publish':
        target = text(request.get('target'), 4096)
        meta = request.get('metadata') or {}
        folder_id = meta.get('folderId')
        if folder_id is not None:
            assert_result_folder(folder_id, read_json(directory / '.workbench-result-directories.json', []))
        origin = meta.get('submission')
        if origin is None and meta.get('sourceSessionTitle'):
            source = dict(kind='session', title=text(meta['sourceSessionTitle'], 120))
            if meta.get('sourceSessionId'): source['id'] = meta['sourceSessionId']
            if meta.get('snapshotHash'): source['snapshotHash'] = meta['snapshotHash']
            origin = dict(version=1, submittedBy=username, destination=dict(projectId=project['id'], groupName=group_name), sources=[source])
        submission = submission_value(origin, username, project, group_name, group, items, read_json(history_index, []))
        attachments = meta.get('attachments', [])
        if not isinstance(attachments, list) or len(attachments) > 30 or (attachments and meta.get('kind') != 'contribution'):
            raise ValueError('附件列表无效')
        for attachment in attachments:
            if not isinstance(attachment, dict):
                raise ValueError('附件格式无效')
            name = text(attachment.get('name'), 240)
            sha = attachment.get('sha256')
            if not name or re.search(r'[/\\\x00-\x1f]', name) or not isinstance(sha, str) or not re.fullmatch(r'[a-f0-9]{64}', sha):
                raise ValueError('附件格式无效')
            file = safe(directory, '.workbench-attachments/' + username + '/' + sha)
            if attachment.get('path') != '/' + file.relative_to(root).as_posix():
                raise PermissionError('附件不属于当前提交账号')
            if not file.is_file() or type(attachment.get('size')) is not int or file.stat().st_size != attachment['size'] or digest(file) != sha:
                raise ValueError('附件尚未上传成功或校验失败')
        prefix = '/' + str(directory.relative_to(root)).replace('\\', '/') + '/'
        if not target.startswith(prefix):
            raise PermissionError('上传目标不属于项目')
        relative = target[len(prefix):]
        if any(p.startswith('.') for p in relative.split('/')):
            raise PermissionError('不可写入管理记录')
        if not admin and not any(relative.startswith(folder + '/' + username + '/') for folder in ('submissions', 'trajectories')):
            raise PermissionError('只能写入自己的公共提交目录')
        category = meta.get('category')
        validate_result_status(category, meta.get('resultStatus'))
        if meta.get('kind') == 'contribution' and category:
            if category not in CONTRIBUTION_FOLDERS:
                raise ValueError('不支持的成果类别')
            expected = 'submissions/' + username + '/' + CONTRIBUTION_FOLDERS[category] + '/'
            if not relative.startswith(expected) or '/' in relative[len(expected):]:
                raise PermissionError('成果类别与上传目录不一致')
            fields = meta.get('fields') or {}
            if not isinstance(fields, dict) or any(not isinstance(k, str) or not isinstance(v, str) for k, v in fields.items()):
                raise ValueError('成果字段格式无效')
            if any(key not in CONTRIBUTION_FIELDS[category] for key in fields):
                raise ValueError('成果字段与类别不一致')
        if not incoming or digest(incoming) != request.get('sha256'):
            raise ValueError('上传内容校验失败')
        receipt_file = safe(root, '.workbench/admin/uploads.json')
        receipts = read_json(receipt_file, {})
        key = hashlib.sha256(json.dumps([project['id'], username, target, request['sha256']]).encode()).hexdigest()
        if key in receipts:
            return receipts[key]
        previous = next((item for item in items if item['path'] == target), None)
        if previous:
            if previous['author'] == username and previous['sha256'] == request['sha256']:
                return previous
            raise ValueError('目标已存在，请从公共成果中修订并核对版本')
        publication_target = meta.get('publicationTarget')
        replacing = None
        if publication_target is not None:
            if not isinstance(publication_target, dict) or not isinstance(publication_target.get('id'), str) or not re.fullmatch(r'[a-f0-9-]{36}', publication_target['id']) or type(publication_target.get('revision')) is not int or publication_target['revision'] < 1:
                raise ValueError('原成果身份或版本无效')
            replacing = next((entry for entry in items if entry['id'] == publication_target['id']), None)
            if not replacing:
                raise ValueError('团队中的原成果已不存在；本次未新增或覆盖成果')
            if replacing['author'] != username or replacing['kind'] != 'contribution' or meta.get('kind') != 'contribution':
                raise PermissionError('只能从本地更新自己发布的文字成果')
            if replacing['revision'] != publication_target['revision']:
                raise ValueError('团队成果已有新版本，本次未覆盖；请查看团队最新版本后处理')
            if meta.get('kind') == 'contribution' and (folder_id or replacing.get('folderId')):
                meta = dict(meta)
                apply_result_folder(meta, folder_id or replacing['folderId'], read_json(directory / '.workbench-result-directories.json', []))
                category = meta.get('category')
            if result_category(replacing) == 'todo' and linked_result_tasks(root, project['id'], replacing['id']) and (result_category(meta) != result_category(replacing) or meta.get('resultStatus') != replacing.get('resultStatus')):
                raise ValueError('已关联项目任务，请在项目任务中调整状态')
        file = safe(root, target)
        if file.exists() and digest(file) != request['sha256']:
            raise ValueError('目标已有其他内容，不会覆盖')
        public_dir(file.parent, gid)
        temp = file.parent / ('.' + uuid.uuid4().hex + '.tmp')
        try:
            shutil.copyfile(incoming, temp)
            os.chown(temp, 0, gid)
            os.chmod(temp, 0o640)
            os.replace(temp, file)
        finally:
            temp.unlink(missing_ok=True)
        item = {'submission': submission, 'id': str(uuid.uuid4()), 'title': text(meta.get('title') or file.name, 200), 'description': text(meta.get('description', '')), 'kind': meta.get('kind', 'file'), 'category': category, 'fields': meta.get('fields'), 'repoUrl': text(meta.get('repoUrl', ''), 2048), 'git': meta.get('git'), 'sourceSessionId': meta.get('sourceSessionId'), 'sourceSessionTitle': text(meta.get('sourceSessionTitle'), 120) if meta.get('sourceSessionTitle') else None, 'snapshotHash': meta.get('snapshotHash'), 'path': target, 'author': username, 'revision': 1, 'state': 'submitted', 'createdAt': now(), 'updatedAt': now(), 'updatedBy': username, 'sha256': request['sha256'], 'size': file.stat().st_size}
        if meta.get('automaticSnapshot') is True and item['kind'] in ('file', 'trajectory') and item['sourceSessionId'] and relative.startswith('trajectories/' + username + '/'):
            item['automaticSnapshot'] = True
        if attachments:
            item['attachments'] = [{k: a[k] for k in ('name', 'path', 'sha256', 'size')} for a in attachments]
        if meta.get('sourceDetails'):
            item['sourceDetails'] = text(meta['sourceDetails'], 8000)
        disclosed = meta.get('disclosedSources', [])
        if not isinstance(disclosed, list) or len(disclosed) > 30 or any(not isinstance(ref, dict) or ref.get('scope') not in ('personal', 'team') or ref.get('projectId') != project['id'] or not isinstance(ref.get('id'), str) or not re.fullmatch(r'[a-f0-9-]{36}', ref['id']) or type(ref.get('version')) is not int or ref['version'] < 1 for ref in disclosed):
            raise ValueError('公开来源格式无效')
        if category:
            item['resultStatus'] = meta.get('resultStatus') or RESULT_DEFAULTS.get(result_category(item))
        if 'resultOwner' in meta:
            item['resultOwner'] = text(meta['resultOwner'], 160)
        if disclosed:
            item['disclosedSources'] = disclosed
        history = read_json(history_index, [])
        if replacing:
            item.update(id=replacing['id'], revision=replacing['revision'] + 1, createdAt=replacing['createdAt'])
            if folder_id or replacing.get('folderId'):
                item['folderId'] = folder_id or replacing['folderId']
            item['folderVersion'] = replacing.get('folderVersion', 0) + (1 if item.get('folderId') != replacing.get('folderId') else 0)
            items.remove(replacing)
            atom(history_index, [replacing] + history, gid)
        if folder_id is not None:
            item['folderId'] = folder_id
            apply_result_folder(item, folder_id, read_json(directory / '.workbench-result-directories.json', []))
        items.insert(0, item)
        try:
            atom(index, items, gid)
        except Exception:
            if replacing:
                atom(history_index, history, gid)
            raise
        receipts[key] = item
        atom(receipt_file, receipts)
        return item
    if op == 'reap_project_files':
        if not admin:
            raise PermissionError('只有本组组管理员可以清理未引用文件')
        return {'removed': release_unreferenced_files(root, directory, retained_paths(items, read_json(history_index, [])))}
    if op != 'edit_content':
        raise ValueError('不支持的内容操作')
    change = request.get('change', {})
    item = next((i for i in items if i['id'] == change.get('id')), None)
    if not item and change.get('action') == 'delete':
        return purge_history_content(root, directory, history_index, items, change, username, admin, gid)
    if not item or item['revision'] != change.get('revision'):
        raise ValueError('内容已更新或删除，请刷新后再操作')
    if change.get('action') == 'save' and item['author'] != username:
        raise PermissionError('只有提交者可以编辑成果内容；管理员可以更改路径或删除')
    if change.get('action') == 'delete' and not admin and item['author'] != username:
        raise PermissionError('只能删除自己提交的成果，或由本组组管理员操作')
    if not admin and (change.get('curate') or change.get('merge')):
        raise PermissionError('只有组管理员可以整理或合并')
    next_category = change.get('category') or item.get('category')
    if change.get('action') == 'save' and item.get('folderId') and change.get('category') and result_category({'category': change['category']}) != result_folder_category(item['folderId'], read_json(directory / '.workbench-result-directories.json', [])):
        raise ValueError('分类由一级目录决定，请通过更改团队路径调整分类')
    validate_result_status(next_category, change.get('resultStatus'))
    if result_category(item) == 'todo' and ('resultStatus' in change or change.get('category') and result_category({'category': change['category']}) != result_category(item)) and linked_result_tasks(root, project['id'], item['id']):
        raise ValueError('已关联项目任务，请在项目任务中提交验收或调整状态')
    if change.get('merge'):
        raise ValueError('旧版合并入口已停用，请更新客户端后重新整理；原成果保持不变')
    merged = []
    sources = change.get('merge', [])
    if not isinstance(sources, list) or len(sources) > 100 or len({s.get('id') for s in sources}) != len(sources):
        raise ValueError('合并列表无效')
    for source in sources:
        other = next((i for i in items if i['id'] == source.get('id')), None)
        if not other or other is item or other['revision'] != source.get('revision') or other['kind'] != 'contribution':
            raise ValueError('待合并内容已改变，请刷新')
        merged.append(other)
    import copy
    history = read_json(history_index, [])
    previous = copy.deepcopy(item)
    provenance = list(item.get('provenance', [])) + [dict(id=item['id'], revision=item['revision'], title=item['title'], author=item['author'], updatedAt=item['updatedAt'])]
    for source in merged:
        provenance += list(source.get('provenance', [])) + [dict(id=source['id'], revision=source['revision'], title=source['title'], author=source['author'], updatedAt=source['updatedAt'])]
    provenance = list({(source['id'], source['revision']): source for source in provenance}.values())
    paths = [i['path'] for i in [item] + merged]
    attachments = list({a['sha256']: a for source in [item] + merged for a in source.get('attachments', [])}.values())
    if len(attachments) > 30:
        raise ValueError('合并后的附件超过 30 个，请分批整理')
    if change.get('action') == 'save' and item['kind'] != 'contribution':
        if merged:
            raise ValueError('文件不能按文字成果合并')
        replacement = request.get('replacement')
        if replacement:
            extension = replacement.get('extension', '')
            if extension and not re.fullmatch(r'\.[a-zA-Z0-9]{1,20}', extension):
                raise ValueError('文件扩展名不合法')
            if not incoming or digest(incoming) != replacement.get('sha256'):
                raise ValueError('替换文件校验失败')
            folder = 'curated' if admin else 'submissions/' + username
            file = safe(directory, folder + '/' + item['id'] + '-v' + str(item['revision'] + 1) + extension)
            public_dir(file.parent, gid)
            shutil.copyfile(incoming, file)
            os.chown(file, 0, gid)
            os.chmod(file, 0o640)
            item.update(path='/' + str(file.relative_to(root)).replace('\\', '/'), sha256=digest(file), size=file.stat().st_size)
        item.update(title=text(change.get('title'), 200), description=text(change.get('description')), revision=item['revision'] + 1, state='curated' if admin else item['state'], updatedAt=now(), updatedBy=username)
    elif change.get('action') == 'save':
        title = text(change.get('title'), 200).strip()
        description = text(change.get('description'))
        category = change.get('category')
        if category is not None and category not in CONTRIBUTION_FOLDERS:
            raise ValueError('成果类别无效')
        source_details = text(change.get('sourceDetails'), 8000) if 'sourceDetails' in change else None
        if not title:
            raise ValueError('请填写标题')
        folder = 'curated' if admin else 'submissions/' + username
        effective_category = category or item.get('category')
        if effective_category:
            folder += '/' + CONTRIBUTION_FOLDERS[effective_category]
        relative = folder + '/' + item['id'] + '-v' + str(item['revision'] + 1) + '.md'
        file = safe(directory, relative)
        repo = text(change.get('repoUrl', ''), 2048)
        publish_bytes(file, ('# ' + title + '\n\n' + (repo + '\n\n' if repo else '') + description).encode(), gid)
        if category is not None:
            if category != item.get('category'):
                item['fields'] = {}
            item['category'] = category
        item['resultStatus'] = RESULT_DEFAULTS.get(result_category(item)) if result_category(item) != result_category(previous) else change.get('resultStatus', item.get('resultStatus') or RESULT_DEFAULTS.get(result_category(item)))
        if 'resultOwner' in change:
            item['resultOwner'] = text(change['resultOwner'], 160)
        if source_details is not None:
            item['sourceDetails'] = source_details
        item.update(title=title, description=description, repoUrl=repo, **({'sourceSessionTitle': text(change.get('sourceSessionTitle'), 120)} if change.get('sourceSessionTitle') else {}), path='/' + str(file.relative_to(root)).replace('\\', '/'), revision=item['revision'] + 1, state='curated' if admin else 'submitted', updatedAt=now(), updatedBy=username, sha256=digest(file), size=file.stat().st_size, sources=list(dict.fromkeys(item.get('sources', []) + [i['id'] for i in merged])), **({'provenance': provenance} if merged else {}))
    elif change.get('action') != 'delete':
        raise ValueError('不支持的修改操作')
    items = [i for i in items if i not in merged and (change['action'] != 'delete' or i is not item)]
    if change['action'] == 'save' and attachments:
        item['attachments'] = attachments
    archived = [dict(previous, **({'description': '', 'attachments': [], 'fields': None, 'sourceDetails': None, 'deletedAt': now(), 'deletedBy': username} if change['action'] == 'delete' else {}))]
    archived += [dict(source, supersededBy=dict(scope='team', projectId=project['id'], id=item['id'], version=item['revision']), supersededAt=now()) for source in merged]
    next_history = archived + [entry for entry in history if change['action'] != 'delete' or entry['id'] != item['id']]
    atom(history_index, next_history, gid)
    try:
        atom(index, items, gid)
    except Exception:
        atom(history_index, history, gid)
        raise
    def recorded_files(entry):
        found = [entry.get('path')] if isinstance(entry.get('path'), str) else []
        found += [attachment.get('path') for attachment in entry.get('attachments') or [] if isinstance(attachment, dict) and isinstance(attachment.get('path'), str)]
        return found
    kept = {target for entry in items + [entry for entry in next_history if not entry.get('deletedAt')] for target in recorded_files(entry)}
    kept_bodies = kept if change['action'] == 'delete' else {target for entry in items for target in recorded_files(entry)}
    for old in paths:
        if (change['action'] == 'delete' or old != item['path']) and old not in kept_bodies:
            safe(root, old).unlink(missing_ok=True)
    if change['action'] == 'delete':
        owned = [target for entry in [previous, *history] if isinstance(entry, dict) and entry.get('id') == item['id'] for target in recorded_files(entry)]
        project_prefix = '/' + directory.relative_to(root).as_posix() + '/'
        for target in dict.fromkeys(owned):
            if target in kept or not target.startswith(project_prefix):
                continue
            if '/.workbench-attachments/' not in target and item['id'] not in target and not target.startswith(project_prefix + 'submissions/') and not target.startswith(project_prefix + 'curated/') and not target.startswith(project_prefix + 'trajectories/'):
                continue
            safe(root, target).unlink(missing_ok=True)
        receipt_file = safe(root, '.workbench/admin/uploads.json')
        receipts = read_json(receipt_file, {}) if receipt_file.is_file() else {}
        if isinstance(receipts, dict):
            trimmed = {key: value for key, value in receipts.items() if not (isinstance(value, dict) and value.get('id') == item['id'])}
            if len(trimmed) != len(receipts):
                atom(receipt_file, trimmed, gid)
        release_unreferenced_files(root, directory, kept)
    return item if change['action'] == 'save' else None

def content_paths(entry):
    if not isinstance(entry, dict):
        return []
    found = [entry.get('path')] if isinstance(entry.get('path'), str) else []
    found += [attachment.get('path') for attachment in entry.get('attachments') or [] if isinstance(attachment, dict) and isinstance(attachment.get('path'), str)]
    return found

def retained_paths(items, history):
    return {target for entry in list(items) + [entry for entry in history if isinstance(entry, dict) and not entry.get('deletedAt')] for target in content_paths(entry)}

def release_unreferenced_files(root, directory, kept):
    # Session trajectories and member uploads live outside curated/. A deleted
    # record used to leave those files in place because nothing in the library named them.
    prefix = '/' + directory.relative_to(root).as_posix() + '/'
    removed = 0
    for name in ('submissions', 'trajectories', 'curated', '.workbench-attachments'):
        base = directory / name
        if not base.is_dir() or base.is_symlink():
            continue
        for dirpath, _dirnames, filenames in os.walk(base, topdown=False, followlinks=False):
            current = pathlib.Path(dirpath)
            if current.is_symlink():
                continue
            for filename in filenames:
                file = current / filename
                if file.is_symlink() or not file.is_file():
                    continue
                target = '/' + file.relative_to(root).as_posix()
                if not target.startswith(prefix) or target in kept:
                    continue
                file.unlink(missing_ok=True)
                removed += 1
            if current != base:
                try:
                    current.rmdir()
                except OSError:
                    pass
    return removed

def purge_history_content(root, directory, history_index, items, change, username, admin, gid):
    history = read_json(history_index, [])
    selected = next((entry for entry in history if entry.get('id') == change.get('id') and entry.get('revision') == change.get('revision') and (entry.get('supersededBy') or entry.get('deletedAt'))), None)
    if not selected:
        raise ValueError('历史成果已更新或删除，请刷新后再操作')
    if any(item.get('id') == selected.get('id') for item in items):
        raise ValueError('当前成果仍在团队库中，请从当前成果删除')
    if not admin and selected.get('author') != username:
        raise PermissionError('只能删除自己提交的历史成果，或由本组组管理员操作')
    next_history = [entry for entry in history if entry.get('id') != selected.get('id')]
    atom(history_index, next_history, gid)
    release_unreferenced_files(root, directory, retained_paths(items, next_history))
    return None

def save_brief_file(directory, project, brief, username, gid):
    body = '# ' + project['name'] + ' · 项目说明\n\n' + '由 ' + username + ' 更新于 ' + now() + '。\n\n'
    body += '\n'.join('## ' + label + '\n\n' + (brief[key] or '待补充。') + '\n' for key, label in BRIEF_FIELDS)
    # Immutable numbered snapshot is authoritative; compatibility Markdown is refreshed.
    history = directory / '.brief-versions'
    public_dir(history, gid)
    publish_bytes(history / (str(project['briefRevision']) + '.md'), body.encode(), gid)
    publish_bytes(directory / '项目说明.md', body.encode(), gid)

def owned_read(file, uid, maximum):
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as handle:
        info = os.fstat(handle.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != uid or info.st_nlink != 1 or info.st_size > maximum:
            raise PermissionError('请求或上传文件身份不符')
        data = handle.read(maximum + 1)
        if len(data) > maximum:
            raise ValueError('请求过大')
        return data

@contextlib.contextmanager
def storage_lock(root):
    import fcntl
    lockdir = pathlib.Path('/run/team-agent-admin')
    lockdir.mkdir(mode=0o700, exist_ok=True)
    info = lockdir.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077:
        raise PermissionError('文件操作锁目录必须由 root 独占')
    with (lockdir / hashlib.sha256(str(root).encode()).hexdigest()).open('a') as lock:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        yield


def receipt_scope(request, value):
    op = request.get('op')
    command = request.get('command')
    read = op in ('content_capabilities', 'content_history', 'content_task_links', 'account_read',
                  'assignment_list', 'assignment_members', 'directions_list', 'password_status',
                  'account_file_download', 'assignment_file_download', 'question_file_download')
    read = read or op == 'question' and (command is None or command == 'members')
    read = read or op == 'team_group' and isinstance(command, dict) and command.get('action') in ('list', 'details', 'directory')
    read = read or op == 'result_directories' and (command is None or isinstance(command, dict) and command.get('action') == 'list')
    project_id = request.get('projectId')
    scope = dict(kind='read' if read else 'write', op=op if isinstance(op, str) else None,
                 projectId=project_id if isinstance(project_id, str) else None)
    if op in ('question', 'question_file_upload', 'question_file_download'):
        question_id = request.get('questionId') or (command.get('id') if isinstance(command, dict) else None)
        if isinstance(question_id, str):
            scope['questionId'] = question_id
        if isinstance(value, dict) and isinstance(value.get('items'), list):
            scope['questionIds'] = [item['id'] for item in value['items'] if not item.get('expiredAt')]
        if isinstance(value, list) and value and all(isinstance(item, dict) and 'activityRevision' in item for item in value):
            scope['questionIds'] = [item['id'] for item in value if not item.get('expiredAt')]
    return scope


def cleanup_transfers(root, state, moment, expired, purged_projects):
    seconds = moment.timestamp()
    uids = {user.get('systemUsername', name): user.get('uid') for name, user in state['users'].items()}
    for kind in ('inbox', 'outbox'):
        base = safe(root, '.workbench/' + kind)
        if not base.is_dir():
            continue
        for account in base.iterdir():
            if account.is_symlink() or not account.is_dir():
                continue
            for file in account.iterdir():
                if file.is_symlink() or not file.is_file():
                    continue
                age = seconds - file.stat().st_mtime
                if kind == 'inbox':
                    match = re.fullmatch(r'([a-f0-9-]{36})\.(upload|partial)', file.name)
                    if match and age >= 7 * 86400 and not (account / (match[1] + '.request.json')).exists():
                        file.unlink(missing_ok=True)
                elif re.fullmatch(r'[a-f0-9]{64}-[a-f0-9]{32}\.file', file.name):
                    if age >= 86400:
                        file.unlink(missing_ok=True)
                elif re.fullmatch(r'[a-f0-9-]{36}\.json', file.name):
                    try:
                        receipt = read_json(file)
                        if not isinstance(receipt, dict):
                            continue
                    except (FileNotFoundError, json.JSONDecodeError):
                        continue
                    scope = receipt.get('scope') or {}
                    project = scope.get('projectId')
                    ids = scope.get('questionIds') or ([scope['questionId']] if scope.get('questionId') else [])
                    result = receipt.get('value')
                    legacy = [result] if isinstance(result, dict) else result if isinstance(result, list) else []
                    legacy_questions = [item for item in legacy if isinstance(item, dict) and 'activityRevision' in item and 'projectId' in item and not item.get('expiredAt')]
                    legacy_read = isinstance(result, list) and bool(legacy_questions) and len(legacy_questions) == len(result)
                    obsolete = project in purged_projects or any((project, qid) in expired for qid in ids) or any(
                        (item['projectId'], item.get('id')) in expired or item['projectId'] in purged_projects for item in legacy_questions
                    )
                    if (scope.get('kind') == 'read' or legacy_read) and (obsolete or age >= 3600):
                        if isinstance(result, dict):
                            download = result.get('downloadId')
                            sha = result.get('sha256')
                            if isinstance(download, str) and isinstance(sha, str) and re.fullmatch(r'[a-f0-9]{32}', download) and re.fullmatch(r'[a-f0-9]{64}', sha):
                                (account / (sha + '-' + download + '.file')).unlink(missing_ok=True)
                        file.unlink(missing_ok=True)
                    elif obsolete or scope.get('kind') == 'write' and age >= 7 * 86400:
                        # A compact receipt prevents a late replay from creating another record.
                        if 'value' in receipt:
                            atom(file, {'ok': False, 'error': '原操作回执已过期，请刷新核对最新状态', 'requestHash': receipt.get('requestHash')})
                            uid = uids.get(account.name)
                            if type(uid) is int:
                                acl_apply(['-m', 'u:' + str(uid) + ':r--', str(file)])


def referenced_ids(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, list):
        for item in value:
            yield from referenced_ids(item)
    elif isinstance(value, dict):
        for item in value.values():
            yield from referenced_ids(item)


def cleanup_project_copies(root, state, moment, policy):
    account_files = safe(root, '.workbench/admin/accounts')
    accounts = {file.stem: read_json(file) for file in account_files.glob('*.json') if file.is_file() and not file.is_symlink()}
    account_refs = {item for account in accounts.values() for item in referenced_ids(account.get('records', {}))
                    if re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', item)}
    orphan_file = safe(root, '.workbench/admin/retention-orphans.json')
    previous = read_json(orphan_file, {})
    unreferenced = {}

    def remove_orphan(file):
        key = file.relative_to(root).as_posix()
        modified = file.stat().st_mtime_ns
        observed = previous.get(key, {})
        first = retention_time(observed.get('at')) if observed.get('modified') == modified else None
        if first and moment >= first + datetime.timedelta(days=7):
            file.unlink(missing_ok=True)
        else:
            unreferenced[key] = {'at': first.isoformat() if first else moment.isoformat(), 'modified': modified}

    next_days = policy.get('automaticSnapshotDays', 30)
    keep_count = policy.get('automaticSnapshotVersions', 3)
    history_days = policy.get('historyDays')
    uploads_file = safe(root, '.workbench/admin/uploads.json')
    removed_ids = set()
    for group in state['groups'].values():
        if not group.get('workspace') or group.get('deletedAt') or group.get('provisioning'):
            continue
        workspace = safe(root, group['workspace'])
        if not workspace.is_dir():
            continue
        for project in workspace.iterdir():
            if project.is_symlink() or not project.is_dir():
                continue
            descriptor = project / '.workbench-project.json'
            if not descriptor.is_file() or descriptor.is_symlink():
                continue
            project_id = read_json(descriptor).get('id')
            if not isinstance(project_id, str) or not re.fullmatch(r'project_[a-f0-9]{32}', project_id):
                continue
            index = safe(project, '.workbench-content.json')
            history_index = safe(project, '.workbench-content-history.json')
            current, history = read_json(index, []), read_json(history_index, [])
            tasks = read_json(safe(root, '.workbench/admin/assignments/' + project_id + '.json'), [])
            protected = account_refs | set(referenced_ids(tasks))
            for entry in current + history:
                # IDs referring to other records protect evidence and derived sources.
                protected.update(referenced_ids({key: entry[key] for key in ('derivedFrom', 'replaces', 'sources', 'provenance', 'submission') if key in entry}))
            snapshots = {}
            prefix = '/' + project.relative_to(root).as_posix() + '/trajectories/'
            for entry in current:
                if entry.get('automaticSnapshot') is not True or entry.get('state') != 'submitted' or not entry.get('path', '').startswith(prefix):
                    continue
                key = (entry.get('author'), entry.get('sourceSessionId'), entry.get('kind'), entry.get('title') if entry.get('kind') == 'file' else None)
                snapshots.setdefault(key, []).append(entry)
            retiring = []
            if type(next_days) is int and next_days > 0 and type(keep_count) is int and keep_count > 0:
                for versions in snapshots.values():
                    versions.sort(key=lambda entry: retention_time(entry.get('createdAt')) or moment, reverse=True)
                    for offset, entry in enumerate(versions):
                        created = retention_time(entry.get('createdAt'))
                        if entry.get('id') not in protected and created and (offset >= keep_count or moment >= created + datetime.timedelta(days=next_days)):
                            retiring.append(entry)
            older = []
            if type(history_days) is int and history_days > 0:
                for entry in history:
                    superseded = retention_time(entry.get('supersededAt') or entry.get('deletedAt'))
                    if entry.get('id') not in protected and superseded and moment >= superseded + datetime.timedelta(days=history_days):
                        older.append(entry)
            if retiring or older:
                current = [entry for entry in current if entry not in retiring]
                history = [entry for entry in history if entry not in older]
                temporary_index = safe(project, '.workbench-snapshot-retirement.json')
                pending = read_json(temporary_index, [])
                pending += [entry['path'] for entry in retiring + older if isinstance(entry.get('path'), str)]
                atom(temporary_index, list(dict.fromkeys(pending)))
                if retiring:
                    removed_ids.update(entry['id'] for entry in retiring)
                    atom(index, current, group['gid'])
                if older:
                    atom(history_index, history, group['gid'])
            retained = retained_paths(current, history)
            temporary_index = safe(project, '.workbench-snapshot-retirement.json')
            for target in read_json(temporary_index, []):
                if target not in retained and target.startswith('/' + project.relative_to(root).as_posix() + '/'):
                    safe(root, target).unlink(missing_ok=True)
            temporary_index.unlink(missing_ok=True)
            for record in question_records(root, project_id):
                if not record.get('expiredAt'):
                    for file in question_attached_files(record):
                        if file.get('storage') != 'question':
                            retained.add('/' + project.relative_to(root).as_posix() + '/.workbench-attachments/' + file['owner'] + '/' + file['sha256'])
            attachments = safe(project, '.workbench-attachments')
            for owner in attachments.iterdir() if attachments.is_dir() else []:
                if owner.is_symlink() or not owner.is_dir():
                    continue
                for file in owner.iterdir():
                    if file.is_file() and not file.is_symlink() and re.fullmatch(r'[a-f0-9]{64}', file.name) and '/' + file.relative_to(root).as_posix() not in retained:
                        remove_orphan(file)

    if removed_ids:
        uploads = read_json(uploads_file, {})
        remaining = {key: value for key, value in uploads.items() if value.get('id') not in removed_ids}
        if uploads != remaining:
            atom(uploads_file, remaining)
    blobs = safe(root, '.workbench/admin/account-files')
    for owner in blobs.iterdir() if blobs.is_dir() else []:
        if owner.is_symlink() or not owner.is_dir() or not re.fullmatch(r'[a-f0-9]{64}', owner.name):
            continue
        referenced = set(referenced_ids(accounts.get(owner.name, {}).get('records', {})))
        for file in owner.iterdir():
            if file.is_file() and not file.is_symlink() and re.fullmatch(r'[a-f0-9]{64}', file.name) and file.name not in referenced:
                remove_orphan(file)
    if unreferenced != previous:
        atom(orphan_file, unreferenced)


def run_retention(root, state, stamp, defer_files=False):
    moment = retention_time(stamp)
    if not moment:
        raise ValueError('清理时间无效')
    start_file = safe(root, '.workbench/admin/retention-start.json')
    if not start_file.exists():
        atom(start_file, {'startedAt': stamp})
    started = read_json(start_file)['startedAt']
    purged_projects = set()
    failures = []
    for group in state['groups'].values():
        if not group.get('deletedAt'):
            continue
        if not group.get('purgedAt'):
            due = retention_time(tg_recycle_deadline(root, group))
            if group.get('purgeStartedAt') or due and moment >= due:
                try:
                    revision = tg_describe(root, state, group)['revision']
                    tg_handle(root, state, None, {'action': 'purge', 'group': group['name'], 'revision': revision}, system=True, defer_files=defer_files)
                except (OSError, ValueError) as error:
                    failures.append(error)
        if group.get('purgedAt'):
            purged_projects.update(group.get('purgeProjects', []))

    expired = set()
    base = safe(root, '.workbench/admin/questions')
    if base.is_dir():
        project_ids = {item.stem if item.suffix == '.json' else item.name for item in base.iterdir()
                       if not item.is_symlink() and (item.is_dir() or item.is_file() and item.suffix == '.json')}
        for project_id in sorted(project_ids):
            if not re.fullmatch(r'project_[a-f0-9]{32}', project_id):
                continue
            question_root = question_directory(root, project_id)
            for record in question_records(root, project_id):
                current = advance_question(root, record, stamp, started)
                if current.get('expiredAt'):
                    expired.add((project_id, current['id']))
                    directory = question_directory(root, project_id, current['id'])
                    tg_remove_tree(root, directory, defer_files)
            for folder in question_root.iterdir() if question_root.is_dir() else []:
                if folder.is_symlink() or not folder.is_dir() or not re.fullmatch(r'[a-f0-9-]{36}', folder.name):
                    continue
                record = read_json(folder / 'record.json', {})
                used = {(file['owner'], file['sha256']) for file in question_attached_files(record)} if record else set()
                files = folder / 'files'
                for owner in files.iterdir() if files.is_dir() and not files.is_symlink() else []:
                    if owner.is_symlink() or not owner.is_dir():
                        continue
                    for item in owner.iterdir():
                        if (owner.name, item.name) not in used and item.is_file() and not item.is_symlink() and moment.timestamp() - item.stat().st_mtime >= 7 * 86400:
                            item.unlink(missing_ok=True)
                    if not any(owner.iterdir()):
                        owner.rmdir()
                if files.is_dir() and not files.is_symlink() and not any(files.iterdir()):
                    files.rmdir()
                if not any(folder.iterdir()):
                    folder.rmdir()

    stages = safe(root, '.workbench/admin/assignment-stage')
    if stages.is_dir():
        for base_dir, _, filenames in os.walk(stages, followlinks=False):
            for name in filenames:
                file = pathlib.Path(base_dir) / name
                if file.is_symlink() or not file.is_file() or not re.fullmatch(r'(?:[a-f0-9-]{36}|[a-f0-9]{64})(?:\.json)?', name):
                    continue
                if moment.timestamp() - file.stat().st_mtime >= 7 * 86400:
                    file.unlink(missing_ok=True)
    cleanup_transfers(root, state, moment, expired, purged_projects)
    policy = read_json(safe(root, '.workbench/admin/retention-policy.json'), {})
    cleanup_project_copies(root, state, moment, policy)
    if failures:
        raise failures[0]


def drain_retention_trash(root, limit=16):
    pending = safe(root, '.workbench/admin/retention-trash')
    if not pending.is_dir():
        return
    errors = []
    for item in list(pending.iterdir())[:limit]:
        if item.is_dir() and not item.is_symlink() and re.fullmatch(r'[a-f0-9]{32}', item.name):
            try:
                shutil.rmtree(item)
            except OSError as error:
                errors.append(str(error))
    if errors:
        raise OSError('; '.join(errors))


def retention_preview(root, state, stamp):
    start = read_json(safe(root, '.workbench/admin/retention-start.json'), {'startedAt': stamp})['startedAt']
    now_time, start_time = retention_time(stamp), retention_time(start)
    if not now_time or not start_time:
        raise ValueError('清理时间无效')
    recycled = []
    for group in state['groups'].values():
        if group.get('deletedAt') and not group.get('purgedAt'):
            entry = tg_describe(root, state, group)
            deadline = entry['purgeAt'] or retention_deadline(max(retention_time(group['deletedAt']), start_time).isoformat())
            recycled.append(dict(id=entry['id'], label=entry['label'], path=group['recyclePath'], bytes=entry['bytes'], purgeAt=deadline))
    questions = []
    base = safe(root, '.workbench/admin/questions')
    projects = {item.stem if item.suffix == '.json' else item.name for item in base.iterdir()
                if not item.is_symlink()} if base.is_dir() else set()
    for project in sorted(projects):
        if not re.fullmatch(r'project_[a-f0-9]{32}', project):
            continue
        for record in question_records(root, project, migrate=False):
            if record.get('expiredAt'):
                continue
            folder = question_directory(root, project, record['id'])
            size = sum(item.stat().st_size for item in folder.rglob('*') if item.is_file() and not item.is_symlink()) if folder.exists() else len(json.dumps(record, ensure_ascii=False).encode())
            close_at = record.get('closedAt') or retention_deadline(question_progress(record))
            if not close_at:
                continue
            grace = max(retention_time(close_at), start_time if record.get('closedAt') else now_time)
            questions.append(dict(id=record['id'], projectId=project, path=folder.relative_to(root).as_posix(),
                                  bytes=size, closeAt=close_at, purgeAt=record.get('purgeAt') or retention_deadline(grace.isoformat())))
    return dict(checkedAt=stamp, recycledProjects=recycled, questions=questions)


def tick(root):
    import pwd
    state_file = safe(root, '.workbench/admin/state.json')
    state = read_json(state_file)
    for username, user in state['users'].items():
        login = user.get('systemUsername', username)
        inbox = safe(root, '.workbench/inbox/' + login)
        outbox = safe(root, '.workbench/outbox/' + login)
        if not inbox.is_dir() or not outbox.is_dir():
            continue
        for request_file in list(inbox.glob('*.request.json'))[:25]:
            identifier = request_file.name[:-13]
            if not re.fullmatch(r'[a-f0-9-]{36}', identifier):
                continue
            # Serialize with administrator changes; permissions are read again under the lock.
            with storage_lock(root):
                receipt = outbox / (identifier + '.json')
                staging = None
                request = None
                try:
                    state = read_json(state_file)
                    user = member(state, username)
                    account = pwd.getpwnam(login)
                    if account.pw_uid != user['uid'] or account.pw_gecos != user['marker']:
                        raise PermissionError('系统账号身份已改变')
                    gids = set(os.getgrouplist(login, account.pw_gid))
                    user['groups'] = [g for g in user.get('groups', []) if state['groups'].get(g, {}).get('gid') in gids]
                    user['contentAdminGroups'] = [g for g in user.get('contentAdminGroups', []) if g in user['groups'] and state['groups'][g].get('adminGid') in gids]
                    raw = owned_read(request_file, user['uid'], 3 * 1024 * 1024)
                    request_hash = hashlib.sha256(raw).hexdigest()
                    if receipt.exists():
                        old = read_json(receipt)
                        if old.get('requestHash') != request_hash:
                            raise ValueError('请求 ID 已使用，不允许更换请求内容')
                        continue
                    request = json.loads(raw)
                    if request.get('op') in ('publish', 'publish_attachment', 'account_file_upload', 'assignment_file_upload', 'question_file_upload') or request.get('replacement'):
                        filename = request.get('staging')
                        if not isinstance(filename, str) or not re.fullmatch(r'[a-f0-9-]{36}\.upload', filename):
                            raise ValueError('上传暂存路径无效')
                        source = safe(inbox, filename)
                        fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
                        staging = safe(root, '.workbench/admin/' + str(uuid.uuid4()) + '.upload')
                        with os.fdopen(fd, 'rb') as stream, staging.open('xb') as output:
                            info = os.fstat(stream.fileno())
                            if not stat.S_ISREG(info.st_mode) or info.st_uid != user['uid'] or info.st_nlink != 1 or info.st_size > MAX_FILE:
                                raise PermissionError('上传文件身份不符或超过 2 GB')
                            count = 0
                            while chunk := stream.read(1024 * 1024):
                                count += len(chunk)
                                if count > MAX_FILE:
                                    raise ValueError('上传过大')
                                output.write(chunk)
                    value = handle(root, state, username, request, staging)
                    atom(receipt, {'ok': True, 'value': value, 'requestHash': request_hash, 'scope': receipt_scope(request, value)})
                except Exception as error:
                    if not receipt.exists():
                        atom(receipt, {'ok': False, 'error': str(error), **({'scope': receipt_scope(request, None)} if isinstance(request, dict) else {})})
                finally:
                    if receipt.exists():
                        os.chown(receipt, 0, 0)
                        os.chmod(receipt, 0o600)
                        acl_apply(['-m', 'u:' + str(user.get('uid', 0)) + ':r--', str(receipt)])
                    request_file.unlink(missing_ok=True)
                    if staging:
                        staging.unlink(missing_ok=True)

if __name__ == '__main__':
    from concurrent.futures import ThreadPoolExecutor

    if sys.platform != 'linux' or os.geteuid() != 0:
        raise PermissionError('文件操作器必须由 Linux root 运行')
    root = pathlib.Path(sys.argv[1]).resolve(strict=True)
    if sys.argv[2:] == ['--retention-preview']:
        print(json.dumps(retention_preview(root, read_json(safe(root, '.workbench/admin/state.json')), now()), ensure_ascii=False))
        sys.exit(0)
    if sys.argv[2:]:
        raise ValueError('不支持的文件操作器启动参数')
    # Verify the state is readable before acknowledging startup. The administrator
    # holds the storage lock during replacement, so acknowledge before entering tick.
    state = read_json(safe(root, '.workbench/admin/state.json'))
    if not isinstance(state.get('users'), dict) or not isinstance(state.get('groups'), dict):
        raise ValueError('文件服务无法读取有效的团队状态')
    atom(safe(root, '.workbench/admin/storage-worker-ready.json'),
         {'pid': os.getpid(), 'sha256': digest(pathlib.Path(__file__))})
    next_retention = 0.0
    deletion = ThreadPoolExecutor(max_workers=1)
    deletions = None
    while True:
        try:
            tick(root)
            if time.monotonic() >= next_retention:
                next_retention = time.monotonic() + 300
                try:
                    with storage_lock(root):
                        run_retention(root, read_json(safe(root, '.workbench/admin/state.json')), now(), defer_files=True)
                finally:
                    if deletions and deletions.done():
                        finished_deletions, deletions = deletions, None
                        finished_deletions.result()
                    if deletions is None:
                        deletions = deletion.submit(drain_retention_trash, root)
        except Exception as error:
            print(str(error), file=sys.stderr, flush=True)
        time.sleep(0.5)
