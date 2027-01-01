// Many people working in the same company at the same moment, on Cloudflare's runtime (`npm run test:cloud`).
// A company's books live in one Durable Object, which runs one request at a time and saves each voucher in one
// transaction; these tests hammer it from several logins at once and check that nothing is lost, doubled,
// numbered twice, sold below zero or left half-saved, and that two people editing the same thing cannot undo each
// other's work.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from './server';
import { todayISO } from '../../src/core/dates';

let srv: TestServer;
const C = '100000';
type Who = { name: string; cookie: string };
const people: Who[] = [];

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

let party: any, party2: any, supplier: any, cash: any, item: any, item2: any;
const today = todayISO();

describe.runIf(onCloud)('many people at once', () => {
  beforeAll(async () => {
    srv = await startServer({ name: 'cloud-conc', company: 'Samal Distributors' });
    const owner = await login(CLOUD_OWNER.name, CLOUD_OWNER.password);
    people.push(owner);
    for (const [name, role] of [['Mina', 'manager'], ['Ravi', 'operator'], ['Sonu', 'operator'], ['Pinky', 'operator']]) {
      expect((await call(owner, 'POST', '/api/users', { name, role, password: `${name}-pass-1` })).status).toBe(200);
      people.push(await login(name, `${name}-pass-1`));
    }
    const groups = (await call(owner, 'GET', '/api/groups')).body as any[];
    const g = (n: string) => groups.find((x) => x.name === n).id;
    const pcs = ((await call(owner, 'GET', '/api/units')).body as any[]).find((u) => u.symbol === 'Pcs').id;
    party = (await call(owner, 'POST', '/api/ledgers', { name: 'Ramesh Stores', group_id: g('Sundry Debtors') })).body;
    party2 = (await call(owner, 'POST', '/api/ledgers', { name: 'Kalpana Kirana', group_id: g('Sundry Debtors') })).body;
    supplier = (await call(owner, 'POST', '/api/ledgers', { name: 'Parag Milk Foods', group_id: g('Sundry Creditors') })).body;
    cash = ((await call(owner, 'GET', '/api/ledgers')).body as any[]).find((l) => l.name === 'Cash');
    item = (await call(owner, 'POST', '/api/items', { name: 'Cow Ghee 1L', unit_id: pcs, hsn: '0405', gst_rate: 12, sale_rate: 60000, purchase_rate: 55000 })).body;
    item2 = (await call(owner, 'POST', '/api/items', { name: 'Dahi 400g', unit_id: pcs, hsn: '0403', gst_rate: 5, sale_rate: 4500, purchase_rate: 4000 })).body;
    expect((await call(owner, 'POST', '/api/vouchers', { type: 'purchase', date: today, partyId: supplier.id, refNo: 'P-1', lines: [{ itemId: item.id, qty: 100, rate: 55000 }, { itemId: item2.id, qty: 1000, rate: 4000 }] })).status).toBe(200);
  }, 120_000);
  afterAll(async () => { await srv?.close(); });

  it('sells the last 100 tins to 160 bills sent at once by 5 people: exactly 100 go through, none below zero', async () => {
    const tries = Array.from({ length: 160 }, (_, i) => call(people[i % people.length], 'POST', '/api/vouchers', {
      type: 'sales', date: today, partyId: i % 2 ? party.id : party2.id, lines: [{ itemId: item.id, qty: 1, rate: 60000, freeQty: 0 }],
    }));
    const got = await Promise.all(tries);
    const ok = got.filter((r) => r.status === 200);
    const refused = got.filter((r) => r.status !== 200);
    expect(ok).toHaveLength(100);
    expect(refused).toHaveLength(60);
    // Refused cleanly, with a message a person understands, never a crash.
    for (const r of refused) { expect(r.status).toBe(400); expect(String(r.body.error)).toMatch(/stock/i); }
    // Every bill has its own number, and the numbers run 1..100 with no gap and no repeat.
    const seqs = ok.map((r) => Number(String(r.body.number).split('/').pop())).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
    const stock = ((await call(people[0], 'GET', '/api/items')).body as any[]).find((x) => x.id === item.id);
    expect(stock.stock).toBe(0);
  }, 120_000);

  it('keeps every rupee when bills, receipts and payments arrive together', async () => {
    const work: Promise<any>[] = [];
    for (let i = 0; i < 60; i++) {
      const who = people[i % people.length];
      work.push(call(who, 'POST', '/api/vouchers', { type: 'sales', date: today, partyId: party.id, lines: [{ itemId: item2.id, qty: 2, rate: 4500, freeQty: 0 }] }));
      work.push(call(who, 'POST', '/api/vouchers', { type: 'receipt', date: today, accountId: cash.id, entries: [{ ledgerId: party.id, amount: 1000 }] }));
      if (i % 3 === 0) work.push(call(who, 'POST', '/api/vouchers', { type: 'payment', date: today, accountId: cash.id, entries: [{ ledgerId: supplier.id, amount: 500 }] }));
    }
    const got = await Promise.all(work);
    expect(got.filter((r) => r.status !== 200).map((r) => r.body)).toEqual([]);
    const tb = (await call(people[0], 'GET', `/api/reports/trial-balance?asOf=${today}`)).body;
    expect(tb.totalDr).toBe(tb.totalCr);
    // Cash: 60 receipts of ₹10 in, 20 payments of ₹5 out.
    const cashNow = ((await call(people[0], 'GET', '/api/ledgers')).body as any[]).find((l) => l.id === cash.id);
    expect(cashNow.balance).toBe(60 * 1000 - 20 * 500);
    const dahi = ((await call(people[0], 'GET', '/api/items')).body as any[]).find((x) => x.id === item2.id);
    expect(dahi.stock).toBe(1000 - 120);
    // The Day Book lists every voucher once.
    const book = (await call(people[0], 'GET', `/api/reports/day-book?from=${today}&to=${today}`)).body as any[];
    const ids = book.map((v: any) => v.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(1 + 100 + 60 + 60 + 20);
  }, 120_000);

  it('saves a bill sent twice (a retry after a network hiccup) only once', async () => {
    const body = { type: 'sales', date: today, partyId: party.id, clientKey: 'retry-test-0001', lines: [{ itemId: item2.id, qty: 1, rate: 4500, freeQty: 0 }] };
    const [a, b, c] = await Promise.all([call(people[2], 'POST', '/api/vouchers', body), call(people[2], 'POST', '/api/vouchers', body), call(people[2], 'POST', '/api/vouchers', body)]);
    expect([a.status, b.status, c.status]).toEqual([200, 200, 200]);
    expect(new Set([a.body.id, b.body.id, c.body.id]).size).toBe(1);
  });

  it('stops the second of two people editing the same bill from undoing the first', async () => {
    const bill = (await call(people[0], 'POST', '/api/vouchers', { type: 'sales', date: today, partyId: party.id, lines: [{ itemId: item2.id, qty: 1, rate: 4500, freeQty: 0 }] })).body;
    const opened = (await call(people[1], 'GET', `/api/vouchers/${bill.id}`)).body;
    const openedToo = (await call(people[2], 'GET', `/api/vouchers/${bill.id}`)).body;
    const edit = (rev: number, qty: number) => ({ type: 'sales', date: today, partyId: party.id, rev, lines: [{ itemId: item2.id, qty, rate: 4500, freeQty: 0 }] });
    const first = await call(people[1], 'PUT', `/api/vouchers/${bill.id}`, edit(opened.rev, 2));
    expect(first.status).toBe(200);
    const second = await call(people[2], 'PUT', `/api/vouchers/${bill.id}`, edit(openedToo.rev, 3));
    expect(second.status).toBe(400);
    expect(second.body.error).toMatch(/changed by someone else/);
    const now = (await call(people[0], 'GET', `/api/vouchers/${bill.id}`)).body;
    expect(now.lines[0].qty).toBe(2);
  });

  it('lets only one of two people who press save at the same moment on the same bill win', async () => {
    const bill = (await call(people[0], 'POST', '/api/vouchers', { type: 'sales', date: today, partyId: party.id, lines: [{ itemId: item2.id, qty: 1, rate: 4500, freeQty: 0 }] })).body;
    const rev = (await call(people[0], 'GET', `/api/vouchers/${bill.id}`)).body.rev;
    const body = (qty: number) => ({ type: 'sales', date: today, partyId: party.id, rev, lines: [{ itemId: item2.id, qty, rate: 4500, freeQty: 0 }] });
    const got = await Promise.all([call(people[1], 'PUT', `/api/vouchers/${bill.id}`, body(4)), call(people[2], 'PUT', `/api/vouchers/${bill.id}`, body(5))]);
    expect(got.map((r) => r.status).sort()).toEqual([200, 400]);
  });

  it('stops two people editing the same party or item from undoing each other', async () => {
    const a = (await call(people[0], 'GET', `/api/ledgers/${party.id}`)).body;
    const b = (await call(people[1], 'GET', `/api/ledgers/${party.id}`)).body;
    expect((await call(people[0], 'PUT', `/api/ledgers/${party.id}`, { ...a, phone: '9437000001' })).status).toBe(200);
    const late = await call(people[1], 'PUT', `/api/ledgers/${party.id}`, { ...b, phone: '9437000002' });
    expect(late.status).toBe(400);
    expect(late.body.error).toMatch(/changed by someone else/);
    const i1 = (await call(people[2], 'GET', `/api/items/${item2.id}`)).body;
    const i2 = (await call(people[3], 'GET', `/api/items/${item2.id}`)).body;
    expect((await call(people[2], 'PUT', `/api/items/${item2.id}`, { rev: i1.rev, sale_rate: 4600 })).status).toBe(200);
    expect((await call(people[3], 'PUT', `/api/items/${item2.id}`, { rev: i2.rev, sale_rate: 4700 })).status).toBe(400);
  });

  it('makes one ledger when two people create the same name at once', async () => {
    const groups = (await call(people[0], 'GET', '/api/groups')).body as any[];
    const gid = groups.find((x) => x.name === 'Sundry Debtors').id;
    const got = await Promise.all(people.map((p) => call(p, 'POST', '/api/ledgers', { name: 'Maa Tarini Stores', group_id: gid })));
    expect(got.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of got.filter((x) => x.status !== 200)) { expect(r.status).toBe(400); expect(r.body.error).toMatch(/already exists/); }
  });

  it('keeps the books whole while a backup is taken in the middle of billing', async () => {
    const work = Array.from({ length: 40 }, (_, i) => call(people[i % people.length], 'POST', '/api/vouchers', {
      type: 'sales', date: today, partyId: party2.id, lines: [{ itemId: item2.id, qty: 1, rate: 4500, freeQty: 0 }],
    }));
    const backup = fetch(srv.base + '/api/backup/download', { headers: { cookie: people[0].cookie, 'x-stockwell-company': C } }).then((r) => r.status);
    const [results, b] = await Promise.all([Promise.all(work), backup]);
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(b).toBe(200);
    const tb = (await call(people[0], 'GET', `/api/reports/trial-balance?asOf=${today}`)).body;
    expect(tb.totalDr).toBe(tb.totalCr);
  }, 120_000);

  it('survives Cloudflare restarting the company in the middle of the day', async () => {
    const before = (await call(people[0], 'GET', `/api/reports/day-book?from=${today}&to=${today}`)).body.length;
    await srv.restart!();
    const after = (await call(people[0], 'GET', `/api/reports/day-book?from=${today}&to=${today}`)).body.length;
    expect(after).toBe(before);
    const tb = (await call(people[0], 'GET', `/api/reports/trial-balance?asOf=${today}`)).body;
    expect(tb.totalDr).toBe(tb.totalCr);
  }, 120_000);
});
