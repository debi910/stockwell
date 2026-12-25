// FINAL QA (books): property-based testing with fast-check (npm, v4). Random streams of bills, returns, receipts,
// payments, journals, stock journals, and alterations, cancellations and deletions of earlier vouchers, across two
// financial years. After every stream the books must still hold together, recomputed here from the vouchers:
//   trial balance agrees on any date; Dr = Cr in every voucher; each ledger = opening + its entries; receivables =
//   Sundry Debtors and payables = Sundry Creditors, party by party; stock = opening + movements; running totals =
//   recomputation (src/server/totals.ts); GSTR-3B outward = GSTR-1; no request ever fails with a 500.
// fast-check is loaded from /tmp/tools/books/npm (installed there, not into package.json).
//   npx vitest run tests/agents/final/books/property.test.ts         (FC_RUNS=60 for more)
import { describe, expect, it } from 'vitest';
import { type Api, inProcess, ok, gstin, addDays } from './lib';
import { totalsDiffer } from '../../../../src/server/totals';
// @ts-ignore: a tool outside the repo, imported by path
import fc from '/tmp/tools/books/npm/node_modules/fast-check/lib/fast-check.js';

const RUNS = Number(process.env.FC_RUNS ?? 25);
const D0 = '2026-04-01';
const dateOf = (n: number) => addDays(D0, n);

type Op =
  | { k: 'sale'; party: number; lines: { item: number; qty: number; disc: number }[]; day: number }
  | { k: 'purchase'; sup: number; lines: { item: number; qty: number; disc: number }[]; day: number }
  | { k: 'receipt'; party: number; frac: number; day: number; bank: boolean }
  | { k: 'payment'; sup: number; frac: number; day: number }
  | { k: 'credit'; pick: number; qty: number; day: number }
  | { k: 'debit'; pick: number; qty: number; day: number }
  | { k: 'journal'; amount: number; day: number }
  | { k: 'contra'; amount: number; day: number }
  | { k: 'transfer'; item: number; qty: number; day: number }
  | { k: 'alter'; pick: number; qty: number; shift: number }
  | { k: 'alterMoney'; pick: number; frac: number; shift: number }
  | { k: 'bounce'; pick: number; after: number }
  | { k: 'cancel'; pick: number }
  | { k: 'delete'; pick: number };

const day = fc.integer({ min: 0, max: 420 });
const lines = fc.array(fc.record({ item: fc.integer({ min: 0, max: 2 }), qty: fc.integer({ min: 1, max: 30 }), disc: fc.constantFrom(0, 0, 2.5, 5) }), { minLength: 1, maxLength: 3 });
const op: fc.Arbitrary<Op> = fc.oneof(
  { weight: 6, arbitrary: fc.record({ k: fc.constant('sale' as const), party: fc.integer({ min: 0, max: 2 }), lines, day }) },
  { weight: 3, arbitrary: fc.record({ k: fc.constant('purchase' as const), sup: fc.integer({ min: 0, max: 1 }), lines, day }) },
  { weight: 4, arbitrary: fc.record({ k: fc.constant('receipt' as const), party: fc.integer({ min: 0, max: 2 }), frac: fc.constantFrom(0.3, 1, 1, 1.2), day, bank: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant('payment' as const), sup: fc.integer({ min: 0, max: 1 }), frac: fc.constantFrom(0.5, 1), day }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant('credit' as const), pick: fc.nat(), qty: fc.integer({ min: 1, max: 3 }), day }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant('debit' as const), pick: fc.nat(), qty: fc.integer({ min: 1, max: 3 }), day }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant('journal' as const), amount: fc.integer({ min: 1, max: 5_000_00 }), day }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant('contra' as const), amount: fc.integer({ min: 100, max: 50_000_00 }), day }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant('transfer' as const), item: fc.integer({ min: 0, max: 2 }), qty: fc.integer({ min: 1, max: 10 }), day }) },
  { weight: 3, arbitrary: fc.record({ k: fc.constant('alter' as const), pick: fc.nat(), qty: fc.integer({ min: -3, max: 5 }), shift: fc.integer({ min: -40, max: 40 }) }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant('alterMoney' as const), pick: fc.nat(), frac: fc.constantFrom(0.5, 0.9, 1.1, 2), shift: fc.integer({ min: -60, max: 60 }) }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant('bounce' as const), pick: fc.nat(), after: fc.integer({ min: 0, max: 20 }) }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant('cancel' as const), pick: fc.nat() }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant('delete' as const), pick: fc.nat() }) },
);

