// Problems a month-end tester found on the simulated month (tests/sim): a filed month's bills could still be
// changed, WhatsApp reminders asked shops in credit to pay, the edit log showed a later total as an edit's result,
// exempt milk counted towards the e-Way Bill limit, and a bill raised in a journal was due on the same day.
import { beforeEach, describe, expect, it } from 'vitest';
import { seedDistributor, setup } from './helpers';

let ctx: Awaited<ReturnType<typeof setup>>;
let m: Awaited<ReturnType<typeof seedDistributor>>;

beforeEach(async () => {
  ctx = await setup();
  m = await seedDistributor(ctx.call);
  await ctx.call('POST', '/api/vouchers', { type: 'purchase', date: '2026-09-01', partyId: m.supplier.id, refNo: 'PM/1', lines: [{ itemId: m.ghee.id, qty: 400, rate: 55000 }, { itemId: m.curd.id, qty: 400, rate: 4000, batchNo: 'B1', expiryDate: '2027-12-31' }] });
});

const sale = (date: string, qty = 2, party = m.ramesh.id) => ctx.call('POST', '/api/vouchers', { type: 'sales', date, partyId: party, lines: [{ itemId: m.ghee.id, qty, rate: 60000 }] });

describe('locking the books once GST is filed', () => {
  it('stops new, changed, cancelled and deleted vouchers on or before the lock date, for everyone', async () => {
    const oct = await sale('2026-10-15');
    const r = await ctx.call('POST', '/api/vouchers', { type: 'receipt', date: '2026-10-20', accountId: m.bank.id, entries: [{ ledgerId: m.ramesh.id, amount: 10000 }] });
    await ctx.call('PUT', '/api/company', { lock_upto: '31-10-26' });
    expect((await ctx.call('GET', '/api/company')).lock_upto).toBe('2026-10-31');
    await expect(sale('2026-10-31')).rejects.toThrow('locked up to 31-Oct-26');
    await expect(ctx.call('PUT', `/api/vouchers/${oct.id}`, { type: 'sales', date: oct.date, partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 3, rate: 60000 }] })).rejects.toThrow('locked');
    await expect(ctx.call('POST', `/api/vouchers/${oct.id}/cancel`)).rejects.toThrow('locked');
    await expect(ctx.call('DELETE', `/api/vouchers/${oct.id}`)).rejects.toThrow('locked');
    await expect(ctx.call('POST', `/api/vouchers/${r.id}/bounce`, { date: '2026-10-25' })).rejects.toThrow('locked');
    // Moving a November bill back into October is stopped too; November itself is open.
    const nov = await sale('2026-11-02');
    await expect(ctx.call('PUT', `/api/vouchers/${nov.id}`, { type: 'sales', date: '2026-10-30', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 2, rate: 60000 }] })).rejects.toThrow('locked');
    // A bounce in November of an October cheque is a November entry: allowed.
    await ctx.call('POST', `/api/vouchers/${r.id}/bounce`, { date: '2026-11-03' });
    // The Owner can unlock for a correction.
    await ctx.call('PUT', '/api/company', { lock_upto: '' });
    await ctx.call('POST', `/api/vouchers/${oct.id}/cancel`);
  });

  it('cannot be set beyond today or to something that is not a date', async () => {
    await expect(ctx.call('PUT', '/api/company', { lock_upto: '2099-01-31' })).rejects.toThrow('beyond today');
    await expect(ctx.call('PUT', '/api/company', { lock_upto: 'last month' })).rejects.toThrow();
  });
});

describe('WhatsApp payment reminder', () => {
  it('takes advances and returns off what is asked, and asks nothing of a shop in credit', async () => {
    const s = await sale('2026-11-02', 1);
    await ctx.call('POST', '/api/vouchers', { type: 'receipt', date: '2026-11-03', accountId: m.bank.id, entries: [{ ledgerId: m.ramesh.id, amount: 20000 }] });
    const part = await ctx.call('GET', `/api/reports/reminder/${m.ramesh.id}`);
    expect(part.total).toBe(s.total - 20000);
    expect(part.text).toContain(`Less R/`);
    await ctx.call('POST', '/api/vouchers', { type: 'receipt', date: '2026-11-04', accountId: m.bank.id, entries: [{ ledgerId: m.ramesh.id, amount: s.total }] });
    const credit = await ctx.call('GET', `/api/reports/reminder/${m.ramesh.id}`);
    expect(credit.total).toBe(0);
    expect(credit.text).toContain('Nothing is due');
    expect(credit.text).toContain('₹200.00 of yours is with us');
  });
});

