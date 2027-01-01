// The three roles: Owner (everything), Manager (everything except Owners' and other Managers' logins and the
// office PC's copy keys), Billing operator (the day's work, a few days back, no deleting, no profit reports).
import { beforeEach, describe, expect, it } from 'vitest';
import { seedDistributor, setup } from './helpers';
import { addDays, todayISO } from '../../src/core/dates';
import { takeSnapshot } from '../../src/server/snapshot';

let ctx: Awaited<ReturnType<typeof setup>>;
let m: Awaited<ReturnType<typeof seedDistributor>>;
let owner: string, manager: string, op: string;

async function as(token: string, method: string, url: string, payload?: unknown) {
  const res = await ctx.app.inject({ method: method as never, url, payload: payload as never, headers: { 'x-stockwell-token': token } });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}
const login = async (name: string, password: string) => (await ctx.call('POST', '/api/login', { name, password })).token as string;
const receipt = (t: string, date: string) => as(t, 'POST', '/api/vouchers', { type: 'receipt', date, accountId: m.bank.id, entries: [{ ledgerId: m.ramesh.id, amount: 1000 }] });

beforeEach(async () => {
  ctx = await setup();
  m = await seedDistributor(ctx.call);
  await ctx.call('POST', '/api/users', { name: 'Papa', role: 'owner', password: 'secret1' });
  owner = await login('Papa', 'secret1');
  expect((await as(owner, 'POST', '/api/users', { name: 'Mina', role: 'manager', password: 'manager1' })).body.role).toBe('manager');
  expect((await as(owner, 'POST', '/api/users', { name: 'Ramesh', role: 'operator', password: 'bill123' })).body.role).toBe('operator');
  manager = await login('Mina', 'manager1');
  op = await login('Ramesh', 'bill123');
});

describe('Manager', () => {
  it('sees and changes everything in the books', async () => {
    const old = await receipt(manager, '2026-10-01');
    expect(old.status).toBe(200);
    for (const url of ['/api/reports/profit-loss', '/api/reports/balance-sheet', '/api/reports/trial-balance', '/api/audit', '/api/dashboard', '/api/users']) {
      expect((await as(manager, 'GET', url)).status, url).toBe(200);
    }
    expect((await as(manager, 'POST', `/api/vouchers/${old.body.id}/cancel`)).status).toBe(200);
    expect((await as(manager, 'PUT', '/api/company', { name: 'Samal Distributors Pvt' })).status).toBe(200);
    expect((await as(manager, 'GET', '/api/session')).body.user.role).toBe('manager');
  });

  it('adds and looks after Billing operators, but never makes or changes an Owner or another Manager', async () => {
    expect((await as(manager, 'POST', '/api/users', { name: 'Biju', role: 'operator', password: 'bill456' })).status).toBe(200);
    expect((await as(manager, 'POST', '/api/users', { name: 'Boss', role: 'owner', password: 'boss1234' })).status).toBe(403);
    expect((await as(manager, 'POST', '/api/users', { name: 'Mgr2', role: 'manager', password: 'mgr21234' })).status).toBe(403);
    const users = (await as(owner, 'GET', '/api/users')).body as any[];
    const id = (n: string) => users.find((u) => u.name === n).id;
    expect((await as(manager, 'PUT', `/api/users/${id('Ramesh')}`, { password: 'newpass1' })).status).toBe(200);
    expect((await as(manager, 'PUT', `/api/users/${id('Ramesh')}`, { role: 'manager' })).status).toBe(403);
    expect((await as(manager, 'PUT', `/api/users/${id('Papa')}`, { active: false })).status).toBe(403);
    expect((await as(manager, 'PUT', `/api/users/${id('Papa')}`, { password: 'hacked12' })).status).toBe(403);
    // Their own password, yes; promoting themselves, no.
    expect((await as(manager, 'PUT', `/api/users/${id('Mina')}`, { password: 'manager2' })).status).toBe(200);
    const again = await login('Mina', 'manager2');
    expect((await as(again, 'PUT', `/api/users/${id('Mina')}`, { role: 'owner' })).status).toBe(403);
  });

  it('is listed between Owners and Billing operators, and an Owner can change anyone\'s role', async () => {
    expect(((await as(owner, 'GET', '/api/users')).body as any[]).map((u) => `${u.name}:${u.role}`)).toEqual(['Papa:owner', 'Mina:manager', 'Ramesh:operator']);
    const ramesh = ((await as(owner, 'GET', '/api/users')).body as any[]).find((u) => u.name === 'Ramesh').id;
    expect((await as(owner, 'PUT', `/api/users/${ramesh}`, { role: 'manager' })).body.role).toBe('manager');
    // A new role logs the person out, so the new rights start with a fresh login.
    expect((await as(op, 'GET', '/api/ledgers')).status).toBe(401);
    expect((await as(await login('Ramesh', 'bill123'), 'GET', '/api/reports/profit-loss')).status).toBe(200);
  });

  it('does not count as the last Owner, and keeps its role in backups', async () => {
    const papa = ((await as(owner, 'GET', '/api/users')).body as any[]).find((u) => u.name === 'Papa').id;
    expect((await as(owner, 'PUT', `/api/users/${papa}`, { role: 'manager' })).body.error).toMatch(/at least one active Owner/);
    const snap = takeSnapshot(ctx.books.db, { app: 'test', company: { id: '100000', name: 'x' } }) as any;
    const users = JSON.stringify(snap).includes('"manager"');
    expect(users).toBe(true);
  });
});

