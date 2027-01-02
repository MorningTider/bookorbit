import copy
import importlib.util
import json
import os
import pathlib
import shutil
import subprocess
import tempfile
import unittest

HERE = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('schema_upgrade', HERE / 'schema-upgrade-policy.py')
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class SchemaUpgradePolicyTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = pathlib.Path(self.temporary.name) / 'package'
        self.state = pathlib.Path(self.temporary.name) / 'state'
        self.root.mkdir()
        self.state.mkdir(mode=0o700)
        (self.root / 'app/migrations/meta').mkdir(parents=True)
        migrations = self.root / 'app/migrations'
        (migrations / '001.sql').write_text('select 1;')
        (migrations / '002.sql').write_text('select 2;')
        self.entries = [{'when': 1000, 'tag': '001'}, {'when': 2000, 'tag': '002'}]
        (migrations / 'meta/_journal.json').write_text(json.dumps({'entries': self.entries}))
        self.ledger = m.expected_ledger(self.root)
        (self.root / 'app/ledger.json').write_text(json.dumps(self.ledger[:1]))
        (self.root / 'app/target.json').write_text(json.dumps(self.ledger))
        (self.root / 'bin').mkdir()
        (self.root / 'bin/node').write_text(
            '#!/bin/sh\nif [ "$1" = "-e" ]; then cat ledger.json; exit; fi\n'
            'echo synthetic-migration >> schema.marker\ncp target.json ledger.json\n'
        )
        (self.root / 'bin/node').chmod(0o755)
        shutil.copyfile(HERE / 'native-service.py', self.root / 'native-service.py')
        shutil.copyfile(HERE / 'schema-upgrade-policy.py', self.root / 'schema-upgrade-policy.py')
        self.metadata = {'sourceCommit': 'a' * 40, 'applicationMigrationSha256': m.migration_digest(self.root), 'payloadInventorySha256': 'b' * 64, 'schemaUpgradePolicySha256': m.digest(HERE / 'schema-upgrade-policy.py')}
        self.report = {
            'kind': 'native-schema-upgrade-acceptance', 'passed': True, 'postgresMajor': 18,
            **{key: self.metadata[key] for key in ['sourceCommit', 'applicationMigrationSha256', 'payloadInventorySha256']},
            'allowedPreviousMigrationSha256': ['c' * 64], 'previousMigrationCounts': {'c' * 64: 1},
            'checks': {key: True for key in m.REQUIRED_CHECKS},
        }
        (self.state / 'upgrade-guard.json').write_text(json.dumps({'oldMigrationSha256': 'c' * 64}))
        config = {'schemaVersion': 1, 'mode': 'isolated', 'port': 18185, 'environment': {'DATABASE_URL': 'postgres://synthetic:synthetic@127.0.0.1:5433/bookorbit_spk_pathcheck_synthetic', 'JWT_SECRET': 'j' * 32, 'SETUP_BOOTSTRAP_TOKEN': 's' * 32}}
        (self.state / 'service.json').write_text(json.dumps(config))
        (self.state / 'service.json').chmod(0o600)
        self.write_receipt()

    def write_receipt(self):
        (self.root / 'schema-upgrade-acceptance.json').write_text(json.dumps(self.report))
        self.metadata['schemaUpgradeAcceptanceSha256'] = m.digest(self.root / 'schema-upgrade-acceptance.json')
        (self.root / 'acceptance-build.json').write_text(json.dumps(self.metadata))

    def install_hook(self, hook, **options):
        env = {'SYNOPKG_PKGDEST': str(self.root), 'SYNOPKG_PKGVAR': str(self.state),
               'SYNOPKG_PKG_STATUS': 'INSTALL', **options}
        return subprocess.run(['/bin/sh', str(HERE / 'spk/scripts' / hook)], capture_output=True,
                              text=True, env=env, timeout=10)

    def test_preinst_is_independent_of_postgresql_private_layout(self):
        # Exercise the shell hook on either host architecture with the DSM dependency inaccessible.
        (self.root / 'sitecustomize.py').write_text(
            'import os, platform, pathlib\n'
            'platform.machine = lambda: os.environ["TEST_ARCH"]\n'
            'stat = pathlib.Path.stat\n'
            'def restricted(self, *args, **kwargs):\n'
            '    if str(self).startswith("/var/packages/postgresql18/target"):\n'
            '        raise PermissionError("Private package directory")\n'
            '    return stat(self, *args, **kwargs)\n'
            'pathlib.Path.stat = restricted\n'
        )
        self.install_hook('preinst', PYTHONPATH=str(self.root), TEST_ARCH='x86_64').check_returncode()
        unsupported = self.install_hook('preinst', PYTHONPATH=str(self.root), TEST_ARCH='aarch64')
        self.assertNotEqual(unsupported.returncode, 0)
        self.assertIn('x86_64', unsupported.stderr)

    @unittest.skipIf(os.geteuid() == 0, 'The package never runs migration as root')
    def test_reinstall_verifies_existing_ledger_and_resumes_once(self):
        config = (self.state / 'service.json').read_bytes()
        original = (self.state / 'upgrade-guard.json').read_bytes()
        report = self.state / 'schema-upgrade-result.json'
        self.install_hook('postinst', wizard_recover_upgrade='1').check_returncode()
        first = json.loads(report.read_text())
        self.assertTrue(first['databaseChecked'] and first['migrationsRun'])
        self.assertEqual((first['previousMigrations'], first['verifiedMigrations']), (1, 2))
        self.install_hook('postinst', wizard_database_url='unused').check_returncode()
        self.assertFalse(json.loads(report.read_text())['migrationsRun'])
        self.assertEqual((self.root / 'app/schema.marker').read_text().splitlines(), ['synthetic-migration'])
        self.assertEqual((self.state / 'service.json').read_bytes(), config)
        self.assertEqual((self.state / 'upgrade-guard.json').read_bytes(), original)
        self.assertFalse((self.state / 'initialization-pending.json').exists())

    def test_postinst_during_regular_upgrade_leaves_migration_to_postupgrade(self):
        self.install_hook('postinst', SYNOPKG_PKG_STATUS='UPGRADE').check_returncode()
        self.assertFalse((self.state / 'schema-upgrade-result.json').exists())
        self.assertFalse((self.root / 'app/schema.marker').exists())

    def test_reinstall_without_verified_start_refuses_to_initialize_or_migrate(self):
        (self.root / 'schema-upgrade-acceptance.json').unlink()
        result = self.install_hook('postinst')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('without matching acceptance', result.stderr)
        for name in ('service.json', 'upgrade-guard.json'):
            path = self.state / name
            path.rename(path.with_suffix('.saved'))
            result = self.install_hook('postinst', wizard_recover_upgrade='1', wizard_database_url='unused')
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('No database was initialized', result.stderr)
            self.assertFalse(path.exists())
            path.with_suffix('.saved').rename(path)
        self.assertFalse((self.state / 'schema-upgrade-result.json').exists())
        self.assertFalse((self.root / 'app/schema.marker').exists())
        self.assertFalse((self.state / 'initialization-pending.json').exists())

    def test_validates_exact_source_payload_migrations_and_previous_schema(self):
        self.assertTrue(m.validate_evidence(self.report, self.metadata, 'c' * 64))
        for key in ['sourceCommit', 'applicationMigrationSha256', 'payloadInventorySha256']:
            changed = copy.deepcopy(self.report)
            changed[key] = 'd' * len(changed[key])
            with self.assertRaises(ValueError):
                m.validate_evidence(changed, self.metadata, 'c' * 64)
        with self.assertRaises(ValueError):
            m.validate_evidence(self.report, self.metadata, 'd' * 64)
        for key in ['sourceCommit', 'payloadInventorySha256', 'applicationMigrationSha256']:
            with self.subTest(missing=key), self.assertRaises(m.UpgradeRefused):
                m.validate_evidence({k: v for k, v in self.report.items() if k != key},
                                    {k: v for k, v in self.metadata.items() if k != key})

    def test_evidence_must_identify_each_reviewed_start(self):
        for counts in [None, {}, {'c' * 64: True}, {'c' * 64: 0}, {'d' * 64: 1}, {'c' * 64: 3}]:
            self.report['previousMigrationCounts'] = counts
            self.write_receipt()
            with self.subTest(counts=counts), self.assertRaises(m.UpgradeRefused):
                m.upgrade(self.root, self.state)

    def test_same_schema_upgrade_does_not_require_a_cross_schema_allowlist_entry(self):
        current = self.metadata['applicationMigrationSha256']
        self.report['allowedPreviousMigrationSha256'] = ['c' * 64]
        self.write_receipt()
        (self.state / 'upgrade-guard.json').write_text(json.dumps({'oldMigrationSha256': current}))
        result = m.upgrade(self.root, self.state)
        self.assertTrue(result['passed'])
        self.assertFalse(result['schemaChanged'])
        (self.root / 'app/migrations/001.sql').write_text('select 2;')
        with self.assertRaises(ValueError):
            m.upgrade(self.root, self.state)

    def test_refuses_missing_failed_or_incomplete_verification(self):
        for key in m.REQUIRED_CHECKS:
            changed = copy.deepcopy(self.report)
            changed['checks'][key] = False
            with self.assertRaises(ValueError):
                m.validate_evidence(changed, self.metadata)
        changed = copy.deepcopy(self.report)
        changed['passed'] = False
        with self.assertRaises(ValueError):
            m.validate_evidence(changed, self.metadata)

    def test_changed_schema_without_receipt_remains_rejected(self):
        (self.root / 'schema-upgrade-acceptance.json').unlink()
        with self.assertRaises(ValueError):
            m.upgrade(self.root, self.state)
        self.assertFalse((self.root / 'app/schema.marker').exists())

    def test_offline_check_uses_previous_package_not_a_retried_guard(self):
        previous = pathlib.Path(self.temporary.name) / 'previous'
        shutil.copytree(self.root, previous)
        (previous / 'app/migrations/002.sql').unlink()
        (previous / 'app/migrations/meta/_journal.json').write_text(json.dumps({'entries': self.entries[:1]}))
        fingerprint = m.migration_digest(previous)
        (previous / 'acceptance-build.json').write_text(json.dumps({'applicationMigrationSha256': fingerprint}))
        self.simulate_retry_without_receipt()
        with self.assertRaisesRegex(m.UpgradeRefused, 'matching acceptance'):
            m.check_package_upgrade(self.root, previous)
        self.report['allowedPreviousMigrationSha256'] = [fingerprint]
        self.report['previousMigrationCounts'] = {fingerprint: 2}
        self.write_receipt()
        with self.assertRaisesRegex(m.UpgradeRefused, 'count differs'):
            m.check_package_upgrade(self.root, previous)
        self.report['previousMigrationCounts'] = {fingerprint: 1}
        self.write_receipt()
        result = m.check_package_upgrade(self.root, previous)
        self.assertTrue(result['schemaUpgradeEvidence'])
        self.assertTrue(result['packageCheckPassed'])
        self.assertFalse(result['databaseChecked'])
        self.assertEqual((result['previousMigrations'], result['targetMigrations']), (1, 2))
        self.assertFalse((self.root / 'app/schema.marker').exists())
        (previous / 'app/migrations/001.sql').write_text('select -1;')
        with self.assertRaisesRegex(m.UpgradeRefused, 'Previous migration files'):
            m.check_package_upgrade(self.root, previous)
        rewritten = m.migration_digest(previous)
        (previous / 'acceptance-build.json').write_text(json.dumps({'applicationMigrationSha256': rewritten}))
        self.report.update(allowedPreviousMigrationSha256=[rewritten], previousMigrationCounts={rewritten: 1})
        self.write_receipt()
        with self.assertRaisesRegex(m.UpgradeRefused, 'exact prefix'):
            m.check_package_upgrade(self.root, previous)

    def test_offline_check_binds_the_reviewed_policy_and_distinct_inputs(self):
        with self.assertRaisesRegex(m.UpgradeRefused, 'distinct'):
            m.check_package_upgrade(self.root, self.root)
        previous = pathlib.Path(self.temporary.name) / 'previous'
        shutil.copytree(self.root, previous)
        self.assertTrue(m.check_package_upgrade(self.root, previous)['packageCheckPassed'])
        policy = self.root / 'schema-upgrade-policy.py'
        policy.write_text('# another policy')
        self.metadata['schemaUpgradePolicySha256'] = m.digest(policy)
        self.write_receipt()
        with self.assertRaisesRegex(m.UpgradeRefused, 'Running schema upgrade policy'):
            m.check_package_upgrade(self.root, previous)

    def test_non_monotonic_journal_is_rejected(self):
        self.entries[1]['when'] = self.entries[0]['when']
        (self.root / 'app/migrations/meta/_journal.json').write_text(json.dumps({'entries': self.entries}))
        with self.assertRaisesRegex(m.UpgradeRefused, 'timestamps'):
            m.expected_ledger(self.root)

    def test_mismatched_package_policy_rejected_even_without_schema_change(self):
        self.simulate_retry_without_receipt()
        (self.root / 'schema-upgrade-policy.py').write_text('# replaced')
        with self.assertRaisesRegex(m.UpgradeRefused, 'policy changed'):
            m.upgrade(self.root, self.state)

    def simulate_retry_without_receipt(self):
        (self.root / 'schema-upgrade-acceptance.json').unlink()
        self.metadata.pop('schemaUpgradeAcceptanceSha256')
        (self.root / 'acceptance-build.json').write_text(json.dumps(self.metadata))
        (self.state / 'upgrade-guard.json').write_text(json.dumps({'oldMigrationSha256': self.metadata['applicationMigrationSha256']}))

    def test_unmodified_legacy_schema_without_receipt_is_accepted(self):
        self.simulate_retry_without_receipt()
        self.assertFalse(m.upgrade(self.root, self.state)['migrationsRun'])

    def test_unchanged_digest_still_requires_intact_artifacts(self):
        self.simulate_retry_without_receipt()
        (self.root / 'app/migrations/001.sql').write_text('select 2;')
        with self.assertRaisesRegex(m.UpgradeRefused, 'migration files changed'):
            m.upgrade(self.root, self.state)

    @unittest.skipIf(os.geteuid() == 0, 'The package never runs migration as root')
    def test_retry_cannot_skip_pending_or_divergent_migrations(self):
        self.simulate_retry_without_receipt()
        for ledger in [[], self.ledger * 2, [{**self.ledger[0], 'hash': 'a' * 64}], [{**self.ledger[0], 'created_at': '999'}]]:
            with self.subTest(ledger=ledger):
                (self.root / 'app/ledger.json').write_text(json.dumps(ledger))
                with self.assertRaises(m.UpgradeRefused):
                    m.upgrade(self.root, self.state, execute=True)
        self.assertFalse((self.root / 'app/schema.marker').exists())
        self.assertFalse((self.state / 'schema-upgrade-result.json').exists())

    @unittest.skipIf(os.geteuid() == 0, 'The package never runs migration as root')
    def test_read_only_probe_failure_does_not_leak_environment(self):
        self.simulate_retry_without_receipt()
        (self.root / 'bin/node').write_text('#!/bin/sh\necho "$DATABASE_URL" >&2\nexit 2\n')
        with self.assertRaisesRegex(m.UpgradeRefused, '^Cannot read') as ctx:
            m.upgrade(self.root, self.state, execute=True)
        self.assertNotIn('postgres://', str(ctx.exception))

    @unittest.skipIf(os.geteuid() == 0, 'The package never runs migration as root')
    def test_exit_zero_without_applying_sql_is_not_a_success(self):
        (self.root / 'app/target.json').write_text(json.dumps(self.ledger[:1]))
        with self.assertRaisesRegex(m.UpgradeRefused, 'incomplete'):
            m.upgrade(self.root, self.state, execute=True)
        self.assertTrue((self.root / 'app/schema.marker').exists())
        self.assertFalse((self.state / 'schema-upgrade-result.json').exists())

    @unittest.skipIf(os.geteuid() == 0, 'The package never runs migration as root')
    def test_receipt_cannot_authorize_unreviewed_or_divergent_database(self):
        for ledger in [[], self.ledger * 2, [{**self.ledger[0], 'hash': 'b' * 64}], [{**self.ledger[0], 'created_at': '999'}]]:
            (self.root / 'app/ledger.json').write_text(json.dumps(ledger))
            with self.subTest(ledger=ledger), self.assertRaises(m.UpgradeRefused):
                m.upgrade(self.root, self.state, execute=True)
        (self.root / 'app/ledger.json').write_text(json.dumps(self.ledger[:1]))
        self.report['previousMigrationCounts'] = {'c' * 64: 2}
        self.write_receipt()
        with self.assertRaisesRegex(m.UpgradeRefused, 'incomplete'):
            m.upgrade(self.root, self.state, execute=True)
        self.assertFalse((self.root / 'app/schema.marker').exists())

    @unittest.skipIf(os.geteuid() == 0, 'The package never runs migration as root')
    def test_retried_guard_requires_reviewed_prefix_and_never_repeats_sql(self):
        (self.state / 'upgrade-guard.json').write_text(json.dumps({'oldMigrationSha256': self.metadata['applicationMigrationSha256']}))
        self.report['previousMigrationCounts'] = {'c' * 64: 2}
        self.write_receipt()
        with self.assertRaisesRegex(m.UpgradeRefused, 'incomplete'):
            m.upgrade(self.root, self.state, execute=True)
        self.report['previousMigrationCounts'] = {'c' * 64: 1}
        self.write_receipt()
        result = m.upgrade(self.root, self.state, execute=True)
        self.assertTrue(result['migrationsRun'] and result['databaseChecked'] and result['schemaChanged'])
        self.assertEqual((result['previousMigrations'], result['verifiedMigrations']), (1, 2))
        self.assertFalse(m.upgrade(self.root, self.state, execute=True)['migrationsRun'])
        self.assertEqual((self.root / 'app/schema.marker').read_text().splitlines(), ['synthetic-migration'])

    def test_tampered_receipt_or_migration_is_rejected_before_execution(self):
        (self.root / 'schema-upgrade-acceptance.json').write_text('{}')
        with self.assertRaises(ValueError):
            m.upgrade(self.root, self.state)
        self.write_receipt()
        (self.root / 'app/migrations/001.sql').write_text('select 2;')
        with self.assertRaises(ValueError):
            m.upgrade(self.root, self.state)
        self.assertFalse((self.root / 'app/schema.marker').exists())

    @unittest.skipIf(os.geteuid() == 0, 'The package never runs migration as root')
    def test_runs_the_packaged_program_and_keeps_private_configuration(self):
        before = (self.state / 'service.json').read_bytes()
        result = m.upgrade(self.root, self.state, execute=True)
        self.assertTrue(result['migrationsRun'])
        self.assertTrue((self.root / 'app/schema.marker').exists())
        self.assertEqual((self.state / 'service.json').read_bytes(), before)
        self.assertEqual((self.state / 'schema-upgrade.log').stat().st_mode & 0o777, 0o600)
        self.assertTrue(json.loads((self.state / 'schema-upgrade-result.json').read_text())['passed'])

    @unittest.skipIf(os.geteuid() == 0, 'The package never runs migration as root')
    def test_failed_program_does_not_publish_a_success_result(self):
        (self.root / 'bin/node').write_text('#!/bin/sh\nif [ "$1" = "-e" ]; then cat ledger.json; exit; fi\nexit 7\n')
        with self.assertRaisesRegex(m.UpgradeRefused, 'Native migration failed'):
            m.upgrade(self.root, self.state, execute=True)
        self.assertFalse((self.state / 'schema-upgrade-result.json').exists())


if __name__ == '__main__':
    unittest.main()
