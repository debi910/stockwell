// FINAL QA (books): focused cases the year run cannot show on its own (each on fresh books).
// Each it() says what SHOULD hold, so a red test is a finding (see reviews/final-dec25/books.md).
//   npx vitest run tests/agents/final/books/scenarios.test.ts   (add --mode durable or --mode cloud for the other servers)
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Api, open, ok, gstin } from './lib';

let api: Api;
let g: (n: string) => number;
let pcs: number;
let ids: Record<string, any> = {};
const post = (b: Record<string, unknown>) => api.req('POST', '/api/vouchers', b);
const v = async (b: Record<string, unknown>) => ok(api, 'POST', '/api/vouchers', b);
const get = (u: string) => ok(api, 'GET', u);

beforeAll(async () => {
  api = await open('scenarios');
  await ok(api, 'PUT', '/api/company', { name: 'Scenario Traders', gstin: gstin('21', 'AAMFS9876K'), books_from: '2026-04-01', pincode: '751010', city: 'Bhubaneswar', address: 'Unit 3' });
  const groups = await get('/api/groups') as any[];
  g = (n: string) => groups.find((x) => x.name === n)!.id;
  pcs = (await get('/api/units') as any[]).find((u) => u.symbol === 'Pcs').id;
  const L = (name: string, group: string, extra: Record<string, unknown> = {}) => ok(api, 'POST', '/api/ledgers', { name, group_id: g(group), ...extra });
  ids = {
    bank: await L('Bank', 'Bank Accounts', { opening: 50_00_000_00 }),
    cap: await L('Capital', 'Capital Account', { opening: -50_00_000_00 }),
    sup: await L('Patanjali Ayurved', 'Sundry Creditors', { gstin: gstin('05', 'AAACP1111Q'), state_code: '05' }),
    shop: await L('Maa Tarini Stores', 'Sundry Debtors', { gstin: gstin('21', 'AABTS1234F'), state_code: '21', address: 'Shop 1', pincode: '751001', city: 'Bhubaneswar' }),
    walk: await L('Walk-in Customer', 'Sundry Debtors', { state_code: '21', address: 'Bhubaneswar', pincode: '751001' }),
    tcs: await L('TCS Payable', 'Duties & Taxes'),
    ghee: await ok(api, 'POST', '/api/items', { name: 'Cow Ghee 1L', unit_id: pcs, hsn: '0405', gst_rate: 5, sale_rate: 60000, purchase_rate: 50000 }),
    gel: await ok(api, 'POST', '/api/items', { name: 'Aloe Gel', unit_id: pcs, hsn: '3304', gst_rate: 18, sale_rate: 10000, purchase_rate: 8000 }),
  };
}, 120_000);
afterAll(async () => { await api?.close(); });

describe('GSTR-3B: input credit carried forward', () => {
  it('a month with more input credit than output tax carries the rest to the next month\'s cash figure', async () => {
    // April: buy ₹4 lakh of gel from Uttarakhand (IGST ₹72,000), sell ₹50,000 locally (CGST+SGST ₹9,000).
    await v({ type: 'purchase', date: '2026-04-05', partyId: ids.sup.id, refNo: 'PAL/1', lines: [{ itemId: ids.gel.id, qty: 5000, rate: 8000 }] });
    await v({ type: 'sales', date: '2026-04-10', partyId: ids.shop.id, lines: [{ itemId: ids.gel.id, qty: 500, rate: 10000 }] });
    // May: sell the other 4,500 at ₹111.12 locally (₹5,00,040, tax ₹90,007.20), buy nothing.
    await v({ type: 'sales', date: '2026-05-10', partyId: ids.shop.id, lines: [{ itemId: ids.gel.id, qty: 4500, rate: 11112 }] });
    const apr = await get('/api/gst/gstr3b?period=2026-04');
    const may = await get('/api/gst/gstr3b?period=2026-05');
    const cash = (x: any) => x.payable.igst + x.payable.cgst + x.payable.sgst;
    expect(cash(apr)).toBe(0);
    // ₹72,000 − ₹9,000 = ₹63,000 of IGST credit is left after April, so May needs ₹90,007.20 − ₹63,000 = ₹27,007.20 in cash.
    expect(cash(may)).toBe(27_007_20);
  });
});

