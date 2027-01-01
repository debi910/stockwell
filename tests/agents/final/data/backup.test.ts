// Final data-safety round, part 2: backup and restore beyond what earlier rounds covered.
// (a) PC side: a "Download the books" file (not locked) edited by hand so its entries no longer balance must be
//     refused, not restored as books that do not add up.
// (b) Cloud: the nightly locked copy brought into a FRESH deploy (another Cloudflare account / persist folder):
//     the same books including every running balance, the logins with their passwords and roles, the company
//     settings; and the office PC linked to the new deploy still sends its bills into the books.
//   npx vitest run tests/agents/final/data/backup.test.ts                 (a)
//   npx vitest run --mode cloud tests/agents/final/data/backup.test.ts    (a) and (b)
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedDistributor, setup } from '../../../api/helpers';
import { buildApp } from '../../../../src/server/app';
import { packSnapshot, unpackSnapshot } from '../../../../src/server/snapshot';
import { addDays, todayISO } from '../../../../src/core/dates';
import { startFakeServices, type FakeServices } from '../../../fakes/backupServices';
import { Client, NEW_ROOT, SETUP_KEY, wrangler } from './cloud';

const onCloud = process.env.STOCKWELL_E2E_TARGET === 'cloud';
const KEY = 'SAML-FRSH-KEY9-ABCD-EFGH-JKLM-NPQR-STUV';
const today = todayISO();

