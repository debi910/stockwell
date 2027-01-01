// Independent tester, Stockwell Cloud (npx vitest run --mode cloud tests/agents/backups): backups while the places
// fail (500s, hangs, expired/revoked sign-in, corrupt copies), the restore drill, a backup during saves, and moving
// the books up from the PC as a .swbk. A proxy in front of the stand-in services can delay or hang requests.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from '../../e2e/server';
import { startFakeServices, type FakeServices } from '../../fakes/backupServices';
import { seedDistributor, setup } from '../../api/helpers';
import { unpackSnapshot } from '../../../src/server/snapshot';
import { todayISO } from '../../../src/core/dates';

const KEY = 'AGNT-BKUP-KEY9-ABCD-EFGH-JKLM-NPQR-STUV';
let srv: TestServer;
let fake: FakeServices;
let proxy: { base: string; hang: RegExp | null; delay: { re: RegExp; ms: number } | null; close(): Promise<void> };
const C = '100000';
const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10); // backups are named by India's date

async function startProxy(target: string) {
  const p = { hang: null as RegExp | null, delay: null as { re: RegExp; ms: number } | null };
  const hung: http.ServerResponse[] = [];
  const server = http.createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const c of req) parts.push(c as Buffer);
    const url = req.url ?? '/';
    if (p.hang && p.hang.test(url)) { hung.push(res); return; } // never answers
    if (p.delay && p.delay.re.test(url)) await new Promise((r) => setTimeout(r, p.delay!.ms));
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string' && !['host', 'content-length', 'connection'].includes(k)) headers[k] = v;
    try {
      const r = await fetch(target + url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : Buffer.concat(parts), redirect: 'manual' });
      const out: Record<string, string> = {};
      r.headers.forEach((v, k) => { if (!['content-encoding', 'transfer-encoding', 'content-length', 'connection'].includes(k)) out[k] = v; });
      res.writeHead(r.status, out);
      res.end(Buffer.from(await r.arrayBuffer()));
    } catch (e) { res.writeHead(502); res.end(String(e)); }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return Object.assign(p, {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => { for (const h of hung) h.destroy(); server.closeAllConnections?.(); return new Promise<void>((r) => server.close(() => r())); },
  });
}

