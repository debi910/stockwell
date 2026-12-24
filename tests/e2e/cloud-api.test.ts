// Stockwell Cloud's own rules, checked against Cloudflare's runtime on this computer (`npm run test:cloud`):
// first setup, login cookies, other sites, unknown companies, Owner/Billing rules, new companies, and that
// logins and lockouts survive Cloudflare putting a company to sleep. The book-keeping itself is the same code
// as on the PC and is covered by every other test.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from './server';
import { todayISO } from '../../src/core/dates';
import { hotp, stepAt } from '../../src/server/totp';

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
/** The service's own controls, with the service key. */
const admin = (path: string, method = 'GET', body?: unknown, key = srv.setupKey) =>
  raw(`/api/admin${path}`, { method, body, headers: key ? { authorization: `Bearer ${key}` } : {} });
async function loginCookie(name: string, password: string, company = '100000') {
  const r = await raw('/api/login', { body: { name, password }, headers: { 'x-stockwell-company': company } });
  if (r.status !== 200) throw new Error(`login ${r.status} ${JSON.stringify(r.body)}`);
  return r.cookies[0].split(';')[0];
}


/** The firm's company list as a browser logged in as the Owner sees it (one login for every company). Without a
 *  login the list names no company. */
async function firmList(): Promise<any[]> {
  const r = await raw('/api/cloud/login', { body: CLOUD_OWNER });
  const cookie = r.cookies.map((c: string) => c.split(';')[0]).join('; ');
  return (await raw('/api/companies/list', { cookie })).body.companies;
}

