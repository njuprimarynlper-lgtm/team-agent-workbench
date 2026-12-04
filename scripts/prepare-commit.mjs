import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const started = performance.now();
const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('node scripts/prepare-commit.mjs [--dry-run | --check [--staged]]\nDefault: increment patch once per uncommitted batch and refresh lock SHA-256.');
  process.exit(0);
}

try {
  assert(args.every(arg => ['--dry-run', '--check', '--staged'].includes(arg)), 'Unknown argument; use --help');
  assert(!(args.includes('--dry-run') && args.includes('--check')), 'Choose --dry-run or --check');
  const staged = args.includes('--staged');
  assert(!staged || args.includes('--check'), '--staged requires --check');
  const files = ['package.json', 'package-lock.json', 'src/offline/windows-x64/manifest.json'];
  const gitText = spec => execFileSync('git', ['show', spec], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const original = files.map(file => staged ? gitText(':' + file) : fs.readFileSync(path.resolve(file), 'utf8'));
  const [pkg, lock, manifest] = original.map(text => JSON.parse(text));
  const parts = version => {
    assert(typeof version === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version), `Invalid version: ${version}`);
    const result = version.split('.').map(Number);
    assert(result.every(Number.isSafeInteger), 'Version exceeds safe integer range');
    return result;
  };
  const current = parts(pkg.version);
  const compare = (left, right) => { for (let i = 0; i < 3; i++) { if (left[i] !== right[i]) return Math.sign(left[i] - right[i]); } return 0; };
  const headParts = () => parts(JSON.parse(gitText('HEAD:package.json')).version);
  assert(typeof lock.packages?.['']?.version === 'string', 'Lock root package version is missing');
  assert(typeof manifest.packageLockSha256 === 'string', 'Offline lock checksum is missing');
  const sha = text => createHash('sha256').update(text, 'utf8').digest('hex');
  if (args.includes('--check')) {
    assert.equal(lock.version, pkg.version, 'Lock top-level version differs from package');
    assert.equal(lock.packages[''].version, pkg.version, 'Lock root version differs from package');
    assert.equal(manifest.packageLockSha256, sha(original[1]), 'Offline lock checksum differs');
    if (staged) assert(compare(current, headParts()) > 0, 'Stage a new batch version before committing');
    console.log(JSON.stringify({ mode: staged ? 'staged-check' : 'check', version: pkg.version, valid: true, elapsedMs: Math.round(performance.now() - started) }));
    process.exit(0);
  }

  const order = compare(current, headParts());
  assert(order >= 0, 'Working version is behind HEAD; check the branch before preparing a commit');
  if (order === 0) { current[2]++; assert(Number.isSafeInteger(current[2]), 'Patch exceeds safe integer range'); }
  const version = current.join('.');
  const replaceVersion = raw => raw.replace(/^(\s*"version"\s*:\s*")[^"]*(")/m, (_, a, b) => a + version + b);
  const packageText = replaceVersion(original[0]);
  const lockText = replaceVersion(original[1]).replace(/("packages"\s*:\s*\{\s*""\s*:\s*\{[\s\S]*?"version"\s*:\s*")[^"]*(")/, (_, a, b) => a + version + b);
  const checksum = sha(lockText);
  const manifestText = original[2].replace(/("packageLockSha256"\s*:\s*")[^"]*(")/, (_, a, b) => a + checksum + b);
  // Validate all proposed bytes before writing any file. Preserve existing formatting.
  assert.equal(JSON.parse(packageText).version, version);
  assert.equal(JSON.parse(lockText).version, version);
  assert.equal(JSON.parse(lockText).packages[''].version, version);
  assert.equal(JSON.parse(manifestText).packageLockSha256, checksum);
  const next = [packageText, lockText, manifestText];
  const changedFiles = files.filter((_, i) => next[i] !== original[i]);
  if (!args.includes('--dry-run')) {
    for (let i = 0; i < files.length; i++) assert.equal(fs.readFileSync(files[i], 'utf8'), original[i], `File changed during preparation: ${files[i]}`);
    for (let i = 0; i < files.length; i++) {
      if (next[i] === original[i]) continue;
      const temporary = files[i] + '.prepare-' + process.pid + '.tmp';
      try { fs.writeFileSync(temporary, next[i], 'utf8'); fs.renameSync(temporary, files[i]); }
      finally { fs.rmSync(temporary, { force: true }); }
    }
  }
  console.log(JSON.stringify({ mode: args.includes('--dry-run') ? 'dry-run' : 'prepare', version, alreadyBumped: order > 0, changedFiles, elapsedMs: Math.round(performance.now() - started) }));
} catch (error) {
  console.error(`Commit preparation failed: ${error.message}`);
  process.exitCode = 1;
}