describe('Billing operator', () => {
  it('enters vouchers for today and the 3 days before, but not older or later', async () => {
    expect((await receipt(op, todayISO())).status).toBe(200);
    expect((await receipt(op, addDays(todayISO(), -3))).status).toBe(200);
    const older = await receipt(op, addDays(todayISO(), -4));
    expect(older.status).toBe(403);
    expect(older.body.error).toMatch(/last 3 days/);
    expect((await receipt(op, addDays(todayISO(), 1))).status).toBe(403);
    const ps = await as(op, 'POST', '/api/vouchers', { type: 'physical_stock', date: todayISO(), lines: [{ itemId: m.ghee.id, qty: 0 }] });
    expect(ps.status).toBe(403);
  });

  it('alters parties and items, but not their opening balance or opening stock', async () => {
    const led = (await as(op, 'GET', '/api/ledgers')).body.find((l: any) => l.id === m.ramesh.id);
    expect((await as(op, 'PUT', `/api/ledgers/${m.ramesh.id}`, { ...led, phone: '9437111111' })).status).toBe(200);
    const moved = await as(op, 'PUT', `/api/ledgers/${m.ramesh.id}`, { ...led, opening: 999999 });
    expect(moved.status).toBe(403);
    expect(moved.body.error).toMatch(/opening/);
    expect((await as(op, 'PUT', `/api/items/${m.ghee.id}`, { sale_rate: 61000 })).status).toBe(200);
    expect((await as(op, 'PUT', `/api/items/${m.ghee.id}`, { opening_qty: 500 })).status).toBe(403);
    // As the item screen saves it: everything it loaded, with the opening date shown as the books' first day.
    const item = (await as(op, 'GET', `/api/items/${m.ghee.id}`)).body;
    const from = (await as(op, 'GET', '/api/company')).body.books_from;
    delete item.rates; delete item.prices;
    const screen = await as(op, 'PUT', `/api/items/${m.ghee.id}`, { ...item, opening_date: item.opening_date ?? from, opening_qty: Number(item.opening_qty), mrp: 70000 });
    expect(screen.status, JSON.stringify(screen.body)).toBe(200);
    expect((await as(op, 'PUT', `/api/items/${m.ghee.id}`, { ...item, opening_date: '2026-01-01', rev: undefined })).status).toBe(403);
    expect((await as(op, 'PUT', `/api/items/${m.ghee.id}`, { gst_rate: 5 })).body.error).toMatch(/GST/);
    expect((await as(manager, 'PUT', `/api/items/${m.ghee.id}`, { gst_rate: 5 })).status).toBe(200);
  });

  it('creates parties and items, but without an opening balance or opening stock', async () => {
    const debtors = ((await as(op, 'GET', '/api/groups')).body as any[]).find((g) => g.name === 'Sundry Debtors').id;
    expect((await as(op, 'POST', '/api/ledgers', { name: 'New Shop', group_id: debtors, opening: 0 })).status).toBe(200);
    expect((await as(op, 'POST', '/api/ledgers', { name: 'Old Shop', group_id: debtors, opening: 777777 })).status).toBe(403);
    expect((await as(manager, 'POST', '/api/ledgers', { name: 'Old Shop', group_id: debtors, opening: 777777 })).status).toBe(200);
  });

  it('marks an old cheque bounced only with a bounce date in the last few days', async () => {
    const old = await receipt(owner, addDays(todayISO(), -20));
    expect((await as(op, 'POST', `/api/vouchers/${old.body.id}/bounce`, {})).status).toBe(403);
    expect((await as(op, 'POST', `/api/vouchers/${old.body.id}/bounce`, { date: addDays(todayISO(), 30) })).status).toBe(403);
    expect((await as(op, 'POST', `/api/vouchers/${old.body.id}/bounce`, { date: todayISO() })).status).toBe(200);
  });

  it('marks cheques and sees the bank, TDS and GSTR-2B reports, but not profit, the balance sheet or the edit log', async () => {
    for (const url of ['/api/reports/tds', `/api/reports/brs/${m.bank.id}`, '/api/reports/day-book', `/api/reports/stock-summary?asOf=${todayISO()}`]) {
      expect((await as(op, 'GET', url)).status, url).toBe(200);
    }
    for (const url of ['/api/reports/profit-loss', '/api/reports/balance-sheet', '/api/reports/trial-balance', '/api/audit', '/api/dashboard', '/api/users']) {
      expect((await as(op, 'GET', url)).status, url).toBe(403);
    }
    const r = await receipt(op, todayISO());
    expect((await as(op, 'DELETE', `/api/vouchers/${r.body.id}`)).status).toBe(403);
    expect((await as(op, 'POST', `/api/vouchers/${r.body.id}/cancel`)).status).toBe(403);
    expect((await as(op, 'PUT', '/api/company', { name: 'X' })).status).toBe(403);
    expect((await as(op, 'POST', '/api/items/gst-rate', { itemIds: [m.ghee.id], rate: 5, from: todayISO() })).status).toBe(403);
  });
});
