// A company's books as one .swbk file, and back: the base of cloud backups, the office PC's copy, and moving
// the books up to the cloud. Checked on both database drivers (npm test and npm run test:durable).
import { beforeEach, describe, expect, it } from 'vitest';
import { seedDistributor, setup } from './helpers';
import { fingerprint, isLocked, newBackupKey, packSnapshot, restoreSnapshot, takeSnapshot, unpackSnapshot, type Snapshot } from '../../src/server/snapshot';

let ctx: Awaited<ReturnType<typeof setup>>;
let m: Awaited<ReturnType<typeof seedDistributor>>;
const KEY = 'ABCD-EFGH-JKLM-NPQR-STUV-WXYZ-2345-6789';

beforeEach(async () => {
  ctx = await setup();
  m = await seedDistributor(ctx.call);
  // Groups inside groups, with a child made before its parent (moved under it later): a restore must still put
  // each parent in first.
  const debtors = m.g('Sundry Debtors');
  const early = await ctx.call('POST', '/api/groups', { name: 'Saheed Nagar Shops', parentId: debtors });
  const city = await ctx.call('POST', '/api/groups', { name: 'City Retailers', parentId: debtors });
  await ctx.call('PUT', `/api/groups/${early.id}`, { parentId: city.id });
  expect(early.id).toBeLessThan(city.id);
  await ctx.call('POST', '/api/vouchers', { type: 'purchase', date: '2026-10-01', partyId: m.supplier.id, refNo: 'P/1', lines: [{ itemId: m.ghee.id, qty: 30, rate: 55000 }, { itemId: m.curd.id, qty: 40, rate: 4000, batchNo: 'B1', expiryDate: '2026-12-31' }] });
  await ctx.call('POST', '/api/vouchers', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 12, rate: 60000 }] });
  await ctx.call('POST', '/api/vouchers', { type: 'sales', date: '2026-10-06', partyId: m.kolkata.id, lines: [{ itemId: m.curd.id, qty: 5, rate: 4500, batchNo: 'B1' }] });
  await ctx.call('POST', '/api/vouchers', { type: 'receipt', date: '2026-10-12', accountId: m.bank.id, entries: [{ ledgerId: m.ramesh.id, amount: 300000 }] });
  await ctx.call('POST', '/api/users', { name: 'Papa', role: 'owner', password: 'secret1' });
});

const snap = () => takeSnapshot(ctx.books.db, { app: '0.5.0', company: { id: '100000', name: 'Samal Distributors' } });

async function reportsOf(c: Awaited<ReturnType<typeof setup>>, token: string) {
  const get = async (url: string) => JSON.parse((await c.app.inject({ method: 'GET', url, headers: { 'x-stockwell-token': token } })).body);
  return {
    tb: await get('/api/reports/trial-balance?asOf=2026-10-31'),
    stock: await get('/api/reports/stock-summary?asOf=2026-10-31'),
    out: await get('/api/reports/outstanding?side=receivable&asOf=2026-10-31'),
    gstr1: await get('/api/gst/gstr1?period=2026-10'),
    company: await get('/api/company'),
    groups: await get('/api/groups'),
  };
}
const tokenOf = async (c: Awaited<ReturnType<typeof setup>>) => (await c.call('POST', '/api/login', { name: 'Papa', password: 'secret1' })).token as string;

