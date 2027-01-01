// A busy month at a Bhubaneswar FMCG distributor, played out by its staff day by day (November 2026, dataset in
// tests/fixtures/odisha-fmcg). The Owner, a Manager and three Billing operators work at the same time, each with
// their own login, doing what they would do in the shop: bill orders (and cut them down when stock runs out),
// take payments against bills, book purchases with batches, return expired dairy, bounce a cheque, cancel a bill
// made to the wrong shop, enter a late bill, change a price mid-month, and file GST at month end.
//
// Every figure Stockwell shows is then checked against the test's own books (world.ts), kept with plain
// arithmetic from what the staff entered: daily outstanding and cash, and at month end the Trial Balance,
// stock, GSTR-1, GSTR-3B, e-Way Bills, MSME alerts and sales by salesman.
//
// Run: npx vitest run tests/sim     (also with --mode durable: every query through the Cloudflare driver)
//      npm run build:ui && npx vitest run --mode cloud tests/sim   (Stockwell Cloud on this computer through Wrangler:
//      the month is moved to end today, as the cloud's clock cannot be set; days more than 3 back are entered by the
//      Owner and Manager, since Billing operators may only go 3 days back)
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { buildApp } from '../../src/server/app';
import { totalsDiffer } from '../../src/server/totals';
import { CLOUD_OWNER, onCloud, startServer, type TestServer } from '../e2e/server';
import { todayISO } from '../../src/core/dates';
import type { Dataset, Event, OrderLine } from '../fixtures/odisha-fmcg/generate';
import { World, bill, schemeFree, type Doc, type Line } from './world';

const addDays0 = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/** On the cloud the month ends today (its clock is real); on the PC it is November 2026, with the clock set by the test. */
const SHIFT = onCloud ? Math.round((Date.parse(`${todayISO()}T00:00:00Z`) - Date.parse('2026-11-30T00:00:00Z')) / 86_400_000) : 0;
const D = (iso: string) => (SHIFT ? addDays0(iso, SHIFT) : iso);
const ds: Dataset = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/odisha-fmcg/dataset.json'), 'utf8'), (k, v) =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && ['date', 'booksFrom', 'bounces'].includes(k) ? D(v) : v);
const START = D('2026-11-01'), END = D('2026-11-30'), EVE = D('2026-10-31');
/** The GST month checked: the calendar month holding most of the simulated month. */
const PERIOD = D('2026-11-25').slice(0, 7);
const inPeriod = (d: { date: string }) => d.date.startsWith(PERIOD);
const itemSpec = new Map(ds.items.map((i) => [i.key, i]));
const partySpec = new Map(ds.parties.map((p) => [p.key, p]));
const supplierSpec = new Map(ds.suppliers.map((s) => [s.key, s]));
const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

type App = Awaited<ReturnType<typeof buildApp>>;
let ctx: App;
let srv: TestServer | undefined;
const w = new World(ds);
/** Stockwell's ids for the dataset's keys. */
const id = { item: new Map<string, number>(), party: new Map<string, number>(), ledger: new Map<string, number>() };
const nameOfParty = (key: string) => (partySpec.get(key) ?? supplierSpec.get(key))!.name;
/** Problems found while the month ran, checked at the end (a test does not stop at the first one). */
const problems: string[] = [];
const log: string[] = [];

// ----- talking to Stockwell -----
type Res = { status: number; body: any };
async function req(token: string | null, method: string, url: string, payload?: unknown): Promise<Res> {
  let status: number, text: string;
  if (srv) {
    // Stockwell Cloud: the login is a cookie, and the company is named on each request.
    const res = await fetch(srv.base + url, {
      method, body: payload === undefined ? undefined : JSON.stringify(payload),
      headers: { ...(payload === undefined ? {} : { 'content-type': 'application/json' }), origin: srv.base, 'x-stockwell-company': '100000', ...(token ? { cookie: token } : {}) },
    });
    status = res.status;
    text = await res.text();
    if (url === '/api/login' && status === 200) text = JSON.stringify({ ...JSON.parse(text), token: res.headers.getSetCookie()[0].split(';')[0] });
  } else {
    const res = await ctx.app.inject({ method: method as never, url, payload: payload as never, headers: token ? { 'x-stockwell-token': token } : {} });
    status = res.statusCode;
    text = res.body;
  }
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  if (status >= 500) problems.push(`${method} ${url} crashed (${status}): ${JSON.stringify(body)}`);
  return { status, body };
}
async function ok(token: string | null, method: string, url: string, payload?: unknown) {
  const r = await req(token, method, url, payload);
  if (r.status !== 200) throw new Error(`${method} ${url} → ${r.status}: ${r.body?.error ?? JSON.stringify(r.body)}`);
  return r.body;
}

// ----- the staff -----
interface Staff { name: string; password: string; role: 'owner' | 'manager' | 'operator'; token: string }
const staff: Record<string, Staff> = {
  papa: { name: 'Papa', password: 'owner-pass-1', role: 'owner', token: '' },
  mina: { name: 'Mina', password: 'manager-pass-1', role: 'manager', token: '' },
  ravi: { name: 'Ravi', password: 'ravi-pass-1', role: 'operator', token: '' },
  sonu: { name: 'Sonu', password: 'sonu-pass-1', role: 'operator', token: '' },
  pinky: { name: 'Pinky', password: 'pinky-pass-1', role: 'operator', token: '' },
};
const operators = [staff.ravi, staff.sonu, staff.pinky];

/** Sets the clock (India time) to a time on a date. */
function at(date: string, hhmm = '10:00') { if (!onCloud) vi.setSystemTime(new Date(`${date}T${hhmm}:00+05:30`)); }

/** Today's rates as an operator sees them on the item list. */
let rates = new Map<string, number>();
async function refreshRates(token: string) {
  const items = await ok(token, 'GET', '/api/items') as any[];
  rates = new Map(items.map((i) => [keyOfItem(i.id), i.sale_rate]));
}
const keyOfItem = (itemId: number) => [...id.item.entries()].find(([, v]) => v === itemId)?.[0] ?? '';

