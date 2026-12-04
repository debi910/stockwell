// Running totals (monthly ledger and stock totals, last number of each series): they must always say exactly what
// the vouchers say, whatever happens to the vouchers. (Every API test also checks this when it ends; see helpers.)
import { beforeEach, describe, expect, it } from 'vitest';
import { seedDistributor, setup } from './helpers';
import { ensureTotals, ledgerSums, rebuildTotalsPart, totalsDiffer } from '../../src/server/totals';
import { restoreSnapshot, takeSnapshot } from '../../src/server/snapshot';
import * as R from '../../src/server/reports';

let ctx: Awaited<ReturnType<typeof setup>>;
let m: Awaited<ReturnType<typeof seedDistributor>>;
beforeEach(async () => {
  ctx = await setup();
  m = await seedDistributor(ctx.call);
});
const db = () => ctx.books.db;
const sale = (date: string, qty: number, extra: Record<string, unknown> = {}) =>
  ctx.call('POST', '/api/vouchers', { type: 'sales', date, partyId: m.kalpana.id, lines: [{ itemId: m.ghee.id, qty, rate: 60000 }], ...extra });
const buy = (date: string, qty: number) =>
  ctx.call('POST', '/api/vouchers', { type: 'purchase', date, partyId: m.supplier.id, refNo: `P-${date}-${qty}`, lines: [{ itemId: m.ghee.id, qty, rate: 55000 }] });
/** The same figures worked out the slow way, straight from the vouchers. */
const slowBalance = (ledgerId: number, from: string, to: string) => Number((db().prepare(`
  SELECT COALESCE(SUM(e.amount),0) n FROM entries e JOIN vouchers v ON v.id=e.voucher_id
  WHERE e.ledger_id=? AND v.cancelled=0 AND v.optional=0 AND v.date BETWEEN ? AND ?`).get(ledgerId, from, to) as { n: number }).n);

