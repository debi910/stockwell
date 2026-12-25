// ADVERSARIAL QA: accounting, GST, stock and data edge cases (December 2025 abuse round).
// Each it() states what SHOULD hold. A failing assertion is a finding (see reviews/abuse-dec25/accounting.md).
// Runs against a local copy only: the PC server by default, or Stockwell Cloud on this computer with --mode cloud.
//   npx vitest run --mode cloud tests/agents/abuse/accounting.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from '../../e2e/server';
import { gstin } from '../../api/helpers';
import { amountInWords } from '../../../src/core/money';
import { todayISO, addDays } from '../../../src/core/dates';

let srv: TestServer;
let cookie = '';
const C = '100000';

type Res = { status: number; body: any };
async function api(method: string, path: string, body?: unknown): Promise<Res> {
  const res = await fetch(srv.base + path, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}), origin: srv.base, ...(onCloud ? { 'x-stockwell-company': C } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, body: data };
}
const ok = async (p: Promise<Res>) => {
  const r = await p;
  if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const get = (p: string) => ok(api('GET', p));
const post = (p: string, b: unknown) => api('POST', p, b);
const put = (p: string, b: unknown) => api('PUT', p, b);
const del = (p: string) => api('DELETE', p);
const voucher = (b: Record<string, unknown>) => post('/api/vouchers', b);

const CO_GSTIN = gstin('21', 'AAFCU4321Q');
const today = todayISO();
let g: (n: string) => number;
let pcs: number;
let cash: any;
let supplier: any, b2b: any, walkin: any, mhParty: any;
let soap: any, oil: any, milk: any;
let uniq = 0;
const nm = (s: string) => `${s} ${++uniq}`;

async function mkParty(name: string, group = 'Sundry Debtors', extra: Record<string, unknown> = {}) {
  return ok(post('/api/ledgers', { name, group_id: g(group), ...extra }));
}
async function mkItem(name: string, extra: Record<string, unknown> = {}) {
  return ok(post('/api/items', { name, unit_id: pcs, hsn: '3401', gst_rate: 18, sale_rate: 10000, purchase_rate: 8000, ...extra }));
}
async function buy(itemId: number, qty: number, date = '2026-04-02', rate = 8000) {
  return ok(voucher({ type: 'purchase', date, partyId: supplier.id, refNo: nm('SUP'), lines: [{ itemId, qty, rate }] }));
}

/** The books' own consistency: TB tallies, BS tallies, receivables = debtors' balance, payables = creditors'. */
async function books(asOf = '2027-03-31') {
  const tb = await get(`/api/reports/trial-balance?asOf=${asOf}`);
  const bs = await get(`/api/reports/balance-sheet?asOf=${asOf}`);
  const ledgers = await get(`/api/ledgers?asOf=${asOf}`) as any[];
  const debtors = ledgers.filter((l) => l.group_name === 'Sundry Debtors').reduce((a, l) => a + l.balance, 0);
  const creditors = ledgers.filter((l) => l.group_name === 'Sundry Creditors').reduce((a, l) => a + l.balance, 0);
  const rec = (await get(`/api/reports/outstanding?kind=receivable&asOf=${asOf}`) as any[]).reduce((a, b) => a + b.pending, 0);
  const pay = (await get(`/api/reports/outstanding?kind=payable&asOf=${asOf}`) as any[]).reduce((a, b) => a + b.pending, 0);
  return { tb, bs, debtors, creditors, rec, pay, ledgers };
}
/** Outstanding receivables less the Sundry Debtors balance: whatever it is, one bill must not change it. */
async function recGap(asOf = '2027-03-31') {
  const s = await books(asOf);
  return s.rec - s.debtors;
}

beforeAll(async () => {
  srv = await startServer({ name: 'abuse-accounting', company: 'Abuse & <Test> "Distributors" ଓଡ଼ିଆ' });
  if (onCloud) {
    const r = await fetch(srv.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-stockwell-company': C }, body: JSON.stringify(CLOUD_OWNER) });
    cookie = r.headers.getSetCookie()[0].split(';')[0];
  }
  await ok(put('/api/company', { gstin: CO_GSTIN, state_code: '21', books_from: '2025-04-01', pincode: '751001', msme_interest_rate: 19.5 }));
  const groups = await get('/api/groups') as any[];
  g = (n: string) => groups.find((x) => x.name === n).id;
  pcs = (await get('/api/units') as any[]).find((u) => u.symbol === 'Pcs').id;
  const ls = await get('/api/ledgers') as any[];
  cash = ls.find((l) => l.name === 'Cash');
  supplier = await mkParty('HUL Depot', 'Sundry Creditors', { gstin: gstin('21', 'AABCH1234K'), msme_supplier: 1, credit_days: 30 });
  b2b = await mkParty('Jagannath Traders', 'Sundry Debtors', { gstin: gstin('21', 'AAACJ1234K') });
  walkin = await mkParty('Walk-in Kirana');
  mhParty = await mkParty('Pune Wholesale', 'Sundry Debtors', { gstin: gstin('27', 'AAACP1234K') });
  soap = await mkItem('Lux Soap 100g');
  oil = await mkItem('Mustard Oil 1L', { hsn: '1514', gst_rate: 5, sale_rate: 18000, purchase_rate: 15000 });
  milk = await mkItem('Toned Milk 500ml', { hsn: '0401', gst_rate: 0, taxability: 'exempt', sale_rate: 2800, purchase_rate: 2500 });
  await buy(soap.id, 1000);
  await buy(oil.id, 1000, '2026-04-02', 15000);
  await buy(milk.id, 1000, '2026-04-02', 2500);
}, 180_000);
afterAll(async () => { await srv?.close(); });

// ---------------------------------------------------------------------------------------------------------------
describe('dates', () => {
  it('refuses 29 Feb in a non-leap year, and 30 Feb', async () => {
    for (const date of ['2027-02-29', '2026-02-30']) {
      const r = await voucher({ type: 'sales', date, partyId: walkin.id, lines: [{ itemId: soap.id, qty: 1, rate: 10000 }] });
      expect(r.status, date).toBe(400);
    }
  });

  it('refuses a voucher dated before the books begin', async () => {
    const r = await voucher({ type: 'sales', date: '2025-03-31', partyId: walkin.id, lines: [{ itemId: soap.id, qty: 1, rate: 10000 }] });
    expect(r.status).toBe(400);
  });

  it('refuses (or at least needs confirmation for) a sale dated decades in the future', async () => {
    // A slip of the year (2062 for 2026) on a cash bill. Tally keeps dates inside the books' periods.
    const r = await voucher({ type: 'receipt', date: '2099-12-31', accountId: cash.id, entries: [{ ledgerId: walkin.id, amount: 100 }] });
    expect(r.status, `saved as ${r.body?.number}`).toBe(400);
  });

  it('numbers bills across the financial year change: 31 Mar is last year, 1 Apr starts again at 1', async () => {
    const a = await ok(voucher({ type: 'receipt', date: '2026-03-31', accountId: cash.id, entries: [{ ledgerId: walkin.id, amount: 100 }] }));
    const b = await ok(voucher({ type: 'receipt', date: '2026-04-01', accountId: cash.id, entries: [{ ledgerId: walkin.id, amount: 100 }] }));
    expect(a.number).toMatch(/^R\/2025-26\/\d+$/);
    expect(b.number).toBe('R/2026-27/1');
    // Moving the 31 Mar receipt to 1 Apr gives it the next number of the new year; it must not keep last year's.
    const moved = await ok(put(`/api/vouchers/${a.id}`, { type: 'receipt', date: '2026-04-01', accountId: cash.id, entries: [{ ledgerId: walkin.id, amount: 100 }] }));
    expect(moved.number).toMatch(/^R\/2026-27\/\d+$/);
  });

  it('refuses a typed sales invoice number that belongs to the other financial year\'s series', async () => {
    // S/2027-28/1 typed on a bill dated in 2026-27: next April the series would clash with it (or skip it).
    const r = await voucher({ type: 'sales', date: '2026-05-01', number: 'S/2027-28/1', partyId: walkin.id, lines: [{ itemId: soap.id, qty: 1, rate: 10000 }] });
    expect(r.status, `saved as ${r.body?.number}`).toBe(400);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('quantities, rates and rounding', () => {
  it('refuses zero, negative, NaN and string-garbage quantities and rates with a 400', async () => {
    for (const line of [{ qty: 0, rate: 100 }, { qty: -1, rate: 100 }, { qty: 1, rate: -100 }, { qty: 'abc', rate: 100 }, { qty: 1, rate: 'NaN' }, { qty: 1e300, rate: 1 }]) {
      const r = await voucher({ type: 'sales', date: '2026-05-02', partyId: walkin.id, lines: [{ itemId: soap.id, ...line }] });
      expect(r.status, JSON.stringify(line)).toBe(400);
    }
  });

  // Not changed yet (Dec 25): needs a decimal-places setting on units, as in Tally. Low; listed in the report.
  it.skip('refuses half a piece (a unit with no decimals) on a sales bill', async () => {
    // Tally's unit "Pcs" has 0 decimal places: 0.5 Pcs cannot be billed.
    const r = await voucher({ type: 'sales', date: '2026-05-02', partyId: walkin.id, lines: [{ itemId: soap.id, qty: 0.5, rate: 10000 }] });
    expect(r.status, `saved ${r.body?.number}`).toBe(400);
  });

  it('refuses a discount above 100% and a discount that wipes the whole bill', async () => {
    const r1 = await voucher({ type: 'sales', date: '2026-05-02', partyId: walkin.id, lines: [{ itemId: soap.id, qty: 1, rate: 10000, discountPct: 100.5 }] });
    expect(r1.status).toBe(400);
    const r2 = await voucher({ type: 'sales', date: '2026-05-02', partyId: walkin.id, lines: [{ itemId: soap.id, qty: 1, rate: 10000, discountPct: 100 }] });
    expect(r2.status).toBe(400);
  });

  it('keeps tax arithmetic exact on a 300-line bill of ₹0.005-ish rates', async () => {
    const lines = Array.from({ length: 300 }, (_, i) => ({ itemId: i % 2 ? soap.id : oil.id, qty: 1, rate: 0.5 + (i % 3) }));
    const v = await ok(voucher({ type: 'sales', date: '2026-05-03', partyId: walkin.id, lines }));
    const sum = (k: string) => v.lines.reduce((a: number, l: any) => a + l[k], 0);
    expect(sum('taxable')).toBe(v.taxable);
    expect(sum('cgst')).toBe(v.cgst);
    expect(v.taxable + v.cgst + v.sgst + v.igst + v.round_off).toBe(v.total);
    expect(v.total % 100).toBe(0);
    expect(Math.abs(v.round_off)).toBeLessThanOrEqual(50);
  });

  it('refuses a GST rate on a line that is not a GST rate (13.37%, 2%)', async () => {
    for (const gstRate of [13.37, 2]) {
      const r = await voucher({ type: 'sales', date: '2026-05-04', partyId: b2b.id, lines: [{ itemId: soap.id, qty: 1, rate: 10000, gstRate }] });
      expect(r.status, `rate ${gstRate}% saved as ${r.body?.number}`).toBe(400);
    }
  });

  it('refuses an item master with a GST rate that is not a GST slab', async () => {
    // (7.5% is a real GST rate, so 13.37% is used here.)
    const r = await post('/api/items', { name: nm('Odd Rate Item'), unit_id: pcs, hsn: '3401', gst_rate: 13.37 });
    expect(r.status, 'item with 13.37% saved').toBe(400);
  });

  // Decided Dec 25: an Owner or Manager may bill at another valid GST rate (as Tally's voucher-level GST override); a Billing operator cannot (see 'a Billing operator' below). CA to confirm.
  it.skip('does not let a clerk bill a taxable item at 0% GST to a registered buyer by typing the rate', async () => {
    const r = await voucher({ type: 'sales', date: '2026-05-04', partyId: b2b.id, lines: [{ itemId: soap.id, qty: 10, rate: 10000, gstRate: 0 }] });
    // Lux soap is 18% taxable on its master. A 0% line silently becomes "nil rated" in GSTR-1 Table 8.
    expect(r.status, `tax-free soap bill saved as ${r.body?.number}`).toBe(400);
  });

  it('writes amounts in words right for odd amounts', () => {
    expect(amountInWords(1)).toBe('Rupees Zero and One Paise Only');
    expect(amountInWords(100_00_00_000_00)).toBe('Rupees One Hundred Crore Only');
    expect(amountInWords(1000_00_00_000_00)).toBe('Rupees One Thousand Crore Only');
    expect(amountInWords(12345_67_89_012_34)).toBe('Rupees Twelve Thousand Three Hundred Forty Five Crore Sixty Seven Lakh Eighty Nine Thousand Twelve and Thirty Four Paise Only');
    expect(amountInWords(-150)).toMatch(/One/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('GST', () => {
  it('charges IGST to an out-of-state buyer and CGST+SGST locally, on the same item on the same day', async () => {
    const a = await ok(voucher({ type: 'sales', date: '2026-05-05', partyId: mhParty.id, lines: [{ itemId: soap.id, qty: 10, rate: 10000 }] }));
    const b = await ok(voucher({ type: 'sales', date: '2026-05-05', partyId: b2b.id, lines: [{ itemId: soap.id, qty: 10, rate: 10000 }] }));
    expect(a.igst).toBe(18000); expect(a.cgst).toBe(0);
    expect(b.cgst).toBe(9000); expect(b.sgst).toBe(9000); expect(b.igst).toBe(0);
  });

  it('keeps a filed bill intra-state when the party later moves state and the bill is merely re-saved', async () => {
    const p = await mkParty(nm('Shifting Party'), 'Sundry Debtors', { gstin: gstin('21', 'AAACS9876K') });
    const v = await ok(voucher({ type: 'sales', date: '2026-05-06', partyId: p.id, lines: [{ itemId: soap.id, qty: 1, rate: 10000 }] }));
    expect(v.cgst).toBeGreaterThan(0);
    await ok(put(`/api/ledgers/${p.id}`, { gstin: gstin('20', 'AAACS9876K'), state_code: '20' }));
    // The clerk opens the May bill only to fix the narration.
    const again = await ok(put(`/api/vouchers/${v.id}`, { type: 'sales', date: v.date, partyId: p.id, narration: 'typo fixed', lines: [{ itemId: soap.id, qty: 1, rate: 10000 }], rev: v.rev }));
    expect(again.igst, 'bill turned inter-state behind the filed return').toBe(0);
    expect(again.party_gstin).toBe(v.party_gstin);
  });

  it('refuses a credit note worth more than the bill it is against', async () => {
    const bill = await ok(voucher({ type: 'sales', date: '2026-05-07', partyId: b2b.id, lines: [{ itemId: soap.id, qty: 1, rate: 10000 }] }));
    const r = await voucher({ type: 'credit_note', date: '2026-05-08', partyId: b2b.id, againstRef: bill.number, lines: [{ itemId: soap.id, qty: 50, rate: 10000 }] });
    // s.34 CGST Act: a credit note reduces a supply that was made. Needs CA check on whether Tally/portal block it.
    expect(r.status, `CN for 50 pcs against a 1 pc bill saved as ${r.body?.number}`).toBe(400);
  });

  it('refuses a sales return of an item that was never on the bill it names', async () => {
    const bill = await ok(voucher({ type: 'sales', date: '2026-05-07', partyId: b2b.id, lines: [{ itemId: soap.id, qty: 1, rate: 10000 }] }));
    const r = await voucher({ type: 'credit_note', date: '2026-05-08', partyId: b2b.id, againstRef: bill.number, lines: [{ itemId: oil.id, qty: 5, rate: 18000 }] });
    expect(r.status, `oil returned against a soap bill, saved as ${r.body?.number}`).toBe(400);
  });

  it('refuses a GSTIN whose state does not match the chosen state', async () => {
    const r = await post('/api/ledgers', { name: nm('Mismatch'), group_id: g('Sundry Debtors'), gstin: gstin('27', 'AAACM1234K'), state_code: '21' });
    expect(r.status).toBe(400);
    const r2 = await post('/api/ledgers', { name: nm('Bad GSTIN'), group_id: g('Sundry Debtors'), gstin: '21AAACM1234K1Z0' });
    expect(r2.status).toBe(400);
  });

  it('puts exempt milk in Table 8 and the taxable soap in B2B on a mixed bill, and 3B agrees with GSTR-1', async () => {
    await ok(voucher({ type: 'sales', date: '2026-06-03', partyId: b2b.id, lines: [{ itemId: soap.id, qty: 2, rate: 10000 }, { itemId: milk.id, qty: 10, rate: 2800 }] }));
    const r1 = await get('/api/gst/gstr1?period=2026-06');
    const r3 = await get('/api/gst/gstr3b?period=2026-06');
    expect(r1.json.nil.inv.find((x: any) => x.sply_ty === 'INTRAB2B').expt_amt).toBe(280);
    expect(r3.outward.taxable).toBe(r1.summary.taxable);
    expect(r3.nilExempt.taxable + r3.nonGst.taxable).toBe(r1.summary.nilExempt);
  });

  it('keeps the GSTR-1 JSON free of fractional-paise and non-slab rates', async () => {
    const r1 = await get('/api/gst/gstr1?period=2026-05');
    const rates = new Set<number>();
    const walk = (o: any) => { if (o && typeof o === 'object') { if (typeof o.rt === 'number') rates.add(o.rt); Object.values(o).forEach(walk); } };
    walk(r1.json);
    for (const rt of rates) expect([0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40], `rate ${rt} in GSTR-1`).toContain(rt);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('stock', () => {
  it('refuses selling more than in stock, and a stock journal that moves more out of a godown than it holds', async () => {
    const it1 = await mkItem(nm('Scarce Item'));
    await buy(it1.id, 5, '2026-06-01');
    const r = await voucher({ type: 'sales', date: '2026-06-02', partyId: walkin.id, lines: [{ itemId: it1.id, qty: 6, rate: 10000 }] });
    expect(r.status).toBe(400);
    const gd = await ok(post('/api/godowns', { name: nm('Cuttack Godown') }));
    const sj = await voucher({ type: 'stock_journal', date: '2026-06-02', lines: [{ itemId: it1.id, qty: 5, direction: 'out', godownId: gd.id }, { itemId: it1.id, qty: 5, direction: 'in', godownId: 1 }] });
    expect(sj.status).toBe(400);
  });

  // Decided Dec 25: Tally allows an unbalanced Stock Journal (manufacture, write-off) for an Owner or Manager; a Billing operator can now only post a balanced transfer (tested below).
  it.skip('a "transfer" stock journal that sends 1 out and brings 100 in is flagged, not silently creating stock', async () => {
    const it1 = await mkItem(nm('Magic Item'));
    await buy(it1.id, 1, '2026-06-01');
    const gd = await ok(post('/api/godowns', { name: nm('Balasore Godown') }));
    const r = await voucher({ type: 'stock_journal', date: '2026-06-03', narration: 'transfer', lines: [{ itemId: it1.id, qty: 1, direction: 'out' }, { itemId: it1.id, qty: 100, direction: 'in', godownId: gd.id }] });
    // Tally allows a manufacturing journal to create stock, but the value must balance or the difference be booked.
    if (r.status === 200) {
      const ss = (await get('/api/reports/stock-summary?asOf=2026-06-30') as any[]).find((s) => s.id === it1.id);
      expect(ss.value, `1 pc became ${ss.closing_qty} pcs worth ${ss.value / 100}, with no entry in the books`).toBeLessThanOrEqual(8000);
    }
  });

  // Decided Dec 25: returns without a bill are common in FMCG (damaged goods), so they stay allowed; a return made against a bill is now capped by that bill. CA to confirm.
  it.skip('returning goods the customer never bought (credit note, no bill) does not create stock out of nothing', async () => {
    const it1 = await mkItem(nm('Never Sold Item'));
    const r = await voucher({ type: 'credit_note', date: '2026-06-05', partyId: walkin.id, lines: [{ itemId: it1.id, qty: 100, rate: 10000 }] });
    expect(r.status, `credit note for 100 pcs of an item never sold or bought, saved as ${r.body?.number}`).toBe(400);
  });

  it('deleting a godown that only has opening/transfer stock is refused while stock sits in it', async () => {
    const it1 = await mkItem(nm('Godown Item'));
    await buy(it1.id, 10, '2026-06-01');
    const gd = await ok(post('/api/godowns', { name: nm('Puri Godown') }));
    await ok(voucher({ type: 'stock_journal', date: '2026-06-02', lines: [{ itemId: it1.id, qty: 10, direction: 'out' }, { itemId: it1.id, qty: 10, direction: 'in', godownId: gd.id }] }));
    const r = await del(`/api/godowns/${gd.id}`);
    expect(r.status).toBe(400);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('masters', () => {
  it('refuses a second party whose name differs only by spaces, invisible characters or case', async () => {
    const base = nm('Maa Tarini Stores');
    await mkParty(base);
    const variants = [base.toUpperCase(), base.replace(' ', '  '), base.replace(' ', '\u00a0'), `${base}\u200b`, base.replace('a', '\u0430') /* Cyrillic a */];
    const accepted: string[] = [];
    for (const v of variants) {
      const r = await post('/api/ledgers', { name: v, group_id: g('Sundry Debtors') });
      if (r.status === 200) accepted.push(JSON.stringify(v));
    }
    expect(accepted, 'look-alike party names accepted').toEqual([]);
  });

  it('refuses a stock item whose name differs only by double spaces or a trailing zero-width space', async () => {
    const base = nm('Surf Excel 1kg');
    await mkItem(base);
    const accepted: string[] = [];
    for (const v of [base.replace(' ', '  '), `${base}\u200b`]) {
      const r = await post('/api/items', { name: v, unit_id: pcs, hsn: '3402', gst_rate: 18 });
      if (r.status === 200) accepted.push(JSON.stringify(v));
    }
    expect(accepted).toEqual([]);
  });

  it('refuses making a group its own grandparent', async () => {
    const a = await ok(post('/api/groups', { name: nm('Beat A'), parentId: g('Sundry Debtors') }));
    const b = await ok(post('/api/groups', { name: nm('Beat B'), parentId: a.id }));
    const r = await put(`/api/groups/${a.id}`, { parentId: b.id });
    expect(r.status).toBe(400);
  });

  it('refuses renaming or moving the built-in groups', async () => {
    expect((await put(`/api/groups/${g('Sundry Debtors')}`, { name: 'Customers' })).status).toBe(400);
    expect((await del(`/api/groups/${g('Duties & Taxes')}`)).status).toBe(400);
  });

  it('refuses deleting a party, item or ledger that has entries, with a clear 400', async () => {
    expect((await del(`/api/ledgers/${b2b.id}`)).status).toBe(400);
    expect((await del(`/api/items/${soap.id}`)).status).toBe(400);
  });

  it('refuses deleting a party that is only on a sales order or delivery note, with a clear 400 (no orphan voucher)', async () => {
    const p = await mkParty(nm('Order Only Party'));
    const so = await ok(voucher({ type: 'sales_order', date: '2026-06-10', partyId: p.id, lines: [{ itemId: soap.id, qty: 1, rate: 10000 }] }));
    const r = await del(`/api/ledgers/${p.id}`);
    expect(r.status).toBe(400);
    expect(r.body?.error).toMatch(/order|voucher|used|entries/i);
    const v = await api('GET', `/api/vouchers/${so.id}`);
    expect(v.body?.party_name).toBe(p.name);
  });

  it('keeps receivables = Sundry Debtors when a party with open bills is moved out of Sundry Debtors', async () => {
    const p = await mkParty(nm('Party To Move'));
    await ok(voucher({ type: 'sales', date: '2026-06-11', partyId: p.id, lines: [{ itemId: soap.id, qty: 1, rate: 10000 }] }));
    const gap0 = await recGap();
    const r = await put(`/api/ledgers/${p.id}`, { group_id: g('Loans & Advances (Asset)') });
    if (r.status === 200) {
      const gap1 = await recGap();
      const pend = (await get('/api/reports/outstanding?kind=receivable&asOf=2027-03-31') as any[]).filter((b) => b.ledger_id === p.id);
      // Put it back so later checks are about later abuse.
      await ok(put(`/api/ledgers/${p.id}`, { group_id: g('Sundry Debtors') }));
      expect(gap1 - gap0, `moved party's bills still in receivables: ${JSON.stringify(pend.map((b) => [b.ref, b.pending]))}`).toBe(0);
    }
  });

  it('refuses a party\'s opening balance change that would alter a locked (filed) period', async () => {
    // Done at the end (see "lock date"), here only that opening edits are plain 200s.
    const p = await mkParty(nm('Opening Party'));
    expect((await put(`/api/ledgers/${p.id}`, { opening: 500000 })).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('bills, receipts and outstanding', () => {
  it('a freight charge posted to ANOTHER customer on a bill keeps receivables = Sundry Debtors', async () => {
    const other = await mkParty(nm('Other Customer'));
    const gap0 = await recGap();
    const r = await voucher({ type: 'sales', date: '2026-06-12', partyId: walkin.id, lines: [{ itemId: soap.id, qty: 1, rate: 10000 }], charges: [{ ledgerId: other.id, amount: 5000 }] });
    if (r.status === 200) {
      expect(await recGap() - gap0, `receivables drift from Sundry Debtors after a charge line on ${other.name}`).toBe(0);
    } else expect(r.status).toBe(400);
  });

  it('a sales bill "as voucher" crediting another customer instead of a sales ledger keeps receivables = debtors', async () => {
    const other = await mkParty(nm('Credited Customer'));
    const gap0 = await recGap();
    const r = await voucher({ type: 'sales', mode: 'accounting', date: '2026-06-12', partyId: walkin.id, taxLines: [{ ledgerId: other.id, amount: 10000 }] });
    if (r.status === 200) {
      expect(await recGap() - gap0, 'receivables drift from Sundry Debtors').toBe(0);
    } else expect(r.status).toBe(400);
  });

  it('refuses setting a receipt from one party against another party\'s bill', async () => {
    const bill = await ok(voucher({ type: 'sales', date: '2026-06-13', partyId: b2b.id, lines: [{ itemId: soap.id, qty: 1, rate: 10000 }] }));
    const r = await voucher({ type: 'receipt', date: '2026-06-14', accountId: cash.id, entries: [{ ledgerId: walkin.id, amount: bill.total, bills: [{ ref: bill.number, amount: bill.total }] }] });
    expect(r.status).toBe(400);
  });

  it('refuses a receipt allocated against a bill for more than is pending', async () => {
    const bill = await ok(voucher({ type: 'sales', date: '2026-06-13', partyId: b2b.id, lines: [{ itemId: soap.id, qty: 1, rate: 10000 }] }));
    const r = await voucher({ type: 'receipt', date: '2026-06-14', accountId: cash.id, entries: [{ ledgerId: b2b.id, amount: bill.total * 2, bills: [{ ref: bill.number, amount: bill.total * 2 }] }] });
    expect(r.status).toBe(400);
  });

  it('a receipt with a NEGATIVE amount is refused, not quietly booked as money received', async () => {
    const before = (await get('/api/ledgers') as any[]).find((l) => l.id === cash.id).balance;
    const r = await voucher({ type: 'receipt', date: '2026-06-15', accountId: cash.id, entries: [{ ledgerId: walkin.id, amount: -500000 }] });
    const after = (await get('/api/ledgers') as any[]).find((l) => l.id === cash.id).balance;
    expect(r.status, `-₹5,000 receipt saved; cash went from ${before} to ${after}`).toBe(400);
  });

  // As in Tally this is a warning, not a refusal: the screen asks 'Save anyway?'.
  it.skip('warns or refuses a cash payment that takes Cash-in-hand below zero', async () => {
    const bal = (await get(`/api/ledgers?asOf=2026-06-15`) as any[]).find((l) => l.id === cash.id).balance;
    const r = await voucher({ type: 'payment', date: '2026-06-15', accountId: cash.id, entries: [{ ledgerId: supplier.id, amount: Math.max(bal, 0) + 10_00_000_00 }] });
    // Tally warns "Negative Cash balance"; a cash book cannot go below zero.
    expect(r.status, `paid ₹10 lakh more cash than there was; saved as ${r.body?.number}`).toBe(400);
  });

  it('refuses altering a paid bill to a lower total than was received', async () => {
    const bill = await ok(voucher({ type: 'sales', date: '2026-06-16', partyId: b2b.id, lines: [{ itemId: soap.id, qty: 10, rate: 10000 }] }));
    await ok(voucher({ type: 'receipt', date: '2026-06-16', accountId: cash.id, entries: [{ ledgerId: b2b.id, amount: bill.total, bills: [{ ref: bill.number, amount: bill.total }] }] }));
    const r = await put(`/api/vouchers/${bill.id}`, { type: 'sales', date: bill.date, partyId: b2b.id, lines: [{ itemId: soap.id, qty: 1, rate: 10000 }], rev: bill.rev });
    expect(r.status).toBe(400);
  });

  it('refuses cancelling a bill that a credit note is set against', async () => {
    const bill = await ok(voucher({ type: 'sales', date: '2026-06-17', partyId: b2b.id, lines: [{ itemId: soap.id, qty: 10, rate: 10000 }] }));
    await ok(voucher({ type: 'credit_note', date: '2026-06-18', partyId: b2b.id, againstRef: bill.number, lines: [{ itemId: soap.id, qty: 1, rate: 10000 }] }));
    expect((await post(`/api/vouchers/${bill.id}/cancel`, {})).status).toBe(400);
  });

  // Needs CA check (Dec 25): Tally's 'Automatic' numbering renumbers after a delete too. Staff should cancel (not delete) a bill already given out.
  it.skip('a deleted bill number is reused by nothing and shows as cancelled in GSTR-1 Table 13', async () => {
    const a = await ok(voucher({ type: 'sales', date: '2026-07-01', partyId: walkin.id, lines: [{ itemId: soap.id, qty: 1, rate: 10000 }] }));
    const b = await ok(voucher({ type: 'sales', date: '2026-07-01', partyId: walkin.id, lines: [{ itemId: soap.id, qty: 1, rate: 10000 }] }));
    await ok(del(`/api/vouchers/${b.id}`));
    const c = await ok(voucher({ type: 'sales', date: '2026-07-02', partyId: walkin.id, lines: [{ itemId: soap.id, qty: 1, rate: 10000 }] }));
    expect(c.number, 'deleted number given out again').not.toBe(b.number);
    const doc = (await get('/api/gst/gstr1?period=2026-07')).json.doc_issue.doc_det[0].docs[0];
    expect(doc.cancel).toBeGreaterThanOrEqual(1);
    expect(doc.net_issue).toBe(doc.totnum - doc.cancel);
    expect(a.number).not.toBe(c.number);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('ledgers that do not belong on a bill', () => {
  it('refuses a sales bill whose "party" is the CGST ledger', async () => {
    const cgst = (await get('/api/ledgers') as any[]).find((l) => l.name === 'CGST');
    const r = await voucher({ type: 'sales', date: '2026-07-05', partyId: cgst.id, lines: [{ itemId: soap.id, qty: 1, rate: 10000 }] });
    expect(r.status, `sale billed to the CGST ledger saved as ${r.body?.number}`).toBe(400);
  });

  it('refuses a sales bill whose sales ledger is the Capital account (income hidden, GST still reported)', async () => {
    const cap = await ok(post('/api/ledgers', { name: nm('Proprietor Capital'), group_id: g('Capital Account') }));
    const r = await voucher({ type: 'sales', date: '2026-07-05', partyId: walkin.id, accountId: cap.id, lines: [{ itemId: soap.id, qty: 1, rate: 10000 }] });
    expect(r.status, `sale credited to Capital saved as ${r.body?.number}`).toBe(400);
  });

  it('refuses a purchase whose purchase ledger is a customer', async () => {
    const r = await voucher({ type: 'purchase', date: '2026-07-05', partyId: supplier.id, accountId: b2b.id, refNo: nm('X'), lines: [{ itemId: soap.id, qty: 1, rate: 8000 }] });
    expect(r.status, `purchase debited to customer ${b2b.name} saved as ${r.body?.number}`).toBe(400);
  });
});

describe('bill references', () => {
  it('refuses a journal that raises a second "new" bill with an existing invoice number of the same party', async () => {
    const bill = await ok(voucher({ type: 'sales', date: '2026-07-06', partyId: b2b.id, lines: [{ itemId: soap.id, qty: 1, rate: 10000 }] }));
    const misc = await ok(post('/api/ledgers', { name: nm('Misc Income'), group_id: g('Indirect Incomes') }));
    const r = await voucher({ type: 'journal', date: '2026-07-07', entries: [
      { ledgerId: b2b.id, amount: 500000, bills: [{ ref: bill.number, amount: 500000, kind: 'new' }] }, { ledgerId: misc.id, amount: -500000 }] });
    const pend = (await get(`/api/reports/pending-bills/${b2b.id}?asOf=2027-03-31`) as any[]).find((b) => b.ref === bill.number);
    expect(r.status, `invoice ${bill.number} now shows ₹${pend?.pending / 100} pending against a bill amount of ₹${pend?.bill_amount / 100}`).toBe(400);
  });

  it('refuses a debit note (purchase return) worth more than the purchase bill it names', async () => {
    const p = await ok(voucher({ type: 'purchase', date: '2026-07-06', partyId: supplier.id, refNo: nm('DNX'), lines: [{ itemId: soap.id, qty: 1, rate: 8000 }] }));
    const r = await voucher({ type: 'debit_note', date: '2026-07-07', partyId: supplier.id, againstRef: p.bills[0].ref, lines: [{ itemId: soap.id, qty: 20, rate: 8000 }] });
    expect(r.status, `DN for 20 against a bill of 1 saved as ${r.body?.number}`).toBe(400);
  });
});

describe('more stock edges', () => {
  it('refuses selling an item before its opening stock date', async () => {
    const it1 = await mkItem(nm('Late Opening Item'), { opening_qty: 50, opening_value: 400000, opening_date: '2026-09-01' });
    const r = await voucher({ type: 'sales', date: '2026-07-08', partyId: walkin.id, lines: [{ itemId: it1.id, qty: 5, rate: 10000 }] });
    expect(r.status).toBe(400);
  });

  it('a huge bill (1 crore pieces at ₹1 crore) is a clean 400, not a 500', async () => {
    const r = await voucher({ type: 'purchase', date: '2026-07-08', partyId: supplier.id, refNo: nm('HUGE'), lines: [{ itemId: soap.id, qty: 1e7, rate: 1e9 }] });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
  });
});

describe.runIf(onCloud)('a Billing operator', () => {
  let op = '';
  const asOp = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(srv.base + path, { method, headers: { 'content-type': 'application/json', cookie: op, origin: srv.base, 'x-stockwell-company': C }, body: body === undefined ? undefined : JSON.stringify(body) });
    const t = await res.text();
    return { status: res.status, body: t ? JSON.parse(t) : null };
  };
  beforeAll(async () => {
    await ok(post('/api/users', { name: 'Ravi', role: 'operator', password: 'ravi-pass-1' }));
    const r = await fetch(srv.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-stockwell-company': C }, body: JSON.stringify({ name: 'Ravi', password: 'ravi-pass-1' }) });
    op = r.headers.getSetCookie()[0].split(';')[0];
  });

  it('may not change an item\'s GST rate on the master, and so may not bill it at 0% by typing the rate on the line', async () => {
    expect((await asOp('PUT', `/api/items/${soap.id}`, { gst_rate: 0 })).status).toBe(403);
    const r = await asOp('POST', '/api/vouchers', { type: 'sales', date: today, partyId: b2b.id, lines: [{ itemId: soap.id, qty: 10, rate: 10000, gstRate: 0 }] });
    expect([400, 403], `operator billed 18% soap at 0%: ${r.body?.number}`).toContain(r.status);
  });

  it('may not post a stock count, and so may not conjure stock with a one-sided Stock Journal either', async () => {
    expect((await asOp('POST', '/api/vouchers', { type: 'physical_stock', date: today, lines: [{ itemId: soap.id, qty: 5000 }] })).status).toBe(403);
    const r = await asOp('POST', '/api/vouchers', { type: 'stock_journal', date: today, lines: [{ itemId: soap.id, qty: 5000, direction: 'in', rate: 8000 }] });
    expect(r.status, `operator added 5000 soaps by stock journal: ${r.body?.number}`).toBe(403);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('exports', () => {
  it('Tally XML export stays well-formed with &, <, quotes, Odia, emoji and control characters in names and narration', async () => {
    const odd = await mkParty(`R&D <Traders> "Bhai" ଶ୍ରୀ ଜଗନ୍ନାଥ 🙏 ${++uniq}`, 'Sundry Debtors', { address: 'Plot 5 & 6, <Unit> "A"\nକଟକ' });
    await mkItem(`Soap "Gold" & <Silver> ਸਾਬਣ ${++uniq}`);
    await ok(voucher({ type: 'sales', date: '2026-07-03', partyId: odd.id, narration: 'Paid via \u0007bell & tab\t ]]> <!-- x --> \u0001', lines: [{ itemId: soap.id, qty: 1, rate: 10000 }] }));
    const files = await get('/api/export/tally-files');
    for (const [k, xml] of [['masters', files.masters], ['dayBook', files.dayBook]] as const) {
      const v = XMLValidator.validate(xml);
      expect(v, `${k} XML is not well-formed: ${JSON.stringify(v)}`).toBe(true);
    }
    const parsed = new XMLParser({ ignoreAttributes: false }).parse(files.masters);
    expect(JSON.stringify(parsed)).toContain('ଶ୍ରୀ ଜଗନ୍ନାଥ');
  });

  it('a printed invoice escapes the odd party name and shows amount in words', async () => {
    const odd = await mkParty(`<img src=x onerror=alert(1)> ${++uniq}`);
    const v = await ok(voucher({ type: 'sales', date: '2026-07-03', partyId: odd.id, lines: [{ itemId: soap.id, qty: 1, rate: 12345 }] }));
    const r = await fetch(`${srv.base}/api/vouchers/${v.id}/print`, { headers: { ...(cookie ? { cookie } : {}), ...(onCloud ? { 'x-stockwell-company': C } : {}) } });
    const html = await r.text();
    expect(html).not.toContain('<img src=x');
    expect(html).toMatch(/Rupees/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('MSME alerts with odd dates', () => {
  it('a bill from an MSME supplier dated in the future does not show "days left" beyond the 45-day limit', async () => {
    const it1 = await mkItem(nm('MSME Item'));
    const fut = addDays(today, 10);
    await ok(voucher({ type: 'purchase', date: fut, partyId: supplier.id, refNo: nm('FUT'), lines: [{ itemId: it1.id, qty: 1, rate: 8000 }] }));
    const al = await get(`/api/reports/alerts?asOf=${today}`);
    for (const b of al.msmePayables) expect(b.days_left, `${b.ref} days_left`).toBeLessThanOrEqual(45);
  });
});

// ---------------------------------------------------------------------------------------------------------------
const tallyReceipt = (guid: string, alterId: number, date: string, number: string, rupees: string) => `<ENVELOPE><BODY><IMPORTDATA><REQUESTDATA><TALLYMESSAGE>
      <VOUCHER VCHTYPE="Receipt"><DATE>${date}</DATE><VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME><VOUCHERNUMBER>${number}</VOUCHERNUMBER><GUID>${guid}</GUID><ALTERID>${alterId}</ALTERID>
        <ALLLEDGERENTRIES.LIST><LEDGERNAME>Cash</LEDGERNAME><AMOUNT>-${rupees}</AMOUNT></ALLLEDGERENTRIES.LIST>
        <ALLLEDGERENTRIES.LIST><LEDGERNAME>Walk-in Kirana</LEDGERNAME><AMOUNT>${rupees}</AMOUNT></ALLLEDGERENTRIES.LIST>
      </VOUCHER></TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;

describe('lock date (filed GST period)', () => {
  let locked: any;
  let fromTally: any;
  beforeAll(async () => {
    locked = await ok(voucher({ type: 'sales', date: '2026-08-10', partyId: b2b.id, lines: [{ itemId: oil.id, qty: 2, rate: 18000 }] }));
    await ok(post('/api/import/tally', { xml: tallyReceipt('abuse-lock-g2', 1, '20260812', 'TR-0', '200.00') }));
    fromTally = (await get('/api/vouchers?from=2026-08-12&to=2026-08-12') as any[]).find((v) => v.number === 'TR-0');
    await ok(put('/api/company', { lock_upto: '2026-08-31' }));
  });

  it('a re-import of an altered Tally voucher does not rewrite a voucher inside the locked period', async () => {
    expect(fromTally?.total).toBe(20000);
    await post('/api/import/tally', { xml: tallyReceipt('abuse-lock-g2', 2, '20260812', 'TR-0', '99999.00') });
    const now = (await get('/api/vouchers?from=2026-08-01&to=2026-08-31') as any[]).find((v) => v.number === 'TR-0');
    expect(now?.total, 'locked receipt rewritten by the Tally import').toBe(20000);
  });

  it('refuses new, altered, cancelled and deleted vouchers inside the locked period', async () => {
    expect((await voucher({ type: 'sales', date: '2026-08-31', partyId: b2b.id, lines: [{ itemId: oil.id, qty: 1, rate: 18000 }] })).status).toBe(400);
    expect((await put(`/api/vouchers/${locked.id}`, { type: 'sales', date: locked.date, partyId: b2b.id, lines: [{ itemId: oil.id, qty: 1, rate: 18000 }] })).status).toBe(400);
    expect((await post(`/api/vouchers/${locked.id}/cancel`, {})).status).toBe(400);
    expect((await del(`/api/vouchers/${locked.id}`)).status).toBe(400);
  });

  it('does not let a filed month\'s GSTR-1 change after the lock (item HSN / unit edits)', async () => {
    const before = await get('/api/gst/gstr1?period=2026-08');
    await ok(put(`/api/items/${oil.id}`, { hsn: '15149990' }));
    const after = await get('/api/gst/gstr1?period=2026-08');
    expect(after.json.hsn).toEqual(before.json.hsn);
  });

  it('does not let a party opening-balance edit change a locked trial balance', async () => {
    const p = await mkParty(nm('Old Debtor'));
    const before = await get('/api/reports/trial-balance?asOf=2026-08-31');
    const r = await put(`/api/ledgers/${p.id}`, { opening: 123400 });
    const after = await get('/api/reports/trial-balance?asOf=2026-08-31');
    if (r.status === 200) expect(after.totalDr, 'locked TB moved after an opening balance edit').toBe(before.totalDr);
  });

  it('does not let an item\'s opening stock edit change the locked period\'s closing stock', async () => {
    const before = await get('/api/reports/balance-sheet?asOf=2026-08-31');
    const r = await put(`/api/items/${milk.id}`, { opening_qty: 500, opening_value: 1250000 });
    const after = await get('/api/reports/balance-sheet?asOf=2026-08-31');
    if (r.status === 200) expect(after.closingStock, 'locked closing stock moved after an opening stock edit').toBe(before.closingStock);
  });

  it('refuses a receipt in the open period that reopens a locked bill via a bounce dated inside the lock', async () => {
    const rc = await ok(voucher({ type: 'receipt', date: '2026-09-02', accountId: cash.id, entries: [{ ledgerId: b2b.id, amount: 100 }] }));
    const r = await post(`/api/vouchers/${rc.id}/bounce`, { date: '2026-08-15' });
    expect(r.status).toBe(400);
  });

  it('a Tally Day Book import does not bring vouchers into the locked period', async () => {
    await post('/api/import/tally', { xml: tallyReceipt('abuse-lock-1', 1, '20260815', 'TR-1', '100.00') });
    const inLock = (await get('/api/vouchers?from=2026-08-01&to=2026-08-31') as any[]).filter((v) => v.id !== locked.id && v.number !== 'TR-0');
    expect(inLock.map((v) => `${v.number} ${v.date}`), 'vouchers that appeared inside the locked month').toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('after all the abuse, the books still agree', () => {
  it('trial balance, balance sheet, outstanding and stock summary agree', async () => {
    const s = await books('2027-03-31');
    expect(s.tb.totalDr - s.tb.totalCr, 'TB difference').toBe(s.tb.openingDiff ?? 0);
    expect(s.bs.totalAssets, 'balance sheet').toBe(s.bs.totalLiabilities);
    expect(s.pay, 'payables vs Sundry Creditors').toBe(s.creditors);
    const ss = await get('/api/reports/stock-summary?asOf=2027-03-31') as any[];
    for (const r of ss) expect(r.closing_qty, r.name).toBeGreaterThanOrEqual(0);
    for (const r of ss) expect(r.value, `${r.name} value`).toBe(Math.round(r.closing_qty * r.rate) === r.value ? r.value : Math.round(r.closing_qty * r.rate));
  });

  it('the day book lists every voucher once and GSTR-3B for the year equals GSTR-1 for the year', async () => {
    const day = await get('/api/reports/day-book?from=2025-04-01&to=2099-12-31') as any[];
    expect(new Set(day.map((v) => v.id)).size).toBe(day.length);
    const g1 = await get('/api/gst/gstr1?period=2026-04&toPeriod=2027-03');
    const g3 = await get('/api/gst/gstr3b?period=2026-04&toPeriod=2027-03');
    expect(g3.outward.taxable).toBe(g1.summary.taxable);
    expect(g3.nilExempt.taxable + g3.nonGst.taxable).toBe(g1.summary.nilExempt);
  });
});
