// Independent tester: bad input on the voucher, ledger and item APIs never corrupts the books and is answered with
// a plain 4xx message, never a 500. After every attack the books must still balance and back up cleanly.
import { beforeEach, describe, expect, it } from 'vitest';
import { seedDistributor, setup } from '../../api/helpers';
import { fingerprint, restoreSnapshot, takeSnapshot } from '../../../src/server/snapshot';
import { totalsDiffer } from '../../../src/server/totals';

let ctx: Awaited<ReturnType<typeof setup>>;
let m: Awaited<ReturnType<typeof seedDistributor>>;

async function send(method: string, url: string, payload?: unknown, rawBody?: string) {
  const res = await ctx.app.inject({ method: method as never, url, ...(rawBody !== undefined ? { body: rawBody, headers: { 'content-type': 'application/json' } } : { payload: payload as never }) });
  let body: any = null; try { body = res.body ? JSON.parse(res.body) : null; } catch { body = res.body; }
  return { status: res.statusCode, body };
}
function booksSound() {
  const db = ctx.books.db;
  const bad = db.prepare(`SELECT voucher_id, SUM(amount) s FROM entries GROUP BY voucher_id HAVING s<>0`).all();
  expect(bad, 'unbalanced vouchers').toEqual([]);
  const nonFinite = db.prepare(`SELECT COUNT(*) n FROM entries WHERE typeof(amount)<>'integer'`).get() as { n: number };
  expect(nonFinite.n, 'non-integer paise amounts in entries').toBe(0);
  expect(totalsDiffer(db)).toEqual([]);
  const s = takeSnapshot(db, { app: 't', company: { id: '1', name: 'x' } });
  return s;
}

beforeEach(async () => {
  ctx = await setup();
  m = await seedDistributor(ctx.call);
  await ctx.call('POST', '/api/vouchers', { type: 'purchase', date: '2026-10-01', partyId: m.supplier.id, refNo: 'P/1', lines: [{ itemId: m.ghee.id, qty: 30, rate: 55000 }] });
});

const BAD_NUMBERS: [string, unknown][] = [
  ['null', null], ['NaN string', 'NaN'], ['Infinity string', 'Infinity'], ['-Infinity string', '-Infinity'], ['1e308', 1e308], ['-1e308', -1e308],
  ['1e20', 1e20], ['text', 'abc'], ['empty string', ''], ['object', { a: 1 }], ['array', [1]], ['bool', true], ['tiny', 1e-9], ['MAX_SAFE+', 2 ** 53 + 2],
];