async function fresh(n: number) {
  const api = await inProcess(process.env.STOCKWELL_SQL_DRIVER === 'durable-emulator' ? 'durable' : 'pc', `prop${n}`);
  await ok(api, 'PUT', '/api/company', { name: 'Prop Traders', gstin: gstin('21', 'AAMFP5555K'), books_from: D0 });
  const groups = await ok(api, 'GET', '/api/groups') as any[];
  const g = (x: string) => groups.find((y) => y.name === x)!.id;
  const pcs = (await ok(api, 'GET', '/api/units') as any[]).find((u) => u.symbol === 'Pcs').id;
  const L = (name: string, group: string, extra: Record<string, unknown> = {}) => ok(api, 'POST', '/api/ledgers', { name, group_id: g(group), ...extra });
  const m = {
    bank: await L('Bank', 'Bank Accounts', { opening: 10_00_000_00 }),
    cash: (await ok(api, 'GET', '/api/ledgers') as any[]).find((l) => l.name === 'Cash'),
    parties: [
      await L('Registered Shop', 'Sundry Debtors', { gstin: gstin('21', 'AABTS1234F'), state_code: '21', credit_days: 15, opening: 12_000_00, opening_bills: [{ ref: 'OB-1', date: '2026-03-20', amount: 12_000_00 }] }),
      await L('Walk-in Shop', 'Sundry Debtors', { state_code: '21' }),
      await L('Howrah Agency', 'Sundry Debtors', { gstin: gstin('19', 'AAGFH5555H'), state_code: '19', credit_days: 30 }),
    ],
    sups: [
      await L('Patanjali', 'Sundry Creditors', { gstin: gstin('05', 'AAACP1111Q'), state_code: '05', opening: -40_000_00 }),
      await L('Local MSME', 'Sundry Creditors', { gstin: gstin('21', 'ABCFJ4444R'), state_code: '21', msme_supplier: 1, credit_days: 30 }),
    ],
    exp: await L('Office Expenses', 'Indirect Expenses'),
    items: [
      await ok(api, 'POST', '/api/items', { name: 'Ghee', unit_id: pcs, hsn: '0405', gst_rate: 5, sale_rate: 60000, purchase_rate: 52000, track_batch: 1, scheme_buy: 10, scheme_free: 1, opening_qty: 50, opening_value: 50 * 51000, opening_batch_no: 'OB', opening_expiry: '2027-12-31' }),
      await ok(api, 'POST', '/api/items', { name: 'Gel', unit_id: pcs, hsn: '3304', gst_rate: 18, sale_rate: 9000, purchase_rate: 7000, opening_qty: 100, opening_value: 100 * 6900 }),
      await ok(api, 'POST', '/api/items', { name: 'Milk', unit_id: pcs, hsn: '0401', gst_rate: 0, taxability: 'exempt', sale_rate: 6000, purchase_rate: 5200, opening_qty: 80, opening_value: 80 * 5000 }),
    ],
    godown: await ok(api, 'POST', '/api/godowns', { name: 'Second' }),
  };
  const ls = await ok(api, 'GET', '/api/ledgers') as any[];
  const opening = ls.reduce((a, l) => a + l.opening, 0) + 50 * 51000 + 100 * 6900 + 80 * 5000;
  m.parties.push(); // keep
  (m as any).cap = await L('Capital', 'Capital Account', { opening: -opening });
  return { api, m };
}