describe('a hand-edited backup file', () => {
  it('whose entries no longer balance is refused, and no company is left behind', async () => {
    const c = await setup();
    const m = await seedDistributor(c.call);
    await c.call('POST', '/api/vouchers', { type: 'purchase', date: '2026-10-01', partyId: m.supplier.id, lines: [{ itemId: m.ghee.id, qty: 30, rate: 55000 }] });
    await c.call('POST', '/api/vouchers', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 12, rate: 60000 }] });
    const dl = await c.app.inject({ method: 'GET', url: '/api/backup/download' });
    expect(dl.statusCode).toBe(200);
    const snap = await unpackSnapshot(new Uint8Array(dl.rawPayload));
    const e = snap.tables.entries;
    const ai = e.columns.indexOf('amount');
    e.rows[e.rows.length - 1][ai] = Number(e.rows[e.rows.length - 1][ai]) + 100000; // ₹1,000 out of thin air
    const tampered = await packSnapshot(snap);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-final-tamper-'));
    const pc = await buildApp({ dataDir: dir });
    try {
      await pc.app.inject({ method: 'PUT', url: '/api/company', payload: { name: 'Fresh PC' } as never, headers: { 'x-stockwell-company': '100000' } });
      const before = JSON.parse((await pc.app.inject({ method: 'GET', url: '/api/companies/list' })).body);
      const r = await pc.app.inject({ method: 'POST', url: '/api/companies/from-backup', payload: { data: Buffer.from(tampered).toString('base64') } as never, headers: { 'x-stockwell-company': '100000' } });
      const after = JSON.parse((await pc.app.inject({ method: 'GET', url: '/api/companies/list' })).body);
      expect(r.statusCode, `a backup whose entries do not balance was restored: ${r.body}`).toBe(400);
      expect((after.companies ?? after).length).toBe((before.companies ?? before).length);
    } finally { await pc.app.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe.runIf(onCloud)('the nightly copy brought into a fresh deploy', () => {
  let fake: FakeServices;
  let old: Awaited<ReturnType<typeof wrangler>>, fresh: Awaited<ReturnType<typeof wrangler>>;
  let A = '';
  const ids: Record<string, number> = {};
  const before: Record<string, any> = {};
  const urls = () => [`/api/reports/trial-balance?asOf=${today}`, `/api/reports/outstanding?side=receivable&asOf=${today}`, `/api/reports/stock-summary?asOf=${today}`,
    `/api/reports/day-book?from=${addDays(today, -20)}&to=${today}`, `/api/company`, `/api/gst/gstr1?period=${today.slice(0, 7)}`,
    ...Object.entries(ids).filter(([k]) => k.startsWith('L:')).map(([, id]) => `/api/reports/ledger/${id}?from=${addDays(today, -40)}&to=${today}`)];
  beforeAll(async () => {
    fake = await startFakeServices();
    old = await wrangler(NEW_ROOT, fs.mkdtempSync(path.join(os.tmpdir(), 'sw-final-bk-old-')), { BACKUP_KEY: KEY, ...fake.vars });
    const o = new Client(old.base);
    A = (await o.post('/api/setup', { key: SETUP_KEY, company: { name: 'Samal Distributors' }, owner: { name: 'Owner', password: 'owner-pass-123' } })).body.id;
    await o.login('Owner', 'owner-pass-123');
    await o.post('/api/users', { name: 'Mina', role: 'manager', password: 'mina-pass-123' }, A);
    await o.post('/api/users', { name: 'Ravi', role: 'operator', password: 'ravi-pass-123' }, A);
    await o.put('/api/company', { address: 'Plot 12, Saheed Nagar', invoice_footer: 'Goods once sold…', upi_id: 'samal@upi', email_reminders: 1, msme_interest_rate: 19.5 }, A);
    const groups = (await o.get('/api/groups', A)).body;
    const g = (n: string) => groups.find((x: any) => x.name === n).id;
    const pcs = (await o.get('/api/units', A)).body.find((u: any) => u.symbol === 'Pcs').id;
    ids['L:ramesh'] = (await o.post('/api/ledgers', { name: 'Ramesh Stores', group_id: g('Sundry Debtors'), opening: 250000, credit_days: 15 }, A)).body.id;
    ids['L:supplier'] = (await o.post('/api/ledgers', { name: 'Parag Milk Foods Ltd', group_id: g('Sundry Creditors') }, A)).body.id;
    ids['L:bank'] = (await o.post('/api/ledgers', { name: 'SBI Current A/c', group_id: g('Bank Accounts'), opening: 5000000 }, A)).body.id;
    ids.ghee = (await o.post('/api/items', { name: 'Gowardhan Ghee 1L', unit_id: pcs, hsn: '0405', gst_rate: 12, sale_rate: 60000 }, A)).body.id;
    await o.post('/api/vouchers', { type: 'purchase', date: addDays(today, -20), partyId: ids['L:supplier'], lines: [{ itemId: ids.ghee, qty: 100, rate: 55000 }] }, A);
    for (let d = 15; d >= 1; d--) {
      const s = (await o.post('/api/vouchers', { type: 'sales', date: addDays(today, -d), partyId: ids['L:ramesh'], lines: [{ itemId: ids.ghee, qty: 2, rate: 60000 }] }, A)).body;
      if (d % 3 === 0) await o.post('/api/vouchers', { type: 'receipt', date: addDays(today, -d), accountId: ids['L:bank'], entries: [{ ledgerId: ids['L:ramesh'], amount: s.total, bills: [{ ref: s.number, amount: s.total, kind: 'agst' }] }] }, A);
    }
    for (const u of urls()) before[u] = (await o.get(u, A)).body;
    expect((await o.post('/api/backup', {}, A)).status).toBe(200);
    await old.stop();
    // The firm's Cloudflare account is lost: a fresh deploy (new persist folder) with the same backup key.
    fresh = await wrangler(NEW_ROOT, fs.mkdtempSync(path.join(os.tmpdir(), 'sw-final-bk-new-')), { BACKUP_KEY: KEY, ...fake.vars });
  }, 300_000);
  afterAll(async () => { await old?.stop(); await fresh?.stop(); await fake?.close(); });

  it('restores with every report and running balance identical, and the old logins work with their roles', async () => {
    const n = new Client(fresh.base);
    const S = (await n.post('/api/setup', { key: SETUP_KEY, company: { name: 'Temp' }, owner: { name: 'Owner', password: 'owner-pass-123' } })).body.id;
    await n.login('Owner', 'owner-pass-123');
    const file = [...fake.github.assets.values()].find((f) => f.name.endsWith(`${today}.swbk`))!;
    expect(file).toBeTruthy();
    const r = await n.post('/api/companies/from-backup', { data: file.bytes.toString('base64'), key: KEY }, S);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const R = r.body.id;
    await n.login('Owner', 'owner-pass-123');
    for (const u of urls()) {
      const now = (await n.get(u.replace(/ledger\/\d+/, (m) => m), R)).body;
      const strip = (x: any) => JSON.parse(JSON.stringify(x, (k, v) => (['id', 'last_login_at'].includes(k) ? undefined : v)));
      expect(strip(now), u).toEqual(strip(before[u]));
    }
    for (const [name, pw, role] of [['Mina', 'mina-pass-123', 'manager'], ['Ravi', 'ravi-pass-123', 'operator']]) {
      const c = new Client(fresh.base);
      const l = await c.loginIn(R, name, pw);
      expect(l.status, `${name}: ${JSON.stringify(l.body)}`).toBe(200);
      expect(l.body.user.role).toBe(role);
    }
  });

  it('an office PC linked to the fresh deploy sends its bills into the books (offline keys are made again)', async () => {
    const n = new Client(fresh.base);
    await n.login('Owner', 'owner-pass-123');
    const list = (await n.get('/api/companies/list')).body.companies;
    const R = list.find((c: any) => c.name !== 'Temp').id;
    const ravi = new Client(fresh.base); await ravi.loginIn(R, 'Ravi', 'ravi-pass-123');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-final-bk-pc-'));
    const pc = await buildApp({ dataDir: dir, offline: true, uiDir: path.resolve('dist/ui') });
    try {
      const v = await pc.cloudCopy!.linkWithLogin({ url: fresh.base, name: 'Owner', password: 'owner-pass-123', label: 'Office PC' });
      expect(v.last?.ok, JSON.stringify(v.last)).toBe(true);
      pc.sync!.online = false;
      const h = { 'x-stockwell-company': R };
      const tok = JSON.parse((await pc.app.inject({ method: 'POST', url: '/api/login', payload: { name: 'Ravi', password: 'ravi-pass-123' } as never, headers: h })).body).token;
      const ledgers = JSON.parse((await pc.app.inject({ method: 'GET', url: '/api/ledgers', headers: { ...h, 'x-stockwell-token': tok } })).body);
      const items = JSON.parse((await pc.app.inject({ method: 'GET', url: '/api/items', headers: { ...h, 'x-stockwell-token': tok } })).body);
      const s = await pc.app.inject({ method: 'POST', url: '/api/vouchers', payload: { type: 'sales', date: today, partyId: ledgers.find((l: any) => l.name === 'Ramesh Stores').id, lines: [{ itemId: items[0].id, qty: 1, rate: 60000 }] } as never, headers: { ...h, 'x-stockwell-token': tok } });
      expect(s.statusCode, s.body).toBe(200);
      pc.sync!.online = true;
      await pc.sync!.push();
      const st = pc.sync!.status().recent.find((x) => x.kind === 'voucher')!;
      expect(st.state, `${st.state}: ${st.error}`).toBe('sent');
    } finally { await pc.app.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  }, 120_000);
});
