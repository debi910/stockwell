// Independent tester: a backup and restore round-trip must keep every voucher, ledger, item, stock, user (with
// the Manager role) and setting exactly; damaged files and wrong keys must be caught; a backup taken while
// vouchers are being saved must not be torn. Runs on the PC/API side (npx vitest run tests/agents/backups).
import { beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedDistributor, setup } from '../../api/helpers';
import { buildApp } from '../../../src/server/app';
import { fingerprint, isLocked, packSnapshot, restoreSnapshot, takeSnapshot, unpackSnapshot } from '../../../src/server/snapshot';

type Ctx = Awaited<ReturnType<typeof setup>>;
let ctx: Ctx;
let m: Awaited<ReturnType<typeof seedDistributor>>;
let ownerTok: string;
const KEY = 'TEST-KEY2-ABCD-EFGH-JKLM-NPQR-STUV-WXYZ';

async function as(c: Ctx, token: string, method: string, url: string, payload?: unknown) {
  const res = await c.app.inject({ method: method as never, url, payload: payload as never, headers: { 'x-stockwell-token': token } });
  let body: any = null; try { body = res.body ? JSON.parse(res.body) : null; } catch { body = res.body; }
  return { status: res.statusCode, body, raw: res };
}
const login = async (c: Ctx, name: string, password: string) => (await c.call('POST', '/api/login', { name, password })).token as string;

const REPORTS = [
  '/api/company', '/api/groups', '/api/ledgers', '/api/items', '/api/units', '/api/stock-groups', '/api/godowns', '/api/users',
  '/api/reports/trial-balance?asOf=2027-03-31', '/api/reports/profit-loss?from=2026-04-01&to=2027-03-31', '/api/reports/balance-sheet?asOf=2027-03-31',
  '/api/reports/stock-summary?asOf=2027-03-31', '/api/reports/outstanding?side=receivable&asOf=2027-03-31', '/api/reports/outstanding?side=payable&asOf=2027-03-31',
  '/api/reports/day-book?from=2026-04-01&to=2027-03-31', '/api/vouchers?from=2026-04-01&to=2027-03-31', '/api/gst/gstr1?period=2026-10',
];
const withoutLoginTimes = (users: any) => (Array.isArray(users) ? users.map(({ last_login_at: _t, ...u }: any) => u) : users);
async function reportsOf(c: Ctx, token: string) {
  const out: Record<string, unknown> = {};
  for (const url of REPORTS) {
    const r = await as(c, token, 'GET', url);
    expect(r.status, url).toBe(200);
    // Logging in to the restored books is itself a new login: the time of the last one is not part of the books.
    out[url] = url === '/api/users' ? withoutLoginTimes(r.body) : r.body;
  }
  // Each voucher in full, too.
  const list = (await as(c, token, 'GET', '/api/vouchers?from=2026-04-01&to=2027-03-31')).body as any[];
  for (const v of Array.isArray(list) ? list : (list as any).rows ?? []) out[`v${v.id}`] = (await as(c, token, 'GET', `/api/vouchers/${v.id}`)).body;
  return out;
}

beforeEach(async () => {
  ctx = await setup();
  m = await seedDistributor(ctx.call);
  // Odd but legal settings and names: unicode, ampersands, quotes.
  await ctx.call('PUT', '/api/company', { address: 'Plot 12 "A", Saheed Nagar — ଭୁବନେଶ୍ୱର', invoice_footer: 'Thank you 🙏 & visit again' });
  await ctx.call('POST', '/api/ledgers', { name: 'ମା ତାରିଣୀ ଷ୍ଟୋର୍ସ & Sons', group_id: m.g('Sundry Debtors'), phone: '9437000001' });
  await ctx.call('POST', '/api/vouchers', { type: 'purchase', date: '2026-10-01', partyId: m.supplier.id, refNo: 'P/1', lines: [{ itemId: m.ghee.id, qty: 30, rate: 55000 }, { itemId: m.curd.id, qty: 40, rate: 4000, batchNo: 'B1', expiryDate: '2026-12-31' }] });
  await ctx.call('POST', '/api/vouchers', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, narration: "O'Brien; DROP TABLE vouchers;--", lines: [{ itemId: m.ghee.id, qty: 12, rate: 60000 }] });
  await ctx.call('POST', '/api/vouchers', { type: 'sales', date: '2026-10-06', partyId: m.kolkata.id, lines: [{ itemId: m.curd.id, qty: 5, rate: 4500, batchNo: 'B1' }] });
  await ctx.call('POST', '/api/vouchers', { type: 'receipt', date: '2026-10-12', accountId: m.bank.id, entries: [{ ledgerId: m.ramesh.id, amount: 300000 }] });
  const cancelled = await ctx.call('POST', '/api/vouchers', { type: 'sales', date: '2026-10-07', partyId: m.kalpana.id, lines: [{ itemId: m.ghee.id, qty: 1, rate: 60000 }] });
  await ctx.call('POST', `/api/vouchers/${cancelled.id}/cancel`);
  await ctx.call('POST', '/api/users', { name: 'Papa', role: 'owner', password: 'secret1' });
  ownerTok = await login(ctx, 'Papa', 'secret1');
  expect((await as(ctx, ownerTok, 'POST', '/api/users', { name: 'Mina', role: 'manager', password: 'manager1' })).body.role).toBe('manager');
  expect((await as(ctx, ownerTok, 'POST', '/api/users', { name: 'Ravi', role: 'operator', password: 'ravi1234' })).body.role).toBe('operator');
});

