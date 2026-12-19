// The setup wizard (/install, src/cloud/install.ts), `npm run test:cloud`: a new firm pastes a Cloudflare install code
// and Stockwell is put on its own account. Cloudflare's API is a stand-in here that answers as the real one did in
// tests/live/install-trial.ts (which installs on a real account under a throwaway name and deletes it again); it keeps
// every request so the test can check what would reach Cloudflare. Then the new copy's first page, opened from the
// wizard's link, needs no setup key typed.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser } from 'playwright';
import { onCloud, startServer, type TestServer } from './server';

const TOKEN = 'cf_test_token_0123456789abcdefghijklmnopqrstuv';
const ACC = '0123456789abcdef0123456789abcdef';
interface Seen { method: string; url: string; auth: string; body: Buffer; type: string }

function standInCloudflare() {
  const seen: Seen[] = [];
  let subdomain = '';
  let script = false;
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const url = (req.url ?? '').replace(/^\/client\/v4/, '');
    seen.push({ method: req.method!, url, auth: String(req.headers.authorization ?? ''), body, type: String(req.headers['content-type'] ?? '') });
    const send = (status: number, result: unknown, errors: unknown[] = []) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: status < 400, errors, messages: [], result }));
    };
    const auth = String(req.headers.authorization ?? '');
    if (url.includes('/workers/assets/upload')) {
      // Uploads use the session's pass, not the firm's code; the last one answers the pass for the program.
      if (auth !== 'Bearer session-jwt') return send(401, null, [{ code: 10000, message: 'Authentication error' }]);
      return send(201, { jwt: 'completion-jwt' });
    }
    if (auth !== `Bearer ${TOKEN}`) return send(400, null, [{ code: 6003, message: 'Invalid request headers' }, { code: 6111, message: 'Invalid format for Authorization header' }]);
    if (url === '/accounts') return send(200, [{ id: ACC, name: "Mahapatra Traders's Account" }]);
    if (url === `/accounts/${ACC}/workers/subdomain` && req.method === 'GET') return subdomain ? send(200, { subdomain }) : send(404, null, [{ code: 10007, message: 'workers.api.error.subdomain_not_found' }]);
    if (url === `/accounts/${ACC}/workers/subdomain` && req.method === 'PUT') {
      const want = JSON.parse(body.toString()).subdomain;
      if (want === 'taken-name') return send(409, null, [{ code: 10032, message: 'Subdomain is already taken' }]);
      subdomain = want;
      return send(200, { subdomain });
    }
    if (url === `/accounts/${ACC}/workers/scripts/stockwell/settings`) return script ? send(200, { bindings: [] }) : send(404, null, [{ code: 10007, message: 'workers.api.error.script_not_found' }]);
    if (url === `/accounts/${ACC}/workers/scripts/stockwell/assets-upload-session`) {
      const files = Object.values(JSON.parse(body.toString()).manifest) as { hash: string }[];
      const hashes = files.map((f) => f.hash);
      return send(200, { jwt: 'session-jwt', buckets: [hashes.slice(0, 20), hashes.slice(20, 40), hashes.slice(40)].filter((x) => x.length) });
    }
    if (url === `/accounts/${ACC}/workers/scripts/stockwell` && req.method === 'PUT') { script = true; return send(200, { id: 'stockwell' }); }
    if (url === `/accounts/${ACC}/workers/scripts/stockwell/subdomain`) return send(200, { enabled: true, previews_enabled: false });
    if (url === `/accounts/${ACC}/workers/scripts/stockwell/schedules`) return send(200, { schedules: JSON.parse(body.toString()) });
    return send(404, null, [{ code: 7003, message: 'No route for that URI' }]);
  });
  return { server, seen };
}