// ----- recording what was saved, in the test's own books -----
function recordInvoice(kind: Doc['kind'], v: any, partyKey: string, lines: Line[], extra = 0) {
  const p = partySpec.get(partyKey);
  const s = supplierSpec.get(partyKey);
  const state = p?.state ?? s!.state;
  const intra = state === '21';
  const b = bill(lines, intra, extra);
  const label = `${v.number} (${nameOfParty(partyKey)})`;
  // Stockwell's bill must come to the same figures as the law's arithmetic.
  for (const k of ['taxable', 'cgst', 'sgst', 'igst', 'total'] as const) {
    if (v[k] !== b[k]) problems.push(`${label}: ${k} is ${v[k]} paise in Stockwell, ${b[k]} by hand`);
  }
  const doc: Doc = { kind, id: v.id, number: v.number, date: v.date, party: partyKey, registered: !!(p?.gstin ?? s?.gstin), intra, state, bill: b };
  w.docs.push(doc);
  const name = nameOfParty(partyKey);
  if (kind === 'sales') {
    w.post(name, b.total); w.post('Sales', -(b.taxable - extraTaxable(b))); w.post('CGST', -b.cgst); w.post('SGST', -b.sgst); w.post('IGST', -b.igst); w.post('Round Off', -b.roundOff);
    for (const l of lines) w.move(l.item.key, -(l.qty + l.free));
    w.raise(partyKey, { ref: v.number, date: v.date, due: addDays(v.date, p!.creditDays), amount: b.total });
  } else if (kind === 'credit_note') {
    w.post(name, -b.total); w.post('Sales', b.taxable); w.post('CGST', b.cgst); w.post('SGST', b.sgst); w.post('IGST', b.igst); w.post('Round Off', b.roundOff);
    for (const l of lines) w.move(l.item.key, l.qty);
  } else if (kind === 'debit_note') {
    w.post(name, b.total); w.post('Purchase', -b.taxable); w.post('CGST', -b.cgst); w.post('SGST', -b.sgst); w.post('IGST', -b.igst); w.post('Round Off', -b.roundOff);
    for (const l of b.lines) {
      w.move(l.item.key, -l.qty);
      const c = w.cost.get(l.item.key)!;
      w.cost.set(l.item.key, { qty: c.qty - l.qty, value: c.value - l.taxable });
    }
  } else {
    w.post(name, -b.total); w.post('Purchase', b.taxable - extra); w.post('Freight Inward', extra); w.post('CGST', b.cgst); w.post('SGST', b.sgst); w.post('IGST', b.igst); w.post('Round Off', b.roundOff);
    for (const l of b.lines) {
      w.move(l.item.key, l.qty + l.free);
      const c = w.cost.get(l.item.key) ?? { qty: 0, value: 0 };
      // Average cost of what was bought, freight inward included (AS-2: cost of purchase includes freight inwards).
      w.cost.set(l.item.key, { qty: c.qty + l.qty + l.free, value: c.value + l.taxable });
    }
    w.raise(partyKey, { ref: v.ref_no || v.number, date: v.date, due: addDays(v.date, s!.creditDays), amount: -b.total });
  }
  return doc;
}
const extraTaxable = (_b: unknown) => 0;

function reverseDoc(doc: Doc) {
  doc.cancelled = true;
  const b = doc.bill;
  const name = nameOfParty(doc.party);
  w.post(name, -b.total); w.post('Sales', b.taxable); w.post('CGST', b.cgst); w.post('SGST', b.sgst); w.post('IGST', b.igst); w.post('Round Off', b.roundOff);
  for (const l of b.lines) w.move(l.item.key, l.qty + l.free);
  w.open.set(doc.party, w.bills(doc.party).filter((x) => x.ref !== doc.number));
}

// ----- what each kind of event looks like when the staff do it -----

/**
 * Records a saved sale. Stockwell may split a line over batches (soonest expiry first); each part is a line of
 * its own on the bill, taxed by itself. The parts must add up to the order and the scheme's free goods.
 */
function recordSale(v: any, partyKey: string, order: OrderLine[]) {
  const used: Line[] = [];
  for (const l of order) {
    const item = itemSpec.get(l.item)!;
    const parts = (v.lines as any[]).filter((x) => x.item_id === id.item.get(l.item));
    const qty = parts.reduce((a, x) => a + x.qty, 0);
    const free = parts.reduce((a, x) => a + x.free_qty, 0);
    if (qty !== l.qty) problems.push(`${v.number}: ${item.name} billed ${qty}, ordered ${l.qty}`);
    if (free !== schemeFree(item, l.qty)) problems.push(`${v.number}: free quantity of ${item.name} is ${free}, the scheme gives ${schemeFree(item, l.qty)}`);
    for (const x of parts) {
      if (x.rate !== rates.get(l.item)) problems.push(`${v.number}: ${item.name} rate ${x.rate}, typed ${rates.get(l.item)}`);
      used.push({ item, qty: x.qty, free: x.free_qty, rate: rates.get(l.item)!, disc: l.discountPct ?? 0, gst: item.gst });
    }
  }
  return recordInvoice('sales', v, partyKey, used);
}

/** An operator bills an order. Out of stock: they look up the stock (Alt+S) and bill what there is. */
async function sell(op: Staff, date: string, partyKey: string, order: OrderLine[], extra: { vehicle?: string; distance?: number } = {}) {
  const p = partySpec.get(partyKey)!;
  let lines = order.map((l) => ({ ...l }));
  for (let attempt = 0; attempt < 6; attempt++) {
    if (!lines.length) return null;
    const payload = {
      type: 'sales', date, partyId: id.party.get(partyKey), salesman: p.salesman,
      ...(extra.vehicle ? { vehicleNo: extra.vehicle, distanceKm: extra.distance ?? 30 } : {}),
      lines: lines.map((l) => ({ itemId: id.item.get(l.item), qty: l.qty, rate: rates.get(l.item), ...(l.discountPct ? { discountPct: l.discountPct } : {}) })),
    };
    const r = await req(op.token, 'POST', '/api/vouchers', payload);
    if (r.status === 200) return { v: r.body, doc: recordSale(r.body, partyKey, lines) };
    const msg: string = r.body?.error ?? '';
    const short = /Not enough stock of (.+?)(?: in .+)?: ([\d.-]+) in stock/.exec(msg);
    const expired = /expired|no stock that has not expired|not expired/i.test(msg);
    if (short || expired) {
      // Find which line: look each item up as the operator would (Alt+S) and cut it to what is there.
      let changed = false;
      for (const l of lines) {
        const it = itemSpec.get(l.item)!;
        if (short && short[1] !== it.name) continue;
        const q = await ok(op.token, 'GET', `/api/items/${id.item.get(l.item)}/query?asOf=${date}`);
        let have: number = (q.godowns as any[]).find((g: any) => g.id === 1)?.qty ?? 0;
        if (it.shelfDays) {
          // Batches: only those not expired can be sold (the stock query lists each batch with its expiry).
          const batches = await ok(op.token, 'GET', `/api/items/${id.item.get(l.item)}/batches?asOf=${date}&godownId=1`) as any[];
          have = batches.filter((b) => !b.expiry_date || b.expiry_date >= date).reduce((a, b) => a + (b.qty ?? b.balance ?? b.stock ?? 0), 0);
        }
        let qty = Math.min(l.qty, Math.max(0, Math.floor(have)));
        while (qty > 0 && qty + schemeFree(it, qty) > have) qty--;
        if (qty < l.qty) { w.shortages.push({ date, item: it.name, wanted: l.qty, got: qty }); l.qty = qty; changed = true; }
      }
      lines = lines.filter((l) => l.qty > 0);
      if (!changed) { w.refused.push({ date, who: op.name, what: `sale to ${p.name}`, why: msg }); return null; }
      continue;
    }
    if (r.body?.code === 'credit') {
      // Over the credit limit or overdue: the operator asks the Manager, who allows it for regular shops.
      w.refused.push({ date, who: op.name, what: `sale to ${p.name}`, why: msg });
      if (p.habit === 'very-late' && w.refused.filter((x) => x.what === `sale to ${p.name}`).length > 2) return null;
      const r2 = await req(staff.mina.token, 'POST', '/api/vouchers', { ...payload, overrideCredit: true });
      if (r2.status !== 200) { problems.push(`Manager could not override the credit check for ${p.name}: ${r2.body?.error}`); return null; }
      return { v: r2.body, doc: recordSale(r2.body, partyKey, lines) };
    }
    problems.push(`${op.name} could not bill ${p.name} on ${date}: ${msg}`);
    return null;
  }
  return null;
}

/** One shop's money is taken by one person at a time (two counters taking the same shop's cash at the same moment
 *  would each see the other's bills as still pending; Stockwell refuses the second, which the operator then redoes). */
const tills = new Map<string, Promise<unknown>>();
function oneAtATime<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (tills.get(key) ?? Promise.resolve()).then(fn, fn);
  tills.set(key, run.catch(() => undefined));
  return run;
}