describe('bad numbers on vouchers', () => {
  it('qty and rate: never a 500, never an unbalanced or non-integer entry', async () => {
    const problems: string[] = [];
    for (const [what, v] of BAD_NUMBERS) {
      for (const field of ['qty', 'rate', 'discount', 'freeQty']) {
        const line: Record<string, unknown> = { itemId: m.ghee.id, qty: 1, rate: 60000, [field]: v };
        const r = await send('POST', '/api/vouchers', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: [line] });
        if (r.status >= 500) problems.push(`${field}=${what}: ${r.status} ${JSON.stringify(r.body)}`);
      }
    }
    expect(problems).toEqual([]);
    booksSound();
  });

  it('negative and zero quantities on a sale, purchase and receipt amounts', async () => {
    const out: Record<string, number> = {};
    const tries: [string, unknown][] = [
      ['sale qty -5', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: -5, rate: 60000 }] }],
      ['sale qty 0', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 0, rate: 60000 }] }],
      ['sale rate -1', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 1, rate: -60000 }] }],
      ['purchase qty -3', { type: 'purchase', date: '2026-10-05', partyId: m.supplier.id, refNo: 'P/x', lines: [{ itemId: m.ghee.id, qty: -3, rate: 50000 }] }],
      ['receipt amount -1', { type: 'receipt', date: '2026-10-12', accountId: m.bank.id, entries: [{ ledgerId: m.ramesh.id, amount: -100 }] }],
      ['receipt amount 0', { type: 'receipt', date: '2026-10-12', accountId: m.bank.id, entries: [{ ledgerId: m.ramesh.id, amount: 0 }] }],
      ['receipt 1e308', { type: 'receipt', date: '2026-10-12', accountId: m.bank.id, entries: [{ ledgerId: m.ramesh.id, amount: 1e308 }] }],
      ['receipt 1e15', { type: 'receipt', date: '2026-10-12', accountId: m.bank.id, entries: [{ ledgerId: m.ramesh.id, amount: 1e15 }] }],
      ['receipt 0.5 paise', { type: 'receipt', date: '2026-10-12', accountId: m.bank.id, entries: [{ ledgerId: m.ramesh.id, amount: 100.5 }] }],
    ];
    for (const [what, body] of tries) {
      const r = await send('POST', '/api/vouchers', body);
      out[what] = r.status;
      expect(r.status, `${what}: ${JSON.stringify(r.body)}`).toBeLessThan(500);
      if (r.status >= 400) expect(r.body.error, what).toMatch(/[a-z]/i);
    }
    const s = booksSound();
    // Stock must never go below zero by a "negative sale" sneaking in as a purchase.
    const st = (await send('GET', '/api/reports/stock-summary?asOf=2027-03-31')).body.find((x: any) => x.name === m.ghee.name);
    expect(st.closing_qty).toBeGreaterThanOrEqual(0);
    expect(s.tables.vouchers.rows.length).toBeGreaterThan(0);
    console.log('negative/zero statuses', out);
  });

  it('empty lines, 10,000 lines, wrong ids, odd types and dates', async () => {
    const lines10k = Array.from({ length: 10_000 }, () => ({ itemId: m.ghee.id, qty: 0.001, rate: 60000 }));
    const tries: [string, unknown][] = [
      ['no lines', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: [] }],
      ['lines null', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: null }],
      ['lines object', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: { 0: {} } }],
      ['empty line', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: [{}] }],
      ['10k lines', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: lines10k }],
      ['item 999999', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: [{ itemId: 999999, qty: 1, rate: 1 }] }],
      ['item string', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: [{ itemId: "1 OR 1=1", qty: 1, rate: 1 }] }],
      ['party sql', { type: 'sales', date: '2026-10-05', partyId: "1; DROP TABLE vouchers", lines: [{ itemId: m.ghee.id, qty: 1, rate: 1 }] }],
      ['type evil', { type: "sales' OR '1'='1", date: '2026-10-05', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 1, rate: 1 }] }],
      ['date junk', { type: 'sales', date: '2026-13-45', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 1, rate: 1 }] }],
      ['date 1900', { type: 'sales', date: '1900-01-01', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 1, rate: 1 }] }],
      ['date 9999', { type: 'sales', date: '9999-12-31', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 1, rate: 1 }] }],
      ['date number', { type: 'sales', date: 20261005, partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 1, rate: 1 }] }],
      ['narration 1MB emoji', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, narration: '😀'.repeat(250_000), lines: [{ itemId: m.ghee.id, qty: 1, rate: 60000 }] }],
      ['journal unbalanced', { type: 'journal', date: '2026-10-05', entries: [{ ledgerId: m.ramesh.id, amount: 100 }, { ledgerId: m.bank.id, amount: -99 }] }],
      ['journal same ledger', { type: 'journal', date: '2026-10-05', entries: [{ ledgerId: m.ramesh.id, amount: 100 }, { ledgerId: m.ramesh.id, amount: -100 }] }],
      ['body array', [1, 2, 3]],
      ['body string', 'hello'],
    ];
    const statuses: Record<string, number> = {};
    for (const [what, body] of tries) {
      const r = await send('POST', '/api/vouchers', body);
      statuses[what] = r.status;
      expect(r.status, `${what}: ${JSON.stringify(r.body).slice(0, 300)}`).toBeLessThan(500);
    }
    // Raw broken JSON and an empty body.
    for (const raw of ['{"type":"sales",', '', 'null', '{"type":"sales","lines":[{"qty":NaN}]}']) {
      const r = await send('POST', '/api/vouchers', undefined, raw);
      statuses[`raw ${raw.slice(0, 20)}`] = r.status;
      expect(r.status, `raw ${raw}: ${JSON.stringify(r.body)}`).toBeLessThan(500);
    }
    console.log('voucher statuses', statuses);
    expect(ctx.books.db.prepare(`SELECT name FROM sqlite_master WHERE name='vouchers'`).get()).toBeTruthy();
    booksSound();
  }, 120_000);
});

