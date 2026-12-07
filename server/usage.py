"""Daily counters from authenticated members and administrator-only summaries."""
import contextlib
import datetime
import hashlib
import json
import os
import re


def usage_member_key(username, user):
    identity = json.dumps([username, user.get('uid'), user.get('marker')])
    return hashlib.sha256(identity.encode()).hexdigest()


def usage_database(root):
    return root / '.workbench' / 'admin' / 'usage.sqlite3'


def usage_rows(report):
    if not isinstance(report, dict) or set(report) != {'deviceId', 'days'}:
        raise ValueError('使用统计报表格式无效')
    device, days = report['deviceId'], report['days']
    if not isinstance(device, str) or not re.fullmatch(r'[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}', device):
        raise ValueError('使用统计设备编号无效')
    if not isinstance(days, list) or not 1 <= len(days) <= 60:
        raise ValueError('使用统计日期数量无效')
    rows = {}
    for row in days:
        if not isinstance(row, dict) or set(row) != {'day', 'tasks', 'steers'}:
            raise ValueError('使用统计记录格式无效')
        day, tasks, steers = row['day'], row['tasks'], row['steers']
        if not isinstance(day, str) or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', day) or day in rows:
            raise ValueError('使用统计日期无效或重复')
        datetime.date.fromisoformat(day)
        if any(type(value) is not int or not 0 <= value <= 2_147_483_647 for value in (tasks, steers)):
            raise ValueError('使用统计计数无效')
        rows[day] = (tasks, steers)
    return device, rows


def usage_submit(root, username, user, report):
    import sqlite3

    device, rows = usage_rows(report)
    member = usage_member_key(username, user)
    file = usage_database(root)
    with contextlib.closing(sqlite3.connect(file)) as db, db:
        os.chmod(file, 0o600)
        db.execute('''CREATE TABLE IF NOT EXISTS usage_day (
            member TEXT, device TEXT, day TEXT, tasks INTEGER, steers INTEGER,
            PRIMARY KEY (member, device, day)
        )''')
        db.execute('CREATE INDEX IF NOT EXISTS usage_day_date ON usage_day (day)')
        db.executemany('''INSERT INTO usage_day VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(member, device, day) DO UPDATE SET tasks = excluded.tasks, steers = excluded.steers
            WHERE excluded.tasks + excluded.steers > usage_day.tasks + usage_day.steers
              AND excluded.tasks >= usage_day.tasks AND excluded.steers >= usage_day.steers''',
            [(member, device, day, tasks, steers) for day, (tasks, steers) in rows.items()])
    return True


def usage_summary(root, state, period, today=None):
    import sqlite3

    if period not in ('today', 'week', 'last30'):
        raise ValueError('使用统计时间范围无效')
    today = today or datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).date()
    week = today - datetime.timedelta(days=today.weekday())
    start = today if period == 'today' else week if period == 'week' else today - datetime.timedelta(days=29)
    day, week_start, first = today.isoformat(), week.isoformat(), start.isoformat()
    file = usage_database(root)
    counts = {}
    if file.is_file():
        with contextlib.closing(sqlite3.connect(file.as_uri() + '?mode=ro', uri=True)) as db:
            rows = db.execute('''SELECT member,
                SUM(CASE WHEN day >= ? THEN tasks ELSE 0 END),
                SUM(CASE WHEN day >= ? THEN steers ELSE 0 END),
                MAX(CASE WHEN day = ? AND tasks + steers > 0 THEN 1 ELSE 0 END),
                MAX(CASE WHEN day >= ? AND tasks + steers > 0 THEN 1 ELSE 0 END)
                FROM usage_day WHERE day BETWEEN ? AND ? GROUP BY member''',
                (first, first, day, week_start, min(first, week_start), day))
            counts = {member: values for member, *values in rows}
    members = []
    daily_active = weekly_active = 0
    for username, user in state.get('users', {}).items():
        if user.get('provisioning'):
            continue
        tasks, steers, daily, weekly = counts.get(usage_member_key(username, user), (0, 0, 0, 0))
        members.append(dict(username=username, name=user.get('name') or username, tasks=tasks, steers=steers))
        daily_active += daily
        weekly_active += weekly
    return {'today': day, 'from': first, 'dailyActive': daily_active, 'weeklyActive': weekly_active,
            'totalTasks': sum(row['tasks'] for row in members), 'members': members}
