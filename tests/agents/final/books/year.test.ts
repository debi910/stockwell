// FINAL QA (books): a full real-life financial year, checked by independent tools.
// Builds 1 Apr 2026 – 15 Apr 2027 for a fictional Bhubaneswar FMCG distributor through Stockwell's API, then:
//  - recomputes every ledger, the trial balance, P&L and balance sheet with beancount (an independent double-entry
//    tool) from Stockwell's own Day Book export (Tally XML), and compares to the paisa;
//  - values the stock independently (weighted average from the export) and compares item by item;
//  - checks GSTR-1 against GSTN offline-tool rules (spec from github.com/onyb/gst, Returns Offline Tool V3.2.4) and
//    by hand from the bills; GSTR-3B against the books; the e-Way Bill bulk file; the printed bill (Rule 46);
//  - closes the year and checks 2027-28 opens right; MSME, ageing and the analysis reports.
// Each it() says what SHOULD hold, so a red test is a finding (see reviews/final-dec25/books.md).
//   npx vitest run tests/agents/final/books/year.test.ts                 (PC server)
//   npx vitest run --mode durable tests/agents/final/books/year.test.ts  (Cloudflare driver)
//   BOOKS_SCALE=small npx vitest run --mode cloud tests/agents/final/books/year.test.ts   (Stockwell Cloud, wrangler)
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import QRCode from 'qrcode';
import { XMLParser } from 'fast-xml-parser';
import { type Api, open, ok, OUT, TOOLS, addDays, daysBetween, monthEnd, rupees, roundHalfUp } from './lib';
import { masters, runYear, type World } from './year';

// beancount 3.2.3 + beanquery 0.2.0: a venv in /tmp/tools/books, or BEANCOUNT_PYTHON (CI installs them with pip).
const BEANCOUNT_PYTHON = process.env.BEANCOUNT_PYTHON ?? (fs.existsSync(path.join(TOOLS, 'venv/bin/python')) ? path.join(TOOLS, 'venv/bin/python') : 'python3');
import { totalsDiffer } from '../../../../src/server/totals';

// Stockwell Cloud (wrangler) runs the small year unless BOOKS_SCALE=full: a full year there outlasts the suite's time limits.
const SMALL = process.env.BOOKS_SCALE === 'small' || (process.env.STOCKWELL_E2E_TARGET === 'cloud' && process.env.BOOKS_SCALE !== 'full');
const PER_DAY: [number, number] = SMALL ? [4, 7] : [14, 22];
const MONTHS = ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03'];
const FY_END = '2027-03-31';
let api: Api;
let w: World;
let ledgers: any[];
let byName: Map<string, any>;
let xmlVouchers: any[];
const get = (url: string) => ok(api, 'GET', url);

beforeAll(async () => {
  api = await open(`year-${SMALL ? 'small' : 'full'}`);
  w = await masters(api);
  const t = Date.now();
  await runYear(api, w, { to: '2027-04-15', billsPerDay: PER_DAY, log: (s) => { if (process.env.BOOKS_LOG) console.log(s); } });
  console.log(`[books] ${api.mode}: year built in ${Math.round((Date.now() - t) / 1000)} s`, JSON.stringify(w.counts));
  ledgers = await get(`/api/ledgers?asOf=${FY_END}`);
  byName = new Map(ledgers.map((l) => [l.name, l]));
  const exp = await get('/api/export/tally-files');
  fs.writeFileSync(path.join(OUT, `daybook-${api.mode}.xml`), exp.dayBook);
  const parsed = new XMLParser({ ignoreAttributes: false, parseTagValue: false, isArray: (n) => n.endsWith('.LIST') || n === 'TALLYMESSAGE' }).parse(exp.dayBook);
  xmlVouchers = parsed.ENVELOPE.BODY.IMPORTDATA.REQUESTDATA.TALLYMESSAGE.map((m: any) => m.VOUCHER);
}, 3_600_000);

afterAll(async () => { await api?.close(); });

/** Ledger entries of one exported voucher, in paise (+Dr), with the sales/purchase ledger shares inside the items. */
function xmlEntries(v: any): { name: string; paise: number }[] {
  const out: { name: string; paise: number }[] = [];
  const amt = (a: string) => -Math.round(Number(a) * 100);
  for (const k of ['LEDGERENTRIES.LIST', 'ALLLEDGERENTRIES.LIST']) for (const e of v[k] ?? []) out.push({ name: e.LEDGERNAME, paise: amt(e.AMOUNT) });
  for (const k of ['ALLINVENTORYENTRIES.LIST', 'INVENTORYENTRIESIN.LIST', 'INVENTORYENTRIESOUT.LIST']) {
    for (const i of v[k] ?? []) for (const a of i['ACCOUNTINGALLOCATIONS.LIST'] ?? []) out.push({ name: a.LEDGERNAME, paise: amt(a.AMOUNT) });
  }
  return out;
}
const counted = (v: any) => v.ISCANCELLED !== 'Yes' && v.ISOPTIONAL !== 'Yes';
const isoOf = (d: string) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;

describe('the year as entered', () => {
  it('took every voucher a real clerk would enter (only out-of-stock lines were refused)', () => {
    expect(w.refused).toEqual([]);
    expect(w.counts.sales).toBeGreaterThan(SMALL ? 900 : 3500);
    expect(w.counts.receipt).toBeGreaterThan(SMALL ? 500 : 2000);
  });

  it('exports every voucher in the Day Book once, and each exported voucher has Dr = Cr', () => {
    const vouchers = xmlVouchers.filter(counted);
    const bad = vouchers.map((v) => ({ n: v.VOUCHERNUMBER, s: xmlEntries(v).reduce((a, e) => a + e.paise, 0) })).filter((x) => x.s !== 0);
    expect(bad.slice(0, 5)).toEqual([]);
    const nums = xmlVouchers.map((v) => `${v.VOUCHERTYPENAME}|${v.VOUCHERNUMBER}`);
    expect(new Set(nums).size).toBe(nums.length);
  });

  it('keeps the running totals equal to the vouchers after a year of saves, alterations, cancellations and bounces', () => {
    if (!api.db) return; // the cloud has no local database to read
    expect(totalsDiffer(api.db)).toEqual([]);
  });
});

describe('invariants at every month end', () => {
  it('trial balance agrees, receivables = Sundry Debtors, payables = Sundry Creditors, no negative stock', async () => {
    const problems: string[] = [];
    for (const m of [...MONTHS, '2027-04']) {
      const asOf = m === '2027-04' ? '2027-04-15' : monthEnd(m);
      const tb = await get(`/api/reports/trial-balance?asOf=${asOf}`);
      if (tb.totalDr !== tb.totalCr) problems.push(`${asOf} TB Dr ${tb.totalDr} Cr ${tb.totalCr}`);
      const ls = await get(`/api/ledgers?asOf=${asOf}`) as any[];
      const deb = ls.filter((l) => l.group_name === 'Sundry Debtors').reduce((a, l) => a + l.balance, 0);
      const cred = ls.filter((l) => l.group_name === 'Sundry Creditors').reduce((a, l) => a + l.balance, 0);
      const rec = (await get(`/api/reports/outstanding?kind=receivable&asOf=${asOf}`) as any[]).reduce((a, b) => a + b.pending, 0);
      const pay = (await get(`/api/reports/outstanding?kind=payable&asOf=${asOf}`) as any[]).reduce((a, b) => a + b.pending, 0);
      if (rec !== deb) problems.push(`${asOf} receivables ${rec} vs debtors ${deb}`);
      if (pay !== cred) problems.push(`${asOf} payables ${pay} vs creditors ${cred}`);
      const stock = await get(`/api/reports/stock-summary?asOf=${asOf}`) as any[];
      for (const s of stock) if (s.closing_qty < 0) problems.push(`${asOf} ${s.name} ${s.closing_qty}`);
      const bs = await get(`/api/reports/balance-sheet?asOf=${asOf}`);
      if (bs.totalAssets !== bs.totalLiabilities) problems.push(`${asOf} BS ${bs.totalAssets} vs ${bs.totalLiabilities}`);
    }
    expect(problems).toEqual([]);
  });
});

