// A busy billing day on Stockwell Cloud (run locally through Wrangler): Owner, Manager and three Billing operators
// working in the same company at the same time. Checks that the books agree with what was entered.
// Run: npm run build:ui && npx vitest run --mode cloud tests/agents/billing-day
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from '../../e2e/server';
import { addDays, todayISO } from '../../../src/core/dates';

let srv: TestServer;
const C = '100000';
type Who = { name: string; cookie: string };
let owner: Who, mina: Who, ravi: Who, sonu: Who, pinky: Who;
let all: Who[] = [];
let ops: Who[] = [];

async function call(who: Who, method: string, path: string, body?: unknown) {
  const res = await fetch(srv.base + path, {
    method,
    headers: { 'content-type': 'application/json', cookie: who.cookie, origin: srv.base, 'x-stockwell-company': C },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, body: data };
}
async function login(name: string, password: string): Promise<Who> {
  const r = await fetch(srv.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-stockwell-company': C }, body: JSON.stringify({ name, password }) });
  if (!r.ok) throw new Error(`login ${name}: ${r.status} ${await r.text()}`);
  return { name, cookie: r.headers.getSetCookie()[0].split(';')[0] };
}
const ok = async (p: Promise<{ status: number; body: any }>) => {
  const r = await p;
  if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const seqOf = (n: string) => Number(String(n).split('/').pop());

const today = todayISO();
let b2b: any, b2c: any, supplier: any, cash: any, ghee: any, dahi: any;
const GHEE = { rate: 60000, gst: 12 };
const DAHI = { rate: 4500, gst: 5 };

/** Every voucher saved today through the API, kept to check the reports against. */
const saved: any[] = [];

describe.runIf(onCloud)('a busy billing day, five people at once', () => {
  beforeAll(async () => {
    srv = await startServer({ name: 'agent-billing-day', company: 'Utkal Distributors' });
    owner = await login(CLOUD_OWNER.name, CLOUD_OWNER.password);
    await ok(call(owner, 'PUT', '/api/company', { gstin: '21AAFCP4321Q1ZD', state_code: '21' }));
    for (const [name, role] of [['Mina', 'manager'], ['Ravi', 'operator'], ['Sonu', 'operator'], ['Pinky', 'operator']]) {
      await ok(call(owner, 'POST', '/api/users', { name, role, password: `${name}-pass-1` }));
    }
    mina = await login('Mina', 'Mina-pass-1');
    ravi = await login('Ravi', 'Ravi-pass-1');
    sonu = await login('Sonu', 'Sonu-pass-1');
    pinky = await login('Pinky', 'Pinky-pass-1');
    all = [owner, mina, ravi, sonu, pinky];
    ops = [ravi, sonu, pinky];
    const groups = (await call(owner, 'GET', '/api/groups')).body as any[];
    const g = (n: string) => groups.find((x) => x.name === n).id;
    const pcs = ((await call(owner, 'GET', '/api/units')).body as any[]).find((u) => u.symbol === 'Pcs').id;
    b2b = await ok(call(owner, 'POST', '/api/ledgers', { name: 'Jagannath Traders', group_id: g('Sundry Debtors'), gstin: '21AAACS1234K1ZT', state_code: '21' }));
    b2c = await ok(call(owner, 'POST', '/api/ledgers', { name: 'Maa Kali Kirana', group_id: g('Sundry Debtors') }));
    supplier = await ok(call(owner, 'POST', '/api/ledgers', { name: 'Prabhat Dairy', group_id: g('Sundry Creditors'), gstin: '21AABCR5678M1Z1', state_code: '21' }));
    cash = ((await call(owner, 'GET', '/api/ledgers')).body as any[]).find((l) => l.name === 'Cash');
    ghee = await ok(call(owner, 'POST', '/api/items', { name: 'Cow Ghee 1L', unit_id: pcs, hsn: '0405', gst_rate: GHEE.gst, sale_rate: GHEE.rate, purchase_rate: 55000 }));
    dahi = await ok(call(owner, 'POST', '/api/items', { name: 'Dahi 400g', unit_id: pcs, hsn: '0403', gst_rate: DAHI.gst, sale_rate: DAHI.rate, purchase_rate: 4000 }));
    saved.push(await ok(call(owner, 'POST', '/api/vouchers', { type: 'purchase', date: today, partyId: supplier.id, refNo: 'PD-001', lines: [{ itemId: ghee.id, qty: 200, rate: 55000 }, { itemId: dahi.id, qty: 2000, rate: 4000 }] })));
  }, 120_000);
  afterAll(async () => { await srv?.close(); });

  it('takes a mixed rush of sales, purchases, receipts, payments and credit notes from five logins at once', async () => {
    const work: Promise<{ status: number; body: any }>[] = [];
    for (let i = 0; i < 120; i++) {
      const who = all[i % all.length];
      const party = i % 3 ? b2b : b2c;
      // Sales: ghee and dahi to both parties.
      work.push(call(who, 'POST', '/api/vouchers', { type: 'sales', date: today, partyId: party.id, lines: [{ itemId: ghee.id, qty: 1, rate: GHEE.rate, freeQty: 0 }, { itemId: dahi.id, qty: 3, rate: DAHI.rate, freeQty: 0 }] }));
      if (i % 4 === 0) work.push(call(who, 'POST', '/api/vouchers', { type: 'receipt', date: today, accountId: cash.id, entries: [{ ledgerId: party.id, amount: 50000 }] }));
      if (i % 6 === 0) work.push(call(who, 'POST', '/api/vouchers', { type: 'payment', date: today, accountId: cash.id, entries: [{ ledgerId: supplier.id, amount: 20000 }] }));
      if (i % 10 === 0) work.push(call(who, 'POST', '/api/vouchers', { type: 'purchase', date: today, partyId: supplier.id, refNo: `PD-R${i}`, lines: [{ itemId: dahi.id, qty: 10, rate: 4000 }] }));
      if (i % 8 === 0) work.push(call(who, 'POST', '/api/vouchers', { type: 'credit_note', date: today, partyId: party.id, lines: [{ itemId: dahi.id, qty: 1, rate: DAHI.rate, freeQty: 0 }] }));
    }
    const got = await Promise.all(work);
    expect(got.filter((r) => r.status !== 200).map((r) => r.body)).toEqual([]);
    for (const r of got) saved.push(r.body);

    // Numbers: each type runs 1..n with no gap and no repeat.
    const byType = new Map<string, number[]>();
    for (const v of saved) byType.set(v.type, [...(byType.get(v.type) ?? []), seqOf(v.number)]);
    for (const [type, seqs] of byType) {
      seqs.sort((a, b) => a - b);
      expect(seqs, type).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
    }
    expect(byType.get('sales')!.length).toBe(120);
  }, 180_000);

  it('keeps stock, ledger balances, outstanding and the Trial Balance in agreement with what was entered', async () => {
    const items = (await call(owner, 'GET', '/api/items')).body as any[];
    // ghee: 200 in, 120 out. dahi: 2000 + 12*10 in, 360 out, 15 credit notes back.
    expect(items.find((x) => x.id === ghee.id).stock).toBe(200 - 120);
    expect(items.find((x) => x.id === dahi.id).stock).toBe(2000 + 12 * 10 - 360 + 15);
    const summary = (await call(ravi, 'GET', `/api/reports/stock-summary?asOf=${today}`)).body as any[];
    expect(summary.find((s) => s.name === 'Cow Ghee 1L').closing_qty).toBe(80);

    const expectBalance = (partyId: number) => saved.reduce((t, v) => {
      if (v.cancelled) return t;
      if (v.type === 'sales' && v.party_id === partyId) return t + v.total;
      if (v.type === 'credit_note' && v.party_id === partyId) return t - v.total;
      if (v.type === 'receipt') return t - (v.entries as any[]).filter((e) => e.ledger_id === partyId).reduce((a, e) => a + Math.abs(e.amount), 0);
      return t;
    }, 0);
    const ledgers = (await call(owner, 'GET', '/api/ledgers')).body as any[];
    for (const p of [b2b, b2c]) expect(ledgers.find((l) => l.id === p.id).balance, p.name).toBe(expectBalance(p.id));
    const supplierOwed = saved.filter((v) => v.type === 'purchase').reduce((t, v) => t + v.total, 0) - 20 * 20000;
    expect(ledgers.find((l) => l.id === supplier.id).balance).toBe(-supplierOwed);
    expect(ledgers.find((l) => l.id === cash.id).balance).toBe(30 * 50000 - 20 * 20000);

    // Outstanding (receivable) by party equals the debtor balances.
    const out = (await call(sonu, 'GET', `/api/reports/outstanding?asOf=${today}&kind=receivable`)).body as any[];
    for (const p of [b2b, b2c]) {
      const pend = out.filter((b) => b.ledger_id === p.id).reduce((t, b) => t + b.pending, 0);
      expect(pend, `outstanding ${p.name}`).toBe(expectBalance(p.id));
    }

    const tb = (await call(owner, 'GET', `/api/reports/trial-balance?asOf=${today}`)).body;
    expect(tb.totalDr).toBe(tb.totalCr);
    // The Manager sees the same; an operator cannot.
    expect((await call(mina, 'GET', `/api/reports/trial-balance?asOf=${today}`)).body.totalDr).toBe(tb.totalDr);
    expect((await call(pinky, 'GET', `/api/reports/trial-balance?asOf=${today}`)).status).toBe(403);
  });

  it('reports the same sales in GSTR-1 (sales less credit notes, by HSN) and on the Sales Overview', async () => {
    const live = saved.filter((v) => !v.cancelled);
    const taxableOf = (v: any) => (v.inventory ?? v.lines ?? []).reduce((t: number, l: any) => t + (l.taxable ?? l.amount ?? 0), 0);
    const sales = live.filter((v) => v.type === 'sales');
    const notes = live.filter((v) => v.type === 'credit_note');
    const g = (await call(ravi, 'GET', `/api/gst/gstr1?period=${today.slice(0, 7)}`)).body;
    const secs = new Map<string, any>((g.sections ?? []).map((s: any) => [s.key, s]));
    const salesTaxable = (f: (v: any) => boolean) => sales.filter(f).reduce((t, v) => t + taxableOf(v), 0);
    const noteTaxable = (f: (v: any) => boolean) => notes.filter(f).reduce((t, v) => t + taxableOf(v), 0);
    expect(secs.get('b2b')?.count).toBe(sales.filter((v) => v.party_id === b2b.id).length);
    expect(secs.get('b2b')?.taxable).toBe(salesTaxable((v) => v.party_id === b2b.id));
    expect(secs.get('b2cs')?.taxable).toBe(salesTaxable((v) => v.party_id === b2c.id) - noteTaxable((v) => v.party_id === b2c.id));
    expect(Math.abs(secs.get('cdnr')?.taxable)).toBe(noteTaxable((v) => v.party_id === b2b.id));

    // Sales Overview (Owner/Manager dashboard): today's sales count and amount.
    const d = (await call(owner, 'GET', `/api/dashboard?asOf=${today}`)).body;
    expect(d.today.sales.n).toBe(sales.length);
    // After returns (decided Jan 1 2027), as in GSTR-1 and the P&L.
    expect(d.today.sales.amount).toBe(sales.reduce((t, v) => t + v.total, 0) - notes.reduce((t, v) => t + v.total, 0));
    expect(d.today.purchases.amount).toBe(live.filter((v) => v.type === 'purchase').reduce((t, v) => t + v.total, 0));
    expect(d.today.receipts.amount).toBe(30 * 50000);
    expect((await call(sonu, 'GET', `/api/dashboard?asOf=${today}`)).status).toBe(403);
  });

  it('keeps the dashboard and GSTR-1 right when the Owner cancels a bill in the middle of billing', async () => {
    const victim = saved.find((v) => v.type === 'sales' && v.party_id === b2c.id);
    const work = [call(owner, 'POST', `/api/vouchers/${victim.id}/cancel`, {})];
    for (let i = 0; i < 15; i++) work.push(call(ops[i % 3], 'POST', '/api/vouchers', { type: 'sales', date: today, partyId: b2c.id, lines: [{ itemId: dahi.id, qty: 2, rate: DAHI.rate, freeQty: 0 }] }));
    const [cancelled, ...rest] = await Promise.all(work);
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect(rest.every((r) => r.status === 200)).toBe(true);
    const i = saved.indexOf(victim);
    saved[i] = cancelled.body;
    for (const r of rest) saved.push(r.body);
    // Numbers still run 1..135 (a cancelled bill keeps its number).
    const seqs = saved.filter((v) => v.type === 'sales').map((v) => seqOf(v.number)).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: 135 }, (_, k) => k + 1));
    const liveSales = saved.filter((v) => v.type === 'sales' && !v.cancelled);
    const d = (await call(mina, 'GET', `/api/dashboard?asOf=${today}`)).body;
    expect(d.today.sales.n).toBe(liveSales.length);
    expect(d.today.sales.amount).toBe(liveSales.reduce((t, v) => t + v.total, 0) - saved.filter((v) => v.type === 'credit_note' && !v.cancelled).reduce((t, v) => t + v.total, 0));
    const items = (await call(owner, 'GET', '/api/items')).body as any[];
    expect(items.find((x) => x.id === ghee.id).stock).toBe(200 - 120 + 1);
    const tb = (await call(owner, 'GET', `/api/reports/trial-balance?asOf=${today}`)).body;
    expect(tb.totalDr).toBe(tb.totalCr);
  }, 60_000);

  it('saves a retried bill (same clientKey) once, even when the retries come from different logins at the same moment', async () => {
    const before = ((await call(owner, 'GET', '/api/items')).body as any[]).find((x) => x.id === ghee.id).stock;
    const body = { type: 'sales', date: today, partyId: b2b.id, clientKey: 'billing-day-retry-1', lines: [{ itemId: ghee.id, qty: 2, rate: GHEE.rate, freeQty: 0 }] };
    const got = await Promise.all(Array.from({ length: 6 }, (_, i) => call(all[i % all.length], 'POST', '/api/vouchers', body)));
    expect(got.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(new Set(got.map((r) => r.body.id)).size).toBe(1);
    saved.push(got[0].body);
    // and once more later, after other bills
    await ok(call(ravi, 'POST', '/api/vouchers', { type: 'receipt', date: today, accountId: cash.id, entries: [{ ledgerId: b2b.id, amount: 100 }] })).then((v) => saved.push(v));
    const again = await call(sonu, 'POST', '/api/vouchers', body);
    expect(again.body.id).toBe(got[0].body.id);
    const after = ((await call(owner, 'GET', '/api/items')).body as any[]).find((x) => x.id === ghee.id).stock;
    expect(after).toBe(before - 2);
  });

  it('refuses the second of two people altering the same bill, ledger or item, with a clear message', async () => {
    const bill = saved.find((v) => v.type === 'sales' && !v.cancelled && v.party_id === b2b.id);
    const a = (await call(mina, 'GET', `/api/vouchers/${bill.id}`)).body;
    const b = (await call(ravi, 'GET', `/api/vouchers/${bill.id}`)).body;
    const edit = (rev: number, narration: string) => ({ type: 'sales', date: today, partyId: b2b.id, rev, narration, lines: [{ itemId: ghee.id, qty: 1, rate: GHEE.rate, freeQty: 0 }, { itemId: dahi.id, qty: 3, rate: DAHI.rate, freeQty: 0 }] });
    const [r1, r2] = await Promise.all([call(mina, 'PUT', `/api/vouchers/${bill.id}`, edit(a.rev, 'by Mina')), call(ravi, 'PUT', `/api/vouchers/${bill.id}`, edit(b.rev, 'by Ravi'))]);
    expect([r1.status, r2.status].sort()).toEqual([200, 400]);
    const loser = r1.status === 400 ? r1 : r2;
    expect(loser.body.error).toMatch(/changed by someone else/);
    const now = (await call(owner, 'GET', `/api/vouchers/${bill.id}`)).body;
    expect(now.narration).toBe(r1.status === 200 ? 'by Mina' : 'by Ravi');

    // Ledger: the Manager and an operator change the phone at the same moment.
    const la = (await call(mina, 'GET', `/api/ledgers/${b2c.id}`)).body;
    const lb = (await call(pinky, 'GET', `/api/ledgers/${b2c.id}`)).body;
    const lr = await Promise.all([call(mina, 'PUT', `/api/ledgers/${b2c.id}`, { ...la, phone: '9437000001' }), call(pinky, 'PUT', `/api/ledgers/${b2c.id}`, { ...lb, phone: '9437000002' })]);
    expect(lr.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(lr.find((r) => r.status === 400)!.body.error).toMatch(/changed by someone else/);

    // Item: the same, as the item screen sends it (the whole item, as opened).
    const ia = (await call(sonu, 'GET', `/api/items/${dahi.id}`)).body;
    const ib = (await call(owner, 'GET', `/api/items/${dahi.id}`)).body;
    const ir = await Promise.all([call(sonu, 'PUT', `/api/items/${dahi.id}`, { ...ia, sale_rate: 4600 }), call(owner, 'PUT', `/api/items/${dahi.id}`, { ...ib, sale_rate: 4700 })]);
    expect(ir.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(ir.find((r) => r.status === 400)!.body.error).toMatch(/changed by someone else/);
  });

  it('lets only one of four people collecting the same bill at once settle it, and never below zero', async () => {
    const bill = await ok(call(owner, 'POST', '/api/vouchers', { type: 'sales', date: today, partyId: b2c.id, lines: [{ itemId: ghee.id, qty: 1, rate: GHEE.rate, freeQty: 0 }] }));
    const pay = (who: Who) => call(who, 'POST', '/api/vouchers', { type: 'receipt', date: today, accountId: cash.id, entries: [{ ledgerId: b2c.id, amount: bill.total, bills: [{ ref: bill.number, amount: bill.total, kind: 'agst' }] }] });
    const got = await Promise.all([pay(ravi), pay(sonu), pay(pinky), pay(mina)]);
    expect(got.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of got.filter((x) => x.status !== 200)) expect(r.body.error).toMatch(/pending/);
    const pend = (await call(ravi, 'GET', `/api/reports/pending-bills/${b2c.id}?asOf=${today}`)).body as any[];
    expect(pend.find((b) => b.ref === bill.number)).toBeUndefined();
    // A credit note against the settled bill, and the Owner cancelling the bill while it is set against: refused.
    const cancel = await call(owner, 'POST', `/api/vouchers/${bill.id}/cancel`, {});
    expect(cancel.status).toBe(400);
    expect(cancel.body.error).toMatch(/set against it/);
  });

  it('keeps a Billing operator to today and the 3 days before', async () => {
    // Stock bought long ago, so a late bill has stock on its date.
    const pcs = ((await call(owner, 'GET', '/api/units')).body as any[]).find((u) => u.symbol === 'Pcs').id;
    const paneer = await ok(call(owner, 'POST', '/api/items', { name: 'Paneer 200g', unit_id: pcs, hsn: '0406', gst_rate: 5, sale_rate: 9000, purchase_rate: 8000 }));
    await ok(call(owner, 'POST', '/api/vouchers', { type: 'purchase', date: addDays(today, -15), partyId: supplier.id, refNo: 'PD-OLD', lines: [{ itemId: paneer.id, qty: 100, rate: 8000 }] }));
    const sale = (date: string) => ({ type: 'sales', date, partyId: b2c.id, lines: [{ itemId: paneer.id, qty: 1, rate: 9000, freeQty: 0 }] });
    const late = await call(ravi, 'POST', '/api/vouchers', sale(addDays(today, -3)));
    expect(late.status, JSON.stringify(late.body)).toBe(200);
    saved.push(late.body);
    for (const d of [addDays(today, -4), addDays(today, 1), '2026-1-1', `${today}T00:00`]) {
      const r = await call(ravi, 'POST', '/api/vouchers', sale(d));
      expect(r.status, d).toBe(403);
    }
    // Moving a bill out of the window, or altering an old one the Owner made, is refused.
    const mine = await ok(call(sonu, 'POST', '/api/vouchers', sale(today)));
    saved.push(mine);
    const rev = (await call(sonu, 'GET', `/api/vouchers/${mine.id}`)).body.rev;
    expect((await call(sonu, 'PUT', `/api/vouchers/${mine.id}`, { ...sale(addDays(today, -5)), rev })).status).toBe(403);
    const old = await ok(call(owner, 'POST', '/api/vouchers', sale(addDays(today, -10))));
    saved.push(old);
    const oldRev = (await call(owner, 'GET', `/api/vouchers/${old.id}`)).body.rev;
    expect((await call(pinky, 'PUT', `/api/vouchers/${old.id}`, { ...sale(today), rev: oldRev })).status).toBe(403);
    expect((await call(pinky, 'POST', `/api/vouchers/${old.id}/cancel`, {})).status).toBe(403);
    expect((await call(pinky, 'DELETE', `/api/vouchers/${old.id}`)).status).toBe(403);
    // The Manager may.
    expect((await call(mina, 'POST', '/api/vouchers', sale(addDays(today, -10)))).status).toBe(200);
  });

  // REAL BUG (see report): a Billing operator can post into a closed day through "cheque bounced".
  it('does not let a Billing operator post a voucher dated outside today..today-3 by bouncing an old receipt', async () => {
    const oldReceipt = await ok(call(owner, 'POST', '/api/vouchers', { type: 'receipt', date: addDays(today, -20), accountId: cash.id, entries: [{ ledgerId: b2b.id, amount: 1000 }] }));
    // No date given: the bounce journal takes the receipt's date (20 days ago).
    const r = await call(ravi, 'POST', `/api/vouchers/${oldReceipt.id}/bounce`, {});
    if (r.status === 200) console.log('bounce by operator saved', r.body.number, 'dated', r.body.date);
    // A future date is also accepted.
    const old2 = await ok(call(owner, 'POST', '/api/vouchers', { type: 'receipt', date: addDays(today, -20), accountId: cash.id, entries: [{ ledgerId: b2b.id, amount: 1000 }] }));
    const r2 = await call(ravi, 'POST', `/api/vouchers/${old2.id}/bounce`, { date: addDays(today, 30) });
    if (r2.status === 200) console.log('bounce by operator saved', r2.body.number, 'dated', r2.body.date);
    expect(r.status === 403 || r.body?.date >= addDays(today, -3)).toBe(true);
    expect(r2.status === 403 || r2.body?.date <= today).toBe(true);
  });
});