/** Money in. Cash to the cash box, UPI and cheques to the bank, set against bills as the shop says. */
async function receive(op: Staff, date: string, partyKey: string, mode: 'cash' | 'upi' | 'cheque', amount: 'oldest-bill' | 'all-due' | number, chequeNo?: string, retry = true): Promise<any> {
  const pid = id.party.get(partyKey)!;
  // Only bills the test's own books already hold: a bill another counter is saving for this shop at this very moment
  // can be in Stockwell a moment before the test notes it, and a payment set against it then would look, to the test,
  // like money paid against nothing (the test's race, not Stockwell's).
  const known = new Set(w.bills(partyKey).map((b) => b.ref));
  const pending = (await ok(op.token, 'GET', `/api/reports/pending-bills/${pid}?asOf=${date}`) as any[]).filter((b) => b.pending > 0 && known.has(b.ref));
  if (!pending.length && typeof amount !== 'number') return null;
  const sorted = pending.sort((a, b) => (a.bill_date < b.bill_date ? -1 : a.bill_date > b.bill_date ? 1 : 0));
  let total: number;
  let allocs: { ref: string; amount: number }[];
  if (amount === 'oldest-bill') { total = sorted[0].pending; allocs = [{ ref: sorted[0].ref, amount: total }]; }
  else if (amount === 'all-due') { total = sorted.reduce((a, b) => a + b.pending, 0); allocs = sorted.map((b) => ({ ref: b.ref, amount: b.pending })); }
  else {
    total = amount; allocs = [];
    let left = amount;
    for (const b of sorted) { if (!left) break; const t = Math.min(left, b.pending); allocs.push({ ref: b.ref, amount: t }); left -= t; }
  }
  if (total <= 0) return null;
  const account = mode === 'cash' ? 'Cash' : 'SBI Current A/c';
  const r = await req(op.token, 'POST', '/api/vouchers', {
    type: 'receipt', date, accountId: id.ledger.get(account),
    ...(mode === 'cheque' ? { chequeNo, chequeDate: date, bankName: 'SBI' } : {}),
    narration: mode === 'upi' ? 'UPI' : mode === 'cheque' ? `Cheque ${chequeNo}` : 'Cash',
    entries: [{ ledgerId: pid, amount: total, bills: allocs.map((a) => ({ ref: a.ref, amount: a.amount, kind: 'agst' })) }],
  });
  if (r.status !== 200) {
    // Someone else took a payment from the same shop a moment ago: open the bills again and redo it.
    if (retry && /has only .* pending/.test(r.body?.error ?? '')) {
      w.refused.push({ date, who: op.name, what: `receipt from ${nameOfParty(partyKey)}`, why: r.body.error });
      return receive(op, date, partyKey, mode, amount, chequeNo, false);
    }
    problems.push(`${op.name}: receipt from ${nameOfParty(partyKey)} refused: ${r.body?.error}`);
    return null;
  }
  w.post(nameOfParty(partyKey), -total); w.post(account, total);
  const allocated = allocs.reduce((a, x) => a + x.amount, 0);
  const s = w.settle(partyKey, -allocated, allocs.map((a) => a.ref));
  if (s.onAccount) problems.push(`${r.body.number}: Stockwell let ${nameOfParty(partyKey)} pay ₹${-s.onAccount / 100} more against bills than the test's books show pending`);
  // Money beyond the bills stays on account (an advance), as a bill of its own.
  if (total > allocated) w.raise(partyKey, { ref: r.body.number, date, due: date, amount: -(total - allocated) });
  return { v: r.body, allocs, total };
}

async function returnGoods(op: Staff, date: string, ev: Extract<Event, { kind: 'return' }>) {
  const it = itemSpec.get(ev.item)!;
  const pid = id.party.get(ev.party)!;
  // The bill it came on: the shop's latest bill with at least that much of the item, if it is in these books (a return
  // against a bill cannot send back more than the bill had; otherwise it goes without a bill).
  const sales = (await ok(op.token, 'GET', `/api/vouchers?type=sales&ledgerId=${pid}&to=${date}`) as any[]).filter((v) => !v.cancelled);
  let against: any = null;
  for (const s of sales.sort((a, b) => b.id - a.id)) {
    const full = await ok(op.token, 'GET', `/api/vouchers/${s.id}`);
    const had = (full.lines as any[]).filter((l) => l.item_id === id.item.get(ev.item)).reduce((n, l) => n + l.qty + (l.free_qty || 0), 0);
    if (had >= ev.qty) { against = full; break; }
  }
  const rate = against ? (against.lines as any[]).find((l) => l.item_id === id.item.get(ev.item)).rate : rates.get(ev.item)!;
  const line: Record<string, unknown> = { itemId: id.item.get(ev.item), qty: ev.qty, rate, freeQty: 0, godownId: id.ledger.get('godown:Damaged & Expiry') };
  if (it.shelfDays) {
    // The batch printed on the pack: the oldest one of this item.
    const batches = await ok(op.token, 'GET', `/api/items/${id.item.get(ev.item)}/batches?asOf=${date}`) as any[];
    if (batches.length) line.batchId = batches.sort((a, b) => a.id - b.id)[0].id;
  }
  const r = await req(op.token, 'POST', '/api/vouchers', {
    type: 'credit_note', date, partyId: pid, narration: `${ev.reason} - ${ev.qty} ${it.name}`, lines: [line],
    ...(against ? { againstRef: against.number } : {}),
  });
  if (r.status !== 200) { problems.push(`${op.name}: credit note for ${nameOfParty(ev.party)} (${ev.reason} ${it.name}) refused: ${r.body?.error}`); return null; }
  const doc = recordInvoice('credit_note', r.body, ev.party, [{ item: it, qty: ev.qty, free: 0, rate, disc: 0, gst: it.gst }]);
  // Against the bill while it is pending; the rest (or all, with no bill) stays on account.
  const s = w.settle(ev.party, -doc.bill.total, against ? [against.number] : []);
  if (s.onAccount) w.raise(ev.party, { ref: r.body.number, date, due: date, amount: s.onAccount });
  return r.body;
}

async function purchase(m: Staff, date: string, ev: Extract<Event, { kind: 'purchase' }>) {
  const s = supplierSpec.get(ev.supplier)!;
  const lines: Line[] = [];
  const payload: any = {
    type: 'purchase', date, partyId: id.party.get(ev.supplier), refNo: ev.billNo, refDate: date, lines: [],
    ...(ev.freight ? { charges: [{ ledgerId: id.ledger.get('Freight Inward'), amount: ev.freight }] } : {}),
  };
  const items = await ok(m.token, 'GET', '/api/items') as any[];
  for (const l of ev.lines) {
    const it = itemSpec.get(l.item)!;
    const cur = items.find((x) => x.id === id.item.get(l.item));
    const qty = l.cases * it.caseOf;
    // Cases on the supplier's bill, at the case rate (the alternate unit).
    payload.lines.push({
      itemId: id.item.get(l.item), qty: l.cases, unit: 'alt', rate: cur.purchase_rate * it.caseOf, freeQty: 0,
      ...(it.shelfDays ? { batchNo: `${ev.billNo.replace(/\W/g, '')}-${it.key}`, mfgDate: addDays(date, -1), expiryDate: addDays(date, it.shelfDays) } : {}),
    });
    lines.push({ item: it, qty, free: 0, rate: cur.purchase_rate, disc: 0, gst: it.gst });
  }
  const r = await req(m.token, 'POST', '/api/vouchers', payload);
  if (r.status !== 200) { problems.push(`${m.name}: purchase ${ev.billNo} from ${s.name} refused: ${r.body?.error}`); return null; }
  return recordInvoice('purchase', r.body, ev.supplier, lines, ev.freight ?? 0);
}

