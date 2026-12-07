"""Regression coverage for the SSH storage upgrade job and its durable receipt."""
import base64
import contextlib
import importlib.util
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


SERVER = pathlib.Path(__file__).resolve().parents[1] / 'server'
spec = importlib.util.spec_from_file_location('admin_storage_upgrade', SERVER / 'admin.py')
admin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(admin)


class StorageUpgradeTests(unittest.TestCase):
    FIRST = 'f3aca114-83a8-4bfd-b2b1-119a4f69ae61'
    SECOND = 'c313aa1e-ad67-460c-800f-d10817c256b1'
    REMOTE_ROOT = '/srv/teamspace'

    def setUp(self):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        self.root = pathlib.Path(stack.enter_context(tempfile.TemporaryDirectory()))
        self.state_file = self.root / '.workbench/admin/state.json'
        self.state_file.parent.mkdir(parents=True)
        self.state = {'teamId': 'test', 'initialized': True, 'storageVersion': 1, 'sftpConfigured': True,
                      'users': {'alice': {'uid': 1001}}, 'groups': {'wb_test_project': {'workspace': '/projects/project'}}}
        admin.atomic_json(self.state_file, self.state)
        stack.enter_context(patch.object(admin.sys, 'platform', 'linux'))
        stack.enter_context(patch.object(admin.os, 'geteuid', return_value=0, create=True))
        stack.enter_context(patch.object(admin, 'root_directory', return_value=self.root))
        self.state_lock = stack.enter_context(patch.object(admin, 'state_lock', return_value=contextlib.nullcontext()))
        stack.enter_context(patch.object(admin, 'member_access_ready', return_value=True))
        self.lock_held = False
        self.lock = tempfile.TemporaryFile()
        stack.callback(self.lock.close)
        stack.enter_context(patch.object(admin, 'upgrade_job_lock', side_effect=self.upgrade_job_lock))
        self.launch = stack.enter_context(patch.object(admin, 'launch_storage_upgrade', side_effect=self.launch_upgrade))

    def upgrade_job_lock(self, root):
        self.assertEqual(root, self.root)
        return contextlib.nullcontext(None if self.lock_held else self.lock)

    def launch_upgrade(self, request, lock_fd):
        self.assertEqual(lock_fd, self.lock.fileno())
        self.lock_held = True

    def request(self, op, **parameters):
        return admin.main({'op': op, 'root': self.REMOTE_ROOT, 'expectedTeamId': 'test', **parameters})['upgrade']

    def worker_request(self):
        request = self.launch.call_args.args[0]
        self.assertEqual(request['root'], str(self.root))
        # The request carries a Linux path on the server. This fixture uses a local temporary directory.
        return {**request, 'root': self.REMOTE_ROOT}

    def start(self, upgrade_id):
        return self.request('storage_upgrade', upgradeId=upgrade_id)

    def status(self, **parameters):
        return self.request('storage_upgrade_status', **parameters)

    def test_start_acknowledges_job_without_waiting_and_reuses_active_receipt(self):
        with patch.object(admin, 'install_content_worker') as install:
            self.assertIsNone(self.status())
            receipt = self.start(self.FIRST)
            self.assertEqual((receipt['id'], receipt['status']), (self.FIRST, 'queued'))
            self.assertEqual(self.status(), receipt)
            self.assertEqual(self.start(self.FIRST), receipt)
            self.assertEqual(self.start(self.SECOND), receipt)
            self.assertIsNone(self.status(upgradeId=self.SECOND))
            install.assert_not_called()
        self.launch.assert_called_once()
        self.state_lock.assert_not_called()
        self.assertEqual(admin.load(self.root), self.state)

    def test_reconnect_reads_committed_state_while_upgrade_owns_write_lock(self):
        self.start(self.FIRST)
        request = {'op': 'status', 'root': self.REMOTE_ROOT, 'expectedTeamId': 'test', 'duringStorageUpgrade': True}
        with patch.object(admin, 'execute', return_value={'refreshed': True}) as execute:
            snapshot = admin.main(request)
            self.assertEqual(snapshot, admin.member_public_state(self.state))
            execute.assert_not_called()
            self.state_lock.assert_not_called()

            self.lock_held = False
            self.assertEqual(admin.main(request), {'refreshed': True})
            execute.assert_called_once_with(request)
            self.state_lock.assert_called_once_with(request)

    def test_worker_publishes_progress_and_persists_result_without_reconnect(self):
        self.start(self.FIRST)
        worker_request = self.worker_request()

        def install(root, state, *, reconnect, progress):
            self.assertEqual(root, self.root)
            self.assertFalse(reconnect)
            progress('activating')
            receipt = self.status(upgradeId=self.FIRST)
            self.assertEqual((receipt['status'], receipt['phase']), ('running', 'activating'))
            self.state_lock.assert_called_once_with(worker_request)
            state['storageWorkerHash'] = 'a' * 64

        with patch.object(admin, 'install_content_worker', side_effect=install) as install_worker:
            admin.run_storage_upgrade(worker_request)
            install_worker.assert_called_once()
        self.lock_held = False
        self.assertEqual(self.status()['status'], 'done')
        self.assertEqual(self.status()['targetHash'], 'a' * 64)
        self.assertEqual(admin.load(self.root), {**self.state, 'storageWorkerHash': 'a' * 64})
        self.assertEqual(self.start(self.FIRST), self.status())
        self.launch.assert_called_once()

    def test_lost_worker_leaves_interrupted_receipt_and_allows_fresh_attempt(self):
        self.start(self.FIRST)
        self.lock_held = False
        receipt = self.status(upgradeId=self.FIRST)
        self.assertEqual(receipt['status'], 'interrupted')
        self.assertTrue(receipt['error'])
        self.assertEqual(self.start(self.FIRST), receipt)
        self.launch.assert_called_once()
        self.assertEqual(self.start(self.SECOND)['status'], 'queued')
        self.assertEqual(self.status()['id'], self.SECOND)
        self.assertEqual(self.status(upgradeId=self.FIRST), receipt)
        self.assertEqual(self.launch.call_count, 2)

    def test_worker_failure_remains_queryable_after_exit(self):
        self.start(self.FIRST)
        with patch.object(admin, 'install_content_worker', side_effect=RuntimeError('activation failed')):
            admin.run_storage_upgrade(self.worker_request())
        self.lock_held = False
        receipt = self.status(upgradeId=self.FIRST)
        self.assertEqual((receipt['status'], receipt['error']), ('failed', 'activation failed'))
        self.assertEqual(self.status(), receipt)
        self.assertEqual(admin.load(self.root), self.state)

    def test_launch_failure_is_persisted(self):
        self.launch.side_effect = OSError('launch failed')
        receipt = self.start(self.FIRST)
        self.assertEqual((receipt['status'], receipt['error']), ('failed', 'launch failed'))
        self.assertEqual(self.status(upgradeId=self.FIRST), receipt)
        self.state_lock.assert_not_called()

    def test_explicit_upgrade_ids_cannot_address_the_latest_pointer_or_escape(self):
        self.start(self.FIRST)
        for invalid_id in ('latest', '../state', '', 42):
            for op in ('storage_upgrade', 'storage_upgrade_status'):
                with self.subTest(upgrade_id=invalid_id, op=op), self.assertRaises(ValueError):
                    self.request(op, upgradeId=invalid_id)
        self.assertEqual(self.status()['id'], self.FIRST)
        self.assertEqual(admin.load(self.root), self.state)
        self.launch.assert_called_once()

    def test_stale_team_identity_cannot_start_or_read_upgrade(self):
        for op in ('storage_upgrade', 'storage_upgrade_status'):
            with self.subTest(op=op), self.assertRaisesRegex(ValueError, 'MEMBER_TEAM'):
                self.request(op, expectedTeamId='old-team', upgradeId=self.FIRST)
        self.launch.assert_not_called()
        self.assertIsNone(self.status())


