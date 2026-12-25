// QA agent "roles": users, roles and permissions on Stockwell Cloud, click by click, one browser context per person.
// Run: npx vitest run --mode cloud tests/agents/multiuser/roles.test.ts
// Each failing test is a bug (see /tmp/mu-reports/roles.md). Nothing is skipped on purpose.
import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from '../../e2e/server';
import { addDays, todayISO } from '../../../src/core/dates';

const C = '100000';
const SHOTS = '/tmp/mu-reports/shots';
fs.mkdirSync(SHOTS, { recursive: true });

let srv: TestServer;
let browser: Browser;
const contexts: BrowserContext[] = [];
const pageErrors: string[] = [];
const today = todayISO();
const back = (n: number) => addDays(today, -n);
/** 2026-12-21 as typed in Stockwell: 21-12-26. */
const typed = (iso: string) => { const [y, m, d] = iso.split('-'); return `${Number(d)}-${Number(m)}-${y.slice(2)}`; };

type Who = { name: string; cookie: string };
const ids: Record<string, number> = {};
const m: Record<string, any> = {};

// ---------- API helpers (each person their own cookie) ----------
async function raw(method: string, path: string, o: { cookie?: string; body?: unknown; company?: string | null } = {}) {
  const res = await fetch(srv.base + path, {
    method,
    headers: { 'content-type': 'application/json', origin: srv.base, ...(o.cookie ? { cookie: o.cookie } : {}), ...(o.company === null ? {} : { 'x-stockwell-company': o.company ?? C }) },
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
  });
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: res.status, body, cookies: res.headers.getSetCookie() };
}
const cookieOf = (cookies: string[]) => cookies.map((c) => c.split(';')[0]).join('; ');
async function apiLogin(name: string, password: string): Promise<Who> {
  const r = await raw('POST', '/api/cloud/login', { body: { name, password }, company: null });
  if (r.status !== 200) throw new Error(`login ${name}: ${r.status} ${JSON.stringify(r.body)}`);
  return { name, cookie: cookieOf(r.cookies) };
}
const call = (who: Who, method: string, path: string, body?: unknown) => raw(method, path, { cookie: who.cookie, body });