async function payOut(m: Staff, date: string, supplierKey: string) {
  const sid = id.party.get(supplierKey)!;
  // Pay the bills that are due by today (the C&F wants them on time); later ones wait.
  const pending = (await ok(m.token, 'GET', `/api/reports/pending-bills/${sid}?asOf=${date}`) as any[]).filter((b) => b.pending < 0 && b.due_date <= addDays(date, 3));
  if (!pending.length) return null;
  const total = pending.reduce((a, b) => a - b.pending, 0);
  const r = await req(m.token, 'POST', '/api/vouchers', {
    type: 'payment', date, accountId: id.ledger.get('SBI Current A/c'), narration: 'NEFT',
    entries: [{ ledgerId: sid, amount: total, bills: pending.map((b) => ({ ref: b.ref, amount: -b.pending, kind: 'agst' })) }],
  });
  if (r.status !== 200) { problems.push(`${m.name}: payment to ${nameOfParty(supplierKey)} refused: ${r.body?.error}`); return null; }
  w.post(nameOfParty(supplierKey), total); w.post('SBI Current A/c', -total);
  const s = w.settle(supplierKey, total, pending.map((b) => b.ref));
  if (s.onAccount) problems.push(`Payment ${r.body.number}: more paid against bills than the test's books show pending`);
  return r.body;
}

// ----- the month -----
const receipts = new Map<string, any>();
const salesByDay = new Map<string, any[]>();
const today = { date: '' };

async function runEvent(who: Staff, date: string, ev: Event) {
  switch (ev.kind) {
    case 'order': {
      const r = await sell(who, date, ev.party, ev.lines, ev.vehicle ? { vehicle: ev.vehicle, distance: partySpec.get(ev.party)!.state === '21' ? 30 : 450 } : {});
      if (r) salesByDay.set(date, [...(salesByDay.get(date) ?? []), r.v]);
      if (r && ev.paidCash) await oneAtATime(ev.party, () => receive(who, date, ev.party, 'cash', r.doc.bill.total));
      return;
    }
    // A return is set against the shop's bills too: the same counter rule as money in, so the test's own books see
    // the two in the order Stockwell saved them.
    case 'return': await oneAtATime(ev.party, () => returnGoods(who, date, ev)); return;
    case 'pay-in': {
      const r = await oneAtATime(ev.party, () => receive(who, date, ev.party, ev.mode, ev.amount, ev.chequeNo));
      if (r && ev.bounces) receipts.set(ev.bounces, { ...r, party: ev.party });
      return;
    }
    case 'purchase': await purchase(who, date, ev); return;
    case 'pay-out': await payOut(who, date, ev.supplier); return;
    case 'expense': {
      const account = ev.mode === 'cash' ? 'Cash' : 'SBI Current A/c';
      const r = await req(who.token, 'POST', '/api/vouchers', { type: 'payment', date, accountId: id.ledger.get(account), narration: ev.narration, entries: [{ ledgerId: id.ledger.get(ev.ledger), amount: ev.amount }] });
      if (r.status !== 200) { problems.push(`${who.name}: ${ev.ledger} payment refused: ${r.body?.error}`); return; }
      w.post(ev.ledger, ev.amount); w.post(account, -ev.amount);
      return;
    }
    case 'cash-deposit': {
      // Keep ₹5,000 in the cash box, bank the rest.
      const cash = (await ok(who.token, 'GET', `/api/ledgers/${id.ledger.get('Cash')}`), (await ok(who.token, 'GET', `/api/ledgers?asOf=${date}`) as any[]).find((l) => l.name === 'Cash').balance);
      const amount = Math.floor((cash - 500000) / 10000) * 10000;
      if (amount <= 0) return;
      const r = await req(who.token, 'POST', '/api/vouchers', { type: 'contra', date, accountId: id.ledger.get('Cash'), narration: 'Cash deposited', entries: [{ ledgerId: id.ledger.get('SBI Current A/c'), amount }] });
      if (r.status !== 200) { problems.push(`${who.name}: cash deposit refused: ${r.body?.error}`); return; }
      w.post('Cash', -amount); w.post('SBI Current A/c', amount);
      return;
    }
    case 'mrp-change': {
      const cur = await ok(who.token, 'GET', `/api/items/${id.item.get(ev.item)}`);
      await ok(who.token, 'PUT', `/api/items/${id.item.get(ev.item)}`, { mrp: ev.mrp, sale_rate: ev.sale, purchase_rate: ev.purchase, rev: cur.rev });
      return;
    }
    case 'transport-bill': {
      const s = supplierSpec.get(ev.supplier)!;
      const r = await req(who.token, 'POST', '/api/vouchers', {
        type: 'journal', date, narration: `Bill ${ev.billNo} for October deliveries`,
        entries: [{ ledgerId: id.ledger.get('Freight Outward'), amount: ev.amount }, { ledgerId: id.party.get(ev.supplier), amount: -ev.amount, bills: [{ ref: ev.billNo, amount: ev.amount, kind: 'new' }] }],
      });
      if (r.status !== 200) { problems.push(`${who.name}: transporter's bill refused: ${r.body?.error}`); return; }
      w.post('Freight Outward', ev.amount); w.post(s.name, -ev.amount);
      w.raise(ev.supplier, { ref: ev.billNo, date, due: addDays(date, s.creditDays), amount: -ev.amount });
      return;
    }
    case 'late-entry': {
      const d = addDays(date, -ev.daysLate);
      const first = await req(who.token, 'POST', '/api/vouchers', { type: 'sales', date: d, partyId: id.party.get(ev.party), lines: [] });
      // An operator may go back 3 days only; older bills go to the Manager.
      const allowed = ev.daysLate <= 3;
      if (who.role === 'operator' && !allowed && first.status !== 403) problems.push(`An operator could enter a bill ${ev.daysLate} days back (status ${first.status}: ${first.body?.error})`);
      const r = await sell(allowed || who.role !== 'operator' ? who : staff.mina, d, ev.party, ev.lines);
      if (!r) problems.push(`Late bill for ${nameOfParty(ev.party)} dated ${d} could not be entered`);
      return;
    }
    case 'wrong-party': {
      const wrong = await sell(who, date, ev.wrongParty, ev.lines);
      if (!wrong) return;
      // The operator cannot cancel: the Manager does.
      const c1 = await req(who.token, 'POST', `/api/vouchers/${wrong.v.id}/cancel`);
      if (who.role === 'operator' && c1.status !== 403) problems.push(`An operator could cancel a bill (status ${c1.status})`);
      if (c1.status !== 200) await ok(staff.mina.token, 'POST', `/api/vouchers/${wrong.v.id}/cancel`);
      reverseDoc(wrong.doc);
      await sell(who, date, ev.party, ev.lines);
      return;
    }
    case 'double-edit': {
      // Ravi and Sonu both open the same bill from this morning and change the quantity of its first line.
      const first = (salesByDay.get(date) ?? [])[0];
      if (!first) return;
      const [p1, p2] = onCloud && date < addDays(todayISO(), -3) ? [staff.papa, staff.mina] : [staff.ravi, staff.sonu];
      const v = await ok(p1.token, 'GET', `/api/vouchers/${first.id}`);
      const base = { type: 'sales', date: v.date, partyId: v.party_id, salesman: v.salesman, rev: v.rev,
        lines: (v.lines as any[]).map((l) => ({ itemId: l.item_id, qty: l.qty, rate: l.rate, discountPct: l.discount_pct, batchId: l.batch_id })) };
      const a = { ...base, lines: base.lines.map((l, i) => (i === 0 ? { ...l, qty: l.qty + 1, batchId: undefined } : l)) };
      const b = { ...base, lines: base.lines.map((l, i) => (i === 0 ? { ...l, qty: l.qty + 2, batchId: undefined } : l)) };
      const [ra, rb] = await Promise.all([req(p1.token, 'PUT', `/api/vouchers/${first.id}`, a), req(p2.token, 'PUT', `/api/vouchers/${first.id}`, b)]);
      const wins = [ra, rb].filter((x) => x.status === 200);
      if (wins.length !== 1) { problems.push(`Two people changed ${v.number} at once: ${wins.length} saves went through (${ra.status}/${rb.status}: ${ra.body?.error ?? ''} ${rb.body?.error ?? ''})`); }
      const doc = w.docs.find((d) => d.id === first.id)!;
      const won = ra.status === 200 ? a : rb.status === 200 ? b : null;
      if (won) {
        // Put the old bill back out of the test's books and the new one in.
        const pend = w.bills(doc.party).find((x) => x.ref === doc.number);
        const paid = pend ? doc.bill.total - pend.amount : doc.bill.total;
        reverseDoc(doc);
        w.docs.splice(w.docs.indexOf(doc), 1);
        const lines: Line[] = won.lines.map((l: any) => { const item = itemSpec.get(keyOfItem(l.itemId))!; return { item, qty: l.qty, free: schemeFree(item, l.qty), rate: l.rate, disc: l.discountPct ?? 0, gst: item.gst }; });
        const saved = ra.status === 200 ? ra.body : rb.body;
        recordInvoice('sales', saved, doc.party, lines);
        if (paid) w.settle(doc.party, -paid, [doc.number]);
      }
      return;
    }
    case 'month-end': {
      // Expired and damaged dairy goes back to Parag for credit (a debit note at the purchase rate).
      const lines: any[] = [];
      const used: Line[] = [];
      for (const it of ds.items.filter((x) => x.brand === 'Parag' && x.shelfDays)) {
        const cur = await ok(who.token, 'GET', `/api/items/${id.item.get(it.key)}`);
        for (const godownId of [1, id.ledger.get('godown:Damaged & Expiry')!]) {
          const batches = await ok(who.token, 'GET', `/api/items/${id.item.get(it.key)}/batches?asOf=${date}&godownId=${godownId}`) as any[];
          for (const b of batches) {
            const q = b.qty ?? 0;
            if (q <= 0 || (godownId === 1 && !(b.expiry_date && b.expiry_date < date))) continue;
            lines.push({ itemId: id.item.get(it.key), qty: q, rate: cur.purchase_rate, freeQty: 0, batchId: b.id, godownId });
            used.push({ item: it, qty: q, free: 0, rate: cur.purchase_rate, disc: 0, gst: it.gst });
          }
        }
      }
      if (!lines.length) return;
      const r = await req(who.token, 'POST', '/api/vouchers', { type: 'debit_note', date, partyId: id.party.get('sup-pg'), narration: 'Expired and damaged stock returned for claim', lines });
      if (r.status !== 200) { problems.push(`${who.name}: debit note for expired stock to Parag refused: ${r.body?.error}`); return; }
      const doc = recordInvoice('debit_note', r.body, 'sup-pg', used);
      w.raise('sup-pg', { ref: r.body.number, date, due: date, amount: doc.bill.total });
      log.push(`Month end: ${lines.length} expired/damaged batches returned to Parag, ₹${doc.bill.total / 100}`);
      return;
    }
  }
}