// ---------------------------------------------------------------- beancount oracle
let bean: { errors: string[]; txns: number; balances: Record<string, Record<string, string>> };
const acct = (l: any) => {
  const nature = l.nature ?? '';
  const root = { asset: 'Assets', liability: 'Liabilities', income: 'Income', expense: 'Expenses' }[nature as string] ?? 'Equity';
  return `${root}:L${l.id}`;
};
describe('independent recomputation with beancount', () => {
  beforeAll(async () => {
    const groups = await get('/api/groups') as any[];
    const nat = new Map(groups.map((g) => [g.id, g.nature]));
    for (const l of ledgers) l.nature = nat.get(l.group_id);
    const lines: string[] = ['option "operating_currency" "INR"', 'option "booking_method" "NONE"', '2026-01-01 open Equity:Opening', '2026-01-01 open Equity:Unknown'];
    for (const l of ledgers) lines.push(`2026-01-01 open ${acct(l)}`);
    lines.push('2026-03-31 * "Opening balances"');
    let open = 0;
    for (const l of ledgers) if (l.opening) { lines.push(`  ${acct(l)}  ${rupees(l.opening)} INR`); open += l.opening; }
    lines.push(`  Equity:Opening  ${rupees(-open)} INR`);
    for (const v of xmlVouchers.filter(counted)) {
      const es = xmlEntries(v);
      if (!es.length) continue;
      lines.push(`${isoOf(v.DATE)} * "${String(v.VOUCHERNUMBER).replace(/"/g, '')}" "${v.VOUCHERTYPENAME}"`);
      for (const e of es) {
        const l = byName.get(e.name);
        lines.push(`  ${l ? acct(l) : 'Equity:Unknown'}  ${rupees(e.paise)} INR`);
      }
    }
    const file = path.join(OUT, `year-${api.mode}.beancount`);
    fs.writeFileSync(file, lines.join('\n') + '\n');
    const dates = [...MONTHS.map(monthEnd), '2027-04-15'].join(',');
    const json = execFileSync(BEANCOUNT_PYTHON, ['-I', path.resolve('tests/agents/final/books/oracle.py'), file, dates], { maxBuffer: 1 << 28 }).toString();
    bean = JSON.parse(json);
  }, 600_000);

  const balOf = (d: string, l: any) => Math.round(Number(bean.balances[d][acct(l)] ?? '0') * 100);

  it('beancount accepts the whole year: every voucher balances and every ledger is known', () => {
    expect(bean.errors).toEqual([]);
    expect(bean.txns).toBeGreaterThan(1000);
    expect(bean.balances['2027-03-31']['Equity:Unknown'] ?? '0').toMatch(/^0(\.00)?$/);
  });

  it('every ledger balance equals beancount\'s at every month end (to the paisa)', async () => {
    const diffs: string[] = [];
    for (const m of MONTHS) {
      const d = monthEnd(m);
      const ls = await get(`/api/ledgers?asOf=${d}`) as any[];
      const fyStart = '2026-04-01';
      for (const l of ls) {
        const full = byName.get(l.name);
        // Income and expense restart each year; inside FY 2026-27 the beancount figure is the same.
        const want = balOf(d, full) + (d < fyStart ? 0 : 0);
        if (l.balance !== want) diffs.push(`${d} ${l.name}: Stockwell ${l.balance} beancount ${want}`);
      }
    }
    expect(diffs.slice(0, 10)).toEqual([]);
  });

  it('trial balance on 31-Mar-27 equals beancount\'s totals, opening stock included', async () => {
    const tb = await get(`/api/reports/trial-balance?asOf=${FY_END}`);
    let dr = 0, cr = 0;
    for (const l of ledgers) { const b = balOf(FY_END, l); if (b > 0) dr += b; else cr -= b; }
    const openingStock = Object.values(w.items).reduce((a: number, i: any) => a + (i.opening_value ?? 0), 0);
    expect({ dr: tb.totalDr, cr: tb.totalCr }).toEqual({ dr: dr + openingStock, cr });
  });

  it('profit & loss for 2026-27 equals beancount income less expenses, with stock valued independently', async () => {
    const pl = await get(`/api/reports/profit-loss?from=2026-04-01&asOf=${FY_END}`);
    const groups = await get('/api/groups') as any[];
    const direct = new Map(groups.map((g) => [g.id, !!g.direct]));
    let trading = 0, indirect = 0; // +Dr
    for (const l of ledgers) {
      if (l.nature !== 'income' && l.nature !== 'expense') continue;
      const b = balOf(FY_END, l);
      if (direct.get(l.group_id)) trading += b; else indirect += b;
    }
    const closing = independentStock(FY_END).value;
    const opening = Object.values(w.items).reduce((a: number, i: any) => a + (i.opening_value ?? 0), 0);
    const gross = -trading + closing - opening;
    expect({ closing: pl.closingStock, opening: pl.openingStock, gross: pl.grossProfit, net: pl.netProfit })
      .toEqual({ closing, opening, gross, net: gross - indirect });
  });

  it('balance sheet on 31-Mar-27 equals beancount assets and liabilities plus profit and closing stock', async () => {
    const bs = await get(`/api/reports/balance-sheet?asOf=${FY_END}`);
    let assets = 0, liab = 0, ie = 0;
    for (const l of ledgers) {
      const b = balOf(FY_END, l);
      if (l.nature === 'asset') assets += b; else if (l.nature === 'liability') liab -= b; else ie += b;
    }
    const closing = independentStock(FY_END).value;
    const opening = Object.values(w.items).reduce((a: number, i: any) => a + (i.opening_value ?? 0), 0);
    const profit = -ie + closing - opening;
    expect({ assets: bs.totalAssets, liabilities: bs.totalLiabilities, profit: bs.profit }).toEqual({ assets: assets + closing, liabilities: liab + profit, profit });
  });
});

// ---------------------------------------------------------------- stock, valued independently
/** Weighted average cost of opening stock and purchases (less purchase returns), from the Day Book export only. */
function independentStock(asOf: string) {
  const items = new Map<string, { qty: number; costQty: number; cost: number }>();
  for (const i of Object.values(w.items) as any[]) items.set(i.name, { qty: i.opening_qty ?? 0, costQty: i.opening_qty ?? 0, cost: i.opening_value ?? 0 });
  for (const v of xmlVouchers) {
    if (!counted(v) || isoOf(v.DATE) > asOf) continue;
    for (const k of ['ALLINVENTORYENTRIES.LIST', 'INVENTORYENTRIESIN.LIST', 'INVENTORYENTRIESOUT.LIST']) {
      for (const l of v[k] ?? []) {
        const s = items.get(l.STOCKITEMNAME)!;
        const q = Number(String(l.ACTUALQTY).trim().split(' ')[0]);
        const inward = l.ISDEEMEDPOSITIVE === 'Yes';
        // Orders do not move stock; notes made against a delivery note do not move it again (none in this year).
        if (['Sales Order', 'Purchase Order'].includes(v.VOUCHERTYPENAME)) continue;
        s.qty += inward ? q : -q;
        const amount = Math.abs(Math.round(Number(l.AMOUNT) * 100));
        if (v.VOUCHERTYPENAME === 'Purchase') { s.costQty += q; s.cost += amount; }
        if (v.VOUCHERTYPENAME === 'Debit Note') { s.costQty -= q; s.cost -= amount; }
      }
    }
  }
  let value = 0;
  const rows = new Map<string, { qty: number; value: number }>();
  for (const [name, s] of items) {
    const rate = s.costQty > 0 ? s.cost / s.costQty : 0;
    const val = Math.round(Math.round(s.qty * 1000) / 1000 * rate);
    rows.set(name, { qty: Math.round(s.qty * 1000) / 1000, value: val });
    value += val;
  }
  return { rows, value };
}

