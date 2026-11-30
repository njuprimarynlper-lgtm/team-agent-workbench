"""Assemble the Ubuntu 22.04 amd64 offline APT repository from an Ubuntu snapshot."""

from collections import defaultdict, deque
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
import lzma
from pathlib import Path
import re
import shutil
import subprocess
import tarfile


ROOT = Path(__file__).resolve().parents[1]
STAGE = ROOT / '.tmp/offline-dependency-sources/ubuntu'
OUTPUT = ROOT / 'src/offline/ubuntu-22.04-amd64'
SNAPSHOT = '20261128T000000Z'
BASE = f'https://snapshot.ubuntu.com/ubuntu/{SNAPSHOT}/'
MIRRORS = ('https://archive.ubuntu.com/ubuntu/', 'https://security.ubuntu.com/ubuntu/')
POCKETS = ('jammy', 'jammy-updates', 'jammy-security')
COMPONENTS = ('main', 'universe')
ROOT_PACKAGES = ('python3', 'openssh-server', 'openssh-client', 'acl', 'procps', 'passwd', 'systemd', 'supervisor')


def sha256(file):
    digest = hashlib.sha256()
    with file.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def fetch(relative, file, checksum=None):
    if file.is_file() and file.stat().st_size and (not checksum or sha256(file) == checksum):
        return
    temporary = file.with_suffix(file.suffix + '.pending')
    curl = shutil.which('curl.exe') or shutil.which('curl')
    if not curl:
        raise RuntimeError('curl is required to prepare the Ubuntu bundle')
    tls = ['--ssl-revoke-best-effort'] if Path(curl).name.lower() == 'curl.exe' else []
    # An archive mirror may serve the same pinned file faster than the snapshot.
    # Accept its bytes only when they match the snapshot's checksum.
    origins = (*MIRRORS, BASE) if relative.startswith('pool/') and checksum else (BASE,)
    errors = []
    for origin in origins:
        result = subprocess.run([
            curl, *tls, '--fail', '--silent', '--show-error', '--location', '--retry', '1',
            '--connect-timeout', '8', '--max-time', '45', '--output', str(temporary), origin + relative,
        ], capture_output=True, text=True, errors='replace')
        if result.returncode:
            errors.append(f'{origin}: {result.stderr.strip()}')
            continue
        if checksum and sha256(temporary) != checksum:
            errors.append(f'{origin}: snapshot SHA-256 mismatch')
            continue
        temporary.replace(file)
        return
    raise RuntimeError(f'Unable to download {relative}\n' + '\n'.join(errors))


def compare_part(a, b):
    # dpkg compares nondigits first, then numeric runs with leading zeros removed.
    def order(char):
        if char == '~':
            return -1
        if not char or char.isdigit():
            return 0
        return ord(char) if char.isalpha() else ord(char) + 256

    while a or b:
        while (a and not a[0].isdigit()) or (b and not b[0].isdigit()):
            a_order, b_order = order(a[:1]), order(b[:1])
            if a_order != b_order:
                return a_order - b_order
            a, b = a[1:], b[1:]
        a_run = re.match(r'\d*', a)[0]
        b_run = re.match(r'\d*', b)[0]
        a, b = a[len(a_run):], b[len(b_run):]
        a_run, b_run = a_run.lstrip('0'), b_run.lstrip('0')
        if len(a_run) != len(b_run):
            return len(a_run) - len(b_run)
        if a_run != b_run:
            return 1 if a_run > b_run else -1
    return 0


def compare_version(a, b):
    def parts(value):
        epoch, marker, remainder = value.partition(':')
        upstream, dash, revision = (remainder if marker else epoch).rpartition('-')
        return (int(epoch) if marker else 0, upstream if dash else revision, revision if dash else '0')

    a_epoch, a_upstream, a_revision = parts(a)
    b_epoch, b_upstream, b_revision = parts(b)
    return a_epoch - b_epoch or compare_part(a_upstream, b_upstream) or compare_part(a_revision, b_revision)


def package_index(pocket, component):
    release = STAGE / f'{pocket}.InRelease'
    fetch(f'dists/{pocket}/InRelease', release)
    index_path = f'{component}/binary-amd64/Packages.xz'
    checksums = release.read_text(encoding='utf-8').split('\nSHA256:\n', 1)[1]
    index_checksum = re.search(rf'^ ([a-f0-9]{{64}})\s+\d+\s+{re.escape(index_path)}$', checksums, re.M)
    if not index_checksum:
        raise ValueError(f'Missing Ubuntu index checksum: {pocket}/{index_path}')
    archive = STAGE / f'{pocket}-{component}.xz'
    fetch(f'dists/{pocket}/{index_path}', archive, index_checksum[1])
    return lzma.decompress(archive.read_bytes()).decode('utf-8').strip().split('\n\n')


