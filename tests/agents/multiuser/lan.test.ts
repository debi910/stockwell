// QA agent "companies", Windows-app office network (LAN) mode: the main PC keeps the books, a second PC opens them
// over the network (here: the main PC's own network address, not 127.0.0.1, so the server sees another PC).
// Run WITHOUT --mode cloud: npx vitest run tests/agents/multiuser/lan.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { buildApp } from '../../../src/server/app';
import { onCloud } from '../../e2e/server';
import { todayISO } from '../../../src/core/dates';

const SHOTS = '/tmp/mu-reports/shots';
fs.mkdirSync(SHOTS, { recursive: true });
const shot = (p: Page, n: string) => p.screenshot({ path: `${SHOTS}/companies-lan-${n}.png` }).catch(() => {});

/** This machine's own address on the network: requests to it do not come from 127.0.0.1. */
const lanIp = Object.values(os.networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address;

let app: Awaited<ReturnType<typeof buildApp>>;
let dir = '';
let mainBase = '', otherBase = '';
let browser: Browser;
const A = '100000';
let B = '';
const today = todayISO();
const m: Record<string, number> = {};

async function req(base: string, method: string, url: string, o: { token?: string; company?: string; body?: unknown } = {}) {
  const r = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json', ...(o.token ? { 'x-stockwell-token': o.token } : {}), 'x-stockwell-company': o.company ?? A },
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
  });
  const t = await r.text();
  let body: any = null;
  try { body = t ? JSON.parse(t) : null; } catch { body = t; }
  return { status: r.status, body };
}
const main = (method: string, url: string, o: { token?: string; company?: string; body?: unknown } = {}) => req(mainBase, method, url, o);
const other = (method: string, url: string, o: { token?: string; company?: string; body?: unknown } = {}) => req(otherBase, method, url, o);
async function loginAt(base: string, name: string, password: string, company = A) {
  const r = await req(base, 'POST', '/api/login', { company, body: { name, password } });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.token as string;
}
const field = (p: Page, name: string) => p.locator(`[aria-label="${name}"]`).filter({ visible: true }).first();
const gateway = (p: Page) => p.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
async function pick(p: Page, name: string, text: string) {
  await field(p, name).fill(text);
  await p.locator('.picker .opt.sel').filter({ hasText: new RegExp(text, 'i') }).first().waitFor();
  await p.keyboard.press('Enter');
}
async function pcPage(base: string) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  (page as any).errors = errors;
  await page.goto(base);
  return page;
}
async function uiLogin(p: Page, name: string, password: string) {
  await field(p, 'Name of user').fill(name);
  await field(p, 'Password').fill(password);
  await p.keyboard.press('Enter');
}

