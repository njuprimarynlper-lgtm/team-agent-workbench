import { build } from 'esbuild';
import { mkdir, mkdtemp, copyFile, cp, readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { publishRuntimeAssets } from './build-assets.mjs';
import { adjustableFontSizes } from './font-size-css.mjs';
const require = createRequire(import.meta.url);
const version = JSON.parse(await readFile('package.json', 'utf8')).version;
const checkOnly = process.argv.includes('--check');
const outputRoot = checkOnly ? await mkdtemp(path.join(os.tmpdir(), 'workbench-build-check-')) : 'dist';
const fontSizePlugin = { name: 'workbench-font-size', setup(build) {
  build.onLoad({ filter: /\.css$/ }, async args => {
    if (!args.path.startsWith(path.resolve('src') + path.sep)) return;
    return { contents: adjustableFontSizes(await readFile(args.path, 'utf8')), loader: 'css' };
  });
} };
async function copyDependency(name, dest, sourceRequire = require, seen = new Set()) {
  if (seen.has(name)) return; seen.add(name);
  const jsonPath = sourceRequire.resolve(name + '/package.json'), dir = path.dirname(jsonPath), pkg = JSON.parse(await readFile(jsonPath, 'utf8'));
  await cp(dir, path.join(dest, 'node_modules', name), { recursive: true });
  for (const dependency of Object.keys(pkg.dependencies || {})) await copyDependency(dependency, dest, createRequire(jsonPath), seen);
}
async function offlineServerAssets() {
  const bundle = 'src/offline/ubuntu-22.04-amd64/';
  const archive = await readFile(bundle + 'apt-packages.tar.gz').catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!archive) return {};
  return {
    'apt-packages.tar.gz': archive,
    SHA256SUMS: await readFile(bundle + 'SHA256SUMS'),
    'install-offline-linux.sh': await readFile('install-offline-linux.sh'),
  };
}
for (const edition of ['user', 'admin']) {
  const out = path.join(outputRoot, edition); await mkdir(out, { recursive: true });
  const preload = await build({ entryPoints: [edition === 'user' ? 'src/main/preload.ts' : 'src/admin/preload.ts'], outfile: out + '/preload.cjs', write: false, bundle: true, platform: 'node', format: 'cjs', external: ['electron'], target: 'node22' });
  const renderer = await build({ entryPoints: [edition === 'user' ? 'src/renderer/main.tsx' : 'src/admin/renderer.tsx'], outdir: out, entryNames: 'renderer', chunkNames: 'chunk-[hash]', splitting: true, write: false, bundle: true, minify: true, platform: 'browser', format: 'esm', target: 'chrome130', loader: { '.css': 'css', '.woff2': 'file', '.woff': 'file', '.ttf': 'file' }, plugins: [fontSizePlugin] });
  const files = Object.fromEntries([...preload.outputFiles, ...renderer.outputFiles].map(file => [path.basename(file.path), file.contents]));
  files['index.html'] = await readFile('src/renderer/index.html');
  files['log-storage.cjs'] = await readFile('src/core/log-storage.cjs');
  if (edition === 'user') files['project-journal-worker.cjs'] = await readFile('src/core/project-journal-worker.cjs');
  if (edition === 'user') files['cursor-network.cjs'] = await readFile('src/core/cursor-network.cjs');
  if (edition === 'user') files['cursor-request-guard.cjs'] = await readFile('src/core/cursor-request-guard.cjs');
  if (edition === 'user') {
    files['workbench-results-skill.md'] = await readFile('skills/workbench-results/SKILL.md');
    files['workbench-results-client.mjs'] = await readFile('skills/workbench-results/scripts/client.mjs');
  }
  if (edition === 'user') {
    const worker=await build({entryPoints:['src/core/codex-desktop-worker.ts'],outfile:out+'/codex-desktop-worker.cjs',write:false,bundle:true,platform:'node',format:'cjs',target:'node22'});
    files['codex-desktop-worker.cjs']=worker.outputFiles[0].contents;
    const validate = await build({ entryPoints: ['src/core/toolbox-validate.cjs'], outfile: out + '/toolbox-validate.cjs', write: false, bundle: true, platform: 'node', format: 'cjs', target: 'node22' });
    files['toolbox-validate.cjs'] = validate.outputFiles[0].contents;
  }
  if (edition === 'admin') {
    const worker = await build({ entryPoints: ['src/admin/egress-worker.ts'], outfile: out + '/egress-worker.cjs', write: false, bundle: true, platform: 'node', format: 'cjs', target: 'node22' });
    files['egress-worker.cjs'] = worker.outputFiles[0].contents;
  }
  const offline = edition === 'admin' ? await offlineServerAssets() : {};
  const assets = await publishRuntimeAssets(out, { ...files, ...offline });
  const main = await build({ entryPoints: [edition === 'user' ? 'src/main/index.ts' : 'src/admin/main.ts'], outfile: out + '/main.cjs', write: false, bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron', 'ssh2', 'original-fs'], sourcemap: false, define: { __WORKBENCH_ASSETS__: JSON.stringify(assets) } });
  if (edition === 'admin') for (const name of ['acl_support.py', 'group_ops.py', 'usage.py', 'admin.py', 'content.py']) await copyFile('server/' + name, out + '/' + name);
  await copyDependency('ssh2', out);
  await writeFile(out + '/package.json', JSON.stringify({ name: 'team-agent-' + edition, version, description: 'Team Agent ' + edition, author: 'Team Agent Workbench', main: 'main.cjs', dependencies: { ssh2: '^1.17.0' } }, null, 2));
  // Keep conventional paths for release verification; running processes use assets/<hash>.
  for (const [name, content] of Object.entries(files)) await writeFile(path.join(out, name), content);
  // Publish the main entry only after all of its dependencies and assets are ready.
  const pending = out + '/main.' + process.pid + '.pending.cjs';
  await writeFile(pending, main.outputFiles[0].contents); await rename(pending, out + '/main.cjs');
}
console.log(checkOnly ? `Build verified in ${outputRoot}; running application files were not changed.` : 'Built isolated User and Admin applications.');
