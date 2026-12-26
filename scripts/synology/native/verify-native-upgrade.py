#!/usr/bin/env python3
"""Exercise candidate lifecycle upgrade guards without a database or installed package."""
import argparse
import hashlib
import json
import os
import pathlib
import runpy
import shutil
import subprocess
import tempfile


HERE = pathlib.Path(__file__).resolve().parent
NODE = """#!/bin/sh
set -eu
test "$ABS_PUBLIC_BASE_PATH" = /proxy/api/v1/abs
test "$ABS_TRANSCODE_ENABLED" = yes
test "$BOOK_SOURCE_DOWNLOAD_TIMEOUT_MS" = 720000
for arg in "$@"; do
    if [ "$arg" = "-e" ]; then
        echo read >> "$APP_DATA_PATH/node.calls"
        exec cat "$APP_DATA_PATH/ledger.json"
    fi
done
echo unexpected >> "$APP_DATA_PATH/node.calls"
exit 1
"""


def stage_migrations(package, tags):
    policy = runpy.run_path(str(package / 'schema-upgrade-policy.py'))
    migrations = package / 'app/migrations'
    entries = []
    ledger = []
    for index, tag in enumerate(tags):
        sql = f'SELECT {index + 1};\n'.encode()
        (migrations / (tag + '.sql')).write_bytes(sql)
        timestamp = 1700000000000 + index
        entries.append({'idx': index, 'version': '7', 'when': timestamp, 'tag': tag, 'breakpoints': True})
        ledger.append({'hash': hashlib.sha256(sql).hexdigest(), 'created_at': str(timestamp)})
    journal = {'version': '7', 'dialect': 'postgresql', 'entries': entries}
    (migrations / 'meta/_journal.json').write_text(json.dumps(journal))
    metadata = {
        'sourceCommit': 'a' * 40,
        'applicationMigrationSha256': policy['migration_digest'](package),
        'schemaUpgradePolicySha256': policy['digest'](package / 'schema-upgrade-policy.py'),
    }
    (package / 'acceptance-build.json').write_text(json.dumps(metadata))
    return ledger