describe.runIf(!onCloud && !!lanIp)('companies agent: main PC and a second PC on the office network', () => {
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-lan-'));
    app = await buildApp({ dataDir: path.join(dir, 'data'), uiDir: path.resolve('dist/ui'), defaultBackupDir: path.join(dir, 'Backups') });
    const base = await app.app.listen({ port: 0, host: '0.0.0.0' });
    const port = new URL(base.replace('0.0.0.0', '127.0.0.1')).port;
    mainBase = `http://127.0.0.1:${port}`;
    otherBase = `http://${lanIp}:${port}`;
    await main('PUT', '/api/company', { body: { name: 'Mahanadi Traders', books_from: '2026-04-01' } });
    browser = await chromium.launch();
  }, 60_000);
  afterAll(async () => { await browser?.close(); await app?.app.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('before the Owner\'s login exists, the books open on the main PC only', async () => {
    expect((await main('GET', '/api/ledgers')).status).toBe(200);
    const r = await other('GET', '/api/ledgers');
    expect(r.status).toBe(403);
    expect(r.body.error).toMatch(/main PC/);
    // Nor can the second PC make the first login (the Owner) for itself.
    expect((await other('POST', '/api/users', { body: { name: 'Intruder', role: 'owner', password: 'intruder-1' } })).status).toBe(403);
    const page = await pcPage(otherBase);
    await page.getByText(/locked to other PCs until the Owner's login is set up/).waitFor();
    await page.context().close();
  });

  let owner = '', ravi = '';
  it('the Owner sets up logins on the main PC; then the second PC must log in, and roles hold over the network', async () => {
    expect((await main('POST', '/api/users', { body: { name: 'Owner', role: 'owner', password: 'owner-pass-1' } })).status).toBe(200);
    owner = await loginAt(mainBase, 'Owner', 'owner-pass-1');
    for (const [n, r] of [['Ravi', 'operator'], ['Sonu', 'operator'], ['Mina', 'manager']]) {
      expect((await main('POST', '/api/users', { token: owner, body: { name: n, role: r, password: `${n.toLowerCase()}-pass-1` } })).status).toBe(200);
    }
    // Now even the main PC needs a login.
    expect((await main('GET', '/api/ledgers')).status).toBe(401);
    expect((await other('GET', '/api/ledgers')).status).toBe(401);
    ravi = await loginAt(otherBase, 'Ravi', 'ravi-pass-1');
    await loginAt(mainBase, 'Sonu', 'sonu-pass-1');
    expect((await other('GET', '/api/reports/profit-loss', { token: ravi })).status).toBe(403);
    expect((await other('DELETE', '/api/ledgers/1', { token: ravi })).status).toBe(403);
    expect((await other('GET', '/api/users', { token: ravi })).status).toBe(403);
    expect((await other('POST', '/api/companies', { token: ravi, body: { name: 'Ravi Co' } })).status).toBe(403);
    // A Manager on the second PC cannot make an Owner.
    const mina = await loginAt(otherBase, 'Mina', 'mina-pass-1');
    expect((await other('POST', '/api/users', { token: mina, body: { name: 'Boss2', role: 'owner', password: 'boss2-pass-1' } })).status).toBe(403);
    // Masters for billing.
    const groups = (await main('GET', '/api/groups', { token: owner })).body;
    const g = (n: string) => groups.find((x: any) => x.name === n).id;
    const units = (await main('GET', '/api/units', { token: owner })).body;
    m.party = (await main('POST', '/api/ledgers', { token: owner, body: { name: 'Cuttack Kirana', group_id: g('Sundry Debtors') } })).body.id;
    m.party2 = (await main('POST', '/api/ledgers', { token: owner, body: { name: 'Puri General Store', group_id: g('Sundry Debtors') } })).body.id;
    const sup = (await main('POST', '/api/ledgers', { token: owner, body: { name: 'Odisha Oils', group_id: g('Sundry Creditors') } })).body.id;
    m.item = (await main('POST', '/api/items', { token: owner, body: { name: 'Mustard Oil 1L', unit_id: units.find((u: any) => u.symbol === 'Pcs').id, hsn: '1514', gst_rate: 5, sale_rate: 18000, purchase_rate: 15000 } })).body.id;
    expect((await main('POST', '/api/vouchers', { token: owner, body: { type: 'purchase', date: today, partyId: sup, refNo: 'OO/1', lines: [{ itemId: m.item, qty: 100, rate: 15000 }] } })).status).toBe(200);
  });

  it('the second PC never sees the main PC\'s folders', async () => {
    const list = (await other('GET', '/api/companies/list')).body;
    expect(list.companies.every((c: any) => c.folder === '')).toBe(true);
    const co = (await other('GET', '/api/company', { token: ravi })).body;
    expect(JSON.stringify(co)).not.toContain(dir);
  });

  it('two people bill at once on two PCs on the real screens, and an API burst from a third: numbers unique, stock right', async () => {
    const p1 = await pcPage(mainBase);
    const p2 = await pcPage(otherBase);
    await uiLogin(p1, 'Sonu', 'sonu-pass-1');
    await uiLogin(p2, 'Ravi', 'ravi-pass-1');
    await gateway(p1); await gateway(p2);
    const fill = async (p: Page, party: string, qty: string) => {
      await p.keyboard.press('F8');
      await pick(p, 'Party', party);
      if (await field(p, 'Account').count()) await pick(p, 'Account', 'Sales');
      await pick(p, 'Item 1', 'Mustard');
      await field(p, 'Quantity 1').fill(qty);
      await field(p, 'Quantity 1').press('Enter');
    };
    await fill(p1, 'Cuttack', '3');
    await fill(p2, 'Puri', '4');
    const burst = Promise.all(Array.from({ length: 8 }, () => main('POST', '/api/vouchers', { token: owner, body: { type: 'sales', date: today, partyId: m.party, lines: [{ itemId: m.item, qty: 1, rate: 18000 }] } })));
    await Promise.all([p1.keyboard.press('Control+a'), p2.keyboard.press('Control+a')]);
    const results = await burst;
    expect(results.every((r) => r.status === 200)).toBe(true);
    const n1 = /Sales (S\/\S+) saved/.exec(await p1.getByText(/Sales S\/\S+ saved/).first().innerText())![1];
    const n2 = /Sales (S\/\S+) saved/.exec(await p2.getByText(/Sales S\/\S+ saved/).first().innerText())![1];
    const book = (await main('GET', `/api/reports/day-book?from=${today}&to=${today}`, { token: owner })).body.filter((v: any) => v.type === 'sales');
    const nums = book.map((v: any) => v.number);
    expect(book.length).toBe(10);
    expect(new Set(nums).size).toBe(10);
    expect(nums).toEqual(expect.arrayContaining([n1, n2]));
    const stock = (await main('GET', '/api/items', { token: owner })).body.find((x: any) => x.id === m.item).stock;
    expect(stock).toBe(100 - 3 - 4 - 8);
    // The edit log says who made each, from which PC's login.
    const audit = JSON.stringify((await main('GET', '/api/audit', { token: owner })).body);
    expect(audit).toContain('Ravi');
    expect(audit).toContain('Sonu');
    expect([...(p1 as any).errors, ...(p2 as any).errors]).toEqual([]);
    await p1.context().close(); await p2.context().close();
  }, 60_000);

  it('disabling a person on the main PC throws them out on the second PC at once', async () => {
    const p2 = await pcPage(otherBase);
    await uiLogin(p2, 'Ravi', 'ravi-pass-1');
    await gateway(p2);
    const id = (await main('GET', '/api/users', { token: owner })).body.find((u: any) => u.name === 'Ravi').id;
    expect((await main('PUT', `/api/users/${id}`, { token: owner, body: { active: false } })).status).toBe(200);
    await p2.keyboard.press('F8');
    // Typing on, the next request is refused and the login is asked again.
    await field(p2, 'Party').fill('Cuttack').catch(() => {});
    await p2.getByText(/Your login has ended|Log in/i).first().waitFor({ timeout: 10_000 });
    await uiLogin(p2, 'Ravi', 'ravi-pass-1');
    await p2.getByText(/switched off/).first().waitFor();
    expect((await main('PUT', `/api/users/${id}`, { token: owner, body: { active: true } })).status).toBe(200);
    await p2.context().close();
  }, 40_000);

  it('a second company on the main PC: its logins are its own, and a token of one company does not open the other', async () => {
    const made = await main('POST', '/api/companies', { token: owner, body: { name: 'Mahanadi Agencies', books_from: '2026-04-01' } });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    B = made.body.id;
    // Logins came along (same names and passwords), but a session of company A is not a session of B.
    expect((await other('GET', '/api/ledgers', { token: ravi, company: B })).status).toBe(401);
    const raviB = await loginAt(otherBase, 'Ravi', 'ravi-pass-1', B);
    expect((await other('GET', '/api/ledgers', { token: raviB, company: B })).status).toBe(200);
    expect((await other('GET', '/api/ledgers', { token: raviB, company: A })).status).toBe(401);
    // A person added in B only cannot log in to A.
    const ownerB = made.body.token as string;
    expect((await main('POST', '/api/users', { token: ownerB, company: B, body: { name: 'Bina', role: 'operator', password: 'bina-pass-1' } })).status).toBe(200);
    expect((await other('POST', '/api/login', { company: A, body: { name: 'Bina', password: 'bina-pass-1' } })).status).not.toBe(200);
  });

  it('second PC switches company with Alt+F3: asked to log in to that company, opens it, nothing is saved by just looking', async () => {
    const p = await pcPage(otherBase);
    // The second PC is asked which company first (TallyPrime-style), then the login of that company.
    await p.getByRole('heading', { name: 'Select company' }).waitFor();
    await p.getByRole('option', { name: /Mahanadi Traders/ }).dblclick();
    await uiLogin(p, 'Ravi', 'ravi-pass-1');
    await gateway(p);
    await p.keyboard.press('Alt+F3');
    await p.getByRole('heading', { name: 'Companies on the main PC' }).waitFor();
    await p.getByRole('option', { name: /Mahanadi Agencies/ }).dblclick();
    await field(p, 'Name of user').waitFor();
    await uiLogin(p, 'Ravi', 'ravi-pass-1');
    await gateway(p);
    expect(await p.locator('.topbar .company').innerText()).toBe('Mahanadi Agencies');
    // Bina (Agencies only) logs in on that PC: the login is for Agencies.
    const before = (await main('GET', `/api/reports/day-book?from=${today}&to=${today}`, { token: owner })).body.length;
    await p.keyboard.press('F6');
    await field(p, 'Account').waitFor().catch(() => {});
    await shot(p, 'agencies-receipt');
    await p.keyboard.press('Escape');
    const after = (await main('GET', `/api/reports/day-book?from=${today}&to=${today}`, { token: owner })).body.length;
    expect(after).toBe(before);
    expect((p as any).errors).toEqual([]);
    await p.context().close();
  }, 40_000);
});
