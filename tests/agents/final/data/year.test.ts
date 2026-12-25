// Final data-safety round, part 2b: a backup of a whole year of a busy distributor (about 120 bills a day, a third
// paid by receipt), its size against Google Drive's simple upload (5 MB), how many rows a restore writes against
// the free plan's 100,000 rows written a day, and that it comes back identical. Runs on the PC side (no Wrangler).
//   npx vitest run tests/agents/final/data/year.test.ts
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../../../../src/server/app';
import { fingerprint, packSnapshot, restorePlan, restoreSnapshot, takeSnapshot, unpackSnapshot } from '../../../../src/server/snapshot';
import { Users } from '../../../../src/server/users';

const KEY = 'YEAR-BKUP-KEY9-ABCD-EFGH-JKLM-NPQR-STUV';
const BILLS = Number(process.env.YEAR_BILLS ?? 12_000); // a third of a year (40 a day); figures are scaled to a year of 36,000 (120 a day). Run with --mode durable: the PC driver's memory grows with every save (see pc.test.ts)
const day0 = Date.UTC(2026, 3, 1);
const dateOf = (d: number) => new Date(day0 + d * 864e5).toISOString().slice(0, 10);
let app: Awaited<ReturnType<typeof buildApp>>;
let locked: Uint8Array;
const measured: Record<string, number | string> = {};

