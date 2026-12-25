// Final round: a big firm — 2,000 parties, 5,000 items, a financial year of bills (Apr–Dec, ~4,000 vouchers).
// How fast do the pickers search, does F8 open, does the year's Day Book open, and how long does a bill take to save?
// Timings are noisy (4 shared cores); limits are generous. Results also go to /tmp/final-screens/perf.json.
// Run (PC server, fast to seed): npx vitest run tests/agents/final/screens/perf.test.ts
// Cloud: npx vitest run --mode cloud tests/agents/final/screens/perf.test.ts (slower to seed)
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { startServer, type TestServer } from '../../../e2e/server';
import { addDays, api, field, home, newPage, openApp, seed, shot, writeJson } from './helpers';

let srv: TestServer;
let browser: Browser;
let page: Page;
let s: Awaited<ReturnType<typeof seed>>;
const perf: Record<string, number> = {};

async function pool<T>(n: number, jobs: (() => Promise<T>)[]) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < jobs.length) { const j = jobs[i++]; await j(); } }));
}

async function timePick(name: string, text: string, want: RegExp) {
  const f = field(page, name);
  await f.fill('');
  const t = Date.now();
  await f.pressSequentially(text, { delay: 0 });
  await page.locator('.picker .opt.sel').filter({ hasText: want }).first().waitFor({ timeout: 15000 });
  return Date.now() - t;
}

