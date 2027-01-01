// Stockwell Cloud's backups, run inside Cloudflare's runtime on this computer (`npm run test:cloud`), sending to
// stand-ins of Google Drive and GitHub: back up now, the nightly timer, the restore drill, the Owner's download,
// what happens when a place fails, and that a backup really brings the same books back on the office PC.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from './server';
import { startFakeServices, type FakeServices } from '../fakes/backupServices';
import { seedDistributor, setup } from '../api/helpers';
import { buildApp } from '../../src/server/app';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fingerprint, restoreSnapshot, unpackSnapshot } from '../../src/server/snapshot';
import { todayISO } from '../../src/core/dates';

const KEY = 'SAML-BKUP-KEY9-ABCD-EFGH-JKLM-NPQR-STUV';
let srv: TestServer;
let fake: FakeServices;
const today = todayISO();

async function raw(path: string, init: { method?: string; body?: unknown; cookie?: string } = {}) {
  const res = await fetch(srv.base + path, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers: { ...(init.body === undefined ? {} : { 'content-type': 'application/json' }), ...(init.cookie ? { cookie: init.cookie } : {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return res;
}
const asJson = async (r: Response) => ({ status: r.status, body: await r.json() });

/** The firm's companies as the Owner, logged in, sees them (without a login the list names none). */
async function firmIds(): Promise<string[]> {
  const r = await fetch(srv.base + '/api/cloud/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(CLOUD_OWNER) });
  const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  return (await (await fetch(srv.base + '/api/companies/list', { headers: { cookie } })).json()).companies.map((c: any) => c.id);
}
async function cookieFor(name: string, password: string) {
  const r = await raw('/api/login', { body: { name, password } });
  return r.headers.getSetCookie()[0].split(';')[0];
}
/** The books as the cloud reports them. */
const cloudTb = () => srv.call(`/api/reports/trial-balance?asOf=${today}`);
const newestFile = (list: { name: string; bytes: Buffer }[]) => list.filter((f) => f.name.endsWith(`${today}.swbk`))[0];

describe.runIf(onCloud)('Stockwell Cloud backups', () => {
  let owner: string;
  beforeAll(async () => {
    fake = await startFakeServices();
    srv = await startServer({ name: 'cloud-backup', company: 'Samal Distributors', vars: { BACKUP_KEY: KEY, ...fake.vars } });
    owner = await cookieFor(CLOUD_OWNER.name, CLOUD_OWNER.password);
    // Some business to back up.
    const groups = await srv.call('/api/groups');
    const gid = (n: string) => groups.find((g: any) => g.name === n).id;
    const units = await srv.call('/api/units');
    const party = await srv.call('/api/ledgers', { name: 'Ramesh Stores', group_id: gid('Sundry Debtors'), phone: '9861012345' });
    const supplier = await srv.call('/api/ledgers', { name: 'Parag Milk Foods Ltd', group_id: gid('Sundry Creditors') });
    const item = await srv.call('/api/items', { name: 'Gowardhan Ghee 1L', unit_id: units.find((u: any) => u.symbol === 'Pcs').id, hsn: '0405', gst_rate: 12, sale_rate: 60000, purchase_rate: 55000 });
    expect((await srv.call('/api/vouchers', { type: 'purchase', date: today, partyId: supplier.id, refNo: 'P/1', lines: [{ itemId: item.id, qty: 20, rate: 55000 }] })).id).toBeTruthy();
    expect((await srv.call('/api/vouchers', { type: 'sales', date: today, partyId: party.id, lines: [{ itemId: item.id, qty: 7, rate: 60000 }] })).id).toBeTruthy();
    await srv.call('/api/users', { name: 'Billing', role: 'operator', password: 'bill-pass-1' });
  }, 120_000);
  afterAll(async () => { await srv?.close(); await fake?.close(); });

  it('backs up now to Google Drive and GitHub, locked, and the copy brings the same books back on the PC', async () => {
    const r = await asJson(await raw('/api/backup', { body: {}, cookie: owner }));
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.places.map((p: any) => [p.place, p.ok])).toEqual([['Google Drive', true], ['GitHub', true]]);
    const onDrive = newestFile([...fake.drive.files.values()]);
    const onGitHub = newestFile([...fake.github.assets.values()]);
    expect(onDrive.name).toBe(`stockwell-100000-${today}.swbk`);
    expect(onDrive.bytes.equals(onGitHub.bytes)).toBe(true);
    expect(onDrive.bytes.toString('latin1')).not.toMatch(/Ramesh|Samal/);
    // Brought back on the office PC with the backup key: same books, same trial balance, same logins.
    const pc = await setup();
    restoreSnapshot(pc.books.db, await unpackSnapshot(new Uint8Array(onGitHub.bytes), KEY));
    const tok = (await pc.call('POST', '/api/login', CLOUD_OWNER)).token;
    const pcTb = JSON.parse((await pc.app.inject({ method: 'GET', url: `/api/reports/trial-balance?asOf=${today}`, headers: { 'x-stockwell-token': tok } })).body);
    expect(pcTb).toEqual(await cloudTb());
    expect(fingerprint(pc.books.db).vouchers).toBe(2);
    // The run is noted for the Owner's screen.
    const st = await asJson(await raw('/api/backup/status', { cookie: owner }));
    expect(st.body).toMatchObject({ set_up: true, places: ['Google Drive', 'GitHub'], problems: [] });
    expect(st.body.runs[0]).toMatchObject({ kind: 'owner', ok: true });
    expect(st.body.runs[0].places[0].stored).toBeUndefined();
    expect((await srv.call('/api/company')).last_cloud_backup).toBe(st.body.runs[0].at);
  });

  it('runs a restore drill: the copy is fetched back, checked row by row and its totals compared, writing nothing', async () => {
    const r = await asJson(await raw('/api/backup', { body: { drill: true }, cookie: owner }));
    expect(r.body.drill).toMatchObject({ ok: true, place: 'Google Drive' });
    expect(r.body.drill.checked).toMatchObject({ vouchers: 2, users: 2 });
    // No scratch company is made.
    expect((await firmIds())).toEqual(['100000']);
  });

  it('lets the Owner download the books as one file, and keeps it from a Billing operator', async () => {
    const res = await raw('/api/backup/download', { cookie: owner });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="Samal Distributors ${today}.swbk"`);
    const snap = await unpackSnapshot(new Uint8Array(await res.arrayBuffer()));
    expect(snap.company).toEqual({ id: '100000', name: 'Samal Distributors' });
    expect(snap.tables.vouchers.rows).toHaveLength(2);
    expect(snap.tables.sessions).toBeUndefined();
    const op = await cookieFor('Billing', 'bill-pass-1');
    for (const [path, method] of [['/api/backup/download', 'GET'], ['/api/backup/status', 'GET'], ['/api/backup', 'POST']]) {
      expect((await raw(path, { method, body: method === 'POST' ? {} : undefined, cookie: op })).status).toBe(403);
    }
    expect((await raw('/api/backup/download')).status).toBe(401);
  });

  it('says plainly when a place fails, and still keeps the copy at the other', async () => {
    const before = [...fake.github.assets.values()].length;
    fake.fail('drive-token', 400);
    const r = await asJson(await raw('/api/backup', { body: {}, cookie: owner }));
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/^Google Drive: sign in failed\. .*Connect Google Drive again/);
    expect([...fake.github.assets.values()].length).toBe(before); // replaced today's copy, still one
    const st = (await asJson(await raw('/api/backup/status', { cookie: owner }))).body;
    expect(st.runs[0]).toMatchObject({ ok: false });
    expect(st.runs[0].places.map((p: any) => p.ok)).toEqual([false, true]);
    expect((await srv.call('/api/company')).backup_error).toMatch(/Google Drive/);
    // The next good run clears the warning.
    expect((await asJson(await raw('/api/backup', { body: {}, cookie: owner }))).body.ok).toBe(true);
    expect((await srv.call('/api/company')).backup_error).toBe('');
  });

  it('backs up every company at night on the timer', async () => {
    const runsBefore = (await asJson(await raw('/api/backup/status', { cookie: owner }))).body.runs.length;
    const fired = await fetch(`${srv.base}/cdn-cgi/handler/scheduled?cron=${encodeURIComponent('30 20 * * *')}`);
    expect([fired.status, await fired.text()]).toEqual([200, 'ok']);
    await expect.poll(async () => (await asJson(await raw('/api/backup/status', { cookie: owner }))).body.runs.length, { timeout: 20_000 }).toBe(runsBefore + 1);
    const run = (await asJson(await raw('/api/backup/status', { cookie: owner }))).body.runs[0];
    expect(run).toMatchObject({ kind: 'nightly', ok: true });
    // The service's own control does the same for one company, with a drill.
    const viaAdmin = await asJson(await fetch(`${srv.base}/api/admin/backup`, { method: 'POST', headers: { authorization: `Bearer ${srv.setupKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ company: '100000', drill: true }) }));
    expect(viaAdmin.body['100000']).toMatchObject({ ok: true, drill: { ok: true } });
  }, 60_000);

  it('moves a company up from the office PC: the same books to the paisa, its logins, and the bringer let in', async () => {
    // The office PC's books, with logins on.
    const pc = await setup();
    const m = await seedDistributor(pc.call);
    await pc.call('POST', '/api/vouchers', { type: 'purchase', date: '2026-10-01', partyId: m.supplier.id, refNo: 'P/9', lines: [{ itemId: m.ghee.id, qty: 30, rate: 55000 }] });
    await pc.call('POST', '/api/vouchers', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 12, rate: 60000 }] });
    await pc.call('POST', '/api/vouchers', { type: 'receipt', date: '2026-10-12', accountId: m.bank.id, entries: [{ ledgerId: m.ramesh.id, amount: 300000 }] });
    await pc.call('POST', '/api/users', { name: 'Papa', role: 'owner', password: 'secret1' });
    const pcTok = (await pc.call('POST', '/api/login', { name: 'Papa', password: 'secret1' })).token;
    const pcGet = async (url: string) => JSON.parse((await pc.app.inject({ method: 'GET', url, headers: { 'x-stockwell-token': pcTok } })).body);
    const file = (await pc.app.inject({ method: 'GET', url: '/api/backup/download', headers: { 'x-stockwell-token': pcTok } })).rawPayload;

    const r = await raw('/api/companies/from-backup', { body: { data: file.toString('base64') }, cookie: owner });
    const made = await r.json();
    expect(r.status).toBe(200);
    expect(made).toMatchObject({ id: '100001', name: 'Samal Distributors (backup ' + made.made_at.slice(0, 10) + ')', vouchers: 3, addedLogin: true, token: null });
    const cookie = r.headers.getSetCookie()[0].split(';')[0];
    expect(cookie).toMatch(/^stockwell_login_100001=/);
    const inNew = async (url: string, c = cookie) => (await fetch(srv.base + url, { headers: { cookie: c, 'x-stockwell-company': '100001' } })).json();
    for (const url of ['/api/reports/trial-balance?asOf=2026-10-31', '/api/reports/stock-summary?asOf=2026-10-31', '/api/reports/outstanding?side=receivable&asOf=2026-10-31', '/api/gst/gstr1?period=2026-10']) {
      expect(await inNew(url), url).toEqual(await pcGet(url));
    }
    // The PC's Owner logs in with the same password; the cloud Owner was added so they could get in.
    const papa = await fetch(srv.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-stockwell-company': '100001' }, body: JSON.stringify({ name: 'Papa', password: 'secret1' }) });
    expect(papa.status).toBe(200);
    expect((await inNew('/api/users')).map((u: any) => [u.name, u.role]).sort()).toEqual([['Owner', 'owner'], ['Papa', 'owner']]);
  });

  it('brings back a locked nightly copy with its key, and leaves nothing behind when the key is wrong', async () => {
    const nightlyCopy = newestFile([...fake.github.assets.values()]).bytes.toString('base64');
    const before = (await firmIds()).length;
    const wrong = await asJson(await raw('/api/companies/from-backup', { body: { data: nightlyCopy, key: 'WRNG-KEY0-ABCD-EFGH-JKLM-NPQR-STUV-WXYZ' }, cookie: owner }));
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toMatch(/Wrong backup key/);
    expect((await asJson(await raw('/api/companies/from-backup', { body: { data: nightlyCopy }, cookie: owner }))).body.error).toMatch(/locked/);
    expect((await firmIds()).length).toBe(before);
    const ok = await asJson(await raw('/api/companies/from-backup', { body: { data: nightlyCopy, key: KEY.toLowerCase(), name: 'Samal Restored' }, cookie: owner }));
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ name: 'Samal Restored', vouchers: 2, addedLogin: false });
    const op = await cookieFor('Billing', 'bill-pass-1');
    expect((await raw('/api/companies/from-backup', { body: { data: nightlyCopy, key: KEY }, cookie: op })).status).toBe(403);
  });

  it('keeps an hourly copy of every company on the office PC, with a key that can only read copies', async () => {
    const op = await cookieFor('Billing', 'bill-pass-1');
    expect((await raw('/api/cloud-copy-keys', { body: { label: 'x' }, cookie: op })).status).toBe(403);
    const made = await asJson(await raw('/api/cloud-copy-keys', { body: { label: 'Office main PC' }, cookie: owner }));
    expect(made.body.key).toMatch(/^swc_[0-9a-f]{48}$/);
    const listed = (await asJson(await raw('/api/cloud-copy-keys', { cookie: owner }))).body;
    expect(listed).toEqual([expect.objectContaining({ label: 'Office main PC', last_used: '' })]);
    expect(JSON.stringify(listed)).not.toContain(made.body.key);

    // The office PC's Stockwell, set up with the address and the key.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockwell-office-'));
    const pc = await buildApp({ dataDir: dir });
    try {
      const put = await pc.app.inject({ method: 'PUT', url: '/api/cloud-copy', payload: { url: srv.base, key: made.body.key } as never });
      expect(put.statusCode).toBe(200);
      const run = JSON.parse((await pc.app.inject({ method: 'POST', url: '/api/cloud-copy/now', payload: {} as never })).body);
      expect(run.error).toBeUndefined();
      expect(run.ok).toBe(true);
      const cloudIds = (await firmIds());
      expect(run.companies.map((c: any) => c.id)).toEqual(cloudIds);
      for (const c of run.companies) {
        expect(fs.existsSync(c.file)).toBe(true);
        const snap = await unpackSnapshot(new Uint8Array(fs.readFileSync(c.file)));
        expect(snap.company.id).toBe(c.id);
        expect(snap.tables.vouchers.rows.length).toBe(c.vouchers);
        // The day's first copy of each company was also brought back whole in a test restore on the PC.
        expect(c.restoreTested).toBe(true);
      }
      expect(run.companies.find((c: any) => c.id === '100000').file).toContain(path.join(dir, 'Cloud copies', '100000 Samal Distributors'));
      expect((await asJson(await raw('/api/cloud-copy-keys', { cookie: owner }))).body[0].last_used).not.toBe('');

      // The key reads copies and nothing else.
      const withKey = (p: string, method = 'GET') => fetch(srv.base + p, { method, headers: { authorization: `Bearer ${made.body.key}` } });
      expect((await withKey('/api/ledgers')).status).toBe(401);
      expect((await withKey('/api/copy/companies', 'POST')).status).toBe(405);
      expect((await withKey('/api/copy/companies/999999')).status).toBe(404);
      expect((await fetch(srv.base + '/api/copy/companies', { headers: { authorization: 'Bearer swc_' + '0'.repeat(48) } })).status).toBe(401);
      // Removed by the Owner: the PC is told plainly at its next copy.
      expect((await raw(`/api/cloud-copy-keys/${listed[0].id}`, { method: 'DELETE', cookie: owner })).status).toBe(200);
      const after = JSON.parse((await pc.app.inject({ method: 'POST', url: '/api/cloud-copy/now', payload: {} as never })).body);
      expect(after.ok).toBe(false);
      expect(after.error).toMatch(/no longer linked/);
      expect(JSON.parse((await pc.app.inject({ method: 'GET', url: '/api/cloud-copy' })).body).lastGood).toBe(run.at);
    } finally {
      await pc.app.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