async function raw(path: string, init: { method?: string; body?: unknown; cookie?: string; company?: string; signal?: AbortSignal } = {}) {
  return fetch(srv.base + path, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'), signal: init.signal,
    headers: { ...(init.body === undefined ? {} : { 'content-type': 'application/json' }), ...(init.cookie ? { cookie: init.cookie } : {}), 'x-stockwell-company': init.company ?? C },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}
const asJson = async (r: Response) => { const t = await r.text(); let b: any = t; try { b = JSON.parse(t); } catch { /* */ } return { status: r.status, body: b }; };
async function cookieFor(name: string, password: string, company = C) {
  const r = await raw('/api/login', { body: { name, password }, company });
  return r.headers.getSetCookie()[0]?.split(';')[0] ?? '';
}
const todays = (list: { name: string; bytes: Buffer }[]) => list.filter((f) => f.name === `stockwell-${C}-${today}.swbk`);
const backupNow = async (owner: string, body: unknown = {}, ms = 120_000) => asJson(await raw('/api/backup', { body, cookie: owner, signal: AbortSignal.timeout(ms) }));

describe.runIf(onCloud)('cloud backups when things go wrong', () => {
  let owner: string;
  let ids: { party: number; item: number; bank: number };
  beforeAll(async () => {
    fake = await startFakeServices();
    proxy = await startProxy(fake.base);
    const vars = Object.fromEntries(Object.entries(fake.vars).map(([k, v]) => [k, v.replace(fake.base, proxy.base)]));
    srv = await startServer({ name: 'agent-cloud-faults', company: 'Samal Distributors', vars: { BACKUP_KEY: KEY, ...vars } });
    owner = await cookieFor(CLOUD_OWNER.name, CLOUD_OWNER.password);
    const groups = await srv.call('/api/groups');
    const gid = (n: string) => groups.find((g: any) => g.name === n).id;
    const units = await srv.call('/api/units');
    const party = await srv.call('/api/ledgers', { name: 'ମା ତାରିଣୀ & Sons', group_id: gid('Sundry Debtors') });
    const supplier = await srv.call('/api/ledgers', { name: 'Parag Milk Foods Ltd', group_id: gid('Sundry Creditors') });
    const bank = await srv.call('/api/ledgers', { name: 'SBI', group_id: gid('Bank Accounts') });
    const item = await srv.call('/api/items', { name: 'Ghee 1L', unit_id: units.find((u: any) => u.symbol === 'Pcs').id, hsn: '0405', gst_rate: 12, sale_rate: 60000, purchase_rate: 55000 });
    await srv.call('/api/vouchers', { type: 'purchase', date: todayISO(), partyId: supplier.id, refNo: 'P/1', lines: [{ itemId: item.id, qty: 500, rate: 55000 }] });
    await srv.call('/api/vouchers', { type: 'sales', date: todayISO(), partyId: party.id, lines: [{ itemId: item.id, qty: 7, rate: 60000 }] });
    await srv.call('/api/users', { name: 'Mina', role: 'manager', password: 'mina-pass-1' });
    ids = { party: party.id, item: item.id, bank: bank.id };
  }, 180_000);
  afterAll(async () => { await srv?.close(); await proxy?.close(); await fake?.close(); });

  it('a first good backup lands at both places', async () => {
    const r = await backupNow(owner);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(todays([...fake.drive.files.values()])).toHaveLength(1);
    expect(todays([...fake.github.assets.values()])).toHaveLength(1);
  });

  it('Drive upload 500: plain message, GitHub copy made, and today\'s earlier Drive copy is not lost', async () => {
    const driveBefore = todays([...fake.drive.files.values()]).map((f) => Buffer.from(f.bytes));
    fake.fail('drive-upload', 500);
    const r = await backupNow(owner);
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/^Google Drive: upload the backup failed \(500\)/);
    expect(todays([...fake.github.assets.values()])).toHaveLength(1);
    const st = (await asJson(await raw('/api/backup/status', { cookie: owner }))).body;
    expect(st.runs[0].places.map((p: any) => [p.place, p.ok])).toEqual([['Google Drive', false], ['GitHub', true]]);
    // The copy kept on Drive from earlier today should still be there: the failed upload should not have removed it first.
    expect(driveBefore).toHaveLength(1);
    expect(todays([...fake.drive.files.values()]), 'today\'s Drive copy was deleted before the new upload, and the upload failed').toHaveLength(1);
  });

  it('GitHub upload 500: Drive copy made, plain message, and today\'s earlier GitHub copy is not lost', async () => {
    expect((await backupNow(owner)).status).toBe(200);
    fake.fail('github-upload', 500);
    const r = await backupNow(owner);
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/GitHub: upload the backup failed \(500\)/);
    expect(todays([...fake.drive.files.values()])).toHaveLength(1);
    expect(todays([...fake.github.assets.values()]), 'today\'s GitHub copy was deleted before the new upload, and the upload failed').toHaveLength(1);
  });

  it('a revoked Google sign-in says to connect again, and GitHub still gets its copy', async () => {
    fake.fail('drive-token', 400);
    const r = await backupNow(owner);
    expect(r.status).toBe(400);
    console.log('revoked message:', r.body.error);
    expect(r.body.error).toMatch(/Google Drive/);
    expect(r.body.error, 'the Owner should be told the Google access expired or was taken back').toMatch(/expired|revoked|taken back|connect/i);
    expect(r.body.error, 'raw JSON from Google shown to the Owner').not.toMatch(/[{}"]/);
    expect(todays([...fake.github.assets.values()])).toHaveLength(1);
    fake.fail('drive-token', 401);
    const r2 = await backupNow(owner);
    expect(r2.body.error).toMatch(/access may have expired or been taken back/);
  });

  it('a Drive that never answers: the backup still finishes in reasonable time with a clear message, GitHub copy made', async () => {
    expect((await backupNow(owner)).status).toBe(200);
    const ghBefore = fake.log.filter((l) => l.startsWith('POST /ghup')).length;
    proxy.hang = /^\/google\/upload/;
    const t0 = Date.now();
    let r: { status: number; body: any } | null = null;
    let err: unknown = null;
    try { r = await backupNow(owner, {}, 90_000); } catch (e) { err = e; }
    proxy.hang = null;
    const ms = Date.now() - t0;
    console.log('hang result after', ms, 'ms:', r ? JSON.stringify(r.body).slice(0, 300) : String(err));
    const ghAfter = fake.log.filter((l) => l.startsWith('POST /ghup')).length;
    expect(err, `the backup was still waiting on Google Drive after ${Math.round(ms / 1000)}s (no timeout); GitHub uploads during the wait: ${ghAfter - ghBefore}`).toBeNull();
    expect(r!.body.error).toMatch(/Google Drive.*(time|answer|reach)/i);
    expect(ghAfter - ghBefore).toBe(1);
  }, 150_000);

  it('the restore drill catches a copy that comes back corrupted', async () => {
    // Let any hung request from the last test drain.
    await new Promise((r) => setTimeout(r, 500));
    fake.fail('drive-corrupt', 500, 1);
    const r = await backupNow(owner, { drill: true });
    console.log('corrupt drill:', r.status, JSON.stringify(r.body).slice(0, 400));
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toMatch(/not the same|damaged|changed|Restore drill/i);
  });

  it('a backup with drill while vouchers are being saved: copy is whole, no false "came back different"', async () => {
    proxy.delay = { re: /^\/(google\/upload|ghup)/, ms: 1500 };
    const saves: Promise<Response>[] = [];
    const backup = backupNow(owner, { drill: true });
    for (let i = 0; i < 30; i++) {
      saves.push(raw('/api/vouchers', { cookie: owner, body: { type: 'sales', date: todayISO(), partyId: ids.party, lines: [{ itemId: ids.item, qty: 1, rate: 60000 }] } }));
      await new Promise((r) => setTimeout(r, 100));
    }
    const done = await Promise.all(saves);
    const r = await backup;
    proxy.delay = null;
    expect(done.every((x) => x.status === 200), 'saves were blocked or failed during a backup').toBe(true);
    console.log('backup during saves:', r.status, JSON.stringify(r.body).slice(0, 500));
    // The copy itself: every voucher balances.
    const file = todays([...fake.github.assets.values()])[0];
    const snap = await unpackSnapshot(new Uint8Array(file.bytes), KEY);
    const e = snap.tables.entries; const vi = e.columns.indexOf('voucher_id'); const ai = e.columns.indexOf('amount');
    const sum = new Map<unknown, number>();
    for (const row of e.rows) sum.set(row[vi], (sum.get(row[vi]) ?? 0) + Number(row[ai]));
    expect([...sum.values()].every((v) => v === 0), 'torn snapshot').toBe(true);
    expect(r.status, `the Owner was told the backup failed although both copies are good: ${r.body.error}`).toBe(200);
  }, 120_000);

  it('moves PC books (with a Manager) up as a .swbk: same reports, Manager logs in as Manager', async () => {
    const pc = await setup();
    const m = await seedDistributor(pc.call);
    await pc.call('POST', '/api/vouchers', { type: 'purchase', date: '2026-10-01', partyId: m.supplier.id, refNo: 'P/9', lines: [{ itemId: m.ghee.id, qty: 30, rate: 55000 }] });
    await pc.call('POST', '/api/vouchers', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, narration: '😀 ଓଡ଼ିଆ', lines: [{ itemId: m.ghee.id, qty: 12, rate: 60000 }] });
    await pc.call('POST', '/api/users', { name: 'Papa', role: 'owner', password: 'secret1' });
    const pcTok = (await pc.call('POST', '/api/login', { name: 'Papa', password: 'secret1' })).token;
    const pcInj = async (method: string, url: string, payload?: unknown) => pc.app.inject({ method: method as never, url, payload: payload as never, headers: { 'x-stockwell-token': pcTok } });
    expect((await pcInj('POST', '/api/users', { name: 'Manju', role: 'manager', password: 'manju-pass1' })).statusCode).toBe(200);
    const file = (await pcInj('GET', '/api/backup/download')).rawPayload;

    // Damaged versions first: refused plainly, nothing left behind.
    const listBefore = (await asJson(await raw('/api/companies/list'))).body.companies.length;
    for (const bad of [file.subarray(0, file.length - 40), Buffer.concat([file.subarray(0, 100), Buffer.from([1, 2, 3]), file.subarray(103)]), Buffer.from('SWBK')]) {
      const r = await asJson(await raw('/api/companies/from-backup', { body: { data: bad.toString('base64') }, cookie: owner }));
      expect(r.status, JSON.stringify(r.body)).toBe(400);
      expect(r.body.error).toMatch(/damaged|not a Stockwell|cut short/i);
    }
    expect((await asJson(await raw('/api/companies/list'))).body.companies.length).toBe(listBefore);

    const r = await raw('/api/companies/from-backup', { body: { data: file.toString('base64'), name: 'From PC' }, cookie: owner });
    const made = await r.json();
    expect(r.status, JSON.stringify(made)).toBe(200);
    const manju = await cookieFor('Manju', 'manju-pass1', made.id);
    expect(manju).toMatch(/stockwell_login/);
    const sess = await asJson(await raw('/api/session', { cookie: manju, company: made.id }));
    expect(sess.body.user.role).toBe('manager');
    const cookie = await cookieFor('Papa', 'secret1', made.id);
    for (const url of ['/api/reports/trial-balance?asOf=2026-10-31', '/api/reports/stock-summary?asOf=2026-10-31', '/api/reports/outstanding?side=receivable&asOf=2026-10-31', '/api/gst/gstr1?period=2026-10', '/api/ledgers', '/api/items', '/api/groups']) {
      const cloud = (await asJson(await raw(url, { cookie, company: made.id }))).body;
      expect(cloud, url).toEqual(JSON.parse((await pcInj('GET', url)).body));
    }
  }, 120_000);
});
