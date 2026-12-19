#!/usr/bin/env python3
"""Rebuild the frozen native payload from a tagged checkout and locked upstream inputs."""
import argparse
import hashlib
import importlib.util
import json
import pathlib
import re
import subprocess
import tarfile
import tempfile
import urllib.request

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[2]


def module(name):
    spec = importlib.util.spec_from_file_location(name.replace('-', '_'), HERE/(name+'.py'))
    value = importlib.util.module_from_spec(spec);spec.loader.exec_module(value)
    return value


def digest(path):
    h = hashlib.sha256()
    with pathlib.Path(path).open('rb') as stream:
        for chunk in iter(lambda:stream.read(1024*1024), b''):h.update(chunk)
    return h.hexdigest()


def fetch(url, expected, cache):
    import urllib.parse
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme != 'https' or parsed.username or parsed.password or not re.fullmatch('[a-f0-9]{64}', expected):
        raise ValueError('An HTTPS source and SHA256 are required')
    cache.mkdir(parents=True, exist_ok=True)
    path = cache/expected
    if path.exists() or path.is_symlink():
        if path.is_symlink() or digest(path) != expected:raise ValueError('Cached input differs from its lock')
        return path
    with tempfile.NamedTemporaryFile(dir=cache, delete=False) as stream:
        temporary = pathlib.Path(stream.name)
        try:
            with urllib.request.urlopen(url, timeout=60) as response:
                total = 0
                for chunk in iter(lambda:response.read(1024*1024), b''):
                    total += len(chunk)
                    if total > 1024*1024*1024:raise ValueError('Runtime download exceeds 1 GiB')
                    stream.write(chunk)
            stream.flush()
            if digest(temporary) != expected:raise ValueError('Runtime download checksum mismatch')
            temporary.replace(path)
        finally:temporary.unlink(missing_ok=True)
    return path


def deb_member(archive, wanted):
    with archive.open('rb') as stream:
        if stream.read(8) != b'!<arch>\n':raise ValueError('Invalid Debian archive')
        while True:
            header = stream.read(60)
            if not header:break
            if len(header) != 60 or header[58:] != b'`\n':raise ValueError('Invalid archive member header')
            size = int(header[48:58]);name = header[:16].decode().strip().rstrip('/')
            if size < 0 or size > 64*1024*1024:raise ValueError('Debian runtime member is too large')
            data = stream.read(size)
            if len(data) != size:raise ValueError('Truncated Debian archive')
            if size % 2:stream.read(1)
            if name.startswith('data.tar'):
                import io
                with tarfile.open(fileobj=io.BytesIO(data)) as tar:
                    member = tar.getmember(wanted)
                    if not member.isfile() or member.size > 1024*1024:raise ValueError('Invalid runtime library member')
                    return tar.extractfile(member).read()
    raise ValueError('Runtime library member not found')


TAG = re.compile(r'synology-v([0-9]+\.[0-9]+\.[0-9]+)-r(1[0-9]{4})')


def source_tag(tag):
    match = TAG.fullmatch(tag)
    if not match:
        raise ValueError('Expected a custom Synology source tag')
    try:
        commit = subprocess.check_output(
            ['git', 'rev-parse', '--verify', 'refs/tags/' + tag + '^{commit}'],
            cwd=ROOT, stderr=subprocess.PIPE, text=True,
        ).strip()
    except subprocess.CalledProcessError:
        raise ValueError('Fetch the selected Git tag before building') from None
    return {'tag': tag, 'tagCommit': commit, 'historical': False,
            'packageId': 'bookorbit-native', 'packageVersion': match[1] + '-' + match[2]}


def plan(manifest, public=False):
    data = manifest if isinstance(manifest, dict) else json.loads(pathlib.Path(manifest).read_text())
    match = TAG.fullmatch(data.get('tag', ''))
    if not match or data.get('packageId') != 'bookorbit-native' or data.get('packageVersion') != match[1]+'-'+match[2]:
        raise ValueError('Release tag and package identity must agree')
    if data.get('historical') is not False:raise ValueError('Historical releases must not be automatically rebuilt')
    try:commit = subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,stderr=subprocess.PIPE,text=True).strip()
    except subprocess.CalledProcessError:raise ValueError('Clone the Git repository and checkout the release tag; a source ZIP lacks Git metadata') from None
    if commit != data.get('tagCommit'):raise ValueError('Checkout does not match the release commit')
    subprocess.run(['git','diff-index','--quiet','HEAD','--'],cwd=ROOT,check=True)
    if public and any(data.get(key) is not True for key in ['generalInstallationReady','publicSpkDistributionReady','automatedBuildRecipeReady']):
        raise ValueError('This release is not ready for public SPK distribution')
    return data


