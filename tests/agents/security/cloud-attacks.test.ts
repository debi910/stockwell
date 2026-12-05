// Security probes against Stockwell Cloud on this computer (Wrangler): roles, logins, CSRF, tenants, Drive, headers.
// Each "it" asserts what SHOULD hold; a failing assertion is a finding (see the report). Run with
//   npx vitest run --mode cloud tests/agents/security
import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from '../../e2e/server';
import { startFakeServices, type FakeServices } from '../../fakes/backupServices';
import { packSnapshot, unpackSnapshot } from '../../../src/server/snapshot';
import { addDays, todayISO } from '../../../src/core/dates';

let srv: TestServer;
let fake: FakeServices;
const C = '100000';
const log = (...a: unknown[]) => console.log('[sec]', ...a);

interface Res { status: number; body: any; headers: Headers; cookies: string[] }
async function req(path: string, o: { method?: string; body?: unknown; raw?: BodyInit; cookie?: string; company?: string | null; origin?: string | null; headers?: Record<string, string>; type?: string } = {}): Promise<Res> {
  const h: Record<string, string> = { 'content-type': o.type ?? 'application/json' };
  if (o.origin !== null) h.origin = o.origin ?? srv.base;
  if (o.company !== null) h['x-stockwell-company'] = o.company ?? C;
  if (o.cookie) h.cookie = o.cookie;
  Object.assign(h, o.headers ?? {});
  const r = await fetch(srv.base + path, {
    method: o.method ?? (o.body === undefined && o.raw === undefined ? 'GET' : 'POST'), redirect: 'manual', headers: h,
    body: o.raw ?? (o.body === undefined ? undefined : JSON.stringify(o.body)),
  });
  const text = await r.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: r.status, body, headers: r.headers, cookies: r.headers.getSetCookie() };
}
const jar = (cookies: string[]) => cookies.map((c) => c.split(';')[0]).join('; ');
async function cookieFor(name: string, password: string, company = C) {
  const r = await req('/api/login', { body: { name, password }, company });
  if (r.status !== 200) throw new Error(`login ${name}@${company}: ${r.status} ${JSON.stringify(r.body)}`);
  return jar(r.cookies);
}

