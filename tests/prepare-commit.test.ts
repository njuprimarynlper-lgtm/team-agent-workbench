import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('../scripts/prepare-commit.mjs', import.meta.url));
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
function fixture(eol = '\n') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-prepare-commit-'));
  const write = (file: string, value: unknown) => fs.writeFileSync(path.join(root, file), (JSON.stringify(value, null, 2) + '\n').replace(/\n/g, eol));
  const read = (file: string) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
  fs.mkdirSync(path.join(root, 'src/offline/windows-x64'), { recursive: true });
  write('package.json', { name: 'fixture', version: '0.7.9', scripts: { check: 'example' } });
  write('package-lock.json', { name: 'fixture', version: '0.7.9', lockfileVersion: 3, packages: { '': { version: '0.7.9' }, 'node_modules/example': { version: '9.8.7' } } });
  write('src/offline/windows-x64/manifest.json', { format: 1, packageLockSha256: sha(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')), untouched: 'preserve' });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  git('init', '-q'); git('add', '.'); git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'core.hooksPath=', 'commit', '-qm', 'fixture');
  const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8' });
  return { root, write, read, run, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('preview is read-only; preparation bumps once, preserves dependencies and refreshes the exact lock checksum', () => {
  const f = fixture('\r\n');
  try {
    const before = fs.readFileSync(path.join(f.root, 'package-lock.json'));
    const preview = f.run('--dry-run'); assert.equal(preview.status, 0, preview.stderr); assert.equal(JSON.parse(preview.stdout).version, '0.7.10');
    assert.equal(f.read('package.json').version, '0.7.9'); assert.deepEqual(fs.readFileSync(path.join(f.root, 'package-lock.json')), before);
    const applied = f.run(); assert.equal(applied.status, 0, applied.stderr); assert.equal(f.read('package.json').version, '0.7.10');
    const lock = f.read('package-lock.json'); assert.equal(lock.version, '0.7.10'); assert.equal(lock.packages[''].version, '0.7.10'); assert.equal(lock.packages['node_modules/example'].version, '9.8.7');
    const lockBytes = fs.readFileSync(path.join(f.root, 'package-lock.json'), 'utf8'); assert(lockBytes.includes('\r\n')); assert(!/(?<!\r)\n/.test(lockBytes));
    const manifest = f.read('src/offline/windows-x64/manifest.json'); assert.equal(manifest.packageLockSha256, sha(lockBytes)); assert.equal(manifest.untouched, 'preserve');
    const repeated = f.run(); assert.equal(repeated.status, 0, repeated.stderr); assert.deepEqual(JSON.parse(repeated.stdout).changedFiles, []); assert.equal(f.read('package.json').version, '0.7.10');
    assert.equal(f.run('--check').status, 0);
  } finally { f.cleanup(); }
});

test('a manually bumped batch is repaired without another increment; check failures do not modify metadata', () => {
  const f = fixture();
  try {
    f.write('package.json', { name: 'fixture', version: '0.7.10' });
    const previous = fs.readFileSync(path.join(f.root, 'package-lock.json'));
    assert.notEqual(f.run('--check').status, 0); assert.deepEqual(fs.readFileSync(path.join(f.root, 'package-lock.json')), previous);
    const repaired = f.run(); assert.equal(repaired.status, 0, repaired.stderr); assert.equal(JSON.parse(repaired.stdout).version, '0.7.10'); assert.equal(f.run('--check').status, 0);
  } finally { f.cleanup(); }
});

test('invalid or older versions and malformed metadata fail before any writes', () => {
  const f = fixture();
  try {
    const originalLock = fs.readFileSync(path.join(f.root, 'package-lock.json'));
    for (const version of ['bad', '0.7.8']) {
      f.write('package.json', { name: 'fixture', version }); assert.notEqual(f.run().status, 0); assert.deepEqual(fs.readFileSync(path.join(f.root, 'package-lock.json')), originalLock);
    }
    f.write('package.json', { name: 'fixture', version: '0.7.9' }); f.write('package-lock.json', { version: '0.7.9', packages: {} });
    const originalPackage = fs.readFileSync(path.join(f.root, 'package.json')); assert.notEqual(f.run().status, 0); assert.deepEqual(fs.readFileSync(path.join(f.root, 'package.json')), originalPackage);
  } finally { f.cleanup(); }
});

test('staged checks reject missing batch bumps and stale staged metadata, and read the index rather than working files', () => {
  const f = fixture();
  const git = (...args: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd: f.root, stdio: 'pipe' });
  try {
    assert.notEqual(f.run('--check', '--staged').status, 0);
    assert.equal(f.run().status, 0);
    git('add', 'package.json');
    assert.notEqual(f.run('--check', '--staged').status, 0);
    git('add', 'package-lock.json', 'src/offline/windows-x64/manifest.json');
    const checked = f.run('--check', '--staged'); assert.equal(checked.status, 0, checked.stderr);
    f.write('package.json', { name: 'fixture', version: '0.7.11' });
    assert.notEqual(f.run('--check').status, 0);
    assert.equal(f.run('--check', '--staged').status, 0);
  } finally { f.cleanup(); }
});
