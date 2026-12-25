// Several people working in the same company at the same time, on the real screens (one browser context per person,
// as if on separate PCs): Owner, Manager and Billing operators side by side.
// Run: npx vitest run --mode cloud tests/agents/multiuser/together.test.ts
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import fs from 'node:fs';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from '../../e2e/server';
import { todayISO } from '../../../src/core/dates';
import { isValidGstin } from '../../../src/core/gst';
/** A made-up GSTIN of Odisha with a correct check digit. */
const GSTIN = [...'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((c) => `21AAACK1234M1Z${c}`).find(isValidGstin)!;

let srv: TestServer;
let browser: Browser;
const C = '100000';
const today = todayISO();
const yesterday = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
const SHOTS = '/tmp/mu-reports/shots';
type Who = { name: string; cookie: string };
let owner: Who;
let g: (n: string) => number;
let pcs: number;
const contexts: BrowserContext[] = [];
/** Page errors and console errors seen on any screen, per person. */
const problems: string[] = [];

async function call(who: Who, method: string, path: string, body?: unknown) {
  const res = await fetch(srv.base + path, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), cookie: who.cookie, origin: srv.base, 'x-stockwell-company': C },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, body: data };
}
async function apiLogin(name: string, password: string): Promise<Who> {
  const r = await fetch(srv.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-stockwell-company': C }, body: JSON.stringify({ name, password }) });
  if (!r.ok) throw new Error(`login ${name}: ${r.status} ${await r.text()}`);
  return { name, cookie: r.headers.getSetCookie()[0].split(';')[0] };
}
const shot = (p: Page, n: string) => p.screenshot({ path: `${SHOTS}/together-${n}.png` }).catch(() => {});

/** A new PC (its own cookies) with the firm's login screen open; logs in through the screen. */
async function person(name: string, password: string, ctx?: BrowserContext): Promise<Page> {
  if (!ctx) {
    ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    await ctx.addInitScript(() => { try { localStorage.setItem('stockwell-owner-start', 'gateway'); localStorage.setItem('stockwell-backup-setup-later', '9999-12-31'); } catch { /* */ } });
    contexts.push(ctx);
  }
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  // STOCKWELL_SLOW_CPU=4 runs the screens 4 times slower, as on a busy CI machine, to find timing-sensitive steps.
  if (process.env.STOCKWELL_SLOW_CPU) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.STOCKWELL_SLOW_CPU) });
  page.on('pageerror', (e) => problems.push(`${name} pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(`${name} console: ${m.text()}`); });
  await page.goto(srv.base);
  await logIn(page, name, password);
  return page;
}
async function logIn(page: Page, name: string, password: string) {
  await vis(page, 'Name of user').fill(name);
  await vis(page, 'Password').fill(password);
  await page.keyboard.press('Enter');
  await gateway(page);
}
const vis = (page: Page, label: string) => page.locator(`[aria-label="${label}"]`).filter({ visible: true }).first();
const gateway = (page: Page) => page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
async function home(page: Page) {
  for (let i = 0; i < 8; i++) {
    if (await page.getByRole('menu', { name: 'Gateway of Stockwell' }).isVisible().catch(() => false)) return;
    await page.keyboard.press('Escape');
    // "Quit?" asked when leaving a voucher with something typed.
    const yes = page.getByRole('button', { name: /^(Yes|Quit|Leave)/ }).filter({ visible: true });
    if (await yes.count()) await yes.first().click().catch(() => {});
    await page.waitForTimeout(150);
  }
  await gateway(page);
}
async function pick(page: Page, label: string, text: string) {
  const option = page.locator('.picker .opt.sel').filter({ hasText: new RegExp(text, 'i') }).first();
  await vis(page, label).fill(text);
  await option.waitFor();
  await page.keyboard.press('Enter');
  // The screen moves the cursor to the next field a moment after Enter (as for a person). Wait for that, so the
  // next step's typing cannot land in a field the cursor is just leaving or arriving at (a slow machine).
  await page.waitForFunction((n) => document.activeElement?.getAttribute('aria-label') !== n, label, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(50);
}
/** The company details (GET /api/company) reach this screen 1.5 seconds late, as on a slow line. */
async function slowCompany(page: Page) {
  await page.route('**/api/company', async (r) => {
    if (r.request().method() === 'GET') await new Promise((x) => setTimeout(x, 1500));
    // Let go of meanwhile (unroute): Playwright has already sent it on.
    await r.continue().catch(() => {});
  });
}
/** F8 and fill a one-line bill (not saved). */
async function fillSale(page: Page, party: string, item: string, qty: number) {
  await page.keyboard.press('F8');
  await vis(page, 'Party').waitFor();
  await pick(page, 'Party', party);
  if (await vis(page, 'Account').count()) await pick(page, 'Account', 'Sales');
  await pick(page, 'Item 1', item);
  await vis(page, 'Quantity 1').fill(String(qty));
  await vis(page, 'Quantity 1').press('Enter');
}
/** Marks the toasts on screen now as old, so the next toastText waits for a new one (an error toast is reused, so
 *  its text is remembered too). */
async function arm(page: Page) {
  await page.evaluate(() => document.querySelectorAll('[data-sonner-toast]').forEach((t) => t.setAttribute('data-seen', t.textContent ?? '')));
}
/** Ctrl+A (Accept) after marking the old messages. */
async function accept(page: Page) { await arm(page); await page.keyboard.press('Control+a'); }
/** The text of a toast shown after the last arm() that matches. */
async function toastText(page: Page, re: RegExp, timeout = 10_000): Promise<string> {
  const h = await page.waitForFunction(([src, flags]) => {
    const r = new RegExp(src, flags);
    const fresh = [...document.querySelectorAll('[data-sonner-toast]')].filter((t) => !t.hasAttribute('data-seen') || t.getAttribute('data-seen') !== t.textContent);
    const hit = fresh.reverse().find((t) => r.test(t.textContent ?? ''));
    return hit ? (hit as HTMLElement).innerText.trim() : null;
  }, [re.source, re.flags] as const, { timeout });
  return (await h.jsonValue()) as string;
}
/** Opens a voucher from the Day Book, as staff do. */
async function openFromDayBook(page: Page, number: string) {
  await home(page);
  await page.keyboard.press('k');
  // The voucher-number cell must match exactly ("S/2026-27/1" + amount "11.00" reads "S/2026-27/111.00" as row text).
  const cell = page.locator('td').filter({ hasText: new RegExp(`^${number.replace(/[/.]/g, '\\$&')}$`) });
  const row = page.locator('table.r tbody tr').filter({ has: cell }).first();
  await row.waitFor();
  await row.click();
  expect(await page.locator('table.r tbody tr.sel').innerText()).toContain(number);
  await page.keyboard.press('Enter');
  await page.getByText(/Alter .* Voucher/).first().waitFor().catch(() => {});
}
async function openLedgerAlter(page: Page, name: string) {
  await home(page);
  await page.keyboard.press('a');
  await page.getByRole('menu', { name: 'Alter' }).waitFor();
  await page.keyboard.press('l');
  await vis(page, 'Search').fill(name);
  await page.locator('table.r tbody tr').filter({ hasText: name }).first().waitFor();
  await page.keyboard.press('Enter');
  await vis(page, 'Name').waitFor();
  await page.waitForTimeout(300);
}
async function openItemAlter(page: Page, name: string) {
  await home(page);
  await page.keyboard.press('a');
  await page.getByRole('menu', { name: 'Alter' }).waitFor();
  await page.keyboard.press('i');
  await vis(page, 'Search').fill(name);
  await page.locator('table.r tbody tr').filter({ hasText: name }).first().waitFor();
  await page.keyboard.press('Enter');
  await vis(page, 'Selling rate').waitFor();
  await page.waitForTimeout(300);
}
const sale = (partyId: number, itemId: number, qty: number, rate: number, extra: any = {}) =>
  call(owner, 'POST', '/api/vouchers', { type: 'sales', date: today, partyId, lines: [{ itemId, qty, rate, freeQty: 0 }], ...extra });
const ledger = async (id: number) => (await call(owner, 'GET', `/api/ledgers/${id}`)).body;
const balanceOf = async (id: number) => ((await call(owner, 'GET', '/api/ledgers')).body as any[]).find((l) => l.id === id).balance;
const itemNow = async (id: number) => ((await call(owner, 'GET', '/api/items')).body as any[]).find((x) => x.id === id);
const raw = /[{}[\]]|undefined|null|NaN|\bError:|at \w+ \(|\b(Ledger|Item) \d+ not found/;

let ownerPage: Page, mina: Page, ravi: Page, sonu: Page;
let ramesh: any, kalpana: any, supplier: any, ghee: any, dahi: any, soap: any;

describe.runIf(onCloud)('several people in the same company at the same time, on the screens', () => {
  beforeAll(async () => {
    fs.mkdirSync(SHOTS, { recursive: true });
    srv = await startServer({ name: 'mu-together', company: 'Kanak Traders (Test)' });
    owner = await apiLogin(CLOUD_OWNER.name, CLOUD_OWNER.password);
    for (const [name, role] of [['Mina', 'manager'], ['Ravi', 'operator'], ['Sonu', 'operator']]) {
      expect((await call(owner, 'POST', '/api/users', { name, role, password: `${name}-pass-1` })).status).toBe(200);
    }
    const groups = (await call(owner, 'GET', '/api/groups')).body as any[];
    g = (n: string) => groups.find((x) => x.name === n).id;
    pcs = ((await call(owner, 'GET', '/api/units')).body as any[]).find((u) => u.symbol === 'Pcs').id;
    ramesh = (await call(owner, 'POST', '/api/ledgers', { name: 'Ramesh Test Stores', group_id: g('Sundry Debtors') })).body;
    kalpana = (await call(owner, 'POST', '/api/ledgers', { name: 'Kalpana Test Kirana', group_id: g('Sundry Debtors') })).body;
    supplier = (await call(owner, 'POST', '/api/ledgers', { name: 'Test Dairy Supplier', group_id: g('Sundry Creditors') })).body;
    ghee = (await call(owner, 'POST', '/api/items', { name: 'Testghee 1L', unit_id: pcs, hsn: '0405', gst_rate: 12, sale_rate: 50000, purchase_rate: 45000 })).body;
    dahi = (await call(owner, 'POST', '/api/items', { name: 'Testdahi 400g', unit_id: pcs, hsn: '0403', gst_rate: 5, sale_rate: 4000, purchase_rate: 3500 })).body;
    soap = (await call(owner, 'POST', '/api/items', { name: 'Testsoap Bar', unit_id: pcs, hsn: '3401', gst_rate: 18, sale_rate: 3000, purchase_rate: 2500 })).body;
    const p = await call(owner, 'POST', '/api/vouchers', { type: 'purchase', date: today, partyId: supplier.id, refNo: 'TP-1', lines: [{ itemId: ghee.id, qty: 200, rate: 45000 }, { itemId: dahi.id, qty: 500, rate: 3500 }, { itemId: soap.id, qty: 5, rate: 2500 }] });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    browser = await chromium.launch();
    [ownerPage, mina, ravi, sonu] = await Promise.all([
      person('Owner', CLOUD_OWNER.password), person('Mina', 'Mina-pass-1'), person('Ravi', 'Ravi-pass-1'), person('Sonu', 'Sonu-pass-1'),
    ]);
  }, 180_000);
  afterAll(async () => { await browser?.close(); await srv?.close(); });
  let n = 0;
  afterEach(async (ctx) => {
    n++;
    if (ctx.task.result?.state === 'fail') {
      for (const [who, p] of [['owner', ownerPage], ['mina', mina], ['ravi', ravi], ['sonu', sonu]] as const) await shot(p, `fail${n}-${who}`);
    }
    // Everyone back to the Gateway for the next scenario.
    for (const p of [ownerPage, mina, ravi, sonu]) await home(p).catch(() => {});
  });

  it('two operators save F8 bills at the same moment: distinct sequential numbers, each sees their own, Day Book on a third screen lists both', async () => {
    // The Owner has the Day Book open before anything is billed.
    await ownerPage.keyboard.press('k');
    await ownerPage.getByText(/No vouchers on these dates|vouchers/).first().waitFor();
    const before = await ownerPage.locator('table.r tbody tr').count();
    await Promise.all([fillSale(ravi, 'Ramesh', 'Testghee', 2), fillSale(sonu, 'Kalpana', 'Testghee', 3)]);
    const shownR = await vis(ravi, 'Voucher number').inputValue();
    const shownS = await vis(sonu, 'Voucher number').inputValue();
    // Both screens guessed the same next number before either saved.
    expect(shownR).toBe(shownS);
    await Promise.all([accept(ravi), accept(sonu)]);
    const [tR, tS] = await Promise.all([toastText(ravi, /Sales S\/\S+ saved/), toastText(sonu, /Sales S\/\S+ saved/)]);
    await shot(sonu, 'f8-both-saved-sonu');
    const nR = /Sales (S\/\S+) saved/.exec(tR)![1];
    const nS = /Sales (S\/\S+) saved/.exec(tS)![1];
    expect(nR).not.toBe(nS);
    const seq = [nR, nS].map((n) => Number(n.split('/').pop())).sort();
    expect(seq).toEqual([seq[0], seq[0] + 1]);
    // The one whose guessed number was taken is told in cloud words (no "PC" talk on the web site).
    for (const t of [tR, tS]) expect.soft(t, t).not.toMatch(/\bPC\b/);
    // Saved with the right party and qty each.
    const book = (await call(owner, 'GET', `/api/reports/day-book?from=${today}&to=${today}`)).body as any[];
    const vR = (await call(owner, 'GET', `/api/vouchers/${book.find((v) => v.number === nR).id}`)).body;
    const vS = (await call(owner, 'GET', `/api/vouchers/${book.find((v) => v.number === nS).id}`)).body;
    expect(vR.party_id ?? vR.partyId).toBe(ramesh.id);
    expect(vS.party_id ?? vS.partyId).toBe(kalpana.id);
    // The Owner's Day Book shows both after going out and back in.
    await ownerPage.keyboard.press('Escape');
    await gateway(ownerPage);
    await ownerPage.keyboard.press('k');
    await ownerPage.locator('table.r tbody tr').filter({ hasText: nR }).first().waitFor();
    await ownerPage.locator('table.r tbody tr').filter({ hasText: nS }).first().waitFor();
    expect(await ownerPage.locator('table.r tbody tr').count()).toBeGreaterThan(before);
    // Both screens are ready for the next bill with a fresh number that is not one already used.
    await ravi.waitForTimeout(500);
    const nextR = await vis(ravi, 'Voucher number').inputValue();
    expect([nR, nS]).not.toContain(nextR);
    await home(ravi); await home(sonu); await home(ownerPage);
  }, 90_000);

  it('stock runs out: two operators each bill 4 of the last 5; the second gets a clear message, keeps the bill, fixes qty and saves', async () => {
    expect((await itemNow(soap.id)).stock).toBe(5);
    await Promise.all([fillSale(ravi, 'Ramesh', 'Testsoap', 4), fillSale(sonu, 'Kalpana', 'Testsoap', 4)]);
    await vis(sonu, 'Narration').fill('Sonu typed this narration');
    await accept(ravi);
    await toastText(ravi, /Sales S\/\S+ saved/);
    await accept(sonu);
    const msg = await toastText(sonu, /stock/i);
    await shot(sonu, 'stock-out-message');
    console.log('REPORT stock out:', msg);
    expect(msg).toMatch(/Not enough stock of Testsoap Bar/);
    expect(msg).not.toMatch(raw);
    // The typed bill is still on the screen.
    expect(await vis(sonu, 'Quantity 1').inputValue()).toBe('4');
    expect(await vis(sonu, 'Narration').inputValue()).toBe('Sonu typed this narration');
    expect(await vis(sonu, 'Party').inputValue()).toMatch(/Kalpana/);
    // Fix the quantity to what is left and save.
    await vis(sonu, 'Quantity 1').fill('1');
    await vis(sonu, 'Quantity 1').press('Enter');
    await accept(sonu);
    await toastText(sonu, /Sales S\/\S+ saved/);
    expect((await itemNow(soap.id)).stock).toBe(0);
    await home(ravi); await home(sonu);
  }, 60_000);

  it('two people alter the same bill from the Day Book: the second save is refused, the first change kept, the second person\'s typing not lost', async () => {
    const bill = (await sale(ramesh.id, dahi.id, 1, 4000, { narration: 'original' })).body;
    await Promise.all([openFromDayBook(mina, bill.number), openFromDayBook(ownerPage, bill.number)]);
    await vis(mina, 'Quantity 1').waitFor();
    await vis(ownerPage, 'Quantity 1').waitFor();
    await vis(mina, 'Quantity 1').fill('2');
    await vis(mina, 'Quantity 1').press('Enter');
    await accept(mina);
    await toastText(mina, new RegExp(`${bill.number.replace(/\//g, '\\/')} saved`));
    await vis(ownerPage, 'Quantity 1').fill('3');
    await vis(ownerPage, 'Quantity 1').press('Enter');
    await vis(ownerPage, 'Narration').fill('owner note');
    await accept(ownerPage);
    const msg = await toastText(ownerPage, /changed by someone else|someone else/);
    console.log('REPORT same bill:', msg);
    await shot(ownerPage, 'same-bill-conflict');
    expect(msg).not.toMatch(raw);
    // The Owner stays on the bill with what they typed (to note it before reopening).
    expect(await vis(ownerPage, 'Quantity 1').inputValue()).toBe('3');
    const now = (await call(owner, 'GET', `/api/vouchers/${bill.id}`)).body;
    expect((now.inventory ?? now.lines)[0].qty).toBe(2);
    expect(now.narration).toBe('original');
    // Reopening shows Mina's change.
    await openFromDayBook(ownerPage, bill.number);
    expect(await vis(ownerPage, 'Quantity 1').inputValue()).toBe('2');
    await home(ownerPage); await home(mina);
  }, 60_000);

  it('two people alter the same party ledger: the second save is refused, the first kept', async () => {
    await Promise.all([openLedgerAlter(ownerPage, 'Kalpana Test'), openLedgerAlter(mina, 'Kalpana Test')]);
    await vis(ownerPage, 'Mobile').fill('9437000001');
    await accept(ownerPage);
    await toastText(ownerPage, /saved/);
    await vis(mina, 'City').fill('Cuttack');
    await accept(mina);
    const msg = await toastText(mina, /someone else|saved/);
    await shot(mina, 'same-ledger');
    expect(msg).toMatch(/changed by someone else/);
    const l = await ledger(kalpana.id);
    expect(l.phone).toBe('9437000001');
    await home(ownerPage); await home(mina);
  }, 60_000);

  it('two people alter the same stock item: the second save is refused, the first kept', async () => {
    await Promise.all([openItemAlter(ownerPage, 'Testdahi'), openItemAlter(mina, 'Testdahi')]);
    await vis(ownerPage, 'Selling rate').fill('42');
    await accept(ownerPage);
    await toastText(ownerPage, /saved/);
    await vis(mina, 'Reorder level').fill('25');
    await accept(mina);
    const msg = await toastText(mina, /someone else|saved/);
    await shot(mina, 'same-item');
    expect(msg).toMatch(/changed by someone else/);
    const it2 = await itemNow(dahi.id);
    expect(it2.sale_rate).toBe(4200);
    await home(ownerPage); await home(mina);
  }, 60_000);

  it('the Owner deletes a party while an operator has a bill open for it: the operator gets a human message, nothing half-saved', async () => {
    const temp = (await call(owner, 'POST', '/api/ledgers', { name: 'Shortlived Test Party', group_id: g('Sundry Debtors') })).body;
    await ravi.keyboard.press('F8'); // a fresh bill screen picks up the new party
    await home(ravi);
    await fillSale(ravi, 'Shortlived', 'Testdahi', 1);
    // Owner deletes the party through the Alter Ledger screen (Alt+D).
    await openLedgerAlter(ownerPage, 'Shortlived Test');
    await arm(ownerPage);
    await ownerPage.keyboard.press('Alt+d');
    await ownerPage.waitForTimeout(500);
    await shot(ownerPage, 'ledger-alt-d');
    // Alt+D on Ledger Alteration should ask to delete (Masters.tsx useDelete).
    const asked = await ownerPage.getByRole('alertdialog').count();
    expect.soft(asked, 'Alt+D on the Ledger Alteration screen did not offer to delete the ledger').toBe(1);
    if (asked) { await ownerPage.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click(); await toastText(ownerPage, /deleted/); }
    else { const d = await call(owner, 'DELETE', `/api/ledgers/${temp.id}`); expect(d.status, JSON.stringify(d.body)).toBe(200); }
    await home(ownerPage);
    await accept(ravi);
    const msg = await toastText(ravi, /./);
    await shot(ravi, 'party-deleted-mid-entry');
    expect(msg).not.toMatch(/saved/);
    expect(msg, `message shown: ${msg}`).not.toMatch(raw);
    expect(msg).toMatch(/Shortlived|deleted|no longer/i);
    const book = (await call(owner, 'GET', `/api/reports/day-book?from=${today}&to=${today}`)).body as any[];
    expect(book.some((v) => v.party_id === temp.id)).toBe(false);
    await home(ravi);
  }, 60_000);

  it('the Owner deletes an item while an operator has it on a bill: human message', async () => {
    const temp = (await call(owner, 'POST', '/api/items', { name: 'Shortlived Testbiscuit', unit_id: pcs, hsn: '1905', gst_rate: 18, sale_rate: 1000 })).body;
    // Some stock would make it undeletable; negative stock check comes later, so bill qty 0-stock item to reach the item lookup.
    await ravi.keyboard.press('F8');
    await home(ravi);
    await fillSale(ravi, 'Ramesh', 'Shortlived Testbiscuit', 1);
    const del = await call(owner, 'DELETE', `/api/items/${temp.id}`);
    expect(del.status, JSON.stringify(del.body)).toBe(200);
    await accept(ravi);
    const msg = await toastText(ravi, /./);
    await shot(ravi, 'item-deleted-mid-entry');
    expect(msg).not.toMatch(/saved/);
    expect(msg, `message shown: ${msg}`).not.toMatch(raw);
    await home(ravi);
  }, 60_000);

  it('the Owner cancels / deletes a bill that a Manager has open in alteration: the Manager\'s save is refused clearly', async () => {
    const b1 = (await sale(kalpana.id, dahi.id, 1, 4000)).body;
    const b2 = (await sale(kalpana.id, dahi.id, 1, 4000)).body;
    await openFromDayBook(mina, b1.number);
    await vis(mina, 'Quantity 1').waitFor();
    const can = await call(owner, 'POST', `/api/vouchers/${b1.id}/cancel`);
    expect(can.status, JSON.stringify(can.body)).toBe(200);
    await vis(mina, 'Quantity 1').fill('5');
    await accept(mina);
    const m1 = await toastText(mina, /cancel|saved/i);
    expect(m1).toMatch(/cancelled/i);
    expect(m1).not.toMatch(raw);
    const c1 = (await call(owner, 'GET', `/api/vouchers/${b1.id}`)).body;
    expect(c1.cancelled).toBeTruthy();
    expect((c1.inventory ?? c1.lines)[0].qty).toBe(1);
    await openFromDayBook(mina, b2.number);
    await vis(mina, 'Quantity 1').waitFor();
    expect((await call(owner, 'DELETE', `/api/vouchers/${b2.id}`)).status).toBe(200);
    await vis(mina, 'Quantity 1').fill('5');
    await accept(mina);
    const m2 = await toastText(mina, /no longer|deleted|saved/i);
    expect(m2).toMatch(/no longer in the books|deleted/);
    // No new voucher was made from the deleted one.
    const book = (await call(owner, 'GET', `/api/reports/day-book?from=${today}&to=${today}`)).body as any[];
    expect(book.some((v) => v.number === b2.number)).toBe(false);
    await home(mina);
  }, 60_000);

  it('the Owner renames a party while an operator is mid-entry: the bill saves to the same party, shown under the new name', async () => {
    await fillSale(sonu, 'Ramesh', 'Testdahi', 1);
    const l = await ledger(ramesh.id);
    expect((await call(owner, 'PUT', `/api/ledgers/${ramesh.id}`, { ...l, name: 'Ramesh Test Stores (Main Rd)' })).status).toBe(200);
    await accept(sonu);
    const t = await toastText(sonu, /saved|./);
    expect(t).toMatch(/Sales S\/\S+ saved/);
    const no = /Sales (S\/\S+) saved/.exec(t)![1];
    const book = (await call(owner, 'GET', `/api/reports/day-book?from=${today}&to=${today}`)).body as any[];
    expect(book.find((v) => v.number === no).particulars).toMatch(/Main Rd/);
    await home(sonu);
  }, 60_000);

  it('the Owner locks the books up to today while an operator is mid-entry: clear message, bill kept, saves after unlock', async () => {
    await fillSale(ravi, 'Kalpana', 'Testdahi', 2);
    // Owner, on the Company settings screen (F3), locks the books.
    await home(ownerPage);
    await ownerPage.keyboard.press('F3');
    await vis(ownerPage, 'Lock books up to').fill(today.split('-').reverse().join('-'));
    await accept(ownerPage);
    await toastText(ownerPage, /Company details saved/);
    await accept(ravi);
    const msg = await toastText(ravi, /locked|saved/);
    console.log('REPORT locked:', msg);
    await shot(ravi, 'locked-mid-entry');
    expect(msg).toMatch(/locked/);
    expect(msg).not.toMatch(raw);
    expect(await vis(ravi, 'Quantity 1').inputValue()).toBe('2');
    // The Owner unlocks on the same screen: the operator presses Ctrl+A again and the bill goes in.
    await home(ownerPage);
    await ownerPage.keyboard.press('F3');
    await vis(ownerPage, 'Lock books up to').fill('');
    await accept(ownerPage);
    await toastText(ownerPage, /Company details saved/);
    expect((await call(owner, 'GET', '/api/company')).body.lock_upto || '').toBe('');
    await accept(ravi);
    await toastText(ravi, /Sales S\/\S+ saved/);
    await home(ravi); await home(ownerPage);
  }, 60_000);

  it('company settings: a Manager saving F3 later does not undo the Owner\'s earlier change made on another PC', async () => {
    // Mina has been logged in all along. The Owner now sets the company GSTIN and bank details on their screen.
    await home(ownerPage);
    await ownerPage.keyboard.press('F3');
    await vis(ownerPage, 'GSTIN').fill(GSTIN);
    await vis(ownerPage, 'Bank details').fill('Test Bank A/c 000111');
    await vis(ownerPage, 'Lock books up to').fill(yesterday.split('-').reverse().join('-'));
    await accept(ownerPage);
    const ok = await toastText(ownerPage, /saved|GSTIN/);
    expect(ok, ok).toMatch(/Company details saved/);
    expect((await call(owner, 'GET', '/api/company')).body.gstin).toBe(GSTIN);
    // Some minutes later the Manager opens Company settings and only fixes the phone number.
    await home(mina);
    await slowCompany(mina);
    await mina.keyboard.press('F3');
    await vis(mina, 'Phone').waitFor();
    const gstinShown = await vis(mina, 'GSTIN').inputValue();
    await shot(mina, 'stale-company-settings');
    // Typed before the fresh details arrive (a slow line).
    await vis(mina, 'Phone').fill('0674-2500000');
    await mina.waitForTimeout(2000);
    await mina.unroute('**/api/company');
    expect(await vis(mina, 'Phone').inputValue()).toBe('0674-2500000');
    await accept(mina);
    await toastText(mina, /saved|./);
    const co = (await call(owner, 'GET', '/api/company')).body;
    expect(co.phone).toBe('0674-2500000');
    console.log('REPORT F3 after Manager save:', JSON.stringify({ gstin: co.gstin, bank: co.bank_details, lock: co.lock_upto, managerSaw: gstinShown }));
    expect.soft(co.gstin, `Manager's F3 form showed GSTIN "${gstinShown}"`).toBe(GSTIN);
    expect.soft(co.bank_details).toBe('Test Bank A/c 000111');
    expect.soft(co.lock_upto, 'the GST lock date the Owner set was undone by the Manager\'s save').toBe(yesterday);
    await home(mina); await home(ownerPage);
  }, 60_000);

  it('F11 features: a Manager saving F11 later does not undo the price levels the Owner added on another PC', async () => {
    await home(ownerPage);
    await ownerPage.keyboard.press('F11');
    await vis(ownerPage, 'Price levels').fill('Wholesale');
    await accept(ownerPage);
    await toastText(ownerPage, /Features saved/);
    expect((await call(owner, 'GET', '/api/company')).body.price_levels).toBe('Wholesale');
    await home(mina);
    // On a slow line the fresh company details arrive after Mina has already typed: the change she did not make
    // (the Owner's price levels) must still not be undone by her save.
    await slowCompany(mina);
    await mina.keyboard.press('F11');
    const shown = await vis(mina, 'Price levels').inputValue();
    await vis(mina, 'Expiry days').fill('45');
    await mina.waitForTimeout(2000);
    await mina.unroute('**/api/company');
    expect(await vis(mina, 'Price levels').inputValue(), 'the fresh price levels show once they arrive').toBe('Wholesale');
    expect(await vis(mina, 'Expiry days').inputValue(), 'what Mina typed stays').toBe('45');
    await accept(mina);
    await toastText(mina, /saved|./);
    const co = (await call(owner, 'GET', '/api/company')).body;
    expect(co.expiry_alert_days).toBe(45);
    expect(co.price_levels, `Manager's F11 showed price levels "${shown}"`).toBe('Wholesale');
  }, 60_000);

  it('an operator disabled by the Owner while mid-entry: save refused, login asked again, typed bill kept; saves after re-enable', async () => {
    const users = (await call(owner, 'GET', '/api/users')).body as any[];
    const sid = users.find((u) => u.name === 'Sonu').id;
    await fillSale(sonu, 'Kalpana', 'Testdahi', 2);
    await vis(sonu, 'Narration').fill('typed before being disabled');
    expect((await call(owner, 'PUT', `/api/users/${sid}`, { active: false })).status).toBe(200);
    await accept(sonu);
    // Not saved: the login is asked again over the bill.
    await sonu.locator('.relogin').waitFor();
    await shot(sonu, 'disabled-mid-entry');
    const book1 = (await call(owner, 'GET', `/api/reports/day-book?from=${today}&to=${today}`)).body as any[];
    expect(book1.some((v) => v.narration === 'typed before being disabled')).toBe(false);
    // Trying the old password while disabled: a clear refusal.
    await sonu.locator('.relogin [aria-label="Name of user"]').fill('Sonu');
    await sonu.locator('.relogin [aria-label="Password"]').fill('Sonu-pass-1');
    await sonu.keyboard.press('Enter');
    await sonu.waitForTimeout(800);
    const refusal = await sonu.locator('.relogin').innerText();
    console.log('REPORT disabled relogin:', refusal.replace(/\s+/g, ' '));
    expect(refusal).not.toMatch(raw);
    expect(await sonu.locator('.relogin').count()).toBe(1);
    // The Owner re-enables Sonu with a new password; Sonu logs in again in the box and the bill is still there.
    expect((await call(owner, 'PUT', `/api/users/${sid}`, { active: true, password: 'Sonu-pass-2' })).status).toBe(200);
    await sonu.locator('.relogin [aria-label="Password"]').fill('Sonu-pass-2');
    await sonu.keyboard.press('Enter');
    await sonu.locator('.relogin').waitFor({ state: 'detached' });
    expect(await vis(sonu, 'Narration').inputValue()).toBe('typed before being disabled');
    await accept(sonu);
    const t = await toastText(sonu, /Sales S\/\S+ saved/);
    const no = /Sales (S\/\S+) saved/.exec(t)![1];
    const log = (await call(owner, 'GET', `/api/audit?from=${today}&to=${today}&limit=5000`)).body;
    const rows: any[] = Array.isArray(log) ? log : log.rows ?? log.entries ?? [];
    const made = rows.find((r) => JSON.stringify(r).includes(no) && /create/.test(JSON.stringify(r)));
    expect(JSON.stringify(made)).toMatch(/Sonu/);
  }, 60_000);

  it('the Gateway / voucher screen of a logged-in operator follows the Owner\'s company change (GSTIN shown) without logging out', async () => {
    await home(ravi);
    // Fresh numbers are polled every 20 s in the cloud; give it one round.
    await ravi.waitForTimeout(22_000);
    await ravi.keyboard.press('k'); await home(ravi);
    const text = await ravi.locator('.gateway .panel').first().innerText();
    expect(text).toMatch(new RegExp(GSTIN));
  }, 60_000);

  it('a receipt typed against a bill while the Owner lowers that bill: no over-allocation, outstanding stays right', async () => {
    const party = (await call(owner, 'POST', '/api/ledgers', { name: 'Receipt Test Mart', group_id: g('Sundry Debtors') })).body;
    const bill = (await sale(party.id, ghee.id, 2, 50000)).body; // 2 x 500 + 12% = 1120.00
    expect(bill.total).toBe(112000);
    await ravi.keyboard.press('F6'); await home(ravi); // fresh lists
    await ravi.keyboard.press('F6');
    await vis(ravi, 'Particulars 1').waitFor();
    await pick(ravi, 'Particulars 1', 'Receipt Test');
    await ravi.waitForTimeout(500); // pending bills of the party load
    await vis(ravi, 'Amount 1').fill('1120');
    // Meanwhile the Owner alters the bill on screen down to 1 tin.
    await openFromDayBook(ownerPage, bill.number);
    await vis(ownerPage, 'Quantity 1').fill('1');
    await vis(ownerPage, 'Quantity 1').press('Enter');
    await accept(ownerPage);
    await toastText(ownerPage, /saved/);
    await home(ownerPage);
    // Ravi saves the receipt.
    await accept(ravi);
    const msg = await toastText(ravi, /saved|pending|bill/i);
    await shot(ravi, 'receipt-vs-alter');
    console.log('REPORT receipt vs alter:', msg);
    expect(msg).not.toMatch(raw);
    const out = (await call(owner, 'GET', `/api/reports/outstanding?kind=receivable&asOf=${today}`)).body as any[];
    const mine = out.filter((r) => r.ledger_id === party.id);
    const bal = await balanceOf(party.id);
    if (/saved/.test(msg)) {
      // Saved: the bill (now 560.00) is settled and only 560.00 sits on account, never a bill "over-paid".
      const b = mine.find((r) => r.ref === bill.number);
      expect(b?.pending ?? 0).toBe(0);
      expect(bal).toBe(56000 - 112000);
    } else {
      expect(msg).toMatch(/pending/);
      expect(bal).toBe(56000);
      expect(await vis(ravi, 'Amount 1').inputValue()).toBe('1120');
    }
    // And the other way round: a receipt saved first, then the Owner tries to lower the bill below it.
    await home(ravi);
    const bill2 = (await sale(party.id, ghee.id, 2, 50000)).body;
    const rcpt = await call(owner, 'POST', '/api/vouchers', { type: 'receipt', date: today, accountId: ((await call(owner, 'GET', '/api/ledgers')).body as any[]).find((l) => l.name === 'Cash').id, entries: [{ ledgerId: party.id, amount: 112000, bills: [{ ref: bill2.number, amount: 112000 }] }] });
    expect(rcpt.status, JSON.stringify(rcpt.body)).toBe(200);
    await openFromDayBook(ownerPage, bill2.number);
    await vis(ownerPage, 'Quantity 1').fill('1');
    await vis(ownerPage, 'Quantity 1').press('Enter');
    await accept(ownerPage);
    const m2 = await toastText(ownerPage, /received|saved/);
    console.log('REPORT lower bill below receipt:', m2);
    expect(m2).toMatch(/already been received/);
    await home(ownerPage);
  }, 90_000);

  it('stale screens: Outstandings and Stock Summary left open pick up bills others save (within the refresh round)', async () => {
    await home(mina);
    await mina.keyboard.press('o');
    await mina.locator('table.r').first().waitFor();
    await home(ownerPage);
    await ownerPage.keyboard.press('s');
    const row = ownerPage.locator('table.r tbody tr').filter({ hasText: 'Testghee' }).first();
    await row.waitFor();
    const before = await row.innerText();
    const party = (await call(owner, 'POST', '/api/ledgers', { name: 'Stale Screen Test Shop', group_id: g('Sundry Debtors') })).body;
    // Sonu bills on screen.
    await sonu.keyboard.press('F8'); await home(sonu);
    await fillSale(sonu, 'Stale Screen', 'Testghee', 7);
    await accept(sonu);
    await toastText(sonu, /Sales S\/\S+ saved/);
    await home(sonu);
    expect(party.id).toBeTruthy();
    // Without touching the screens, within ~25 s both show the new figures.
    await mina.locator('table.r tbody tr').filter({ hasText: 'Stale Screen Test Shop' }).first().waitFor({ timeout: 30_000 });
    await ownerPage.waitForFunction((b) => {
      const r = [...document.querySelectorAll('table.r tbody tr')].find((x) => x.textContent?.includes('Testghee'));
      return r && r.textContent !== b;
    }, before.replace(/\t/g, ''), { timeout: 30_000 }).catch(() => {});
    const after = await row.innerText();
    expect(after).not.toBe(before);
    await home(mina); await home(ownerPage);
  }, 90_000);

  it('the same user on two browsers at once (two PCs and two tabs); logging out on one PC', async () => {
    // Ravi on a second PC, and a second tab on the first PC.
    const ravi2 = await person('Ravi', 'Ravi-pass-1');
    const tab2 = await ravi.context().newPage();
    tab2.on('pageerror', (e) => problems.push(`Ravi tab2 pageerror: ${e.message}`));
    await tab2.goto(srv.base);
    await gateway(tab2);
    // Both PCs bill at once.
    await Promise.all([fillSale(ravi, 'Kalpana', 'Testdahi', 1), fillSale(ravi2, 'Kalpana', 'Testdahi', 1)]);
    await Promise.all([accept(ravi), accept(ravi2)]);
    const [a, b] = await Promise.all([toastText(ravi, /Sales S\/\S+ saved/), toastText(ravi2, /Sales S\/\S+ saved/)]);
    expect(/S\/\S+/.exec(a)![0]).not.toBe(/S\/\S+/.exec(b)![0]);
    // Ravi logs out on the second PC (Ctrl+Q on the Gateway).
    await home(ravi2);
    await ravi2.keyboard.press('Control+q');
    await ravi2.getByRole('alertdialog').getByRole('button', { name: /Log out/ }).click();
    await vis(ravi2, 'Name of user').waitFor();
    // The first PC (both tabs) is not thrown out: a logout ends only that PC's login.
    await fillSale(ravi, 'Kalpana', 'Testdahi', 1);
    await accept(ravi);
    await toastText(ravi, /Sales S\/\S+ saved/);
    await home(ravi);
    await tab2.keyboard.press('k');
    await tab2.locator('table.r').first().waitFor();
    expect(await tab2.locator('.relogin').count()).toBe(0);
    // The logged-out PC cannot use the books any more, even through the API with its old cookie.
    const cookies = await ravi2.context().cookies();
    const leftover = cookies.filter((c) => c.value).map((c) => `${c.name}=${c.value}`).join('; ');
    const r = await fetch(srv.base + '/api/ledgers', { headers: { cookie: leftover, 'x-stockwell-company': C } });
    expect(r.status).toBe(401);
    await tab2.close();
  }, 90_000);

  it('Cloudflare restarts the company while people are mid-entry: typed bill kept, saves afterwards, no duplicate', async () => {
    await fillSale(sonu, 'Kalpana', 'Testghee', 1);
    await vis(sonu, 'Narration').fill('typed before the restart');
    const before = ((await call(owner, 'GET', `/api/reports/day-book?from=${today}&to=${today}`)).body as any[]).length;
    await srv.restart!();
    await accept(sonu);
    const msg = await toastText(sonu, /./, 20_000);
    await shot(sonu, 'after-restart');
    console.log('REPORT after restart:', msg);
    if (!/saved/.test(msg)) {
      // A clear message, the bill still there; a second Ctrl+A saves it.
      expect(msg).not.toMatch(raw);
      expect(await vis(sonu, 'Narration').inputValue()).toBe('typed before the restart');
      await accept(sonu);
      await toastText(sonu, /Sales S\/\S+ saved/, 20_000);
    }
    // No login lost by the restart.
    expect(await sonu.locator('.relogin').count()).toBe(0);
    const after = ((await call(owner, 'GET', `/api/reports/day-book?from=${today}&to=${today}`)).body as any[]).length;
    expect(after).toBe(before + 1);
    // The Owner's open screen also carries on.
    await home(ownerPage);
    await ownerPage.keyboard.press('k');
    await ownerPage.locator('table.r tbody tr').first().waitFor();
    expect(await ownerPage.locator('.relogin').count()).toBe(0);
    await home(sonu); await home(ownerPage);
  }, 120_000);

  it('at the end everything reconciles: sum of all sales bills = Sales ledger, party balances and stock agree, Trial Balance tallies', async () => {
    const book = (await call(owner, 'GET', `/api/reports/day-book?from=${today}&to=${today}`)).body as any[];
    const sales = book.filter((v) => v.type === 'sales' && !v.cancelled && !v.optional);
    const full = await Promise.all(sales.map(async (v) => (await call(owner, 'GET', `/api/vouchers/${v.id}`)).body));
    const ledgers = (await call(owner, 'GET', '/api/ledgers')).body as any[];
    const salesLedger = ledgers.find((l) => l.group_name === 'Sales Accounts');
    const taxable = full.reduce((a, v) => a + (v.inventory ?? v.lines).reduce((s: number, l: any) => s + (l.amount ?? Math.round(l.qty * l.rate)), 0), 0);
    const viaEntries = full.reduce((a, v) => a - v.entries.filter((e: any) => e.ledger_id === salesLedger.id).reduce((s: number, e: any) => s + e.amount, 0), 0);
    const odd = full.filter((v) => -v.entries.filter((e: any) => e.ledger_id === salesLedger.id).reduce((s: number, e: any) => s + e.amount, 0)
      !== (v.inventory ?? v.lines).reduce((s: number, l: any) => s + (l.amount ?? Math.round(l.qty * l.rate)), 0));
    expect(odd.map((v) => ({ n: v.number, lines: v.lines, entries: v.entries })), 'bills whose Sales entry differs from their lines').toEqual([]);
    expect(-salesLedger.balance, `entries say ${viaEntries}`).toBe(taxable);
    // Every debtor's balance = its bills - its receipts.
    for (const p of ledgers.filter((l) => l.group_name === 'Sundry Debtors')) {
      const billed = sales.filter((v) => v.party_id === p.id).reduce((a, v) => a + v.total, 0);
      const received = book.filter((v) => v.type === 'receipt' && !v.cancelled && v.party_id === p.id).reduce((a, v) => a + v.total, 0);
      expect(p.balance, p.name).toBe(billed - received);
    }
    // Stock: purchased minus sold, per item.
    for (const it of [ghee, dahi, soap]) {
      const sold = full.reduce((a, v) => a + (v.inventory ?? v.lines).filter((l: any) => l.item_id === it.id).reduce((s: number, l: any) => s + l.qty + (l.free_qty ?? 0), 0), 0);
      const bought = { [ghee.id]: 200, [dahi.id]: 500, [soap.id]: 5 }[it.id];
      expect((await itemNow(it.id)).stock, it.name).toBe(bought - sold);
    }
    const tb = (await call(owner, 'GET', `/api/reports/trial-balance?asOf=${today}`)).body;
    expect(tb.totalDr).toBe(tb.totalCr);
    // The edit log names who did what: Ravi's and Sonu's screen bills are under their names.
    const log = (await call(owner, 'GET', `/api/audit?from=${today}&to=${today}&limit=5000`)).body;
    const rows = Array.isArray(log) ? log : log.rows ?? log.entries ?? [];
    const users = new Set(rows.map((r: any) => r.user_name ?? r.user ?? r.who));
    for (const n of ['Ravi', 'Sonu', 'Mina', 'Owner']) expect([...users], n).toContain(n);
  }, 60_000);

  it('no screen crashed or logged errors during all this', () => {
    expect(problems).toEqual([]);
  });
});