describe('a company as one backup file', () => {
  it('comes back the same, to the paisa, through a locked file', async () => {
    const before = await reportsOf(ctx, await tokenOf(ctx));
    const s = snap();
    expect(s.tables.sessions).toBeUndefined();
    expect(s.tables.login_failures).toBeUndefined();
    const file = await packSnapshot(s, KEY);
    expect(isLocked(file)).toBe(true);
    // Nothing of the books can be read in the file.
    expect(Buffer.from(file).toString('latin1')).not.toContain('Ramesh');

    const other = await setup();
    const r = restoreSnapshot(other.books.db, await unpackSnapshot(file, KEY.toLowerCase().replace(/-/g, ' ')));
    expect(r.rows).toBeGreaterThan(50);
    expect(fingerprint(other.books.db)).toEqual(fingerprint(ctx.books.db));
    // The logins came along (same password); logins in use did not.
    const after = await reportsOf(other, await tokenOf(other));
    expect(after).toEqual(before);
    expect(after.tb.rows?.length ?? Object.keys(after.tb).length).toBeGreaterThan(0);
    // New entries carry on from the right numbers.
    const next = await other.call('POST', '/api/vouchers', { type: 'sales', date: '2026-10-20', partyId: m.kalpana.id, lines: [{ itemId: m.ghee.id, qty: 1, rate: 61000 }] }).catch((e) => e);
    expect(next).toBeInstanceOf(Error); // logins are on in the restored books, so a request without one is refused
    const tok = await tokenOf(other);
    const res = await other.app.inject({ method: 'POST', url: '/api/vouchers', headers: { 'x-stockwell-token': tok }, payload: { type: 'sales', date: '2026-10-20', partyId: m.kalpana.id, lines: [{ itemId: m.ghee.id, qty: 1, rate: 61000 }] } });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).number).toMatch(/3$/);
  });

  it('packs without a key for a download, and refuses wrong keys and changed files', async () => {
    const plain = await packSnapshot(snap());
    expect(isLocked(plain)).toBe(false);
    expect((await unpackSnapshot(plain)).company.name).toBe('Samal Distributors');
    const locked = await packSnapshot(snap(), KEY);
    await expect(unpackSnapshot(locked)).rejects.toThrow(/locked/);
    await expect(unpackSnapshot(locked, newBackupKey())).rejects.toThrow(/Wrong backup key/);
    await expect(unpackSnapshot(locked, 'short')).rejects.toThrow(/at least 24/);
    for (const at of [3, 4, 10, 25, locked.length - 1]) {
      const bad = locked.slice();
      bad[at] ^= 1;
      await expect(unpackSnapshot(bad, KEY)).rejects.toThrow(/not a Stockwell backup|newer Stockwell|Wrong backup key|changed or damaged|damaged/);
    }
    await expect(unpackSnapshot(locked.slice(0, 30), KEY)).rejects.toThrow(/cut short/);
    await expect(unpackSnapshot(new TextEncoder().encode('PK\x03\x04 a zip file'))).rejects.toThrow(/not a Stockwell backup/);
    const cut = plain.slice(0, plain.length - 20);
    await expect(unpackSnapshot(cut)).rejects.toThrow(/damaged/);
    // Two packings of the same books never look alike (fresh salt and IV).
    expect(Buffer.from(await packSnapshot(snap(), KEY)).equals(Buffer.from(locked))).toBe(false);
    expect(newBackupKey()).toMatch(/^([A-HJ-NP-Z2-9]{4}-){7}[A-HJ-NP-Z2-9]{4}$/);
  });

  it('refuses a plain file changed by hand: its checksum, and entries that no longer balance', async () => {
    const { gzipSync, gunzipSync } = await import('node:zlib');
    const plain = await packSnapshot(snap(), undefined, { check: true });
    const json = JSON.parse(gunzipSync(plain.subarray(5)).toString());
    expect(json.check).toMatch(/^[0-9a-f]{64}$/);
    expect((await unpackSnapshot(plain)).company.name).toBe('Samal Distributors');
    // Unpacked, an amount changed, packed again with gzip (not with Stockwell): the checksum no longer matches.
    const e = json.tables.entries;
    e.rows[0][e.columns.indexOf('amount')] += 100000;
    const edited = new Uint8Array([...plain.subarray(0, 5), ...gzipSync(JSON.stringify(json))]);
    await expect(unpackSnapshot(edited)).rejects.toThrow(/changed after Stockwell made it/);
    // Without a checksum (an older Stockwell's file, or the checksum taken out too): the entries do not balance.
    delete json.check;
    const other = await setup();
    const noCheck = await unpackSnapshot(new Uint8Array([...plain.subarray(0, 5), ...gzipSync(JSON.stringify(json))]));
    expect(() => restoreSnapshot(other.books.db, noCheck)).toThrow(/debits and credits .* do not match/);
    expect(fingerprint(other.books.db).vouchers).toBe(0);
  });

  it('changes nothing when a backup does not fit, and replaces everything when it does', async () => {
    const other = await setup();
    await other.call('PUT', '/api/company', { name: 'Other Books' });
    const keep = fingerprint(other.books.db);
    const tryRestore = (mutate: (s: Snapshot) => void) => {
      const s = structuredClone(snap());
      mutate(s);
      return () => restoreSnapshot(other.books.db, s);
    };
    expect(tryRestore((s) => { s.version = 99; })).toThrow(/newer Stockwell/);
    expect(tryRestore((s) => { s.tables.ledgers.columns.push('from_the_future'); s.tables.ledgers.rows.forEach((r) => r.push(1)); })).toThrow(/column this Stockwell does not know/);
    expect(tryRestore((s) => { s.tables.robots = { columns: ['id'], rows: [] }; })).toThrow(/table this Stockwell does not know/);
    expect(tryRestore((s) => { s.tables['x; DROP TABLE vouchers'] = { columns: [], rows: [] }; })).toThrow(/damaged/);
    expect(tryRestore((s) => { s.tables.ledgers.rows[0].pop(); })).toThrow(/damaged \(a row/);
    expect(tryRestore((s) => { s.tables.ledgers.rows[0][0] = { evil: 1 } as never; })).toThrow(/damaged \(a value/);
    // An entry pointing at a ledger that is not there: refused by the database, and all of it rolled back.
    expect(tryRestore((s) => { const e = s.tables.entries; e.rows[e.rows.length - 1][e.columns.indexOf('ledger_id')] = 99999; })).toThrow();
    expect(tryRestore((s) => { s.tables.company.rows = []; })).toThrow(/no company details/);
    expect(fingerprint(other.books.db)).toEqual(keep);
    expect(other.books.company().name).toBe('Other Books');
    // A good one replaces the other books entirely.
    restoreSnapshot(other.books.db, snap());
    expect(other.books.company().name).toBe('Samal Distributors');
    expect(fingerprint(other.books.db)).toEqual(fingerprint(ctx.books.db));
  });

  it('takes an older backup that lacks newer columns, filling their defaults', async () => {
    const s = snap();
    const u = s.tables.users;
    for (const col of ['totp_secret', 'totp_pending', 'totp_step', 'recovery']) {
      const i = u.columns.indexOf(col);
      u.columns.splice(i, 1);
      u.rows.forEach((r) => r.splice(i, 1));
    }
    const other = await setup();
    restoreSnapshot(other.books.db, s);
    expect(other.books.db.prepare(`SELECT totp_secret, recovery FROM users`).get()).toEqual({ totp_secret: '', recovery: '[]' });
    await tokenOf(other);
  });
});
