// Bill-wise opening balances typed on a party's ledger: a firm moving from Tally (without a Tally export)
// enters each unpaid bill of the old books with its own number, date and amount, as Tally asks. Found by the
// month simulation (tests/sim): with only a lump "Opening", every old bill looked due on the day before the
// books start, whatever its real date and credit period, and MSME buyers' old bills never showed as late.
import { beforeEach, describe, expect, it } from 'vitest';
import { seedDistributor, setup } from './helpers';

let ctx: Awaited<ReturnType<typeof setup>>;
let m: Awaited<ReturnType<typeof seedDistributor>>;

beforeEach(async () => {
  ctx = await setup();
  m = await seedDistributor(ctx.call);
});

const debtor = (extra: Record<string, unknown> = {}) => ctx.call('POST', '/api/ledgers', {
  name: 'Odisha Hostel Suppliers', group_id: m.g('Sundry Debtors'), credit_days: 15, opening: 3000000,
  opening_bills: [{ ref: 'S/25-26/4410', date: '2026-02-05', amount: 1200000 }, { ref: 'S/25-26/4702', date: '2026-03-20', amount: 1000000 }],
  ...extra,
});

describe('opening bills on a party ledger', () => {
  it('keeps each old bill with its own date and due date, and the rest as one bill named Opening', async () => {
    const p = await debtor();
    const got = await ctx.call('GET', `/api/ledgers/${p.id}`);
    expect(got.opening_bills.map((b: any) => [b.ref, b.date, b.due_date, b.amount])).toEqual([
      ['S/25-26/4410', '2026-02-05', '2026-02-20', 1200000],
      ['S/25-26/4702', '2026-03-20', '2026-04-04', 1000000],
    ]);
    const pending = await ctx.call<any[]>('GET', `/api/reports/pending-bills/${p.id}?asOf=2026-04-10`);
    expect(pending.map((b) => [b.ref, b.pending, b.overdue_days])).toEqual([
      ['S/25-26/4410', 1200000, 49],
      ['S/25-26/4702', 1000000, 6],
      ['Opening', 800000, 10],
    ]);
  });

  it('takes a receipt against an old bill, and then will not let that bill shrink below what was received', async () => {
    const p = await debtor();
    const r = await ctx.call('POST', '/api/vouchers', { type: 'receipt', date: '2026-04-10', accountId: m.bank.id, entries: [{ ledgerId: p.id, amount: 700000, bills: [{ ref: 'S/25-26/4410', amount: 700000 }] }] });
    const pending = await ctx.call<any[]>('GET', `/api/reports/pending-bills/${p.id}?asOf=2026-04-10`);
    expect(pending.find((b) => b.ref === 'S/25-26/4410').pending).toBe(500000);
    const keep = [{ ref: 'S/25-26/4702', date: '2026-03-20', amount: 1000000 }];
    await expect(ctx.call('PUT', `/api/ledgers/${p.id}`, { opening_bills: [{ ref: 'S/25-26/4410', date: '2026-02-05', amount: 600000 }, ...keep] })).rejects.toThrow(`${r.number} is set against opening bill S/25-26/4410`);
    await expect(ctx.call('PUT', `/api/ledgers/${p.id}`, { opening_bills: keep })).rejects.toThrow('cannot be removed');
    // Lowering the whole opening below what was received against the leftover "Opening" is stopped the same way.
    await ctx.call('POST', '/api/vouchers', { type: 'receipt', date: '2026-04-11', accountId: m.bank.id, entries: [{ ledgerId: p.id, amount: 800000, bills: [{ ref: 'Opening', amount: 800000 }] }] });
    await expect(ctx.call('PUT', `/api/ledgers/${p.id}`, { opening: 2500000 })).rejects.toThrow('opening bill Opening');
    // A bigger bill is fine.
    await ctx.call('PUT', `/api/ledgers/${p.id}`, { opening: 3100000, opening_bills: [{ ref: 'S/25-26/4410', date: '2026-02-05', amount: 1300000 }, ...keep] });
    const after = await ctx.call<any[]>('GET', `/api/reports/pending-bills/${p.id}?asOf=2026-04-11`);
    expect(after.find((b) => b.ref === 'S/25-26/4410').pending).toBe(600000);
  });

  it('refuses bills that cannot be right', async () => {
    await expect(debtor({ opening_bills: [{ ref: 'X1', date: '2026-04-01', amount: 100 }] })).rejects.toThrow('on or after the books start');
    await expect(debtor({ opening_bills: [{ ref: 'X1', date: '2026-03-01', amount: 4000000 }] })).rejects.toThrow('more than the opening balance');
    await expect(debtor({ opening_bills: [{ ref: 'X1', date: '2026-03-01', amount: 100 }, { ref: 'x1', date: '2026-03-02', amount: 100 }] })).rejects.toThrow('typed twice');
    await expect(debtor({ opening_bills: [{ ref: 'Opening', date: '2026-03-01', amount: 100 }] })).rejects.toThrow('kept for the part');
    await expect(debtor({ opening_bills: [{ ref: 'X1', date: 'yesterday', amount: 100 }] })).rejects.toThrow();
    await expect(debtor({ opening: 0, opening_bills: [{ ref: 'X1', date: '2026-03-01', amount: 100 }] })).rejects.toThrow('opening balance first');
    await expect(ctx.call('POST', '/api/ledgers', { name: 'Rent', group_id: m.g('Indirect Expenses'), opening_bills: [{ ref: 'X1', date: '2026-03-01', amount: 100 }] })).rejects.toThrow();
    // A supplier's bills sit on the credit side, like its opening balance.
    const s = await ctx.call('POST', '/api/ledgers', { name: 'ITC Ltd', group_id: m.g('Sundry Creditors'), opening: -500000, credit_days: 14, opening_bills: [{ ref: 'ITC/9981', date: '2026-03-25', amount: 500000 }] });
    const pending = await ctx.call<any[]>('GET', `/api/reports/pending-bills/${s.id}?asOf=2026-04-01`);
    expect(pending.map((b) => [b.ref, b.pending])).toEqual([['ITC/9981', -500000]]);
  });

  it('lets only an Owner or Manager change them; a Billing operator can still alter the party', async () => {
    const p = await debtor();
    await ctx.call('POST', '/api/users', { name: 'Papa', role: 'owner', password: 'secret1' });
    const owner = (await ctx.call('POST', '/api/login', { name: 'Papa', password: 'secret1' })).token;
    const as = (t: string, method: string, url: string, payload?: unknown) => ctx.app.inject({ method: method as never, url, payload: payload as never, headers: { 'x-stockwell-token': t } });
    await as(owner, 'POST', '/api/users', { name: 'Ravi', role: 'operator', password: 'bill1234' });
    const op = JSON.parse((await as(owner, 'POST', '/api/login', { name: 'Ravi', password: 'bill1234' })).body).token;
    const current = JSON.parse((await as(op, 'GET', `/api/ledgers/${p.id}`)).body);
    // The ledger screen sends the bills back unchanged with a new phone number: allowed.
    const same = current.opening_bills.map((b: any) => ({ ref: b.ref, date: b.date, amount: b.amount }));
    expect((await as(op, 'PUT', `/api/ledgers/${p.id}`, { phone: '9437011111', opening_bills: same })).statusCode).toBe(200);
    const changed = (await as(op, 'PUT', `/api/ledgers/${p.id}`, { opening_bills: [{ ...same[0], amount: 1 }] }));
    expect(changed.statusCode).toBe(403);
  });

  it('shows an MSME buyer\'s old bill as late once 45 days have passed, but not the leftover Opening', async () => {
    const p = await debtor({ msme_buyer: 1, credit_days: 60 });
    const alerts = await ctx.call('GET', '/api/reports/alerts?asOf=2026-04-15');
    const late = (alerts.msmeReceivables as any[]).filter((b) => b.ledger_id === p.id);
    // 5 Feb + 45 days = 22 Mar; 20 Mar + 45 days = 4 May (not yet).
    expect(late.map((b) => [b.ref, b.msme_due, b.late_days])).toEqual([['S/25-26/4410', '2026-03-22', 24]]);
  });
});
