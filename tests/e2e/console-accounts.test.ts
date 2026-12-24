// Stockwell's front page, registering a business, and support's help with a firm's logins (`npm run test:cloud`).
// A console and one firm's copy run side by side on this computer, with stand-ins for Cloudflare's API (registering)
// and for Gmail (forgotten-password codes).
//   - The front page and Register are public; the install package the console carries is not.
//   - Registering installs on the firm's own (stand-in) Cloudflare account and joins the new copy to the console.
//   - "Log in to your company" finds a firm by its company code and opens the firm's own address.
//   - Support sees who logged in and when, and can log a person out, switch a login off or on, give a new password,
//     and pause the account; only with the console's signature, and only while the firm's Owner allows it.
//   - A forgotten password: an emailed code when the login has an email, otherwise a request to the Owner and support.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { freePort, onCloud, runWrangler } from './server';
import { ACC, TOKEN, standInCloudflare } from '../fakes/cloudflareApi';
import { startFakeSmtp, type FakeSmtp } from '../fakes/smtpServer';

const PASSWORD = 'console-pass-0123';
const SETUP_KEY = 'e2e-setup-key-0123456789';
const C = '100000';
let consoleBase = '';
let copyBase = '';
let stops: (() => Promise<void>)[] = [];
let cookie = '';
let cf: ReturnType<typeof standInCloudflare>;
let smtp: FakeSmtp;
let browser: Browser;
let copyId = '';

const call = async (base: string, p: string, body?: unknown, o: { method?: string; cookie?: string; headers?: Record<string, string> } = {}) => {
  const r = await fetch(base + p, {
    method: o.method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(o.cookie ? { cookie: o.cookie } : {}), 'x-stockwell-company': C, origin: base, ...(o.headers ?? {}) },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) as any, headers: r.headers };
};
const con = (p: string, body?: unknown, method?: string) => call(consoleBase, p, body, { cookie, method });
const login = async (name: string, password: string) => {
  const r = await call(copyBase, '/api/login', { name, password });
  return r.status === 200 ? r.headers.getSetCookie()[0].split(';')[0] : null;
};
const tick = (base: string, cron: string) => fetch(`${base}/cdn-cgi/handler/scheduled?cron=${encodeURIComponent(cron)}`);
const until = async <T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 15_000) => {
  const t0 = Date.now();
  for (;;) { const v = await fn(); if (ok(v) || Date.now() - t0 > ms) return v; await new Promise((r) => setTimeout(r, 300)); }
};
const people = async () => (await con(`/api/copies/${copyId}/people`)).body;
const userIn = (p: any, name: string) => p.companies[0].users.find((u: any) => u.name === name);