async function apply(api: Api, m: any, o: Op, made: any[], errors: string[]) {
  const send = async (method: string, url: string, body?: unknown) => {
    const r = await api.req(method, url, body);
    if (r.status >= 500) errors.push(`${method} ${url} ${r.status} ${JSON.stringify(r.body).slice(0, 200)} ${JSON.stringify(body).slice(0, 300)}`);
    return r;
  };
  const pick = (types: string[], n: number) => { const xs = made.filter((v) => types.includes(v.type) && !v.gone); return xs.length ? xs[n % xs.length] : null; };
  switch (o.k) {
    case 'sale': case 'purchase': {
      const party = o.k === 'sale' ? m.parties[o.party] : m.sups[o.sup];
      const body: any = { type: o.k === 'sale' ? 'sales' : 'purchase', date: dateOf(o.day), partyId: party.id,
        lines: o.lines.map((l) => ({ itemId: m.items[l.item].id, qty: l.qty, rate: m.items[l.item][o.k === 'sale' ? 'sale_rate' : 'purchase_rate'], discountPct: l.disc || undefined,
          ...(o.k === 'purchase' && l.item === 0 ? { batchNo: `B${o.day}`, expiryDate: dateOf(o.day + 300) } : {}) })) };
      if (o.k === 'purchase') body.refNo = `R${made.length}-${o.day}`;
      const r = await send('POST', '/api/vouchers', body);
      if (r.status === 200) made.push(r.body);
      break;
    }
    case 'receipt': case 'payment': {
      const party = o.k === 'receipt' ? m.parties[o.party] : m.sups[o.sup];
      const pend = (await send('GET', `/api/reports/pending-bills/${party.id}?asOf=${dateOf(o.day)}`)).body as any[];
      const open = (pend ?? []).filter((b) => (o.k === 'receipt' ? b.pending > 0 : b.pending < 0));
      const amt = Math.max(100, Math.round(Math.abs(open.reduce((a, b) => a + b.pending, 0)) * o.frac) || 1_000_00);
      let left = amt;
      const bills = [];
      for (const b of open) { const x = Math.min(left, Math.abs(b.pending)); if (x <= 0) break; bills.push({ ref: b.ref, amount: x, kind: 'agst' }); left -= x; }
      const r = await send('POST', '/api/vouchers', { type: o.k, date: dateOf(o.day), accountId: o.k === 'receipt' && !(o as any).bank ? m.cash.id : m.bank.id, entries: [{ ledgerId: party.id, amount: amt, bills }] });
      if (r.status === 200) made.push(r.body);
      break;
    }
    case 'credit': case 'debit': {
      const src = pick([o.k === 'credit' ? 'sales' : 'purchase'], o.pick);
      if (!src) break;
      const full = (await send('GET', `/api/vouchers/${src.id}`)).body;
      if (!full?.lines?.length || full.cancelled) break;
      const l = full.lines[0];
      const r = await send('POST', '/api/vouchers', { type: o.k === 'credit' ? 'credit_note' : 'debit_note', date: dateOf(Math.min(420, Math.max(0, (Date.parse(full.date) - Date.parse(D0)) / 864e5 + 3))), partyId: full.party_id,
        againstRef: o.k === 'credit' ? full.number : full.ref_no, lines: [{ itemId: l.item_id, qty: Math.min(o.qty, l.qty), rate: l.rate, ...(l.batch_id ? { batchId: l.batch_id } : {}) }] });
      if (r.status === 200) made.push(r.body);
      break;
    }
    case 'journal': {
      const r = await send('POST', '/api/vouchers', { type: 'journal', date: dateOf(o.day), entries: [{ ledgerId: m.exp.id, amount: o.amount }, { ledgerId: m.bank.id, amount: -o.amount }] });
      if (r.status === 200) made.push(r.body);
      break;
    }
    case 'contra': {
      const r = await send('POST', '/api/vouchers', { type: 'contra', date: dateOf(o.day), accountId: m.bank.id, entries: [{ ledgerId: m.cash.id, amount: o.amount }] });
      if (r.status === 200) made.push(r.body);
      break;
    }
    case 'transfer': {
      const it = m.items[o.item];
      const r = await send('POST', '/api/vouchers', { type: 'stock_journal', date: dateOf(o.day), lines: [{ itemId: it.id, qty: o.qty, direction: 'out' }, { itemId: it.id, qty: o.qty, direction: 'in', godownId: m.godown.id, ...(it.track_batch ? { batchNo: `T${o.day}`, expiryDate: '2027-12-31' } : {}) }] });
      if (r.status === 200) made.push(r.body);
      break;
    }
    case 'alter': {
      const src = pick(['sales', 'purchase'], o.pick);
      if (!src) break;
      const full = (await send('GET', `/api/vouchers/${src.id}`)).body;
      if (!full || full.cancelled) break;
      const merged = new Map<number, any>();
      for (const l of full.lines) { const x = merged.get(l.item_id); if (x) x.qty += l.qty; else merged.set(l.item_id, { itemId: l.item_id, qty: l.qty, rate: l.rate, discountPct: l.discount_pct || undefined }); }
      const ls = [...merged.values()].map((l, i) => ({ ...l, qty: Math.max(1, l.qty + (i === 0 ? o.qty : 0)),
        ...(full.type === 'purchase' && m.items[0].id === l.itemId ? { batchNo: full.lines.find((x: any) => x.item_id === l.itemId)?.batch_no ?? 'B', expiryDate: '2027-12-31' } : {}) }));
      const d = addDays(full.date, o.shift);
      const r = await send('PUT', `/api/vouchers/${src.id}`, { type: full.type, date: d < D0 ? D0 : d > dateOf(420) ? dateOf(420) : d, partyId: full.party_id, refNo: full.ref_no || undefined, lines: ls, rev: full.rev });
      if (r.status === 200) Object.assign(src, r.body);
      break;
    }
    case 'alterMoney': {
      const src = pick(['receipt', 'payment', 'journal', 'contra'], o.pick);
      if (!src) break;
      const full = (await send('GET', `/api/vouchers/${src.id}`)).body;
      if (!full || full.cancelled) break;
      const d0 = addDays(full.date, o.shift);
      const date = d0 < D0 ? D0 : d0 > dateOf(420) ? dateOf(420) : d0;
      let body: any;
      if (full.type === 'journal') {
        const amt = Math.max(1, Math.round(Math.abs(full.entries[0].amount) * o.frac));
        body = { type: 'journal', date, entries: full.entries.map((e: any) => ({ ledgerId: e.ledger_id, amount: Math.sign(e.amount) * amt })), rev: full.rev };
      } else {
        const other = full.entries.filter((e: any) => e.ledger_id !== full.account_id);
        const own = full.bills.filter((b: any) => b.kind === 'agst');
        body = { type: full.type, date, accountId: full.account_id, rev: full.rev,
          entries: other.map((e: any) => ({ ledgerId: e.ledger_id, amount: Math.max(1, Math.round(Math.abs(e.amount) * o.frac)),
            bills: own.filter((b: any) => b.ledger_id === e.ledger_id).map((b: any) => ({ ref: b.ref, kind: 'agst', amount: Math.min(Math.abs(b.amount), Math.max(1, Math.round(Math.abs(e.amount) * o.frac))) })) })) };
      }
      const r = await send('PUT', `/api/vouchers/${src.id}`, body);
      if (r.status === 200) Object.assign(src, r.body);
      break;
    }
    case 'bounce': {
      const src = pick(['receipt'], o.pick);
      if (!src) break;
      const r = await send('POST', `/api/vouchers/${src.id}/bounce`, { date: addDays(src.date, o.after) });
      if (r.status === 200) made.push({ ...r.body, type: r.body?.type ?? 'journal' });
      break;
    }
    case 'cancel': case 'delete': {
      const src = pick(['sales', 'purchase', 'receipt', 'payment', 'credit_note', 'debit_note', 'journal', 'contra', 'stock_journal'], o.pick);
      if (!src) break;
      const r = o.k === 'cancel' ? await send('POST', `/api/vouchers/${src.id}/cancel`) : await send('DELETE', `/api/vouchers/${src.id}`);
      if (r.status === 200) src.gone = true;
      break;
    }
  }
}