def build(manifest, cache, output, docker='docker', acceptance=None, public=False):
    data = plan(manifest, public)
    cache = pathlib.Path(cache).absolute();output = pathlib.Path(output).absolute()
    if output.exists():raise ValueError('Build output must be new')
    output.mkdir(parents=True)
    lock = json.loads((HERE/'runtime-source-lock.json').read_text())
    material = output/'materials';material.mkdir()
    node = fetch(lock['node']['url'],lock['node']['sha256'],cache/'downloads')
    import shutil
    shutil.copyfile(node,material/('bookorbit-node-v'+lock['node']['version']+'-linux-x64.tar.xz'))
    atomic = fetch(lock['libatomic']['url'],lock['libatomic']['sha256'],cache/'downloads')
    binary = deb_member(atomic,lock['libatomic']['member'])
    if hashlib.sha256(binary).hexdigest() != lock['libatomic']['binarySha256']:raise ValueError('Runtime library binary differs')
    (material/'bookorbit-libatomic.so.1').write_bytes(binary)
    module('source-build').build(ROOT,output/'source',cache/'source',docker)
    support_inputs = ['support-runtime-lock.json', 'support-toolchain-lock.json', 'support-apt.sources', 'Support.Dockerfile', 'prepare-support.sh', 'collect-support.py', 'patch-poppler.py', 'build-poppler.sh', 'support-abi.py', 'build-support.py']
    support_key = hashlib.sha256(b''.join(name.encode()+b'\0'+(HERE/name).read_bytes() for name in support_inputs)).hexdigest()
    support = cache/('support-'+support_key)
    if not support.exists():module('build-support').build(HERE,support,docker)
    if module('lock-support-inputs').freeze(support) != json.loads((HERE/'support-runtime-lock.json').read_text()):
        raise ValueError('Support runtime cache differs from pinned package inputs')
    module('stage-application-payload').stage(None,material,output/'application',docker,output/'source')
    module('attach-support').attach(output/'application',support/'support',output/'support')
    auxiliary = lock['auxiliary']['tomato']
    downloader = fetch(auxiliary['url'],auxiliary['sha256'],cache/'downloads')
    module('attach-auxiliary').attach(output/'support',downloader,output/'payload')
    result = {'sourceCommit':data['tagCommit'],'tag':data['tag'],'payload':str(output/'payload'),'spkBuilt':False,'publicDistribution':False}
    if acceptance:
        acceptance = pathlib.Path(acceptance).resolve(strict=True)
        if not public:raise ValueError('Stable package assembly requires the public-release readiness gate')
        review = json.loads((acceptance/'public-distribution.json').read_text())
        if review.get('sourceCommit') != data['tagCommit'] or review.get('publicDistributionReady') is not True:
            raise ValueError('Matching public distribution evidence is required')
        inventory_sha = digest((output/'payload').with_suffix('.inventory.json'))
        if review.get('payloadInventorySha256') != inventory_sha:raise ValueError('Rebuilt payload differs from reviewed public distribution inputs')
        version,revision = data['packageVersion'].split('-')
        module('build-acceptance-spk').build(output/'payload',acceptance/'native-lifecycle.json',output/'package',int(revision),
            private_stable_report=acceptance/'private-stable-readiness.json',schema_upgrade_report=acceptance/'schema-upgrade.json',application_version=version)
        packaged = json.loads((output/'package'/'acceptance-build.json').read_text())
        if packaged.get('publicRedistributionApproved') is not True:
            raise ValueError('Assembled package still has private distribution policy')
        result.update(spkBuilt=True,publicDistribution=True)
    (output/'platform-build.json').write_text(json.dumps(result,indent=2)+'\n')
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--tag', help='Local custom tag for application source builds')
    source.add_argument('--manifest', help='Platform-reviewed release manifest')
    parser.add_argument('--cache')
    parser.add_argument('--output')
    parser.add_argument('--docker', default='docker')
    parser.add_argument('--acceptance')
    parser.add_argument('--public', action='store_true')
    parser.add_argument('--plan', action='store_true')
    args = parser.parse_args()
    if args.tag and (args.public or args.acceptance):
        parser.error('Public distribution requires a reviewed manifest and matching evidence')
    if not args.plan and not (args.cache and args.output):
        parser.error('Building requires --cache and --output')
    manifest = source_tag(args.tag) if args.tag else args.manifest
    result = plan(manifest, args.public) if args.plan else build(
        manifest, args.cache, args.output, args.docker, args.acceptance, args.public)
    print(json.dumps(result, ensure_ascii=False))