describe.runIf(onCloud)('Front page, registering, and support for logins', () => {
  beforeAll(async () => {
    if (!fs.existsSync(path.resolve('dist/console/_install/manifest.json'))) throw new Error('Run npm run build:console first (npm run test:cloud does).');
    cf = standInCloudflare();
    await new Promise<void>((r) => cf.server.listen(0, '127.0.0.1', () => r()));
    smtp = await startFakeSmtp();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockwell-front-'));
    const [cp, kp] = [await freePort(), await freePort()];
    consoleBase = `http://localhost:${cp}`;
    copyBase = `http://localhost:${kp}`;
    const c = await runWrangler(path.join(dir, 'console'), cp, { CONSOLE_PASSWORD: PASSWORD, CF_API_BASE: `http://127.0.0.1:${(cf.server.address() as any).port}/client/v4`, INSTALL_READY_HOST: copyBase }, { config: 'wrangler.console.jsonc', ready: '/' });
    stops.push(c.stop);
    const ok = await call(consoleBase, '/api/login', { password: PASSWORD });
    cookie = ok.headers.getSetCookie()[0].split(';')[0];
    // The firm's copy, joined to the console as support would join one by hand.
    const made = await con('/api/copies', { name: 'Samal Distributors', url: copyBase });
    copyId = made.body.id;
    const k = await runWrangler(path.join(dir, 'copy'), kp, { CONSOLE_URL: consoleBase, CONSOLE_KEY: made.body.key, SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_TLS: 'off' });
    stops.push(k.stop);
    expect((await call(copyBase, '/api/setup', { key: SETUP_KEY, company: { name: 'Samal Distributors' }, owner: { name: 'Papa', password: 'owner-pass-123' } })).status).toBe(200);
    const owner = (await login('Papa', 'owner-pass-123'))!;
    for (const [name, role, password] of [['Mina', 'manager', 'mina-pass-1'], ['Ravi', 'operator', 'ravi-pass-1']]) {
      expect((await call(copyBase, '/api/users', { name, role, password }, { cookie: owner })).status).toBe(200);
    }
    browser = await chromium.launch();
  }, 150_000);
  afterAll(async () => { await browser?.close(); for (const s of stops.reverse()) await s(); cf?.server.close(); await smtp?.close(); });

  it('shows the front page and Register to anyone, and keeps the install package and the console\'s data to itself', async () => {
    const front = await fetch(consoleBase + '/');
    expect(front.status).toBe(200);
    expect(await front.text()).toContain('Register your business');
    expect(await (await fetch(consoleBase + '/register')).text()).toContain('Make an install code in Cloudflare');
    expect(await (await fetch(consoleBase + '/console')).text()).toContain('Stockwell Console');
    for (const p of ['/_install/manifest.json', '/_install/worker.js', '/_firm/index.html']) expect((await fetch(consoleBase + p)).status).toBe(404);
    expect((await call(consoleBase, '/api/copies')).status).toBe(401);
    const key = (await call(consoleBase, '/api/console-key')).body.key;
    expect(Buffer.from(key, 'base64')).toHaveLength(32);
    expect((await call(consoleBase, '/api/console-key')).body.key).toBe(key);
  });

  it('registers a business: installs on its own Cloudflare account and joins it to the console', async () => {
    const firm = { firm: 'Mahapatra Traders', owner: 'S. Mahapatra', phone: '98765 43210', email: 'mahapatra@example.com', city: 'Cuttack' };
    const reg = (step: string, b: Record<string, unknown>) => call(consoleBase, `/api/register/${step}`, { ...firm, ...b }, { headers: { origin: consoleBase } });
    expect((await reg('check', { token: TOKEN, phone: '12' })).body.error).toMatch(/mobile number/);
    expect((await reg('check', { token: TOKEN, owner: '' })).body.error).toMatch(/Owner/);
    // Another site's page cannot drive it.
    expect((await call(consoleBase, '/api/register/check', { ...firm, token: TOKEN }, { headers: { origin: 'https://evil.example' } })).status).toBe(403);
    const checked = (await reg('check', { token: TOKEN })).body;
    expect(checked).toMatchObject({ account: { id: ACC }, installed: false, suggested: 'mahapatra-traders' });
    const started = (await reg('start', { token: TOKEN, account: ACC, name: 'mahapatra-traders' })).body;
    let jwt = started.jwt;
    for (const hashes of started.buckets) { const u = (await reg('upload', { account: ACC, jwt: started.jwt, hashes })).body; if (u.jwt) jwt = u.jwt; }
    const done = await reg('finish', { token: TOKEN, account: ACC, jwt, subdomain: 'mahapatra-traders' });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ url: 'https://stockwell.mahapatra-traders.workers.dev', code: 'mahapatra-traders' });
    // The new copy got the console's address and a report key of its own; the firm's code is in neither.
    const put = cf.seen.find((s) => s.method === 'PUT' && s.url === `/accounts/${ACC}/workers/scripts/stockwell`)!;
    const form = await new Response(new Uint8Array(put.body), { headers: { 'content-type': put.type } }).formData();
    const meta = JSON.parse(String(form.get('metadata')));
    expect(meta.bindings.find((x: any) => x.name === 'CONSOLE_URL')).toEqual({ type: 'plain_text', name: 'CONSOLE_URL', text: consoleBase });
    expect(meta.bindings.find((x: any) => x.name === 'CONSOLE_KEY')).toMatchObject({ type: 'secret_text', text: expect.stringMatching(/^swr_[0-9a-f]{48}$/) });
    expect(put.body.includes(Buffer.from(TOKEN))).toBe(false);
    const listed = (await con('/api/copies')).body.copies.find((c: any) => c.id === 'mahapatra-traders');
    expect(listed).toMatchObject({ name: 'Mahapatra Traders', url: 'https://stockwell.mahapatra-traders.workers.dev', registered: { owner: 'S. Mahapatra', phone: '9876543210', email: 'mahapatra@example.com', city: 'Cuttack' } });
    // Its report key is the one the new copy was given.
    const report = { format: 'stockwell-report', at: new Date().toISOString(), version: '0.5.0', companies: [], customers: [], backup_places: [] };
    expect((await call(consoleBase, '/api/report', report, { headers: { authorization: `Bearer ${meta.bindings.find((x: any) => x.name === 'CONSOLE_KEY').text}` } })).status).toBe(200);
  });

  it('finds a firm by its company code or exact name, and nothing else', async () => {
    const find = (code: string) => call(consoleBase, '/api/find', { code }, { headers: { origin: consoleBase } });
    expect((await find('mahapatra-traders')).body).toEqual({ code: 'mahapatra-traders', name: 'Mahapatra Traders', url: 'https://stockwell.mahapatra-traders.workers.dev' });
    expect((await find('  Mahapatra   TRADERS ')).body.code).toBe('mahapatra-traders');
    expect((await find(copyId)).body.url).toBe(copyBase);
    const miss = await find('mahapatra');
    expect(miss.status).toBe(404);
    expect(miss.body.error).toMatch(/No firm has that company code/);
  });

  it('shows support who can log in and when each last did, from the hourly report and live', async () => {
    const ravi = (await login('Ravi', 'ravi-pass-1'))!;
    expect(ravi).toBeTruthy();
    await tick(copyBase, '5 * * * *');
    const d = await until(() => con('/api/copies').then((r) => r.body), (x) => !!x.copies.find((c: any) => c.id === copyId)?.report?.people);
    const rep = d.copies.find((c: any) => c.id === copyId).report;
    expect(rep.people.support.on).toBe(true);
    expect(rep.people.companies[0].users.map((u: any) => u.name).sort()).toEqual(['Mina', 'Papa', 'Ravi']);
    expect(userIn(rep.people, 'Ravi')).toMatchObject({ role: 'operator', active: true, open: 1, last_login_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) });
    expect(userIn(rep.people, 'Mina')).toMatchObject({ open: 0, last_login_at: '' });
    // Names and login times only: never passwords or the books.
    expect(JSON.stringify(rep)).not.toMatch(/ravi-pass|owner-pass|salt|hash|totp/i);
    const live = await people();
    expect(userIn(live, 'Ravi').open).toBe(1);
    expect(live.companies[0].recent.some((r: any) => r.name === 'Ravi' && r.ok)).toBe(true);
  }, 30_000);

  it('takes support\'s actions only when the console signed them, for this copy, just now', async () => {
    const body = JSON.stringify({ cmd: 'people', to: copyBase, at: Date.now() });
    expect((await call(copyBase, '/api/vendor', body)).status).toBe(403);
    expect((await call(copyBase, '/api/vendor', body, { headers: { 'x-stockwell-signature': Buffer.alloc(64, 7).toString('base64') } })).status).toBe(403);
    expect((await call(copyBase, '/api/vendor', 'x'.repeat(9000), { headers: { 'x-stockwell-signature': Buffer.alloc(64, 7).toString('base64') } })).status).toBe(400);
  });

  it('logs a person out, switches a login off and on, and gives a new password', async () => {
    const ravi = (await login('Ravi', 'ravi-pass-1'))!;
    expect((await call(copyBase, '/api/ledgers', undefined, { cookie: ravi })).status).toBe(200);
    expect((await con(`/api/copies/${copyId}/user`, { name: 'ravi', action: 'signout' })).status).toBe(200);
    expect((await call(copyBase, '/api/ledgers', undefined, { cookie: ravi })).status).toBe(401);
    expect(userIn(await people(), 'Ravi').open).toBe(0);

    expect((await con(`/api/copies/${copyId}/user`, { name: 'Ravi', action: 'disable' })).status).toBe(200);
    expect(await login('Ravi', 'ravi-pass-1')).toBeNull();
    expect(userIn(await people(), 'Ravi').active).toBe(false);
    expect((await con(`/api/copies/${copyId}/user`, { name: 'Ravi', action: 'enable' })).status).toBe(200);
    expect(await login('Ravi', 'ravi-pass-1')).toBeTruthy();

    const pw = await con(`/api/copies/${copyId}/user`, { name: 'Ravi', action: 'password' });
    expect(pw.body.password).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
    expect(await login('Ravi', 'ravi-pass-1')).toBeNull();
    expect(await login('Ravi', pw.body.password)).toBeTruthy();
    // The last Owner cannot be switched off, from here either.
    const owner = await con(`/api/copies/${copyId}/user`, { name: 'Papa', action: 'disable' });
    expect(owner.status).toBe(400);
    expect(owner.body.error).toMatch(/at least one active Owner/);
    expect((await con(`/api/copies/${copyId}/user`, { name: 'Nobody', action: 'disable' })).body.error).toMatch(/No company/);
    // Each action is in the firm's edit log, as support's.
    const papa = (await login('Papa', 'owner-pass-123'))!;
    const log = (await call(copyBase, '/api/audit', undefined, { cookie: papa })).body;
    expect(JSON.stringify(log)).toMatch(/support-password/);
    const events = (await con('/api/copies')).body.events.map((e: any) => e.text);
    expect(events).toContain('Support: new password for Ravi');
  }, 30_000);

  it('does nothing to logins once the Owner switches support off, and sends no names', async () => {
    const mina = (await login('Mina', 'mina-pass-1'))!;
    const papa = (await login('Papa', 'owner-pass-123'))!;
    expect((await call(copyBase, '/api/users-support', { on: false }, { method: 'PUT', cookie: mina })).status).toBe(403);
    const ravi = (await login('Ravi', (await con(`/api/copies/${copyId}/user`, { name: 'Ravi', action: 'password' })).body.password))!;
    expect((await call(copyBase, '/api/users-support', undefined, { cookie: ravi })).status).toBe(403);
    expect((await call(copyBase, '/api/users-support', { on: false }, { method: 'PUT', cookie: papa })).body).toMatchObject({ on: false, by: 'Papa' });
    const refused = await con(`/api/copies/${copyId}/user`, { name: 'Ravi', action: 'password' });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/switched off/);
    expect(await people()).toMatchObject({ support: { on: false }, companies: [], help: [] });
    await tick(copyBase, '5 * * * *');
    const d = await until(() => con('/api/copies').then((r) => r.body), (x) => x.copies.find((c: any) => c.id === copyId)?.report?.people?.support?.on === false);
    expect(JSON.stringify(d.copies.find((c: any) => c.id === copyId).report)).not.toMatch(/Ravi|Mina|Papa/);
    expect((await call(copyBase, '/api/users-support', { on: true }, { method: 'PUT', cookie: papa })).body.on).toBe(true);
  }, 30_000);

  it('a forgotten password with no email goes to the Owner and to support, who give a new one', async () => {
    const asked = await call(copyBase, '/api/cloud/forgot', { name: 'Mina' }, { headers: { origin: copyBase } });
    expect(asked.body).toMatchObject({ sent: 'asked' });
    expect(asked.body.message).toMatch(/Owner/);
    // An unknown name gets the same answer, so names cannot be found out this way.
    expect((await call(copyBase, '/api/cloud/forgot', { name: 'Stranger' }, { headers: { origin: copyBase } })).body.message).toBe(asked.body.message);
    const papa = (await login('Papa', 'owner-pass-123'))!;
    expect((await call(copyBase, '/api/users-support', undefined, { cookie: papa })).body.help.map((h: any) => h.name)).toEqual(['Mina']);
    expect((await people()).help.map((h: any) => h.name)).toEqual(['Mina']);
    const pw = await con(`/api/copies/${copyId}/user`, { name: 'Mina', action: 'password' });
    expect(await login('Mina', pw.body.password)).toBeTruthy();
    expect((await people()).help).toEqual([]);
  }, 30_000);

  it('a forgotten password with an email gets a code, which sets a new password once', async () => {
    const papa = (await login('Papa', 'owner-pass-123'))!;
    expect((await call(copyBase, '/api/email/account', { address: smtp.user, password: smtp.pass }, { cookie: papa })).status).toBe(200);
    const users = (await call(copyBase, '/api/users', undefined, { cookie: papa })).body;
    const ravi = users.find((u: any) => u.name === 'Ravi');
    expect((await call(copyBase, `/api/users/${ravi.id}`, { email: 'not an email' }, { method: 'PUT', cookie: papa })).status).toBe(400);
    expect((await call(copyBase, `/api/users/${ravi.id}`, { email: 'Ravi.Kumar@Example.com' }, { method: 'PUT', cookie: papa })).body.email ?? 'ok').toBeTruthy();
    expect((await call(copyBase, '/api/users', undefined, { cookie: papa })).body.find((u: any) => u.name === 'Ravi').email).toBe('ravi.kumar@example.com');
    const before = smtp.mails.length;
    const sent = await call(copyBase, '/api/cloud/forgot', { name: 'ravi' }, { headers: { origin: copyBase } });
    expect(sent.body).toMatchObject({ sent: 'email', to: 'r***@example.com' });
    expect(smtp.mails.length).toBe(before + 1);
    const mail = smtp.mails.at(-1)!;
    expect(mail.to).toEqual(['ravi.kumar@example.com']);
    const code = /(\d{6}) is your Stockwell code/.exec(mail.subject)![1];
    expect(mail.text).toContain(code);
    // Not again within a minute.
    expect((await call(copyBase, '/api/cloud/forgot', { name: 'Ravi' }, { headers: { origin: copyBase } })).status).toBe(429);
    const reset = (b: Record<string, unknown>) => call(copyBase, '/api/cloud/forgot/reset', { name: 'Ravi', ...b }, { headers: { origin: copyBase } });
    expect((await reset({ code: '000000', password: 'new-pass-77' })).body.code).toBe('wrong-code');
    expect((await reset({ code, password: '123' })).status).toBe(400);
    expect((await reset({ code, password: 'new-pass-77' })).body).toEqual({ ok: true });
    expect(await login('Ravi', 'new-pass-77')).toBeTruthy();
    expect((await reset({ code, password: 'other-pass-88' })).body.code).toBe('expired');
  }, 30_000);

  it('pauses the firm\'s account and switches it back on', async () => {
    const papa = (await login('Papa', 'owner-pass-123'))!;
    expect((await con(`/api/copies/${copyId}/firm`, { status: 'paused' })).body).toEqual({ status: 'paused' });
    const r = await call(copyBase, '/api/ledgers', undefined, { cookie: papa });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('licence-paused');
    expect((await people()).status).toBe('paused');
    expect((await con(`/api/copies/${copyId}/firm`, { status: 'active' })).body).toEqual({ status: 'active' });
    expect((await call(copyBase, '/api/ledgers', undefined, { cookie: papa })).status).toBe(200);
  }, 30_000);

  it('works on the pages: log in from the front page, ask for a new password, and help from the console', async () => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 860 } });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(consoleBase + '/');
    await page.getByRole('heading', { name: 'Log in to your company' }).waitFor();
    await page.getByLabel('Company code').fill('no-such-firm');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('alert').filter({ hasText: 'No firm has that company code' }).waitFor();
    await page.getByLabel('Company code').fill(copyId);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL(copyBase + '/');
    // The firm's own login page, with Forgot password.
    await page.getByRole('button', { name: 'Forgot password?' }).click();
    await page.getByLabel('Name of user').fill('Mina');
    await page.getByRole('button', { name: 'Get a new password' }).click();
    await page.getByText('Your request has gone to your Owner').waitFor();
    // Back on the front page, the firm is remembered.
    await page.goto(consoleBase + '/');
    await page.getByRole('link', { name: /Samal Distributors/ }).waitFor();

    // The console: the firm's logins, the request, and a new password.
    page.on('dialog', (d) => d.accept());
    await page.goto(consoleBase + '/console');
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Log in' }).click();
    await page.locator('tr.copy', { hasText: 'Samal Distributors' }).click();
    await page.getByRole('button', { name: 'Refresh now' }).click();
    await page.getByText('Mina asked for a new password').first().waitFor();
    await page.getByRole('button', { name: 'Give a new password' }).click();
    await page.getByText('New password for Mina:').waitFor();
    const pw = await page.locator('.key .mono').innerText();
    expect(await login('Mina', pw)).toBeTruthy();
    await page.getByRole('cell', { name: 'Ravi', exact: false }).first().waitFor();
    expect(errors).toEqual([]);
    await page.close();
  }, 60_000);
});