/** Everything that must hold, recomputed from the vouchers themselves. */
async function check(api: Api, m: any): Promise<string[]> {
  const p: string[] = [];
  const get = (u: string) => ok(api, 'GET', u);
  const all = await get('/api/vouchers') as any[];
  const full: any[] = [];
  for (const v of all) full.push(await get(`/api/vouchers/${v.id}`));
  const live = full.filter((v) => !v.cancelled && !v.optional);
  for (const v of live) { const s = v.entries.reduce((a: number, e: any) => a + e.amount, 0); if (s) p.push(`${v.number} Dr-Cr ${s}`); }
  // Numbers: unique per type, and a regular number belongs to its date's financial year.
  const seen = new Set<string>();
  for (const v of full.filter((x) => !x.optional)) {
    const key = `${v.type}|${String(v.number).toLowerCase()}`;
    if (seen.has(key)) p.push(`number ${v.number} used twice`);
    seen.add(key);
    const mm = /^[A-Z]+\/(\d{4})-(\d{2})\/\d+$/.exec(v.number);
    const fy = v.date >= '2027-04-01' ? '2027' : '2026';
    if (mm && mm[1] !== fy) p.push(`${v.number} dated ${v.date}`);
  }
  const ledgers0 = await get('/api/ledgers') as any[];
  const items0 = new Map((await get('/api/items') as any[]).map((i) => [i.id, i]));
  for (const asOf of ['2026-06-30', '2027-03-31', dateOf(420)]) {
    const tb = await get(`/api/reports/trial-balance?asOf=${asOf}`);
    if (tb.totalDr !== tb.totalCr) p.push(`${asOf} TB ${tb.totalDr}/${tb.totalCr}`);
    const bs = await get(`/api/reports/balance-sheet?asOf=${asOf}`);
    if (bs.totalAssets !== bs.totalLiabilities) p.push(`${asOf} BS ${bs.totalAssets}/${bs.totalLiabilities}`);
    // Each ledger: opening + its entries (assets and liabilities all-time; income and expense from the year's start).
    const fyStart = asOf >= '2027-04-01' ? '2027-04-01' : D0;
    const ls = await get(`/api/ledgers?asOf=${asOf}`) as any[];
    const groups = await get('/api/groups') as any[];
    const nat = new Map(groups.map((g) => [g.id, g.nature]));
    for (const l of ls) {
      const pl = ['income', 'expense'].includes(nat.get(l.group_id));
      const want = (pl ? 0 : l.opening) + live.filter((v) => v.date <= asOf && (!pl || v.date >= fyStart)).reduce((a, v) => a + v.entries.filter((e: any) => e.ledger_id === l.id).reduce((x: number, e: any) => x + e.amount, 0), 0);
      if (l.balance !== want) p.push(`${asOf} ${l.name} ${l.balance} vs ${want}`);
    }
    // Party by party: pending bills = balance.
    const pend = await get(`/api/reports/outstanding?kind=all&asOf=${asOf}`) as any[];
    for (const party of [...m.parties, ...m.sups]) {
      const b = ls.find((l) => l.id === party.id).balance;
      const s = pend.filter((x) => x.ledger_id === party.id).reduce((a, x) => a + x.pending, 0);
      if (b !== s) p.push(`${asOf} ${party.name}: bills ${s} vs balance ${b}`);
    }
    // Stock: opening + every live movement.
    const ss = await get(`/api/reports/stock-summary?asOf=${asOf}`) as any[];
    for (const it of m.items) {
      const want = Math.round(((items0.get(it.id) as any).opening_qty + live.filter((v) => v.date <= asOf).reduce((a, v) => a + v.lines.filter((l: any) => l.item_id === it.id).reduce((x: number, l: any) => x + l.direction * (l.qty + l.free_qty), 0), 0)) * 1000) / 1000;
      const got = ss.find((s) => s.id === it.id).closing_qty;
      if (got !== want) p.push(`${asOf} ${it.name} stock ${got} vs ${want}`);
      if (got < 0) p.push(`${asOf} ${it.name} below zero`);
    }
  }
  for (const mth of ['2026-05', '2026-09', '2027-01', '2027-04']) {
    const g1 = await get(`/api/gst/gstr1?period=${mth}`);
    const g3 = await get(`/api/gst/gstr3b?period=${mth}`);
    if (g1.summary.taxable !== g3.outward.taxable) p.push(`${mth} GSTR-1 ${g1.summary.taxable} vs 3B ${g3.outward.taxable}`);
  }
  if (api.db) for (const d of totalsDiffer(api.db)) p.push(`totals: ${d}`);
  void ledgers0;
  return p;
}

describe('random streams of vouchers keep the books whole', () => {
  it('trial balance, Dr = Cr, ledgers, bills, stock, running totals and GST agree after any stream', async () => {
    let n = 0;
    await fc.assert(fc.asyncProperty(fc.array(op, { minLength: 8, maxLength: 45 }), async (ops: Op[]) => {
      const { api, m } = await fresh(n++);
      const made: any[] = [];
      const errors: string[] = [];
      try {
        for (const o of ops) await apply(api, m, o, made, errors);
        if (process.env.FC_DEBUG) console.log(`ops ${ops.length} saved ${made.length}`, made.map((v) => v.type).join(","));
        const problems = [...errors, ...(await check(api, m))];
        if (problems.length) throw new Error(problems.slice(0, 8).join('\n'));
      } finally { await api.close(); }
    }), { numRuns: RUNS, seed: Number(process.env.FC_SEED ?? 4242), endOnFailure: false, verbose: 1 });
  }, 3_600_000);
});