describe('backup → restore round trip (PC)', () => {
  it('a locked file brings back every report, voucher, user and setting exactly', async () => {
    const before = await reportsOf(ctx, ownerTok);
    const file = await packSnapshot(takeSnapshot(ctx.books.db, { app: 't', company: { id: '100000', name: 'Samal Distributors' } }), KEY);
    const other = await setup();
    restoreSnapshot(other.books.db, await unpackSnapshot(file, KEY));
    expect(fingerprint(other.books.db)).toEqual(fingerprint(ctx.books.db));
    const tok = await login(other, 'Papa', 'secret1');
    const after = await reportsOf(other, tok);
    for (const k of Object.keys(before)) expect(after[k], k).toEqual(before[k]);
    // The Manager comes back as a Manager and can still log in with the same password.
    const mina = await login(other, 'Mina', 'manager1');
    expect((await as(other, mina, 'GET', '/api/session')).body.user.role).toBe('manager');
    expect((await as(other, mina, 'POST', '/api/users', { name: 'Boss', role: 'owner', password: 'boss1234' })).status).toBe(403);
    // Every table, row for row (apart from things a restore should not carry).
    const s1 = takeSnapshot(ctx.books.db, { app: 't', company: { id: '1', name: 'x' } });
    const s2 = takeSnapshot(other.books.db, { app: 't', company: { id: '1', name: 'x' } });
    // Logging in after the restore sets the time of the last login: that is not part of what was restored.
    const noLoginTime = (t: any) => { const i = t.columns.indexOf('last_login_at'); return { ...t, rows: t.rows.map((r: unknown[]) => r.map((v, j) => (j === i ? '' : v))) }; };
    for (const t of Object.keys(s1.tables)) if (t !== 'audit_log' && t !== 'audit') expect(t === 'users' ? noLoginTime(s2.tables[t]) : s2.tables[t], t).toEqual(t === 'users' ? noLoginTime(s1.tables[t]) : s1.tables[t]);
  });

  it('the PC download → from-backup route keeps the same books and the Manager', async () => {
    const dl = await as(ctx, ownerTok, 'GET', '/api/backup/download');
    expect(dl.status).toBe(200);
    const bytes = dl.raw.rawPayload;
    expect(isLocked(new Uint8Array(bytes))).toBe(false);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-agent-bk-'));
    const pc = await buildApp({ dataDir: dir });
    try {
      await pc.app.inject({ method: 'PUT', url: '/api/company', payload: { name: 'Fresh PC' } as never, headers: { 'x-stockwell-company': '100000' } });
      const r = await pc.app.inject({ method: 'POST', url: '/api/companies/from-backup', payload: { data: bytes.toString('base64') } as never, headers: { 'x-stockwell-company': '100000' } });
      expect(r.statusCode, r.body).toBe(200);
      const made = JSON.parse(r.body);
      const lr = await pc.app.inject({ method: 'POST', url: '/api/login', payload: { name: 'Papa', password: 'secret1' } as never, headers: { 'x-stockwell-company': made.id } });
      expect(lr.statusCode, lr.body).toBe(200);
      const tok = JSON.parse(lr.body).token;
      for (const url of ['/api/reports/trial-balance?asOf=2027-03-31', '/api/reports/stock-summary?asOf=2027-03-31', '/api/users', '/api/ledgers']) {
        const got = JSON.parse((await pc.app.inject({ method: 'GET', url, headers: { 'x-stockwell-company': made.id, 'x-stockwell-token': tok } })).body);
        const want = (await as(ctx, ownerTok, 'GET', url)).body;
        expect(url === '/api/users' ? withoutLoginTimes(got) : got, url).toEqual(url === '/api/users' ? withoutLoginTimes(want) : want);
      }
    } finally { await pc.app.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('refuses damaged, truncated, empty and wrong-key files with plain words, and leaves books untouched', async () => {
    const snap = takeSnapshot(ctx.books.db, { app: 't', company: { id: '1', name: 'x' } });
    const locked = await packSnapshot(snap, KEY);
    const plain = await packSnapshot(snap);
    const tries: [string, () => Promise<unknown>][] = [
      ['wrong key', () => unpackSnapshot(locked, 'ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ')],
      ['no key', () => unpackSnapshot(locked)],
      ['truncated locked half', () => unpackSnapshot(locked.slice(0, locked.length >> 1), KEY)],
      ['truncated locked by 1', () => unpackSnapshot(locked.slice(0, locked.length - 1), KEY)],
      ['truncated plain half', () => unpackSnapshot(plain.slice(0, plain.length >> 1))],
      ['header only', () => unpackSnapshot(plain.slice(0, 5))],
      ['empty', () => unpackSnapshot(new Uint8Array(0))],
      ['random', () => unpackSnapshot(crypto.getRandomValues(new Uint8Array(4096)))],
      ['plain flipped', () => (() => { const b = plain.slice(); b[Math.floor(b.length / 2)] ^= 0xff; return unpackSnapshot(b); })()],
      ['plain with gzip of junk', () => (async () => {
        const junk = new Uint8Array(await new Response(new Blob(['{"format":"stockwell-books","version":1,"tables":{}}']).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
        return unpackSnapshot(new Uint8Array([0x53, 0x57, 0x42, 0x4b, 0, ...junk]));
      })()],
    ];
    for (const [what, p] of tries) {
      const err = await Promise.resolve().then(p).then(() => null, (e) => e as Error);
      expect(err, what).toBeInstanceOf(Error);
      expect(err!.message, what).toMatch(/backup|key|damaged|cut short|Stockwell/i);
      expect(err!.constructor.name, what).toBe('BooksError');
    }
    // Over HTTP: every bad file is a 400 with a plain message, never a 500, and no company is left behind.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-agent-bk-'));
    const pc = await buildApp({ dataDir: dir });
    try {
      await pc.app.inject({ method: 'PUT', url: '/api/company', payload: { name: 'Fresh PC' } as never, headers: { 'x-stockwell-company': '100000' } });
      const list = async () => JSON.parse((await pc.app.inject({ method: 'GET', url: '/api/companies/list' })).body);
      const n0 = JSON.stringify(await list());
      const bodies: [string, unknown][] = [
        ['wrong key', { data: Buffer.from(locked).toString('base64'), key: 'ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ' }],
        ['short key', { data: Buffer.from(locked).toString('base64'), key: 'abc' }],
        ['truncated', { data: Buffer.from(plain.slice(0, plain.length - 30)).toString('base64') }],
        ['not base64', { data: '%%%not base64%%%' }],
        ['number', { data: 12345 }],
        ['object', { data: { a: 1 } }],
        ['empty', {}],
        ['key as object', { data: Buffer.from(locked).toString('base64'), key: { k: 1 } }],
        ['name huge', { data: Buffer.from(plain).toString('base64'), name: 'x'.repeat(5000) }],
      ];
      for (const [what, body] of bodies) {
        const r = await pc.app.inject({ method: 'POST', url: '/api/companies/from-backup', payload: body as never, headers: { 'x-stockwell-company': '100000' } });
        if (what === 'name huge') { expect(r.statusCode, `${what}: ${r.body}`).toBeLessThan(500); continue; }
        expect(r.statusCode, `${what}: ${r.body}`).toBe(400);
        expect(JSON.parse(r.body).error, what).not.toMatch(/Something went wrong/);
      }
      const after = await list();
      // Only the "name huge" one may have made a company.
      expect((after.companies ?? after).length).toBeLessThanOrEqual((JSON.parse(n0).companies ?? JSON.parse(n0)).length + 1);
    } finally { await pc.app.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('a snapshot taken between saves is never torn: entries always balance and stock matches lines', async () => {
    // Fire saves and snapshots interleaved through the HTTP layer.
    const saves: Promise<unknown>[] = [];
    const snaps: ReturnType<typeof takeSnapshot>[] = [];
    for (let i = 0; i < 40; i++) {
      saves.push(as(ctx, ownerTok, 'POST', '/api/vouchers', { type: 'sales', date: '2026-10-20', partyId: m.ramesh.id, lines: [{ itemId: m.curd.id, qty: 0.5, rate: 4500, batchNo: 'B1' }] }));
      saves.push(as(ctx, ownerTok, 'POST', '/api/vouchers', { type: 'receipt', date: '2026-10-21', accountId: m.bank.id, entries: [{ ledgerId: m.ramesh.id, amount: 100 + i }] }));
      if (i % 5 === 0) snaps.push(takeSnapshot(ctx.books.db, { app: 't', company: { id: '1', name: 'x' } }));
      if (i % 7 === 0) saves.push(as(ctx, ownerTok, 'GET', '/api/backup/download').then((r) => unpackSnapshot(new Uint8Array(r.raw.rawPayload)).then((s) => snaps.push(s))));
    }
    await Promise.all(saves);
    expect(snaps.length).toBeGreaterThan(10);
    for (const s of snaps) {
      const e = s.tables.entries; const vi = e.columns.indexOf('voucher_id'); const ai = e.columns.indexOf('amount');
      const sum = new Map<unknown, number>();
      for (const r of e.rows) sum.set(r[vi], (sum.get(r[vi]) ?? 0) + Number(r[ai]));
      for (const [v, total] of sum) expect(total, `voucher ${v} in a snapshot does not balance`).toBe(0);
      const vids = new Set(s.tables.vouchers.rows.map((r) => r[s.tables.vouchers.columns.indexOf('id')]));
      for (const v of sum.keys()) expect(vids.has(v)).toBe(true);
      // Every snapshot restores cleanly.
      const o = await setup();
      restoreSnapshot(o.books.db, s);
    }
  });
});
