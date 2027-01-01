// Fixes from the click-by-click test round (Nov 2026): each test repeats a tester's steps through the API.
import { beforeEach, describe, expect, it } from 'vitest';
import { seedDistributor, setup } from './helpers';

let ctx: Awaited<ReturnType<typeof setup>>;
let m: Awaited<ReturnType<typeof seedDistributor>>;

beforeEach(async () => {
  ctx = await setup();
  m = await seedDistributor(ctx.call);
});

const buyGhee = (qty = 20) => ctx.call('POST', '/api/vouchers', { type: 'purchase', date: '2026-10-01', partyId: m.supplier.id, refNo: 'B1', lines: [{ itemId: m.ghee.id, qty, rate: 55000 }] });

describe('masters can be altered and deleted (M-03)', () => {
  it('alters, moves and deletes a group, and protects built-in ones', async () => {
    const g = await ctx.call('POST', '/api/groups', { name: 'Retailers Cuttack', parentId: m.g('Sundry Debtors') });
    const r = await ctx.call('PUT', `/api/groups/${g.id}`, { name: 'Retailers - Cuttack' });
    expect(r.name).toBe('Retailers - Cuttack');
    await expect(ctx.call('PUT', `/api/groups/${m.g('Sundry Debtors')}`, { name: 'Debtors' })).rejects.toThrow(/own groups/);
    await expect(ctx.call('DELETE', `/api/groups/${m.g('Sundry Debtors')}`)).rejects.toThrow(/cannot be deleted/);
    await expect(ctx.call('PUT', `/api/groups/${g.id}`, { parentId: g.id })).rejects.toThrow(/under itself/);
    const l = await ctx.call('POST', '/api/ledgers', { name: 'Cuttack Shop', group_id: g.id });
    await expect(ctx.call('DELETE', `/api/groups/${g.id}`)).rejects.toThrow(/Move them/);
    // A group with ledgers cannot change nature (that would move money between assets and income).
    await expect(ctx.call('PUT', `/api/groups/${g.id}`, { parentId: m.g('Indirect Incomes') })).rejects.toThrow(/only move under another asset/);
    await ctx.call('DELETE', `/api/ledgers/${l.id}`);
    await ctx.call('DELETE', `/api/groups/${g.id}`);
    expect((await ctx.call<any[]>('GET', '/api/groups')).some((x) => x.id === g.id)).toBe(false);
  });
  it('makes a primary group with its own nature', async () => {
    await expect(ctx.call('POST', '/api/groups', { name: 'Odd', parentId: null })).rejects.toThrow(/comes under/);
    const g = await ctx.call('POST', '/api/groups', { name: 'Head Office', parentId: null, nature: 'liability' });
    expect([g.parent_id, g.nature]).toEqual([null, 'liability']);
  });
  it('alters and deletes units, stock groups, items and godowns only when unused', async () => {
    const u = await ctx.call('POST', '/api/units', { symbol: 'Ctn', uqc: 'CTN' });
    expect((await ctx.call('PUT', `/api/units/${u.id}`, { symbol: 'Cartons' })).symbol).toBe('Cartons');
    await expect(ctx.call('DELETE', `/api/units/${m.pcs}`)).rejects.toThrow(/unit of/);
    await ctx.call('DELETE', `/api/units/${u.id}`);
    await expect(ctx.call('POST', '/api/units', { symbol: 'x'.repeat(300) })).rejects.toThrow(/too long/);

    const sg = await ctx.call('POST', '/api/stock-groups', { name: 'ITC' });
    expect((await ctx.call('PUT', `/api/stock-groups/${sg.id}`, { name: 'ITC Sunrise' })).name).toBe('ITC Sunrise');
    await ctx.call('DELETE', `/api/stock-groups/${sg.id}`);

    const item = await ctx.call('POST', '/api/items', { name: 'Spare item', unit_id: m.pcs, gst_rate: 5 });
    await ctx.call('DELETE', `/api/items/${item.id}`);
    await buyGhee();
    await expect(ctx.call('DELETE', `/api/items/${m.ghee.id}`)).rejects.toThrow(/used in vouchers/);

    const gd = await ctx.call('POST', '/api/godowns', { name: 'Damaged' });
    await expect(ctx.call('PUT', `/api/godowns/${gd.id}`, { name: 'y'.repeat(80) })).rejects.toThrow(/too long/);
    await expect(ctx.call('DELETE', '/api/godowns/1')).rejects.toThrow(/main godown/);
    await ctx.call('DELETE', `/api/godowns/${gd.id}`);
  });
  it('says plainly when a ledger has no group (M-08)', async () => {
    await expect(ctx.call('POST', '/api/ledgers', { name: 'No group' })).rejects.toThrow(/Choose the group/);
  });
});

describe('bills after renaming the Sales ledger (M-04)', () => {
  it('still post to it by default', async () => {
    await buyGhee();
    const sales = (await ctx.call<any[]>('GET', '/api/ledgers')).find((l) => l.name === 'Sales');
    await ctx.call('PUT', `/api/ledgers/${sales.id}`, { name: 'Sales GST' });
    const v = await ctx.call('POST', '/api/vouchers', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 1, rate: 60000 }] });
    expect(v.account_id).toBe(sales.id);
  });
});

