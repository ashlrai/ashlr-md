"""Exercise original ZIP transport against the real provenance verifier."""
import copy
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import unittest
from unittest.mock import patch
from urllib.error import HTTPError


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(file))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


prepare = load('prepare_assembly', 'prepare-release-assembly.py')
fixture = load('assembly_fixture', 'test-release-provenance.py')


class HostedAssemblyTests(unittest.TestCase):
    def setUp(self):
        self.fixture = fixture.ProvenanceTests()
        self.fixture.setUp()
        self.root = Path(self.fixture.tmp.name).resolve()
        self.directory = self.root / 'md-original-zips'
        self.env = {'GITHUB_EVENT_NAME': 'workflow_dispatch', 'GITHUB_REF': 'refs/heads/main',
                    'GITHUB_REPOSITORY': 'ashlrai/ashlr-md', 'GITHUB_REPOSITORY_ID': str(fixture.RID),
                    'GITHUB_SHA': fixture.OTHER, 'RUNNER_TEMP': str(self.root)}
        self.downloads = []

    def tearDown(self):
        self.fixture.tearDown()

    def download(self, artifact, destination):
        self.downloads.append(artifact['id'])
        shutil.copyfile(self.fixture.zips[artifact['name']], destination)

    def run_prepare(self, **kwargs):
        return prepare.prepare('v0.4.0', fixture.SHA, fixture.RUN, 1,
                               env=self.env, api=self.fixture.api, download=kwargs.get('download', self.download))

    def test_main_dispatch_release_keeps_the_peeled_tag(self):
        self.fixture.use_dispatch_release()
        evidence = self.run_prepare()
        self.assertEqual(evidence['sha'], fixture.SHA)
        self.assertEqual(evidence['release_run'], fixture.RUN)
        self.assertEqual(len(self.downloads), 5)
        self.assertIn(900, self.downloads)

    def test_push_release_with_binding_artifact_does_not_download_it(self):
        path = f'{fixture.REPO}/actions/runs/{fixture.RUN}/artifacts?per_page=100&page=1'
        data = self.fixture.data[path]
        row = copy.deepcopy(data['artifacts'][0])
        row.update(name='release-binding', id=900)
        data['artifacts'].append(row)
        data['total_count'] = len(data['artifacts'])
        self.run_prepare()
        self.assertEqual(len(self.downloads), 4)
        self.assertNotIn(900, self.downloads)
        self.assertFalse((self.directory / 'release-binding.zip').exists())

    def test_original_bytes_and_all_live_proofs_are_retained(self):
        evidence = self.run_prepare()
        self.assertEqual(evidence['sha'], fixture.SHA)
        self.assertEqual(evidence['release_attempt'], 1)
        self.assertEqual(len(self.downloads), 4)
        self.assertEqual(sorted(p.name for p in self.directory.iterdir()),
                         sorted(name + '.zip' for name in prepare.provenance.LEGS))
        self.assertEqual(self.directory.stat().st_mode & 0o777, 0o700)
        for name, original in self.fixture.zips.items():
            self.assertEqual((self.directory / (name + '.zip')).read_bytes(), original.read_bytes())

    def test_main_only_repository_and_manual_context_precede_downloads(self):
        for key, value in [('GITHUB_REF', 'refs/tags/v0.4.0'), ('GITHUB_REF', 'refs/heads/feature'),
                           ('GITHUB_EVENT_NAME', 'pull_request'), ('GITHUB_REPOSITORY', 'foreign/repo'),
                           ('GITHUB_REPOSITORY_ID', '42'), ('GITHUB_SHA', 'not-a-sha')]:
            with self.subTest(key=key, value=value):
                env = {**self.env, key: value}
                with self.assertRaises(ValueError):
                    prepare.prepare('v0.4.0', fixture.SHA, fixture.RUN, 1,
                                    env=env, api=self.fixture.api, download=self.download)
                self.assertFalse(self.directory.exists())
                self.assertEqual(self.downloads, [])

    def test_wrong_run_attempt_or_source_refuses_before_download(self):
        run = self.fixture.data[f'{fixture.REPO}/actions/runs/{fixture.RUN}']
        for key, value in [('run_attempt', 2), ('head_sha', fixture.OTHER), ('event', 'workflow_dispatch'),
                           ('head_branch', 'v0.4.1'), ('conclusion', 'failure')]:
            with self.subTest(key=key):
                original = run[key]
                run[key] = value
                with self.assertRaises(ValueError):
                    self.run_prepare()
                run[key] = original
                self.assertFalse(self.directory.exists())
                self.assertEqual(self.downloads, [])

    def test_exact_inventory_and_artifact_binding_are_required(self):
        path = f'{fixture.REPO}/actions/runs/{fixture.RUN}/artifacts?per_page=100&page=1'
        original = copy.deepcopy(self.fixture.data[path])
        changes = [lambda rows: rows.append({**rows[0], 'name': 'unexpected'}),
                   lambda rows: rows.pop(),
                   lambda rows: rows[0].update(expired=True),
                   lambda rows: rows[0]['workflow_run'].update(head_sha=fixture.OTHER),
                   lambda rows: rows[0].update(digest='sha256:bad'),
                   lambda rows: rows[0].update(id=rows[1]['id'])]
        for change in changes:
            data = copy.deepcopy(original)
            change(data['artifacts'])
            data['total_count'] = len(data['artifacts'])
            self.fixture.data[path] = data
            with self.assertRaises(ValueError):
                self.run_prepare()
            self.assertEqual(self.downloads, [])
            self.assertFalse(self.directory.exists())

    def test_substituted_zip_and_incomplete_ci_are_not_handoffs(self):
        def changed(artifact, destination):
            self.download(artifact, destination)
            destination.write_bytes(b'FAKE replaced ZIP')
        with self.assertRaises(ValueError):
            self.run_prepare(download=changed)
        self.assertFalse(self.directory.exists())
        path = f'{fixture.REPO}/actions/runs/{fixture.CI}/attempts/1/jobs?per_page=100&page=1'
        self.fixture.data[path]['jobs'][0]['conclusion'] = 'skipped'
        with self.assertRaisesRegex(ValueError, 'manual full CI'):
            self.run_prepare()
        self.assertFalse(self.directory.exists())

    def test_metadata_cannot_substitute_identical_bytes_under_new_artifact_ids(self):
        path = f'{fixture.REPO}/actions/runs/{fixture.RUN}/artifacts?per_page=100&page=1'
        changed = False
        def raced(artifact, destination):
            nonlocal changed
            self.download(artifact, destination)
            if not changed:
                changed = True
                self.fixture.data[path]['artifacts'][0]['id'] += 1000
        with self.assertRaisesRegex(ValueError, 'inventory changed'):
            self.run_prepare(download=raced)
        self.assertFalse(self.directory.exists())

    def test_invalid_runner_temp_roots_are_rejected(self):
        link = self.root.parent / (self.root.name + '-link')
        link.symlink_to(self.root, target_is_directory=True)
        try:
            for root in ('relative', str(link), str(self.root / '..' / self.root.name), ''):
                with self.subTest(root=root), self.assertRaises((ValueError, OSError)):
                    prepare.output_directory({**self.env, 'RUNNER_TEMP': root})
            for mode in (0o720, 0o702):
                self.root.chmod(mode)
                with self.subTest(mode=mode), self.assertRaises(ValueError):
                    self.run_prepare()
            self.root.chmod(0o700)
            with patch.object(prepare.os, 'geteuid', return_value=os.geteuid() + 1):
                with self.assertRaises(ValueError):
                    self.run_prepare()
        finally:
            self.root.chmod(0o700)
            link.unlink()
        self.assertEqual(self.downloads, [])

    def test_existing_output_symlink_is_not_followed_or_removed(self):
        target = self.root / 'elsewhere'
        target.mkdir()
        self.directory.symlink_to(target, target_is_directory=True)
        with self.assertRaises(FileExistsError):
            self.run_prepare()
        self.assertTrue(self.directory.is_symlink())
        self.assertEqual(list(target.iterdir()), [])

    def test_download_symlink_is_rejected(self):
        target = self.root / 'outside'
        target.write_bytes(b'untouched')
        def symlink(_artifact, destination):
            destination.symlink_to(target)
        with self.assertRaises(ValueError):
            self.run_prepare(download=symlink)
        self.assertEqual(target.read_bytes(), b'untouched')
        self.assertFalse(self.directory.exists())

    def test_traversal_artifact_name_is_rejected(self):
        path = f'{fixture.REPO}/actions/runs/{fixture.RUN}/artifacts?per_page=100&page=1'
        rows = self.fixture.data[path]['artifacts']
        names = list(prepare.provenance.LEGS)
        names[0] = '../escape'
        rows[0]['name'] = names[0]
        with patch.object(prepare.provenance, 'LEGS', tuple(names)):
            with self.assertRaisesRegex(ValueError, 'invalid artifact filename'):
                self.run_prepare()
        self.assertFalse((self.root / 'escape.zip').exists())
        self.assertFalse(self.directory.exists())

    def test_cli_rejects_output_option(self):
        result = subprocess.run([sys.executable, str(Path(prepare.__file__)), '--tag', 'v0.4.0',
                                 '--source-sha', fixture.SHA, '--run-id', str(fixture.RUN),
                                 '--run-attempt', '1', '--output', str(self.directory)],
                                capture_output=True, text=True, env={**self.env, 'HOME': os.environ['HOME']})
        self.assertEqual(result.returncode, 2)
        self.assertIn('unrecognized arguments: --output', result.stderr)
        self.assertFalse(self.directory.exists())

    def test_existing_output_is_never_replaced_or_cleaned(self):
        self.directory.mkdir()
        sentinel = self.directory / 'keep'
        sentinel.write_text('existing owner')
        with self.assertRaises(FileExistsError):
            self.run_prepare()
        self.assertEqual(sentinel.read_text(), 'existing owner')
        self.assertEqual(self.downloads, [])

    def test_downloader_failure_removes_only_its_own_partial_staging(self):
        def unavailable(_artifact, destination):
            destination.write_bytes(b'FAKE incomplete transport')
            raise OSError('FAKE transport unavailable')
        with self.assertRaises(OSError):
            self.run_prepare(download=unavailable)
        self.assertFalse(self.directory.exists())

    def test_failure_reason_is_specific_and_leaks_nothing(self):
        reason = prepare.failure_reason
        with self.assertRaises(prepare.PreparationError) as failure:
            prepare.validate_context({}, 'v0.4.0', fixture.SHA, fixture.RUN, 1)
        self.assertEqual(reason(failure.exception), 'assembly requires the canonical main-only manual workflow')
        with HTTPError('https://api.github.com/secret-path', 404, 'x', {}, None) as http:
            self.assertEqual(reason(http), 'HTTPError HTTP 404')
        self.assertEqual(reason(subprocess.CalledProcessError(1, ['gh', 'TOKEN'])), 'CalledProcessError exit 1')
        self.assertEqual(reason(OSError('/private/path')), 'OSError')
        self.assertEqual(reason(KeyError('digest')), 'KeyError')
        self.assertEqual(reason(ValueError('private path')), 'ValueError')
        self.assertEqual(reason(json.JSONDecodeError('private response', '', 0)), 'JSONDecodeError')


if __name__ == '__main__':
    unittest.main()
