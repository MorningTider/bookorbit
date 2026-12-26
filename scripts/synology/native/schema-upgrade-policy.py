#!/usr/bin/env python3
"""Apply only evidence-bound native application migrations during DSM upgrade."""
import argparse
import hashlib
import importlib.util
import json
import os
import pathlib
import re
import subprocess

REQUIRED_CHECKS = {'appendOnlySql', 'isolatedPg18Migration', 'isolatedHttpImports', 'previousSchemaReviewed'}


class UpgradeRefused(ValueError):
    """A fixed, non-sensitive diagnostic safe to include in the DSM package log."""


LEDGER_QUERY = """
const { Client } = require('pg');
async function readLedger() {
    const client = new Client({connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 8000});
    await client.connect();
    try {
        await client.query('BEGIN READ ONLY');
        const {rows} = await client.query(
            'SELECT hash, created_at::text FROM drizzle.__drizzle_migrations ORDER BY created_at::bigint, id LIMIT $1',
            [Number(process.argv[1]) + 1]
        );
        await client.query('ROLLBACK');
        process.stdout.write(JSON.stringify(rows));
    } finally {
        await client.end();
    }
}
readLedger().catch(() => { process.exitCode = 1; });
"""


def digest(path):
    return hashlib.sha256(pathlib.Path(path).read_bytes()).hexdigest()


def migration_digest(root):
    result = hashlib.sha256()
    files = sorted((root / 'app/migrations').rglob('*'))
    if not files:
        raise ValueError('Migration input is missing')
    for path in files:
        if path.is_file():
            result.update(path.relative_to(root).as_posix().encode() + b'\0' + bytes.fromhex(digest(path)))
    return result.hexdigest()


def expected_ledger(root):
    migrations = root / 'app/migrations'
    entries = json.loads((migrations / 'meta/_journal.json').read_text())['entries']
    rows = []
    for entry in entries:
        tag = entry['tag']
        if not re.fullmatch(r'[A-Za-z0-9_-]+', tag) or type(entry['when']) is not int:
            raise UpgradeRefused('Invalid packaged migration journal')
        if rows and entry['when'] <= int(rows[-1]['created_at']):
            raise UpgradeRefused('Migration timestamps must strictly increase')
        rows.append({'hash': digest(migrations / (tag + '.sql')), 'created_at': str(entry['when'])})
    if not rows:
        raise UpgradeRefused('Empty packaged migration journal')
    return rows


def read_prefix_length(root, environment, expected):
    # DSM replaces the application before postupgrade. A retry may see the new
    # migration digest on both sides even when the database still has the old schema.
    result = subprocess.run(
        [str(root / 'bin/node'), '-e', LEDGER_QUERY, str(len(expected))],
        cwd=str(root / 'app'), env=environment, capture_output=True, timeout=25,
    )
    if result.returncode:
        raise UpgradeRefused('Cannot read the BookOrbit migration ledger. Check PostgreSQL and the package role')
    actual = json.loads(result.stdout)
    if not isinstance(actual, list) or actual != expected[:len(actual)]:
        raise UpgradeRefused('Database migration history differs from the packaged journal. Verify the backup and upgrade source')
    return len(actual)


def require_reviewed_start(previous, target, counts, applied, total):
    # On a retry the old package may already be gone. An exact journal prefix
    # and its reviewed length then identify the actual database starting point.
    if applied == total:
        return
    if applied and (applied in counts.values() if previous == target else counts.get(previous) == applied):
        return
    raise UpgradeRefused(
        f'Database migrations incomplete ({applied}/{total}). '
        'Install a package with validated evidence for this migration history'
    )


def validate_evidence(report, metadata, previous=None):
    if report.get('kind') != 'native-schema-upgrade-acceptance' or report.get('passed') is not True or report.get('postgresMajor') != 18:
        raise UpgradeRefused('Verified PostgreSQL 18 schema acceptance is required')
    for key, length in [('sourceCommit', 40), ('applicationMigrationSha256', 64), ('payloadInventorySha256', 64)]:
        value = report.get(key)
        if not isinstance(value, str) or len(value) != length or not re.fullmatch('[0-9a-f]+', value) or value != metadata.get(key):
            raise UpgradeRefused('Schema acceptance differs from the packaged ' + key)
    checks = report.get('checks', {})
    if not isinstance(checks, dict) or not REQUIRED_CHECKS <= checks.keys() or not all(value is True for value in checks.values()):
        raise UpgradeRefused('Schema acceptance checks are incomplete')
    allowed = report.get('allowedPreviousMigrationSha256', [])
    if not isinstance(allowed, list) or not allowed or any(not isinstance(value, str) or not re.fullmatch('[0-9a-f]{64}', value) for value in allowed):
        raise UpgradeRefused('Reviewed previous migration fingerprints are required')
    counts = report.get('previousMigrationCounts')
    if not isinstance(counts, dict) or set(counts) != set(allowed) or any(type(n) is not int or n < 1 for n in counts.values()):
        raise UpgradeRefused('Reviewed previous migration counts are required')
    if previous is not None and previous != metadata.get('applicationMigrationSha256') and previous not in allowed:
        raise UpgradeRefused('The installed schema was not reviewed for this package')
    return True