describe('bad input on ledgers and items', () => {
  it('ledger names and openings: unicode, emoji, SQL-ish, huge, duplicate, bad numbers', async () => {
    const statuses: Record<string, number> = {};
    const g = m.g('Sundry Debtors');
    const tries: [string, unknown][] = [
      ['sql', { name: "Robert'); DROP TABLE ledgers;--", group_id: g }],
      ['emoji', { name: '🛒 Kirana 🏪', group_id: g }],
      ['odia & amp', { name: 'ଶ୍ରୀ & Co. <b>', group_id: g }],
      ['long 10k', { name: 'L'.repeat(10_000), group_id: g }],
      ['empty', { name: '', group_id: g }],
      ['spaces', { name: '    ', group_id: g }],
      ['dup', { name: 'Ramesh Stores', group_id: g }],
      ['dup case', { name: 'ramesh stores', group_id: g }],
      ['dup spaces', { name: ' Ramesh  Stores ', group_id: g }],
      ['opening NaN', { name: 'Op NaN', group_id: g, opening: 'NaN' }],
      ['opening Inf', { name: 'Op Inf', group_id: g, opening: 'Infinity' }],
      ['opening 1e308', { name: 'Op big', group_id: g, opening: 1e308 }],
      ['opening frac', { name: 'Op frac', group_id: g, opening: 10.7 }],
      ['group missing', { name: 'No group' }],
      ['group 99999', { name: 'Bad group', group_id: 99999 }],
      ['group sql', { name: 'Bad group 2', group_id: '1 OR 1=1' }],
      ['credit days -5', { name: 'Neg credit', group_id: g, credit_days: -5 }],
      ['credit days 1e308', { name: 'Huge credit', group_id: g, credit_days: 1e308 }],
      ['gstin junk', { name: 'Bad gstin', group_id: g, gstin: 'NOTAGSTIN' }],
      ['name object', { name: { a: 1 }, group_id: g }],
      ['name number', { name: 12345, group_id: g }],
    ];
    for (const [what, body] of tries) {
      const r = await send('POST', '/api/ledgers', body);
      statuses[what] = r.status;
      expect(r.status, `${what}: ${JSON.stringify(r.body).slice(0, 300)}`).toBeLessThan(500);
    }
    console.log('ledger statuses', statuses);
    const names = (await send('GET', '/api/ledgers')).body.map((l: any) => l.name);
    // Known and left as is (low): spaces inside a name are kept, as TallyPrime keeps them, so Tally's bills still find
    // their party by the exact name. " Ramesh  Stores " (two spaces) is a different name from "Ramesh Stores".
    expect(names.filter((n: string) => n === 'Ramesh Stores').length, 'one exact Ramesh Stores ledger').toBe(1);
    const openings = ctx.books.db.prepare(`SELECT name, opening, typeof(opening) t FROM ledgers WHERE typeof(opening)<>'integer'`).all();
    expect(openings, 'non-integer openings').toEqual([]);
    const tb = (await send('GET', '/api/reports/trial-balance?asOf=2027-03-31'));
    expect(tb.status).toBe(200);
    booksSound();
  });

  it('item rates, gst and names', async () => {
    const statuses: Record<string, number> = {};
    const base = { unit_id: m.pcs, hsn: '0405', gst_rate: 12, sale_rate: 100, purchase_rate: 90 };
    const tries: [string, unknown][] = [
      ['gst 13', { ...base, name: 'GST13', gst_rate: 13 }],
      ['gst -5', { ...base, name: 'GSTneg', gst_rate: -5 }],
      ['gst NaN', { ...base, name: 'GSTnan', gst_rate: 'NaN' }],
      ['sale_rate 1e308', { ...base, name: 'Rate big', sale_rate: 1e308 }],
      ['sale_rate -1', { ...base, name: 'Rate neg', sale_rate: -1 }],
      ['sale_rate Inf', { ...base, name: 'Rate inf', sale_rate: 'Infinity' }],
      ['unit 9999', { ...base, name: 'Bad unit', unit_id: 9999 }],
      ['dup', { ...base, name: 'Patanjali Cow Ghee 1L' }],
      ['dup case', { ...base, name: 'PATANJALI COW GHEE 1L' }],
      ['emoji', { ...base, name: '🧈 Ghee' }],
      ['sql', { ...base, name: "x'); DELETE FROM items;--" }],
      ['long', { ...base, name: 'I'.repeat(20_000) }],
      ['reorder -1', { ...base, name: 'Reorder neg', reorder_level: -1 }],
      ['scheme NaN', { ...base, name: 'Scheme nan', scheme_buy: 'NaN', scheme_free: 'Infinity' }],
    ];
    for (const [what, body] of tries) {
      const r = await send('POST', '/api/items', body);
      statuses[what] = r.status;
      expect(r.status, `${what}: ${JSON.stringify(r.body).slice(0, 300)}`).toBeLessThan(500);
    }
    console.log('item statuses', statuses);
    console.log('item name lengths', ctx.books.db.prepare(`SELECT MAX(length(name)) n FROM items`).get());
    const names = (await send('GET', '/api/items')).body.map((l: any) => l.name.toLowerCase());
    expect(names.filter((n: string) => n === 'patanjali cow ghee 1l').length).toBe(1);
    const bad = ctx.books.db.prepare(`SELECT name, sale_rate, gst_rate FROM items WHERE typeof(sale_rate)<>'integer' OR sale_rate<0 OR gst_rate<0 OR gst_rate>40`).all();
    expect(bad, 'items with odd rates').toEqual([]);
    booksSound();
  });

  it('after all that, the books back up and restore to the same fingerprint', async () => {
    await send('POST', '/api/ledgers', { name: "Robert'); DROP TABLE ledgers;-- 🛒", group_id: m.g('Sundry Debtors') });
    await send('POST', '/api/vouchers', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, narration: '😀 \u0000 ￿ \uD800 lone surrogate', lines: [{ itemId: m.ghee.id, qty: 1, rate: 60000 }] });
    const s = booksSound();
    const o = await setup();
    restoreSnapshot(o.books.db, JSON.parse(JSON.stringify(s)));
    expect(fingerprint(o.books.db)).toEqual(fingerprint(ctx.books.db));
  });
});
