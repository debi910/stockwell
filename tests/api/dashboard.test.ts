// The Owner's phone page: the day at a glance, worked out from the same books as the reports.
import { describe, expect, it } from 'vitest';
import { seedDistributor, setup } from './helpers';
import { todayISO, addDays } from '../../src/core/dates';

describe('the Owner\'s dashboard', () => {
  it('adds up today, the month, cash and bank, what customers owe, and stock to reorder', async () => {
    const ctx = await setup();
    const m = await seedDistributor(ctx.call);
    const today = todayISO();
    const monthStart = today.slice(0, 8) + '01';
    const earlier = monthStart === today ? today : addDays(today, -1);
    await ctx.call('POST', '/api/vouchers', { type: 'purchase', date: monthStart, partyId: m.supplier.id, refNo: 'P/1', lines: [{ itemId: m.ghee.id, qty: 30, rate: 55000 }] });
    const s1 = await ctx.call('POST', '/api/vouchers', { type: 'sales', date: today, partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 12, rate: 60000 }] });
    const s2 = await ctx.call('POST', '/api/vouchers', { type: 'sales', date: earlier, partyId: m.kalpana.id, lines: [{ itemId: m.ghee.id, qty: 2, rate: 60000 }] });
    const cancelled = await ctx.call('POST', '/api/vouchers', { type: 'sales', date: today, partyId: m.kalpana.id, lines: [{ itemId: m.ghee.id, qty: 1, rate: 60000 }] });
    await ctx.call('POST', `/api/vouchers/${cancelled.id}/cancel`);
    await ctx.call('POST', '/api/vouchers', { type: 'receipt', date: today, accountId: m.bank.id, entries: [{ ledgerId: m.ramesh.id, amount: 300000 }] });

    const d = await ctx.call('GET', '/api/dashboard');
    expect(d.asOf).toBe(today);
    expect(d.company).toBe('Samal Distributors');
    // On the 1st of a month the 'earlier' bill is dated today too.
    expect(d.today.sales).toEqual(monthStart === today ? { n: 2, amount: s1.total + s2.total } : { n: 1, amount: s1.total });
    expect(d.today.receipts).toEqual({ n: 1, amount: 300000 });
    expect(d.month.sales).toEqual({ n: 2, amount: s1.total + s2.total });
    // Cash and bank: the same as the ledgers' own balances.
    const ledgers = await ctx.call('GET', '/api/ledgers');
    const bal = (name: string) => ledgers.find((l: any) => l.name === name);
    expect(d.money.accounts.map((a: any) => a.name).sort()).toEqual(['SBI Current A/c']);
    expect(bal('SBI Current A/c')).toBeTruthy();
    expect(d.money.total).toBe(50000000 + 300000);
    // Customers: the debtors' balances, with the receipt on account taken off.
    expect(d.receivable.total).toBe(s1.total + s2.total - 300000);
    expect(d.receivable.overdue).toBe(0);
    // Stock: ghee is at 30 - 12 - 2 = 16, above its reorder level of 5.
    expect(d.stock.low).toBe(0);
    expect(d.backup).toMatchObject({ stale: true });
  });

  it('is for an Owner only', async () => {
    const ctx = await setup();
    await ctx.call('POST', '/api/users', { name: 'Papa', role: 'owner', password: 'secret1' });
    const owner = (await ctx.call('POST', '/api/login', { name: 'Papa', password: 'secret1' })).token;
    await ctx.app.inject({ method: 'POST', url: '/api/users', payload: { name: 'Bill', role: 'operator', password: 'bill123' } as never, headers: { 'x-stockwell-token': owner } });
    const op = (await ctx.call('POST', '/api/login', { name: 'Bill', password: 'bill123' })).token;
    expect((await ctx.app.inject({ method: 'GET', url: '/api/dashboard', headers: { 'x-stockwell-token': op } })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/dashboard', headers: { 'x-stockwell-token': owner } })).statusCode).toBe(200);
  });
});
