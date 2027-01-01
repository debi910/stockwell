// The download links (website pages, the app's "Link an office PC" steps, Ask Stockwell's guide) must all point at
// the release that app-release.yml / lite-release.yml publish for the version in package.json.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { APP_VERSION, WINDOWS_APP_URL } from '../../src/core/downloads';
import { GUIDES } from '../../src/cloud/askGuides';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const page = (f: string) => fs.readFileSync(`src/console/public/${f}`, 'utf8');

describe('download links', () => {
  it('the app version matches package.json', () => {
    expect(APP_VERSION).toBe(pkg.version);
    expect(WINDOWS_APP_URL).toBe(`https://github.com/debi910/stockwell/releases/download/app-v${pkg.version}/Stockwell-Setup.exe`);
  });
  it('the installer file name is the one the release workflow uploads', () => {
    expect(pkg.build.artifactName).toBe('Stockwell-Setup.${ext}');
    expect(fs.readFileSync('.github/workflows/app-release.yml', 'utf8')).toContain('release/Stockwell-Setup.exe');
  });
  it('the Windows app page links only to this version', () => {
    const links = page('windows.html').match(/releases\/download\/[^"]+/g) ?? [];
    expect(links.length).toBeGreaterThan(0);
    for (const l of links) expect(l).toBe(`releases/download/app-v${pkg.version}/Stockwell-Setup.exe`);
    expect(page('windows.html')).toContain(`Version ${pkg.version}`);
  });
  it('the front page offers the Windows app beside the browser version', () => {
    expect(page('index.html')).toContain('href="./windows"');
  });
  it("Ask Stockwell's office PC guide gives the download address", () => {
    expect(GUIDES.find((g) => g.id === 'office_pc')!.steps.join(' ')).toContain(WINDOWS_APP_URL);
  });
});