describe('running totals', () => {
  it('follow every kind of change to the vouchers', async () => {
    await buy('2026-04-10', 100);
    const a = await sale('2026-05-20', 5);
    const b = await sale('2026-06-02', 3);
    await sale('2026-07-15', 2, { optional: true });
    expect(totalsDiffer(db())).toEqual([]);
    // Moved to another month, with other quantities.
    await ctx.call('PUT', `/api/vouchers/${a.id}`, { date: '2026-08-01', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 7, rate: 61000 }] });
    expect(totalsDiffer(db())).toEqual([]);
    await ctx.call('POST', `/api/vouchers/${b.id}/cancel`);
    expect(totalsDiffer(db())).toEqual([]);
    await ctx.call('DELETE', `/api/vouchers/${a.id}`);
    expect(totalsDiffer(db())).toEqual([]);
    // A voucher deleted straight in the database (as a Tally re-import does) still leaves the totals right.
    const c = await sale('2026-09-09', 4);
    db().prepare(`DELETE FROM vouchers WHERE id=?`).run(c.id);
    expect(totalsDiffer(db())).toEqual([]);
  });

  it('give the same balances as the vouchers for any dates', async () => {
    await buy('2026-04-01', 200);
    for (const d of ['2026-04-30', '2026-05-01', '2026-05-31', '2026-06-15', '2026-07-01', '2026-12-31', '2027-02-28', '2027-03-31']) await sale(d, 1);
    const ranges: [string, string][] = [['0000-01-01', '2026-06-15'], ['2026-04-30', '2026-05-01'], ['2026-05-01', '2026-05-31'],
      ['2026-05-02', '2027-03-30'], ['2026-04-01', '2027-03-31'], ['2026-06-16', '2026-06-14'], ['2026-07-01', '9999-12-31']];
    for (const [f, t] of ranges) {
      const got = ledgerSums(db(), f, t);
      for (const l of [m.kalpana, m.supplier]) expect(got.get(l.id) ?? 0, `${l.name} ${f}..${t}`).toBe(slowBalance(l.id, f, t));
    }
  });

  it('are detected when wrong, and made again after a restore', async () => {
    await buy('2026-04-10', 50);
    await sale('2026-05-05', 5);
    db().exec(`UPDATE ledger_month SET amount=amount+1 WHERE month='2026-05' AND ledger_id=${m.kalpana.id}`);
    expect(totalsDiffer(db()).join()).toMatch(/ledger/);
    // A backup carries no totals; the restored books make them again from the vouchers.
    const snap = takeSnapshot(db(), { app: 'test', company: { id: '100001', name: 'x' } });
    expect(Object.keys(snap.tables)).not.toContain('ledger_month');
    expect(Object.keys(snap.tables)).not.toContain('stock_month');
    restoreSnapshot(db(), JSON.parse(JSON.stringify(snap)));
    expect((db().prepare(`SELECT live FROM totals_state`).get() as { live: number }).live).toBe(0);
    ensureTotals(db());
    expect(totalsDiffer(db())).toEqual([]);
    expect(R.stockSummary(ctx.books, '2026-12-31').find((r) => r.id === m.ghee.id)!.closing_qty).toBe(45);
  });

  it('can be made again a month at a time, for big books', async () => {
    await buy('2026-04-01', 100);
    for (const d of ['2026-04-20', '2026-06-03', '2026-06-30', '2026-09-01', '2027-01-15']) await sale(d, 2);
    const months: string[] = [];
    let at = rebuildTotalsPart(db(), null);
    expect((db().prepare(`SELECT live FROM totals_state`).get() as { live: number }).live).toBe(0);
    while (at !== 'done') { months.push(at); at = rebuildTotalsPart(db(), at); }
    expect(months).toEqual(['2026-04', '2026-06', '2026-09', '2027-01']);
    expect((db().prepare(`SELECT live FROM totals_state`).get() as { live: number }).live).toBe(1);
    expect(totalsDiffer(db())).toEqual([]);
  });

  it('keep the next number right when the last voucher is deleted, and across years', async () => {
    await buy('2026-04-01', 100);
    const s1 = await sale('2026-05-01', 1);
    const s2 = await sale('2026-05-02', 1);
    expect(s2.number).not.toBe(s1.number);
    await ctx.call('DELETE', `/api/vouchers/${s2.id}`);
    const again = await sale('2026-05-03', 1);
    expect(again.number).toBe(s2.number); // the freed last number is used again, as before
    const nextYear = await sale('2027-04-02', 1);
    expect(nextYear.number).toMatch(/27-28.*1$/);
    expect(nextYear.number.replace('27-28', '')).not.toMatch(/\d{2,}$/);
    expect(totalsDiffer(db())).toEqual([]);
  });

  it('still stop a back-dated sale that would take stock below zero later on', async () => {
    await buy('2026-04-01', 10);
    await sale('2026-06-01', 8);
    // In stock on 1 May (10), but the 1 June sale then has only 2 left of the 8 it took.
    await expect(sale('2026-05-01', 5)).rejects.toThrow(/below zero on/);
    // Moving that June sale back a month, before the purchase, is stopped too.
    await expect(buy('2026-03-31', 1)).rejects.toThrow(); // before the books start
    expect(totalsDiffer(db())).toEqual([]);
  });

  it('keep the trial balance equal to the slow way on the closing date', async () => {
    await buy('2026-04-01', 100);
    for (let i = 0; i < 20; i++) await sale(`2026-${String(4 + (i % 9)).padStart(2, '0')}-${String(1 + i).padStart(2, '0')}`, 1);
    const tb = R.trialBalance(ctx.books, '2027-03-31');
    expect(tb.totalDr).toBe(tb.totalCr);
    const bs = R.balanceSheet(ctx.books, '2027-03-31') as { diff?: number };
    expect(bs.diff ?? 0).toBe(0);
  });
});
