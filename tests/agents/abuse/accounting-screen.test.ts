// ADVERSARIAL QA on the screens: a careless clerk on the Sales voucher (keyboard only).
// Each it() states what SHOULD happen. Run: npx vitest run --mode cloud tests/agents/abuse/accounting-screen.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from '../../e2e/server';
import { todayISO } from '../../../src/core/dates';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { chromium } = require('playwright');

let srv: TestServer;
let browser: Browser;
let page: Page;
let cookie = '';
const C = '100000';
const today = todayISO();
let soap: any, cased: any;

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(srv.base + path, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}), origin: srv.base, ...(onCloud ? { 'x-stockwell-company': C } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const t = await res.text();
  return { status: res.status, body: t ? JSON.parse(t) : null };
}
const field = (name: string) => page.locator(`[aria-label="${name}"]`).filter({ visible: true }).first();
async function pick(name: string, text: string) {
  await field(name).fill(text);
  await page.locator('.picker .opt.sel').filter({ hasText: new RegExp(text, 'i') }).first().waitFor();
  await page.keyboard.press('Enter');
}
const salesToday = async () => ((await api('GET', `/api/reports/day-book?from=${today}&to=${today}`)).body as any[]).filter((v) => v.type === 'sales');

async function openSales() {
  await page.goto(srv.base);
  await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
  await page.keyboard.press('F8');
  await field('Party').waitFor();
}
async function fillBill(qty: string, item = 'Lux') {
  await pick('Party', 'Ramesh');
  const acct = field('Account');
  if (await acct.count()) await pick('Account', 'Sales');
  await pick('Item 1', item);
  await field('Quantity 1').fill(qty);
  await field('Quantity 1').press('Enter');
}

// Screens run in the cloud test round (npm run test:cloud), which has a browser, as the other screen tests here.
describe.runIf(onCloud)('a careless clerk on the Sales screen', () => {
  beforeAll(async () => {
    srv = await startServer({ name: 'abuse-screen', company: 'Screen Abuse Distributors' });
    if (onCloud) {
      const r = await fetch(srv.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-stockwell-company': C }, body: JSON.stringify(CLOUD_OWNER) });
      cookie = r.headers.getSetCookie()[0].split(';')[0];
    }
    const groups = (await api('GET', '/api/groups')).body as any[];
    const g = (n: string) => groups.find((x) => x.name === n).id;
    const units = (await api('GET', '/api/units')).body as any[];
    const pcs = units.find((u) => u.symbol === 'Pcs').id;
    const cs = units.find((u) => u.symbol === 'Case').id;
    await api('POST', '/api/ledgers', { name: 'Ramesh General Store', group_id: g('Sundry Debtors') });
    const sup = (await api('POST', '/api/ledgers', { name: 'HUL Depot', group_id: g('Sundry Creditors') })).body;
    soap = (await api('POST', '/api/items', { name: 'Lux Soap 100g', unit_id: pcs, hsn: '3401', gst_rate: 18, sale_rate: 10000 })).body;
    cased = (await api('POST', '/api/items', { name: 'Parle G 100g', unit_id: pcs, alt_unit_id: cs, alt_conv: 24, hsn: '1905', gst_rate: 5, sale_rate: 1000 })).body;
    expect((await api('POST', '/api/vouchers', { type: 'purchase', date: today, partyId: sup.id, refNo: 'P-1', lines: [{ itemId: soap.id, qty: 1000, rate: 8000 }, { itemId: cased.id, qty: 2400, rate: 800 }] })).status).toBe(200);
    browser = await chromium.launch();
    page = await srv.newPage(browser);
    page.setDefaultTimeout(8000);
  }, 120_000);
  afterAll(async () => { await browser?.close(); await srv?.close(); });

  it('Ctrl+A pressed three times fast saves the bill once', async () => {
    await openSales();
    const before = (await salesToday()).length;
    await fillBill('2');
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+a');
    await page.getByText(/Sales S\/\S+ saved/).first().waitFor();
    await page.waitForTimeout(1500);
    expect((await salesToday()).length - before).toBe(1);
  }, 60_000);

  it('a 10,000-character pasted narration is refused with a message and the typed bill is kept', async () => {
    await openSales();
    const before = (await salesToday()).length;
    await fillBill('3');
    await field('Narration').fill('x'.repeat(10_000));
    await page.keyboard.press('Control+a');
    await page.getByText(/too long|2000/i).first().waitFor();
    expect((await salesToday()).length - before).toBe(0);
    expect(await field('Quantity 1').inputValue()).toBe('3');
  }, 60_000);

  it('"5 box" on an item sold in Cases is not silently billed as 5 pieces', async () => {
    await openSales();
    const before = await salesToday();
    await fillBill('5 box', 'Parle');
    await page.keyboard.press('Control+a');
    await page.waitForTimeout(2500);
    const after = await salesToday();
    const fresh = after.filter((v) => !before.some((b) => b.id === v.id));
    if (fresh.length) {
      const v = (await api('GET', `/api/vouchers/${fresh[0].id}`)).body;
      // 5 pieces or 5 cases (120 pieces) is a 24x difference; an unknown unit word must be questioned.
      expect(v.lines[0].qty, `"5 box" saved ${fresh[0].number} as ${v.lines[0].qty} Pcs`).toBe(120);
    }
  }, 60_000);

  it('"1e3" typed as a quantity is questioned, not billed as 1,000 pieces', async () => {
    await openSales();
    const before = await salesToday();
    await fillBill('1e3');
    await page.keyboard.press('Control+a');
    await page.waitForTimeout(2500);
    const fresh = (await salesToday()).filter((v) => !before.some((b) => b.id === v.id));
    if (fresh.length) {
      const v = (await api('GET', `/api/vouchers/${fresh[0].id}`)).body;
      expect(v.lines[0].qty, `"1e3" saved ${fresh[0].number} for ${v.lines[0].qty} Pcs`).not.toBe(1000);
    }
  }, 60_000);
});