def verify_package(root, previous):
    if not isinstance(previous, str) or not re.fullmatch('[0-9a-f]{64}', previous):
        raise UpgradeRefused('A valid previous migration fingerprint is required')
    metadata = json.loads((root / 'acceptance-build.json').read_text())
    expected = metadata['applicationMigrationSha256']
    receipt = root / 'schema-upgrade-acceptance.json'
    counts = {}
    if receipt.exists():
        if digest(receipt) != metadata.get('schemaUpgradeAcceptanceSha256'):
            raise UpgradeRefused('Schema acceptance file changed')
        report = json.loads(receipt.read_text())
        validate_evidence(report, metadata, previous)
        counts = report['previousMigrationCounts']
    elif previous != expected or metadata.get('schemaUpgradeAcceptanceSha256'):
        raise UpgradeRefused('Database schema changed without matching acceptance evidence. Check schema-upgrade-acceptance.json')
    if digest(root / 'schema-upgrade-policy.py') != metadata.get('schemaUpgradePolicySha256'):
        raise UpgradeRefused('Schema upgrade policy changed')
    if digest(pathlib.Path(__file__)) != metadata['schemaUpgradePolicySha256']:
        raise UpgradeRefused('Running schema upgrade policy changed')
    if migration_digest(root) != expected:
        raise UpgradeRefused('Packaged migration files changed')
    ledger = expected_ledger(root)
    if any(count > len(ledger) for count in counts.values()):
        raise UpgradeRefused('Reviewed starting point is ahead of the packaged journal')
    return metadata, counts, ledger


def check_package_upgrade(root, previous_root):
    root = pathlib.Path(root).resolve(strict=True)
    previous_root = pathlib.Path(previous_root).resolve(strict=True)
    if root == previous_root:
        raise UpgradeRefused('Provide distinct unpacked previous and candidate packages')
    previous = migration_digest(previous_root)
    if previous != json.loads((previous_root / 'acceptance-build.json').read_text())['applicationMigrationSha256']:
        raise UpgradeRefused('Previous migration files differ from the supplied package metadata')
    metadata, counts, ledger = verify_package(root, previous)
    prior = expected_ledger(previous_root)
    if prior != ledger[:len(prior)]:
        raise UpgradeRefused('Previous SQL and timestamps must be an exact prefix of the new journal')
    if previous in counts and counts[previous] != len(prior):
        raise UpgradeRefused('Reviewed migration count differs from the previous package')
    return {
        'previousMigrationSha256': previous,
        'applicationMigrationSha256': metadata['applicationMigrationSha256'],
        'schemaUpgradeEvidence': bool(counts),
        'previousMigrations': len(prior),
        'targetMigrations': len(ledger),
        'packageCheckPassed': True,
        'databaseChecked': False,
    }


def upgrade(root, state, execute=False):
    root = pathlib.Path(root).resolve(strict=True)
    state = pathlib.Path(state).resolve(strict=True)
    guard = json.loads((state / 'upgrade-guard.json').read_text())
    previous = guard['oldMigrationSha256']
    metadata, counts, ledger = verify_package(root, previous)
    expected = metadata['applicationMigrationSha256']
    result = {'schemaChanged': previous != expected, 'migrationsRun': False, 'passed': True, 'databaseChecked': False}
    if not execute:
        return result
    if os.geteuid() == 0 or state.stat().st_uid != os.geteuid() or state.stat().st_mode & 0o077:
        raise ValueError('Use the dedicated package account and private state')
    spec = importlib.util.spec_from_file_location('native_schema_controller', root / 'native-service.py')
    native = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(native)
    if native.alive(state) or native.child_identity(root, state) is not None:
        raise ValueError('Stop the native service before schema upgrade')
    config = native.configuration(state, root)
    environment = native.environment(root, state, config)
    applied = read_prefix_length(root, environment, ledger)
    require_reviewed_start(previous, expected, counts, applied, len(ledger))
    if applied < len(ledger):
        run_migrations(root, state, environment)
        verified = read_prefix_length(root, environment, ledger)
        if verified != len(ledger):
            raise UpgradeRefused(f'Database migrations incomplete after migration ({verified}/{len(ledger)})')
        result.update(migrationsRun=True, schemaChanged=True)
    result.update(sourceCommit=metadata['sourceCommit'], applicationMigrationSha256=expected,
                  databaseChecked=True, previousMigrations=applied, verifiedMigrations=len(ledger))
    native.atomic(state / 'schema-upgrade-result.json', result)
    return result


def run_migrations(root, state, environment):
    log = state / 'schema-upgrade.log'
    if log.exists() and (log.is_symlink() or log.stat().st_uid != os.geteuid()):
        raise ValueError('Private migration log ownership is invalid')
    fd = os.open(str(log), os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    with os.fdopen(fd, 'ab', buffering=0) as output:
        process = subprocess.run([str(root / 'bin/node'), '--max-old-space-size=512', 'dist/scripts/migrate.js'], cwd=str(root / 'app'), env=environment, stdout=output, stderr=subprocess.STDOUT, timeout=180)
    if process.returncode:
        raise UpgradeRefused('Native migration failed. Inspect the private schema-upgrade.log')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', required=True)
    origin = parser.add_mutually_exclusive_group(required=True)
    origin.add_argument('--state')
    origin.add_argument('--previous-root', help='Check an extracted upgrade pair offline. Does not connect to PostgreSQL')
    parser.add_argument('--execute', action='store_true')
    args = parser.parse_args()
    try:
        if args.previous_root is not None:
            if args.execute:
                parser.error('--previous-root cannot execute migrations')
            print(json.dumps(check_package_upgrade(args.root, args.previous_root)))
        else:
            print(json.dumps(upgrade(args.root, args.state, args.execute)))
    except UpgradeRefused as error:
        raise SystemExit('Native schema upgrade refused: ' + str(error))
    except (OSError, TypeError, ValueError, KeyError, subprocess.SubprocessError):
        raise SystemExit('Native schema upgrade refused or failed; configuration and private logs are retained')
