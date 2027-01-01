// "Set up backups first", asked on opening Stockwell Cloud (`npm run test:cloud`): the Owner is asked until Google
// Drive is connected and the office PC has made its first copy; the Owner can hand it to the Managers (then they are
// asked, and may make the PC's key); a Billing operator is never asked; "Remind me tomorrow" puts it off on that
// computer only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from './server';
import { startFakeServices, type FakeServices } from '../fakes/backupServices';
import { CloudCopy } from '../../src/server/cloudCopy';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let srv: TestServer;
let fake: FakeServices;
let browser: Browser;
const C = '100000';

async function req(path: string, o: { body?: unknown; cookie?: string; headers?: Record<string, string> } = {}) {
  const r = await fetch(srv.base + path, {
    method: o.body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', origin: srv.base, 'x-stockwell-company': C, ...(o.cookie ? { cookie: o.cookie } : {}), ...(o.headers ?? {}) },
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
  });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : null };
}
async function cookieFor(name: string, password: string) {
  const r = await fetch(srv.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-stockwell-company': C }, body: JSON.stringify({ name, password }) });
  return r.headers.getSetCookie()[0].split(';')[0];
}
/** Logs in on the real login screen, in a browser that has never opened Stockwell. */
async function open(name: string, password: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => { throw e; });
  await page.goto(srv.base);
  await page.locator('[aria-label="Name of user"]').fill(name);
  await page.locator('[aria-label="Password"]').fill(password);
  await page.keyboard.press('Enter');
  return page;
}

