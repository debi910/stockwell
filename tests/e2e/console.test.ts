// Stockwell Console (`npm run test:cloud`): the vendor's page over every firm's copy. A console and one firm's copy run
// side by side on this computer: the copy is added in the console, its hourly report arrives with the key made there,
// the report carries use, backups and login names but none of the books, the console's check notices a copy that stops answering,
// and only the password opens the page.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium } from 'playwright';
import { freePort, onCloud, runWrangler } from './server';

const PASSWORD = 'console-pass-0123';
const SETUP_KEY = 'e2e-setup-key-0123456789';
let consoleBase = '';
let copyBase = '';
let stopConsole: () => Promise<void>;
let stopCopy: (() => Promise<void>) | null = null;
let copyPort = 0;
let cookie = '';

const call = async (base: string, p: string, body?: unknown, o: { method?: string; cookie?: string; auth?: string } = {}) => {
  const r = await fetch(base + p, {
    method: o.method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(o.cookie ? { cookie: o.cookie } : {}), ...(o.auth ? { authorization: `Bearer ${o.auth}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) as any, headers: r.headers };
};
const copies = async () => (await call(consoleBase, '/api/copies', undefined, { cookie })).body;
const tick = (base: string, cron: string) => fetch(`${base}/cdn-cgi/handler/scheduled?cron=${encodeURIComponent(cron)}`);
const until = async <T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 15_000) => {
  const t0 = Date.now();
  for (;;) { const v = await fn(); if (ok(v) || Date.now() - t0 > ms) return v; await new Promise((r) => setTimeout(r, 300)); }
};

describe.runIf(onCloud)('Stockwell Console', () => {
  beforeAll(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockwell-console-'));
    const port = await freePort();
    copyPort = await freePort();
    consoleBase = `http://localhost:${port}`;
    copyBase = `http://localhost:${copyPort}`;
    const c = await runWrangler(path.join(dir, 'console'), port, { CONSOLE_PASSWORD: PASSWORD }, { config: 'wrangler.console.jsonc', ready: '/' });
    stopConsole = c.stop;
  }, 90_000);
  afterAll(async () => { await stopCopy?.(); await stopConsole?.(); });

  it('opens only with the password', async () => {
    expect((await call(consoleBase, '/api/copies')).status).toBe(401);
    expect((await call(consoleBase, '/api/copies', undefined, { cookie: 'stockwell_console=99999999999999.abc' })).status).toBe(401);
    expect((await call(consoleBase, '/api/login', { password: 'wrong' })).status).toBe(401);
    const ok = await call(consoleBase, '/api/login', { password: PASSWORD });
    expect(ok.status).toBe(200);
    cookie = ok.headers.getSetCookie()[0].split(';')[0];
    expect((await copies()).copies).toEqual([]);
    // Another site's page cannot act with the login.
    expect((await fetch(`${consoleBase}/api/copies`, { method: 'POST', headers: { cookie, origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}' })).status).toBe(403);
  });

  it('adds a firm\'s copy, gets its hourly report, and the report has none of the books', async () => {
    expect((await call(consoleBase, '/api/copies', { name: 'Knopff', url: 'not an address' }, { cookie })).status).toBe(400);
    const made = await call(consoleBase, '/api/copies', { name: 'Knopff', url: copyBase }, { cookie });
    expect(made.status).toBe(200);
    expect(made.body).toMatchObject({ id: 'knopff', console_url: consoleBase });
    expect(made.body.key).toMatch(/^swr_[0-9a-f]{48}$/);
    expect((await call(consoleBase, '/api/copies', { name: 'Again', url: copyBase }, { cookie })).status).toBe(400);
    // Not up yet: the console says so.
    let k = (await copies()).copies[0];
    expect(k.status).toBe('bad');
    expect(k.problems[0].text).toMatch(/Not answering/);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockwell-console-copy-'));
    const c = await runWrangler(dir, copyPort, { CONSOLE_URL: consoleBase, CONSOLE_KEY: made.body.key });
    stopCopy = c.stop;
    const setup = await call(copyBase, '/api/setup', { key: SETUP_KEY, company: { name: 'Knopff Trading' }, owner: { name: 'Papa Secretname', password: 'owner-pass-123' } });
    expect(setup.status).toBe(200);
    const login = await call(copyBase, '/api/login', { name: 'Papa Secretname', password: 'owner-pass-123' });
    const owner = login.headers.getSetCookie()[0].split(';')[0];
    await call(copyBase, '/api/ledgers', { name: 'Hidden Party Pvt Ltd', group: 'Sundry Debtors' }, { cookie: owner });

    expect((await call(copyBase, '/api/health')).body).toMatchObject({ ok: true, version: expect.any(String) });
    await tick(copyBase, '5 * * * *');
    const d = await until(copies, (x) => !!x.copies[0]?.report);
    k = d.copies[0];
    expect(k.report.companies).toHaveLength(1);
    expect(k.report.companies[0]).toMatchObject({ id: '100000', customer: 'main', logins: 1, last_backup: null });
    expect(k.report.version).toBeTruthy();
    const text = JSON.stringify(k.report);
    // The books never; the logins' names and login times only (support's help with logins, see console-accounts).
    for (const secret of ['Hidden Party', 'owner-pass']) expect(text).not.toContain(secret);
    expect(k.report.people.companies[0].users.map((u: any) => u.name)).toEqual(['Papa Secretname']);
    // No backup place is set up on this copy: that is a problem, shown first.
    expect(k.problems.map((p: any) => p.text)).toContain('No backup place is set up (Google Drive or GitHub)');

    // The console's own check now finds it answering.
    await tick(consoleBase, '*/15 * * * *');
    k = (await until(copies, (x) => x.copies[0].ping.ok === true)).copies[0];
    expect(k.ping.ok).toBe(true);
    expect(k.problems.some((p: any) => /Not answering/.test(p.text))).toBe(false);
    expect(d.events.length).toBeGreaterThan(0);
  }, 120_000);

  it('refuses reports with a wrong or replaced key', async () => {
    expect((await call(consoleBase, '/api/report', { format: 'stockwell-report' }, { auth: `swr_${'0'.repeat(48)}` })).status).toBe(403);
    expect((await call(consoleBase, '/api/report', { hello: 1 }, { auth: `swr_${'0'.repeat(48)}` })).status).toBe(400);
    const fresh = await call(consoleBase, '/api/copies/knopff/key', {}, { cookie });
    expect(fresh.body.key).toMatch(/^swr_/);
    const before = (await copies()).copies[0].report_at;
    await tick(copyBase, '5 * * * *'); // the copy still has the old key
    await new Promise((r) => setTimeout(r, 1500));
    expect((await copies()).copies[0].report_at).toBe(before);
    expect((await call(consoleBase, '/api/report', { format: 'stockwell-report', at: '', companies: [], customers: [], backup_places: [] }, { auth: fresh.body.key })).status).toBe(200);
  }, 30_000);

  it('shows the copies on the page, and their details', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1366, height: 800 } });
      page.setDefaultTimeout(8000);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(consoleBase + '/console');
      await page.getByLabel('Password').fill('nope');
      await page.getByRole('button', { name: 'Log in' }).click();
      await page.getByText('Wrong password.').waitFor();
      await page.getByLabel('Password').fill(PASSWORD);
      await page.getByRole('button', { name: 'Log in' }).click();
      await page.getByText('Firms\' copies').waitFor();
      await page.locator('tr.copy', { hasText: 'Knopff' }).click();
      await page.getByRole('button', { name: 'Check now' }).waitFor();
      await page.getByRole('link', { name: copyBase }).waitFor();
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  }, 40_000);

  it('notices when a copy stops answering', async () => {
    await stopCopy!();
    stopCopy = null;
    await tick(consoleBase, '*/15 * * * *');
    const k = (await until(copies, (x) => x.copies[0].ping.ok === false)).copies[0];
    expect(k.status).toBe('bad');
    expect(k.problems[0].text).toMatch(/Not answering/);
    expect((await copies()).events.some((e: any) => /Not answering/.test(e.text))).toBe(true);
    expect((await call(consoleBase, '/api/copies/knopff', undefined, { method: 'DELETE', cookie })).status).toBe(200);
    expect((await copies()).copies).toEqual([]);
  }, 30_000);

  it('waits 15 minutes after ten wrong passwords, even for the right one', async () => {
    for (let i = 0; i < 10; i++) await call(consoleBase, '/api/login', { password: `wrong-${i}` });
    expect((await call(consoleBase, '/api/login', { password: PASSWORD })).status).toBe(429);
    // A login already made keeps working.
    expect((await call(consoleBase, '/api/copies', undefined, { cookie })).status).toBe(200);
  });
});