def verify(parent, output):
    if os.geteuid() == 0:
        raise ValueError('Run under an ordinary account')
    checks = {}
    with tempfile.TemporaryDirectory(prefix='native-upgrade-', dir=parent) as temporary:
        root = pathlib.Path(temporary).resolve()
        package = root / 'package'
        state = root / 'state'
        (package / 'app/migrations/meta').mkdir(parents=True)
        (package / 'bin').mkdir()
        (package / 'bin/node').write_text(NODE)
        (package / 'bin/node').chmod(0o755)
        for name in ('native-service.py', 'schema-upgrade-policy.py'):
            shutil.copyfile(HERE / name, package / name)
        state.mkdir(mode=0o700)
        (state / 'data').mkdir()
        (state / 'data/keep.txt').write_text('retain application state')
        config = {
            'schemaVersion': 1, 'mode': 'isolated', 'port': 18185,
            'environment': {
                'DATABASE_URL': 'postgres://unused:unused@127.0.0.1:5433/bookorbit_spk_pathcheck_upgrade',
                'JWT_SECRET': 'j' * 40, 'SETUP_BOOTSTRAP_TOKEN': 's' * 40,
                'ABS_PUBLIC_BASE_PATH': '/proxy/api/v1/abs', 'ABS_TRANSCODE_ENABLED': 'yes',
                'BOOK_SOURCE_DOWNLOAD_TIMEOUT_MS': '720000',
            },
        }
        original = json.dumps(config).encode()
        (state / 'service.json').write_bytes(original)
        (state / 'service.json').chmod(0o600)
        env = {**os.environ, 'SYNOPKG_PKGDEST': str(package), 'SYNOPKG_PKGVAR': str(state)}
        guard = state / 'upgrade-guard.json'
        ledger = state / 'data/ledger.json'
        calls = state / 'data/node.calls'
        backups = []

        def call(name):
            return subprocess.run(['/bin/sh', str(HERE / 'spk/scripts' / name)], env=env, capture_output=True, timeout=30)

        def preupgrade():
            prior = {p.name: p.read_bytes() for p in [guard, state / 'schema-upgrade-result.json'] if p.exists()}
            call('preupgrade').check_returncode()
            saved = json.loads(guard.read_text())
            installed = json.loads((package / 'acceptance-build.json').read_text())
            if saved['oldMigrationSha256'] != installed['applicationMigrationSha256']:
                raise AssertionError('Upgrade guard did not capture the installed migration digest')
            backup = pathlib.Path(saved['configurationBackup'])
            if any((backup / name).read_bytes() != contents for name, contents in prior.items()):
                raise AssertionError('Previous upgrade evidence was not archived')
            if (state / 'schema-upgrade-result.json').exists():
                raise AssertionError('Previous upgrade still reports success')
            backups.append(backup / 'service.json')

        def postupgrade(check, *, accepted, require_read=False, reason=None):
            calls.write_text('')
            result = call('postupgrade')
            if result.returncode != (0 if accepted else 1):
                raise AssertionError(f'{check} failed with exit code {result.returncode} {result.stderr.decode()}')
            if accepted:
                status = json.loads(result.stdout)
                if not status.get('databaseChecked') or json.loads((state / 'schema-upgrade-result.json').read_text()) != status:
                    raise AssertionError(f'{check} did not persist ledger verification')
                if status.get('passed') is not True or status.get('migrationsRun') is not False or status.get('schemaChanged') is not False:
                    raise AssertionError(f'{check} did not confirm a successful upgrade without migrations')
                if status.get('verifiedMigrations') != len(json.loads(ledger.read_text())):
                    raise AssertionError(f'{check} did not verify the full ledger')
            elif reason and reason not in result.stderr.decode():
                raise AssertionError(f'{check} failed for an unexpected reason {result.stderr.decode()}')
            actions = calls.read_text().splitlines()
            if any(action != 'read' for action in actions) or (require_read and not actions):
                raise AssertionError(f'{check} received unexpected Node calls {actions}')
            checks[check] = True

        baseline = stage_migrations(package, ['0000_base'])
        ledger.write_text(json.dumps(baseline))
        preupgrade()
        postupgrade('unchangedSchemaAccepted', accepted=True, require_read=True)

        preupgrade()
        target_ledger = stage_migrations(package, ['0000_base', '0001_new'])
        postupgrade('unverifiedSchemaChangeRejected', accepted=False, reason='without matching acceptance evidence')

        # DSM can leave the new package installed after a failed upgrade. Its next guard now names the new digest.
        preupgrade()
        postupgrade('retryWithPendingMigrationsRejected', accepted=False, require_read=True, reason='migrations incomplete (1/2)')
        if (state / 'schema-upgrade-result.json').exists():
            raise AssertionError('Failed retry reported success')
        checks['previousReceiptsArchived'] = True
        ledger.write_text(json.dumps(target_ledger))
        preupgrade()
        postupgrade('retryWithCompleteLedgerAccepted', accepted=True, require_read=True)

        preupgrade()
        guard.unlink()
        postupgrade('missingUpgradeEvidenceRejected', accepted=False)
        if len(set(backups)) != len(backups) or any(path.read_bytes() != original or path.stat().st_mode & 0o777 != 0o600 for path in backups):
            raise AssertionError('Private configuration backups were not preserved across retries')
        checks['privateConfigurationBackup'] = True
        if (state / 'service.json').read_bytes() != original or (state / 'data/keep.txt').read_text() != 'retain application state':
            raise AssertionError('Persistent configuration or application data changed')
        checks['persistentConfigurationAndDataRetained'] = True
    report = {'kind': 'synthetic-upgrade-guards', 'uid': os.geteuid(), 'checks': checks, 'passed': all(checks.values()),
              'databaseUsed': False, 'temporaryStateRemoved': True}
    fd = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as target:
        json.dump(report, target, indent=2)
    print(json.dumps(report))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--work-parent', required=True)
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    verify(args.work_parent, args.output)
