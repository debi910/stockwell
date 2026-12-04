// Stockwell Cloud's own rules, checked against Cloudflare's runtime on this computer (`npm run test:cloud`):
// first setup, login cookies, other sites, unknown companies, Owner/Billing rules, new companies, and that
// logins and lockouts survive Cloudflare putting a company to sleep. The book-keeping itself is the same code
// as on the PC and is covered by every other test.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from './server';
import { todayISO } from '../../src/core/dates';

let srv: TestServer;
const JSON_HEADERS = { 'content-type': 'application/json' };

/** A plain request with exactly the cookies given (no jar), to see what the server itself does. */
async function raw(path: string, init: { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string> } = {}) {
  const res = await fetch(srv.base + path, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers: { ...JSON_HEADERS, ...(init.cookie ? { cookie: init.cookie } : {}), ...(init.headers ?? {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: res.status, body, cookies: res.headers.getSetCookie(), headers: res.headers };
}
async function loginCookie(name: string, password: string, company = '100000') {
  const r = await raw('/api/login', { body: { name, password }, headers: { 'x-stockwell-company': company } });
  if (r.status !== 200) throw new Error(`login ${r.status} ${JSON.stringify(r.body)}`);
  return r.cookies[0].split(';')[0];
}

describe.runIf(onCloud)('Stockwell Cloud', () => {
  beforeAll(async () => { srv = await startServer({ name: 'cloud-api', company: 'Samal Distributors' }); }, 90_000);
  afterAll(async () => { await srv?.close(); });

  it('makes the first company only once, and only with the setup key', async () => {
    const again = await raw('/api/setup', { body: { key: srv.setupKey, company: { name: 'Second' }, owner: CLOUD_OWNER } });
    expect(again.status).toBe(409);
    const wrong = await raw('/api/setup', { body: { key: 'nope', company: { name: 'X' }, owner: CLOUD_OWNER } });
    expect(wrong.status).toBe(403);
    const list = await raw('/api/companies/list');
    expect(list.body.companies.map((c: any) => c.name)).toEqual(['Samal Distributors']);
  });

  it('keeps the login in a cookie that page scripts and other sites cannot use', async () => {
    const r = await raw('/api/login', { body: CLOUD_OWNER });
    expect(r.status).toBe(200);
    expect(r.body.token).toBeNull();
    expect(r.body.user.name).toBe(CLOUD_OWNER.name);
    expect(r.cookies).toHaveLength(1);
    expect(r.cookies[0]).toMatch(/^stockwell_login_100000=[0-9a-f]{48}; /);
    for (const attr of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) expect(r.cookies[0]).toContain(attr);
    const cookie = r.cookies[0].split(';')[0];
    expect((await raw('/api/ledgers', { cookie })).status).toBe(200);
    // A login token sent the PC's way (a header) means nothing in the cloud.
    expect((await raw('/api/ledgers', { headers: { 'x-stockwell-token': cookie.split('=')[1] } })).status).toBe(401);
    // A change asked by another web site is refused even with the cookie.
    const evil = await raw('/api/ledgers', { body: { name: 'Hacker', group_id: 1 }, cookie, headers: { origin: 'https://evil.example' } });
    expect(evil.status).toBe(403);
    expect(evil.body.error).toMatch(/Stockwell's own page/);
    expect((await raw('/api/ledgers', { body: { name: 'From Stockwell', group_id: 18 }, cookie, headers: { origin: srv.base } })).status).toBe(200);
  });

  it('logs out by clearing the cookie and ending the login on the server', async () => {
    const cookie = await loginCookie(CLOUD_OWNER.name, CLOUD_OWNER.password);
    const out = await raw('/api/logout', { body: {}, cookie });
    expect(out.cookies[0]).toMatch(/Max-Age=0/);
    // Even a copy of the old cookie no longer works.
    expect((await raw('/api/ledgers', { cookie })).status).toBe(401);
  });

  it('answers only for companies that exist, without making new ones', async () => {
    const cookie = await loginCookie(CLOUD_OWNER.name, CLOUD_OWNER.password);
    for (const id of ['100099', '999999', '../x', 'company-100000']) {
      const r = await raw('/api/ledgers', { cookie, headers: { 'x-stockwell-company': id } });
      expect(r.status).toBe(404);
      expect(r.body.code).toBe('no-company');
    }
    expect((await raw('/api/companies/list')).body.companies).toHaveLength(1);
    expect((await raw('/api/nothing-here', { cookie })).status).toBe(404);
  });

  it('keeps a Billing operator to billing, as on the PC', async () => {
    const owner = await loginCookie(CLOUD_OWNER.name, CLOUD_OWNER.password);
    expect((await raw('/api/users', { body: { name: 'Billing', role: 'operator', password: 'bill-pass-1' }, cookie: owner })).status).toBe(200);
    const op = await loginCookie('Billing', 'bill-pass-1');
    expect((await raw('/api/reports/profit-loss', { cookie: op })).status).toBe(403);
    expect((await raw('/api/users', { cookie: op })).status).toBe(403);
    expect((await raw('/api/company', { method: 'PUT', body: { name: 'Mine now' }, cookie: op })).status).toBe(403);
    expect((await raw('/api/companies', { body: { name: 'Side Firm' }, cookie: op })).status).toBe(403);
    const groups = (await raw('/api/groups', { cookie: op })).body;
    const debtors = groups.find((g: any) => g.name === 'Sundry Debtors').id;
    const party = await raw('/api/ledgers', { body: { name: 'Counter Party', group_id: debtors }, cookie: op });
    expect(party.status).toBe(200);
    const cash = (await raw('/api/ledgers', { cookie: op })).body.find((l: any) => l.name === 'Cash').id;
    expect((await raw('/api/vouchers', { body: { type: 'receipt', date: '2026-04-02', accountId: cash, entries: [{ ledgerId: party.body.id, amount: 100 }] }, cookie: op })).status).toBe(403);
    expect((await raw('/api/vouchers', { body: { type: 'receipt', date: todayISO(), accountId: cash, entries: [{ ledgerId: party.body.id, amount: 100 }] }, cookie: op })).status).toBe(200);
  });

  it('makes a new company with the same logins, and logs its maker in to it', async () => {
    const owner = await loginCookie(CLOUD_OWNER.name, CLOUD_OWNER.password);
    const r = await raw('/api/companies', { body: { name: 'Uniq Oils' }, cookie: owner });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: '100001', name: 'Uniq Oils', token: null });
    expect(r.cookies[0]).toMatch(/^stockwell_login_100001=[0-9a-f]{48}; .*HttpOnly/);
    const second = r.cookies[0].split(';')[0];
    expect((await raw('/api/ledgers', { cookie: second, headers: { 'x-stockwell-company': '100001' } })).status).toBe(200);
    // One company's cookie does not open another company.
    expect((await raw('/api/ledgers', { cookie: second, headers: { 'x-stockwell-company': '100000' } })).status).toBe(401);
    expect((await raw('/api/ledgers', { cookie: owner, headers: { 'x-stockwell-company': '100001' } })).status).toBe(401);
    // The operator's login came along too.
    await loginCookie('Billing', 'bill-pass-1', '100001');
    // Same name twice is refused; a rename shows in the list.
    expect((await raw('/api/companies', { body: { name: 'uniq oils' }, cookie: owner })).status).toBe(400);
    expect((await raw('/api/company', { method: 'PUT', body: { name: 'Uniq Oils & Fats' }, cookie: second, headers: { 'x-stockwell-company': '100001' } })).status).toBe(200);
    expect((await raw('/api/companies/list')).body.companies.map((c: any) => c.name)).toEqual(['Samal Distributors', 'Uniq Oils & Fats']);
  });

  it('says plainly which PC-only tools are not in the cloud yet', async () => {
    const owner = await loginCookie(CLOUD_OWNER.name, CLOUD_OWNER.password);
    for (const [method, path] of [['POST', '/api/backup'], ['POST', '/api/export/companies'], ['GET', '/api/tally/companies'], ['GET', '/api/backup/cloud-folders']]) {
      const r = await raw(path, { method, body: method === 'POST' ? {} : undefined, cookie: owner });
      expect(r.status).toBe(400);
      expect(r.body.error).toMatch(/office PC/);
    }
    const fromUrl = await raw('/api/import/tally', { body: { url: 'http://localhost:9000' }, cookie: owner });
    expect(fromUrl.body.error).toMatch(/office PC/);
  });

  it('prints a bill and a QR code inside Cloudflare', async () => {
    const owner = await loginCookie(CLOUD_OWNER.name, CLOUD_OWNER.password);
    await raw('/api/company', { method: 'PUT', body: { upi_id: 'samal@sbi' }, cookie: owner });
    const pcs = (await raw('/api/units', { cookie: owner })).body.find((u: any) => u.symbol === 'Pcs').id;
    const item = (await raw('/api/items', { body: { name: 'Cow Ghee 1L', unit_id: pcs, hsn: '0405', gst_rate: 12, sale_rate: 60000, opening_qty: 10, opening_value: 550000 }, cookie: owner })).body;
    const party = (await raw('/api/ledgers', { cookie: owner })).body.find((l: any) => l.name === 'Counter Party').id;
    const sale = await raw('/api/vouchers', { body: { type: 'sales', date: todayISO(), partyId: party, lines: [{ itemId: item.id, qty: 2, rate: 60000 }] }, cookie: owner });
    expect(sale.body).toMatchObject({ type: 'sales' });
    const id = sale.body.id;
    const page = await raw(`/api/vouchers/${id}/print?company=100000`, { cookie: owner });
    expect(page.status, JSON.stringify(page.body)).toBe(200);
    expect(page.headers.get('content-type')).toMatch(/text\/html/);
    expect(page.headers.get('content-security-policy')).toMatch(/default-src 'none'/);
    expect(String(page.body)).toContain('data:image/svg+xml;base64,');
  });

  it('sends a customer a link to the bill that opens without a login, for that bill only', async () => {
    const owner = await loginCookie(CLOUD_OWNER.name, CLOUD_OWNER.password);
    expect((await raw('/api/meta')).body).toMatchObject({ host: 'cloud', shareLinks: true });
    const sale = (await raw('/api/vouchers', { cookie: owner })).body.find((v: any) => v.type === 'sales');
    await raw('/api/ledgers/' + sale.party_id, { method: 'PUT', body: { phone: '9861012345' }, cookie: owner });
    const msg = (await raw(`/api/vouchers/${sale.id}/whatsapp?link=1`, { cookie: owner })).body;
    expect(msg.phone).toBe('919861012345');
    const link = /(http:\/\/localhost:\d+\/api\/bill\/100000\/[0-9a-f]{48})/.exec(msg.text)?.[1];
    expect(link, msg.text).toBeTruthy();
    expect(msg.linkDays).toBe(90);
    // The customer's phone has no Stockwell login.
    const bill = await fetch(link!);
    expect(bill.status).toBe(200);
    expect(bill.headers.get('content-security-policy')).toMatch(/default-src 'none'/);
    expect(bill.headers.get('cache-control')).toMatch(/no-store/);
    expect(await bill.text()).toContain(sale.number);
    // A changed token, or the same token in another company, shows nothing.
    const wrong = link!.replace(/[0-9a-f]$/, (c) => (c === '0' ? '1' : '0'));
    expect((await fetch(wrong)).status).toBe(404);
    expect((await fetch(link!.replace('/100000/', '/100001/'))).status).toBe(404);
    expect((await fetch(link!.replace(/\/[0-9a-f]{48}$/, '/short'))).status).toBe(404);
    // The link opens the bill only: nothing else in the books.
    expect((await raw('/api/ledgers')).status).toBe(401);
  });

  it('gives an Owner the Tally files to download', async () => {
    const owner = await loginCookie(CLOUD_OWNER.name, CLOUD_OWNER.password);
    const f = (await raw('/api/export/tally-files', { cookie: owner })).body;
    expect(f).toMatchObject({ id: '100000', name: 'Samal Distributors' });
    expect(f.dayBook).toContain('<VOUCHER');
    const op = await loginCookie('Billing', 'bill-pass-1');
    expect((await raw('/api/export/tally-files', { cookie: op })).status).toBe(403);
  });

  it('keeps logins and lockouts when Cloudflare puts the company to sleep and wakes it', async () => {
    const owner = await loginCookie(CLOUD_OWNER.name, CLOUD_OWNER.password);
    for (let i = 0; i < 5; i++) await raw('/api/login', { body: { name: 'Billing', password: 'wrong-one' } });
    expect((await raw('/api/login', { body: { name: 'Billing', password: 'bill-pass-1' } })).body.error).toMatch(/Too many wrong tries/);
    await srv.restart!();
    expect((await raw('/api/session', { cookie: owner })).body.user?.name).toBe(CLOUD_OWNER.name);
    expect((await raw('/api/login', { body: { name: 'Billing', password: 'bill-pass-1' } })).body.error).toMatch(/Too many wrong tries/);
    // Everything entered before the restart is still there.
    expect((await raw('/api/ledgers', { cookie: owner })).body.some((l: any) => l.name === 'Counter Party')).toBe(true);
  }, 90_000);
});
