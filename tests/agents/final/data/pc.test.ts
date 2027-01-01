// Final data-safety round: the Windows app on its own (main PC + LAN).
// (a) A books file made by the Windows app of the live version (branch q83y7z, in /tmp/old-stockwell) opened by the
//     new Windows app: same reports, logins and roles; the old app's own backup file restores in the new one.
// (b) The main PC's server runs all day: its memory must not grow with every bill saved.
//   npx vitest run tests/agents/final/data/pc.test.ts
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../../../../src/server/app';
import { seedDistributor } from '../../../api/helpers';
import { OLD_ROOT } from './cloud';

const haveOld = fs.existsSync(path.join(OLD_ROOT, 'src/server/app.ts')) && fs.existsSync(path.join(OLD_ROOT, 'node_modules/better-sqlite3'));
const URLS = ['/api/reports/trial-balance?asOf=2027-03-31', '/api/reports/stock-summary?asOf=2027-03-31', '/api/reports/outstanding?side=receivable&asOf=2027-03-31',
  '/api/reports/day-book?from=2026-04-01&to=2027-03-31', '/api/ledgers', '/api/items', '/api/company', '/api/gst/gstr1?period=2026-10', '/api/reports/ledger/1?from=2026-04-01&to=2027-03-31'];

type App = { app: { inject: (o: any) => Promise<any>; close: () => Promise<void> } };
const caller = (a: App, token?: string) => async (method: string, url: string, payload?: unknown) => {
  const r = await a.app.inject({ method, url, payload, headers: token ? { 'x-stockwell-token': token } : {} });
  const body = r.body ? JSON.parse(r.body) : null;
  if (r.statusCode >= 400) throw new Error(`${method} ${url}: ${r.statusCode} ${r.body}`);
  return body;
};