// ---------- browser helpers ----------
async function person(opts: { gatewayStart?: boolean } = {}): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  contexts.push(ctx);
  await ctx.addInitScript((gw) => {
    try {
      localStorage.setItem('stockwell-backup-setup-later', '9999-12-31');
      if (gw) localStorage.setItem('stockwell-owner-start', 'gateway');
    } catch { /* */ }
  }, !!opts.gatewayStart);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => pageErrors.push(`${expect.getState().currentTestName}: ${e.message}`));
  return page;
}
const f = (page: Page, name: string) => page.locator(`[aria-label="${name}"]`).filter({ visible: true }).first();
async function logIn(page: Page, name: string, password: string) {
  await page.goto(srv.base);
  await f(page, 'Name of user').fill(name);
  await f(page, 'Password').fill(password);
  await page.keyboard.press('Enter');
}
const gateway = (page: Page) => page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
async function pick(page: Page, name: string, text: string) {
  await f(page, name).fill(text);
  await page.locator('.picker .opt.sel').filter({ hasText: new RegExp(text, 'i') }).first().waitFor();
  await page.keyboard.press('Enter');
  // The screen moves the cursor to the next field a moment after Enter (as for a person). Wait for that, so the
  // next step's typing cannot land in a field the cursor is just leaving or arriving at (a slow machine).
  await page.waitForFunction((n) => document.activeElement?.getAttribute('aria-label') !== n, name, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(50);
}
const errorToast = (page: Page) => page.locator('[data-sonner-toast][data-type="error"]:not([data-qa-seen])');
/** Marks the toasts on screen as seen (an attribute only: removing them would upset React). */
const markToastsSeen = (page: Page) => page.evaluate(() => document.querySelectorAll('[data-sonner-toast]').forEach((t) => t.setAttribute('data-qa-seen', '1')));
const anyToast = (page: Page) => page.locator('[data-sonner-toast]:not([data-qa-seen])');
async function menuItems(page: Page, menu: string) {
  await page.getByRole('menu', { name: menu }).waitFor();
  return (await page.getByRole('menu', { name: menu }).getByRole('menuitem').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
}
const shot = (page: Page, name: string) => page.screenshot({ path: `${SHOTS}/roles-${name}.png` }).catch(() => {});
async function toGateway(page: Page) {
  for (let i = 0; i < 8; i++) {
    if (await page.getByRole('menu', { name: 'Gateway of Stockwell' }).isVisible().catch(() => false)) return;
    if (await page.getByRole('alertdialog').isVisible().catch(() => false)) { await page.keyboard.press('y'); continue; }
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
  }
  if (!(await page.getByRole('menu', { name: 'Gateway of Stockwell' }).isVisible().catch(() => false))) await shot(page, `stuck-${Date.now()}`);
  await gateway(page);
}
/** Types a sales bill on the open screen (F8): date, party, one item, quantity, then Ctrl+A. */
async function typeSale(page: Page, date: string, qty: string) {
  await page.keyboard.press('F8');
  await f(page, 'Date').waitFor();
  await f(page, 'Date').fill(typed(date));
  await pick(page, 'Party', 'Ramesh');
  await pick(page, 'Item 1', 'Ghee');
  await f(page, 'Quantity 1').fill(qty);
  await markToastsSeen(page);
  await page.keyboard.press('Control+a');
  await anyToast(page).first().waitFor();
}
const salesOn = async (who: Who, date: string) => ((await call(who, 'GET', `/api/reports/day-book?from=${date}&to=${date}`)).body as any[]).filter((v) => v.type === 'sales');

let owner: Who;
let ownerPage: Page;

describe.runIf(onCloud)('users, roles and permissions (agent: roles)', () => {
  beforeAll(async () => {
    srv = await startServer({ name: 'agent-roles', company: 'Kalinga Test Traders' });
    owner = await apiLogin(CLOUD_OWNER.name, CLOUD_OWNER.password);
    const groups = (await call(owner, 'GET', '/api/groups')).body as any[];
    const g = (n: string) => groups.find((x) => x.name === n).id;
    const pcs = ((await call(owner, 'GET', '/api/units')).body as any[]).find((u) => u.symbol === 'Pcs').id;
    m.party = (await call(owner, 'POST', '/api/ledgers', { name: 'Ramesh Test Store', group_id: g('Sundry Debtors') })).body;
    m.supplier = (await call(owner, 'POST', '/api/ledgers', { name: 'Test Dairy Supplier', group_id: g('Sundry Creditors') })).body;
    m.item = (await call(owner, 'POST', '/api/items', { name: 'Test Cow Ghee 1L', unit_id: pcs, hsn: '0405', gst_rate: 12, sale_rate: 60000, purchase_rate: 55000 })).body;
    expect((await call(owner, 'POST', '/api/vouchers', { type: 'purchase', date: back(10), partyId: m.supplier.id, refNo: 'P-1', lines: [{ itemId: m.item.id, qty: 500, rate: 55000 }] })).status).toBe(200);
    // The Owner's own bills from 5 and 2 days back.
    m.owner5 = (await call(owner, 'POST', '/api/vouchers', { type: 'sales', date: back(5), partyId: m.party.id, lines: [{ itemId: m.item.id, qty: 2, rate: 60000 }] })).body;
    m.owner2 = (await call(owner, 'POST', '/api/vouchers', { type: 'sales', date: back(2), partyId: m.party.id, lines: [{ itemId: m.item.id, qty: 2, rate: 60000 }] })).body;
    expect(m.owner5.id).toBeTruthy();
    browser = await chromium.launch();
  }, 120_000);

  afterAll(async () => {
    for (const c of contexts) await c.close().catch(() => {});
    await browser?.close();
    await srv?.close();
  });

  // =====================================================================================================
  describe('1. the Owner makes the staff logins on the screens', () => {
    it('creates a Manager and two Billing operators from F3 → Users and passwords', async () => {
      ownerPage = await person({ gatewayStart: true });
      await logIn(ownerPage, CLOUD_OWNER.name, CLOUD_OWNER.password);
      await gateway(ownerPage);
      await ownerPage.keyboard.press('F3');
      await ownerPage.getByRole('button', { name: 'Users and passwords' }).click();
      await f(ownerPage, 'User name').waitFor();
      for (const [name, role, pw] of [['Mina', 'manager', 'mina-pass-1'], ['Ravi', 'operator', 'ravi-pass-1'], ['Sonu', 'operator', 'sonu-pass-1']]) {
        await f(ownerPage, 'User name').fill(name);
        await f(ownerPage, 'Role').selectOption(role);
        await f(ownerPage, 'Password').fill(pw);
        await ownerPage.keyboard.press('Control+a');
        await ownerPage.getByText(`User ${name} added`).waitFor();
        await ownerPage.getByRole('cell', { name, exact: true }).waitFor();
      }
      await shot(ownerPage, 'users-list');
      const list = (await call(owner, 'GET', '/api/users')).body as any[];
      for (const u of list) ids[u.name] = u.id;
      expect(list.map((u) => [u.name, u.role, u.active])).toEqual([['Owner', 'owner', 1], ['Mina', 'manager', 1], ['Ravi', 'operator', 1], ['Sonu', 'operator', 1]]);
      // The new users show as "Never" logged in.
      const row = ownerPage.getByRole('row').filter({ hasText: 'Ravi' });
      expect(await row.innerText()).toMatch(/Billing operator[\s\S]*Active[\s\S]*Never/);
    });

    it('refuses a second user whose name differs only in case, with a plain message', async () => {
      await f(ownerPage, 'User name').fill('ravi');
      await f(ownerPage, 'Role').selectOption('operator');
      await f(ownerPage, 'Password').fill('other-pass-1');
      await ownerPage.keyboard.press('Control+a');
      await errorToast(ownerPage).first().waitFor();
      const msg = await errorToast(ownerPage).first().innerText();
      // A plain sentence, never the database's own words.
      expect(msg).not.toMatch(/UNIQUE|constraint|SQLITE|users\.name/i);
      expect(msg).toMatch(/already|exists|taken/i);
      expect(((await call(owner, 'GET', '/api/users')).body as any[]).length).toBe(4);
    });

    it('refuses a too-short password on the screen with a plain message', async () => {
      await f(ownerPage, 'User name').fill('Short Pass');
      await f(ownerPage, 'Password').fill('abc');
      await ownerPage.keyboard.press('Control+a');
      await ownerPage.getByText('Password must be at least 6 characters.').waitFor();
      await f(ownerPage, 'User name').fill('');
      await f(ownerPage, 'Password').fill('');
    });
  });

  // =====================================================================================================
  describe('2. each person logs in from the login page in their own browser', () => {
    const pages: Record<string, Page> = {};

    it('an Owner and a Manager start on the Sales Overview; Billing operators on the Gateway', async () => {
      const o = await person();
      await logIn(o, CLOUD_OWNER.name, CLOUD_OWNER.password);
      await o.getByRole('heading', { name: 'Today' }).waitFor();
      await o.context().close();

      pages.Mina = await person();
      await logIn(pages.Mina, 'Mina', 'mina-pass-1');
      await pages.Mina.getByRole('heading', { name: 'Today' }).waitFor();
      expect(await pages.Mina.locator('.topbar .user').innerText()).toBe('Mina');
      await pages.Mina.keyboard.press('Escape');
      await gateway(pages.Mina);

      for (const n of ['Ravi', 'Sonu']) {
        pages[n] = await person();
        await logIn(pages[n], n, `${n.toLowerCase()}-pass-1`);
        await gateway(pages[n]);
        expect(await pages[n].getByRole('heading', { name: 'Today' }).count()).toBe(0);
        expect(await pages[n].locator('.topbar .user').getAttribute('title')).toBe('Billing operator');
      }
    });

    it('logs in with the name typed in another case (names are not case sensitive)', async () => {
      const r = await raw('POST', '/api/cloud/login', { body: { name: 'RAVI', password: 'ravi-pass-1' }, company: null });
      expect(r.status).toBe(200);
      expect(r.body.user.name).toBe('Ravi');
      const wrongCasePw = await raw('POST', '/api/cloud/login', { body: { name: 'Ravi', password: 'RAVI-PASS-1' }, company: null });
      expect(wrongCasePw.status).toBeGreaterThanOrEqual(400);
      expect(wrongCasePw.cookies).toHaveLength(0);
    });

    it('Gateway: a Billing operator does not see the Owner/Manager entries; a Manager sees all of them', async () => {
      const ownerItems = await menuItems(ownerPage.isClosed() ? await (async () => { ownerPage = await person({ gatewayStart: true }); await logIn(ownerPage, 'Owner', CLOUD_OWNER.password); return ownerPage; })() : (await toGateway(ownerPage), ownerPage), 'Gateway of Stockwell');
      const mgr = await menuItems(pages.Mina, 'Gateway of Stockwell');
      const op = await menuItems(pages.Ravi, 'Gateway of Stockwell');
      const ownerOnly = ['Import from Tally', 'Export to Tally', 'Backup', 'Sales Overview', 'Balance Sheet', 'Profit & Loss', 'Company Settings'];
      for (const label of ownerOnly) {
        expect(ownerItems.some((t) => t.includes(label)), `Owner sees ${label}`).toBe(true);
        expect(mgr.some((t) => t.includes(label)), `Manager sees ${label}`).toBe(true);
        expect(op.some((t) => t.includes(label)), `operator must not see ${label}`).toBe(false);
      }
      fs.writeFileSync(`${SHOTS}/roles-gateway-menus.json`, JSON.stringify({ owner: ownerItems, manager: mgr, operator: op }, null, 1));
    });

    it('Gateway: a Billing operator pressing a hidden key (B, P, U, Y, F3, F11) is told why', async () => {
      const p = pages.Ravi;
      for (const [key, text] of [['b', 'Balance Sheet is for the Owner or Manager only.'], ['p', 'Profit & Loss A/c is for the Owner or Manager only.'], ['u', 'Backup is for the Owner or Manager only.'], ['y', 'Company Settings is for the Owner or Manager only.'], ['F3', 'Only an Owner or Manager can change company settings.'], ['F11', 'Only an Owner or Manager can change company features.']]) {
        await gateway(p);
        await p.keyboard.press(key);
        await p.getByText(text).first().waitFor();
        await gateway(p);
      }
    });

    it('Go To (Alt+G): a Billing operator finds no Owner/Manager screen, and the message names the right roles', async () => {
      const p = pages.Ravi;
      await gateway(p);
      for (const q of ['Users and Passwords', 'Trial Balance', 'Edit Log', 'Backup', 'Company Settings', 'Change GST Rate']) {
        await p.keyboard.press('Alt+g');
        await f(p, 'Go To').fill(q);
        await p.waitForTimeout(150);
        expect(await p.getByRole('listbox', { name: 'Go To list' }).getByRole('option').count(), q).toBe(0);
        // The Gateway says "for the Owner or Manager only"; a Manager can open these too, so Go To should say the same.
        expect(await p.getByRole('listbox', { name: 'Go To list' }).innerText(), q).toMatch(/Owner or Manager/);
        await p.keyboard.press('Escape');
        await gateway(p);
      }
    });

    /** Opens every visible entry of a menu and notes any screen that fails or is refused by the server. */
    async function walk(p: Page, menu: string, who: string): Promise<string[]> {
      const problems: string[] = [];
      const items = await menuItems(p, menu);
      await markToastsSeen(p);
      for (let i = 0; i < items.length; i++) {
        const label = items[i];
        if (/Select Company|Change my password|Vouchers|^Create|^Alter|Display More Reports|Import from Tally|Export to Tally/.test(label)) continue;
        await p.getByRole('menu', { name: menu }).getByRole('menuitem').nth(i).click();
        await p.waitForTimeout(1200);
        const errs = await errorToast(p).allInnerTexts();
        const body = await p.locator('body').innerText();
        if (errs.length) problems.push(`${who}: "${label}" → ${errs.join(' | ')}`);
        if (/undefined|NaN|Request failed \(\d+\)|\[object Object\]/.test(body)) problems.push(`${who}: "${label}" shows raw text: ${(/.{0,40}(undefined|NaN|Request failed \(\d+\)|\[object Object\]).{0,40}/.exec(body) ?? [''])[0]}`);
        if (errs.length) await shot(p, `walk-${who}-${menu.replace(/\W+/g, '')}-${i}`);
        // Back to the menu.
        for (let k = 0; k < 6 && !(await p.getByRole('menu', { name: menu }).isVisible().catch(() => false)); k++) {
          if (await p.getByRole('alertdialog').isVisible().catch(() => false)) await p.keyboard.press('y'); else await p.keyboard.press('Escape');
          await p.waitForTimeout(200);
        }
        await p.getByRole('menu', { name: menu }).waitFor();
        await markToastsSeen(p);
      }
      return problems;
    }

    it('every Gateway, Alter and Display More Reports entry a Billing operator can see opens without a server refusal', async () => {
      const p = pages.Ravi;
      await toGateway(p);
      const problems = await walk(p, 'Gateway of Stockwell', 'operator');
      await p.keyboard.press('a');
      problems.push(...(await walk(p, 'Alter', 'operator')));
      await toGateway(p);
      await p.keyboard.press('d');
      problems.push(...(await walk(p, 'Display More Reports', 'operator')));
      await toGateway(p);
      expect(problems).toEqual([]);
    }, 180_000);

    it('every Gateway and Display More Reports entry opens for a Manager without a server refusal', async () => {
      const p = pages.Mina;
      await toGateway(p);
      const problems = await walk(p, 'Gateway of Stockwell', 'manager');
      await p.keyboard.press('d');
      problems.push(...(await walk(p, 'Display More Reports', 'manager')));
      await toGateway(p);
      expect(problems).toEqual([]);
    }, 180_000);

    it('the GST-rate screen in Alter is shown to a Billing operator only if the server lets them use it', async () => {
      const p = pages.Ravi;
      await toGateway(p);
      await p.keyboard.press('a');
      const items = await menuItems(p, 'Alter');
      const shown = items.some((t) => /GST rate of many items/.test(t));
      const server = await call(await apiLogin('Ravi', 'ravi-pass-1'), 'POST', '/api/items/gst-rate', { itemIds: [m.item.id], rate: 18, from: today });
      // Either both allow, or the menu hides it as Go To does (Go To marks it Owner/Manager only).
      expect({ shownInAlterMenu: shown, serverStatus: server.status }).toEqual({ shownInAlterMenu: false, serverStatus: 403 });
      await toGateway(p);
    });

    it('logout (Ctrl+Q on the Gateway) ends only this browser, not the same person elsewhere', async () => {
      const other = await apiLogin('Sonu', 'sonu-pass-1');
      const p = pages.Sonu;
      await toGateway(p);
      await p.keyboard.press('Control+q');
      const yes = p.getByRole('alertdialog');
      if (await yes.isVisible().catch(() => false)) await p.keyboard.press('y');
      await f(p, 'Name of user').waitFor();
      expect((await call(other, 'GET', '/api/ledgers')).status).toBe(200);
      await logIn(p, 'Sonu', 'sonu-pass-1');
      await gateway(p);
    });
  });

  // =====================================================================================================
  describe('3. the server refuses what each role\'s screens hide', () => {
    let ravi: Who, mina: Who;
    beforeAll(async () => { ravi = await apiLogin('Ravi', 'ravi-pass-1'); mina = await apiLogin('Mina', 'mina-pass-1'); });

    const opRefused: [string, string, unknown?][] = [
      ['GET', '/api/reports/profit-loss'],
      ['GET', '/api/reports/balance-sheet'],
      ['GET', '/api/reports/trial-balance'],
      ['GET', '/api/audit'],
      ['GET', '/api/dashboard'],
      ['GET', '/api/usage'],
      ['GET', '/api/users'],
      ['POST', '/api/users', { name: 'Sneaky', role: 'operator', password: 'sneaky-pass' }],
      ['PUT', '/api/company', { name: 'Hacked Name' }],
      ['POST', '/api/backup'],
      ['GET', '/api/backup/download'],
      ['GET', '/api/backup/status'],
      ['GET', '/api/backup/key'],
      ['POST', '/api/backup/setup', { hand: 'manager' }],
      ['GET', '/api/export/tally-files'],
      ['POST', '/api/email/account', { address: 'x@gmail.com', password: 'abcdabcdabcdabcd' }],
      ['POST', '/api/email/disconnect'],
      ['GET', '/api/email/log'],
      ['GET', '/api/users-support'],
      ['PUT', '/api/users-support', { on: false }],
      ['POST', '/api/companies', { name: 'Operator Co' }],
      ['GET', '/api/cloud-copy-keys'],
      ['POST', '/api/copy-link'],
      ['POST', '/api/drive/start'],
    ];
    it.each(opRefused)('Billing operator: %s %s is refused with 403 and a plain message', async (method, path, body) => {
      const r = await call(ravi, method, path, body ?? (method === 'GET' ? undefined : {}));
      expect(r.status, JSON.stringify(r.body)).toBe(403);
      expect(typeof r.body?.error).toBe('string');
      expect(r.body.error).toMatch(/Owner/);
    });

    it('Billing operator: cannot delete or cancel any voucher, own or not', async () => {
      const own = (await call(ravi, 'POST', '/api/vouchers', { type: 'sales', date: today, partyId: m.party.id, lines: [{ itemId: m.item.id, qty: 1, rate: 60000 }] })).body;
      m.raviApi = own;
      for (const id of [own.id, m.owner2.id]) {
        expect((await call(ravi, 'DELETE', `/api/vouchers/${id}`)).status).toBe(403);
        expect((await call(ravi, 'POST', `/api/vouchers/${id}/cancel`)).status).toBe(403);
      }
      expect((await call(owner, 'GET', `/api/vouchers/${own.id}`)).body.cancelled).toBeFalsy();
    });

    it('Billing operator: cannot alter opening balances (ledger opening, item opening stock), nor sneak one in on a new master', async () => {
      const led = (await call(owner, 'GET', `/api/ledgers/${m.party.id}`)).body;
      expect((await call(ravi, 'PUT', `/api/ledgers/${m.party.id}`, { ...led, opening: 500000 })).status).toBe(403);
      const itm = (await call(owner, 'GET', `/api/items/${m.item.id}`)).body;
      expect((await call(ravi, 'PUT', `/api/items/${m.item.id}`, { ...itm, opening_qty: 99, opening_value: 990000 })).status).toBe(403);
      const groups = (await call(owner, 'GET', '/api/groups')).body as any[];
      expect((await call(ravi, 'POST', '/api/ledgers', { name: 'Sneaky Debtor', group_id: groups.find((g) => g.name === 'Sundry Debtors').id, opening: 100000 })).status).toBe(403);
      expect((await call(owner, 'GET', `/api/ledgers/${m.party.id}`)).body.opening ?? 0).toBe(led.opening ?? 0);
    });

    it('Billing operator: cannot change own role, own password through the users route, or switch support on', async () => {
      expect((await call(ravi, 'PUT', `/api/users/${ids.Ravi}`, { role: 'owner' })).status).toBe(403);
      expect((await call(ravi, 'PUT', `/api/users/${ids.Ravi}`, { role: 'manager' })).status).toBe(403);
      expect((await call(ravi, 'PUT', `/api/users/${ids.Owner}`, { active: false })).status).toBe(403);
      expect((await call(owner, 'GET', '/api/users')).body.find((u: any) => u.name === 'Ravi').role).toBe('operator');
    });

    it('Manager: sees P&L, Balance Sheet, Trial Balance, Edit Log and can make backups', async () => {
      for (const p of ['/api/reports/profit-loss', '/api/reports/balance-sheet', '/api/reports/trial-balance', '/api/audit', '/api/users', '/api/dashboard', '/api/backup/status']) {
        const r = await call(mina, 'GET', p);
        expect(r.status, `${p} ${JSON.stringify(r.body).slice(0, 200)}`).toBe(200);
      }
    });

    it('Manager: cannot make an Owner or a Manager, nor promote, demote, disable or re-password the Owner', async () => {
      expect((await call(mina, 'POST', '/api/users', { name: 'Second Boss', role: 'owner', password: 'boss-pass-1' })).status).toBe(403);
      expect((await call(mina, 'POST', '/api/users', { name: 'Other Mgr', role: 'manager', password: 'mgr-pass-11' })).status).toBe(403);
      expect((await call(mina, 'PUT', `/api/users/${ids.Mina}`, { role: 'owner' })).status).toBe(403);
      expect((await call(mina, 'PUT', `/api/users/${ids.Ravi}`, { role: 'owner' })).status).toBe(403);
      expect((await call(mina, 'PUT', `/api/users/${ids.Ravi}`, { role: 'manager' })).status).toBe(403);
      for (const patch of [{ active: false }, { role: 'operator' }, { password: 'taken-over-1' }, { email: 'mina@example.com' }, { twoStep: false }]) {
        const r = await call(mina, 'PUT', `/api/users/${ids.Owner}`, patch);
        expect(r.status, JSON.stringify(patch)).toBe(403);
      }
      expect((await call(mina, 'PUT', '/api/users-support', { on: false })).status).toBe(403);
      expect((await call(mina, 'GET', '/api/backup/key')).status).toBe(403);
      expect((await call(mina, 'POST', '/api/backup/setup', { hand: 'manager' })).status).toBe(403);
      // The Owner can still log in with the old password.
      expect((await raw('POST', '/api/cloud/login', { body: CLOUD_OWNER, company: null })).status).toBe(200);
      const list = (await call(owner, 'GET', '/api/users')).body as any[];
      expect(list.find((u) => u.name === 'Owner')).toMatchObject({ role: 'owner', active: 1 });
      expect(list.map((u) => u.name)).not.toContain('Second Boss');
    });

    it('Manager: can add a Billing operator, change an operator\'s password and disable one (as the screen says)', async () => {
      const made = await call(mina, 'POST', '/api/users', { name: 'Temp Clerk', role: 'operator', password: 'temp-pass-1' });
      expect(made.status).toBe(200);
      ids['Temp Clerk'] = made.body.id;
      expect((await call(mina, 'PUT', `/api/users/${made.body.id}`, { password: 'temp-pass-2' })).status).toBe(200);
      expect((await call(mina, 'PUT', `/api/users/${made.body.id}`, { active: false })).status).toBe(200);
    });

    it('Manager: cannot disable or lock out themselves by mistake (the last way back would be the Owner)', async () => {
      // The screen hides "Disable" on one's own row; the server should refuse it too, as it keeps "one active Owner".
      const temp = await apiLogin('Mina', 'mina-pass-1');
      const r = await call(temp, 'PUT', `/api/users/${ids.Mina}`, { active: false });
      const still = (await call(owner, 'GET', '/api/users')).body.find((u: any) => u.name === 'Mina');
      if (!still.active) await call(owner, 'PUT', `/api/users/${ids.Mina}`, { active: true });
      expect(r.status).toBe(400);
      expect(still.active).toBe(1);
    });

    it('Owner: cannot disable or demote the last active Owner', async () => {
      const off = await call(owner, 'PUT', `/api/users/${ids.Owner}`, { active: false });
      expect(off.status).toBe(400);
      expect(off.body.error).toMatch(/Keep at least one active Owner|cannot switch off your own login/);
      const demote = await call(owner, 'PUT', `/api/users/${ids.Owner}`, { role: 'manager' });
      expect(demote.status).toBe(400);
    });

    it('a request from another web site is refused even with a valid cookie', async () => {
      const r = await fetch(srv.base + '/api/users', { method: 'POST', headers: { 'content-type': 'application/json', cookie: owner.cookie, origin: 'https://evil.example', 'x-stockwell-company': C }, body: JSON.stringify({ name: 'Evil', role: 'owner', password: 'evil-pass-1' }) });
      expect(r.status).toBe(403);
    });
  });

  // =====================================================================================================
  describe('4. a Billing operator\'s days', () => {
    let p: Page;
    let ravi: Who;
    beforeAll(async () => {
      ravi = await apiLogin('Ravi', 'ravi-pass-1');
      p = await person();
      await logIn(p, 'Ravi', 'ravi-pass-1');
      await gateway(p);
    });

    it('enters a bill dated today on F8', async () => {
      const before = (await salesOn(owner, today)).length;
      await typeSale(p, today, '1');
      expect(await anyToast(p).first().innerText()).toMatch(/Sales .* saved/);
      await toGateway(p);
      expect((await salesOn(owner, today)).length).toBe(before + 1);
    });

    it('enters a late bill dated 3 days back', async () => {
      const before = (await salesOn(owner, back(3))).length;
      await typeSale(p, back(3), '1');
      await shot(p, 'operator-3-days-back');
      expect(await anyToast(p).first().innerText()).toMatch(/Sales .* saved/);
      await toGateway(p);
      expect((await salesOn(owner, back(3))).length).toBe(before + 1);
    });

    it('is refused a bill dated 4 days back, with a clear message, and nothing is saved', async () => {
      const before = (await salesOn(owner, back(4))).length;
      await typeSale(p, back(4), '1');
      await errorToast(p).first().waitFor();
      const msg = await errorToast(p).first().innerText();
      await shot(p, 'operator-4-days-back');
      expect(msg).toContain('last 3 days');
      expect((await salesOn(owner, back(4))).length).toBe(before);
      await toGateway(p);
    });

    it('cannot alter the Owner\'s 5-day-old bill from the Day Book (refused with a clear message)', async () => {
      await p.keyboard.press('k');
      await f(p, 'From date').fill(typed(back(5)));
      await f(p, 'From date').press('Enter');
      await f(p, 'To date').fill(typed(back(5)));
      await f(p, 'To date').press('Enter');
      await p.getByRole('cell', { name: m.owner5.number, exact: true }).click();
      await p.keyboard.press('Enter');
      await f(p, 'Quantity 1').waitFor();
      await f(p, 'Quantity 1').fill('9');
      await p.keyboard.press('Control+a');
      await errorToast(p).first().waitFor();
      expect(await errorToast(p).first().innerText()).toContain('last 3 days');
      expect((await call(owner, 'GET', `/api/vouchers/${m.owner5.id}`)).body.lines[0].qty).toBe(2);
      // The API refuses it too (and refuses moving a recent bill back to an old date).
      const v = (await call(owner, 'GET', `/api/vouchers/${m.owner5.id}`)).body;
      expect((await call(ravi, 'PUT', `/api/vouchers/${m.owner5.id}`, { type: 'sales', date: today, partyId: m.party.id, lines: [{ itemId: m.item.id, qty: 9, rate: 60000 }] })).status).toBe(403);
      expect((await call(ravi, 'PUT', `/api/vouchers/${m.owner2.id}`, { type: 'sales', date: back(6), partyId: m.party.id, lines: [{ itemId: m.item.id, qty: 2, rate: 60000 }] })).status).toBe(403);
      expect(v.date).toBe(back(5));
      await toGateway(p);
    });

    it('alters own bill of today from the Day Book (quantity 1 → 3)', async () => {
      const mine = (await salesOn(owner, today)).find((v: any) => v.id !== m.raviApi?.id);
      await p.keyboard.press('k');
      await p.getByRole('cell', { name: mine.number, exact: true }).click();
      await p.keyboard.press('Enter');
      await f(p, 'Quantity 1').waitFor();
      await f(p, 'Quantity 1').fill('3');
      await p.keyboard.press('Control+a');
      await p.getByText(/Sales .* saved/).first().waitFor();
      expect((await call(owner, 'GET', `/api/vouchers/${mine.id}`)).body.lines[0].qty).toBe(3);
      m.raviScreenBill = mine;
      await toGateway(p);
    });

    it('Alt+X / Alt+D on own bill: told only an Owner or Manager can, and the bill stays', async () => {
      await p.keyboard.press('k');
      await p.getByRole('cell', { name: m.raviScreenBill.number, exact: true }).click();
      await p.keyboard.press('Enter');
      await f(p, 'Quantity 1').waitFor();
      await p.keyboard.press('Alt+x');
      await p.getByText('Only an Owner or Manager can cancel or delete a voucher.').first().waitFor();
      await p.keyboard.press('Alt+d');
      expect(await p.getByRole('alertdialog').count()).toBe(0);
      const v = (await call(owner, 'GET', `/api/vouchers/${m.raviScreenBill.id}`));
      expect(v.status).toBe(200);
      expect(v.body.cancelled).toBeFalsy();
      await toGateway(p);
    });

    it('the Edit Log shows who made and changed each bill', async () => {
      const log = (await call(owner, 'GET', `/api/audit?from=${back(10)}&to=${today}`)).body as any[];
      const forBill = log.filter((r) => r.entity === 'voucher' && r.entity_id === m.raviScreenBill.id);
      expect(forBill.map((r) => [r.action, r.user_name]).sort()).toEqual([['create', 'Ravi'], ['update', 'Ravi']]);
      const ownerBill = log.find((r) => r.entity === 'voucher' && r.entity_id === m.owner5.id && r.action === 'create');
      expect(ownerBill.user_name).toBe('Owner');
      const madeMina = log.find((r) => r.entity === 'user' && r.action === 'create' && r.entity_id === ids.Mina);
      expect(madeMina?.user_name).toBe('Owner');
      const madeTemp = log.find((r) => r.entity === 'user' && r.action === 'create' && r.entity_id === ids['Temp Clerk']);
      expect(madeTemp?.user_name).toBe('Mina');
      // The log names the user, not "user #5" (ledgers, items and the rest are named).
      expect(madeTemp.what).toContain('Temp Clerk');
      // A failed login is logged, with the name typed.
      const failed = log.filter((r) => r.entity === 'login' && r.action === 'failed');
      expect(failed.length).toBeGreaterThan(0);
    });

    it('the Edit Log screen (Owner) shows the operator\'s name on the bill rows', async () => {
      await toGateway(ownerPage);
      await ownerPage.keyboard.press('d');
      await ownerPage.getByRole('menu', { name: 'Display More Reports' }).waitFor();
      await ownerPage.keyboard.press('a');
      await ownerPage.getByText(m.raviScreenBill.number).first().waitFor();
      const row = ownerPage.getByRole('row').filter({ hasText: m.raviScreenBill.number }).first();
      expect(await row.innerText()).toContain('Ravi');
      await shot(ownerPage, 'edit-log');
      await toGateway(ownerPage);
    });
  });

  // =====================================================================================================
  describe('5. the Owner changes logins while people are working', () => {
    it('disabling a Billing operator mid-voucher: the save is refused, they are sent to the login, and the bill is not saved', async () => {
      const p = await person();
      await logIn(p, 'Sonu', 'sonu-pass-1');
      await gateway(p);
      const before = (await salesOn(owner, today)).length;
      await p.keyboard.press('F8');
      await pick(p, 'Party', 'Ramesh');
      await pick(p, 'Item 1', 'Ghee');
      await f(p, 'Quantity 1').fill('7');

      // The Owner disables Sonu on Users and passwords.
      await toGateway(ownerPage);
      await ownerPage.keyboard.press('F3');
      await ownerPage.getByRole('button', { name: 'Users and passwords' }).click();
      await ownerPage.getByRole('row').filter({ hasText: 'Sonu' }).getByRole('button', { name: 'Disable' }).click();
      await ownerPage.getByRole('alertdialog').getByRole('button', { name: 'Switch off' }).click();
      await ownerPage.getByRole('row').filter({ hasText: 'Sonu' }).getByText('Disabled').waitFor();

      await p.keyboard.press('Control+a');
      await p.locator('.relogin').waitFor();
      const text = await p.locator('.relogin').innerText();
      await shot(p, 'disabled-mid-voucher');
      expect(text).toMatch(/login has ended/i);
      expect((await salesOn(owner, today)).length).toBe(before);

      // Logging in again while disabled: refused. The message should say the login is switched off, not "wrong password".
      await p.locator('.relogin [aria-label="Name of user"]').fill('Sonu');
      await p.locator('.relogin [aria-label="Password"]').fill('sonu-pass-1');
      await p.keyboard.press('Enter');
      await p.locator('.relogin [role="alert"]').filter({ hasText: /./ }).waitFor();
      const refusal = await p.locator('.relogin [role="alert"]').innerText();
      m.disabledLoginMsg = refusal;

      // Re-enabled: Sonu logs in on the same overlay and the typed bill saves.
      await ownerPage.getByRole('row').filter({ hasText: 'Sonu' }).getByRole('button', { name: 'Enable' }).click();
      await ownerPage.getByRole('row').filter({ hasText: 'Sonu' }).getByText('Active').waitFor();
      await p.locator('.relogin [aria-label="Password"]').fill('sonu-pass-1');
      await p.keyboard.press('Enter');
      await p.locator('.relogin').waitFor({ state: 'detached' });
      expect(await f(p, 'Quantity 1').inputValue()).toBe('7');
      await p.keyboard.press('Control+a');
      await p.getByText(/Sales .* saved/).first().waitFor();
      expect((await salesOn(owner, today)).length).toBe(before + 1);
      await toGateway(p);
      await p.context().close();
      expect(refusal).toMatch(/switched off|disabled|not active/i);
    });

    it('the Owner changes a user\'s password on the screen: the old login ends, the old password fails, the new one works', async () => {
      const sonu = await apiLogin('Sonu', 'sonu-pass-1');
      const p = await person();
      await logIn(p, 'Sonu', 'sonu-pass-1');
      await gateway(p);
      await ownerPage.getByRole('row').filter({ hasText: 'Sonu' }).getByRole('button', { name: 'Change password' }).click();
      await ownerPage.locator('input[aria-label^="New password for Sonu"]').fill('sonu-new-22');
      await ownerPage.keyboard.press('Enter');
      await ownerPage.locator('input[aria-label="Type the new password again"]').fill('sonu-new-22');
      await ownerPage.keyboard.press('Enter');
      await ownerPage.getByText('Saved').first().waitFor();
      expect((await call(sonu, 'GET', '/api/ledgers')).status).toBe(401);
      // The open browser finds out at its next step.
      await p.keyboard.press('k');
      await p.locator('.relogin').waitFor();
      expect((await raw('POST', '/api/cloud/login', { body: { name: 'Sonu', password: 'sonu-pass-1' }, company: null })).status).toBeGreaterThanOrEqual(400);
      await p.locator('.relogin [aria-label="Name of user"]').fill('Sonu');
      await p.locator('.relogin [aria-label="Password"]').fill('sonu-new-22');
      await p.keyboard.press('Enter');
      await p.locator('.relogin').waitFor({ state: 'detached' });
      await p.context().close();
    });

    it('a Billing operator can change their own password somewhere on the screens', async () => {
      const p = await person();
      await logIn(p, 'Ravi', 'ravi-pass-1');
      await gateway(p);
      await p.keyboard.press('Alt+g');
      await f(p, 'Go To').fill('password');
      await p.waitForTimeout(200);
      const options = await p.getByRole('listbox', { name: 'Go To list' }).getByRole('option').allInnerTexts();
      // There is no "Change my password" for a Billing operator: Users and passwords is Owner/Manager only and
      // /api/users is refused (rules.ts). A user should be able to change their own password.
      const self = await call(await apiLogin('Ravi', 'ravi-pass-1'), 'PUT', '/api/me/password', { current: 'ravi-pass-1', password: 'ravi-pass-2' });
      if (self.status === 200) await call(owner, 'PUT', `/api/users/${ids.Ravi}`, { password: 'ravi-pass-1' });
      await p.context().close();
      expect({ screen: options.length > 0, api: self.status }).toEqual({ screen: true, api: 200 });
    });

    it('a Manager changes their own password on Users and passwords', async () => {
      const p = await person({ gatewayStart: true });
      await logIn(p, 'Mina', 'mina-pass-1');
      await gateway(p);
      await p.keyboard.press('F3');
      await p.getByRole('button', { name: 'Users and passwords' }).click();
      // The Owner's row has no buttons for a Manager.
      expect(await p.getByRole('row').filter({ hasText: 'Owner' }).first().getByRole('button').count()).toBe(0);
      expect(await p.getByRole('combobox', { name: /Role of/ }).count()).toBe(0);
      await p.getByRole('row').filter({ hasText: 'Mina' }).getByRole('button', { name: 'Change password' }).click();
      await p.locator('input[aria-label="Your current password"]').fill('mina-pass-1');
      await p.keyboard.press('Enter');
      await p.locator('input[aria-label^="Your new password"]').fill('mina-pass-2');
      await p.keyboard.press('Enter');
      await p.locator('input[aria-label="Type the new password again"]').fill('mina-pass-2');
      await p.keyboard.press('Enter');
      await p.getByText(/Password changed/).first().waitFor();
      // A changed own password must not throw the person out mid-screen without a word; at least they can log in with it.
      await p.waitForTimeout(1500);
      expect((await raw('POST', '/api/cloud/login', { body: { name: 'Mina', password: 'mina-pass-2' }, company: null })).status).toBe(200);
      const thrownOut = await p.locator('.relogin').isVisible().catch(() => false);
      await shot(p, 'manager-own-password');
      m.managerOwnPwThrownOut = thrownOut;
      await call(owner, 'PUT', `/api/users/${ids.Mina}`, { password: 'mina-pass-1' });
      await p.context().close();
      // Changing one's own password should keep this browser logged in (or log straight back in) with a plain
      // "Password changed", not throw the person to a login with a red "Please log in.".
      expect(thrownOut).toBe(false);
    });

    it('a role change made by the Owner (through the API, as the screen\'s role box does not send it) takes effect at the next login', async () => {
      const p = await person({ gatewayStart: true });
      await logIn(p, 'Sonu', 'sonu-new-22');
      await gateway(p);
      expect(await p.getByRole('menuitem', { name: /Balance Sheet/ }).count()).toBe(0);
      expect((await call(owner, 'PUT', `/api/users/${ids.Sonu}`, { role: 'manager' })).status).toBe(200);
      await p.keyboard.press('s'); // Stock Summary: the next request finds the login ended
      await p.locator('.relogin').waitFor();
      await p.locator('.relogin [aria-label="Name of user"]').fill('Sonu');
      await p.locator('.relogin [aria-label="Password"]').fill('sonu-new-22');
      await p.keyboard.press('Enter');
      await p.locator('.relogin').waitFor({ state: 'detached' });
      await toGateway(p);
      await p.getByRole('menuitem', { name: /Balance Sheet/ }).waitFor();
      expect(await p.locator('.topbar .user').getAttribute('title')).toBe('Manager');
      expect((await call(owner, 'PUT', `/api/users/${ids.Sonu}`, { role: 'operator' })).status).toBe(200);
      await p.context().close();
    });

    it('a role change (Billing operator → Manager) while logged in takes effect after the next login', async () => {
      const p = await person({ gatewayStart: true });
      await logIn(p, 'Ravi', 'ravi-pass-1');
      await gateway(p);
      expect(await p.getByRole('menuitem', { name: /Balance Sheet/ }).count()).toBe(0);
      await toGateway(ownerPage);
      await ownerPage.keyboard.press('F3');
      await ownerPage.getByRole('button', { name: 'Users and passwords' }).click();
      const sent: string[] = [];
      const onReq = (r: any) => { if (r.method() === 'PUT' && /\/api\/users\/\d+$/.test(r.url())) sent.push(r.postData() ?? ''); };
      ownerPage.on('request', onReq);
      await ownerPage.locator('select[aria-label="Role of Ravi"]').selectOption('manager');
      await ownerPage.getByRole('alertdialog').waitFor();
      m.roleConfirmText = await ownerPage.getByRole('alertdialog').innerText();
      await ownerPage.keyboard.press('y');
      await ownerPage.waitForTimeout(800);
      await shot(ownerPage, 'role-change');
      ownerPage.off('request', onReq);
      m.roleSent = sent;
      console.log('[role] sent:', JSON.stringify(sent));
      console.log('[role] confirm:', m.roleConfirmText, 'api role now:', ((await call(owner, 'GET', '/api/users')).body as any[]).find((u) => u.name === 'Ravi')?.role, 'toasts:', await anyToast(ownerPage).allInnerTexts());
      await expect.poll(async () => (await ownerPage.getByRole('row').filter({ hasText: 'Ravi' }).getByRole('cell').nth(1).innerText()).trim()).toBe('Manager');
      await p.keyboard.press('k');
      await p.locator('.relogin').waitFor();
      await p.locator('.relogin [aria-label="Name of user"]').fill('Ravi');
      await p.locator('.relogin [aria-label="Password"]').fill('ravi-pass-1');
      await p.keyboard.press('Enter');
      await p.locator('.relogin').waitFor({ state: 'detached' });
      await toGateway(p);
      await p.getByRole('menuitem', { name: /Balance Sheet/ }).waitFor();
      expect(await p.locator('.topbar .user').getAttribute('title')).toBe('Manager');
      // Back to Billing operator for the rest.
      await ownerPage.locator('select[aria-label="Role of Ravi"]').selectOption('operator');
      await ownerPage.getByRole('alertdialog').waitFor();
      await ownerPage.keyboard.press('y');
      await expect.poll(async () => (await ownerPage.getByRole('row').filter({ hasText: 'Ravi' }).getByRole('cell').nth(1).innerText()).trim()).toBe('Billing operator');
      await p.context().close();
    });
  });

  // =====================================================================================================
  describe('6. forgotten password and login edge cases', () => {
    it('Forgot password (no email): the request appears for the Owner, who sets a new password; the user logs in', async () => {
      const p = await person();
      await p.goto(srv.base);
      await p.getByRole('button', { name: 'Forgot password?' }).click();
      await f(p, 'Name of user').fill('Sonu');
      await p.getByRole('button', { name: 'Get a new password' }).click();
      await p.getByText(/Your request has gone to your Owner/).waitFor();

      await toGateway(ownerPage);
      await ownerPage.keyboard.press('F3');
      await ownerPage.getByRole('button', { name: 'Users and passwords' }).click();
      await ownerPage.getByText(/Sonu\s*asked for a new password/).waitFor();
      await shot(ownerPage, 'forgot-request');
      await ownerPage.getByRole('row').filter({ hasText: 'Sonu' }).getByRole('button', { name: 'Change password' }).click();
      await ownerPage.locator('input[aria-label^="New password for Sonu"]').fill('sonu-reset-3');
      await ownerPage.keyboard.press('Enter');
      await ownerPage.locator('input[aria-label="Type the new password again"]').fill('sonu-reset-3');
      await ownerPage.keyboard.press('Enter');
      await ownerPage.getByText('Saved').first().waitFor();
      // The request should go once the password is set (or with Done).
      const help = ownerPage.getByText(/Sonu\s*asked for a new password/);
      // It may still be on screen for a moment until the list refreshes; only one that stays counts.
      const gone = await help.waitFor({ state: 'detached', timeout: 3000 }).then(() => true, () => false);
      if (!gone) {
        m.forgotStaysAfterReset = true;
        await help.getByRole('button', { name: 'Done' }).click();
      }
      await help.waitFor({ state: 'detached' });

      // Back on the forgot screen there is a way back to the login.
      await p.goto(srv.base);
      await logIn(p, 'Sonu', 'sonu-reset-3');
      await gateway(p);
      await p.context().close();
    });

    it('the same forgot-password answer for a name nobody has (does not reveal which names exist)', async () => {
      const a = await raw('POST', '/api/cloud/forgot', { body: { name: 'Sonu' }, company: null });
      const b = await raw('POST', '/api/cloud/forgot', { body: { name: 'Nobody Here' }, company: null });
      expect(a.status).toBe(b.status);
      expect(a.body.message).toBe(b.body.message);
      // A name nobody has must not appear as a request on the Owner's screen.
      const s = (await call(owner, 'GET', '/api/users-support')).body;
      expect(s.help.map((h: any) => h.name)).not.toContain('Nobody Here');
      for (const h of s.help) await call(owner, 'DELETE', `/api/users-help/${encodeURIComponent(h.name)}`);
    });

    it('5 wrong passwords lock that name out for a while with a clear message; the right password is refused meanwhile', async () => {
      const p = await person();
      await p.goto(srv.base);
      const msgs: string[] = [];
      for (let i = 0; i < 6; i++) {
        await f(p, 'Name of user').fill('Mina');
        await f(p, 'Password').fill(i < 5 ? `wrong-${i}-xx` : 'mina-pass-1');
        await p.keyboard.press('Enter');
        await p.waitForFunction((n) => (document.querySelector('.login [role="alert"]')?.textContent ?? '').length > 0 && (window as any).__n !== n, i);
        await p.waitForTimeout(400);
        msgs.push(await p.locator('[role="alert"]').first().innerText());
        await p.evaluate((n) => { (window as any).__n = n; }, i);
      }
      await shot(p, 'lockout');
      expect(msgs[0]).toMatch(/Wrong (user )?name or password/);
      expect(msgs[5]).toMatch(/Too many wrong tries\. Wait \d+ seconds/);
      // Another person (another name) is not locked out.
      expect((await raw('POST', '/api/cloud/login', { body: CLOUD_OWNER, company: null })).status).toBe(200);
      await p.context().close();
    });

    it('the lockout of one name is not lifted by typing the name in another case', async () => {
      const r = await raw('POST', '/api/cloud/login', { body: { name: 'MINA', password: 'mina-pass-1' }, company: null });
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(r.body.error).toMatch(/Too many wrong tries/);
    });

    it('logins are firm-wide: an Owner\'s password change or disabling in one company reaches the other companies', async () => {
      // A second company of the firm, made by the Owner: its logins are copied from this one.
      const made = await raw('POST', '/api/companies', { cookie: owner.cookie, body: { name: 'Kalinga Test Agencies' } });
      expect(made.status, JSON.stringify(made.body)).toBe(200);
      const C2 = made.body.id as string;
      const before = await raw('POST', '/api/cloud/login', { body: { name: 'Ravi', password: 'ravi-pass-1' }, company: null });
      expect(before.body.companies.map((c: any) => c.id).sort()).toEqual([C, C2].sort());
      const raviBoth = cookieOf(before.cookies);
      // The Owner changes Ravi's password on Users and passwords (of the open company).
      expect((await call(owner, 'PUT', `/api/users/${ids.Ravi}`, { password: 'ravi-firm-9' })).status).toBe(200);
      const oldPw = await raw('POST', '/api/cloud/login', { body: { name: 'Ravi', password: 'ravi-pass-1' }, company: null });
      const newPw = await raw('POST', '/api/cloud/login', { body: { name: 'Ravi', password: 'ravi-firm-9' }, company: null });
      const oldSessionInC2 = (await raw('GET', '/api/ledgers', { cookie: raviBoth, company: C2 })).status;
      // Disabling Ravi (a member of staff who left) in the open company.
      expect((await call(owner, 'PUT', `/api/users/${ids.Ravi}`, { active: false })).status).toBe(200);
      const afterDisable = await raw('POST', '/api/cloud/login', { body: { name: 'Ravi', password: 'ravi-pass-1' }, company: null });
      await call(owner, 'PUT', `/api/users/${ids.Ravi}`, { active: true, password: 'ravi-pass-1' });
      m.firmWide = { oldPwStatus: oldPw.status, oldPwCompanies: oldPw.body?.companies?.map((c: any) => c.name), newPwCompanies: newPw.body?.companies?.map((c: any) => c.name), oldSessionInC2, afterDisableStatus: afterDisable.status, afterDisableCompanies: afterDisable.body?.companies?.map((c: any) => c.name) };
      console.log('[firm-wide]', JSON.stringify(m.firmWide));
      // A refused login answers 400 with a message (as everywhere in Stockwell): what matters is that nothing opens.
      expect({ ...m.firmWide, oldPwStatus: m.firmWide.oldPwStatus >= 400, afterDisableStatus: m.firmWide.afterDisableStatus >= 400 })
        .toEqual({ oldPwStatus: true, oldPwCompanies: undefined, newPwCompanies: ['Kalinga Test Traders', 'Kalinga Test Agencies'], oldSessionInC2: 401, afterDisableStatus: true, afterDisableCompanies: undefined });
    });

    it('no page errors happened in any browser', () => {
      expect(pageErrors).toEqual([]);
    });
  });
});
