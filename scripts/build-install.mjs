// Builds the setup wizard's install package (src/cloud/install.ts) into dist/ui/_install/: the bundled Worker, and a
// list of the screens' files with the hashes Cloudflare's upload asks for (BLAKE3 of the base64 contents plus the
// extension, the first 32 hex digits, as wrangler does). Run after `npm run build:ui`; `npm run cloud:deploy` does.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { blake3 } from '@noble/hashes/blake3.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

const root = path.resolve(import.meta.dirname, '..');
const ui = path.join(root, 'dist/ui');
const out = path.join(ui, '_install');
if (!fs.existsSync(path.join(ui, 'index.html'))) throw new Error('Build the screens first: npm run build:ui');

// wrangler.jsonc, without its comment lines.
const config = JSON.parse(fs.readFileSync(path.join(root, 'wrangler.jsonc'), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n'));

// The Worker, bundled exactly as `wrangler deploy` would.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-install-'));
execFileSync(process.execPath, [path.join(root, 'node_modules/wrangler/bin/wrangler.js'), 'deploy', '--dry-run', '--outdir', tmp], {
  cwd: root, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG: 'error' },
});
const worker = fs.readFileSync(path.join(tmp, 'worker.js'));
fs.rmSync(tmp, { recursive: true, force: true });

// The screens' files. _headers is settings, not a file; the install package itself is not copied to a firm's copy.
const SKIP = new Set(['_headers', '_redirects', '.assetsignore']);
const files = {};
for (const rel of fs.readdirSync(ui, { recursive: true })) {
  const p = String(rel).split(path.sep).join('/');
  if (p === '_install' || p.startsWith('_install/') || SKIP.has(p)) continue;
  const abs = path.join(ui, p);
  if (!fs.statSync(abs).isFile()) continue;
  const b64 = fs.readFileSync(abs).toString('base64');
  files[`/${p}`] = { hash: bytesToHex(blake3(utf8ToBytes(b64 + path.extname(p).slice(1)))).slice(0, 32), size: fs.statSync(abs).size };
}

const headers = path.join(ui, '_headers');
const migrations = config.migrations ?? [];
let sha = '';
try { sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root }).toString().trim(); } catch { /* not a git checkout */ }
const pkg = {
  version: `${JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version}${sha ? `+${sha}` : ''}`,
  compatibility_date: config.compatibility_date,
  compatibility_flags: config.compatibility_flags ?? [],
  migrations: { new_tag: migrations.at(-1)?.tag, steps: migrations.map(({ tag, ...step }) => step) },
  bindings: [
    ...(config.durable_objects?.bindings ?? []).map((b) => ({ name: b.name, type: 'durable_object_namespace', class_name: b.class_name })),
    ...(config.ai ? [{ name: config.ai.binding, type: 'ai' }] : []),
    ...(config.version_metadata ? [{ name: config.version_metadata.binding, type: 'version_metadata' }] : []),
    { name: config.assets.binding, type: 'assets' },
  ],
  assets_config: {
    not_found_handling: config.assets.not_found_handling,
    run_worker_first: config.assets.run_worker_first,
    ...(fs.existsSync(headers) ? { _headers: fs.readFileSync(headers, 'utf8') } : {}),
  },
  crons: config.triggers?.crons ?? [],
  files,
};
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'worker.js'), worker);
fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(pkg));
console.log(`Install package ${pkg.version}: Worker ${(worker.length / 1024).toFixed(0)} KB, ${Object.keys(files).length} screen files.`);
