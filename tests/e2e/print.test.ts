// Everything Stockwell prints: every voucher that has a paper, on every paper size, as the PDF a person gets.
// Read back with pdftotext, so what is checked is what is on the page, not what is in the HTML.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedDistributor, setup } from '../api/helpers';
import { contentHeight, rollPdfOptions, rollWidth } from '../../src/server/rollPdf';

let ctx: Awaited<ReturnType<typeof setup>>;
let s: Awaited<ReturnType<typeof seedDistributor>>;
let browser: Browser;
let longName = '';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockwell-print-'));
const today = '2026-12-20';
const v: Record<string, { id: number; number: string; total: number }> = {};
const html = async (id: number, paper = 'a4') => (await ctx.app.inject({ method: 'GET', url: `/api/vouchers/${id}/print?paper=${paper}` })).body;

/** The bill as the desktop app saves it: the page's own JavaScript off, a roll measured and cut to length. */
async function pdf(id: number, paper = 'a4') {
  const page = await (await browser.newContext({ javaScriptEnabled: false })).newPage();
  const body = await html(id, paper);
  await page.route('https://bill.test/', (r) => r.fulfill({ contentType: 'text/html', body }));
  await page.goto('https://bill.test/');
  const cdp = await page.context().newCDPSession(page);
  const send = (m: string, x?: any) => cdp.send(m as any, x);
  const roll = await rollWidth(send);
  const file = path.join(dir, `${id}-${paper}.pdf`);
  if (roll) {
    const o = rollPdfOptions(roll, await contentHeight(send));
    await page.pdf({ path: file, printBackground: true, width: `${o.pageSize.width}in`, height: `${o.pageSize.height}in`, margin: { top: `${o.margins.top}in`, bottom: `${o.margins.bottom}in`, left: '0in', right: '0in' } });
  } else await page.pdf({ path: file, printBackground: false, preferCSSPageSize: true });
  await page.context().close();
  const text = execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' });
  const info = execFileSync('pdfinfo', [file], { encoding: 'utf8' });
  const [w, h] = /Page size:\s+([\d.]+) x ([\d.]+)/.exec(info)!.slice(1).map(Number);
  return { text, pages: text.split('\f').filter((p) => p.trim()), mm: [Math.round(w / 72 * 25.4), Math.round(h / 72 * 25.4)] };
}
const flat = (t: string) => t.replace(/\s+/g, ' ');

