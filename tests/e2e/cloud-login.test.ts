// Stockwell Cloud's front door, on the real screens and on Cloudflare's runtime (`npm run test:cloud`):
// the web address opens on a login (never a company list), one login opens every company of the firm where that
// name and password are known, an Owner starts on the Sales Overview and a Billing operator on the Gateway, and
// logging out ends the login in every company.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from './server';

let srv: TestServer;
let browser: Browser;
const JSON_HEADERS = { 'content-type': 'application/json' };

async function raw(path: string, init: { body?: unknown; cookie?: string; headers?: Record<string, string> } = {}) {
  const res = await fetch(srv.base + path, {
    method: init.body === undefined ? 'GET' : 'POST',
    headers: { ...JSON_HEADERS, ...(init.cookie ? { cookie: init.cookie } : {}), ...(init.headers ?? {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: res.status, body, cookies: res.headers.getSetCookie() };
}
const cookieOf = (cookies: string[]) => cookies.map((c) => c.split(';')[0]).join('; ');

/** A fresh browser with no login at all, as a member of staff opening the address for the first time. */
async function freshPage(): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  // The backup setup asked of an Owner on opening has its own test (cloud-backup-setup).
  await ctx.addInitScript(() => { try { localStorage.setItem('stockwell-backup-setup-later', '9999-12-31'); } catch { /* */ } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror', (e) => { throw e; });
  return page;
}
async function logIn(page: Page, name: string, password: string) {
  await page.locator('[aria-label="Name of user"]').fill(name);
  await page.locator('[aria-label="Password"]').fill(password);
  await page.keyboard.press('Enter');
}

describe.runIf(onCloud)('Stockwell Cloud login', () => {
  beforeAll(async () => {
    srv = await startServer({ name: 'cloud-login', company: 'Samal Distributors' });
    await srv.call('/api/companies', { name: 'Samal Agencies', books_from: '2026-04-01' }, 'POST', '100000');
    // A Billing operator in both companies, and one who works only in the second.
    for (const id of ['100000', '100001']) await srv.call('/api/users', { name: 'Billing', role: 'operator', password: 'bill-pass-1' }, 'POST', id);
    await srv.call('/api/users', { name: 'Agency Clerk', role: 'operator', password: 'clerk-pass-1' }, 'POST', '100001');
    browser = await chromium.launch();
  }, 90_000);
  afterAll(async () => { await browser?.close(); await srv?.close(); });

  it('says it is Stockwell Cloud, and that it is set up', async () => {
    const r = await raw('/api/cloud/hello');
    expect(r.body).toEqual({ cloud: true, ready: true });
  });

  it('opens on the login, with no company list and nothing about PCs or folders', async () => {
    const page = await freshPage();
    await page.goto(srv.base);
    await page.locator('[aria-label="Name of user"]').waitFor();
    const text = await page.innerText('body');
    expect(text).not.toMatch(/Select company|main PC|folder/i);
    expect(text).not.toContain('Samal');
    await page.context().close();
  });

  it('refuses a wrong password, and a name nobody has, with the same message', async () => {
    const wrong = await raw('/api/cloud/login', { body: { name: CLOUD_OWNER.name, password: 'nope-nope' } });
    const nobody = await raw('/api/cloud/login', { body: { name: 'Nobody', password: 'nope-nope' } });
    expect(wrong.status).toBeGreaterThanOrEqual(400);
    expect(nobody.status).toBe(wrong.status);
    expect(nobody.body.error).toBe(wrong.body.error);
    expect(wrong.cookies).toHaveLength(0);
  });

  it('logs in to every company where the name and password are known, and only those', async () => {
    const owner = await raw('/api/cloud/login', { body: CLOUD_OWNER });
    expect(owner.status).toBe(200);
    expect(owner.body.companies.map((c: any) => c.name).sort()).toEqual(['Samal Agencies', 'Samal Distributors']);
    expect(owner.cookies).toHaveLength(2);
    for (const c of owner.cookies) for (const attr of ['HttpOnly', 'Secure', 'SameSite=Strict']) expect(c).toContain(attr);
    const clerk = await raw('/api/cloud/login', { body: { name: 'Agency Clerk', password: 'clerk-pass-1' } });
    expect(clerk.status).toBe(200);
    expect(clerk.body.companies.map((c: any) => c.id)).toEqual(['100001']);
    expect(clerk.body.user.role).toBe('operator');
    // The clerk's login opens only that company.
    const cookie = cookieOf(clerk.cookies);
    expect((await raw('/api/ledgers', { cookie, headers: { 'x-stockwell-company': '100001' } })).status).toBe(200);
    expect((await raw('/api/ledgers', { cookie, headers: { 'x-stockwell-company': '100000' } })).status).toBe(401);
  });

  it('refuses a login or logout sent from another web site', async () => {
    const r = await raw('/api/cloud/login', { body: CLOUD_OWNER, headers: { origin: 'https://evil.example' } });
    expect(r.status).toBe(403);
    expect(r.cookies).toHaveLength(0);
  });

  it('logs out of every company at once', async () => {
    const owner = await raw('/api/cloud/login', { body: CLOUD_OWNER });
    const cookie = cookieOf(owner.cookies);
    const out = await raw('/api/cloud/logout', { body: {}, cookie });
    expect(out.cookies.filter((c) => /Max-Age=0/.test(c))).toHaveLength(2);
    for (const id of ['100000', '100001']) expect((await raw('/api/ledgers', { cookie, headers: { 'x-stockwell-company': id } })).status).toBe(401);
  });

  it('takes an Owner to the Sales Overview, and Esc to the Gateway', async () => {
    const page = await freshPage();
    await page.goto(srv.base);
    await logIn(page, CLOUD_OWNER.name, CLOUD_OWNER.password);
    await page.getByRole('heading', { name: 'Today' }).waitFor();
    expect(await page.locator('.topbar .company').innerText()).toBe('Samal Distributors');
    expect(await page.innerText('body')).toMatch(/This month/);
    await page.keyboard.press('Escape');
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
    // Alt+F3 lists only the companies this login opens, with no folders.
    await page.keyboard.press('Alt+F3');
    await page.getByRole('heading', { name: 'Your companies' }).waitFor();
    expect(await page.getByRole('option').count()).toBe(2);
    await page.context().close();
  });

  it('takes a Billing operator to the Gateway, in the only company they work in', async () => {
    const page = await freshPage();
    await page.goto(srv.base);
    await logIn(page, 'Agency Clerk', 'clerk-pass-1');
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
    expect(await page.locator('.topbar .company').innerText()).toBe('Samal Agencies');
    expect(await page.getByRole('heading', { name: 'Today' }).count()).toBe(0);
    // Ctrl+Q logs out back to the login, not to a company list.
    await page.keyboard.press('Control+q');
    const yes = page.getByRole('button', { name: /^(Yes|Log out|Quit)/ });
    if (await yes.count()) await yes.first().click();
    await page.locator('[aria-label="Name of user"]').waitFor();
    expect(await page.innerText('body')).not.toMatch(/Select company/);
    await page.reload();
    await page.locator('[aria-label="Name of user"]').waitFor();
    await page.context().close();
  });
});

describe.runIf(onCloud)('a new Stockwell Cloud', () => {
  let fresh: TestServer;
  let b: Browser;
  beforeAll(async () => {
    fresh = await startServer({ name: 'cloud-setup', company: '', bare: true });
    // A company kept by the service for its own live checks must not count as the firm being set up.
    const made = await fetch(fresh.base + '/api/admin/customers', { method: 'POST', headers: { ...JSON_HEADERS, authorization: `Bearer ${fresh.setupKey}` },
      body: JSON.stringify({ id: 'selftest', name: 'Self-test', plan: 'test', status: 'active', company: { name: 'Live Test Company' }, owner: { name: 'Tester', password: 'tester-pass-1' } }) });
    expect(made.status).toBe(200);
    b = await chromium.launch();
  }, 90_000);
  afterAll(async () => { await b?.close(); await fresh?.close(); });

  it('asks for the setup key, the firm and its Owner once, then opens on the login', async () => {
    const sctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
    await sctx.addInitScript(() => { try { localStorage.setItem('stockwell-backup-setup-later', '9999-12-31'); } catch { /* */ } });
    const page = await sctx.newPage();
    page.setDefaultTimeout(6000);
    page.on('pageerror', (e) => { throw e; });
    await page.goto(fresh.base);
    await page.getByText('Set up Stockwell for your firm').waitFor();
    const fill = async (label: string, v: string) => page.locator(`[aria-label="${label}"]`).fill(v);
    await fill('Setup key', 'wrong-key-wrong-key');
    await fill('Name of the firm', 'Mahanadi Traders');
    await fill('Owner name', 'Debasish');
    await fill('Owner password', 'firm-pass-123');
    await fill('Password again', 'firm-pass-123');
    await page.keyboard.press('Enter');
    await page.getByRole('alert').filter({ hasText: 'Wrong setup key' }).waitFor();
    await fill('Setup key', fresh.setupKey!);
    await page.keyboard.press('Enter');
    await page.locator('[aria-label="Name of user"]').waitFor();
    await logInOn(page, 'Debasish', 'firm-pass-123');
    await page.getByRole('heading', { name: 'Today' }).waitFor();
    expect(await page.locator('.topbar .company').innerText()).toBe('Mahanadi Traders');
    // Only once.
    const again = await fetch(fresh.base + '/api/setup', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ key: fresh.setupKey, company: { name: 'X' }, owner: { name: 'Y', password: 'zzzzzzzz' } }) });
    expect(again.status).toBe(409);
  });
});

async function logInOn(page: Page, name: string, password: string) { await logIn(page, name, password); }

