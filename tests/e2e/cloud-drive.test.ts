// "Connect Google Drive", as a firm that set Stockwell up by itself would use it: no GitHub, no backup key typed
// anywhere, only Google's sign-in keys switched on. Runs inside Cloudflare's runtime on this computer
// (`npm run test:cloud`) against a stand-in for Google.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from './server';
import { startFakeServices, type FakeServices } from '../fakes/backupServices';
import { unpackSnapshot } from '../../src/server/snapshot';

let srv: TestServer;
let fake: FakeServices;
let browser: Browser;
const C = '100000';

async function req(path: string, o: { method?: string; body?: unknown; cookie?: string } = {}) {
  const r = await fetch(srv.base + path, {
    method: o.method ?? (o.body === undefined ? 'GET' : 'POST'),
    redirect: 'manual',
    headers: { 'content-type': 'application/json', origin: srv.base, 'x-stockwell-company': C, ...(o.cookie ? { cookie: o.cookie } : {}) },
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
  });
  const text = await r.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: r.status, body, location: r.headers.get('location') ?? '' };
}
async function cookieFor(name: string, password: string) {
  const r = await fetch(srv.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-stockwell-company': C }, body: JSON.stringify({ name, password }) });
  return r.headers.getSetCookie()[0].split(';')[0];
}
/** Follows Google's sign-in as the browser would, and returns where Stockwell sends the person back to. */
async function signIn(url: string, deny = false) {
  const google = await fetch(url + (deny ? '&deny=1' : ''), { redirect: 'manual' });
  const callback = google.headers.get('location')!;
  const back = await fetch(callback, { redirect: 'manual' });
  return new URL(back.headers.get('location')!, srv.base);
}

describe.runIf(onCloud)('Connect Google Drive', () => {
  let owner: string, manager: string, op: string;
  beforeAll(async () => {
    fake = await startFakeServices();
    // A firm's own Stockwell: only Google's sign-in keys (and the stand-in's addresses), nothing else.
    const { GDRIVE_CLIENT_ID, GDRIVE_CLIENT_SECRET, GOOGLE_TOKEN_URL, GDRIVE_API, GOOGLE_AUTH_URL, GOOGLE_REVOKE_URL } = fake.vars as Record<string, string>;
    srv = await startServer({ name: 'cloud-drive', company: 'Samal Distributors', vars: { GDRIVE_CLIENT_ID, GDRIVE_CLIENT_SECRET, GOOGLE_TOKEN_URL, GDRIVE_API, GOOGLE_AUTH_URL, GOOGLE_REVOKE_URL } });
    owner = await cookieFor(CLOUD_OWNER.name, CLOUD_OWNER.password);
    await req('/api/users', { body: { name: 'Mina', role: 'manager', password: 'mina-pass-1' }, cookie: owner });
    await req('/api/users', { body: { name: 'Ravi', role: 'operator', password: 'ravi-pass-1' }, cookie: owner });
    manager = await cookieFor('Mina', 'mina-pass-1');
    op = await cookieFor('Ravi', 'ravi-pass-1');
    browser = await chromium.launch();
  }, 120_000);
  afterAll(async () => { await browser?.close(); await srv?.close(); await fake?.close(); });

  it('says no copy leaves Cloudflare yet, and offers the button', async () => {
    const st = (await req('/api/backup/status', { cookie: owner })).body;
    expect(st.set_up).toBe(false);
    expect(st.drive).toMatchObject({ available: true, connected: false });
  });

  it('keeps a Billing operator away from it', async () => {
    expect((await req('/api/drive/start', { body: {}, cookie: op })).status).toBe(403);
    expect((await req('/api/backup/key', { cookie: op })).status).toBe(403);
  });

  it('connects with one click and one Google sign-in, from the screen', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    await ctx.addInitScript(() => { try { localStorage.setItem('stockwell-owner-start', 'gateway'); localStorage.setItem('stockwell-backup-setup-later', '9999-12-31'); } catch { /* */ } });
    await ctx.addCookies([{ name: owner.split('=')[0], value: owner.split('=')[1], url: srv.base, httpOnly: true, secure: true, sameSite: 'Strict' }]);
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => { throw e; });
    await page.goto(srv.base);
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
    await page.keyboard.press('u');
    await page.getByRole('button', { name: 'Connect Google Drive' }).click();
    // Google's page (the stand-in says yes at once), then back to Stockwell with the news.
    await page.getByText("Google Drive connected. Tonight's backup goes there.").waitFor();
    expect(new URL(page.url()).search).toBe('');
    expect(fake.drive.lastAuth).toMatchObject({ access_type: 'offline', prompt: 'consent', redirect_uri: `${srv.base}/api/drive/callback` });
    await ctx.close();
    const st = (await req('/api/backup/status', { cookie: owner })).body;
    expect(st.drive).toMatchObject({ connected: true, email: 'samal.distributors@gmail.com', by: CLOUD_OWNER.name });
    expect(st.set_up).toBe(true);
  });

  it('sends the backup there, locked with a key Stockwell made itself, which the Owner can see and use', async () => {
    const run = await req('/api/backup', { body: { drill: true }, cookie: owner });
    expect(run.status).toBe(200);
    expect(run.body.places.map((p: any) => [p.place, p.ok])).toEqual([['Google Drive', true]]);
    expect(run.body.drill.ok).toBe(true);
    const key = (await req('/api/backup/key', { cookie: owner })).body.key;
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect((await req('/api/backup/key', { cookie: owner })).body.key).toBe(key);
    const file = [...fake.drive.files.values()].find((f: any) => f.name.startsWith('stockwell-100000-'))!;
    const snap = await unpackSnapshot(new Uint8Array(file.bytes), key);
    expect(snap.company.name).toBe('Samal Distributors');
    await expect(unpackSnapshot(new Uint8Array(file.bytes), 'f'.repeat(64))).rejects.toThrow();
  });

  it('refuses a sign-in pass used twice, a late one, and a "Deny" on Google\'s page', async () => {
    const start = (await req('/api/drive/start', { body: {}, cookie: manager })).body.url as string;
    const denied = await signIn(start, true);
    expect(denied.searchParams.get('drive')).toBe('failed');
    expect(denied.searchParams.get('why')).toBe('denied');
    const state = new URL(start).searchParams.get('state')!;
    const again = await fetch(`${srv.base}/api/drive/callback?code=fake-code&state=${state}`, { redirect: 'manual' });
    expect(new URL(again.headers.get('location')!, srv.base).searchParams.get('why')).toBe('late');
    const forged = await fetch(`${srv.base}/api/drive/callback?code=fake-code&state=${'a'.repeat(48)}`, { redirect: 'manual' });
    expect(new URL(forged.headers.get('location')!, srv.base).searchParams.get('drive')).toBe('failed');
    // A link made by someone else cannot put its own words on the screen: only Stockwell's fixed text shows.
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    await ctx.addCookies([{ name: owner.split('=')[0], value: owner.split('=')[1], url: srv.base, httpOnly: true, secure: true, sameSite: 'Strict' }]);
    const page = await ctx.newPage();
    await page.goto(`${srv.base}/?drive=failed&why=${encodeURIComponent('Your account is locked. Call 99999 99999')}`);
    await page.getByText('Google Drive was not connected.').first().waitFor();
    expect(await page.innerText('body')).not.toContain('99999');
    await page.goto(`${srv.base}/?drive=connected&email=${encodeURIComponent('Call 88888 88888')}`);
    await page.getByText('Google Drive connected.').first().waitFor();
    expect(await page.innerText('body')).not.toContain('88888');
    await ctx.close();
    // Still connected to the first account.
    expect((await req('/api/backup/status', { cookie: owner })).body.drive.connected).toBe(true);
  });

  it('lets a Manager reconnect, and the Owner disconnect (Google is told too)', async () => {
    const start = (await req('/api/drive/start', { body: {}, cookie: manager })).body.url as string;
    expect((await signIn(start)).searchParams.get('drive')).toBe('connected');
    expect((await req('/api/backup/status', { cookie: owner })).body.drive.by).toBe('Mina');
    expect((await req('/api/drive/disconnect', { body: {}, cookie: owner })).status).toBe(200);
    expect(fake.drive.revoked).toBe(1);
    const st = (await req('/api/backup/status', { cookie: owner })).body;
    expect(st.drive.connected).toBe(false);
    expect(st.set_up).toBe(false);
  });
});
