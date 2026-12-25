// QA agent "companies": several companies in one Stockwell Cloud, the people in each, the office PC link and the
// office PC working offline while others bill online. Real screens (keyboard and clicks) and the API side by side.
// Run: npx vitest run --mode cloud tests/agents/multiuser/companies.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from '../../e2e/server';
import { buildApp } from '../../../src/server/app';
import { financialYear, todayISO } from '../../../src/core/dates';

const SHOTS = '/tmp/mu-reports/shots';
fs.mkdirSync(SHOTS, { recursive: true });
const shot = (p: Page, n: string) => p.screenshot({ path: `${SHOTS}/companies-${n}.png` }).catch(() => {});

let srv: TestServer;
let browser: Browser;
const A = '100000';
let B = '', C = '';
const today = todayISO();
const fy = financialYear(today).label;

type Who = { name: string; cookie: string; companies: { id: string; name: string; role: string }[] };
async function raw(method: string, url: string, o: { body?: unknown; cookie?: string; company?: string; headers?: Record<string, string> } = {}) {
  const res = await fetch(srv.base + url, {
    method,
    headers: { 'content-type': 'application/json', ...(o.cookie ? { cookie: o.cookie } : {}), ...(o.company ? { 'x-stockwell-company': o.company } : {}), ...(o.headers ?? {}) },
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
  });
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: res.status, body, cookies: res.headers.getSetCookie() };
}
async function login(name: string, password: string): Promise<Who> {
  const r = await raw('POST', '/api/cloud/login', { body: { name, password } });
  if (r.status !== 200) return { name, cookie: '', companies: [], ...{ status: r.status, error: r.body?.error } } as any;
  return { name, cookie: r.cookies.map((c) => c.split(';')[0]).join('; '), companies: r.body.companies };
}
const as = (w: Who, method: string, url: string, company: string, body?: unknown) => raw(method, url, { cookie: w.cookie, company, body });
const ok = async (p: Promise<{ status: number; body: any }>) => { const r = await p; expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body; };

/** A browser for one person (own cookies and storage), logged in on the real login screen. */
async function personPage(name: string, password: string, o: { backupPrompt?: boolean; ctx?: BrowserContext } = {}) {
  const ctx = o.ctx ?? await browser.newContext({ viewport: { width: 1366, height: 768 } });
  if (!o.ctx) {
    await ctx.addInitScript((prompt) => {
      try {
        localStorage.setItem('stockwell-owner-start', 'gateway');
        if (!prompt) localStorage.setItem('stockwell-backup-setup-later', '9999-12-31');
      } catch { /* */ }
    }, !!o.backupPrompt);
  }
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  (page as any).errors = errors;
  await page.goto(srv.base);
  await page.locator('[aria-label="Name of user"]').fill(name);
  await page.locator('[aria-label="Password"]').fill(password);
  await page.keyboard.press('Enter');
  return page;
}
const gateway = (p: Page) => p.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
const topCompany = (p: Page) => p.locator('.topbar .company').innerText();
const field = (p: Page, name: string) => p.locator(`[aria-label="${name}"]`).filter({ visible: true }).first();
async function pick(p: Page, name: string, text: string) {
  await field(p, name).fill(text);
  await p.locator('.picker .opt.sel').filter({ hasText: new RegExp(text, 'i') }).first().waitFor();
  await p.keyboard.press('Enter');
  // The screen moves the cursor to the next field a moment after Enter (as for a person). Wait for that, so the
  // next step's typing cannot land in a field the cursor is just leaving or arriving at (a slow machine).
  await p.waitForFunction((n) => document.activeElement?.getAttribute('aria-label') !== n, name, { timeout: 3000 }).catch(() => {});
  await p.waitForTimeout(50);
}
async function switchTo(p: Page, companyName: string) {
  await p.keyboard.press('Alt+F3');
  await p.getByRole('heading', { name: 'Your companies' }).waitFor();
  await p.getByRole('option', { name: new RegExp(companyName) }).dblclick();
}
async function companiesOffered(p: Page) {
  await p.keyboard.press('Alt+F3');
  await p.getByRole('heading', { name: 'Your companies' }).waitFor();
  await p.getByRole('option').first().waitFor();
  const all = ['Kalinga Traders', 'Kalinga Agencies', 'Kalinga Retail'];
  const names = (await p.getByRole('option').allInnerTexts()).map((t) => all.find((n) => t.startsWith(n)) ?? t);
  await p.keyboard.press('Escape');
  return names;
}
async function dayBook(w: Who, company: string) {
  return (await as(w, 'GET', `/api/reports/day-book?from=${today}&to=${today}&asOf=${today}`, company)).body as any[];
}

