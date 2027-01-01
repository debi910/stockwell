// Builds the Stockwell Lite installer, release-lite/Stockwell-Lite-Setup.exe: the same Windows app, built with
// STOCKWELL_EDITION=lite (main PC and one second PC, no Stockwell Cloud, the basic Ask Stockwell that works on the PC).
// Its own app id, name and data folder, so Lite and the full Stockwell can sit side by side on one PC.
// Usage: npm run dist:lite            (Windows installer, on Windows)
//        npm run dist:lite -- --linux (an unpacked Linux build, only to try the app on a Linux machine)
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import builder from 'electron-builder';

process.env.STOCKWELL_EDITION = 'lite';
execSync('npm run build', { stdio: 'inherit', env: process.env });

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const linux = process.argv.includes('--linux');
await builder.build({
  targets: linux ? builder.Platform.LINUX.createTarget('dir') : builder.Platform.WINDOWS.createTarget(),
  publish: 'never',
  config: {
    ...pkg.build,
    appId: 'in.stockwell.lite',
    productName: 'Stockwell Lite',
    extraMetadata: { name: 'stockwell-lite', productName: 'Stockwell Lite', description: 'Billing, accounts and stock for a distributorship, on one or two office PCs. No internet needed.' },
    artifactName: 'Stockwell-Lite-Setup.${ext}',
    nsis: { ...pkg.build.nsis, shortcutName: 'Stockwell Lite' },
    directories: { output: 'release-lite' },
  },
});