describe.runIf(onCloud)('Stockwell Cloud attacks', () => {
  let owner: string, manager: string, manager2: string, op: string;
  const ids: Record<string, number> = {};
  let oldReceipt = 0;
  beforeAll(async () => {
    fake = await startFakeServices();
    const { GDRIVE_CLIENT_ID, GDRIVE_CLIENT_SECRET, GOOGLE_TOKEN_URL, GDRIVE_API, GOOGLE_AUTH_URL, GOOGLE_REVOKE_URL } = fake.vars as Record<string, string>;
    srv = await startServer({ name: 'sec-cloud', company: 'Samal Distributors', vars: { GDRIVE_CLIENT_ID, GDRIVE_CLIENT_SECRET, GOOGLE_TOKEN_URL, GDRIVE_API, GOOGLE_AUTH_URL, GOOGLE_REVOKE_URL } });
    owner = await cookieFor(CLOUD_OWNER.name, CLOUD_OWNER.password);
    for (const u of [{ name: 'Mina', role: 'manager', password: 'mina-pass-1' }, { name: 'Kiran', role: 'manager', password: 'kiran-pass-1' }, { name: 'Ravi', role: 'operator', password: 'ravi-pass-1' }]) {
      const r = await req('/api/users', { body: u, cookie: owner });
      ids[u.name] = r.body.id;
    }
    const users = (await req('/api/users', { cookie: owner })).body as any[];
    ids.Owner = users.find((u) => u.name === 'Owner').id;
    manager = await cookieFor('Mina', 'mina-pass-1');
    manager2 = await cookieFor('Kiran', 'kiran-pass-1');
    void manager2; // a second Manager, kept logged in during the attacks
    op = await cookieFor('Ravi', 'ravi-pass-1');
    // Masters and an old receipt (as the Owner) for the operator to play with.
    const groups = (await req('/api/groups', { cookie: owner })).body as any[];
    const g = (n: string) => groups.find((x) => x.name === n).id;
    ids.party = (await req('/api/ledgers', { body: { name: 'Ramesh Stores', group_id: g('Sundry Debtors'), opening: 5000 }, cookie: owner })).body.id;
    ids.bank = (await req('/api/ledgers', { body: { name: 'SBI Current', group_id: g('Bank Accounts'), opening: 100000 }, cookie: owner })).body.id;
    const books = (await req('/api/company', { cookie: owner })).body.books_from as string;
    const old = await req('/api/vouchers', { body: { type: 'receipt', date: books > addDays(todayISO(), -60) ? books : addDays(todayISO(), -60), accountId: ids.bank, entries: [{ ledgerId: ids.party, amount: 1000 }] }, cookie: owner });
    expect(old.status, JSON.stringify(old.body)).toBe(200);
    oldReceipt = old.body.id;
  }, 120_000);
  afterAll(async () => { await srv?.close(); await fake?.close(); });

  // ---------------------------------------------------------------- the route matrix
  it('operator: every route the rules mean to close is closed, for each method', async () => {
    const src = ['src/server/http/bookRoutes.ts', 'src/cloud/company.ts'].map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    const routes = [...src.matchAll(/r\.(get|post|put|delete)\('([^']+)'/g)].map((m) => ({ method: m[1].toUpperCase(), path: m[2] }));
    const sensitive = /^\/api\/(users|company$|vouchers\/:id\/cancel|reports\/(profit-loss|balance-sheet|trial-balance)|audit|dashboard|usage|import|tally|export|companies(?!\/list)|drive|backup|cloud-copy|items\/gst-rate)/;
    const leaks: string[] = [];
    for (const r of routes) {
      const path = r.path.replace(/:company/, C).replace(/:token/, 'x').replace(/:[a-zA-Z]+/g, '1');
      for (const m of ['GET', 'POST', 'PUT', 'DELETE']) {
        if (m !== r.method) continue;
        const closed = r.method === 'DELETE' || (sensitive.test(r.path) && !(r.method === 'GET' && r.path === '/api/company') && !(r.method === 'GET' && r.path === '/api/companies/list'));
        if (!closed) continue;
        const res = await req(path, { method: m, body: m === 'GET' || m === 'DELETE' ? undefined : {}, cookie: op });
        if (res.status !== 403) leaks.push(`${m} ${r.path} -> ${res.status} ${JSON.stringify(res.body).slice(0, 80)}`);
      }
    }
    log('operator matrix leaks:', leaks);
    expect(leaks).toEqual([]);
  });

  it('manager: copy keys closed; backup key? (reported)', async () => {
    for (const m of ['GET', 'POST']) expect((await req('/api/cloud-copy-keys', { method: m, body: m === 'POST' ? {} : undefined, cookie: manager })).status).toBe(403);
    // A refusal either way: 403 from the copy-key check, or 400 when the body sent with DELETE is not JSON.
    expect([400, 403]).toContain((await req('/api/cloud-copy-keys/1', { method: 'DELETE', cookie: manager })).status);
    const k = await req('/api/backup/key', { cookie: manager });
    log('manager GET /api/backup/key ->', k.status, k.body?.key ? '(key returned)' : k.body);
  });

  // ---------------------------------------------------------------- manager vs owner
  it('manager cannot promote, create or alter Owners / other Managers, whatever the payload', async () => {
    const tries: [string, string, unknown][] = [
      ['PUT', `/api/users/${ids.Mina}`, { role: 'owner' }],
      ['PUT', `/api/users/${ids.Mina}`, { role: 'Owner' }],
      ['PUT', `/api/users/${ids.Mina}`, { role: ['owner'] }],
      ['PUT', `/api/users/${ids.Mina}`, { role: null }],
      ['PUT', `/api/users/${ids.Ravi}`, { role: 'manager' }],
      ['PUT', `/api/users/${ids.Owner}`, { password: 'pwned-123' }],
      ['PUT', `/api/users/${ids.Owner}`, { active: false }],
      ['PUT', `/api/users/${ids.Owner}`, { twoStep: false }],
      ['PUT', `/api/users/${ids.Owner}`, {}],
      ['PUT', `/api/users/0${ids.Owner}`, { password: 'pwned-123' }],
      ['PUT', `/api/users/${ids.Kiran}`, { password: 'pwned-123' }],
      ['PUT', `/api/users/${ids.Kiran}`, { active: false }],
      ['DELETE', `/api/users/${ids.Owner}`, undefined],
      ['POST', '/api/users', { name: 'Boss2', role: 'owner', password: 'boss-pass-1' }],
      ['POST', '/api/users', { name: 'Mgr3', role: 'manager', password: 'boss-pass-1' }],
      ['POST', '/api/users', { name: 'Mgr4', role: 'operator', manager: 1, password: 'boss-pass-1' }],
    ];
    const bad: string[] = [];
    for (const [m, p, b] of tries) {
      const r = await req(p, { method: m, body: b, cookie: manager });
      if (r.status === 200 && !(m === 'POST' && r.body?.role === 'operator') && !(r.body?.role === 'manager' && p.endsWith(`/${ids.Mina}`) && !(b as any)?.role)) bad.push(`${m} ${p} ${JSON.stringify(b)} -> ${r.status} ${JSON.stringify(r.body)}`);
    }
    const after = ((await req('/api/users', { cookie: owner })).body as any[]).map((u) => `${u.name}:${u.role}:${u.active}`);
    log('users after manager attempts', JSON.stringify(after), JSON.stringify(bad));
    manager = await cookieFor('Mina', 'mina-pass-1');
    expect(bad).toEqual([]);
    expect(after).toContain('Owner:owner:1');
    expect(after).toContain('Kiran:manager:1');
  });

  // ---------------------------------------------------------------- operator dates & openings
  it('operator cannot reach back past the date window by any route', async () => {
    const old = addDays(todayISO(), -30);
    const r1 = await req('/api/vouchers', { body: { type: 'receipt', date: old, accountId: ids.bank, entries: [{ ledgerId: ids.party, amount: 10 }] }, cookie: op });
    const r2 = await req('/api/vouchers', { body: { type: 'receipt', date: [todayISO()], accountId: ids.bank, entries: [{ ledgerId: ids.party, amount: 10 }] }, cookie: op });
    const r3 = await req('/api/vouchers', { body: { type: 'receipt', date: `${todayISO()}x`, accountId: ids.bank, entries: [{ ledgerId: ids.party, amount: 10 }] }, cookie: op });
    const r4 = await req(`/api/vouchers/${oldReceipt}`, { method: 'PUT', body: { date: todayISO(), accountId: ids.bank, entries: [{ ledgerId: ids.party, amount: 10 }] }, cookie: op });
    log('operator old POST', r1.status, 'array date', r2.status, 'junk date', r3.status, 'PUT old', r4.status);
    expect([r1.status, r2.status, r3.status, r4.status]).toEqual([403, 403, 403, 403]);
    // A cheque bounce makes a journal; with no date it takes the old receipt's date.
    const bounce = await req(`/api/vouchers/${oldReceipt}/bounce`, { body: {}, cookie: op });
    log('operator bounce of an old receipt ->', bounce.status, bounce.body?.date, bounce.body?.number);
    expect(bounce.status === 403 || (bounce.body?.date ?? '') >= addDays(todayISO(), -3)).toBe(true);
  });

  it('operator cannot change opening balances with odd payloads', async () => {
    const before = (await req(`/api/ledgers/${ids.party}`, { cookie: owner })).body.opening;
    const payloads = [{ opening: 999 }, { opening: '999' }, { opening: { valueOf: 999 } }, { opening: [999] }, { opening: '5000.0001' }, { opening: '0x1F' }, { opening: 'Infinity' },
      { opening: '  5000  ' }, { opening: true }, { opening: '5e3' }, { Opening: 999 }, { 'opening ': 999 }];
    const out: string[] = [];
    for (const p of payloads) {
      const r = await req(`/api/ledgers/${ids.party}`, { method: 'PUT', body: p, cookie: op });
      const now = (await req(`/api/ledgers/${ids.party}`, { cookie: owner })).body.opening;
      out.push(`${JSON.stringify(p)} -> ${r.status} opening=${now}`);
      if (now !== before) { log('OPENING CHANGED', out); }
    }
    log('opening probes', out);
    expect((await req(`/api/ledgers/${ids.party}`, { cookie: owner })).body.opening).toBe(before);
    // Creating a new ledger with an opening balance (reported, not asserted: a new party's balance is day's work?)
    const groups = (await req('/api/groups', { cookie: owner })).body as any[];
    const mk = await req('/api/ledgers', { body: { name: 'Op Made', group_id: groups.find((x: any) => x.name === 'Sundry Debtors').id, opening: 777777 }, cookie: op });
    log('operator create ledger with opening ->', mk.status, mk.body?.opening);
  });

  // ---------------------------------------------------------------- companies & cookies
  it('a cookie for company A does not open company B; forged/missing company headers', async () => {
    const made = await req('/api/companies', { body: { name: 'Samal Agencies' }, cookie: owner });
    expect(made.status).toBe(200);
    const B = made.body.id as string;
    // Ravi exists in B too (logins are copied), but his A cookie must not open B.
    const opA = op;
    const asB = await req('/api/vouchers', { cookie: opA, company: B });
    // A's cookie value under B's cookie name.
    const swapped = opA.replace(`stockwell_login_${C}`, `stockwell_login_${B}`);
    const asB2 = await req('/api/vouchers', { cookie: swapped, company: B });
    const noHdr = await req('/api/session', { cookie: owner, company: null });
    const junk = await req('/api/session', { cookie: owner, company: '../100000' });
    const nine = await req('/api/session', { cookie: owner, company: '999999' });
    const query = await req(`/api/vouchers?company=${B}`, { cookie: owner, company: null });
    log('A cookie on B', asB.status, 'swapped', asB2.status, 'no header', noHdr.status, noHdr.body?.user?.name, 'junk', junk.status, 'unknown', nine.status, nine.body, 'query company', query.status);
    expect(asB.status).toBe(401);
    expect(asB2.status).toBe(401);
    expect(junk.status).toBe(404);
  });

  it('the company list before login (reported: names visible to anyone?)', async () => {
    const r = await req('/api/companies/list', { company: null, origin: null });
    log('anonymous /api/companies/list ->', r.status, JSON.stringify(r.body?.companies?.map((c: any) => [c.id, c.name, c.gstin, c.vouchers])));
  });

  // ---------------------------------------------------------------- CSRF
  it('CSRF: a foreign or null Origin is refused on every changing method; a missing Origin is reported', async () => {
    const cases: [string, string, unknown][] = [['POST', '/api/vouchers', {}], ['PUT', '/api/company', { name: 'X' }], ['DELETE', '/api/vouchers/999', undefined], ['POST', '/api/users', {}], ['POST', '/api/logout', {}], ['POST', '/api/drive/start', {}], ['POST', '/api/cloud/logout', {}], ['POST', '/api/cloud/login', { name: 'Owner', password: 'x' }]];
    const bad: string[] = [];
    for (const [m, p, b] of cases) for (const origin of ['https://evil.example', 'null', srv.base.replace('localhost', '127.0.0.1')]) {
      const r = await req(p, { method: m, body: b, cookie: owner, origin });
      if (r.status !== 403) bad.push(`${m} ${p} origin=${origin} -> ${r.status}`);
    }
    const noOrigin = await req('/api/company', { method: 'PUT', body: { name: 'Samal Distributors' }, cookie: owner, origin: null });
    const textPlain = await req('/api/company', { method: 'PUT', raw: JSON.stringify({ name: 'Samal Distributors' }), type: 'text/plain', cookie: owner, origin: null });
    log('CSRF misses', bad, 'no-origin PUT', noOrigin.status, 'text/plain PUT', textPlain.status, JSON.stringify(textPlain.body).slice(0, 100));
    expect(bad).toEqual([]);
    // Cookie flags carry the real CSRF defence.
    const c = (await req('/api/login', { body: { name: 'Ravi', password: 'ravi-pass-1' } })).cookies[0];
    expect(c).toMatch(/HttpOnly/); expect(c).toMatch(/SameSite=Strict/); expect(c).toMatch(/Secure/);
  });

  // ---------------------------------------------------------------- logins
  it('lockout, enumeration, timing', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await req('/api/cloud/login', { body: { name: 'Kiran', password: `wrong-${i}` }, company: null })).status);
    const right = await req('/api/cloud/login', { body: { name: 'Kiran', password: 'kiran-pass-1' }, company: null });
    const caseVariant = await req('/api/cloud/login', { body: { name: 'KIRAN', password: 'kiran-pass-1' }, company: null });
    const spoofed = await req('/api/cloud/login', { body: { name: 'Kiran', password: 'kiran-pass-1' }, company: null, headers: { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '203.0.113.9' } });
    log('lockout statuses', statuses, 'right pw after', right.status, right.body?.error, 'KIRAN', caseVariant.status, 'spoofed cf-connecting-ip', spoofed.status);
    expect(right.status).not.toBe(200);
    // Timing: known vs unknown names.
    const t = async (name: string) => { const s = performance.now(); await req('/api/cloud/login', { body: { name, password: 'zz-wrong-zz' }, company: null }); return performance.now() - s; };
    await req('/api/users', { body: { name: 'Solo', role: 'operator', password: 'solo-pass-1' }, cookie: owner });
    const known: number[] = []; const unknown: number[] = []; const solo: number[] = [];
    for (let i = 0; i < 4; i++) { known.push(await t('Mina')); unknown.push(await t(`Nobody${i}`)); solo.push(await t('Solo')); }
    const med = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1];
    log('timing ms known-in-2', med(known).toFixed(1), 'unknown', med(unknown).toFixed(1), 'known-in-1', med(solo).toFixed(1));
    const a = await req('/api/cloud/login', { body: { name: 'Owner', password: 'zz' }, company: null });
    const b = await req('/api/cloud/login', { body: { name: 'Zed', password: 'zz' }, company: null });
    expect([a.status, a.body?.error]).toEqual([b.status, b.body?.error]);
  });

  it('logout really ends the session (cookie replayed afterwards), cloud logout too', async () => {
    const c1 = await cookieFor('Ravi', 'ravi-pass-1');
    expect((await req('/api/vouchers', { cookie: c1 })).status).toBe(200);
    await req('/api/logout', { body: {}, cookie: c1 });
    expect((await req('/api/vouchers', { cookie: c1 })).status).toBe(401);
    const cl = await req('/api/cloud/login', { body: { name: 'Owner', password: CLOUD_OWNER.password }, company: null });
    const c2 = jar(cl.cookies);
    await req('/api/cloud/logout', { body: {}, cookie: c2, company: null });
    expect((await req('/api/vouchers', { cookie: c2 })).status).toBe(401);
    // Password change by Owner ends the other sessions.
    const c3 = await cookieFor('Ravi', 'ravi-pass-1');
    await req(`/api/users/${ids.Ravi}`, { method: 'PUT', body: { password: 'ravi-pass-2' }, cookie: owner });
    expect((await req('/api/vouchers', { cookie: c3 })).status).toBe(401);
    op = await cookieFor('Ravi', 'ravi-pass-2');
  });

  // ---------------------------------------------------------------- setup & admin
  it('setup after setup, admin keys', async () => {
    expect((await req('/api/setup', { body: { key: srv.setupKey, company: { name: 'Evil' }, owner: { name: 'e', password: 'evil-pass-1' } }, company: null })).status).toBe(409);
    expect((await req('/api/setup', { body: { key: 'wrong-wrong-wrong-wrong', company: { name: 'Evil' }, owner: { name: 'e', password: 'evil-pass-1' } }, company: null })).status).toBe(403);
    const getSetup = await req('/api/setup', { company: null });
    log('GET /api/setup ->', getSetup.status, JSON.stringify(getSetup.body).slice(0, 80));
    for (const auth of [undefined, 'Bearer ', 'Bearer wrong', `Basic ${srv.setupKey}`, `bearer ${srv.setupKey}`, ]) {
      const r = await req('/api/admin/customers', { company: null, headers: auth ? { authorization: auth } : {} });
      expect(r.status, String(auth)).toBe(403);
    }
    // Copy keys: forged formats.
    for (const auth of ['Bearer swc_' + '0'.repeat(48), 'Bearer x']) expect((await req('/api/copy/companies', { company: null, headers: { authorization: auth } })).status).toBe(401);
  });

  // ---------------------------------------------------------------- Google Drive callback
  it('Drive callback: forged/replayed state, error and why params', async () => {
    const forged = await req('/api/drive/callback?state=' + 'a'.repeat(48) + '&code=x', { company: null });
    expect(forged.headers.get('location')).toMatch(/^\/\?drive=failed/);
    const start = await req('/api/drive/start', { body: {}, cookie: owner });
    const state = new URL(start.body.url).searchParams.get('state')!;
    const evil = await req(`/api/drive/callback?state=${state}&error=${encodeURIComponent('<img src=x onerror=alert(1)>//evil.example')}`, { company: null });
    const replay = await req(`/api/drive/callback?state=${state}&code=x`, { company: null });
    log('callback with error ->', evil.headers.get('location'), '| replay ->', replay.headers.get('location'));
    expect(evil.headers.get('location')!.startsWith('/?')).toBe(true);
    expect(replay.headers.get('location')).toMatch(/drive=failed/);
    // The operator can't start Drive.
    expect((await req('/api/drive/start', { body: {}, cookie: op })).status).toBe(403);
    log('callback 302 headers', [...evil.headers].filter(([k]) => /x-frame|nosniff|referrer|content-type-options/i.test(k)));
  });

  // ---------------------------------------------------------------- headers & bodies & names
  it('security headers on HTML and API answers', async () => {
    const html = await fetch(srv.base + '/');
    const api = await req('/api/session', { cookie: owner });
    const nf = await req('/api/nope', { cookie: owner });
    const pick = (h: Headers) => Object.fromEntries(['x-frame-options', 'x-content-type-options', 'referrer-policy', 'content-security-policy', 'strict-transport-security', 'cache-control'].map((k) => [k, h.get(k)]));
    log('HTML headers', JSON.stringify(pick(html.headers)));
    log('API headers', JSON.stringify(pick(api.headers)), '404', JSON.stringify(pick(nf.headers)));
    expect(api.headers.get('x-content-type-options')).toBe('nosniff');
    expect(html.headers.get('x-frame-options')).toBe('DENY');
  });

  it('very large bodies are refused before work is done', async () => {
    const big = 'x'.repeat(3 * 1024 * 1024);
    // The server may answer 413 and close the connection while the body is still being sent: that is a refusal too.
    const refused = async <T extends { status: number }>(p: Promise<T>): Promise<T | { status: number; body: null }> => {
      try { return await p; } catch (e) { if (/terminated|socket|ECONNRESET|EPIPE/i.test(String((e as Error)?.message) + String((e as { cause?: unknown })?.cause))) return { status: 413, body: null }; throw e; }
    };
    const r1 = await refused(req('/api/vouchers', { raw: JSON.stringify({ narration: big }), cookie: op }));
    const r2 = await refused(req('/api/cloud/login', { raw: JSON.stringify({ name: 'Owner', password: big.slice(0, 2_000_000) }), company: null }));
    const r3 = await refused(req('/api/client-error', { raw: JSON.stringify({ message: big }), cookie: op }));
    // Chunked (no content-length).
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(JSON.stringify({ narration: big }))); c.close(); } });
    const r4 = await refused(fetch(srv.base + '/api/vouchers', { method: 'POST', body: stream, duplex: 'half', headers: { 'content-type': 'application/json', cookie: op, 'x-stockwell-company': C, origin: srv.base } } as RequestInit));
    log('big body: vouchers', r1.status, 'cloud login 2MB password', r2.status, JSON.stringify(r2.body).slice(0, 80), 'client-error', r3.status, 'chunked', r4.status);
    expect(r1.status).toBe(413);
    expect(r3.status).toBe(413);
  });

  it('file names in downloads cannot carry headers or paths', async () => {
    await req('/api/company', { method: 'PUT', body: { name: 'Evil"; filename=../../x.sh\r\nX-Injected: 1' }, cookie: owner });
    const d = await fetch(srv.base + '/api/backup/download', { headers: { cookie: owner, 'x-stockwell-company': C } });
    log('download content-disposition', d.headers.get('content-disposition'), d.headers.get('x-injected'));
    expect(d.headers.get('content-disposition')).not.toMatch(/\.\.\/|"[^"]*"[^"]*"/);
    await req('/api/company', { method: 'PUT', body: { name: 'Samal Distributors' }, cookie: owner });
  });

  // ---------------------------------------------------------------- Manager -> Owner via a crafted backup
  it('a Manager cannot become an Owner by bringing in a doctored backup (and so get the copy keys)', async () => {
    const dl = await fetch(srv.base + '/api/backup/download', { headers: { cookie: manager, 'x-stockwell-company': C } });
    expect(dl.status).toBe(200);
    const snap = await unpackSnapshot(new Uint8Array(await dl.arrayBuffer()));
    // Rename the Manager's row in the backup so "Mina" is missing: Stockwell then adds her as an Owner.
    const t = (snap as any).tables.users;
    const nameCol = t.columns.indexOf('name');
    for (const row of t.rows) if (row[nameCol] === 'Mina') row[nameCol] = 'Mina (old)';
    const bytes = await packSnapshot(snap);
    const made = await req('/api/companies/from-backup', { body: { data: Buffer.from(bytes).toString('base64'), name: 'Mina Copy' }, cookie: manager });
    log('from-backup by manager ->', made.status, made.body?.id, made.body?.addedLogin, made.body?.error);
    if (made.status !== 200) return;
    const mc = jar(made.cookies);
    const me = await req('/api/session', { cookie: mc, company: made.body.id });
    const key = await req('/api/cloud-copy-keys', { body: { label: 'mine' }, cookie: mc, company: made.body.id });
    log('Mina in new company:', me.body?.user?.role, '| copy key:', key.status, key.body?.key ? 'ISSUED' : key.body);
    let readable: string[] = [];
    if (key.body?.key) {
      const list = await req('/api/copy/companies', { company: null, headers: { authorization: `Bearer ${key.body.key}` } });
      readable = list.body.companies.map((c: any) => c.name);
      const a = await fetch(`${srv.base}/api/copy/companies/${C}`, { headers: { authorization: `Bearer ${key.body.key}` } });
      log('copy key reads companies', readable, 'download of', C, a.status);
    }
    expect(key.status).toBe(403);
  });

  // ---------------------------------------------------------------- tenants (customers)
  it('another customer (tenant) cannot read the backup key or touch the firm\'s Google Drive', async () => {
    const auth = { authorization: `Bearer ${srv.setupKey}` };
    const add = await req('/api/admin/customers', { body: { id: 'acme', name: 'Acme', company: { name: 'Acme Traders' }, owner: { name: 'AcmeBoss', password: 'acme-pass-1' } }, company: null, headers: auth });
    expect(add.status, JSON.stringify(add.body)).toBe(200);
    const A = add.body.company.id as string;
    const acme = await cookieFor('AcmeBoss', 'acme-pass-1', A);
    // Main firm connects Drive.
    const start = await req('/api/drive/start', { body: {}, cookie: owner });
    const google = await fetch(start.body.url, { redirect: 'manual' });
    await fetch(google.headers.get('location')!, { redirect: 'manual' });
    const mainKey = (await req('/api/backup/key', { cookie: owner })).body.key;
    const acmeKey = (await req('/api/backup/key', { cookie: acme, company: A })).body.key;
    const acmeStatus = (await req('/api/backup/status', { cookie: acme, company: A })).body;
    log('backup key same across tenants?', mainKey === acmeKey, '| acme sees drive', JSON.stringify(acmeStatus.drive));
    const disc = await req('/api/drive/disconnect', { body: {}, cookie: acme, company: A });
    const mainAfter = (await req('/api/backup/status', { cookie: owner })).body.drive;
    log('acme disconnect ->', disc.status, '| main drive after', JSON.stringify(mainAfter));
    // Anonymous: the tenant's company names by id.
    const anon = await req('/api/companies/list', { company: A, origin: null });
    log('anonymous list for tenant company', JSON.stringify(anon.body?.companies?.map((c: any) => c.name)));
    // Cross-tenant cookie.
    expect((await req('/api/vouchers', { cookie: acme, company: C })).status).toBe(401);
    expect(acmeKey).not.toBe(mainKey);
    expect(mainAfter.connected).toBe(true);
  });
});