describe.runIf(onCloud)('the setup wizard for a new firm', () => {
  let site: TestServer;
  let fresh: TestServer;
  let cf: ReturnType<typeof standInCloudflare>;
  let b: Browser;
  beforeAll(async () => {
    if (!fs.existsSync(path.resolve('dist/ui/_install/manifest.json'))) throw new Error('Run npm run build:install first (npm run test:cloud does).');
    cf = standInCloudflare();
    await new Promise<void>((r) => cf.server.listen(0, '127.0.0.1', () => r()));
    const api = `http://127.0.0.1:${(cf.server.address() as any).port}/client/v4`;
    fresh = await startServer({ name: 'install-new', company: '', bare: true });
    site = await startServer({ name: 'install-site', company: 'Samal Distributors', vars: { CF_API_BASE: api, INSTALL_READY_HOST: fresh.base } });
    b = await chromium.launch();
  }, 120_000);
  afterAll(async () => { await b?.close(); await site?.close(); await fresh?.close(); cf?.server.close(); });

  it('keeps the install package to itself', async () => {
    for (const p of ['/_install/manifest.json', '/_install/worker.js']) expect((await fetch(site.base + p)).status).toBe(404);
  });

  it('installs from a pasted code: makes the web address, sends the screens and the program, switches on the address and the nightly timer', async () => {
    const page = await b.newPage({ viewport: { width: 1366, height: 768 } });
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => { throw e; });
    await page.goto(site.base + '/install');
    await page.getByRole('heading', { name: 'Get Stockwell for your firm' }).waitFor();
    await page.getByLabel('Firm name').fill('Mahapatra Traders');
    // A wrong code is refused in plain words.
    await page.getByLabel('Install code').fill('not-the-right-code-0123456789abcdefgh');
    await page.getByRole('button', { name: 'Check the code' }).click();
    await page.getByRole('alert').filter({ hasText: 'Cloudflare did not accept this code' }).waitFor();
    await page.getByLabel('Install code').fill(TOKEN);
    await page.getByRole('button', { name: 'Check the code' }).click();
    // A new account has no workers.dev name yet: one is suggested from the firm's name.
    await page.getByLabel('Web address name').waitFor();
    expect(await page.getByLabel('Web address name').inputValue()).toBe('mahapatra-traders');
    await page.getByLabel('Web address name').fill('taken-name');
    await page.getByRole('button', { name: 'Install Stockwell' }).click();
    await page.getByRole('alert').filter({ hasText: 'already taken' }).waitFor();
    await page.getByLabel('Web address name').fill('mahapatra-traders');
    await page.getByRole('button', { name: 'Install Stockwell' }).click();
    const link = page.getByRole('link', { name: /^Open Stockwell/ });
    await link.waitFor();
    const href = await link.getAttribute('href');
    expect(href).toMatch(/^https:\/\/stockwell\.mahapatra-traders\.workers\.dev\/#setup=[A-Za-z0-9_-]{24}$/);
    const key = decodeURIComponent(href!.split('#setup=')[1]);
    expect(await page.locator('#key').innerText()).toBe(key);

    // What reached Cloudflare: the program with its parts and a setup key of its own, the screens by hash.
    const put = cf.seen.find((s) => s.method === 'PUT' && s.url === `/accounts/${ACC}/workers/scripts/stockwell`)!;
    expect(put.type).toMatch(/^multipart\/form-data/);
    const form = await new Response(new Uint8Array(put.body), { headers: { 'content-type': put.type } }).formData();
    const meta = JSON.parse(String(form.get('metadata')));
    expect(meta).toMatchObject({
      main_module: 'worker.js', compatibility_flags: ['nodejs_compat'],
      migrations: { new_tag: 'v1', steps: [{ new_sqlite_classes: ['CompanyBooks', 'Directory'] }] },
      assets: { jwt: 'completion-jwt', config: { not_found_handling: 'single-page-application' } },
    });
    expect(meta.bindings.map((x: any) => `${x.type}:${x.name}`).sort()).toEqual(['ai:AI', 'assets:ASSETS', 'durable_object_namespace:COMPANY', 'durable_object_namespace:DIRECTORY', 'secret_text:SETUP_KEY', 'version_metadata:CF_VERSION']);
    expect(meta.bindings.find((x: any) => x.name === 'SETUP_KEY').text).toBe(key);
    const worker = form.get('worker.js') as File;
    expect(worker.size).toBeGreaterThan(100_000);
    const uploads = cf.seen.filter((s) => s.url.includes('/workers/assets/upload'));
    expect(uploads.length).toBe(3);
    expect(uploads.every((u) => u.auth === 'Bearer session-jwt' && u.url.endsWith('?base64=true'))).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(path.resolve('dist/ui/_install/manifest.json'), 'utf8'));
    expect(Object.keys(manifest.files)).toContain('/index.html');
    expect(Object.keys(manifest.files).some((p) => p.startsWith('/_install'))).toBe(false);
    expect(cf.seen.some((s) => s.url.endsWith('/stockwell/subdomain') && JSON.parse(s.body.toString()).enabled === true)).toBe(true);
    expect(JSON.parse(cf.seen.find((s) => s.url.endsWith('/schedules'))!.body.toString())).toEqual([{ cron: '30 20 * * *' }, { cron: '5 * * * *' }]);
    // The firm's code went only to Cloudflare's API, never into what was installed.
    expect(put.body.includes(Buffer.from(TOKEN))).toBe(false);
    await page.close();
  });

  it('says where Stockwell is when it is already installed on the account', async () => {
    const r = await fetch(site.base + '/api/install/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
    expect(await r.json()).toMatchObject({ installed: true, url: 'https://stockwell.mahapatra-traders.workers.dev' });
  });

  it('asks only the new copy whether it is up, and the new copy opens on its first page without a setup key to type', async () => {
    const ask = (url: string) => fetch(site.base + '/api/install/ready', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url }) });
    expect((await ask('http://169.254.169.254')).status).toBe(400);
    expect(await (await ask(fresh.base)).json()).toEqual({ ready: true });
    const page = await b.newPage({ viewport: { width: 1366, height: 768 } });
    page.setDefaultTimeout(8000);
    await page.addInitScript(() => { try { localStorage.setItem('stockwell-backup-setup-later', '9999-12-31'); } catch { /* */ } });
    await page.goto(`${fresh.base}/#setup=${encodeURIComponent(fresh.setupKey!)}`);
    await page.getByText('Set up Stockwell for your firm').waitFor();
    expect(await page.locator('[aria-label="Setup key"]').count()).toBe(0);
    expect(new URL(page.url()).hash).toBe('');
    await page.locator('[aria-label="Name of the firm"]').fill('Mahapatra Traders');
    await page.locator('[aria-label="Owner name"]').fill('Mahapatra');
    await page.locator('[aria-label="Owner password"]').fill('firm-pass-123');
    await page.locator('[aria-label="Password again"]').fill('firm-pass-123');
    await page.keyboard.press('Enter');
    await page.getByRole('heading', { name: 'Today' }).waitFor();
    expect(await page.locator('.topbar .company').innerText()).toBe('Mahapatra Traders');
    await page.close();
  });
});
