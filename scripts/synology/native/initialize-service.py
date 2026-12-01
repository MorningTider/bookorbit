#!/usr/bin/env python3
"""Initialize an owned package state against an explicitly supplied empty database."""
import argparse
import importlib.util
import json
import os
import pathlib
import secrets
import socket
import subprocess
import urllib.parse


def settings(values):
    port = int(values.get('wizard_port', '8184'))
    if not 1024 < port < 65536:
        raise ValueError('Choose an application port from 1025 through 65535')
    database = values.get('wizard_database_url', '')
    url = urllib.parse.urlsplit(database)
    import re
    if (url.scheme not in ('postgres', 'postgresql') or url.hostname != '127.0.0.1'
            or not url.port or not 1024 < url.port < 65536 or not url.password
            or not url.username or url.username in ('postgres', 'postgresql18')
            or not re.fullmatch('/bookorbit(?:_[a-z0-9_]+)?', url.path)
            or url.query or url.fragment):
        raise ValueError('Provide a loopback PostgreSQL application URL for a dedicated bookorbit database')
    library = pathlib.Path(values.get('wizard_library_root', '/volume1/library'))
    if not library.is_absolute() or not library.is_dir() or not os.access(library, os.R_OK | os.X_OK):
        raise ValueError('Grant the package account access to the selected existing library root')
    token = values.get('wizard_setup_token', '')
    if len(token) < 32 or len(token) > 256 or any(c.isspace() for c in token):
        raise ValueError('Choose an initial setup token of 32 through 256 non-whitespace characters')
    return {'schemaVersion': 1, 'mode': 'production', 'installationProfile': 'configured', 'port': port,
            'environment': {'DATABASE_URL': database, 'JWT_SECRET': secrets.token_urlsafe(48),
                            'SETUP_BOOTSTRAP_TOKEN': token, 'LIBRARY_BROWSE_ROOT': str(library)}}


def initialize(root, state, values):
    root = pathlib.Path(root).resolve(strict=True)
    state = pathlib.Path(state)
    if state.is_symlink():
        raise ValueError('State directory links are not allowed')
    state = state.resolve(strict=True)
    if state.stat().st_uid != os.geteuid() or state.stat().st_mode & 0o077:
        raise ValueError('Use the package account and its private state directory')
    spec = importlib.util.spec_from_file_location('initialization_service', root/'native-service.py')
    service = importlib.util.module_from_spec(spec);spec.loader.exec_module(service)
    if (state/'service.json').exists():
        service.configuration(state, root)
        return {'existingConfigurationPreserved': True, 'initialized': False}
    metadata = json.loads((root/'acceptance-build.json').read_text())
    if not metadata.get('generalInstallationEnabled') or not metadata.get('productionEnabled'):
        raise ValueError('This package does not enable fresh installation')
    proposed = settings(values)
    with socket.socket() as listener:
        listener.bind(('0.0.0.0', proposed['port']))
    pending = state/'initialization-pending.json'
    checkpoint_exists = pending.exists()
    resume = False
    if checkpoint_exists:
        info = pending.lstat()
        if pending.is_symlink() or info.st_uid != os.geteuid() or info.st_mode & 0o077:
            raise ValueError('Pending initialization must be private and owned')
        checkpoint = json.loads(pending.read_text())
        stored = checkpoint['configuration']
        resume = checkpoint.get('databasePreflightPassed') is True
        if (stored['port'] != proposed['port'] or any(stored['environment'][key] != proposed['environment'][key]
                for key in ['DATABASE_URL', 'LIBRARY_BROWSE_ROOT', 'SETUP_BOOTSTRAP_TOKEN'])):
            raise ValueError('Resume initialization using the same database and wizard settings')
        proposed = stored
    else:
        service.atomic(pending, {'configuration': proposed, 'databasePreflightPassed': False})
    env = service.environment(root, state, proposed)
    log = state/'initialization.log'
    fd = os.open(log, os.O_CREAT | os.O_APPEND | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'ab', buffering=0) as output:
        # Only the first attempt requires an empty database; a saved checkpoint allows idempotent migration retry.
        command = [str(root/'bin/node'), str(root/'initialize-database.cjs'), str(pending), 'resume' if resume else 'empty']
        checked = subprocess.run(command, cwd=root/'app', env=env, stdout=output, stderr=subprocess.STDOUT, timeout=30)
        if checked.returncode:
            if not resume:pending.unlink()
            raise ValueError('Database preflight failed; inspect the private initialization log')
        service.atomic(pending, {'configuration': proposed, 'databasePreflightPassed': True})
        migrated = subprocess.run([str(root/'bin/node'), 'dist/scripts/migrate.js'], cwd=root/'app', env=env,
                                  stdout=output, stderr=subprocess.STDOUT, timeout=180)
        if migrated.returncode:
            raise ValueError('Initialization migration failed; retry with the same settings')
    service.atomic(state/'service.json', proposed)
    service.configuration(state, root)
    pending.unlink()
    return {'initialized': True, 'existingConfigurationPreserved': False, 'applicationPort': proposed['port']}


if __name__ == '__main__':
    parser = argparse.ArgumentParser();parser.add_argument('--root', required=True);parser.add_argument('--state', required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(initialize(args.root, args.state, os.environ)))
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        raise SystemExit('Installation configuration or database initialization failed; existing data and private diagnostics are retained')