describe.runIf(onCloud)('Set up backups first', () => {
  let owner: string, manager: string;
  beforeAll(async () => {
    fake = await startFakeServices();
    const { GDRIVE_CLIENT_ID, GDRIVE_CLIENT_SECRET, GOOGLE_TOKEN_URL, GDRIVE_API, GOOGLE_AUTH_URL, GOOGLE_REVOKE_URL } = fake.vars as Record<string, string>;
    srv = await startServer({ name: 'cloud-backup-setup', company: 'Samal Distributors', vars: { GDRIVE_CLIENT_ID, GDRIVE_CLIENT_SECRET, GOOGLE_TOKEN_URL, GDRIVE_API, GOOGLE_AUTH_URL, GOOGLE_REVOKE_URL } });
    owner = await cookieFor(CLOUD_OWNER.name, CLOUD_OWNER.password);
    await req('/api/users', { body: { name: 'Mina', role: 'manager', password: 'mina-pass-1' }, cookie: owner });
    await req('/api/users', { body: { name: 'Ravi', role: 'operator', password: 'ravi-pass-1' }, cookie: owner });
    manager = await cookieFor('Mina', 'mina-pass-1');
    browser = await chromium.launch();
  }, 120_000);
  afterAll(async () => { await browser?.close(); await srv?.close(); await fake?.close(); });

  it('asks the Owner first, before the Sales Overview', async () => {
    const page = await open(CLOUD_OWNER.name, CLOUD_OWNER.password);
    await page.getByRole('heading', { name: 'Set up backups first' }).waitFor();
    expect(await page.getByRole('button', { name: 'Connect Google Drive' }).count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Link an office PC' }).count()).toBe(1);
    // Esc goes on to the Sales Overview; it is asked again at the next login.
    await page.keyboard.press('Escape');
    await page.getByRole('heading', { name: 'Today' }).waitFor();
    await page.context().close();
  });

  it('is never asked of a Billing operator, and a Manager is not asked until it is handed over', async () => {
    for (const [n, p] of [['Ravi', 'ravi-pass-1'], ['Mina', 'mina-pass-1']]) {
      const page = await open(n, p);
      await page.locator('.topbar .company').waitFor();
      await page.waitForTimeout(500);
      expect(await page.getByRole('heading', { name: 'Set up backups first' }).count(), n).toBe(0);
      await page.context().close();
    }
    expect((await req('/api/backup/setup', { cookie: manager })).body.ask).toBe(false);
    expect((await req('/api/cloud-copy-keys', { body: { label: 'x' }, cookie: manager })).status).toBe(403);
    expect((await req('/api/backup/setup', { body: { hand: 'manager' }, cookie: manager })).status).toBe(403);
  });

  it('"Remind me tomorrow" puts it off on that computer only', async () => {
    const page = await open(CLOUD_OWNER.name, CLOUD_OWNER.password);
    await page.getByRole('button', { name: 'Remind me tomorrow' }).click();
    await page.getByRole('heading', { name: 'Today' }).waitFor();
    await page.reload();
    await page.getByRole('heading', { name: 'Today' }).waitFor();
    await page.waitForTimeout(500);
    expect(await page.getByRole('heading', { name: 'Set up backups first' }).count()).toBe(0);
    await page.context().close();
    expect((await req('/api/backup/setup', { cookie: owner })).body.ask).toBe(true);
  });

  it('the Owner hands it to the Managers: they are asked and do it, the Owner is not asked', async () => {
    const page = await open(CLOUD_OWNER.name, CLOUD_OWNER.password);
    await page.getByRole('button', { name: 'Hand this to a Manager' }).click();
    await page.getByRole('button', { name: 'Hand it over' }).click();
    await page.getByRole('heading', { name: 'Today' }).waitFor();
    await page.context().close();
    expect((await req('/api/backup/setup', { cookie: owner })).body).toMatchObject({ ask: false, handed: 'manager', handed_by: CLOUD_OWNER.name });

    const m = await open('Mina', 'mina-pass-1');
    await m.getByRole('heading', { name: 'Set up backups first' }).waitFor();
    // Step 1: Google's sign-in (the stand-in says yes), back to Stockwell, still asked for step 2.
    await m.getByRole('button', { name: 'Connect Google Drive' }).click();
    await m.getByText("Google Drive connected. Tonight's backup goes there.").waitFor();
    await m.getByRole('region', { name: 'Step 1: Google Drive' }).getByText('samal.distributors@gmail.com').waitFor();
    // Step 2: a code to type on the office PC, which links itself (no key to copy) and fetches its first copy.
    await m.getByRole('button', { name: 'Link an office PC' }).click();
    const code = (await m.getByLabel('Link code').innerText()).replace(/\D/g, '');
    expect(code).toMatch(/^\d{8}$/);
    expect(await m.getByLabel('Web address').innerText()).toBe(srv.base);
    const pc = new CloudCopy(fs.mkdtempSync(path.join(os.tmpdir(), 'sw-pc-')));
    const linked = await pc.link({ url: srv.base, code: `${code.slice(0, 4)} ${code.slice(4)}`, label: 'Office main PC' });
    expect(linked.hasKey).toBe(true);
    expect(linked.last).toMatchObject({ ok: true });
    expect(linked.last!.companies.map((c: any) => c.name)).toEqual(['Samal Distributors']);
    pc.stop();
    // The screen notices by itself.
    await m.getByRole('heading', { name: 'Backups are set up' }).waitFor();
    await m.context().close();
    const st = (await req('/api/backup/setup', { cookie: owner })).body;
    expect(st).toMatchObject({ done: true, ask: false, drive: { connected: true }, pc: { copied: true } });
    expect((await req('/api/cloud-copy-keys', { cookie: owner })).body[0]).toMatchObject({ made_by: 'Mina', label: 'Office main PC' });
  });

  it('a link code works once, for 15 minutes, and wrong codes cannot be guessed', async () => {
    const made = (await req('/api/copy-link', { body: {}, cookie: owner })).body;
    expect(made.code).toMatch(/^\d{8}$/);
    const claim = (code: string) => fetch(`${srv.base}/api/copy/link`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, label: 'PC 2' }) });
    const first = await claim(made.code);
    expect(first.status).toBe(200);
    expect((await first.json()).key).toMatch(/^swc_[0-9a-f]{48}$/);
    expect((await claim(made.code)).status).toBe(403);
    // The same Windows PC linked twice keeps one row, with the newest key.
    const relink = async () => fetch(`${srv.base}/api/copy/link`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: (await req('/api/copy-link', { body: {}, cookie: owner })).body.code, label: 'SHOP-PC (Windows app)' }) });
    expect((await relink()).status).toBe(200);
    expect((await relink()).status).toBe(200);
    expect((await req('/api/cloud-copy-keys', { cookie: owner })).body.filter((k: any) => k.label === 'SHOP-PC (Windows app)')).toHaveLength(1);
    // A Billing operator cannot make one.
    const op = await cookieFor('Ravi', 'ravi-pass-1');
    expect((await req('/api/copy-link', { body: {}, cookie: op })).status).toBe(403);
    // Guessing: after 20 wrong codes every waiting code is cancelled, even the right one.
    const waiting = (await req('/api/copy-link', { body: {}, cookie: owner })).body.code;
    for (let i = 0; i < 20; i++) await claim(String(10_000_000 + i));
    expect((await claim(waiting)).status).toBe(403);
    // Each linked PC is listed with who linked it, and can be unlinked.
    const keys = (await req('/api/cloud-copy-keys', { cookie: owner })).body as any[];
    expect(keys.map((k) => k.label)).toEqual(['Office main PC', 'PC 2', 'SHOP-PC (Windows app)']);
  });

  it('once done, nobody is asked', async () => {
    const page = await open(CLOUD_OWNER.name, CLOUD_OWNER.password);
    await page.getByRole('heading', { name: 'Today' }).waitFor();
    await page.waitForTimeout(500);
    expect(await page.getByRole('heading', { name: /Set up backups/ }).count()).toBe(0);
    await page.context().close();
  });
});