describe('lists show the rate and balances that apply (M-05, R-11)', () => {
  it('shows the GST rate in force today after a dated change', async () => {
    await ctx.call('POST', '/api/items/gst-rate', { itemIds: [m.ghee.id], rate: 5, from: '2020-01-01' });
    const ghee = (await ctx.call<any[]>('GET', '/api/items')).find((i) => i.id === m.ghee.id);
    expect([ghee.gst_rate, ghee.gst_rate_now]).toEqual([12, 5]);
  });
  it('gives ledger balances as on the working date', async () => {
    await ctx.call('POST', '/api/vouchers', { type: 'payment', date: '2026-10-10', accountId: m.bank.id, entries: [{ ledgerId: m.supplier.id, amount: 100000 }] });
    const before = (await ctx.call<any[]>('GET', '/api/ledgers?asOf=2026-10-09')).find((l) => l.id === m.bank.id);
    const after = (await ctx.call<any[]>('GET', '/api/ledgers?asOf=2026-10-31')).find((l) => l.id === m.bank.id);
    expect(before.balance - after.balance).toBe(100000);
  });
});

describe('GSTR-1 on screen (R-04)', () => {
  it('lists each table with its vouchers and the cancelled bills', async () => {
    await buyGhee();
    await ctx.call('POST', '/api/vouchers', { type: 'sales', date: '2026-10-05', partyId: m.kalpana.id, lines: [{ itemId: m.ghee.id, qty: 2, rate: 60000 }] });
    const b2c = await ctx.call('POST', '/api/vouchers', { type: 'sales', date: '2026-10-06', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 1, rate: 60000 }] });
    const gone = await ctx.call('POST', '/api/vouchers', { type: 'sales', date: '2026-10-07', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 1, rate: 60000 }] });
    await ctx.call('POST', `/api/vouchers/${gone.id}/cancel`);
    const g1 = await ctx.call('GET', '/api/gst/gstr1?period=2026-10');
    const total = g1.sections.reduce((a: number, s: any) => a + s.taxable, 0);
    expect(total).toBe(g1.summary.taxable + g1.summary.nilExempt);
    expect(g1.sections.flatMap((s: any) => s.vouchers.map((v: any) => v.id))).toContain(b2c.id);
    expect(g1.cancelled.map((v: any) => v.id)).toEqual([gone.id]);
    for (const s of g1.sections) expect(s.vouchers.reduce((a: number, v: any) => a + v.taxable, 0)).toBe(s.taxable);
  });
});

describe('edit log (OFF-17)', () => {
  it('names the voucher and master, not internal ids', async () => {
    await buyGhee();
    const log = await ctx.call<any[]>('GET', '/api/audit?from=2000-01-01&to=2100-01-01');
    expect(log.some((r) => /^Purchase P\//.test(r.what))).toBe(true);
    expect(log.some((r) => r.what === 'Ledger Ramesh Stores' || /^Ledger /.test(r.what))).toBe(true);
    expect(log.every((r) => !/#\d+$/.test(r.what))).toBe(true);
  });
});

describe('company settings checks (OFF-15)', () => {
  it('refuses an empty name, bad PIN and e-mail, a relative backup folder and the same cloud folder', async () => {
    await expect(ctx.call('PUT', '/api/company', { name: '  ' })).rejects.toThrow(/cannot be empty/);
    await expect(ctx.call('PUT', '/api/company', { pincode: 'abcdef' })).rejects.toThrow(/6 digits/);
    await expect(ctx.call('PUT', '/api/company', { email: 'not-an-email' })).rejects.toThrow(/e-mail/);
    await expect(ctx.call('PUT', '/api/company', { backup_dir: 'my backups' })).rejects.toThrow(/full path/);
    await expect(ctx.call('PUT', '/api/company', { backup_dir: 'D:\\B', cloud_backup_dir: 'd:\\b\\' })).rejects.toThrow(/different folder/);
    const c = await ctx.call('PUT', '/api/company', { price_levels: 'Wholesale, Retail, wholesale' });
    expect(c.price_levels).toBe('Wholesale, Retail');
  });
});

describe('sales register (R-14)', () => {
  it('keeps a month that has only cancelled bills', async () => {
    await buyGhee();
    const v = await ctx.call('POST', '/api/vouchers', { type: 'sales', date: '2026-11-02', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 1, rate: 60000 }] });
    await ctx.call('POST', `/api/vouchers/${v.id}/cancel`);
    const r = await ctx.call('GET', '/api/reports/register?type=sales&from=2026-04-01&to=2027-03-31');
    expect(r.months.find((x: any) => x.month === '2026-11')).toMatchObject({ count: 0, cancelled: 1 });
  });
});

describe('e-Way Bill file (R-16)', () => {
  it('refuses a party without a PIN code', async () => {
    await buyGhee(200);
    const v = await ctx.call('POST', '/api/vouchers', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 100, rate: 60000 }] });
    await ctx.call('PUT', `/api/ledgers/${m.ramesh.id}`, { pincode: '' });
    await expect(ctx.call('POST', '/api/gst/eway-json', { ids: [v.id] })).rejects.toThrow(/PIN code/);
  });
});

describe('two PCs altering the same voucher (OFF-01)', () => {
  it('refuses a save made from an out-of-date copy', async () => {
    await buyGhee();
    const v = await ctx.call('POST', '/api/vouchers', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 1, rate: 60000 }] });
    const copy = await ctx.call('GET', `/api/vouchers/${v.id}`);
    const body = { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 2, rate: 60000 }] };
    await ctx.call('PUT', `/api/vouchers/${v.id}`, { ...body, rev: copy.rev });
    await expect(ctx.call('PUT', `/api/vouchers/${v.id}`, { ...body, rev: copy.rev })).rejects.toThrow();
  });
});

describe('switching on batches for an item with stock (M-01)', () => {
  it('keeps that stock sellable', async () => {
    await buyGhee();
    await ctx.call('PUT', `/api/items/${m.ghee.id}`, { track_batch: 1 });
    const v = await ctx.call('POST', '/api/vouchers', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 1, rate: 60000 }] });
    expect(v.total).toBeGreaterThan(0);
  });
});
