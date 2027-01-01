// Builds Stockwell Console's files into dist/console/: its own pages (src/console/public), and, for registering a new
// business from the front page, the firm's install package (dist/ui/_install, from `npm run build:install`) and the
// firm's screens it lists (dist/ui, under /_firm/). Only the console's own code reads those two; see src/console.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const ui = path.join(root, 'dist/ui');
const out = path.join(root, 'dist/console');
if (!fs.existsSync(path.join(ui, '_install', 'manifest.json'))) throw new Error('Build the install package first: npm run build:ui && npm run build:install');
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, 'src/console/public'), out, { recursive: true });
// Inter, the app's font, for the public pages and the console (served from the console's own address, no font service).
fs.mkdirSync(path.join(out, 'fonts'), { recursive: true });
for (const w of [400, 500, 600, 700]) fs.copyFileSync(path.join(root, `node_modules/@fontsource/inter/files/inter-latin-${w}-normal.woff2`), path.join(out, 'fonts', `inter-latin-${w}-normal.woff2`));
fs.cpSync(path.join(ui, '_install'), path.join(out, '_install'), { recursive: true });
fs.cpSync(ui, path.join(out, '_firm'), { recursive: true, filter: (src) => !path.relative(ui, src).startsWith('_install') && !/(^|[\\/])_(headers|redirects)$/.test(src) });
const count = (d) => fs.readdirSync(d, { recursive: true }).filter((f) => fs.statSync(path.join(d, String(f))).isFile()).length;
console.log(`Console files: ${count(out)} (${count(path.join(out, '_firm'))} of them the firm's screens).`);