describe('stock valuation across financial years', () => {
  // Waiting on a decision (final round, Dec 25): CA: average cost per financial year or since the books began? Un-skip once decided; see reviews/final-dec25.
  it.skip('values 2027-28 stock at the average of that year\'s opening stock and its purchases (Tally\'s average cost), not of every purchase since the books began', async () => {
    const item = await ok(api, 'POST', '/api/items', { name: 'Garam Masala', unit_id: pcs, hsn: '0910', gst_rate: 5, sale_rate: 3000, purchase_rate: 1000 });
    const sup2 = await ok(api, 'POST', '/api/ledgers', { name: 'ITC Branch', group_id: g('Sundry Creditors'), gstin: gstin('21', 'AAACI3333C'), state_code: '21' });
    await v({ type: 'purchase', date: '2026-06-01', partyId: sup2.id, refNo: 'I-1', lines: [{ itemId: item.id, qty: 100, rate: 1000 }] });
    await v({ type: 'sales', date: '2026-07-01', partyId: ids.walk.id, lines: [{ itemId: item.id, qty: 90, rate: 3000 }] });
    await v({ type: 'purchase', date: '2027-04-10', partyId: sup2.id, refNo: 'I-2', lines: [{ itemId: item.id, qty: 10, rate: 2000 }] });
    const y1 = (await get('/api/reports/stock-summary?asOf=2027-03-31') as any[]).find((s) => s.id === item.id);
    expect(y1.value).toBe(10 * 1000);
    const y2 = (await get('/api/reports/stock-summary?asOf=2027-04-30') as any[]).find((s) => s.id === item.id);
    // Opening 10 @ ₹10 (last year's closing) + 10 @ ₹20 = 20 @ ₹15 = ₹300. Every purchase since 2026 gives ₹218.
    expect(y2.value).toBe(300_00);
  });
});