def latest_packages():
    packages = {}
    for pocket in POCKETS:
        for component in COMPONENTS:
            for stanza in package_index(pocket, component):
                fields = dict(line.split(': ', 1) for line in stanza.splitlines() if ': ' in line and not line[0].isspace())
                if fields.get('Architecture') not in ('all', 'amd64'):
                    continue
                prior = packages.get(fields['Package'])
                if not prior or compare_version(fields['Version'], prior['Version']) > 0:
                    packages[fields['Package']] = {**fields, 'record': stanza}
    return packages


def dependency(value):
    match = re.fullmatch(r'\s*([a-z0-9][a-z0-9+.-]*)(?::(?:any|native|amd64))?(?:\s+\((<<|<=|=|>=|>>)\s+([^\s)]+)\))?\s*', value)
    if not match:
        raise ValueError(f'Unsupported Ubuntu package dependency: {value}')
    return match.groups()


def matches_version(actual, relation, required):
    if not relation:
        return True
    if not actual:
        return False
    result = compare_version(actual, required)
    return {'<<': result < 0, '<=': result <= 0, '=': result == 0, '>=': result >= 0, '>>': result > 0}[relation]


def closure(packages):
    providers = defaultdict(list)
    for name, package in sorted(packages.items()):
        for value in package.get('Provides', '').split(','):
            if value:
                alias, _, version = dependency(value)
                providers[alias].append((name, version))

    selected = {}
    pending = deque(ROOT_PACKAGES)
    while pending:
        name = pending.popleft()
        if name in selected:
            continue
        selected[name] = package = packages[name]
        for clause in (package.get('Pre-Depends', '') + ',' + package.get('Depends', '')).split(','):
            if not clause.strip():
                continue
            for alternate in clause.split('|'):
                required, relation, version = dependency(alternate)
                candidate = packages.get(required)
                choices = ([(required, candidate['Version'])] if candidate else []) + providers[required]
                viable = [choice for choice, actual in choices if matches_version(actual, relation, version)]
                if viable:
                    pending.append(next((choice for choice in viable if choice in selected), viable[0]))
                    break
            else:
                raise ValueError(f'Unresolved dependency for {name}: {clause}')
    return selected


def main():
    STAGE.mkdir(parents=True, exist_ok=True)
    OUTPUT.mkdir(parents=True, exist_ok=True)
    packages = closure(latest_packages())
    print(f'{len(packages)} Ubuntu packages selected', flush=True)
    debs = STAGE / 'debs'
    debs.mkdir(exist_ok=True)

    def download(package):
        name, item = package
        relative = item['Filename']
        filename = Path(relative).name
        if not relative.startswith('pool/') or not filename.endswith('.deb'):
            raise ValueError(f'Unexpected file in Ubuntu index: {relative}')
        file = debs / filename
        fetch(relative, file, item['SHA256'])
        if file.stat().st_size != int(item['Size']):
            raise ValueError(f'Incorrect package size: {filename}')
        return name, file

    with ThreadPoolExecutor(max_workers=8) as pool:
        files = dict(pool.map(download, sorted(packages.items())))

    repo_index = '\n\n'.join(
        re.sub(r'^Filename: .*$', f'Filename: pool/{files[name].name}', packages[name]['record'], flags=re.M)
        for name in sorted(packages)
    ) + '\n\n'
    archive_path = OUTPUT / 'apt-packages.tar.gz'
    pending = archive_path.with_suffix('.pending')
    with tarfile.open(pending, 'w:gz', compresslevel=3) as archive:
        index = repo_index.encode('utf-8')
        info = tarfile.TarInfo('Packages')
        info.size = len(index)
        info.mode = 0o644
        archive.addfile(info, io.BytesIO(index))
        for name in sorted(files):
            archive.add(files[name], arcname=f'pool/{files[name].name}', recursive=False)
    pending.replace(archive_path)
    (OUTPUT / 'SHA256SUMS').write_bytes(f'{sha256(archive_path)}  {archive_path.name}\n'.encode('ascii'))
    manifest = {
        'format': 1,
        'distribution': 'ubuntu-22.04',
        'architecture': 'amd64',
        'source': BASE,
        'downloadMirrors': MIRRORS,
        'requestedPackages': ROOT_PACKAGES,
        'packages': [
            {'name': name, 'version': packages[name]['Version'], 'architecture': packages[name]['Architecture'],
             'file': files[name].name, 'source': packages[name]['Filename'], 'sha256': packages[name]['SHA256']}
            for name in sorted(packages)
        ],
    }
    (OUTPUT / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    print(f'Ubuntu offline bundle: {len(files)} packages, {archive_path.stat().st_size} bytes')


if __name__ == '__main__':
    main()