describe('stock', () => {
  it('stock summary quantity and value of every item equal an independent weighted-average valuation, each quarter', async () => {
    const diffs: string[] = [];
    for (const d of ['2026-06-30', '2026-09-30', '2026-12-31', FY_END]) {
      const mine = independentStock(d);
      const ss = await get(`/api/reports/stock-summary?asOf=${d}`) as any[];
      for (const s of ss) {
        const m = mine.rows.get(s.name)!;
        if (s.closing_qty !== m.qty || s.value !== m.value) diffs.push(`${d} ${s.name}: qty ${s.closing_qty}/${m.qty} value ${s.value}/${m.value}`);
      }
    }
    expect(diffs).toEqual([]);
  });

  it('batch-wise stock (FEFO) adds up to the item stock, and no expired batch was sold', async () => {
    const problems: string[] = [];
    const ss = new Map((await get(`/api/reports/stock-summary?asOf=${FY_END}`) as any[]).map((s) => [s.id, s]));
    for (const k of ['ghee', 'pghee', 'paneer', 'milk', 'cheese']) {
      const item = w.items[k];
      const batches = await get(`/api/items/${item.id}/batches?asOf=${FY_END}`) as any[];
      const sum = Math.round(batches.reduce((a, b) => a + b.qty, 0) * 1000) / 1000;
      if (sum !== ss.get(item.id).closing_qty) problems.push(`${item.name}: batches ${sum} vs item ${ss.get(item.id).closing_qty}`);
      if (batches.some((b) => b.qty < 0)) problems.push(`${item.name}: a batch below zero`);
    }
    // Every sales line of a batch item takes a batch that had not expired on the bill date.
    const sales = (await get(`/api/vouchers?type=sales&from=2026-04-01&to=${FY_END}`) as any[]).filter((v) => !v.cancelled);
    const sample = sales.filter((_, i) => i % (SMALL ? 3 : 9) === 0);
    for (const s of sample) {
      const v = await get(`/api/vouchers/${s.id}`);
      for (const l of v.lines) if (l.expiry_date && l.expiry_date < v.date) problems.push(`${v.number}: ${l.item_name} batch ${l.batch_no} expired ${l.expiry_date}`);
    }
    expect(problems).toEqual([]);
  });

  it('scheme free goods (buy 10 get 1) are given on bills and listed for claims at cost', async () => {
    const sc = await get(`/api/reports/scheme-claims?from=2026-04-01&asOf=${FY_END}`);
    const ghee = sc.rows.find((r: any) => r.id === w.items.ghee.id);
    expect(ghee?.free_qty).toBeGreaterThan(0);
    expect(sc.total).toBe(sc.rows.reduce((a: number, r: any) => a + r.value, 0));
  });
});

// ---------------------------------------------------------------- GST
type Gstr1 = { json: any; problems: string[]; summary: any };
const gstr1Of = new Map<string, Gstr1>();
const vouchersOf = new Map<string, any[]>();
async function monthBills(m: string) {
  if (!vouchersOf.has(m)) {
    const list = (await get(`/api/vouchers?from=${m}-01&to=${monthEnd(m)}`) as any[]).filter((v) => ['sales', 'credit_note', 'purchase', 'debit_note'].includes(v.type));
    const full = [];
    for (const v of list) full.push(await get(`/api/vouchers/${v.id}`));
    vouchersOf.set(m, full);
  }
  return vouchersOf.get(m)!;
}
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const DEC2 = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && Math.round(x * 100) === Number((x * 100).toFixed(6));
const DDMMYYYY = /^\d{2}-\d{2}-\d{4}$/;
const RATES = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];

/** GSTR-1 upload JSON rules from the GSTN Returns Offline Tool V3.2.4 (as written down in github.com/onyb/gst spec/gstr1). */
function gstr1SchemaProblems(j: any, period: string): string[] {
  const p: string[] = [];
  const need = (c: boolean, msg: string) => { if (!c) p.push(msg); };
  const [y, mo] = period.split('-');
  need(GSTIN_RE.test(j.gstin), `gstin ${j.gstin}`);
  need(j.fp === `${mo}${y}`, `fp ${j.fp}`);
  need(typeof j.version === 'string' && typeof j.hash === 'string', 'version/hash');
  const allowed = new Set(['gstin', 'fp', 'gt', 'cur_gt', 'version', 'hash', 'b2b', 'b2ba', 'b2cl', 'b2cla', 'b2cs', 'b2csa', 'nil', 'exp', 'expa', 'cdnr', 'cdnra', 'cdnur', 'cdnura', 'at', 'ata', 'txpd', 'txpda', 'doc_issue', 'hsn', 'supeco']);
  for (const k of Object.keys(j)) need(allowed.has(k), `unknown top-level key ${k}`);
  for (const k of Object.keys(j)) if (Array.isArray(j[k])) need(j[k].length > 0, `empty section ${k} (the tool omits empty sections)`);
  const inMonth = (d: string) => DDMMYYYY.test(d) && d.slice(3) === `${mo}-${y}`;
  const items = (itms: any[], where: string, b2cl = false, positive = false) => {
    need(Array.isArray(itms) && itms.length > 0, `${where}: no items`);
    for (const it of itms ?? []) {
      need(Number.isInteger(it.num) && it.num > 0, `${where}: item num`);
      const d = it.itm_det ?? {};
      need(RATES.includes(d.rt), `${where}: rate ${d.rt}`);
      need(DEC2(d.txval) && d.txval >= 0 && (!positive || d.txval > 0), `${where}: txval ${d.txval}`);
      for (const k of ['iamt', 'camt', 'samt', 'csamt']) if (d[k] !== undefined) need(DEC2(d[k]) && d[k] >= 0, `${where}: ${k} ${d[k]}`);
      if (b2cl) need(d.camt === undefined && d.samt === undefined, `${where}: B2CL item carries CGST/SGST`);
    }
  };
  for (const b of j.b2b ?? []) {
    need(GSTIN_RE.test(b.ctin), `b2b ctin ${b.ctin}`);
    for (const i of b.inv ?? []) {
      const w = `b2b ${i.inum}`;
      need(/^[a-zA-Z0-9\-/]{1,16}$/.test(i.inum) && Number(i.inum) !== 0, `${w}: inum`);
      need(inMonth(i.idt), `${w}: idt ${i.idt}`);
      need(DEC2(i.val) && i.val >= 0, `${w}: val`);
      need(/^\d{2}$/.test(i.pos), `${w}: pos`);
      need(['Y', 'N'].includes(i.rchrg), `${w}: rchrg`);
      need(['R', 'SEWP', 'SEWOP', 'DE', 'CBW'].includes(i.inv_typ), `${w}: inv_typ`);
      items(i.itms, w);
    }
  }
  for (const b of j.b2cl ?? []) {
    need(/^\d{2}$/.test(b.pos) && b.pos !== '21', `b2cl pos ${b.pos}`);
    for (const i of b.inv ?? []) {
      need(/^[a-zA-Z0-9\-/]{1,16}$/.test(i.inum), `b2cl inum ${i.inum}`);
      need(inMonth(i.idt), `b2cl idt ${i.idt}`);
      need(i.val > 100000, `b2cl ${i.inum}: value ${i.val} not over 1,00,000`);
      items(i.itms, `b2cl ${i.inum}`, true);
    }
  }
  for (const s of j.b2cs ?? []) {
    need(s.typ === 'OE', 'b2cs typ');
    need(['INTRA', 'INTER'].includes(s.sply_ty) && (s.sply_ty === 'INTRA') === (s.pos === '21'), `b2cs sply_ty ${s.sply_ty} pos ${s.pos}`);
    need(RATES.includes(s.rt), `b2cs rt ${s.rt}`);
    need(DEC2(s.txval), `b2cs txval ${s.txval}`);
    if (s.sply_ty === 'INTRA') need(s.iamt === 0 || s.iamt === undefined, 'b2cs intra with IGST'); else need(!s.camt && !s.samt, 'b2cs inter with CGST');
  }
  for (const b of j.cdnr ?? []) {
    need(GSTIN_RE.test(b.ctin), `cdnr ctin ${b.ctin}`);
    for (const n of b.nt ?? []) {
      need(/^[a-zA-Z0-9\-/]{1,16}$/.test(n.nt_num) && Number(n.nt_num) !== 0, `cdnr nt_num ${n.nt_num}`);
      need(inMonth(n.nt_dt), `cdnr nt_dt ${n.nt_dt}`);
      need(['C', 'D'].includes(n.ntty), 'cdnr ntty');
      need(/^\d{2}$/.test(n.pos) && ['Y', 'N'].includes(n.rchrg) && ['R', 'SEWP', 'SEWOP', 'DE', 'CBW'].includes(n.inv_typ), `cdnr ${n.nt_num}: pos/rchrg/inv_typ`);
      need(DEC2(n.val) && n.val >= 0, 'cdnr val');
      items(n.itms, `cdnr ${n.nt_num}`, false, true);
    }
  }
  for (const n of j.cdnur ?? []) {
    need(['B2CL', 'EXPWP', 'EXPWOP'].includes(n.typ), 'cdnur typ');
    need(['C', 'D'].includes(n.ntty) && inMonth(n.nt_dt), `cdnur ${n.nt_num}`);
    items(n.itms, `cdnur ${n.nt_num}`, true, true);
  }
  if (j.nil) for (const n of j.nil.inv ?? []) need(['INTRB2B', 'INTRAB2B', 'INTRB2C', 'INTRAB2C'].includes(n.sply_ty) && [n.nil_amt, n.expt_amt, n.ngsup_amt].every((x) => DEC2(x)), `nil ${n.sply_ty}`);
  // HSN summary: from May 2025 split into B2B and B2C tables; 4 digits needed below ₹5 crore turnover.
  if (j.hsn) {
    need(!('data' in j.hsn), 'hsn uses the pre-May-2025 single table');
    for (const k of Object.keys(j.hsn)) need(['hsn_b2b', 'hsn_b2c'].includes(k), `hsn key ${k}`);
    for (const k of ['hsn_b2b', 'hsn_b2c']) {
      const list = j.hsn[k] ?? [];
      list.forEach((h: any, i: number) => {
        const w = `${k} ${h.hsn_sc}`;
        need(h.num === i + 1, `${w}: num`);
        need(/^\d{4}(\d{2}){0,2}$/.test(h.hsn_sc), `${w}: hsn_sc`);
        need(typeof h.uqc === 'string' && /^[A-Za-z -]*$/.test(h.uqc), `${w}: uqc`);
        if (String(h.hsn_sc).startsWith('99')) need(h.uqc === 'NA' && h.qty === 0, `${w}: a service code must have UQC NA and quantity 0`);
        need(RATES.includes(h.rt), `${w}: rt`);
        for (const f of ['qty', 'txval', 'iamt', 'camt', 'samt', 'csamt']) need(h[f] === undefined || DEC2(h[f]), `${w}: ${f} ${h[f]}`);
        if (h.user_desc !== undefined) need(/^[ A-Za-z0-9_@./&-]{0,30}$/.test(h.user_desc), `${w}: user_desc`);
      });
    }
  }
  if (j.doc_issue) {
    for (const d of j.doc_issue.doc_det ?? []) {
      need(Number.isInteger(d.doc_num) && d.doc_num >= 1 && d.doc_num <= 12, `doc_num ${d.doc_num}`);
      d.docs.forEach((x: any, i: number) => {
        need(x.num === i + 1, 'docs num');
        for (const f of ['from', 'to']) need(/^([/\-0]*[a-zA-Z0-9/\-]*[a-zA-Z1-9]+[a-zA-Z0-9/\-]*)$/.test(x[f]) && x[f].length <= 16, `docs ${f} ${x[f]}`);
        need(Number.isInteger(x.totnum) && Number.isInteger(x.cancel) && x.cancel <= x.totnum && x.net_issue === x.totnum - x.cancel, `docs counts ${JSON.stringify(x)}`);
      });
    }
  } else p.push('doc_issue missing (Table 13 is required every month)');
  return p;
}