describe('GST documents and returns', () => {
  it('a nil-rated or exempt item cannot reach GSTR-1 without an HSN code (the HSN summary needs one for every line)', async () => {
    const paneer = await ok(api, 'POST', '/api/items', { name: 'Loose Paneer', unit_id: pcs, gst_rate: 0, taxability: 'exempt', sale_rate: 30000 });
    await v({ type: 'purchase', date: '2026-08-02', partyId: ids.sup.id, refNo: 'PAL/P1', lines: [{ itemId: paneer.id, qty: 10, rate: 25000 }] });
    const s = await post({ type: 'sales', date: '2026-08-03', partyId: ids.shop.id, lines: [{ itemId: paneer.id, qty: 2, rate: 30000 }] });
    if (s.status !== 200) return; // refused at billing, as for taxed goods: fine
    const r = await get('/api/gst/gstr1?period=2026-08');
    const rows = [...(r.json.hsn?.hsn_b2b ?? []), ...(r.json.hsn?.hsn_b2c ?? [])];
    expect(rows.filter((h: any) => !/^\d{4,8}$/.test(h.hsn_sc))).toEqual([]);
  });

  it('a sale exactly ₹1,00,000 to an unregistered buyer in another state stays in B2C Small (the limit is "more than")', async () => {
    const jh = await ok(api, 'POST', '/api/ledgers', { name: 'Ranchi Mart', group_id: g('Sundry Debtors'), state_code: '20' });
    await v({ type: 'purchase', date: '2026-09-01', partyId: ids.sup.id, refNo: 'PAL/G1', lines: [{ itemId: ids.ghee.id, qty: 400, rate: 50000 }] });
    // 95,238.10 + 5% = 1,00,000.01 → rounds to ₹1,00,000.
    await v({ type: 'sales', date: '2026-09-02', partyId: jh.id, lines: [{ itemId: ids.ghee.id, qty: 1, rate: 95_238_10 }] });
    const big = await v({ type: 'sales', date: '2026-09-03', partyId: jh.id, lines: [{ itemId: ids.ghee.id, qty: 2, rate: 60000 }, { itemId: ids.ghee.id, qty: 1, rate: 95_238_10 }] });
    const r = await get('/api/gst/gstr1?period=2026-09');
    expect((r.json.b2cl ?? []).flatMap((b: any) => b.inv.map((i: any) => i.inum))).toEqual([big.number]);
    expect(r.json.b2cs?.some((s: any) => s.pos === '20' && s.sply_ty === 'INTER')).toBe(true);
    // GSTR-3B Table 3.2 lists the inter-state supplies to unregistered persons by state.
    const b = await get('/api/gst/gstr3b?period=2026-09');
    expect(b.interStateB2C.find((x: any) => x.pos === '20')?.taxable).toBe(95_238_10 * 2 + 1_200_00);
  });

  it('the e-Way Bill file\'s invoice value adds up from its parts when the bill has a non-assessable charge (TCS)', async () => {
    await v({ type: 'purchase', date: '2026-10-01', partyId: ids.sup.id, refNo: 'PAL/G2', lines: [{ itemId: ids.ghee.id, qty: 200, rate: 50000 }] });
    const s = await v({ type: 'sales', date: '2026-10-02', partyId: ids.shop.id, lines: [{ itemId: ids.ghee.id, qty: 100, rate: 60000 }], charges: [{ ledgerId: ids.tcs.id, amount: 6_300_00 }], vehicleNo: 'OD02AB1234', distanceKm: 12 });
    const j = await ok(api, 'POST', '/api/gst/eway-json', { ids: [s.id] });
    const b = j.billLists[0];
    const parts = Math.round((b.totalValue + b.cgstValue + b.sgstValue + b.igstValue + b.cessValue + b.cessNonAdvolValue + b.otherValue) * 100);
    expect(parts).toBe(Math.round(b.totInvValue * 100));
  });

  // Waiting on a decision (final round, Dec 25): CA: refuse GST credit notes after 30 Nov of the next year (s.34(2))? Un-skip once decided; see reviews/final-dec25.
  it.skip('a credit note that reduces GST on a 2026-27 bill is refused after 30 November 2027 (s.34(2) CGST Act)', async () => {
    await v({ type: 'purchase', date: '2026-11-01', partyId: ids.sup.id, refNo: 'PAL/G3', lines: [{ itemId: ids.ghee.id, qty: 10, rate: 50000 }] });
    const s = await v({ type: 'sales', date: '2026-11-02', partyId: ids.shop.id, lines: [{ itemId: ids.ghee.id, qty: 5, rate: 60000 }] });
    const late = await post({ type: 'credit_note', date: '2027-12-05', partyId: ids.shop.id, againstRef: s.number, lines: [{ itemId: ids.ghee.id, qty: 1, rate: 60000 }] });
    // Refused, or saved without GST (a commercial credit note): either way it must not cut output tax.
    if (late.status === 200) expect(late.body.cgst + late.body.sgst + late.body.igst).toBe(0);
    else expect(late.status).toBe(400);
  });
});

describe('printed documents', () => {
  it('a bill of only exempt goods is printed as a "Bill of Supply", not a "Tax Invoice" (Rule 49)', async () => {
    const milk = await ok(api, 'POST', '/api/items', { name: 'Toned Milk 1L', unit_id: pcs, hsn: '0401', gst_rate: 0, taxability: 'exempt', sale_rate: 5600 });
    await v({ type: 'purchase', date: '2026-12-01', partyId: ids.sup.id, refNo: 'PAL/M1', lines: [{ itemId: milk.id, qty: 50, rate: 5000 }] });
    const s = await v({ type: 'sales', date: '2026-12-02', partyId: ids.shop.id, lines: [{ itemId: milk.id, qty: 10, rate: 5600 }] });
    const html = (await api.req('GET', `/api/vouchers/${s.id}/print`)).body as string;
    expect(html).toMatch(/BILL OF SUPPLY/i);
    expect(html).not.toMatch(/>\s*TAX INVOICE/);
  });
});
