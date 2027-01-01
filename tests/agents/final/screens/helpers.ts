// Shared helpers for the final screen round (25 Dec 2026): seeding a firm, logging in, keyboard moves,
// screenshots, axe-core and focus checks. axe-core is a dev dependency.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright';
import { CLOUD_OWNER, onCloud, type TestServer } from '../../../e2e/server';
import { todayISO, addDays } from '../../../../src/core/dates';

// Screenshots: CI's SHOTS_DIR (uploaded as an artifact), else a temporary folder.
export const SHOTS = process.env.SHOTS_DIR ? path.resolve(process.env.SHOTS_DIR, 'final') : path.join(os.tmpdir(), 'final-screens', 'shots');
export const AXE = createRequire(import.meta.url).resolve('axe-core/axe.min.js');
export const C = '100000';
export const today = todayISO();
export { addDays };

export type Who = { name: string; cookie: string };

export async function api(srv: TestServer, who: Who | null, method: string, url: string, body?: unknown) {
  const res = await fetch(srv.base + url, {
    method,
    headers: { 'content-type': 'application/json', origin: srv.base, 'x-stockwell-company': C, ...(who ? { cookie: who.cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, body: data };
}

export async function login(srv: TestServer, name: string, password: string): Promise<Who> {
  const r = await fetch(srv.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-stockwell-company': C }, body: JSON.stringify({ name, password }) });
  if (!r.ok) throw new Error(`login ${name}: ${r.status} ${await r.text()}`);
  return { name, cookie: r.headers.getSetCookie()[0].split(';')[0] };
}

/** The usual firm: two parties (one long name, one Odia), a supplier, three items, purchase stock, a few bills. */
export async function seed(srv: TestServer) {
  const owner = onCloud ? await login(srv, CLOUD_OWNER.name, CLOUD_OWNER.password) : null;
  const ok = async (method: string, url: string, body?: unknown) => {
    const r = await api(srv, owner, method, url, body);
    if (r.status !== 200) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  await ok('PUT', '/api/company', { name: 'Utkal Distributors', gstin: '21AAACU1234F1Z2', state_code: '21', address: 'Plot 12, Rasulgarh, Bhubaneswar', phone: '9437000000', upi_id: 'utkal@sbi' });
  const groups = await ok('GET', '/api/groups') as any[];
  const g = (n: string) => groups.find((x) => x.name === n).id;
  const units = await ok('GET', '/api/units') as any[];
  const pcs = units.find((u) => u.symbol === 'Pcs').id;
  const ledgers = await ok('GET', '/api/ledgers') as any[];
  const cash = ledgers.find((l) => l.name === 'Cash');
  const party = await ok('POST', '/api/ledgers', { name: 'Ramesh General Store', group_id: g('Sundry Debtors'), gstin: '21ABCDE1234F1ZC', state_code: '21', phone: '9437111111' });
  const longParty = await ok('POST', '/api/ledgers', { name: 'Shree Jagannath Mahaprabhu Wholesale and Retail Kirana Bhandar Private Limited Unit 2', group_id: g('Sundry Debtors'), phone: '9437222222' });
  const odia = await ok('POST', '/api/ledgers', { name: 'ଓଡ଼ିଆ ଷ୍ଟୋର୍ସ (शर्मा जनरल स्टोर)', group_id: g('Sundry Debtors') });
  const supplier = await ok('POST', '/api/ledgers', { name: 'Prabhat Dairy', group_id: g('Sundry Creditors'), state_code: '21' });
  const bank = await ok('POST', '/api/ledgers', { name: 'SBI Current A/c', group_id: g('Bank Accounts') });
  const expense = await ok('POST', '/api/ledgers', { name: 'Staff Welfare', group_id: g('Indirect Expenses') });
  const ghee = await ok('POST', '/api/items', { name: 'Patanjali Cow Ghee 1L', unit_id: pcs, hsn: '0405', gst_rate: 12, sale_rate: 60000, purchase_rate: 55000 });
  const masala = await ok('POST', '/api/items', { name: 'ITC Sunrise Pure Garam Masala Powder 100g Carton Pack of Twelve Jars', unit_id: pcs, hsn: '0910', gst_rate: 5, sale_rate: 1234500, purchase_rate: 1100000 });
  const dahi = await ok('POST', '/api/items', { name: 'Gowardhan Dahi 400g', unit_id: pcs, hsn: '0403', gst_rate: 5, sale_rate: 4500, purchase_rate: 4000 });
  await ok('POST', '/api/vouchers', { type: 'purchase', date: today, partyId: supplier.id, refNo: 'PD-1', lines: [
    { itemId: ghee.id, qty: 500, rate: 55000 }, { itemId: masala.id, qty: 200, rate: 1100000 }, { itemId: dahi.id, qty: 5, rate: 4000 }] });
  const bill = await ok('POST', '/api/vouchers', { type: 'sales', date: today, partyId: party.id, lines: [{ itemId: ghee.id, qty: 2, rate: 60000 }] });
  return { owner, ok, g, pcs, cash, party, longParty, odia, supplier, bank, expense, ghee, masala, dahi, bill };
}

export async function newPage(browser: Browser, srv: TestServer, o: { viewport?: { width: number; height: number }; scale?: number; ctx?: Partial<Parameters<Browser['newContext']>[0]> } = {}) {
  const ctx = await browser.newContext({ viewport: o.viewport ?? { width: 1366, height: 768 }, deviceScaleFactor: o.scale ?? 1, ...(o.ctx ?? {}) });
  await ctx.addInitScript(() => { try { localStorage.setItem('stockwell-owner-start', 'gateway'); localStorage.setItem('stockwell-backup-setup-later', '9999-12-31'); } catch { /* */ } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  return { ctx, page };
}

/** Logs in on the login screen (cloud), or just opens (PC without logins). */
export async function openApp(page: Page, srv: TestServer, name = CLOUD_OWNER.name, password = CLOUD_OWNER.password) {
  await page.goto(srv.base);
  if (onCloud) {
    await page.locator('[aria-label="Name of user"]').waitFor();
    await page.locator('[aria-label="Name of user"]').fill(name);
    await page.locator('[aria-label="Password"]').fill(password);
    await page.keyboard.press('Enter');
  }
  await gateway(page).waitFor({ timeout: 15000 });
}

export const gateway = (page: Page) => page.getByRole('menu', { name: 'Gateway of Stockwell' });
export const field = (page: Page, name: string) => page.locator(`[aria-label="${name}"]`).filter({ visible: true }).first();
export const title = (page: Page) => page.locator('.titlebar > span').first();

export async function pick(page: Page, name: string, text: string) {
  // A box with a default (Cash in Account) is typed into once the default has appeared, as a person who sees
  // the screen does. Playwright's fill can otherwise land between its select-all and the default arriving, and
  // give "CashSBI" (seen 2 in 40 on an idle machine). Typing key by key is covered by Combo's same-paint highlight.
  if (name === 'Account') await page.waitForFunction((n) => !!(document.querySelector(`input[name="${n}"]`) as HTMLInputElement | null)?.value, name, { timeout: 1_500 }).catch(() => {});
  await field(page, name).fill(text);
  await page.locator('.picker .opt.sel').filter({ hasText: new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') }).first().waitFor();
  await page.keyboard.press('Enter');
}

/** Esc back to the Gateway, saying Yes to "Quit?" if asked. */
export async function home(page: Page) {
  for (let k = 0; k < 10; k++) {
    if (await gateway(page).isVisible() && !(await page.locator('.modal-back, [role=dialog], [role=alertdialog]').count())) return;
    // "Quit this voucher?" → Yes (Y), as staff do; anything else → Esc.
    if (await page.getByRole('alertdialog').filter({ visible: true }).filter({ hasText: /Quit|Leave|lost/ }).count()) await page.keyboard.press('y');
    else await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
  }
  await gateway(page).waitFor();
}

export async function shot(page: Page, name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(SHOTS, `screens-${name}.png`) });
}

export type AxeHit = { screen: string; id: string; impact: string; help: string; nodes: number; sample: string };
export async function axe(page: Page, screen: string, into: AxeHit[]) {
  // Run through the debugger, not as a <script> tag: Stockwell Cloud's safety policy allows only its own scripts.
  if (!(await page.evaluate(() => !!(window as any).axe))) await page.evaluate(fs.readFileSync(AXE, 'utf8'));
  const r: any = await page.evaluate(async () => (window as any).axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }, resultTypes: ['violations'] }));
  for (const v of r.violations) into.push({ screen, id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length, sample: String(v.nodes[0]?.target ?? '') + ' ' + String(v.nodes[0]?.html ?? '').slice(0, 140) });
  return r.violations as any[];
}

/** Where the keyboard is, and whether a sighted person can see it there. */
export async function focusState(page: Page) {
  return page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null;
    if (!a || a === document.body || a === document.documentElement) {
      // A menu keeps its amber bar even when no element has the focus: a sighted person still sees where they are.
      const top = Array.from(document.querySelectorAll<HTMLElement>('[data-depth]')).find((h) => h.style.display !== 'none');
      const bar = top?.querySelector<HTMLElement>('.menu .item.sel, .goto-row.sel');
      return { where: bar ? 'body (menu bar shown)' : 'body', visible: !!bar && bar.offsetParent !== null, label: '' };
    }
    const s = getComputedStyle(a);
    const ring = (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || (s.boxShadow && s.boxShadow !== 'none');
    const amber = /242, 179, 61|253, 243, 220/.test(s.backgroundColor) || /242, 179, 61/.test(s.borderColor);
    const sel = a.matches('[role=menu]') ? !!a.querySelector('.item.sel') : a.matches('table') ? !!a.querySelector('tr.sel, tr[aria-selected=true], tr.active') : false;
    const r = a.getBoundingClientRect();
    return { where: a.tagName.toLowerCase() + (a.getAttribute('aria-label') ? `[${a.getAttribute('aria-label')}]` : a.className ? `.${String(a.className).split(' ')[0]}` : ''),
      visible: !!(ring || amber || sel) && r.width > 0 && r.height > 0 && a.offsetParent !== null, label: a.getAttribute('aria-label') ?? '' };
  });
}

/** Text that should never reach a person. */
export async function rawText(page: Page) {
  const t = await page.locator('body').innerText();
  return ['undefined', 'NaN', '[object Object]', 'null ', 'Request failed', 'TypeError', 'Internal Server Error'].filter((x) => t.includes(x));
}

/** Things sticking out sideways, text cut off (ellipsis aside), or boxes on top of each other. */
export async function layoutProblems(page: Page) {
  return page.evaluate(() => {
    const out: string[] = [];
    const de = document.documentElement;
    if (de.scrollWidth > de.clientWidth + 1) out.push(`page scrolls sideways: ${de.scrollWidth} > ${de.clientWidth}`);
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('button, .k, kbd, label, th, td, h1, h2, h3, .card .v, .titlebar span, .item'))) {
      if (el.offsetParent === null) continue;
      const s = getComputedStyle(el);
      if (s.textOverflow === 'ellipsis') continue;
      if (el.scrollWidth > el.clientWidth + 2 && s.overflow !== 'visible' && s.overflowX !== 'visible' && el.clientWidth > 0) out.push(`cut off: ${el.tagName.toLowerCase()}.${el.className} "${el.innerText.slice(0, 40)}"`);
    }
    return [...new Set(out)].slice(0, 15);
  });
}

export function collectErrors(page: Page, into: string[]) {
  page.on('pageerror', (e) => into.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) into.push(`console: ${m.text().slice(0, 200)}`); });
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export function writeJson(name: string, data: unknown) {
  fs.mkdirSync('/tmp/final-screens', { recursive: true });
  fs.writeFileSync(`/tmp/final-screens/${name}.json`, JSON.stringify(data, null, 2));
}
export type { BrowserContext };