describe('GSTR-1, month by month', () => {
  beforeAll(async () => {
    for (const m of MONTHS) gstr1Of.set(m, await get(`/api/gst/gstr1?period=${m}`));
    fs.writeFileSync(path.join(OUT, `gstr1-${api.mode}.json`), JSON.stringify(Object.fromEntries([...gstr1Of].map(([k, v]) => [k, v.json])), null, 1));
  }, 600_000);

  it('every month\'s JSON follows the GSTN offline tool\'s rules (B2B, B2CL, B2CS, CDNR, CDNUR, nil, HSN B2B/B2C, documents)', () => {
    const all: string[] = [];
    for (const [m, g] of gstr1Of) all.push(...gstr1SchemaProblems(g.json, m).map((x) => `${m}: ${x}`));
    expect([...new Set(all)].slice(0, 15)).toEqual([]);
  });

  it('lists no problems for a year of normal bills', () => {
    const all = [...gstr1Of].flatMap(([m, g]) => g.problems.map((p) => `${m}: ${p}`));
    expect(all).toEqual([]);
  });

  it('reports every taxable rupee and every rupee of tax on the month\'s bills, net of credit notes', async () => {
    const diffs: string[] = [];
    for (const m of SMALL ? ['2026-06', '2027-03'] : MONTHS) {
      const j = gstr1Of.get(m)!.json;
      const bills = (await monthBills(m)).filter((v) => !v.cancelled && !v.optional && (v.type === 'sales' || v.type === 'credit_note'));
      const want = { tx: 0, i: 0, c: 0, s: 0, nil: 0 };
      for (const v of bills) {
        const sg = v.type === 'credit_note' ? -1 : 1;
        for (const l of [...v.lines, ...v.taxLines.filter((t: any) => t.taxability !== 'outside')]) {
          if (l.gst_rate > 0) { want.tx += sg * l.taxable; want.i += sg * l.igst; want.c += sg * l.cgst; want.s += sg * l.sgst; } else want.nil += sg * l.taxable;
        }
      }
      const got = { tx: 0, i: 0, c: 0, s: 0, nil: 0 };
      const addItems = (itms: any[], sg: number) => { for (const x of itms) { got.tx += sg * Math.round(x.itm_det.txval * 100); got.i += sg * Math.round((x.itm_det.iamt ?? 0) * 100); got.c += sg * Math.round((x.itm_det.camt ?? 0) * 100); got.s += sg * Math.round((x.itm_det.samt ?? 0) * 100); } };
      for (const b of j.b2b ?? []) for (const i of b.inv) addItems(i.itms, 1);
      for (const b of j.b2cl ?? []) for (const i of b.inv) addItems(i.itms, 1);
      for (const b of j.cdnr ?? []) for (const n of b.nt) addItems(n.itms, -1);
      for (const n of j.cdnur ?? []) addItems(n.itms, -1);
      for (const s of j.b2cs ?? []) { got.tx += Math.round(s.txval * 100); got.i += Math.round(s.iamt * 100); got.c += Math.round(s.camt * 100); got.s += Math.round(s.samt * 100); }
      for (const n of j.nil?.inv ?? []) got.nil += Math.round((n.nil_amt + n.expt_amt + n.ngsup_amt) * 100);
      if (JSON.stringify(got) !== JSON.stringify(want)) diffs.push(`${m}: GSTR-1 ${JSON.stringify(got)} bills ${JSON.stringify(want)}`);
      // The HSN summary carries the same totals, split B2B / B2C by the buyer on the bill.
      const h = { tx: 0, tax: 0, b2b: 0 };
      for (const k of ['hsn_b2b', 'hsn_b2c']) for (const r of j.hsn?.[k] ?? []) { h.tx += Math.round(r.txval * 100); h.tax += Math.round((r.iamt + r.camt + r.samt) * 100); if (k === 'hsn_b2b') h.b2b += Math.round(r.txval * 100); }
      const b2bTx = bills.filter((v) => v.party_gstin).reduce((a, v) => a + (v.type === 'credit_note' ? -1 : 1) * [...v.lines, ...v.taxLines].reduce((x: number, l: any) => x + l.taxable, 0), 0);
      if (h.tx !== want.tx + want.nil || h.tax !== want.i + want.c + want.s || h.b2b !== b2bTx) diffs.push(`${m}: HSN ${JSON.stringify(h)} vs bills tx ${want.tx + want.nil} tax ${want.i + want.c + want.s} b2b ${b2bTx}`);
    }
    expect(diffs).toEqual([]);
  });

  it('puts each B2B bill in Table 4A with its own value, place of supply and tax per rate, worked out by hand', async () => {
    const diffs: string[] = [];
    for (const m of SMALL ? ['2026-06'] : ['2026-04', '2026-09', '2027-03']) {
      const j = gstr1Of.get(m)!.json;
      const inv = new Map<string, any>();
      for (const b of j.b2b ?? []) for (const i of b.inv) inv.set(i.inum, { ...i, ctin: b.ctin });
      // A bill of only nil-rated or exempt goods (milk, paneer) is reported in Table 8 alone, not in B2B.
      for (const v of (await monthBills(m)).filter((x) => x.type === 'sales' && !x.cancelled && x.party_gstin && [...x.lines, ...x.taxLines].some((l: any) => l.gst_rate > 0))) {
        const g = inv.get(v.number);
        if (!g) { diffs.push(`${v.number} missing`); continue; }
        const rates = new Map<number, any>();
        for (const l of [...v.lines, ...v.taxLines]) {
          if (!(l.gst_rate > 0)) continue;
          // Tax by hand: qty × rate less discount, freight share added, then CGST = SGST = half the rate, or IGST.
          const r = rates.get(l.gst_rate) ?? { txval: 0, iamt: 0, camt: 0, samt: 0 };
          r.txval += l.taxable;
          if (v.intra) { const c = roundHalfUp(l.taxable * l.gst_rate / 200); r.camt += c; r.samt += c; } else r.iamt += roundHalfUp(l.taxable * l.gst_rate / 100);
          rates.set(l.gst_rate, r);
        }
        const mine = [...rates].sort((a, b) => a[0] - b[0]).map(([rt, r]) => ({ rt, txval: r.txval / 100, iamt: r.iamt / 100, camt: r.camt / 100, samt: r.samt / 100 }));
        const theirs = g.itms.map((x: any) => ({ rt: x.itm_det.rt, txval: x.itm_det.txval, iamt: x.itm_det.iamt, camt: x.itm_det.camt, samt: x.itm_det.samt }));
        if (JSON.stringify(mine) !== JSON.stringify(theirs) || g.val !== v.total / 100 || g.ctin !== v.party_gstin || g.pos !== (v.place_of_supply || '21')) {
          diffs.push(`${v.number}: ${JSON.stringify(theirs)} val ${g.val} vs ${JSON.stringify(mine)} ${v.total / 100}`);
        }
        // Line by line: taxable = qty × rate less discount (to the paisa).
        for (const l of v.lines) {
          const gross = roundHalfUp(l.qty * l.rate);
          const base = gross - roundHalfUp(gross * (l.discount_pct || 0) / 100);
          if ((l.base_taxable ?? l.taxable) !== base) diffs.push(`${v.number} ${l.item_name}: taxable ${l.base_taxable ?? l.taxable} vs ${base}`);
        }
      }
    }
    expect(diffs.slice(0, 10)).toEqual([]);
  });

  it('Table 13 counts every sales number issued in the month, cancelled ones as cancelled', async () => {
    const diffs: string[] = [];
    for (const m of MONTHS) {
      const j = gstr1Of.get(m)!.json;
      const sales = (await get(`/api/vouchers?type=sales&from=${m}-01&to=${monthEnd(m)}`) as any[]).filter((v) => !v.optional && /^S\//.test(v.number));
      const d = j.doc_issue?.doc_det?.find((x: any) => x.doc_num === 1)?.docs ?? [];
      const tot = d.reduce((a: number, x: any) => a + x.totnum, 0);
      const can = d.reduce((a: number, x: any) => a + x.cancel, 0);
      const wantCancel = sales.filter((v) => v.cancelled).length;
      if (tot !== sales.length || can !== wantCancel) diffs.push(`${m}: Table 13 ${tot}/${can} vs bills ${sales.length}/${wantCancel}`);
    }
    expect(diffs).toEqual([]);
  });

  it('a service (display income, SAC 9983) shows in the HSN summary with UQC NA and no quantity', () => {
    const rows = [...gstr1Of.values()].flatMap((g) => [...(g.json.hsn?.hsn_b2b ?? []), ...(g.json.hsn?.hsn_b2c ?? [])]).filter((h: any) => String(h.hsn_sc).startsWith('99'));
    expect(rows.length).toBeGreaterThan(0);
    for (const h of rows) expect({ uqc: h.uqc, qty: h.qty }).toEqual({ uqc: 'NA', qty: 0 });
  });

  it('an inter-state sale over ₹1 lakh to an unregistered buyer goes to B2C Large (Table 5)', () => {
    const b2cl = [...gstr1Of.values()].flatMap((g) => g.json.b2cl ?? []);
    expect(b2cl.length).toBeGreaterThan(0);
    expect(b2cl.every((b: any) => b.pos === '20')).toBe(true);
  });

  it('item descriptions in the HSN summary fit the 30-character pattern the offline tool allows', () => {
    // The tool fills `desc` from its own HSN master; the filer's text goes in `user_desc` ([ A-Za-z0-9_@./&-], 30 max).
    const bad = [...gstr1Of.values()].flatMap((g) => [...(g.json.hsn?.hsn_b2b ?? []), ...(g.json.hsn?.hsn_b2c ?? [])])
      .filter((h: any) => h.desc !== undefined && !/^[ A-Za-z0-9_@./&-]{0,30}$/.test(h.desc)).map((h: any) => h.desc);
    expect([...new Set(bad)]).toEqual([]);
  });
});

describe('GSTR-3B', () => {
  it('outward supplies equal GSTR-1 and the sales registers, every month', async () => {
    const diffs: string[] = [];
    for (const m of MONTHS) {
      const b = await get(`/api/gst/gstr3b?period=${m}`);
      const s = gstr1Of.get(m)?.summary ?? (await get(`/api/gst/gstr1?period=${m}`)).summary;
      if (b.outward.taxable !== s.taxable || b.nilExempt.taxable + b.nonGst.taxable !== s.nilExempt) diffs.push(`${m}: 3B ${b.outward.taxable}/${b.nilExempt.taxable} vs 1 ${s.taxable}/${s.nilExempt}`);
    }
    expect(diffs).toEqual([]);
  });

  it('input credit equals the GST on purchases from registered suppliers, less purchase returns', async () => {
    const diffs: string[] = [];
    for (const m of SMALL ? ['2026-06'] : ['2026-04', '2026-08', '2027-01']) {
      const b = await get(`/api/gst/gstr3b?period=${m}`);
      const want = { igst: 0, cgst: 0, sgst: 0 };
      for (const v of (await monthBills(m)).filter((x) => (x.type === 'purchase' || x.type === 'debit_note') && !x.cancelled && x.party_gstin)) {
        const sg = v.type === 'debit_note' ? -1 : 1;
        want.igst += sg * v.igst; want.cgst += sg * v.cgst; want.sgst += sg * v.sgst;
      }
      if (b.itc.igst !== want.igst || b.itc.cgst !== want.cgst || b.itc.sgst !== want.sgst) diffs.push(`${m}: ${JSON.stringify(b.itc)} vs ${JSON.stringify(want)}`);
    }
    expect(diffs).toEqual([]);
  });

  it('"tax to pay in cash" uses the input credit carried from earlier months, as the GST portal\'s credit ledger does', async () => {
    // The generator paid each month exactly what the books' GST ledgers showed due after using all credit (carried
    // credit included). GSTR-3B's figure should be the same; else the clerk pays twice or the screen misleads.
    const diffs: string[] = [];
    for (const p of w.marks.gstPaid ?? []) {
      const b = await get(`/api/gst/gstr3b?period=${p.month}`);
      const mine = p.due.igst + p.due.cgst + p.due.sgst;
      const shown = b.payable.igst + b.payable.cgst + b.payable.sgst;
      if (mine !== shown) diffs.push(`${p.month}: 3B says pay ₹${rupees(shown)}, books (credit carried) ₹${rupees(mine)}`);
    }
    // Months with nothing paid: 3B should then show nothing to pay.
    for (const m of MONTHS.slice(0, -1)) {
      if ((w.marks.gstPaid ?? []).some((p: any) => p.month === m)) continue;
      const b = await get(`/api/gst/gstr3b?period=${m}`);
      const shown = b.payable.igst + b.payable.cgst + b.payable.sgst;
      if (shown) diffs.push(`${m}: 3B says pay ₹${rupees(shown)}, books ₹0 (credit carried from earlier months)`);
    }
    expect(diffs).toEqual([]);
  });

  it('after the set-off journal and payment, the GST ledgers hold only credit to carry forward (never a liability)', async () => {
    const bad: string[] = [];
    for (const p of w.marks.gstPaid ?? []) {
      const next = MONTHS[MONTHS.indexOf(p.month) + 1];
      if (!next) continue;
      // Up to the 2nd of next month nothing new is billed? Bills are, so check at the month end before, plus the payment.
      const ls = await get(`/api/ledgers?asOf=${monthEnd(p.month)}`) as any[];
      const bal = (id: number) => ls.find((l) => l.id === id).balance;
      const after = { igst: bal(w.led.igst.id), cgst: bal(w.led.cgst.id), sgst: bal(w.led.sgst.id) };
      if (after.igst + after.cgst + after.sgst + p.due.igst + p.due.cgst + p.due.sgst < -1) bad.push(`${p.month}: ${JSON.stringify(after)} paid ${JSON.stringify(p.due)}`);
    }
    expect(bad).toEqual([]);
  });
});

// ---------------------------------------------------------------- e-Way Bill
describe('e-Way Bill bulk file', () => {
  it('lists every bill over ₹50,000 (exempt goods left out) and makes a file that follows NIC\'s bulk format', async () => {
    const problems: string[] = [];
    const cands = await get(`/api/gst/eway-candidates?from=2026-04-01&to=${FY_END}`) as any[];
    expect(cands.length).toBeGreaterThan(0);
    const ids = cands.slice(0, 40).map((c) => c.id);
    const j = await ok(api, 'POST', '/api/gst/eway-json', { ids });
    if (!/^1\.0\.\d{4}$/.test(j.version)) problems.push(`version ${j.version}`);
    const UQC = new Set(['BAG', 'BAL', 'BDL', 'BKL', 'BOU', 'BOX', 'BTL', 'BUN', 'CAN', 'CBM', 'CCM', 'CMS', 'CTN', 'DOZ', 'DRM', 'GGK', 'GMS', 'GRS', 'GYD', 'KGS', 'KLR', 'KME', 'LTR', 'MLT', 'MTR', 'MTS', 'NOS', 'OTH', 'PAC', 'PCS', 'PRS', 'QTL', 'ROL', 'SET', 'SQF', 'SQM', 'SQY', 'TBS', 'TGM', 'THD', 'TON', 'TUB', 'UGS', 'UNT', 'YDS']);
    for (const b of j.billLists) {
      const w = b.docNo;
      const need = (c: boolean, m: string) => { if (!c) problems.push(`${w}: ${m}`); };
      need(/^[A-Za-z0-9/-]{1,16}$/.test(b.docNo), 'docNo');
      need(/^\d{2}\/\d{2}\/\d{4}$/.test(b.docDate), 'docDate dd/mm/yyyy');
      need(GSTIN_RE.test(b.fromGstin) && (b.toGstin === 'URP' || GSTIN_RE.test(b.toGstin)), 'GSTINs');
      need(b.fromPincode >= 100000 && b.fromPincode <= 999999 && b.toPincode >= 100000 && b.toPincode <= 999999, 'pincodes');
      need(Number.isInteger(b.transDistance) && b.transDistance >= 0 && b.transDistance <= 4000, 'transDistance');
      need(!b.vehicleNo || /^[A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{4}$/.test(b.vehicleNo), 'vehicleNo');
      need([1, 2, 3, 4].includes(b.transMode) && ['R', 'O'].includes(b.vehicleType), 'transMode/vehicleType');
      need(String(b.fromTrdName).length <= 100 && String(b.fromAddr1).length <= 120 && String(b.toAddr1).length <= 120, 'lengths');
      need(b.itemList.length >= 1 && b.itemList.length <= 250, 'item count');
      const sum = b.itemList.reduce((a: number, i: any) => a + Math.round(i.taxableAmount * 100), 0);
      need(sum === Math.round(b.totalValue * 100), `items' taxable ${sum} vs totalValue ${b.totalValue}`);
      const parts = Math.round((b.totalValue + b.cgstValue + b.sgstValue + b.igstValue + b.cessValue + b.cessNonAdvolValue + b.otherValue) * 100);
      need(parts === Math.round(b.totInvValue * 100), `totInvValue ${b.totInvValue} vs parts ${parts / 100}`);
      const intra = b.fromStateCode === b.toStateCode;
      need(intra ? b.igstValue === 0 : b.cgstValue === 0 && b.sgstValue === 0, 'tax heads vs states');
      for (const i of b.itemList) {
        // hsnCode is a number in NIC's format, so 0405 travels as 405; it must still be the bill's HSN.
        need(Number.isInteger(i.hsnCode) && /^\d{4}(\d{2}){0,2}$/.test(String(i.hsnCode).padStart(4, '0')), `hsn ${i.hsnCode}`);
        need(UQC.has(i.qtyUnit), `qtyUnit ${i.qtyUnit}`);
        need(intra ? i.igstRate === 0 && i.cgstRate === i.sgstRate : i.cgstRate === 0 && i.sgstRate === 0, 'item rates vs states');
        need(String(i.productName).length <= 100, 'productName');
      }
      need(/^\d{4}(\d{2}){0,2}$/.test(String(b.mainHsnCode).padStart(4, '0')), 'mainHsnCode');
    }
    expect(problems.slice(0, 10)).toEqual([]);
  });
});

// ---------------------------------------------------------------- printed bill
/** Rupees in words, Indian system, written here independently of Stockwell's own. */
function words(paise: number) {
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const two = (n: number) => (n < 20 ? ones[n] : `${tens[Math.floor(n / 10)]}${n % 10 ? ` ${ones[n % 10]}` : ''}`);
  const three = (n: number) => [Math.floor(n / 100) ? `${ones[Math.floor(n / 100)]} Hundred` : '', n % 100 ? two(n % 100) : ''].filter(Boolean).join(' ');
  const r = Math.floor(paise / 100);
  const parts = [[Math.floor(r / 1e7), 'Crore'], [Math.floor(r / 1e5) % 100, 'Lakh'], [Math.floor(r / 1e3) % 100, 'Thousand']].filter(([n]) => n).map(([n, u]) => `${two(n as number)} ${u}`);
  if (r % 1000) parts.push(three(r % 1000));
  return `Rupees ${parts.join(' ')}${paise % 100 ? ` and ${two(paise % 100)} Paise` : ''} Only`;
}

describe('the printed bill (Rule 46)', () => {
  let b2b: any, b2c: any, inter: any, cn: any;
  beforeAll(async () => {
    const sales = (await get(`/api/vouchers?type=sales&from=2026-09-01&to=2026-09-30`) as any[]).filter((v) => !v.cancelled && v.mode !== 'accounting');
    for (const s of sales) {
      const v = await get(`/api/vouchers/${s.id}`);
      if (v.party_gstin && v.intra && !b2b && v.lines.length >= 2) b2b = v;
      if (!v.party_gstin && v.intra && !b2c) b2c = v;
      if (!v.intra && !inter) inter = v;
      if (b2b && b2c && inter) break;
    }
    if (w.marks.cdnr) {
      const list = await get('/api/vouchers?type=credit_note') as any[];
      cn = await get(`/api/vouchers/${list.find((x) => x.number === w.marks.cdnr).id}`);
    }
  }, 120_000);
  const html = async (v: any, paper = '') => (await api.req('GET', `/api/vouchers/${v.id}/print${paper ? `?paper=${paper}` : ''}`)).body as string;
  const text = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

  it('an A4 B2B tax invoice carries every Rule 46 particular', async () => {
    const t = text(await html(b2b));
    const party = await get(`/api/ledgers/${b2b.party_id}`);
    const c = await get('/api/company');
    for (const want of ['TAX INVOICE', c.name, c.gstin, 'Rasulgarh', b2b.number, b2b.date.split('-').reverse().join('-'), party.name, party.gstin, party.address.split('\n')[0], 'Odisha (21)']) expect(t, want).toContain(want);
    for (const l of b2b.lines) { expect(t).toContain(l.hsn); expect(t).toContain(l.item_name); }
    expect(t).toContain('CGST'); expect(t).toContain('SGST'); expect(t).not.toMatch(/\bIGST\b/);
    expect(t).toContain(words(b2b.total));
    expect(t).toMatch(/Authorised signatory/);
  });

  it('says whether tax is payable on reverse charge (Rule 46(p))', async () => {
    expect(text(await html(b2b))).toMatch(/reverse charge/i);
  });

  it('shows the CGST and SGST rates (half the GST rate each), not only one combined rate (Rule 46(k))', async () => {
    const t = text(await html(b2b));
    const r = b2b.lines.find((l: any) => l.gst_rate > 0).gst_rate;
    expect(t).toMatch(new RegExp(`(CGST|SGST)[^%]{0,30}${String(r / 2).replace('.', '\\.')}%|${String(r / 2).replace('.', '\\.')}%[^%]{0,30}(CGST|SGST)`));
  });

  it('an inter-state bill shows IGST, the place of supply state and no CGST/SGST', async () => {
    const t = text(await html(inter));
    expect(t).toContain('IGST');
    expect(t).not.toMatch(/\bCGST\b/);
    expect(t).toMatch(new RegExp(`Place of supply:? *[A-Za-z ]+ \\(${inter.place_of_supply}\\)`));
  });

  it('the UPI QR asks for exactly the bill total', async () => {
    const h = await html(b2c);
    const c = await get('/api/company');
    const want = `upi://pay?${new URLSearchParams({ pa: c.upi_id, pn: c.name, am: (b2c.total / 100).toFixed(2), cu: 'INR', tn: `Bill ${b2c.number}` }).toString()}`;
    const svg = await QRCode.toString(want, { type: 'svg', margin: 1, width: 220 });
    expect(h).toContain(`data:image/svg+xml;base64,${btoa(svg)}`);
  });

  it('a thermal-roll (80 mm) bill to a registered buyer still has HSN codes, the buyer\'s address and the place of supply', async () => {
    const t = text(await html(b2b, '80mm'));
    const party = await get(`/api/ledgers/${b2b.party_id}`);
    const missing = [...b2b.lines.map((l: any) => l.hsn), party.address.split('\n')[0], 'Odisha'].filter((x) => !t.includes(x));
    expect(missing).toEqual([]);
  });

  it('a credit note names the invoice it reduces, with that invoice\'s date (Rule 53)', async () => {
    if (!cn) return;
    const t = text(await html(cn));
    const orig = (await get('/api/vouchers?type=sales') as any[]).find((v) => v.number === cn.ref_no);
    expect(t).toContain(cn.ref_no);
    expect(t).toContain(orig.date.split('-').reverse().join('-'));
  });
});

// ---------------------------------------------------------------- reports agree with each other
describe('analysis reports add up to the sales register', () => {
  it('by month, salesman, area, party, item and brand all total the same as the register (net of credit notes)', async () => {
    const reg = await get(`/api/reports/register?type=sales&from=2026-04-01&asOf=${FY_END}`);
    const cnReg = await get(`/api/reports/register?type=credit_note&from=2026-04-01&asOf=${FY_END}`);
    const net = reg.totals.taxable - cnReg.totals.taxable;
    // Bills made "as voucher" (display income) have no items, so item and brand views leave them out.
    const asVoucher = (await get(`/api/vouchers?type=sales&from=2026-04-01&to=${FY_END}`) as any[]).filter((v) => v.mode === 'accounting' && !v.cancelled);
    let asVoucherTaxable = 0;
    for (const v of asVoucher) asVoucherTaxable += (await get(`/api/vouchers/${v.id}`)).taxable;
    const got: Record<string, number> = {};
    for (const by of ['month', 'salesman', 'beat', 'party', 'item', 'stock_group']) got[by] = (await get(`/api/reports/sales-by?by=${by}&from=2026-04-01&asOf=${FY_END}`)).totals.value;
    expect(got).toEqual({ month: net, salesman: net, beat: net, party: net, item: net - asVoucherTaxable, stock_group: net - asVoucherTaxable });
    // Month rows equal the register's own month rows.
    const byMonth = await get(`/api/reports/sales-by?by=month&from=2026-04-01&asOf=${FY_END}`);
    for (const r of byMonth.rows) {
      const s = reg.months.find((x: any) => x.month === r.name)?.taxable ?? 0;
      const c = cnReg.months.find((x: any) => x.month === r.name)?.taxable ?? 0;
      expect(r.value, r.name).toBe(s - c);
    }
  });

  it('the sales ledger in the books equals the register\'s goods value (taxable less freight charged), net of returns', async () => {
    const sales = byName.get('Sales').balance + byName.get('Sales - Inter State').balance;
    const reg = await get(`/api/reports/register?type=sales&from=2026-04-01&asOf=${FY_END}`);
    const cnReg = await get(`/api/reports/register?type=credit_note&from=2026-04-01&asOf=${FY_END}`);
    const freight = byName.get('Freight Recovered').balance; // assessable freight: in taxable value, credited to its own ledger
    const display = byName.get('Display Income').balance;
    expect(-sales).toBe(reg.totals.taxable - cnReg.totals.taxable + freight + display);
  });

  it('collections by salesman and area add up to the receipts from customers', async () => {
    const recv = (await get(`/api/vouchers?type=receipt&from=2026-04-01&to=${FY_END}`) as any[]).filter((v) => !v.cancelled);
    const total = recv.reduce((a, v) => a + v.total, 0);
    const bounced = recv.filter((v) => v.bounced_by).reduce((a, v) => a + v.total, 0);
    const bySm = await get(`/api/reports/sales-by?by=salesman&from=2026-04-01&asOf=${FY_END}`);
    const byBeat = await get(`/api/reports/sales-by?by=beat&from=2026-04-01&asOf=${FY_END}`);
    expect(bySm.totals.collected).toBe(byBeat.totals.collected);
    expect(bySm.totals.collected).toBeGreaterThanOrEqual(total - bounced - 1);
    expect(bySm.totals.collected).toBeLessThanOrEqual(total);
  });
});

describe('outstandings, ageing and MSME', () => {
  it('each pending bill\'s age and overdue days are counted from its bill and due dates', async () => {
    const asOf = FY_END;
    const bills = await get(`/api/reports/outstanding?kind=receivable&asOf=${asOf}`) as any[];
    const bad = bills.filter((b) => b.age_days !== daysBetween(b.bill_date, asOf) || b.overdue_days !== Math.max(0, daysBetween(b.due_date, asOf)));
    expect(bad.slice(0, 3)).toEqual([]);
    // Ageing buckets (0-30, 31-60, 61-90, 90+) add up to the total.
    const buckets = [0, 0, 0, 0];
    for (const b of bills) buckets[b.age_days <= 30 ? 0 : b.age_days <= 60 ? 1 : b.age_days <= 90 ? 2 : 3] += b.pending;
    expect(buckets.reduce((a, x) => a + x, 0)).toBe(bills.reduce((a, b) => a + b.pending, 0));
  });

  it('Section 43B(h): every MSME supplier bill unpaid past 45 days (or its agreed days) on 31-Mar is flagged, with the pay-by date', async () => {
    const a = await get(`/api/reports/alerts?asOf=${FY_END}`);
    const pend = await get(`/api/reports/outstanding?kind=payable&asOf=${FY_END}`) as any[];
    const msme = pend.filter((b) => b.pending < 0 && [w.suppliers.trans.id, w.suppliers.pack.id].includes(b.ledger_id) && b.bill_date);
    const late = msme.filter((b) => daysBetween(b.bill_date, FY_END) > Math.min(b.credit_days || 15, 45));
    for (const b of late) {
      const f = a.msmePayables.find((x: any) => x.ledger_id === b.ledger_id && x.ref === b.ref);
      expect(f, b.ref).toBeTruthy();
      expect(f.pay_by).toBe(addDays(b.bill_date, Math.min(b.credit_days || 15, 45)));
      expect(f.days_left).toBeLessThan(0);
    }
    expect(late.length + a.msmePayables.length).toBeGreaterThan(0);
  });

  it('MSME interest on a late-paying MSME buyer is compound with monthly rests at the company\'s rate', async () => {
    const a = await get(`/api/reports/alerts?asOf=${FY_END}`);
    const rate = 19.5;
    for (const b of a.msmeReceivables.filter((x: any) => x.pending > 0 && !x.paid_late).slice(0, 5)) {
      const days = daysBetween(b.msme_due, FY_END);
      const months = Math.floor(days / 30);
      const want = Math.round(b.pending * (Math.pow(1 + rate / 1200, months) * (1 + rate / 100 * (days - months * 30) / 365) - 1));
      expect(b.interest, b.ref).toBe(want);
    }
  });
});

// ---------------------------------------------------------------- year end and the new year
describe('closing 2026-27 and opening 2027-28', () => {
  it('2027-28 starts its own numbering (S/2027-28/1, R/2027-28/1)', async () => {
    const apr = await get('/api/vouchers?from=2027-04-01&to=2027-04-15') as any[];
    const first = (t: string) => apr.filter((v) => v.type === t).sort((a, b) => a.id - b.id)[0]?.number;
    expect(first('sales')).toBe('S/2027-28/1');
    expect(first('receipt')).toBe('R/2027-28/1');
    expect(apr.every((v) => !String(v.number).includes('2026-27'))).toBe(true);
  });

  it('the trial balance of 2027-28 opens with last year\'s closing stock and last year\'s profit in the P&L A/c', async () => {
    const pl = await get(`/api/reports/profit-loss?from=2026-04-01&asOf=${FY_END}`);
    const tb = await get('/api/reports/trial-balance?asOf=2027-04-15');
    expect(tb.from).toBe('2027-04-01');
    expect(tb.openingStock).toBe(pl.closingStock);
    expect(tb.profitLossAc).toBe(-pl.netProfit);
    expect(tb.totalDr).toBe(tb.totalCr);
  });

  it('income and expense ledgers start 2027-28 at zero; assets, liabilities and parties carry forward', async () => {
    const sal = await get(`/api/reports/ledger/${w.led.salary.id}?from=2027-04-01&asOf=2027-04-15`);
    expect(sal.opening).toBe(0);
    const bank = await get(`/api/reports/ledger/${w.led.bank.id}?from=2027-04-01&asOf=2027-04-15`);
    expect(bank.opening).toBe(byName.get('SBI Current A/c').balance);
    const party = w.customers[0];
    const st = await get(`/api/reports/ledger/${party.id}?from=2027-04-01&asOf=2027-04-15`);
    expect(st.opening).toBe(byName.get(party.name).balance);
  });

  it('the balance sheet on 1-Apr-27 equals the one on 31-Mar-27 apart from 1 April\'s own vouchers', async () => {
    const a = await get(`/api/reports/balance-sheet?asOf=${FY_END}`);
    const b = await get('/api/reports/balance-sheet?asOf=2027-04-01');
    // Profit of 2026-27 stays in the balance sheet as "earlier years" from 1 April.
    const aprPl = await get('/api/reports/profit-loss?from=2027-04-01&asOf=2027-04-01');
    expect(b.profit).toBe(a.profit + aprPl.netProfit);
    expect(b.totalAssets).toBe(b.totalLiabilities);
  });

  it('bills pending on 31-Mar-27 carry into 2027-28 bill by bill', async () => {
    const mar = await get(`/api/reports/outstanding?kind=all&asOf=${FY_END}`) as any[];
    const apr = await get('/api/reports/outstanding?kind=all&asOf=2027-04-15') as any[];
    const aprVch = (await get('/api/vouchers?from=2027-04-01&to=2027-04-15') as any[]);
    const settled = new Set<string>();
    for (const v of aprVch.filter((x) => ['receipt', 'payment', 'credit_note', 'debit_note', 'journal'].includes(x.type))) {
      for (const b of (await get(`/api/vouchers/${v.id}`)).bills) settled.add(`${b.ledger_id}|${b.ref}`);
    }
    const missing = mar.filter((b) => !settled.has(`${b.ledger_id}|${b.ref}`) && !apr.some((x) => x.ledger_id === b.ledger_id && x.ref === b.ref && x.pending === b.pending));
    expect(missing.slice(0, 5)).toEqual([]);
  });

  // Waiting on a decision (final round, Dec 25): CA/Owner: add a Profit & Loss A/c ledger to move profit into Capital? Un-skip once decided; see reviews/final-dec25.
  it.skip('last year\'s profit can be moved into the proprietor\'s capital with a journal (Tally: Dr Profit & Loss A/c, Cr Capital)', async () => {
    // Tally has a predefined "Profit & Loss A/c" ledger that a year-end journal can debit. Stockwell's P&L A/c is
    // a computed line; a ledger for it should exist (or a year-end "transfer profit" action).
    const ls = await get('/api/ledgers') as any[];
    expect(ls.some((l) => /profit\s*&\s*loss/i.test(l.name))).toBe(true);
  });
});

describe('lock date after the returns are filed', () => {
  it('refuses changes to a locked month but takes the next month\'s bills, and the locked GSTR-1 stays the same', async () => {
    const before = await get('/api/gst/gstr1?period=2026-11');
    await ok(api, 'PUT', '/api/company', { lock_upto: '2026-11-30' });
    const nov = (await get('/api/vouchers?type=sales&from=2026-11-20&to=2026-11-30') as any[]).find((v) => !v.cancelled);
    const full = await get(`/api/vouchers/${nov.id}`);
    const alter = await api.req('PUT', `/api/vouchers/${nov.id}`, { type: 'sales', date: full.date, partyId: full.party_id, lines: full.lines.map((l: any) => ({ itemId: l.item_id, qty: l.qty, rate: l.rate + 100 })) });
    expect(alter.status).toBe(400);
    expect((await api.req('DELETE', `/api/vouchers/${nov.id}`)).status).toBe(400);
    expect((await api.req('POST', '/api/vouchers', { type: 'receipt', date: '2026-11-30', accountId: w.led.cash.id, entries: [{ ledgerId: w.customers[20].id, amount: 10000 }] })).status).toBe(400);
    expect((await api.req('POST', '/api/vouchers', { type: 'receipt', date: '2026-12-01', accountId: w.led.cash.id, entries: [{ ledgerId: w.customers[20].id, amount: 10000 }] })).status).toBe(200);
    // A master edit that would change the filed period (opening balance) is refused too.
    expect((await api.req('PUT', `/api/ledgers/${w.customers[0].id}`, { opening: 1 })).status).toBe(400);
    expect((await get('/api/gst/gstr1?period=2026-11')).json).toEqual(before.json);
    lockRan = true;
  });
});

// ---------------------------------------------------------------- fingerprint for the PC / cloud comparison
// Only a whole run writes it: a run filtered with -t skips the last tests and would leave a fingerprint
// that differs from the other servers' for no fault of theirs.
let lockRan = false;
afterAll(async () => {
  if (!api || !lockRan) return;
  const fp: Record<string, unknown> = {};
  for (const d of ['2026-09-30', FY_END, '2027-04-15']) {
    fp[`tb ${d}`] = await get(`/api/reports/trial-balance?asOf=${d}`);
    fp[`bs ${d}`] = await get(`/api/reports/balance-sheet?asOf=${d}`);
    fp[`stock ${d}`] = await get(`/api/reports/stock-summary?asOf=${d}`);
    fp[`out ${d}`] = await get(`/api/reports/outstanding?kind=all&asOf=${d}`);
    fp[`alerts ${d}`] = { ...(await get(`/api/reports/alerts?asOf=${d}`)), backup: null };
  }
  fp.pl = await get(`/api/reports/profit-loss?from=2026-04-01&asOf=${FY_END}`);
  for (const m of MONTHS) { fp[`gstr1 ${m}`] = (await get(`/api/gst/gstr1?period=${m}`)).json; fp[`gstr3b ${m}`] = await get(`/api/gst/gstr3b?period=${m}`); }
  for (const by of ['month', 'salesman', 'beat', 'party', 'item']) fp[`by ${by}`] = await get(`/api/reports/sales-by?by=${by}&from=2026-04-01&asOf=${FY_END}`);
  fp.daybook = (await get(`/api/vouchers?from=2026-04-01&to=2027-04-15`) as any[]).map((v) => [v.type, v.number, v.date, v.total, v.cancelled]);
  fs.writeFileSync(path.join(OUT, `fingerprint-${api.mode}-${SMALL ? 'small' : 'full'}.json`), JSON.stringify(fp));
}, 600_000);