let owner: Who;
const ids: Record<string, Record<string, number>> = {};
async function seed(company: string, prefix: string) {
  const groups = await ok(as(owner, 'GET', '/api/groups', company));
  const g = (n: string) => groups.find((x: any) => x.name === n).id;
  const units = await ok(as(owner, 'GET', '/api/units', company));
  const party = await ok(as(owner, 'POST', '/api/ledgers', company, { name: `${prefix} Kirana`, group_id: g('Sundry Debtors') }));
  const supplier = await ok(as(owner, 'POST', '/api/ledgers', company, { name: `${prefix} Supplier`, group_id: g('Sundry Creditors') }));
  const item = await ok(as(owner, 'POST', '/api/items', company, { name: `${prefix} Soap 100g`, unit_id: units.find((u: any) => u.symbol === 'Pcs').id, hsn: '3401', gst_rate: 18, sale_rate: 4000, purchase_rate: 3000 }));
  await ok(as(owner, 'POST', '/api/vouchers', company, { type: 'purchase', date: today, partyId: supplier.id, refNo: `${prefix}-P1`, lines: [{ itemId: item.id, qty: 50, rate: 3000 }] }));
  ids[company] = { party: party.id, item: item.id, supplier: supplier.id };
}
const userId = async (company: string, name: string) => (await ok(as(owner, 'GET', '/api/users', company))).find((u: any) => u.name === name).id as number;