describe.runIf(haveOld)('an older Windows app\'s books file opened by the new Windows app', () => {
  it('opens with the same reports, the same logins and roles, and the old backup file restores', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-final-pcfile-'));
    const db = path.join(dir, 'stockwell.db');
    const old = await import(/* @vite-ignore */ path.join(OLD_ROOT, 'src/server/app.ts'));
    const o = await old.buildApp({ dbPath: db, defaultBackupDir: path.join(dir, 'Backups') });
    let call = caller(o);
    const m = await seedDistributor(call as never);
    await call('POST', '/api/vouchers', { type: 'purchase', date: '2026-10-01', partyId: m.supplier.id, lines: [{ itemId: m.ghee.id, qty: 30, rate: 55000 }, { itemId: m.curd.id, qty: 40, rate: 4000, batchNo: 'B1', expiryDate: '2026-12-31' }] });
    await call('POST', '/api/vouchers', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 12, rate: 60000 }, { itemId: m.curd.id, qty: 4, rate: 4500, batchNo: 'B1' }] });
    await call('POST', '/api/vouchers', { type: 'receipt', date: '2026-10-12', accountId: m.bank.id, entries: [{ ledgerId: m.ramesh.id, amount: 300000 }] });
    await call('POST', '/api/users', { name: 'Papa', role: 'owner', password: 'papa-pass-1' });
    const tokOld = (await call('POST', '/api/login', { name: 'Papa', password: 'papa-pass-1' })).token;
    call = caller(o, tokOld);
    await call('POST', '/api/users', { name: 'Mina', role: 'manager', password: 'mina-pass-1' });
    await call('POST', '/api/users', { name: 'Ravi', role: 'operator', password: 'ravi-pass-1' });
    await call('PUT', '/api/company', { lock_upto: '2026-10-31' });
    const before: Record<string, unknown> = {};
    for (const u of URLS) before[u] = await call('GET', u);
    const dl = await o.app.inject({ method: 'GET', url: '/api/backup/download', headers: { 'x-stockwell-token': tokOld } });
    expect(dl.statusCode).toBe(200);
    const oldBackup = Buffer.from(dl.rawPayload);
    await o.app.close();

    const n = await buildApp({ dbPath: db, defaultBackupDir: path.join(dir, 'Backups') });
    try {
      const login = async (name: string, password: string) => (await n.app.inject({ method: 'POST', url: '/api/login', payload: { name, password } })).statusCode === 200
        ? JSON.parse((await n.app.inject({ method: 'POST', url: '/api/login', payload: { name, password } })).body) : null;
      const papa = await login('Papa', 'papa-pass-1');
      expect(papa?.user.role).toBe('owner');
      expect((await login('Mina', 'mina-pass-1'))?.user.role).toBe('manager');
      expect((await login('Ravi', 'ravi-pass-1'))?.user.role).toBe('operator');
      const c = caller(n, papa.token);
      for (const u of URLS) { const now = await c('GET', u); if (process.env.SHOW_DIFF && JSON.stringify(now) !== JSON.stringify(before[u])) console.log(['DIFF', u, JSON.stringify(now), JSON.stringify(before[u])].join('\t')); expect(now, u).toEqual(before[u]); }
      // The lock still holds.
      await expect(c('POST', '/api/vouchers', { type: 'sales', date: '2026-10-20', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 1, rate: 60000 }] })).rejects.toThrow(/lock/i);
    } finally { await n.app.close(); }

    // The old app's download, brought in by the new Windows app as a company.
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-final-pcfile2-'));
    const pc = await buildApp({ dataDir: dir2 });
    try {
      await pc.app.inject({ method: 'PUT', url: '/api/company', payload: { name: 'Fresh PC' }, headers: { 'x-stockwell-company': '100000' } });
      const r = await pc.app.inject({ method: 'POST', url: '/api/companies/from-backup', payload: { data: oldBackup.toString('base64') }, headers: { 'x-stockwell-company': '100000' } });
      expect(r.statusCode, r.body).toBe(200);
      const id = JSON.parse(r.body).id;
      const t = JSON.parse((await pc.app.inject({ method: 'POST', url: '/api/login', payload: { name: 'Papa', password: 'papa-pass-1' }, headers: { 'x-stockwell-company': id } })).body).token;
      const tb = JSON.parse((await pc.app.inject({ method: 'GET', url: URLS[0], headers: { 'x-stockwell-company': id, 'x-stockwell-token': t } })).body);
      expect(tb).toEqual(before[URLS[0]]);
    } finally { await pc.app.close(); }
  }, 120_000);
});

describe('the main PC\'s server over a working day', () => {
  it('does not grow in memory with every bill saved (500 bills: under 150 MB more)', async () => {
    const a = await buildApp({ dbPath: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sw-final-mem-')), 'mem.db') });
    try {
      const call = caller(a);
      const m = await seedDistributor(call as never);
      await call('POST', '/api/vouchers', { type: 'purchase', date: '2026-10-01', partyId: m.supplier.id, lines: [{ itemId: m.ghee.id, qty: 100000, rate: 55000 }] });
      for (let i = 0; i < 50; i++) await call('POST', '/api/vouchers', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 1, rate: 60000 }] });
      (globalThis as any).gc?.();
      const start = process.memoryUsage().rss;
      for (let i = 0; i < 500; i++) await call('POST', '/api/vouchers', { type: 'sales', date: '2026-10-05', partyId: [m.ramesh.id, m.kalpana.id, m.kolkata.id][i % 3], lines: [{ itemId: m.ghee.id, qty: 1, rate: 60000 }] });
      (globalThis as any).gc?.();
      const grew = (process.memoryUsage().rss - start) / 1048576;
      fs.mkdirSync('/tmp/tools/data', { recursive: true });
      fs.writeFileSync('/tmp/tools/data/pc-memory.json', JSON.stringify({ bills: 500, grewMB: Math.round(grew) }));
      expect(grew, `the server grew ${Math.round(grew)} MB over 500 bills`).toBeLessThan(150);
    } finally { await a.app.close(); }
  }, 300_000);
});