class StorageUpgradeTransportTests(unittest.TestCase):
    def test_detached_bootstrap_has_private_input_and_runs_the_bundled_entry_point(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            parent = root / '.workbench/admin'
            parent.mkdir(parents=True)
            upgrade_id = StorageUpgradeTests.FIRST
            state = {'teamId': 'test', 'storageVersion': 1}
            admin.atomic_json(parent / 'state.json', state)
            receipt_file = admin.upgrade_receipt(root, upgrade_id)
            receipt_file.parent.mkdir()
            admin.atomic_json(receipt_file, {'id': upgrade_id, 'teamId': 'test', 'status': 'queued', 'phase': 'waiting'})
            program = (SERVER / 'admin.py').read_text(encoding='utf-8')
            marker = "if __name__ == '__main__' and sys.argv[1:] == ['--storage-upgrade-job']:"
            self.assertEqual(program.count(marker), 1)
            # Preserve the production entry point and replace only privileged host operations.
            program = program.replace(marker, f'''root_directory = lambda request: pathlib.Path({str(root)!r})
state_lock = lambda request: contextlib.nullcontext()
member_access_ready = lambda root, state: True
def install_content_worker(root, state, *, reconnect, progress):
    assert not reconnect
    progress('activating')
    state['storageWorkerHash'] = 'a' * 64

{marker}''')
            source = '\n'.join([(SERVER / filename).read_text(encoding='utf-8')
                                for filename in ('acl_support.py', 'group_ops.py', 'usage.py')] + [program]).encode('utf-8')
            request = {'op': 'storage_upgrade', 'root': '/srv/teamspace', 'expectedTeamId': 'test',
                       'upgradeId': upgrade_id, 'actor': 'operator'}
            captured = {}

            def capture(command, **kwargs):
                self.assertEqual(kwargs['stdout'], subprocess.DEVNULL)
                self.assertEqual(kwargs['stderr'], subprocess.DEVNULL)
                self.assertTrue(kwargs['start_new_session'])
                self.assertEqual(kwargs['pass_fds'], (23,))
                captured.update(command=command, payload=kwargs['stdin'].read())

            with patch.dict(vars(admin), {'WORKBENCH_ADMIN_SOURCE': source}), patch.object(admin.subprocess, 'Popen', side_effect=capture) as launch:
                admin.launch_storage_upgrade(request, 23)
                launch.assert_called_once()
            self.assertEqual(base64.b64decode(captured['payload'].splitlines()[0]), source)
            self.assertEqual(json.loads(captured['payload'].splitlines()[1]), request)
            result = subprocess.run(captured['command'], input=captured['payload'], capture_output=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr.decode(errors='replace'))
            self.assertEqual(result.stdout, b'')
            self.assertEqual(json.loads(receipt_file.read_text(encoding='utf-8'))['status'], 'done')
            self.assertEqual(admin.load(root)['storageWorkerHash'], 'a' * 64)