beforeAll(async () => {
  ctx = await setup();
  s = await seedDistributor(ctx.call);
  const { call } = ctx;
  await call('PUT', '/api/company', { bank_details: 'SBI Saheed Nagar · A/c 123 · IFSC SBIN0000001', udyam_no: 'UDYAM-OD-19-0000001', invoice_terms: 'Goods once sold will not be taken back.' });
  const cashId = (await call<any[]>('GET', '/api/ledgers')).find((l) => l.name === 'Cash').id;
  const odia = await call('POST', '/api/ledgers', { name: 'ଶ୍ରୀ ଜଗନ୍ନାଥ ଷ୍ଟୋର୍ସ <b>&amp;</b>', group_id: s.g('Sundry Debtors'), address: 'ପୁରୀ ରୋଡ\nଭୁବନେଶ୍ୱର', state_code: '21' });
  const units = await call<any[]>('GET', '/api/units');
  const caseU = units.find((u) => u.symbol === 'Case').id;
  longName = 'Patanjali Divya Herbal Ayurvedic Aloe Vera Kesh Kanti Natural Hair Cleanser Shampoo Family Pack 1 Litre';
  const big = await call('POST', '/api/items', { name: longName, unit_id: s.pcs, alt_unit_id: caseU, alt_conv: 12, hsn: '3305', gst_rate: 18, sale_rate: 30000, purchase_rate: 25000, mrp: 35000 });
  const paneer = await call('POST', '/api/items', { name: 'Gowardhan Fresh Paneer 200 g', unit_id: s.pcs, hsn: '0406', gst_rate: 0, sale_rate: 8200, purchase_rate: 7600 });
  const freight = await call('POST', '/api/ledgers', { name: 'Freight Outward', group_id: s.g('Indirect Expenses') });
  await call('POST', '/api/salesmen', { name: 'Ravi' });
  const P = (type: string, partyId: number, lines: any[], x: any = {}) => call('POST', '/api/vouchers', { type, date: today, partyId, lines, ...x });
  v.po = await P('purchase_order', s.supplier.id, [{ itemId: s.ghee.id, qty: 200, rate: 55000 }, { itemId: big.id, qty: 10, rate: 25000 * 12, unit: 'alt' }, { itemId: paneer.id, qty: 100, rate: 7600 }]);
  v.purchase = await P('purchase', s.supplier.id, [{ itemId: s.ghee.id, qty: 200, rate: 55000 }, { itemId: big.id, qty: 10, rate: 25000 * 12, unit: 'alt' }, { itemId: paneer.id, qty: 100, rate: 7600 },
    { itemId: s.curd.id, qty: 50, rate: 4000, batchNo: 'D1', expiryDate: '2027-01-15' }], { refNo: 'PMF/9981', refDate: '2026-12-18' });
  v.grn = await P('receipt_note', s.supplier.id, [{ itemId: paneer.id, qty: 10, rate: 7600 }], { refNo: 'Challan 77' });
  v.sale = await P('sales', s.ramesh.id, [{ itemId: s.ghee.id, qty: 22, freeQty: 2, rate: 60000, discountPct: 2 }, { itemId: big.id, qty: 2, rate: 30000 * 12, unit: 'alt' }, { itemId: s.curd.id, qty: 5, rate: 4500 }],
    { charges: [{ ledgerId: freight.id, amount: 25000 }], vehicleNo: 'OD02AB1234', salesman: 'Ravi' });
  await call('PUT', `/api/vouchers/${v.sale.id}/ewb`, { ewbNo: '211012345678' });
  v.igst = await P('sales', s.kolkata.id, [{ itemId: s.ghee.id, qty: 5, rate: 60000 }]);
  v.supply = await P('sales', s.kalpana.id, [{ itemId: paneer.id, qty: 20, rate: 8200 }]);
  v.cash = await P('sales', cashId, [{ itemId: s.ghee.id, qty: 1, rate: 60000 }, { itemId: paneer.id, qty: 2, rate: 8200 }]);
  v.odia = await P('sales', odia.id, [{ itemId: s.ghee.id, qty: 1, rate: 60000 }]);
  v.optional = await P('sales', s.ramesh.id, [{ itemId: s.ghee.id, qty: 1, rate: 60000 }], { optional: true });
  v.cancelled = await P('sales', s.ramesh.id, [{ itemId: s.ghee.id, qty: 3, rate: 60000 }]);
  await call('POST', `/api/vouchers/${v.cancelled.id}/cancel`, {});
  v.long = await P('sales', s.ramesh.id, Array.from({ length: 60 }, (_, i) => ({ itemId: i % 2 ? s.ghee.id : paneer.id, qty: 1, rate: i % 2 ? 60000 : 8200 })));
  v.so = await P('sales_order', s.ramesh.id, [{ itemId: s.ghee.id, qty: 4, rate: 60000 }]);
  v.dl = await P('delivery_note', s.ramesh.id, [{ itemId: s.ghee.id, qty: 2, rate: 60000 }]);
  v.ri = await P('rejection_in', s.ramesh.id, [{ itemId: s.ghee.id, qty: 1, rate: 60000 }]);
  v.cn = await P('credit_note', s.ramesh.id, [{ itemId: s.ghee.id, qty: 1, rate: 60000 }], { refNo: v.sale.number, againstRef: v.sale.number });
  v.ro = await P('rejection_out', s.supplier.id, [{ itemId: s.ghee.id, qty: 1, rate: 55000 }]);
  v.dn = await P('debit_note', s.supplier.id, [{ itemId: s.ghee.id, qty: 1, rate: 55000 }], { refNo: 'PMF/9981', againstRef: 'PMF/9981' });
  for (const k of Object.keys(v)) v[k] = await call('GET', `/api/vouchers/${v[k].id}`);
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => { await browser?.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const ALL = ['po', 'purchase', 'grn', 'sale', 'igst', 'supply', 'cash', 'odia', 'optional', 'cancelled', 'so', 'dl', 'ri', 'cn', 'ro', 'dn'];
const PAPERS = ['a4', 'a5', '80mm', '58mm'];

describe('every voucher on every paper', () => {
  it('prints whole, on the right paper, with its number, total and no broken values', async () => {
    const bad: string[] = [];
    for (const k of ALL) for (const paper of PAPERS) {
      const r = await pdf(v[k].id, paper);
      const t = flat(r.text);
      const want = paper === 'a4' ? [210, 297] : paper === 'a5' ? [148, 210] : null;
      if (want && (Math.abs(r.mm[0] - want[0]) > 1 || Math.abs(r.mm[1] - want[1]) > 1)) bad.push(`${k} ${paper}: page ${r.mm.join('×')} mm`);
      if (!want && (Math.abs(r.mm[0] - Number(paper.slice(0, 2))) > 1 || r.pages.length !== 1)) bad.push(`${k} ${paper}: roll page ${r.mm.join('×')} mm, ${r.pages.length} pages`);
      if (!t.includes(v[k].number)) bad.push(`${k} ${paper}: no number`);
      if (!t.includes((v[k].total / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 }))) bad.push(`${k} ${paper}: no total`);
      if (/undefined|NaN|\[object|null\b/.test(t)) bad.push(`${k} ${paper}: broken value`);
      if (!/Rupees .* Only/.test(t)) bad.push(`${k} ${paper}: no amount in words`);
    }
    expect(bad).toEqual([]);
  }, 300_000);

  it('names each paper and the party as it is to the firm', async () => {
    const want: Record<string, [RegExp, RegExp]> = {
      sale: [/TAX INVOICE/, /BILLED TO/], supply: [/BILL OF SUPPLY/, /BILLED TO/], cn: [/CREDIT NOTE/, /ISSUED TO/], dn: [/DEBIT NOTE/, /ISSUED TO/],
      purchase: [/PURCHASE VOUCHER/, /SUPPLIER/], po: [/PURCHASE ORDER/, /SUPPLIER/], grn: [/GOODS RECEIPT NOTE/, /RECEIVED FROM/],
      dl: [/DELIVERY CHALLAN/, /DELIVER TO/], so: [/SALES ORDER/, /CUSTOMER/], ri: [/REJECTION IN/, /RETURNED BY/], ro: [/REJECTION OUT/, /RETURNED TO/],
      optional: [/OPTIONAL · TAX INVOICE/, /BILLED TO/],
    };
    for (const [k, [title, party]] of Object.entries(want)) {
      const t = flat((await pdf(v[k].id)).text);
      expect(t, k).toMatch(title);
      expect(t, k).toMatch(party);
    }
  }, 120_000);

  it('asks for money only on a live sales bill: UPI code, bank and "total due" never on a cancelled bill or a purchase paper', async () => {
    for (const paper of PAPERS) {
      const sale = await html(v.sale.id, paper);
      expect(sale, paper).toContain('data:image/svg+xml;base64');
      const dead = await html(v.cancelled.id, paper);
      expect(dead, paper).toContain('CANCELLED');
      expect(dead, paper).not.toContain('data:image/svg+xml');
      expect(dead, paper).not.toMatch(/Total due|IFSC/);
      for (const k of ['purchase', 'po', 'grn', 'dn', 'ro', 'cn', 'ri']) {
        const h = await html(v[k].id, paper);
        expect(h, `${k} ${paper}`).not.toContain('data:image/svg+xml');
        expect(h, `${k} ${paper}`).not.toMatch(/Total due|IFSC|Goods once sold|Billed to/);
      }
    }
  }, 120_000);

  it('a purchase paper names the supplier\'s bill, and gives no place of supply (that is on the supplier\'s bill)', async () => {
    const t = flat((await pdf(v.purchase.id)).text);
    expect(t).toMatch(/Supplier bill: PMF\/9981 dated 18-12-2026/);
    expect(t).not.toMatch(/Place of supply/);
    expect(flat((await pdf(v.dn.id)).text)).toMatch(/Against invoice PMF\/9981 dated 18-12-2026/);
    expect(flat((await pdf(v.cn.id)).text)).toMatch(new RegExp(`Against invoice ${v.sale.number.replace(/\//g, '\\/')} dated 20-12-2026`));
  }, 60_000);

  it('a bill of supply charges no tax: no CGST, SGST or tax table', async () => {
    for (const paper of PAPERS) expect(flat((await pdf(v.supply.id, paper)).text), paper).not.toMatch(/CGST|SGST|IGST/);
  }, 60_000);

  it('an inter-state bill shows IGST and no CGST/SGST; a local one the reverse', async () => {
    const i = flat((await pdf(v.igst.id)).text);
    expect(i).toMatch(/IGST/); expect(i).not.toMatch(/CGST|SGST/); expect(i).toMatch(/West Bengal \(19\)/);
    const l = flat((await pdf(v.sale.id)).text);
    expect(l).toMatch(/CGST/); expect(l).not.toMatch(/IGST/);
  }, 60_000);

  it('a cash sale says so instead of naming the Cash ledger as a customer', async () => {
    for (const paper of PAPERS) {
      const t = flat((await pdf(v.cash.id, paper)).text);
      expect(t, paper).toMatch(/Cash sale/);
      expect(t, paper).not.toMatch(/Billed to:? Cash\b/i);
    }
  }, 60_000);

  it('Odia names print, and HTML in a name prints as text', async () => {
    const t = (await pdf(v.odia.id)).text;
    const h = await html(v.odia.id);
    expect(h).toContain('ଶ୍ରୀ ଜଗନ୍ନାଥ ଷ୍ଟୋର୍ସ &lt;b&gt;&amp;amp;&lt;/b&gt;');
    expect(h).not.toContain('<b>&amp;</b>');
    expect(t).toMatch(/<b>&amp;<\/b>/);
  }, 60_000);

  it('the full bill: cases, free goods, discount, batch and expiry, freight, e-Way Bill, vehicle, salesman, due date, PAN', async () => {
    const t = flat((await pdf(v.sale.id)).text);
    for (const x of ['2 Case', '24 Pcs', '+2 free', '2%', 'Batch', 'Freight Outward', '211012345678', 'OD02AB1234', 'Salesman: Ravi', 'Due date 04-01-2027', 'PAN ABCDE1234F', 'Receiver\'s signature', 'Authorised signatory', 'Page 1 of 1'])
      expect(t, x).toContain(x);
    // A name too long for the column wraps and stays whole.
    // (where it breaks depends on the fonts installed, so only the words and their order are checked)
    expect(t).toMatch(new RegExp(longName.split(' ').join('[\\s\\S]*?')));
  }, 60_000);

  it('a 60-line bill runs over pages: head and bill number on each page, totals once at the end, "Page n of N"', async () => {
    const r = await pdf(v.long.id);
    expect(r.pages.length).toBeGreaterThan(1);
    r.pages.forEach((p, i) => {
      // A page with item lines carries the column head (the totals may get a last page of their own).
      if (/Gowardhan Fresh Paneer|Patanjali Cow Ghee/.test(p)) expect(p, `page ${i + 1}`).toMatch(/ITEM/);
      expect(p, `page ${i + 1}`).toContain(v.long.number);
      expect(p, `page ${i + 1}`).toContain(`Page ${i + 1} of ${r.pages.length}`);
    });
    expect(r.pages.filter((p) => /Amount in words/i.test(p)).length).toBe(1);
    expect(r.pages.at(-1)).toMatch(/Authorised signatory/);
  }, 60_000);

  it('a long bill on a roll stays one strip, as long as the bill, with nothing cut off', async () => {
    for (const paper of ['80mm', '58mm']) {
      const short = await pdf(v.cash.id, paper);
      const long = await pdf(v.long.id, paper);
      expect(long.pages.length, paper).toBe(1);
      expect(long.mm[1], paper).toBeGreaterThan(short.mm[1] * 4);
      expect(flat(long.text), paper).toMatch(/TOTAL/);
      expect(flat(long.text).split('Gowardhan Fresh Paneer').length - 1, paper).toBe(30);
    }
  }, 60_000);

  it('a sheet bill is not measured as a roll', async () => {
    const page = await (await browser.newContext({ javaScriptEnabled: false })).newPage();
    const body = await html(v.sale.id, 'a4');
    await page.route('https://bill.test/', (r) => r.fulfill({ contentType: 'text/html', body }));
    await page.goto('https://bill.test/');
    const cdp = await page.context().newCDPSession(page);
    expect(await rollWidth((m, x) => cdp.send(m as any, x))).toBeNull();
    await page.context().close();
    expect(rollPdfOptions(80, 960).pageSize).toMatchObject({ width: 80 / 25.4 });
    expect(rollPdfOptions(80, 960).pageSize.height).toBeCloseTo(10 + 4 / 25.4 + 0.05, 5);
  }, 30_000);
});
