// Lighthouse on the login page, the logged-in start page, the Owner's phone page and the public front page,
// on Stockwell Cloud run locally (Wrangler). Not a vitest file:
//   STOCKWELL_E2E_TARGET=cloud npx tsx tests/agents/final/screens/lighthouse.script.ts
// Needs: npm i --prefix /tmp/tools/screens lighthouse@12 ; Chromium at /opt/pw-browsers/chromium.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, freePort, runWrangler, CLOUD_OWNER } from '../../../e2e/server';
import { seed } from './helpers';

const OUT = '/tmp/final-screens/lighthouse';
fs.mkdirSync(OUT, { recursive: true });
const LH = '/tmp/tools/screens/node_modules/.bin/lighthouse';
const srv = await startServer({ name: 'final-lh', company: 'Utkal Distributors' });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'final-lh-console-'));
const cport = await freePort();
const con = await runWrangler(path.join(dir, 'console'), cport, { CONSOLE_PASSWORD: 'console-pass-123456' }, { config: 'wrangler.console.jsonc', ready: '/' });
const summary: Record<string, any> = {};
try {
  await seed(srv);
  const r = await fetch(srv.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-stockwell-company': '100000' }, body: JSON.stringify(CLOUD_OWNER) });
  const cookie = r.headers.getSetCookie()[0].split(';')[0];
  const runs: [string, string, string[]][] = [
    ['login-desktop', srv.base + '/', ['--preset=desktop']],
    ['start-after-login-desktop', srv.base + '/', ['--preset=desktop', `--extra-headers=${JSON.stringify({ Cookie: cookie })}`]],
    ['phone-page-mobile', srv.base + '/m', []],
    ['phone-page-mobile-logged-in', srv.base + '/m', [`--extra-headers=${JSON.stringify({ Cookie: cookie })}`]],
    ['front-page-mobile', `http://localhost:${cport}/`, []],
    ['front-page-desktop', `http://localhost:${cport}/`, ['--preset=desktop']],
  ];
  for (const [name, url, extra] of runs) {
    const file = path.join(OUT, `${name}.json`);
    try {
      execFileSync(LH, [url, '--output=json', `--output-path=${file}`, '--quiet', '--chrome-flags=--headless=new --no-sandbox', '--only-categories=performance,accessibility,best-practices', ...extra],
        { env: { ...process.env, CHROME_PATH: '/opt/pw-browsers/chromium' }, stdio: 'pipe', timeout: 180_000 });
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      const a = j.audits;
      summary[name] = {
        perf: Math.round(j.categories.performance.score * 100), a11y: Math.round(j.categories.accessibility.score * 100), bp: Math.round(j.categories['best-practices'].score * 100),
        FCP: a['first-contentful-paint'].displayValue, LCP: a['largest-contentful-paint'].displayValue, TBT: a['total-blocking-time'].displayValue, CLS: a['cumulative-layout-shift'].displayValue,
        bytes: a['total-byte-weight'].displayValue,
        failing: Object.values(a).filter((x: any) => x.score !== null && x.score < 0.9 && ['accessibility', 'best-practices'].some((c) => j.categories[c].auditRefs.some((r: any) => r.id === x.id && r.weight > 0))).map((x: any) => x.id),
      };
    } catch (e) { summary[name] = { error: String((e as Error).message).slice(0, 300) }; }
    console.log(name, JSON.stringify(summary[name]));
  }
} finally {
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
  await con.stop(); await srv.close();
}
