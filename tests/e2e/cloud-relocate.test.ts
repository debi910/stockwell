// Moving a whole Stockwell Cloud to another Cloudflare account (`npm run test:cloud`): two copies run side by side,
// the old one with business, logins, a second customer and an office PC key. The old one is marked moved (read-only,
// sending people on), hands everything over, the new one takes it in (a big company in parts), and both give the
// same fingerprint of every table, the same reports, and the same logins and PC key.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium } from 'playwright';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from './server';
import { seedDistributor, setup } from '../api/helpers';

const KEY = 'relocate-key-0123456789abcdef0123456789';
let oldS: TestServer;
let newS: TestServer;
let bigS: TestServer;

async function raw(base: string, path: string, init: { method?: string; body?: unknown; cookie?: string; company?: string; auth?: string } = {}) {
  return fetch(base + path, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers: {
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }), ...(init.cookie ? { cookie: init.cookie } : {}),
      ...(init.company ? { 'x-stockwell-company': init.company } : {}), ...(init.auth ? { authorization: `Bearer ${init.auth}` } : {}),
    },
    body: init.body === undefined ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body),
  });
}
const asJson = async (r: Response) => ({ status: r.status, body: await r.json() });
async function cookieFor(base: string, name: string, password: string, company?: string) {
  const r = await raw(base, '/api/login', { body: { name, password }, company });
  expect(r.status, `login ${name}`).toBe(200);
  return r.headers.getSetCookie()[0].split(';')[0];
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A PC company with some weeks of business, as a backup file (base64). */
async function pcBackup(): Promise<string> {
  const pc = await setup();
  const m = await seedDistributor(pc.call);
  await pc.call('POST', '/api/vouchers', { type: 'purchase', date: '2026-09-01', partyId: m.supplier.id, refNo: 'P/1', lines: [{ itemId: m.ghee.id, qty: 500, rate: 55000 }] });
  for (let i = 0; i < 30; i++) {
    const d = `2026-${i < 15 ? '09' : '10'}-${String(2 + (i % 15)).padStart(2, '0')}`;
    const s = await pc.call('POST', '/api/vouchers', { type: 'sales', date: d, partyId: i % 2 ? m.ramesh.id : m.kalpana.id, lines: [{ itemId: m.ghee.id, qty: 1 + (i % 4), rate: 60000 }] });
    if (i % 3 === 0) await pc.call('POST', '/api/vouchers', { type: 'receipt', date: d, accountId: m.bank.id, entries: [{ ledgerId: s.party_id, amount: s.total, bills: [{ ref: s.number, amount: s.total }] }] });
  }
  await pc.call('POST', '/api/users', { name: 'Papa', role: 'owner', password: 'secret1' });
  const tok = (await pc.call('POST', '/api/login', { name: 'Papa', password: 'secret1' })).token;
  return (await pc.app.inject({ method: 'GET', url: '/api/backup/download', headers: { 'x-stockwell-token': tok } })).rawPayload.toString('base64');
}

const REPORTS = ['/api/reports/trial-balance?asOf=2026-10-31', '/api/reports/balance-sheet?asOf=2026-10-31', '/api/reports/stock-summary?asOf=2026-10-31',
  '/api/reports/outstanding?side=receivable&asOf=2026-10-31', '/api/gst/gstr1?period=2026-10', '/api/vouchers/next-number?type=sales&date=2026-10-25'];

describe.runIf(onCloud)('moving a whole Stockwell Cloud to another account', () => {
  let pcKey: string;
  beforeAll(async () => {
    [oldS, newS, bigS] = await Promise.all([
      startServer({ name: 'reloc-old', company: 'Knopff Trading', vars: { RELOCATE_KEY: KEY, BACKUP_KEY: 'OLD-BACKUP-KEY-ABCD-EFGH-JKLM-NPQR' } }),
      startServer({ name: 'reloc-new', company: 'x', bare: true, vars: { RELOCATE_KEY: KEY } }),
      startServer({ name: 'reloc-big', company: 'x', bare: true, vars: { RELOCATE_KEY: KEY, MOVE_INLINE_ROWS: '50', MOVE_PIECE_ROWS: '60', MOVE_DAY_WRITES: '300', MOVE_RESUME_MS: '1200' } }),
    ]);
    const owner = await cookieFor(oldS.base, CLOUD_OWNER.name, CLOUD_OWNER.password);
    await raw(oldS.base, '/api/users', { body: { name: 'Mina', role: 'operator', manager: true, password: 'mina-pass-1' }, cookie: owner });
    await raw(oldS.base, '/api/users', { body: { name: 'Ravi', role: 'operator', password: 'ravi-pass-1' }, cookie: owner });
    // A second company with real business, brought in from the PC.
    const r = await raw(oldS.base, '/api/companies/from-backup', { body: { data: await pcBackup(), name: 'Knopff Bhubaneswar' }, cookie: owner });
    expect(r.status).toBe(200);
    // An office PC key, and a customer the service keeps for its own checks.
    pcKey = (await asJson(await raw(oldS.base, '/api/cloud-copy-keys', { body: { label: 'Office PC' }, cookie: owner, company: '100000' }))).body.key;
    expect(pcKey).toMatch(/^swc_/);
    const cust = await raw(oldS.base, '/api/admin/customers', { body: { id: 'selftest', name: 'Self test', company: { name: 'Live Test Company' }, owner: { name: 'Tester', password: 'tester-pass-1' } }, auth: oldS.setupKey });
    expect(cust.status).toBe(200);
  }, 240_000);
  afterAll(async () => { await Promise.all([oldS?.close(), newS?.close(), bigS?.close()]); });

  it('answers nothing without the move key', async () => {
    expect((await raw(oldS.base, '/api/admin/relocate/state')).status).toBe(403);
    expect((await raw(oldS.base, '/api/admin/relocate/state', { auth: 'x'.repeat(40) })).status).toBe(403);
    expect((await raw(oldS.base, '/api/admin/relocate/export', { auth: KEY })).status).toBe(409); // not marked moved yet
    expect((await raw(oldS.base, '/api/admin/relocate/freeze', { body: { to: 'ftp://nope' }, auth: KEY })).status).toBe(400);
    expect((await asJson(await raw(oldS.base, '/api/admin/relocate/secrets', { auth: KEY }))).body).toMatchObject({ SETUP_KEY: oldS.setupKey, BACKUP_KEY: 'OLD-BACKUP-KEY-ABCD-EFGH-JKLM-NPQR' });
  });

  it('moves everything, and both copies give the same fingerprint, reports, logins and PC key', async () => {
    const before = await Promise.all(REPORTS.map(async (u) => (await raw(oldS.base, u, { cookie: await cookieFor(oldS.base, 'Papa', 'secret1', '100001'), company: '100001' })).json()));

    expect((await raw(oldS.base, '/api/admin/relocate/freeze', { body: { to: newS.base }, auth: KEY })).status).toBe(200);
    // The old copy: still opens and shows the books, refuses anything new, and sends people on.
    const hello = (await asJson(await raw(oldS.base, '/api/cloud/hello'))).body;
    expect(hello).toMatchObject({ cloud: true, ready: true, moved_to: newS.base });
    const papaOld = await cookieFor(oldS.base, 'Papa', 'secret1', '100001');
    const refused = await asJson(await raw(oldS.base, '/api/ledgers', { body: { name: 'New party', groupId: 1 }, cookie: papaOld, company: '100001' }));
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: 'moved', moved_to: newS.base });
    expect((await raw(oldS.base, '/api/copy/link', { body: { code: '12345678' } })).status).toBe(403);
    expect((await raw(oldS.base, REPORTS[0], { cookie: papaOld, company: '100001' })).status).toBe(200);

    const bundle = await (await raw(oldS.base, '/api/admin/relocate/export', { auth: KEY })).text();
    expect(JSON.parse(bundle).companies.map((c: any) => c.id)).toEqual(['100000', '100001', '100002']);
    // The new copy takes it in once; the old one, marked moved, takes nothing.
    expect((await raw(oldS.base, '/api/admin/relocate/import', { body: bundle, auth: KEY })).status).toBe(409);
    const imp = await asJson(await raw(newS.base, '/api/admin/relocate/import', { body: bundle, auth: KEY }));
    expect(imp.status, JSON.stringify(imp.body)).toBe(200);
    expect((await raw(newS.base, '/api/admin/relocate/import', { body: bundle, auth: KEY })).status).toBe(400);

    const [a, b] = await Promise.all([oldS.base, newS.base].map(async (base) => (await asJson(await raw(base, '/api/admin/relocate/check', { auth: KEY }))).body));
    expect(a.moved_to).toBe(newS.base);
    expect(b.moved_to).toBeNull();
    expect(b.directory).toEqual(a.directory);
    expect(Object.keys(b.companies)).toEqual(['100000', '100001', '100002']);
    for (const id of Object.keys(a.companies)) {
      expect(b.companies[id].state).toBe('ready');
      expect(b.companies[id].tables, id).toEqual(a.companies[id].tables);
      expect(b.companies[id].fingerprint, id).toEqual(a.companies[id].fingerprint);
      expect(b.companies[id].totals, id).toEqual([]);
    }
    expect(a.companies['100001'].fingerprint.vouchers).toBeGreaterThan(30);

    // Same logins and passwords, same books, same PC key; the new copy is the live one.
    const papa = await cookieFor(newS.base, 'Papa', 'secret1', '100001');
    const after = await Promise.all(REPORTS.map(async (u) => (await raw(newS.base, u, { cookie: papa, company: '100001' })).json()));
    expect(after).toEqual(before);
    const login = await asJson(await raw(newS.base, '/api/cloud/login', { body: { name: 'Mina', password: 'mina-pass-1' } }));
    expect(login.status).toBe(200);
    expect((await asJson(await raw(newS.base, '/api/cloud/hello'))).body).toEqual({ cloud: true, ready: true });
    const pcList = await asJson(await raw(newS.base, '/api/copy/companies', { auth: pcKey }));
    expect(pcList.body.companies.map((c: any) => c.id)).toEqual(['100000', '100001']);
    const sale = await asJson(await raw(newS.base, '/api/ledgers', { body: { name: 'New party', group: 'Sundry Debtors' }, cookie: papa, company: '100001' }));
    expect(sale.body.code).not.toBe('moved');
    // The service's own customer came along, with its company.
    const custs = (await asJson(await raw(newS.base, '/api/admin/customers', { auth: oldS.setupKey }))).body;
    expect(custs.map((c: any) => c.id).sort()).toEqual(['main', 'selftest']);
  }, 120_000);

  it('gives a forgotten login a new password with the service key, once', async () => {
    const papa = await cookieFor(newS.base, 'Papa', 'secret1', '100001');
    expect((await raw(newS.base, '/api/admin/password', { body: { company: '100001', name: 'papa' }, auth: 'x'.repeat(30) })).status).toBe(403);
    expect((await raw(newS.base, '/api/admin/password', { body: { company: '100001', name: 'Nobody' }, auth: newS.setupKey })).status).toBe(400);
    const r = await asJson(await raw(newS.base, '/api/admin/password', { body: { company: '100001', name: 'papa' }, auth: newS.setupKey }));
    expect(r.body).toMatchObject({ name: 'Papa', password: expect.stringMatching(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/) });
    expect((await raw(newS.base, '/api/login', { body: { name: 'Papa', password: 'secret1' }, company: '100001' })).status).not.toBe(200);
    expect((await raw(newS.base, '/api/cloud/login', { body: { name: 'Papa', password: r.body.password } })).status).toBe(200);
    // The old login of that person has ended.
    expect((await raw(newS.base, REPORTS[0], { cookie: papa, company: '100001' })).status).toBe(401);
  });

  it('the old address tells people where to go, and can still be looked at', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(8000);
      await page.goto(oldS.base);
      await page.getByText('Stockwell has moved').waitFor();
      expect(await page.getByRole('link', { name: /Go to localhost/ }).getAttribute('href')).toBe(newS.base);
      await page.getByRole('button', { name: 'Look at the old copy' }).click();
      await page.getByLabel(/name/i).first().waitFor();
    } finally { await browser.close(); }
  }, 30_000);

  it('can be undone: the old copy becomes the live one again', async () => {
    expect((await raw(oldS.base, '/api/admin/relocate/freeze', { body: { to: null }, auth: KEY })).status).toBe(200);
    expect((await asJson(await raw(oldS.base, '/api/cloud/hello'))).body.moved_to).toBeUndefined();
    const papa = await cookieFor(oldS.base, 'Papa', 'secret1', '100001');
    expect((await raw(oldS.base, '/api/ledgers', { body: { name: 'Back again', group: 'Sundry Debtors' }, cookie: papa, company: '100001' })).status).not.toBe(403);
    expect((await raw(oldS.base, '/api/admin/relocate/freeze', { body: { to: newS.base }, auth: KEY })).status).toBe(200);
  });

  it('moves a company too big for one day in parts, and it comes out the same', async () => {
    const bundle = await (await raw(oldS.base, '/api/admin/relocate/export', { auth: KEY })).text();
    const imp = await asJson(await raw(bigS.base, '/api/admin/relocate/import', { body: bundle, auth: KEY }));
    expect(imp.status, JSON.stringify(imp.body)).toBe(200);
    expect(imp.body.companies['100001'].moving).toBe(true);
    let b: any;
    for (let i = 0; i < 120; i++) {
      b = (await asJson(await raw(bigS.base, '/api/admin/relocate/check', { auth: KEY }))).body;
      if (Object.keys(b.companies).length === 3) break;
      await wait(500);
    }
    const a = (await asJson(await raw(oldS.base, '/api/admin/relocate/check', { auth: KEY }))).body;
    expect(Object.keys(b.companies)).toEqual(['100000', '100001', '100002']);
    for (const id of Object.keys(a.companies)) {
      expect(b.companies[id].tables, id).toEqual(a.companies[id].tables);
      expect(b.companies[id].totals, id).toEqual([]);
    }
  }, 120_000);
});