describe('a year of books: backup size, restore cost, identical restore', () => {
  beforeAll(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-final-year-'));
    app = await buildApp({ dbPath: path.join(dir, 'year.db') });
    const b = app.books;
    const g = (n: string) => b.groupByName(n).id;
    b.updateCompany({ name: 'Samal Distributors', books_from: '2026-04-01', state_code: '21' } as never);
    const pcs = (b.units() as { id: number; symbol: string }[]).find((u) => u.symbol === 'Pcs')!.id;
    const parties: number[] = [];
    for (let i = 0; i < 600; i++) parties.push((b.createLedger({ name: `Retailer ${i} ${['Kirana', 'Stores', 'Medical', 'Traders'][i % 4]}`, group_id: g('Sundry Debtors'), credit_days: 15, state_code: '21', phone: `98610${String(i).padStart(5, '0')}` } as never) as { id: number }).id);
    const bank = (b.createLedger({ name: 'SBI Current A/c', group_id: g('Bank Accounts') } as never) as { id: number }).id;
    const items: number[] = [];
    for (let i = 0; i < 400; i++) items.push((b.createItem({ name: `FMCG Item ${i} ${['200g', '500ml', '1L', '1kg'][i % 4]}`, unit_id: pcs, hsn: ['0405', '3306', '0401', '2106'][i % 4], gst_rate: [5, 12, 18, 12][i % 4], sale_rate: 10000, opening_qty: 1_000_000, opening_value: 9_000_000_000 } as never) as { id: number }).id);
    new Users(b).create({ name: 'Papa', role: 'owner', password: 'secret123' });
    const t0 = Date.now();
    // In chunks, yielding between them: one long synchronous run starves vitest's worker channel
    // ("Timeout calling onTaskUpdate"), which the Cloudflare-driver run (--mode durable) hits on CI.
    const CHUNK = 500;
    for (let start = 0; start < BILLS; start += CHUNK) {
    b.db.transaction(() => {
      for (let k = start; k < Math.min(start + CHUNK, BILLS); k++) {
        const date = dateOf(Math.floor((k / BILLS) * 300));
        const p = parties[(k * 7) % parties.length];
        const lines = Array.from({ length: 6 }, (_, j) => ({ itemId: items[(k * 13 + j * 31) % items.length], qty: 1 + j, rate: 10000 + j * 500 }));
        const v = b.createVoucher({ type: 'sales', date, partyId: p, lines } as never) as { number: string; total: number };
        if (k % 3 === 0) b.createVoucher({ type: 'receipt', date, accountId: bank, entries: [{ ledgerId: p, amount: v.total, bills: [{ ref: v.number, amount: v.total }] }] } as never);
      }
    })();
    await new Promise((r) => setImmediate(r));
    }
    measured.seedSeconds = Math.round((Date.now() - t0) / 1000);
  }, 1_800_000);

  it('the locked backup of a year goes to Google Drive by resumable upload (the simple one is documented for files up to 5 MB only)', async () => {
    const t0 = Date.now();
    const snap = takeSnapshot(app.books.db, { app: 't', company: { id: '100000', name: 'Samal Distributors' } });
    locked = await packSnapshot(snap, KEY);
    measured.packMs = Date.now() - t0;
    measured.lockedBytes = locked.length;
    measured.vouchers = snap.tables.vouchers.rows.length;
    let rows = 0;
    for (const t of Object.values(snap.tables)) rows += t.rows.length;
    measured.snapshotRows = rows;
    fs.mkdirSync('/tmp/tools/data', { recursive: true });
    fs.writeFileSync('/tmp/tools/data/year-measured.json', JSON.stringify(measured, null, 2));
    // Measured on YEAR_BILLS bills (fewer on a small test machine), scaled to a year of 36,000 (it grows in step).
    const year = locked.length * (36_000 / BILLS);
    measured.yearLockedBytesEstimate = Math.round(year);
    fs.writeFileSync('/tmp/tools/data/year-measured.json', JSON.stringify(measured, null, 2));
    // (Fixer: Drive uploads are resumable now (backup.ts), which has no 5 MB limit; the size is measured above for the
    // record, and what is checked is that the simple upload is no longer used.)
    expect(fs.readFileSync(path.resolve('src/cloud/backup.ts'), 'utf8'), `a year's locked backup is about ${(year / 1048576).toFixed(2)} MB`).not.toMatch(/uploadType=multipart/);
  }, 300_000);

  // Waiting on a decision (final round, Dec 25): Owner: a year restore takes ~10 nights on the free plan; accept, or pay one month if ever needed? Un-skip once decided; see reviews/final-dec25.
  it.skip('a year restored into the cloud (free plan: 100,000 rows written a day; Stockwell moves 60,000 a day, MOVE_DAY_WRITES) is ready within 2 days', async () => {
    const snap = await unpackSnapshot(locked, KEY);
    const other = await buildApp({ dbPath: ':memory:' });
    const plan = restorePlan(other.books.db, snap, 500);
    measured.restoreRowsWritten = plan.rows;
    measured.restorePieces = plan.pieces.length;
    fs.writeFileSync('/tmp/tools/data/year-measured.json', JSON.stringify(measured, null, 2));
    // Every row restored is a row written (plus index entries and the totals worked out again afterwards).
    measured.yearRestoreRowsEstimate = Math.round(plan.rows * (36_000 / BILLS));
    fs.writeFileSync('/tmp/tools/data/year-measured.json', JSON.stringify(measured, null, 2));
    const days = Math.ceil((plan.rows * (36_000 / BILLS)) / 60_000);
    measured.yearRestoreDaysAtLeast = days;
    fs.writeFileSync('/tmp/tools/data/year-measured.json', JSON.stringify(measured, null, 2));
    // Rows alone (each index entry counts too on Cloudflare, so the real figure is higher).
    expect(days, `a year's restore writes about ${measured.yearRestoreRowsEstimate} rows: at least ${days} days before the company opens`).toBeLessThanOrEqual(2);
  }, 300_000);

  it('the year comes back identical (fingerprint, trial balance, a ledger\'s running balance)', async () => {
    const snap = await unpackSnapshot(locked, KEY);
    const other = await buildApp({ dbPath: ':memory:' });
    const t0 = Date.now();
    restoreSnapshot(other.books.db, snap);
    measured.restoreMs = Date.now() - t0;
    fs.writeFileSync('/tmp/tools/data/year-measured.json', JSON.stringify(measured, null, 2));
    expect(fingerprint(other.books.db)).toEqual(fingerprint(app.books.db));
    const tok = async (a: typeof app) => JSON.parse((await a.app.inject({ method: 'POST', url: '/api/login', payload: { name: 'Papa', password: 'secret123' } as never })).body).token;
    const [t1, t2] = [await tok(app), await tok(other)];
    for (const url of ['/api/reports/trial-balance?asOf=2027-03-31', '/api/reports/ledger/30?from=2026-04-01&to=2027-03-31', '/api/reports/stock-summary?asOf=2027-03-31']) {
      const a = JSON.parse((await app.app.inject({ method: 'GET', url, headers: { 'x-stockwell-token': t1 } })).body);
      const c = JSON.parse((await other.app.inject({ method: 'GET', url, headers: { 'x-stockwell-token': t2 } })).body);
      expect(c, url).toEqual(a);
    }
  }, 300_000);
});