describe('edit log', () => {
  it('shows each change with the total it made, not the total after later changes', async () => {
    const s = await sale('2026-11-02', 2);
    const v1 = await ctx.call('GET', `/api/vouchers/${s.id}`);
    await ctx.call('PUT', `/api/vouchers/${s.id}`, { type: 'sales', date: s.date, partyId: m.ramesh.id, rev: v1.rev, lines: [{ itemId: m.ghee.id, qty: 3, rate: 60000 }] });
    const v2 = await ctx.call('GET', `/api/vouchers/${s.id}`);
    await ctx.call('PUT', `/api/vouchers/${s.id}`, { type: 'sales', date: s.date, partyId: m.ramesh.id, rev: v2.rev, lines: [{ itemId: m.ghee.id, qty: 2, rate: 60000 }] });
    const log = (await ctx.call<any[]>('GET', '/api/audit')).filter((r) => r.entity === 'voucher' && r.entity_id === s.id && r.action === 'update');
    expect(log.map((r) => r.detail).sort()).toEqual([`was ₹${(s.total / 100).toFixed(2)}, now ₹${(v2.total / 100).toFixed(2)}`, `was ₹${(v2.total / 100).toFixed(2)}, now ₹${(s.total / 100).toFixed(2)}`].sort());
  });
});

describe('e-Way Bill limit', () => {
  it('leaves exempt goods out of the ₹50,000 (Rule 138)', async () => {
    const milk = await ctx.call('POST', '/api/items', { name: 'Go UHT Milk 1L', unit_id: m.pcs, hsn: '04012000', gst_rate: 0, taxability: 'exempt', sale_rate: 7000, purchase_rate: 6500 });
    await ctx.call('POST', '/api/vouchers', { type: 'purchase', date: '2026-09-02', partyId: m.supplier.id, refNo: 'PM/2', lines: [{ itemId: milk.id, qty: 2000, rate: 6500 }] });
    // ₹42,000 of ghee (₹47,040 with GST) and ₹70,000 of exempt milk: only the ghee counts, and it is under ₹50,000.
    const s = await ctx.call('POST', '/api/vouchers', { type: 'sales', date: '2026-11-05', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 70, rate: 60000 }, { itemId: milk.id, qty: 1000, rate: 7000 }] });
    const list = await ctx.call<any[]>('GET', '/api/gst/eway-candidates?from=2026-11-01&to=2026-11-30');
    expect(s.total).toBeGreaterThan(5000000);
    expect(list.map((x) => x.number)).toEqual([]);
    const big = await sale('2026-11-06', 80);
    expect((await ctx.call<any[]>('GET', '/api/gst/eway-candidates?from=2026-11-01&to=2026-11-30')).map((x) => x.number)).toEqual([big.number]);
  });
});

describe('a bill raised in a journal', () => {
  it('falls due after the party\'s credit days, like an invoice', async () => {
    await ctx.call('POST', '/api/vouchers', { type: 'journal', date: '2026-11-02', entries: [
      { ledgerId: m.capital.id, amount: 1260000 },
      { ledgerId: m.supplier.id, amount: -1260000, bills: [{ ref: 'SGT/311', amount: 1260000, kind: 'new' }] },
    ] });
    const b = (await ctx.call<any[]>('GET', `/api/reports/pending-bills/${m.supplier.id}?asOf=2026-11-10`)).find((x) => x.ref === 'SGT/311');
    expect(b.due_date).toBe('2026-12-02');
    expect(b.overdue_days).toBe(0);
  });
});

describe('a party whose GSTIN is from another state', () => {
  it('refuses a State that the GSTIN contradicts instead of changing it silently', async () => {
    const debtors = (await ctx.call('GET', '/api/groups')).find((g: any) => g.name === 'Sundry Debtors').id;
    // Howrah GSTIN (19) but Odisha picked: say so, keep nothing.
    await expect(ctx.call('POST', '/api/ledgers', { name: 'Howrah Traders', group_id: debtors, opening: 0, state_code: '21', gstin: '19AABCH1234K1ZO' }))
      .rejects.toThrow('belongs to West Bengal (19), but the State is set to Odisha (21)');
    // State left blank: filled from the GSTIN.
    const h = await ctx.call('POST', '/api/ledgers', { name: 'Howrah Traders', group_id: debtors, opening: 0, gstin: '19AABCH1234K1ZO' });
    expect(h.state_code).toBe('19');
    // Changing only the State later is checked against the GSTIN already saved.
    await expect(ctx.call('PUT', `/api/ledgers/${h.id}`, { state_code: '21' })).rejects.toThrow('belongs to West Bengal');
    // Changing both together is fine.
    const u = await ctx.call('PUT', `/api/ledgers/${h.id}`, { state_code: '37', gstin: '37AABCH1234K1ZQ' });
    expect(u.state_code).toBe('37');
  });
});
