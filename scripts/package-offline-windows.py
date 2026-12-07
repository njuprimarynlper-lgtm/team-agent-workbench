"""Prepare the Windows offline archives from verified release files and an npm cache."""

import argparse
import base64
import hashlib
import json
from pathlib import Path
import re
import shutil
import tarfile
import zipfile


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / 'src/offline/windows-x64'


def file_hash(file, algorithm='sha256'):
    digest = hashlib.new(algorithm)
    with file.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def supports(values, target):
    return not values or (
        '!' + target not in values
        and (target in values or 'any' in values or all(value.startswith('!') for value in values))
    )


def build_npm_archive(packages, cache, output):
    selected = [
        (location, item) for location, item in packages.items()
        if location and supports(item.get('os'), 'win32') and supports(item.get('cpu'), 'x64')
    ]
    cached = {}
    for location, item in selected:
        if not item.get('integrity') or not item.get('resolved', '').startswith('https://'):
            raise ValueError(f'Expected a locked HTTPS tarball with integrity: {location}')
        algorithm, encoded = item['integrity'].split()[0].split('-', 1)
        digest = base64.b64decode(encoded, validate=True).hex()
        relative = f'_cacache/content-v2/{algorithm}/{digest[:2]}/{digest[2:4]}/{digest[4:]}'
        if relative not in cached:
            file = cache / relative
            if not file.is_file() or file_hash(file, algorithm) != digest:
                raise ValueError(f'Missing or invalid cached package: {location}. Populate the cache with npm ci first.')
            cached[relative] = file

    with tarfile.open(output, 'w:gz', compresslevel=3) as archive:
        for relative, file in sorted(cached.items()):
            archive.add(file, arcname=relative, recursive=False)
    return len(selected)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--node-archive', type=Path, required=True)
    parser.add_argument('--node-checksums', type=Path, required=True)
    parser.add_argument('--electron-archive', type=Path, required=True)
    parser.add_argument('--npm-cache', type=Path, required=True)
    args = parser.parse_args()

    lock_path = ROOT / 'package-lock.json'
    packages = json.loads(lock_path.read_text(encoding='utf-8'))['packages']
    node_match = re.fullmatch(r'node-v(\d+\.\d+\.\d+)-win-x64\.zip', args.node_archive.name)
    if not node_match:
        raise ValueError('Use the official Node.js x64 ZIP.')
    node_version = node_match[1]
    node_checksum = re.search(
        rf'^([a-f0-9]{{64}})\s+\*?{re.escape(args.node_archive.name)}\s*$',
        args.node_checksums.read_text(encoding='utf-8'), re.M,
    )
    node_hash = file_hash(args.node_archive)
    if not node_checksum or node_hash != node_checksum[1]:
        raise ValueError('Node.js release SHA-256 mismatch')

    electron_version = packages['node_modules/electron']['version']
    electron_name = f'electron-v{electron_version}-win32-x64.zip'
    electron_checksums = json.loads((ROOT / 'node_modules/electron/checksums.json').read_text(encoding='utf-8'))
    electron_hash = file_hash(args.electron_archive)
    if args.electron_archive.name != electron_name or electron_hash != electron_checksums.get(electron_name):
        raise ValueError('Electron ZIP does not match the locked package checksums')

    with zipfile.ZipFile(args.node_archive) as archive:
        npm_version = json.loads(archive.read(f'node-v{node_version}-win-x64/node_modules/npm/package.json'))['version']
    with zipfile.ZipFile(args.electron_archive) as archive:
        with archive.open('electron.exe') as exe:
            digest = hashlib.sha256()
            for block in iter(lambda: exe.read(1024 * 1024), b''):
                digest.update(block)
            electron_exe_hash = digest.hexdigest()

    OUTPUT.mkdir(parents=True, exist_ok=True)
    npm_archive = OUTPUT / 'npm-cache.tar.gz'
    pending_archive = npm_archive.with_suffix('.pending')
    count = build_npm_archive(packages, args.npm_cache, pending_archive)
    for archive in (args.node_archive, args.electron_archive):
        target = OUTPUT / archive.name
        if archive.resolve() != target.resolve():
            shutil.copyfile(archive, target)
    pending_archive.replace(npm_archive)

    manifest = {
        'format': 1,
        'platform': 'win32-x64',
        'nodeVersion': node_version,
        'npmVersion': npm_version,
        'electronVersion': electron_version,
        'npmPackageCount': count,
        'packageLockSha256': file_hash(lock_path),
        'nodeArchiveSha256': node_hash,
        'electronArchiveSha256': electron_hash,
        'electronExecutableSha256': electron_exe_hash,
        'npmCacheSha256': file_hash(npm_archive),
        'nodeSource': f'https://nodejs.org/dist/v{node_version}/{args.node_archive.name}',
        'electronSource': f'https://github.com/electron/electron/releases/download/v{electron_version}/{electron_name}',
    }
    (OUTPUT / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    print(f'Windows offline bundle: Node.js {node_version}, npm {npm_version}, Electron {electron_version}, {count} packages')


if __name__ == '__main__':
    main()