describe.runIf(onCloud)('Stockwell Cloud', () => {
  beforeAll(async () => { srv = await startServer({ name: 'cloud-api', company: 'Samal Distributors' }); }, 90_000);
  afterAll(async () => { await srv?.close(); });

  it('makes the first company only once, and only with the setup key', async () => {
    const again = await raw('/api/setup', { body: { key: srv.setupKey, company: { name: 'Second' }, owner: CLOUD_OWNER } });
    expect(again.status).toBe(409);
    const wrong = await raw('/api/setup', { body: { key: 'nope', company: { name: 'X' }, owner: CLOUD_OWNER } });
    expect(wrong.status).toBe(403);
    expect((await raw('/api/companies/list')).body.companies).toEqual([]);
    expect((await firmList()).map((c: any) => c.name)).toEqual(['Samal Distributors']);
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
    expect(await firmList()).toHaveLength(1);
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
    expect((await firmList()).map((c: any) => c.name)).toEqual(['Samal Distributors', 'Uniq Oils & Fats']);
  });

  it('says plainly which PC-only tools are not in the cloud yet', async () => {
    const owner = await loginCookie(CLOUD_OWNER.name, CLOUD_OWNER.password);
    const backup = await raw('/api/backup', { body: {}, cookie: owner });
    expect(backup.status).toBe(400);
    expect(backup.body.error).toMatch(/Backups are not set up on this server yet/);
    expect((await raw('/api/backup/status', { cookie: owner })).body).toMatchObject({ set_up: false, places: [] });
    for (const [method, path] of [['POST', '/api/export/companies'], ['GET', '/api/tally/companies'], ['GET', '/api/backup/cloud-folders']]) {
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

  it('lets an Owner turn on two-step login in the cloud, and a new company keeps it', async () => {
    const owner = await loginCookie(CLOUD_OWNER.name, CLOUD_OWNER.password);
    const st = await raw('/api/two-step/start', { body: {}, cookie: owner });
    expect(st.status).toBe(200);
    expect(st.body.uri).toContain('Stockwell%20(Samal%20Distributors)%3AOwner');
    expect(Buffer.from(st.body.qr.split(',')[1], 'base64').toString()).toContain('<svg');
    const on = await raw('/api/two-step/confirm', { body: { code: hotp(st.body.secret, stepAt(Date.now())) }, cookie: owner });
    expect(on.body.recoveryCodes).toHaveLength(8);
    const ask = await raw('/api/login', { body: CLOUD_OWNER });
    expect(ask.body.code).toBe('two-step');
    expect(ask.cookies).toHaveLength(0);
    const withRecovery = await raw('/api/login', { body: { ...CLOUD_OWNER, code: on.body.recoveryCodes[0] } });
    expect(withRecovery.status).toBe(200);
    expect(withRecovery.cookies[0]).toMatch(/^stockwell_login_100000=/);
    // A company made now copies the logins, two-step included.
    const made = await raw('/api/companies', { body: { name: 'Two Step Traders' }, cookie: owner });
    expect(made.status).toBe(200);
    expect((await raw('/api/login', { body: CLOUD_OWNER, headers: { 'x-stockwell-company': made.body.id } })).body.code).toBe('two-step');
    // Switched off again, so the other tests log in with the password alone.
    expect((await raw('/api/two-step/off', { body: { password: CLOUD_OWNER.password }, cookie: owner })).body.two_step).toBe(0);
    const c2 = made.cookies[0].split(';')[0];
    expect((await raw('/api/two-step/off', { body: { password: CLOUD_OWNER.password }, cookie: c2, headers: { 'x-stockwell-company': made.body.id } })).body.two_step).toBe(0);
  });

  it('keeps the service controls behind the service key', async () => {
    for (const key of ['', 'wrong-key-wrong-key-123', `${srv.setupKey}x`]) expect((await admin('/customers', 'GET', undefined, key)).status).toBe(403);
    const list = await admin('/customers');
    expect(list.status).toBe(200);
    const main = list.body.find((c: any) => c.id === 'main');
    expect(main).toMatchObject({ plan: 'unlimited', status: 'active', max_companies: null, max_users: null, valid_until: '' });
    expect(main.companies.map((c: any) => c.id)).toContain('100000');
    // Bad terms are refused with a reason.
    for (const bad of [{ id: 'X Y', name: 'a' }, { id: 'ok-id', name: '' }, { id: 'ok-id', name: 'A', max_users: 0 }, { id: 'ok-id', name: 'A', valid_until: '2026-02-30' }, { id: 'ok-id', name: 'A', status: 'gone' }]) {
      const r = await admin('/customers', 'POST', { ...bad, company: { name: 'C' }, owner: { name: 'O', password: 'owner-pass-1' } });
      expect(r.status).toBe(400);
    }
    expect((await admin('/customers', 'GET')).body.some((c: any) => c.id === 'ok-id')).toBe(false);
    // The own firm cannot be removed.
    expect((await admin('/customers/main', 'DELETE')).status).toBe(400);
  });

  it('keeps each customer to its own companies, plan and limits', async () => {
    const made = await admin('/customers', 'POST', { id: 'acme', name: 'Acme Traders', plan: 'basic', max_companies: 1, max_users: 2,
      company: { name: 'Acme Traders' }, owner: { name: 'Anil', password: 'anil-pass-1' } });
    expect(made.status).toBe(200);
    const acme = made.body.company.id as string;
    expect(made.body.customer).toMatchObject({ id: 'acme', plan: 'basic', max_companies: 1, max_users: 2 });

    // The open company list shows one customer's companies, and their details only to someone logged in.
    // Without a login no company is named, of either customer (company numbers run in order, so they could be tried).
    expect((await raw('/api/companies/list')).body.companies).toEqual([]);
    expect((await raw(`/api/companies/list?company=${acme}`)).body.companies).toEqual([]);
    expect((await firmList()).map((c: any) => c.id)).not.toContain(acme);
    const anil = await loginCookie('Anil', 'anil-pass-1', acme);
    const mine = (await raw(`/api/companies/list?company=${acme}`, { cookie: anil })).body.companies[0];
    expect(mine.vouchers).toBe(0);
    expect(mine.books_from).toMatch(/^\d{4}-04-01$/);
    // The own firm's Owner cannot log in to Acme, nor Anil to the own firm.
    expect((await raw('/api/login', { body: CLOUD_OWNER, headers: { 'x-stockwell-company': acme } })).status).toBe(400);
    expect((await raw('/api/login', { body: { name: 'Anil', password: 'anil-pass-1' } })).status).toBe(400);

    const as = (path: string, method = 'GET', body?: unknown) => raw(path, { method, body, cookie: anil, headers: { 'x-stockwell-company': acme } });
    // Users: the plan allows 2.
    expect((await as('/api/users', 'POST', { name: 'Clerk', role: 'operator', password: 'clerk-pass' })).status).toBe(200);
    const third = await as('/api/users', 'POST', { name: 'Third', role: 'operator', password: 'third-pass' });
    expect(third.status).toBe(400);
    expect(third.body.error).toMatch(/plan allows 2 users/);
    // A disabled login frees a place; switching it back on counts again.
    expect((await as('/api/users/2', 'PUT', { active: false })).status).toBe(200);
    expect((await as('/api/users', 'POST', { name: 'Third', role: 'operator', password: 'third-pass' })).status).toBe(200);
    expect((await as('/api/users/2', 'PUT', { active: true })).body.error).toMatch(/plan allows 2 users/);
    // Companies: the plan allows 1.
    const more = await as('/api/companies', 'POST', { name: 'Acme Two' });
    expect(more.body.error).toMatch(/plan allows 1 company/);
    // Raised by the service: counts at once.
    expect((await admin('/customers/acme', 'PUT', { max_companies: 2, max_users: null })).status).toBe(200);
    const two = await as('/api/companies', 'POST', { name: 'Acme Two' });
    expect(two.status).toBe(200);
    expect((await admin('/customers')).body.find((c: any) => c.id === 'acme').companies.map((c: any) => c.name)).toEqual(['Acme Traders', 'Acme Two']);
    expect((await as('/api/users/2', 'PUT', { active: true })).status).toBe(200);
    // The own firm, with no limits, is not touched by any of this; and Acme's companies are not in its list.
    expect((await raw('/api/companies/list')).body.companies.map((c: any) => c.id)).not.toContain(two.body.id);
    expect((await admin('/customers/acme', 'DELETE')).body.error).toMatch(/still has companies/);
  });

  it('lets an ended plan read but not save, and a paused one do nothing, until switched back on', async () => {
    const acme = (await admin('/customers')).body.find((c: any) => c.id === 'acme').companies[0].id as string;
    const anil = await loginCookie('Anil', 'anil-pass-1', acme);
    const as = (path: string, method = 'GET', body?: unknown, cookie = anil) => raw(path, { method, body, cookie, headers: { 'x-stockwell-company': acme } });
    const groups = (await as('/api/groups')).body;
    const debtors = groups.find((g: any) => g.name === 'Sundry Debtors').id;
    expect((await as('/api/ledgers', 'POST', { name: 'Before End', group_id: debtors })).status).toBe(200);
    const bill = await as('/api/vouchers', 'POST', { type: 'receipt', date: todayISO(), accountId: groups.length && (await as('/api/ledgers')).body.find((l: any) => l.name === 'Cash').id, entries: [{ ledgerId: (await as('/api/ledgers')).body.find((l: any) => l.name === 'Before End').id, amount: 10000 }] });
    expect(bill.status).toBe(200);

    expect((await admin('/customers/acme', 'PUT', { valid_until: '2026-01-31' })).status).toBe(200);
    const meta = (await as('/api/meta')).body;
    expect(meta.licence).toEqual({ state: 'read-only', plan: 'basic', valid_until: '2026-01-31' });
    expect((await as('/api/ledgers')).status).toBe(200);
    expect((await as(`/api/vouchers/${bill.body.id}/print`)).status).toBe(200);
    expect((await as('/api/export/tally-files')).status).toBe(200);
    const save = await as('/api/ledgers', 'POST', { name: 'After End', group_id: debtors });
    expect(save.status).toBe(403);
    expect(save.body).toMatchObject({ code: 'licence-ended' });
    expect(save.body.error).toMatch(/can still be seen, printed and taken out/);
    // Logging in and out still works, so the books can be reached.
    const again = await loginCookie('Anil', 'anil-pass-1', acme);
    expect((await as('/api/logout', 'POST', {}, again)).status).toBe(200);
    // The own firm is not affected.
    const owner = await loginCookie(CLOUD_OWNER.name, CLOUD_OWNER.password);
    expect((await raw('/api/ledgers', { body: { name: 'Own Firm Party', group_id: debtors }, cookie: owner })).status).toBe(200);

    expect((await admin('/customers/acme', 'PUT', { status: 'paused' })).status).toBe(200);
    expect((await as('/api/meta')).body.licence.state).toBe('paused');
    const blocked = await as('/api/ledgers');
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('licence-paused');
    expect((await raw('/api/login', { body: { name: 'Anil', password: 'anil-pass-1' }, headers: { 'x-stockwell-company': acme } })).body.code).toBe('licence-paused');
    expect((await as('/api/session')).status).toBe(200);
    // Nothing new can be made for a paused customer either.
    expect((await as('/api/companies', 'POST', { name: 'Acme Three' })).status).toBe(403);

    expect((await admin('/customers/acme', 'PUT', { status: 'active', valid_until: '' })).status).toBe(200);
    expect((await as('/api/meta')).body.licence.state).toBe('ok');
    expect((await as('/api/ledgers', 'POST', { name: 'After Renewal', group_id: debtors })).status).toBe(200);
    // Everything from before is still there.
    expect((await as('/api/ledgers')).body.map((l: any) => l.name)).toEqual(expect.arrayContaining(['Before End', 'After Renewal']));
  });

  it('counts each company\'s requests and storage for the Owner', async () => {
    const owner = await loginCookie(CLOUD_OWNER.name, CLOUD_OWNER.password);
    for (let i = 0; i < 5; i++) await raw('/api/ledgers', { cookie: owner });
    const u = await raw('/api/usage', { cookie: owner });
    expect(u.status).toBe(200);
    const mainIds = (await firmList()).map((c: any) => c.id);
    expect(u.body.companies.map((c: any) => c.id)).toEqual(mainIds);
    const here = u.body.companies.find((c: any) => c.id === '100000');
    expect(here.today).toBeGreaterThanOrEqual(5);
    expect(here.bytes).toBeGreaterThan(100_000);
    expect(here.days).toEqual([{ day: todayISO(), requests: here.today }]);
    expect(u.body.free).toEqual({ requestsPerDay: 100000, bytes: 5 * 1024 ** 3 });
    // Acme's companies are not in the own firm's meter.
    expect(u.body.companies.some((c: any) => c.name.startsWith('Acme'))).toBe(false);
    const op = await loginCookie('Billing', 'bill-pass-1');
    expect((await raw('/api/usage', { cookie: op })).status).toBe(403);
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