describe.runIf(onCloud)('companies agent: several companies, their people, the office PC', () => {
  beforeAll(async () => {
    srv = await startServer({ name: 'mu-companies', company: 'Kalinga Traders' });
    browser = await chromium.launch();
  }, 120_000);
  afterAll(async () => { await browser?.close(); await srv?.close(); });

  it('Owner makes a second and third company on the screens with Alt+F3 then Alt+C', async () => {
    const page = await personPage(CLOUD_OWNER.name, CLOUD_OWNER.password);
    await gateway(page);
    for (const name of ['Kalinga Agencies', 'Kalinga Retail']) {
      await page.keyboard.press('Alt+F3');
      await page.getByRole('listbox', { name: 'Companies' }).waitFor();
      await page.keyboard.press('Alt+c');
      await field(page, 'Company name').fill(name);
      await page.keyboard.press('Control+a');
      await page.getByRole('option', { name: new RegExp(name) }).waitFor();
      await page.keyboard.press('Escape');
      await gateway(page);
    }
    expect((page as any).errors).toEqual([]);
    await page.context().close();
    owner = await login(CLOUD_OWNER.name, CLOUD_OWNER.password);
    const list = owner.companies;
    expect(list.map((c) => c.name).sort()).toEqual(['Kalinga Agencies', 'Kalinga Retail', 'Kalinga Traders']);
    B = list.find((c) => c.name === 'Kalinga Agencies')!.id;
    C = list.find((c) => c.name === 'Kalinga Retail')!.id;
    // People who exist in some companies only (made after the companies, so nothing is copied along).
    await ok(as(owner, 'POST', '/api/users', A, { name: 'Mina', role: 'manager', password: 'mina-pass-1' }));
    await ok(as(owner, 'POST', '/api/users', B, { name: 'Mina', role: 'manager', password: 'mina-pass-1' }));
    await ok(as(owner, 'POST', '/api/users', A, { name: 'Ravi', role: 'operator', password: 'ravi-pass-1' }));
    await ok(as(owner, 'POST', '/api/users', B, { name: 'Ravi', role: 'manager', password: 'ravi-pass-1' }));
    await ok(as(owner, 'POST', '/api/users', A, { name: 'Dev', role: 'operator', password: 'dev-in-traders' }));
    await ok(as(owner, 'POST', '/api/users', B, { name: 'Dev', role: 'operator', password: 'dev-in-agencies' }));
    await ok(as(owner, 'POST', '/api/users', B, { name: 'Bina', role: 'operator', password: 'bina-pass-1' }));
    await ok(as(owner, 'POST', '/api/users', A, { name: 'Tara', role: 'operator', password: 'tara-pass-1' }));
    await seed(A, 'Traders');
    await seed(B, 'Agencies');
  }, 90_000);

  it('logs each person in to exactly the companies where that name and password are known', async () => {
    const companiesOf = async (n: string, p: string) => (await login(n, p)).companies.map((c) => c.id).sort();
    expect(await companiesOf('Mina', 'mina-pass-1')).toEqual([A, B].sort());
    expect(await companiesOf('Ravi', 'ravi-pass-1')).toEqual([A, B].sort());
    expect(await companiesOf('Bina', 'bina-pass-1')).toEqual([B]);
    expect(await companiesOf('Dev', 'dev-in-traders')).toEqual([A]);
    expect(await companiesOf('Dev', 'dev-in-agencies')).toEqual([B]);
    expect(await companiesOf(CLOUD_OWNER.name, CLOUD_OWNER.password)).toEqual([A, B, C].sort());
    // The role is per company.
    const ravi = await login('Ravi', 'ravi-pass-1');
    expect(Object.fromEntries(ravi.companies.map((c) => [c.id, c.role]))).toEqual({ [A]: 'operator', [B]: 'manager' });
  });

  it('Alt+F3 offers each person only their own companies', async () => {
    const bina = await personPage('Bina', 'bina-pass-1');
    await gateway(bina);
    expect(await topCompany(bina)).toBe('Kalinga Agencies');
    expect(await companiesOffered(bina)).toEqual(['Kalinga Agencies']);
    await bina.context().close();
    const ravi = await personPage('Ravi', 'ravi-pass-1');
    await gateway(ravi);
    expect((await companiesOffered(ravi)).sort()).toEqual(['Kalinga Agencies', 'Kalinga Traders']);
    await ravi.context().close();
  });

  it('a login of company B cannot reach company A or C by changing the company header, query or cookie name', async () => {
    const bina = await login('Bina', 'bina-pass-1');
    expect((await as(bina, 'GET', '/api/ledgers', B)).status).toBe(200);
    for (const other of [A, C]) {
      expect((await as(bina, 'GET', '/api/ledgers', other)).status).toBe(401);
      expect((await as(bina, 'POST', '/api/vouchers', other, { type: 'receipt', date: today, accountId: 1, entries: [] })).status).toBe(401);
      expect((await raw('GET', `/api/ledgers?company=${other}`, { cookie: bina.cookie })).status).toBe(401);
      // Bina's token for B put under company A's cookie name.
      const token = bina.cookie.split('=').slice(1).join('=');
      const forged = `${bina.cookie.split('=')[0].replace(B, other)}=${token}`;
      expect((await raw('GET', '/api/ledgers', { cookie: forged, company: other })).status).toBe(401);
    }
    // Ravi is an operator in A but a Manager in B: his A login does not get B's rights, and vice versa.
    const ravi = await login('Ravi', 'ravi-pass-1');
    expect((await as(ravi, 'GET', '/api/reports/profit-loss', A)).status).toBe(403);
    expect((await as(ravi, 'GET', '/api/reports/profit-loss', B)).status).toBe(200);
  });

  it('does not tell someone who is not logged in (or logged in elsewhere) the names of companies they have no login in', async () => {
    // Bina works only in Kalinga Agencies: the names of the firm's other companies are not hers to see.
    const bina = await login('Bina', 'bina-pass-1');
    const list = await raw('GET', '/api/companies/list', { cookie: bina.cookie, company: B });
    const names = (list.body.companies as any[]).map((c) => c.name);
    const anon = await raw('GET', '/api/companies/list');
    const anonNames = (anon.body.companies as any[]).map((c) => c.name);
    expect({ bina: names, anonymous: anonNames }).toEqual({ bina: ['Kalinga Agencies'], anonymous: [] });
  });

  it('does not list another customer\'s companies when their company number is sent in the header', async () => {
    const made = await fetch(srv.base + '/api/admin/customers', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${srv.setupKey}` },
      body: JSON.stringify({ id: 'other-firm', name: 'Other Firm', plan: 'basic', status: 'active', company: { name: 'Secret Pharma Pvt Ltd' }, owner: { name: 'Boss', password: 'boss-pass-123' } }),
    }).then((r) => r.json()) as any;
    const theirs = made.company.id as string;
    // Nobody logged in, from the firm's own address, asks with the other customer's company number.
    const r = await raw('GET', '/api/companies/list', { company: theirs });
    expect(JSON.stringify(r.body)).not.toContain('Secret Pharma');
    // Our Owner cannot read their books either.
    expect((await as(owner, 'GET', '/api/ledgers', theirs)).status).toBe(401);
  });

  it('a password right in company A only does not lock the same name out of company B (wrong tries counted per company)', async () => {
    // Dev has a different password in each company and logs in to Kalinga Traders five times in a day.
    for (let i = 0; i < 6; i++) expect((await login('Dev', 'dev-in-traders')).companies.map((c) => c.id)).toEqual([A]);
    // Later Dev logs in with the Agencies password: he never typed a wrong one.
    const r = await raw('POST', '/api/cloud/login', { body: { name: 'Dev', password: 'dev-in-agencies' } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.companies.map((c: any) => c.id)).toEqual([B]);
    // And B's edit log does not fill with failed logins for Dev's correct logins to A.
    const audit = await ok(as(owner, 'GET', '/api/audit', B));
    const failed = (Array.isArray(audit) ? audit : audit.rows ?? audit.entries ?? []).filter((e: any) => /login/.test(JSON.stringify(e)) && /failed/.test(JSON.stringify(e)) && /Dev/.test(JSON.stringify(e)));
    expect(failed.length).toBe(0);
  });

  it('disabling a person in company A (one login for the firm) switches them off in B too, where the Owner looks after them; switching on brings both back', async () => {
    const ravi = await login('Ravi', 'ravi-pass-1');
    const raviA = await userId(A, 'Ravi');
    await ok(as(owner, 'PUT', `/api/users/${raviA}`, A, { active: false }));
    expect((await as(ravi, 'GET', '/api/ledgers', A)).status).toBe(401);
    expect((await as(ravi, 'GET', '/api/ledgers', B)).status).toBe(401);
    const refused = await raw('POST', '/api/cloud/login', { body: { name: 'Ravi', password: 'ravi-pass-1' } });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/switched off/);
    await ok(as(owner, 'PUT', `/api/users/${raviA}`, A, { active: true }));
    expect((await login('Ravi', 'ravi-pass-1')).companies.map((c) => c.id).sort()).toEqual([A, B].sort());
  });

  it('shows the rights of the company in use after Alt+F3 (Ravi: operator in Traders, Manager in Agencies)', async () => {
    const page = await personPage('Ravi', 'ravi-pass-1');
    await gateway(page);
    expect(await topCompany(page)).toBe('Kalinga Traders');
    const menu = page.getByRole('menu', { name: 'Gateway of Stockwell' });
    expect(await menu.innerText()).not.toMatch(/Balance Sheet/);
    await switchTo(page, 'Kalinga Agencies');
    await gateway(page);
    expect(await topCompany(page)).toBe('Kalinga Agencies');
    await expect.poll(() => menu.innerText()).toMatch(/Balance Sheet/);
    await page.keyboard.press('b');
    await page.getByRole('cell', { name: 'Closing Stock' }).waitFor();
    await page.keyboard.press('Escape');
    await switchTo(page, 'Kalinga Traders');
    await gateway(page);
    await expect.poll(() => menu.innerText()).not.toMatch(/Balance Sheet/);
    expect((page as any).errors).toEqual([]);
    await page.context().close();
  });

  it('warns before Alt+F3 throws away a half-filled bill, and saves nothing in either company', async () => {
    const page = await personPage(CLOUD_OWNER.name, CLOUD_OWNER.password);
    await gateway(page);
    expect(await topCompany(page)).toBe('Kalinga Traders');
    const before = { a: (await dayBook(owner, A)).length, b: (await dayBook(owner, B)).length };
    await page.keyboard.press('F8');
    await pick(page, 'Party', 'Traders Kirana');
    if (await field(page, 'Account').count()) await pick(page, 'Account', 'Sales');
    await pick(page, 'Item 1', 'Traders Soap');
    await field(page, 'Quantity 1').fill('7');
    await field(page, 'Quantity 1').press('Enter');
    await page.keyboard.press('Alt+F3');
    await page.getByRole('heading', { name: 'Your companies' }).waitFor();
    await page.getByRole('option', { name: /Kalinga Agencies/ }).dblclick();
    // A production app must ask before the typed bill is lost (or keep it).
    const asked = await page.getByRole('alertdialog').or(page.locator('.modal')).first().waitFor({ timeout: 2500 }).then(() => true, () => false);
    await shot(page, 'altf3-half-bill');
    const after = { a: (await dayBook(owner, A)).length, b: (await dayBook(owner, B)).length };
    expect(after).toEqual(before);
    expect(asked, 'switching company with a half-filled bill gave no warning; the bill was silently discarded').toBe(true);
    await page.context().close();
  });

  it('two tabs on two companies at once: each bill lands in the company its tab shows', async () => {
    const page1 = await personPage(CLOUD_OWNER.name, CLOUD_OWNER.password);
    await gateway(page1);
    expect(await topCompany(page1)).toBe('Kalinga Traders');
    const page2 = await page1.context().newPage();
    page2.setDefaultTimeout(8000);
    await page2.goto(srv.base);
    await gateway(page2);
    await switchTo(page2, 'Kalinga Agencies');
    await gateway(page2);
    expect(await topCompany(page2)).toBe('Kalinga Agencies');
    // Tab 1 still says Traders, and its bill goes to Traders.
    await page1.bringToFront();
    expect(await topCompany(page1)).toBe('Kalinga Traders');
    const aBefore = (await dayBook(owner, A)).length, bBefore = (await dayBook(owner, B)).length;
    await page1.keyboard.press('F8');
    await pick(page1, 'Party', 'Traders Kirana');
    if (await field(page1, 'Account').count()) await pick(page1, 'Account', 'Sales');
    await pick(page1, 'Item 1', 'Traders Soap');
    await field(page1, 'Quantity 1').fill('2');
    await field(page1, 'Quantity 1').press('Enter');
    await page1.keyboard.press('Control+a');
    await page1.getByText(/Sales S\/\S+ saved/).first().waitFor();
    // Tab 2 bills in Agencies.
    await page2.bringToFront();
    await page2.keyboard.press('F8');
    await pick(page2, 'Party', 'Agencies Kirana');
    if (await field(page2, 'Account').count()) await pick(page2, 'Account', 'Sales');
    await pick(page2, 'Item 1', 'Agencies Soap');
    await field(page2, 'Quantity 1').fill('3');
    await field(page2, 'Quantity 1').press('Enter');
    await page2.keyboard.press('Control+a');
    await page2.getByText(/Sales S\/\S+ saved/).first().waitFor();
    const a = await dayBook(owner, A), b = await dayBook(owner, B);
    expect(a.length).toBe(aBefore + 1);
    expect(b.length).toBe(bBefore + 1);
    expect(a.at(-1)?.particulars ?? JSON.stringify(a)).toMatch(/Traders Kirana/);
    expect(JSON.stringify(b)).toMatch(/Agencies Kirana/);
    // Items: Traders' stock fell by 2, Agencies' by 3.
    const stock = async (co: string) => (await ok(as(owner, 'GET', '/api/items', co))).find((x: any) => x.id === ids[co].item).stock;
    expect(await stock(A)).toBe(48);
    expect(await stock(B)).toBe(47);
    // After tab 2's switch, a reload of tab 1 must not show one company's name over another's books.
    await page1.reload();
    await gateway(page1);
    const shown = await topCompany(page1);
    const books = await page1.evaluate(async () => (await fetch('/api/company', { headers: { 'x-stockwell-company': localStorage.getItem('stockwell-company') ?? '' } })).json());
    expect(books.name).toBe(shown);
    await page1.context().close();
  }, 90_000);

  it('backup setup: Owner hands it to the Managers; a Manager is asked, an operator never', async () => {
    // Before the hand-over a Manager cannot make a link code, and an operator never can.
    const mina = await login('Mina', 'mina-pass-1');
    const tara = await login('Tara', 'tara-pass-1');
    expect((await as(mina, 'POST', '/api/copy-link', A, {})).status).toBe(403);
    expect((await as(tara, 'POST', '/api/copy-link', A, {})).status).toBe(403);
    expect((await as(tara, 'GET', '/api/backup/setup', A)).status).toBe(403);

    const op = await personPage(CLOUD_OWNER.name, CLOUD_OWNER.password, { backupPrompt: true });
    await op.getByRole('heading', { name: 'Set up backups first' }).waitFor();
    await shot(op, 'backup-setup-owner');
    const text = await op.innerText('body');
    expect(text).toMatch(/Hand this to a Manager/);
    await op.getByRole('button', { name: 'Hand this to a Manager' }).click();
    await op.getByRole('button', { name: 'Hand it over' }).click();
    await op.getByText(/Handed to the Managers/).first().waitFor();
    await op.context().close();

    // Mina (Manager) is asked at her login, in Agencies too (the setup is the firm's).
    const mp = await personPage('Mina', 'mina-pass-1', { backupPrompt: true });
    await mp.getByRole('heading', { name: 'Set up backups first' }).waitFor();
    expect(await mp.getByRole('button', { name: 'Link an office PC' }).count()).toBe(1);
    expect(await mp.getByRole('button', { name: 'Hand this to a Manager' }).count()).toBe(0);
    await mp.context().close();
    expect((await as(mina, 'GET', '/api/backup/setup', B)).body.ask).toBe(true);
    // The Owner is no longer asked.
    const op2 = await personPage(CLOUD_OWNER.name, CLOUD_OWNER.password, { backupPrompt: true });
    await gateway(op2);
    await op2.waitForTimeout(1500);
    expect(await op2.getByRole('heading', { name: 'Set up backups first' }).count()).toBe(0);
    await op2.context().close();
    // Tara (operator) never sees it.
    const tp = await personPage('Tara', 'tara-pass-1', { backupPrompt: true });
    await gateway(tp);
    await tp.waitForTimeout(1500);
    expect(await tp.getByRole('heading', { name: /Set up backups/ }).count()).toBe(0);
    expect((tp as any).errors).toEqual([]);
    await tp.context().close();
    // Now a Manager may make a link code; an operator still not. A Manager still cannot hand it back.
    expect((await as(mina, 'POST', '/api/copy-link', A, {})).status).toBe(200);
    expect((await as(tara, 'POST', '/api/copy-link', A, {})).status).toBe(403);
    expect((await as(mina, 'POST', '/api/backup/setup', A, { hand: null })).status).toBe(403);
    // The Owner takes it back: the Manager's right goes with it.
    await ok(as(owner, 'POST', '/api/backup/setup', A, { hand: null }));
    expect((await as(mina, 'POST', '/api/copy-link', A, {})).status).toBe(403);
  }, 90_000);

  let key = '';
  it('office PC link code: works once, for 15 minutes, gives a key that reads only this firm\'s books', async () => {
    const made = await ok(as(owner, 'POST', '/api/copy-link', A, {}));
    expect(made.code).toMatch(/^\d{8}$/);
    const mins = (Date.parse(made.until) - Date.now()) / 60_000;
    expect(mins).toBeGreaterThan(14);
    expect(mins).toBeLessThanOrEqual(15.1);
    // Typed with a space, as shown on screen.
    const first = await raw('POST', '/api/copy/link', { body: { code: `${made.code.slice(0, 4)} ${made.code.slice(4)}`, label: 'Counter PC' } });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    key = first.body.key;
    const again = await raw('POST', '/api/copy/link', { body: { code: made.code, label: 'Thief PC' } });
    expect(again.status).toBe(403);
    expect(again.body.error).toMatch(/not right|15 minutes/);
    expect((await raw('POST', '/api/copy/link', { body: { code: '1234567' } })).status).toBe(403);
    const auth = { authorization: `Bearer ${key}` };
    const list = await raw('GET', '/api/copy/companies', { headers: auth });
    expect(list.body.companies.map((c: any) => c.id).sort()).toEqual([A, B, C].sort());
    // Only reading: nothing else of the books.
    expect((await raw('GET', '/api/ledgers', { headers: auth, company: A })).status).toBe(401);
    expect((await raw('DELETE', `/api/copy/companies/${A}`, { headers: auth })).status).toBe(405);
    const keys = await ok(as(owner, 'GET', '/api/cloud-copy-keys', A));
    expect(keys.find((k: any) => k.label === 'Counter PC')).toMatchObject({ made_by: CLOUD_OWNER.name });
    // An operator does not see the keys.
    expect((await as(await login('Tara', 'tara-pass-1'), 'GET', '/api/cloud-copy-keys', A)).status).toBe(403);
  });

  it('the office PC key cannot be used to enter bills as a person of the firm who did not make them (Owner impersonation)', async () => {
    // Whoever holds the PC's key (a file on the office PC) sends a bill "made by the Owner", dated 40 days ago, which no
    // operator may enter. The cloud must not take the key holder's word for who made it.
    const old = new Date(Date.now() - 40 * 86_400_000).toISOString().slice(0, 10);
    const r = await raw('POST', `/api/copy/companies/${A}/offline`, {
      headers: { authorization: `Bearer ${key}` },
      body: { user: CLOUD_OWNER.name, kind: 'voucher', input: { type: 'receipt', date: old, number: `RX/${fy}/99`, accountId: (await ok(as(owner, 'GET', '/api/ledgers', A))).find((l: any) => l.name === 'Cash').id, entries: [{ ledgerId: ids[A].party, amount: 100 }] } },
    });
    expect(r.status, `saved as the Owner with only the PC key: ${JSON.stringify(r.body)}`).not.toBe(200);
  });

  it('company settings and "main PC"/desktop words never show on the cloud site, for any role', async () => {
    const people: [string, string][] = [[CLOUD_OWNER.name, CLOUD_OWNER.password], ['Mina', 'mina-pass-1'], ['Tara', 'tara-pass-1']];
    const found: string[] = [];
    for (const [n, p] of people) {
      const page = await personPage(n, p);
      await gateway(page);
      const visit = async (label: string, keys: string[]) => {
        for (const k of keys) await page.keyboard.press(k);
        await page.waitForTimeout(700);
        const t = await page.innerText('body');
        const m = t.match(/[^\n]*(main PC|desktop app|Windows app|this PC|on the PC|folder on|Documents\\Stockwell)[^\n]*/i);
        if (m) found.push(`${n} / ${label}: "${m[0].trim().slice(0, 160)}"`);
        for (let i = 0; i < 4; i++) await page.keyboard.press('Escape');
        await gateway(page).catch(() => {});
      };
      await visit('Gateway', []);
      await visit('Alt+F3 companies', ['Alt+F3']);
      await visit('F3 company settings', ['F3']);
      await visit('F11 features', ['F11']);
      await visit('Backup (U)', ['u']);
      await visit('Import from Tally (I)', ['i']);
      await visit('Export (X)', ['x']);
      await visit('Sales voucher F12 configure', ['F8', 'F12']);
      expect((page as any).errors, `${n}: page errors`).toEqual([]);
      await page.context().close();
    }
    expect(found).toEqual([]);
  }, 120_000);

  describe('the office PC working without internet while others bill online', () => {
    let pc1: Awaited<ReturnType<typeof buildApp>>;
    let pc2: Awaited<ReturnType<typeof buildApp>>;
    async function local(pc: typeof pc1, method: string, url: string, company: string, token?: string, payload?: unknown) {
      const r = await pc.app.inject({ method, url, payload, headers: { 'x-stockwell-company': company, ...(token ? { 'x-stockwell-token': token } : {}) } });
      return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
    }
    const pcLogin = async (pc: typeof pc1, company: string, name: string, pw: string) => {
      const r = await local(pc, 'POST', '/api/login', company, undefined, { name, password: pw });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body.token as string;
    };
    async function linkPc(label: string) {
      const pc = await buildApp({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mu-pc-')), offline: true, uiDir: path.resolve('dist/ui') });
      const code = (await ok(as(owner, 'POST', '/api/copy-link', A, {}))).code;
      const v = await pc.cloudCopy!.link({ url: srv.base, code, label });
      expect(v).toMatchObject({ hasKey: true, last: { ok: true } });
      return pc;
    }
    beforeAll(async () => {
      pc1 = await linkPc('Counter 1');
      pc2 = await linkPc('Counter 2');
    }, 120_000);
    afterAll(async () => { await pc1?.app.close(); await pc2?.app.close(); });

    it('keeps every company of the firm on the office PC, with each company\'s own logins', async () => {
      expect(pc1.store.list().map((c) => c.name).sort()).toEqual(['Kalinga Agencies', 'Kalinga Retail', 'Kalinga Traders']);
      await pcLogin(pc1, B, 'Bina', 'bina-pass-1');
      expect((await local(pc1, 'POST', '/api/login', A, undefined, { name: 'Bina', password: 'bina-pass-1' })).status).not.toBe(200);
    });

    let sx: Record<string, any> = {};
    it('bills offline on two counters while the online operator bills on the cloud; each bill ends up with its own number of the one series, and stock is right', async () => {
      const tara1 = await pcLogin(pc1, A, 'Tara', 'tara-pass-1');
      const mina2 = await pcLogin(pc2, A, 'Mina', 'mina-pass-1');
      const bina1 = await pcLogin(pc1, B, 'Bina', 'bina-pass-1');
      const stockA0 = (await ok(as(owner, 'GET', '/api/items', A))).find((x: any) => x.id === ids[A].item).stock;
      const bill = (qty: number, co = A) => ({ type: 'sales', date: today, partyId: ids[co].party, lines: [{ itemId: ids[co].item, qty, rate: 4000 }] });
      const s1 = await local(pc1, 'POST', '/api/vouchers', A, tara1, bill(2));
      const s2 = await local(pc2, 'POST', '/api/vouchers', A, mina2, bill(3));
      const sb = await local(pc1, 'POST', '/api/vouchers', B, bina1, bill(4, B));
      expect([s1.status, s2.status, sb.status]).toEqual([200, 200, 200]);
      sx = { pc1: s1.body.number, pc2: s2.body.number, b: sb.body.number };
      // Meanwhile online.
      const tara = await login('Tara', 'tara-pass-1');
      const online = await ok(as(tara, 'POST', '/api/vouchers', A, bill(1)));
      expect(online.number).toMatch(new RegExp(`^S/${fy.replace('-', '\\-')}/\\d+$`));
      // Internet back on both counters.
      for (const pc of [pc1, pc2]) { pc.sync!.online = true; await pc.sync!.sync(); }
      // Both counters carried on the same series from the same place, so they printed the same number (the screen
      // asks to bill on one PC at a time); online took it too. Each bill moves to its own number when it goes up.
      expect(sx.pc1).toBe(sx.pc2);
      const r1 = pc1.sync!.status().recent.find((r: any) => r.number === sx.pc1 && r.user === 'Tara')!;
      const r2 = pc2.sync!.status().recent.find((r: any) => r.number === sx.pc2 && r.user === 'Mina')!;
      expect([r1.state, r2.state]).toEqual(['sent', 'sent']);
      const book = await dayBook(owner, A);
      const regular = book.filter((v) => !v.optional && v.type === 'sales');
      const nums = regular.map((v) => v.number);
      expect(new Set(nums).size).toBe(nums.length);
      // Both counters' bills are in the books as regular bills, each with its own number, and the counters whose
      // printed number went to another bill show the new one, to reprint.
      expect(nums).toEqual(expect.arrayContaining([r1.cloudNumber, r2.cloudNumber, online.number]));
      expect(new Set([r1.cloudNumber, r2.cloudNumber, online.number]).size, JSON.stringify({ r1, r2, online: online.number, nums })).toBe(3);
      expect(r1.cloudNumber !== sx.pc1 && r2.cloudNumber !== sx.pc2).toBe(true);
      sx = { pc1: r1.cloudNumber!, pc2: r2.cloudNumber!, b: sx.b };
      const stockA = (await ok(as(owner, 'GET', '/api/items', A))).find((x: any) => x.id === ids[A].item).stock;
      expect(stockA).toBe(stockA0 - 2 - 3 - 1);
      // Agencies' offline bill went into Agencies, not Traders.
      expect((await dayBook(owner, B)).map((v) => v.number)).toContain(sx.b);
      // (and not into Traders: Traders' stock above fell only by its own three bills.)
    }, 120_000);

    it('a bill made offline by someone disabled online meanwhile is not lost: it is kept as an optional voucher with the reason', async () => {
      for (const pc of [pc1]) pc.sync!.online = false;
      const tara1 = await pcLogin(pc1, A, 'Tara', 'tara-pass-1');
      const s = await local(pc1, 'POST', '/api/vouchers', A, tara1, { type: 'sales', date: today, partyId: ids[A].party, narration: 'tara offline', lines: [{ itemId: ids[A].item, qty: 1, rate: 4000 }] });
      expect(s.status).toBe(200);
      // The Owner disables Tara online (she left) before the PC is back online.
      await ok(as(owner, 'PUT', `/api/users/${await userId(A, 'Tara')}`, A, { active: false }));
      pc1.sync!.online = true;
      await pc1.sync!.sync();
      const st = pc1.sync!.status();
      const mine = st.recent.find((r: any) => r.number === s.body.number);
      const book = await dayBook(owner, A);
      const inCloud = book.find((v) => (v.number === s.body.number) || (v.optional && /tara offline|numbered S/.test(v.narration ?? '') && (v.narration ?? '').includes(s.body.number)));
      // Restore for later tests (and refresh the PC's copy so Tara can log in there again).
      await ok(as(owner, 'PUT', `/api/users/${await userId(A, 'Tara')}`, A, { active: true }));
      // A copy is fetched at most hourly unless asked for (it reads the whole company in the cloud): asked for here.
      await pc1.cloudCopy!.run(true);
      console.log('PC BOOKS STILL HAVE TARA BILL?', JSON.stringify((await local(pc1, 'GET', `/api/reports/day-book?from=${today}&asOf=${today}`, A, await pcLogin(pc1, A, 'Mina', 'mina-pass-1'))).body.filter((v: any) => v.number === s.body.number)));
      expect({ state: mine?.state, inCloud: !!inCloud }, `outbox: ${JSON.stringify(mine)}`).toEqual({ state: 'kept', inCloud: true });
    }, 90_000);

    it('a bill refused for stock is visible to the Owner as an optional voucher with a clear reason', async () => {
      pc1.sync!.online = false;
      const tara1 = await pcLogin(pc1, A, 'Tara', 'tara-pass-1');
      const stock = (await ok(as(owner, 'GET', '/api/items', A))).find((x: any) => x.id === ids[A].item).stock;
      const s = await local(pc1, 'POST', '/api/vouchers', A, tara1, { type: 'sales', date: today, partyId: ids[A].party, lines: [{ itemId: ids[A].item, qty: stock, rate: 4000 }] });
      expect(s.status, JSON.stringify(s.body)).toBe(200);
      // Online, Mina sells part of that stock meanwhile.
      await ok(as(await login('Mina', 'mina-pass-1'), 'POST', '/api/vouchers', A, { type: 'sales', date: today, partyId: ids[A].party, lines: [{ itemId: ids[A].item, qty: 5, rate: 4000 }] }));
      pc1.sync!.online = true;
      await pc1.sync!.sync();
      const mine = pc1.sync!.status().recent.find((r: any) => r.number === s.body.number);
      expect(mine?.state).toBe('kept');
      expect(mine?.error).toMatch(/stock/i);
      const opt = (await dayBook(owner, A)).find((v) => v.optional && (v.narration ?? '').includes(s.body.number));
      expect(opt?.narration).toMatch(/without internet by Tara/);
      expect(opt?.narration).toMatch(/stock/i);
      expect(opt?.narration).not.toMatch(/undefined|\{|\}/);
      // Stock is not driven negative by it.
      expect((await ok(as(owner, 'GET', '/api/items', A))).find((x: any) => x.id === ids[A].item).stock).toBeGreaterThanOrEqual(0);
    }, 90_000);
  });
});