describe('a month at Shree Jagannath Distributors', () => {
  beforeAll(async () => {
    const c = ds.company;
    if (onCloud) {
      // SIM_BASE: a Stockwell Cloud already running (tests/sim/serve.ts keeps one up for people to try afterwards).
      srv = process.env.SIM_BASE ? { base: process.env.SIM_BASE, dir: '', call: async () => null, newPage: async () => { throw new Error('no'); }, close: async () => {} } : await startServer({ name: 'sim-month', company: c.name });
      staff.papa.name = CLOUD_OWNER.name; staff.papa.password = CLOUD_OWNER.password;
    } else {
      vi.useFakeTimers({ toFake: ['Date'] });
      at(EVE, '18:00');
      ctx = await buildApp({ dbPath: process.env.SIM_DB || ':memory:' });
      // The Owner sets up the company and the staff's logins on the evening before.
      await ok(null, 'POST', '/api/users', { name: staff.papa.name, role: 'owner', password: staff.papa.password });
    }
    staff.papa.token = (await ok(null, 'POST', '/api/login', { name: staff.papa.name, password: staff.papa.password })).token;
    const T = staff.papa.token;
    for (const s of [staff.mina, ...operators]) await ok(T, 'POST', '/api/users', { name: s.name, role: s.role, password: s.password });
    await ok(T, 'PUT', '/api/company', {
      name: c.name, gstin: c.gstin, address: c.address, city: c.city, pincode: c.pincode, phone: c.phone, upi_id: c.upi_id, udyam_no: c.udyam_no,
      books_from: c.booksFrom, ewb_threshold: c.ewbThresholdRupees * 100, msme_interest_rate: 19.5,
    });
    const groups = await ok(T, 'GET', '/api/groups') as any[];
    const g = (n: string) => groups.find((x) => x.name === n).id;
    const units = await ok(T, 'GET', '/api/units') as any[];
    const pcs = units.find((u) => u.symbol === 'Pcs').id;
    const caseU = units.find((u) => u.symbol === 'Case').id;
    for (const l of await ok(T, 'GET', '/api/ledgers') as any[]) id.ledger.set(l.name, l.id);
    const godown = await ok(T, 'POST', '/api/godowns', { name: 'Damaged & Expiry' });
    id.ledger.set('godown:Damaged & Expiry', godown.id);
    // Money: the bank and cash as on 31 Oct, everything else balanced into Capital.
    const bank = await ok(T, 'POST', '/api/ledgers', { name: 'SBI Current A/c', group_id: g('Bank Accounts'), opening: ds.openingBank });
    id.ledger.set(bank.name, bank.id);
    await ok(T, 'PUT', `/api/ledgers/${id.ledger.get('Cash')}`, { opening: ds.openingCash });
    w.post('Cash', ds.openingCash); w.post('SBI Current A/c', ds.openingBank);
    for (const [name, group] of [['Freight Inward', 'Direct Expenses'], ['Freight Outward', 'Indirect Expenses'], ['Godown Rent', 'Indirect Expenses'], ['Vehicle Fuel', 'Indirect Expenses'],
      ['Staff Welfare', 'Indirect Expenses'], ['Electricity', 'Indirect Expenses'], ['Bank Charges', 'Indirect Expenses'], ['Cheque Bounce Charges', 'Indirect Incomes']] as const) {
      const l = await ok(T, 'POST', '/api/ledgers', { name, group_id: g(group), ...(name === 'Freight Inward' ? { assessable: 1 } : {}) });
      id.ledger.set(name, l.id);
    }
    for (const s of ds.salesmen) await ok(T, 'POST', '/api/salesmen', { name: s });
    for (const p of ds.parties) {
      const l = await ok(T, 'POST', '/api/ledgers', {
        name: p.name, group_id: g('Sundry Debtors'), gstin: p.gstin, state_code: p.state, city: p.city, pincode: p.state === '21' ? '751001' : p.state === '19' ? '711101' : '530001',
        address: `${p.beat}, ${p.city}`, phone: p.phone, credit_days: p.creditDays, credit_limit: p.creditLimit, beat: p.beat, salesman: p.salesman, msme_buyer: p.msmeBuyer ? 1 : 0, opening: p.opening,
        // October's unpaid bills, one by one, as Tally keeps them (typed in, since there is no Tally export).
        opening_bills: p.openingBills.map((b) => ({ ref: b.ref, date: b.date, amount: b.amount })),
      });
      id.party.set(p.key, l.id);
      w.post(p.name, p.opening);
      for (const b of p.openingBills) w.raise(p.key, { ref: b.ref, date: b.date, due: addDays(b.date, p.creditDays), amount: b.amount });
    }
    for (const s of ds.suppliers) {
      const l = await ok(T, 'POST', '/api/ledgers', { name: s.name, group_id: g('Sundry Creditors'), gstin: s.gstin, state_code: s.state, city: s.city, pincode: s.state === '21' ? '751010' : '411001', credit_days: s.creditDays, msme_supplier: s.msme ? 1 : 0, udyam_no: s.msme ? 'UDYAM-OD-19-0099887' : '', opening: s.opening });
      id.party.set(s.key, l.id);
      w.post(s.name, s.opening);
      w.raise(s.key, { ref: 'Opening', date: EVE, due: EVE, amount: s.opening });
    }
    const sg = new Map<string, number>();
    let stockValue = 0;
    for (const it of ds.items) {
      if (!sg.has(it.group)) sg.set(it.group, (await ok(T, 'POST', '/api/stock-groups', { name: it.group })).id);
      const qty = it.openingCases * it.caseOf;
      const value = qty * it.purchase;
      stockValue += value;
      const row = await ok(T, 'POST', '/api/items', {
        name: it.name, unit_id: pcs, alt_unit_id: caseU, alt_conv: it.caseOf, stock_group_id: sg.get(it.group), hsn: it.hsn, gst_rate: it.gst, taxability: it.taxability,
        mrp: it.mrp, sale_rate: it.sale, purchase_rate: it.purchase, track_batch: it.shelfDays ? 1 : 0, reorder_level: it.caseOf,
        ...(it.scheme ? { scheme_buy: it.scheme[0], scheme_free: it.scheme[1] } : {}),
        opening_qty: qty, opening_value: value, ...(it.shelfDays ? { opening_batch_no: 'OCT-STOCK', opening_expiry: addDays(EVE, Math.max(3, Math.floor(it.shelfDays / 2))) } : {}),
      });
      id.item.set(it.key, row.id);
      w.move(it.key, qty);
      w.cost.set(it.key, { qty, value });
    }
    // Capital balances the opening: what the firm owns less what it owes.
    const owe = [...w.bal.values()].reduce((a, b) => a + b, 0) + stockValue;
    await ok(T, 'POST', '/api/ledgers', { name: 'Proprietor Capital', group_id: g('Capital Account'), opening: -owe });
    w.post('Proprietor Capital', -owe);
    log.push(`Opening: stock ₹${(stockValue / 100).toFixed(2)}, capital ₹${(owe / 100).toFixed(2)}`);
  }, 120_000);

  afterAll(async () => {
    if (!onCloud) vi.useRealTimers();
    await srv?.close();
    const out = process.env.SIM_REPORT;
    if (out) fs.writeFileSync(out, JSON.stringify({ problems, refused: w.refused, shortages: w.shortages, log }, null, 1));
  });

  it('runs every working day of November with five people at once, and the books agree each evening', async () => {
    for (const day of ds.days) {
      today.date = day.date;
      at(day.date, '09:30');
      for (const s of Object.values(staff)) s.token = (await ok(null, 'POST', '/api/login', { name: s.name, password: s.password })).token;
      // Before the shop opens, the Manager changes prices that change today.
      for (const ev of day.events.filter((e) => e.kind === 'mrp-change')) await runEvent(staff.mina, day.date, ev);
      await refreshRates(staff.ravi.token);
      at(day.date, '10:30');
      // The day's work, split the way the shop splits it: counter and salesman orders, returns and payments
      // go to the three operators by turn; purchases, supplier payments, expenses and the bank go to the Manager.
      const queues: Event[][] = [[], [], [], []];
      let turn = 0;
      for (const ev of day.events) {
        if (ev.kind === 'mrp-change' || ev.kind === 'month-end' || ev.kind === 'double-edit') continue;
        if (['purchase', 'pay-out', 'expense', 'cash-deposit', 'transport-bill'].includes(ev.kind)) queues[3].push(ev);
        else queues[turn++ % 3].push(ev);
      }
      // Purchases first thing (the van arrives in the morning), cash goes to the bank at the end.
      queues[3].sort((a, b) => (a.kind === 'cash-deposit' ? 1 : 0) - (b.kind === 'cash-deposit' ? 1 : 0) || (a.kind === 'purchase' ? -1 : 0) - (b.kind === 'purchase' ? -1 : 0));
      // On the cloud, days more than 3 back are past what a Billing operator may enter: the Owner and Manager do them.
      const people = onCloud && day.date < addDays(todayISO(), -3) ? [staff.papa, staff.mina, staff.papa, staff.mina] : [...operators, staff.mina];
      const deposit = queues[3].filter((e) => e.kind === 'cash-deposit');
      queues[3] = queues[3].filter((e) => e.kind !== 'cash-deposit');
      await Promise.all(queues.map(async (q, i) => { for (const ev of q) await runEvent(people[i], day.date, ev); }));
      for (const ev of day.events.filter((e) => e.kind === 'double-edit')) await runEvent(staff.ravi, day.date, ev);
      for (const ev of day.events.filter((e) => e.kind === 'month-end')) await runEvent(staff.mina, day.date, ev);
      // A cheque that bounced today: the bank returns it, the Manager marks it and charges the shop ₹500.
      const bounced = receipts.get(day.date);
      if (bounced) {
        at(day.date, '16:00');
        const b = await req(staff.mina.token, 'POST', `/api/vouchers/${bounced.v.id}/bounce`, { date: day.date });
        if (b.status !== 200) problems.push(`Bounce refused: ${b.body?.error}`);
        else {
          const name = nameOfParty(bounced.party);
          w.post(name, bounced.total); w.post('SBI Current A/c', -bounced.total);
          for (const a of bounced.allocs) w.raise(bounced.party, { ref: a.ref, date: '', due: '', amount: a.amount });
          // Merge back into the reopened bills.
          const merged = new Map<string, any>();
          for (const x of w.bills(bounced.party)) { const m = merged.get(x.ref); if (m) m.amount += x.amount; else merged.set(x.ref, { ...x }); }
          w.open.set(bounced.party, [...merged.values()].filter((x) => x.amount));
          const ch = await req(staff.mina.token, 'POST', '/api/vouchers', { type: 'journal', date: day.date, narration: 'Cheque bounce charges',
            entries: [{ ledgerId: id.party.get(bounced.party), amount: 50000 }, { ledgerId: id.ledger.get('Cheque Bounce Charges'), amount: -50000 }] });
          if (ch.status !== 200) problems.push(`Bounce charges journal refused: ${ch.body?.error}`);
          else { w.post(name, 50000); w.post('Cheque Bounce Charges', -50000); w.raise(bounced.party, { ref: ch.body.number, date: day.date, due: day.date, amount: 50000 }); }
          const bc = await req(staff.mina.token, 'POST', '/api/vouchers', { type: 'payment', date: day.date, accountId: id.ledger.get('SBI Current A/c'), narration: 'SBI return charges', entries: [{ ledgerId: id.ledger.get('Bank Charges'), amount: 35400 }] });
          if (bc.status === 200) { w.post('Bank Charges', 35400); w.post('SBI Current A/c', -35400); }
        }
      }
      at(day.date, '19:30');
      for (const ev of deposit) await runEvent(staff.mina, day.date, ev);

      // ----- the evening check: what Stockwell says against the test's books -----
      const ledgers = await ok(staff.papa.token, 'GET', `/api/ledgers?asOf=${day.date}`) as any[];
      for (const name of ['Cash', 'SBI Current A/c', 'Sales', 'Purchase', 'CGST', 'SGST', 'IGST']) {
        const got = ledgers.find((l) => l.name === name)?.balance ?? 0;
        if (got !== w.balance(name)) problems.push(`${day.date}: ${name} is ₹${got / 100} in Stockwell, ₹${w.balance(name) / 100} by hand`);
      }
      for (const p of [...ds.parties, ...ds.suppliers]) {
        const got = ledgers.find((l) => l.id === id.party.get(p.key))?.balance ?? 0;
        if (got !== w.balance(p.name)) problems.push(`${day.date}: ${p.name} balance is ₹${got / 100} in Stockwell, ₹${w.balance(p.name) / 100} by hand`);
      }
      const stock = await ok(staff.papa.token, 'GET', `/api/reports/stock-summary?asOf=${day.date}`) as any[];
      for (const it of ds.items) {
        const got = stock.find((s) => s.id === id.item.get(it.key))?.closing_qty;
        if (got !== w.qty(it.key)) problems.push(`${day.date}: stock of ${it.name} is ${got} in Stockwell, ${w.qty(it.key)} by hand`);
      }
      const drift = srv ? [] : totalsDiffer(ctx.books.db);
      if (drift.length) problems.push(`${day.date}: running totals differ from the vouchers: ${drift.slice(0, 3).join('; ')}`);
      const sold = (salesByDay.get(day.date) ?? []).length;
      log.push(`${day.date}: ${sold} bills; problems so far ${problems.length}`);
      if (problems.length > 60) break;
    }
    expect(problems.slice(0, 40)).toEqual([]);
  }, 600_000);

  it('keeps every sales bill number in one unbroken run', async () => {
    at(END, '20:00');
    staff.papa.token = (await ok(null, 'POST', '/api/login', { name: staff.papa.name, password: staff.papa.password })).token;
    const all = (await ok(staff.papa.token, 'GET', `/api/vouchers?type=sales&from=${START}&to=${END}`) as any[]);
    const seqs = all.map((v) => Number(String(v.number).split('/').pop())).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
  });

  it('closes the month with a Trial Balance that agrees, ledger by ledger', async () => {
    const tb = await ok(staff.papa.token, 'GET', `/api/reports/trial-balance?asOf=${END}`);
    expect(tb.totalDr).toBe(tb.totalCr);
    expect(tb.openingDiff).toBe(0);
    const ledgers = await ok(staff.papa.token, 'GET', `/api/ledgers?asOf=${END}`) as any[];
    const diff: string[] = [];
    for (const [name, bal] of w.bal) {
      const got = ledgers.find((l) => l.name === name)?.balance ?? 0;
      if (got !== bal) diff.push(`${name}: ₹${got / 100} vs ₹${bal / 100}`);
    }
    for (const l of ledgers) if (l.balance && !w.bal.has(l.name)) diff.push(`${l.name}: ₹${l.balance / 100} in Stockwell, nothing by hand`);
    expect(diff).toEqual([]);
  });

  it('values the closing stock at average cost, item by item', async () => {
    const stock = await ok(staff.papa.token, 'GET', `/api/reports/stock-summary?asOf=${END}`) as any[];
    const diff: string[] = [];
    for (const it of ds.items) {
      const s = stock.find((x) => x.id === id.item.get(it.key));
      const c = w.cost.get(it.key)!;
      const want = Math.round(w.qty(it.key) * (c.value / c.qty));
      if (s.closing_qty !== w.qty(it.key)) diff.push(`${it.name}: qty ${s.closing_qty} vs ${w.qty(it.key)}`);
      if (Math.abs(s.value - want) > 1) diff.push(`${it.name}: value ₹${s.value / 100} vs ₹${want / 100}`);
    }
    expect(diff).toEqual([]);
  });

  it('makes a GSTR-1 for November that matches the bills', async () => {
    const g = await ok(staff.papa.token, 'GET', `/api/gst/gstr1?period=${PERIOD}`);
    const j = g.json;
    const live = w.docs.filter((d) => !d.cancelled && (d.kind === 'sales' || d.kind === 'credit_note') && inPeriod(d));
    const sign = (d: Doc) => (d.kind === 'credit_note' ? -1 : 1);
    const r2 = (p: number) => Math.round(p) / 100;
    // B2B: every taxable invoice to a registered buyer, by GSTIN.
    const b2b = live.filter((d) => d.kind === 'sales' && d.registered && d.bill.lines.some((l) => l.gst > 0));
    const gotB2b = (j.b2b ?? []).flatMap((x: any) => x.inv.map((i: any) => ({ ctin: x.ctin, ...i })));
    expect(gotB2b.length).toBe(b2b.length);
    for (const d of b2b) {
      const inv = gotB2b.find((x: any) => x.inum === d.number);
      expect(inv, d.number).toBeTruthy();
      expect(inv.val).toBe(r2(d.bill.total));
      expect(inv.pos).toBe(d.state);
      const tx = d.bill.lines.filter((l) => l.gst > 0).reduce((a, l) => a + l.taxable, 0);
      expect(r2(Math.round(inv.itms.reduce((a: number, x: any) => a + x.itm_det.txval * 100, 0)))).toBe(r2(tx));
    }
    // B2C small, net of credit notes to unregistered shops, by rate.
    const b2cs = new Map<string, number>();
    for (const d of live.filter((x) => !x.registered)) for (const l of d.bill.lines.filter((x) => x.gst > 0)) {
      const k = `${d.state}|${l.gst}`;
      b2cs.set(k, (b2cs.get(k) ?? 0) + sign(d) * l.taxable);
    }
    for (const [k, v] of b2cs) {
      const [pos, rt] = k.split('|');
      const row = (j.b2cs ?? []).find((x: any) => x.pos === pos && x.rt === Number(rt));
      expect(row?.txval, `B2CS ${k}`).toBe(r2(v));
    }
    // Credit notes to registered shops.
    const cdnr = live.filter((d) => d.kind === 'credit_note' && d.registered && d.bill.lines.some((l) => l.gst > 0));
    expect((j.cdnr ?? []).flatMap((x: any) => x.nt).length).toBe(cdnr.length);
    // Table 8: exempt milk and paneer.
    const exempt = live.reduce((a, d) => a + sign(d) * d.bill.lines.filter((l) => l.gst === 0).reduce((x, l) => x + l.taxable, 0), 0);
    const gotExempt = (j.nil?.inv ?? []).reduce((a: number, x: any) => a + Math.round(x.expt_amt * 100) + Math.round(x.nil_amt * 100), 0);
    expect(gotExempt).toBe(exempt);
    // HSN summary: B2B and B2C together equal all supplies.
    const hsn = [...(j.hsn?.hsn_b2b ?? []), ...(j.hsn?.hsn_b2c ?? [])];
    const hsnTx = hsn.reduce((a: number, x: any) => a + Math.round(x.txval * 100), 0);
    const allTx = live.reduce((a, d) => a + sign(d) * d.bill.taxable, 0);
    expect(Math.abs(hsnTx - allTx)).toBeLessThanOrEqual(hsn.length);
    // Documents issued: every sales number, one cancelled.
    const sales = w.docs.filter((d) => d.kind === 'sales' && inPeriod(d));
    const docs = j.doc_issue.doc_det.find((x: any) => x.doc_num === 1).docs;
    expect(docs.reduce((a: number, x: any) => a + x.totnum, 0)).toBe(sales.length);
    expect(docs.reduce((a: number, x: any) => a + x.cancel, 0)).toBe(sales.filter((d) => d.cancelled).length);
    expect(g.problems).toEqual([]);
  });

  it('makes GSTR-3B figures that match the bills', async () => {
    const g = await ok(staff.papa.token, 'GET', `/api/gst/gstr3b?period=${PERIOD}`);
    const live = w.docs.filter((d) => !d.cancelled && inPeriod(d));
    const sum = (kinds: Doc['kind'][], f: (l: any) => number, pick: (l: any) => boolean) =>
      live.filter((d) => kinds.includes(d.kind)).reduce((a, d) => a + (d.kind === 'credit_note' || d.kind === 'debit_note' ? -1 : 1) * d.bill.lines.filter(pick).reduce((x, l) => x + f(l), 0), 0);
    const taxed = (l: any) => l.gst > 0;
    expect(g.outward.taxable).toBe(sum(['sales', 'credit_note'], (l) => l.taxable, taxed));
    expect(g.outward.cgst).toBe(sum(['sales', 'credit_note'], (l) => l.cgst, taxed));
    expect(g.outward.igst).toBe(sum(['sales', 'credit_note'], (l) => l.igst, taxed));
    expect(g.nilExempt.taxable).toBe(sum(['sales', 'credit_note'], (l) => l.taxable, (l) => !taxed(l)));
    expect(g.itc.cgst).toBe(sum(['purchase', 'debit_note'], (l) => l.cgst, taxed));
    expect(g.itc.igst).toBe(sum(['purchase', 'debit_note'], (l) => l.igst, taxed));
    // UHT milk and fresh milk bought from Maharashtra: exempt inward supply from another state (table 5).
    expect(g.inwardExempt.inter).toBe(sum(['purchase', 'debit_note'], (l) => l.taxable, (l) => !taxed(l) && l.item.brand === 'Parag'));
  });

  it('lists every bill over ₹50,000 for an e-Way Bill and makes a JSON the portal accepts', async () => {
    const list = await ok(staff.papa.token, 'GET', `/api/gst/eway-candidates?from=${START}&to=${END}`) as any[];
    // Rule 138: exempt goods on the bill (milk, paneer) do not count towards the ₹50,000.
    const want = w.docs.filter((d) => d.kind === 'sales' && !d.cancelled && d.bill.total - d.bill.lines.filter((l) => l.gst === 0).reduce((a, l) => a + l.taxable, 0) > 5000000).map((d) => d.number).sort();
    expect(list.map((x) => x.number).sort()).toEqual(want);
    const json = await ok(staff.papa.token, 'POST', '/api/gst/eway-json', { ids: list.map((x) => x.id) });
    for (const b of json.billLists) {
      const d = w.docs.find((x) => x.number === b.docNo)!;
      expect(b.fromGstin).toBe(ds.company.gstin);
      expect(b.toStateCode).toBe(Number(d.state));
      expect(b.totInvValue).toBe(d.bill.total / 100);
      expect(Math.round((b.totalValue + b.cgstValue + b.sgstValue + b.igstValue + b.otherValue) * 100)).toBe(d.bill.total);
      expect(b.vehicleNo).toMatch(/^OD02[A-Z]{2}\d{4}$/);
      expect(b.itemList.every((i: any) => String(i.hsnCode).length >= 4)).toBe(true);
    }
  });

  it('shows outstanding by party as the test\'s books do, and MSME alerts where payments are late', async () => {
    const out = await ok(staff.papa.token, 'GET', `/api/reports/outstanding?asOf=${END}&kind=receivable`);
    const rows = (Array.isArray(out) ? out : out.bills ?? out.rows) as any[];
    const by = new Map<number, number>();
    for (const r of rows) by.set(r.ledger_id, (by.get(r.ledger_id) ?? 0) + r.pending);
    const diff: string[] = [];
    for (const p of ds.parties) {
      const want = w.bills(p.key).reduce((a, b) => a + b.amount, 0);
      if (want > 0 && (by.get(id.party.get(p.key)!) ?? 0) !== want) diff.push(`${p.name}: ₹${(by.get(id.party.get(p.key)!) ?? 0) / 100} vs ₹${want / 100}`);
    }
    expect(diff).toEqual([]);
    const alerts = await ok(staff.papa.token, 'GET', `/api/reports/alerts?asOf=${END}`);
    // The transporter (an MSME) billed on 2 Nov at 15 days and was not paid: late from 18 Nov (s.43B(h)).
    expect(JSON.stringify(alerts)).toContain('Sri Ganesh Transport');
    // The hostel supplier buys from us as an MSME's customer: its October bills are past 45 days.
    const hostel = ds.parties.find((p) => p.msmeBuyer)!;
    const lateOld = w.bills(hostel.key).filter((b) => b.amount > 0 && addDays(b.date, Math.min(hostel.creditDays, 45)) < END).map((b) => b.ref).sort();
    expect((alerts.msmeReceivables as any[]).filter((b) => b.ledger_name === hostel.name && b.pending > 0).map((b) => b.ref).sort()).toEqual(lateOld);
    expect(lateOld.length).toBeGreaterThan(0);
  });

  it('splits the month\'s sales by salesman as the bills do', async () => {
    const rows = await ok(staff.papa.token, 'GET', `/api/reports/sales-by?by=salesman&from=${START}&to=${END}`) as any[];
    const want = new Map<string, number>();
    for (const d of w.docs.filter((x) => !x.cancelled && (x.kind === 'sales' || x.kind === 'credit_note'))) {
      const sm = partySpec.get(d.party)!.salesman;
      want.set(sm, (want.get(sm) ?? 0) + (d.kind === 'sales' ? 1 : -1) * d.bill.taxable);
    }
    const list = (Array.isArray(rows) ? rows : (rows as any).rows) as any[];
    for (const [sm, v] of want) {
      const r = list.find((x) => x.name === sm || x.salesman === sm);
      expect(r?.taxable ?? r?.amount ?? r?.value, sm).toBe(v);
    }
  });

  it('locks the month once the returns are filed, so nobody changes a filed bill by mistake', async () => {
    await ok(staff.papa.token, 'PUT', '/api/company', { lock_upto: END });
    const first = w.docs.find((d) => d.kind === 'sales' && !d.cancelled)!;
    const r = await req(staff.mina.token, 'POST', `/api/vouchers/${first.id}/cancel`);
    expect(r.status).toBe(400);
    expect(r.body.error).toContain('locked');
    await ok(staff.papa.token, 'PUT', '/api/company', { lock_upto: '' });
  });
});
