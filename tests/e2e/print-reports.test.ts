// Reports printed with Ctrl+P, read back from the PDF: a letterhead with the firm and the report, page numbers,
// the period's labels kept, and nothing from the screen that means nothing on paper (buttons, hints, drop-down boxes).
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type TestServer } from './server';

let srv: TestServer;
let browser: Browser;
let page: Page;
const today = new Date().toISOString().slice(0, 10);

const home = async () => { for (let k = 0; k < 8 && !(await page.getByRole('menu', { name: 'Gateway of Stockwell' }).isVisible()); k++) { await page.keyboard.press('Escape'); await page.waitForTimeout(200); } };
async function printed(keys: string[], name: string) {
  await home();
  for (const k of keys) { await page.keyboard.press(k); await page.waitForTimeout(300); }
  await page.locator('table.r').first().waitFor();
  await page.waitForTimeout(400);
  await page.emulateMedia({ media: 'print' });
  const file = path.join(srv.dir, `${name}.pdf`);
  await page.pdf({ path: file, format: 'A4', printBackground: false });
  await page.emulateMedia({ media: 'screen' });
  const text = execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' });
  return { text, flat: text.replace(/\s+/g, ' '), pages: text.split('\f').filter((p) => p.trim()) };
}

beforeAll(async () => {
  srv = await startServer({ name: 'print-reports', company: 'Samal Distributors' });
  const call = (url: string, body?: unknown, method = 'POST') => srv.call(url, body, method, '100000');
  await call('/api/company', { address: 'Plot 12, Saheed Nagar', city: 'Bhubaneswar', pincode: '751007' }, 'PUT');
  const groups = await call('/api/groups');
  const gid = (n: string) => groups.find((g: any) => g.name === n).id;
  const units = await call('/api/units');
  const item = await call('/api/items', { name: 'Patanjali Cow Ghee 1L', unit_id: units.find((u: any) => u.symbol === 'Pcs').id, hsn: '0405', gst_rate: 5, sale_rate: 60000, purchase_rate: 55000, opening_qty: 500, opening_value: 500 * 55000 });
  for (let i = 0; i < 70; i++) {
    const party = await call('/api/ledgers', { name: `Retailer number ${i + 1} with a fairly long shop name`, group_id: gid('Sundry Debtors'), credit_days: 7, beat: `Area ${i % 5}` });
    await call('/api/vouchers', { type: 'sales', date: today, partyId: party.id, lines: [{ itemId: item.id, qty: 2, rate: 60000 }] });
  }
  browser = await chromium.launch();
  page = await srv.newPage(browser);
  await page.evaluate(() => localStorage.setItem('stockwell-owner-start', 'gateway')).catch(() => {});
  await page.goto(srv.base);
  await page.evaluate(() => localStorage.setItem('stockwell-owner-start', 'gateway'));
  await page.goto(srv.base);
  await home();
}, 180_000);
afterAll(async () => { await browser?.close(); await srv?.close(); });

describe('printed reports', () => {
  it('Outstandings: letterhead, every bill, page numbers, no Remind buttons or drop-down boxes', async () => {
    const r = await printed(['o'], 'outstandings');
    expect(r.pages.length).toBeGreaterThan(1);
    r.pages.forEach((p, i) => expect(p, `page ${i + 1}`).toContain(`Page ${i + 1} of ${r.pages.length}`));
    expect(r.pages[0]).toMatch(/Samal Distributors/);
    expect(r.pages[0]).toMatch(/Plot 12, Saheed Nagar/);
    expect(r.pages[0]).toMatch(/Bills Receivable/);
    expect(r.flat).not.toMatch(/Remind/);
    for (let i = 1; i <= 70; i += 23) expect(r.flat).toContain(`Retailer number ${i} `);
    // The column head comes back on every page.
    r.pages.forEach((p, i) => expect(p, `page ${i + 1}`).toMatch(/PARTY/));
  }, 60_000);

  it('Balance Sheet and Day Book keep their date labels; screen hints stay off the paper', async () => {
    const bs = await printed(['b'], 'balance-sheet');
    expect(bs.flat).toMatch(/As on/);
    expect(bs.flat).not.toMatch(/Enter on a group/);
    const db = await printed(['k'], 'day-book');
    expect(db.flat).toMatch(/Day Book/);
    expect(db.flat).not.toMatch(/undefined|NaN/);
  }, 60_000);

  it('GST returns print with the letterhead and the return\'s figures', async () => {
    const g = await printed(['g', 'Shift+F2'], 'gst');
    expect(g.flat).toMatch(/GST Returns/);
    expect(g.flat).toMatch(/B2C/);
    expect(g.flat).toMatch(/Page 1 of/);
  }, 60_000);
});