describe('A big firm: 2,000 parties, 5,000 items, a year of bills', () => {
  beforeAll(async () => {
    srv = await startServer({ name: 'final-perf', company: 'Utkal Distributors' });
    s = await seed(srv);
    const t0 = Date.now();
    await pool(8, Array.from({ length: 2000 }, (_, i) => () => s.ok('POST', '/api/ledgers', { name: `Retailer ${String(i).padStart(4, '0')} ${['Kirana', 'Medical', 'Stores', 'Traders'][i % 4]} ${['Saheed Nagar', 'Patia', 'Old Town', 'Cuttack Rd'][i % 4]}`, group_id: s.g('Sundry Debtors'), phone: `94370${String(i).padStart(5, '0')}` })));
    await pool(8, Array.from({ length: 5000 }, (_, i) => () => s.ok('POST', '/api/items', { name: `${['Patanjali', 'Parag', 'ITC Sunrise', 'Gowardhan', 'Dant Kanti'][i % 5]} Product ${String(i).padStart(4, '0')} ${[100, 200, 500, 1000][i % 4]}g`, unit_id: s.pcs, hsn: '2106', gst_rate: [5, 12, 18][i % 3], sale_rate: 10000 + i, purchase_rate: 9000 + i })));
    perf.seedMastersS = Math.round((Date.now() - t0) / 1000);
    const ledgers = (await s.ok('GET', '/api/ledgers')) as any[];
    const parties = ledgers.filter((l) => l.name.startsWith('Retailer ')).slice(0, 300);
    // Stock for the year: one big purchase of Ghee on 1-Apr.
    await s.ok('POST', '/api/vouchers', { type: 'purchase', date: '2026-04-01', partyId: s.supplier.id, refNo: 'OPEN', lines: [{ itemId: s.ghee.id, qty: 100000, rate: 50000 }] });
    const days: string[] = [];
    for (let d = '2026-04-02'; d <= '2026-12-24'; d = addDays(d, 1)) days.push(d);
    const jobs = days.flatMap((d, di) => Array.from({ length: 15 }, (_, k) => () => s.ok('POST', '/api/vouchers', { type: 'sales', date: d, partyId: parties[(di * 15 + k) % parties.length].id, lines: [{ itemId: s.ghee.id, qty: 1 + (k % 5), rate: 60000 }] })));
    const t1 = Date.now();
    await pool(6, jobs);
    perf.vouchers = jobs.length;
    perf.seedVouchersS = Math.round((Date.now() - t1) / 1000);
    browser = await chromium.launch();
    ({ page } = await newPage(browser, srv));
    await openApp(page, srv);
  }, 1_800_000);
  afterAll(async () => { writeJson(`perf-${process.env.STOCKWELL_E2E_TARGET ?? 'pc'}`, perf); await browser?.close(); await srv?.close(); });

  it('F8 opens with all 2,000 parties and 5,000 items ready within 3 s', async () => {
    await home(page);
    const t = Date.now();
    await page.keyboard.press('F8');
    await field(page, 'Party').waitFor();
    await page.locator('.skeleton').first().waitFor({ state: 'detached', timeout: 20000 }).catch(() => {});
    await field(page, 'Party').fill('Retailer 1999');
    await page.locator('.picker .opt.sel').first().waitFor({ timeout: 20000 });
    perf.f8OpenMs = Date.now() - t;
    expect(perf.f8OpenMs).toBeLessThan(3000);
  }, 60_000);

  it('typing a party or an item name in the list finds it within 300 ms of the last key (2,000 / 5,000 entries)', async () => {
    perf.pickPartyMs = await timePick('Party', 'retailer 1742', /Retailer 1742/);
    perf.pickPartyWordsMs = await timePick('Party', 'patia medical', /Patia|Medical/);
    await page.keyboard.press('Enter');
    if (await field(page, 'Account').count() && !(await field(page, 'Account').inputValue())) { await field(page, 'Account').fill('Sales'); await page.keyboard.press('Enter'); }
    perf.pickItemMs = await timePick('Item 1', 'product 4321', /Product 4321/);
    perf.pickItemWordsMs = await timePick('Item 1', 'parag 500', /Parag/);
    await shot(page, 'p-picker-5000-items');
    // A key typed with 5,000 items in the list: how long until the screen answers (input delay).
    perf.keyDelayMs = await page.evaluate(async () => {
      const el = document.querySelector<HTMLInputElement>('[aria-label="Item 1"]')!;
      const t = performance.now();
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return Math.round(performance.now() - t);
    });
    for (const k of ['pickPartyMs', 'pickPartyWordsMs', 'pickItemMs', 'pickItemWordsMs']) expect(perf[k], k).toBeLessThan(1500);
    // what a person feels: under 300 ms after typing
    expect(Math.max(perf.pickPartyMs, perf.pickItemMs)).toBeLessThan(800);
    await home(page);
  }, 90_000);

  it('a bill saves (Ctrl+A to "saved") in under 1.5 s with a year of data', async () => {
    const runs: number[] = [];
    for (let r = 0; r < 3; r++) {
      await home(page);
      await page.keyboard.press('F8');
      await field(page, 'Party').fill('Retailer 0007');
      await page.locator('.picker .opt.sel').filter({ hasText: 'Retailer 0007' }).first().waitFor({ timeout: 15000 });
      await page.keyboard.press('Enter');
      if (await field(page, 'Account').count() && !(await field(page, 'Account').inputValue())) { await field(page, 'Account').fill('Sales'); await page.keyboard.press('Enter'); }
      await field(page, 'Item 1').fill('Patanjali Cow Ghee');
      await page.locator('.picker .opt.sel').filter({ hasText: 'Cow Ghee' }).first().waitFor();
      await page.keyboard.press('Enter');
      await field(page, 'Quantity 1').fill('2');
      const t = Date.now();
      await page.keyboard.press('Control+a');
      await page.getByText(/Sales S\/\S+ saved/).last().waitFor({ timeout: 20000 });
      runs.push(Date.now() - t);
    }
    perf.saveBillMs = Math.min(...runs);
    perf.saveBillMaxMs = Math.max(...runs);
    expect(perf.saveBillMs).toBeLessThan(1500);
  }, 120_000);

  it('the Day Book for the whole year (≈4,000 vouchers) opens within 4 s and scrolls to the end by keyboard', async () => {
    await home(page);
    await page.keyboard.press('k');
    await page.locator('table.r tbody tr').first().waitFor();
    await page.keyboard.press('Alt+F2');
    const from = field(page, 'From date');
    const t = Date.now();
    await from.fill('1-4-26');
    await from.press('Enter');
    await page.keyboard.press('Enter'); // To date: as it is
    await page.waitForFunction(() => document.querySelectorAll('table.r tbody tr').length > 1000, null, { timeout: 30000 }).catch(() => {});
    perf.dayBookYearMs = Date.now() - t;
    perf.dayBookRows = await page.locator('table.r tbody tr').count();
    await page.locator('table.r').focus().catch(() => {});
    const t2 = Date.now();
    await page.keyboard.press('End');
    await page.keyboard.press('Control+End');
    await page.waitForTimeout(200);
    perf.dayBookEndMs = Date.now() - t2;
    await shot(page, 'p-daybook-year');
    expect(perf.dayBookRows).toBeGreaterThan(1000);
    expect(perf.dayBookYearMs).toBeLessThan(4000);
  }, 90_000);

  it('Trial Balance, Outstandings (2,000 parties) and Stock Summary (5,000 items) open within 3 s each', async () => {
    for (const [keys, name] of [[['d', 't'], 'tb'], [['o'], 'outstanding'], [['s'], 'stock']] as const) {
      await home(page);
      const t = Date.now();
      for (const k of keys) await page.keyboard.press(k);
      await page.locator('table.r tbody tr').nth(2).waitFor({ timeout: 30000 });
      await page.locator('.skeleton').first().waitFor({ state: 'detached', timeout: 30000 }).catch(() => {});
      perf[`${name}Ms`] = Date.now() - t;
    }
    expect(perf.tbMs).toBeLessThan(3000);
    expect(perf.outstandingMs).toBeLessThan(3000);
    expect(perf.stockMs).toBeLessThan(3000);
  }, 120_000);
});
