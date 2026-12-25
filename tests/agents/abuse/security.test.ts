// Adversarial security probes against Stockwell Cloud on this computer (Wrangler). NEW holes only: these do NOT
// repeat the 18 probes in tests/agents/security/cloud-attacks.test.ts. Each it() asserts what SHOULD hold, so a
// failing assertion is a finding (see /mnt/project-files/reviews/abuse-dec25/security.md). Run with:
//   npx vitest run --mode cloud tests/agents/abuse/security.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium } from 'playwright';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from '../../e2e/server';
import { startFakeServices, type FakeServices } from '../../fakes/backupServices';
import { addDays, todayISO } from '../../../src/core/dates';

let srv: TestServer;
let fake: FakeServices;
const C = '100000';
const log = (...a: unknown[]) => console.log('[abuse]', ...a);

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

describe.runIf(onCloud)('Stockwell Cloud abuse (new holes)', () => {
  let owner: string, op: string;
  const ids: Record<string, number> = {};
  let bankLedger = 0, party = 0;
  beforeAll(async () => {
    fake = await startFakeServices();
    const { GDRIVE_CLIENT_ID, GDRIVE_CLIENT_SECRET, GOOGLE_TOKEN_URL, GDRIVE_API, GOOGLE_AUTH_URL, GOOGLE_REVOKE_URL } = fake.vars as Record<string, string>;
    srv = await startServer({ name: 'abuse-cloud', company: 'Samal Distributors', vars: { GDRIVE_CLIENT_ID, GDRIVE_CLIENT_SECRET, GOOGLE_TOKEN_URL, GDRIVE_API, GOOGLE_AUTH_URL, GOOGLE_REVOKE_URL } });
    owner = await cookieFor(CLOUD_OWNER.name, CLOUD_OWNER.password);
    await req('/api/users', { body: { name: 'Ravi', role: 'operator', password: 'ravi-pass-1' }, cookie: owner });
    const users = (await req('/api/users', { cookie: owner })).body as any[];
    ids.Ravi = users.find((u) => u.name === 'Ravi').id;
    op = await cookieFor('Ravi', 'ravi-pass-1');
    const groups = (await req('/api/groups', { cookie: owner })).body as any[];
    const g = (n: string) => groups.find((x) => x.name === n).id;
    party = (await req('/api/ledgers', { body: { name: 'Ramesh Stores', group_id: g('Sundry Debtors'), opening: 5000 }, cookie: owner })).body.id;
    bankLedger = (await req('/api/ledgers', { body: { name: 'SBI Current', group_id: g('Bank Accounts'), opening: 100000 }, cookie: owner })).body.id;
  }, 120_000);
  afterAll(async () => { await srv?.close(); await fake?.close(); });

  const mkReceipt = (date: string, cookie: string, amount = 1000) =>
    req('/api/vouchers', { body: { type: 'receipt', date, accountId: bankLedger, entries: [{ ledgerId: party, amount }] }, cookie });

  // ---------------------------------------------------------------- locked-period invariant
  // schema.ts: "Books locked up to this date (GST returns filed): no voucher on or before it is made, changed or
  // removed." So EVERY way to touch a locked voucher must be refused, for an Owner too.
  it('a locked period cannot be written by any voucher route, Owner included', async () => {
    const lockDay = addDays(todayISO(), -5);
    const inLock = addDays(todayISO(), -10);
    // A receipt in the (not-yet-locked) period, then lock it.
    const r1 = await mkReceipt(inLock, owner);
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    const vid = r1.body.id as number;
    const setLock = await req('/api/company', { method: 'PUT', body: { lock_upto: lockDay }, cookie: owner });
    expect(setLock.status, JSON.stringify(setLock.body)).toBe(200);

    const probes: Record<string, Res> = {
      create: await mkReceipt(addDays(todayISO(), -7), owner),
      update: await req(`/api/vouchers/${vid}`, { method: 'PUT', body: { date: inLock, accountId: bankLedger, entries: [{ ledgerId: party, amount: 2000 }] }, cookie: owner }),
      cancel: await req(`/api/vouchers/${vid}/cancel`, { body: {}, cookie: owner }),
      delete: await req(`/api/vouchers/${vid}`, { method: 'DELETE', raw: '', type: 'text/plain', cookie: owner }),
      // The e-Way Bill number is printed on the bill: refused too.
      ewb: await req(`/api/vouchers/${vid}/ewb`, { method: 'PUT', body: { ewbNo: '123456789012' }, cookie: owner }),
    };
    // Bank reconciliation stays open on a locked voucher, as in Tally: a cheque written before the lock date clears
    // after it. It changes no amount, tax or return (decided Dec 25, see books.ts setBankDate).
    const bank = await req(`/api/vouchers/${vid}/bank-date`, { method: 'PUT', body: { date: todayISO() }, cookie: owner });
    expect(bank.status, JSON.stringify(bank.body)).toBe(200);
    const out = Object.fromEntries(Object.entries(probes).map(([k, r]) => [k, `${r.status} ${r.body?.code ?? JSON.stringify(r.body).slice(0, 60)}`]));
    log('locked-period probes', JSON.stringify(out));
    // Every route that writes a voucher dated in the locked period must be refused.
    const wrote = Object.entries(probes).filter(([, r]) => r.status === 200).map(([k]) => k);
    await req('/api/company', { method: 'PUT', body: { lock_upto: '' }, cookie: owner });
    expect(wrote, `these routes changed a voucher in the locked period: ${wrote.join(', ')}`).toEqual([]);
  });

  // ---------------------------------------------------------------- offline outbox (copy key)
  it('the office-PC copy key is read-only: it cannot inject vouchers into the books', async () => {
    // An Owner makes a copy key (the office PC trades a link code for one; here we make it directly).
    const made = await req('/api/cloud-copy-keys', { body: { label: 'Probe PC' }, cookie: owner });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const key = made.body.key as string;
    const auth = { authorization: `Bearer ${key}` };
    const offline = (user: string, input: Record<string, unknown>) =>
      req(`/api/copy/companies/${C}/offline`, { body: { user, kind: 'voucher', input }, company: null, origin: null, headers: auth });

    const before = ((await req('/api/vouchers', { cookie: owner })).body as any[]).filter((v) => !v.optional).length;
    // Inject a receipt attributed to the Owner, dated today. A read-only key must NOT be able to write the books.
    const asOwner = await offline('Owner', { type: 'receipt', date: todayISO(), accountId: bankLedger, entries: [{ ledgerId: party, amount: 4242 }] });
    const after = ((await req('/api/vouchers', { cookie: owner })).body as any[]).filter((v) => !v.optional).length;
    log('copy-key offline as Owner ->', asOwner.status, 'regular vouchers before/after', before, after, 'kept?', !!asOwner.body?.kept, 'optional?', asOwner.body?.optional);
    // What SHOULD hold: a copy key is documented as read-only ("nothing else can be reached with the key"); it must
    // not add a regular (non-optional) voucher to the books, let alone one authored as the Owner.
    expect(after, 'copy key added a regular voucher to the books').toBe(before);
  });

  it('offline sync does not let an operator backdate beyond the 3-day window', async () => {
    const made = await req('/api/cloud-copy-keys', { body: { label: 'Probe PC 2' }, cookie: owner });
    const key = made.body.key as string;
    const auth = { authorization: `Bearer ${key}` };
    // Ravi is an operator (may enter only today..-3). Offline-send a receipt dated 5 days back.
    const r = await req(`/api/copy/companies/${C}/offline`, { body: { user: 'Ravi', kind: 'voucher', input: { type: 'receipt', date: addDays(todayISO(), -5), accountId: bankLedger, entries: [{ ledgerId: party, amount: 7 }] } }, company: null, origin: null, headers: auth });
    // If it was saved at all, it must be an OPTIONAL voucher (kept aside for an Owner), never a regular one that an
    // operator could not have made on the screen.
    let regular = false;
    if (r.status === 200 && r.body?.id && r.body?.optional !== true && !r.body?.kept) {
      const v = (await req(`/api/vouchers/${r.body.id}`, { cookie: owner })).body;
      regular = v && v.optional !== true && v.optional !== 1;
    }
    log('operator offline backdate ->', r.status, 'kept?', !!r.body?.kept, 'optional?', r.body?.optional, 'regular in books?', regular);
    expect(regular, 'operator backdated a regular voucher via offline sync').toBe(false);
  });

  // ---------------------------------------------------------------- vendor console & relocate unreachable
  it('the vendor console and relocate routes are not reachable from the firm site (no secrets set)', async () => {
    const vendorR = await req('/api/vendor', { body: { cmd: 'people' }, company: null, origin: null, headers: { 'x-stockwell-signature': Buffer.from('x'.repeat(64)).toString('base64') } });
    const vendorNoSig = await req('/api/vendor', { body: { cmd: 'firm', status: 'paused', to: srv.base, at: Date.now() }, company: null, origin: null });
    const relExport = await req('/api/admin/relocate/export', { company: null, origin: null });
    const relSecrets = await req('/api/admin/relocate/secrets', { company: null, origin: null, headers: { authorization: 'Bearer ' + 'x'.repeat(40) } });
    const relFreeze = await req('/api/admin/relocate/freeze', { body: { to: 'https://evil.example' }, company: null, origin: null, headers: { authorization: 'Bearer ' + 'x'.repeat(40) } });
    log('vendor', vendorR.status, vendorNoSig.status, '| relocate', relExport.status, relSecrets.status, relFreeze.status);
    // No CONSOLE_URL/CONSOLE_KEY => the console door is shut; no RELOCATE_KEY => the relocate door is "not found".
    expect([403, 404, 502]).toContain(vendorR.status);
    expect([403, 404, 502]).toContain(vendorNoSig.status);
    for (const r of [relExport, relSecrets, relFreeze]) expect(r.status, 'relocate reachable').toBe(404);
  });

  // ---------------------------------------------------------------- install package & routes
  it('the install package is never served, and install steps do not run from the firm site after setup', async () => {
    const manifest = await req('/_install/manifest.json', { company: null, origin: null });
    const worker = await req('/_install/worker.js', { company: null, origin: null });
    const check = await req('/api/install/check', { body: { token: 'fake' }, company: null, origin: null });
    log('install: manifest', manifest.status, 'worker', worker.status, 'check', check.status, JSON.stringify(check.body).slice(0, 80));
    expect(manifest.status, '/_install must not be served').toBe(404);
    expect(worker.status, '/_install must not be served').toBe(404);
    // check may legitimately fail (no manifest / needs a CF token) but must never 200-with-success leak internals.
    expect(check.status).not.toBe(200);
  });

  // ---------------------------------------------------------------- HTTP method confusion
  it('odd HTTP methods on sensitive routes never leak data', async () => {
    const leaks: string[] = [];
    for (const [m, p] of [['OPTIONS', '/api/users'], ['HEAD', '/api/users'], ['PATCH', '/api/company'], ['OPTIONS', '/api/vouchers'], ['HEAD', '/api/reports/profit-loss']] as const) {
      const r = await req(p, { method: m, cookie: op }); // Ravi = operator, blocked from these anyway
      // No odd method should answer 200 with a JSON array/object of books data.
      const leaked = r.status === 200 && r.body && (Array.isArray(r.body) || (typeof r.body === 'object' && Object.keys(r.body).length > 0));
      if (leaked) leaks.push(`${m} ${p} -> ${r.status} ${JSON.stringify(r.body).slice(0, 60)}`);
    }
    // Anonymous OPTIONS/HEAD too.
    for (const [m, p] of [['HEAD', '/api/users'], ['OPTIONS', '/api/users']] as const) {
      const r = await req(p, { method: m, cookie: '' });
      if (r.status === 200 && Array.isArray(r.body) && r.body.length) leaks.push(`anon ${m} ${p} -> ${JSON.stringify(r.body).slice(0, 60)}`);
    }
    log('method-confusion leaks', leaks);
    expect(leaks).toEqual([]);
  });

  // ---------------------------------------------------------------- malformed numbers & payloads
  it('non-finite, text and oversized amounts are refused, not stored or crashed', async () => {
    const bad = ['1e999', 'NaN', 'Infinity', '-Infinity', '1e400', '9'.repeat(40)];
    const out: string[] = [];
    for (const a of bad) {
      const r = await mkReceipt(todayISO(), owner, a as unknown as number);
      out.push(`${a} -> ${r.status}`);
      expect(r.status, `amount ${a} crashed the server`).not.toBe(500);
      expect(r.status, `amount ${a} was accepted`).not.toBe(200);
    }
    // A raw number that JSON cannot hold finitely (1e309) serializes to null; a crafted body sends it as text.
    const inf = await req('/api/vouchers', { raw: '{"type":"receipt","date":"' + todayISO() + '","accountId":' + bankLedger + ',"entries":[{"ledgerId":' + party + ',"amount":1e400}]}', cookie: owner });
    out.push(`raw 1e400 -> ${inf.status}`);
    expect(inf.status).not.toBe(500);
    expect(inf.status).not.toBe(200);
    log('bad amounts', out);
  });

  it('deeply nested / wrong-typed JSON is a 400, never a 500 crash', async () => {
    const n = 50000;
    const deepRaw = `{"entries":${'['.repeat(n)}1${']'.repeat(n)}}`;
    const r1 = await req('/api/vouchers', { raw: deepRaw, cookie: owner });
    const r2 = await req('/api/ledgers', { body: { name: { nested: true }, group_id: [1, 2, 3], opening: { $gt: 0 } }, cookie: owner });
    const r3 = await req('/api/vouchers', { body: { type: 'receipt', date: todayISO(), accountId: bankLedger, entries: 'not-an-array' }, cookie: owner });
    log('deep/wrong-typed', r1.status, r2.status, r3.status);
    for (const r of [r1, r2, r3]) expect(r.status, `crash on bad shape: ${JSON.stringify(r.body).slice(0, 80)}`).not.toBe(500);
  });

  it('null bytes and very long names are refused or truncated, never a crash', async () => {
    const groups = (await req('/api/groups', { cookie: owner })).body as any[];
    const debtors = groups.find((x) => x.name === 'Sundry Debtors').id;
    const cases: [string, string][] = [
      ['null byte', 'Evil\u0000Name'],
      ['very long', 'A'.repeat(100000)],
      ['bel+controls', 'Line1End\u0007\u0001'],
      ['rtl/zero-width', 'Party\u200b\u202eevil'],
    ];
    const out: string[] = [];
    const storedControls: string[] = [];
    let n = 0;
    for (const [label, name] of cases) {
      const r = await req('/api/ledgers', { body: { name: `${name}${n++}`, group_id: debtors }, cookie: owner });
      out.push(`${label} -> ${r.status}`);
      expect(r.status, `${label} crashed`).not.toBe(500);
      if (r.status === 200) {
        const back = (await req(`/api/ledgers/${r.body.id}`, { cookie: owner })).body;
        const stored = String(back.name);
        // A stored name must never carry a C0 control character (NUL, BEL, ...) or an unbounded length.
        if (/[\u0000-\u0008\u000e-\u001f]/.test(stored)) storedControls.push(label);
        expect(stored.length, `${label} stored an unbounded name`).toBeLessThan(2000);
      }
    }
    log('name probes', out, 'stored control chars:', storedControls);
    expect(storedControls, `master names stored raw control characters: ${storedControls.join(', ')}`).toEqual([]);
  });

  // ---------------------------------------------------------------- forgot-password enumeration
  it('forgot-password does not reveal whether a name exists, and a wrong code never resets', async () => {
    const real = await req('/api/cloud/forgot', { body: { name: 'Ravi' }, company: null });
    const fakeName = await req('/api/cloud/forgot', { body: { name: 'NoSuchPersonXYZ' }, company: null });
    log('forgot real vs fake', real.status, JSON.stringify(real.body), '|', fakeName.status, JSON.stringify(fakeName.body));
    // No Gmail is connected here, so both must take the identical "asked the Owner" path.
    expect(real.status).toBe(fakeName.status);
    expect(real.body?.sent).toBe(fakeName.body?.sent);
    expect(real.body?.message).toBe(fakeName.body?.message);
    // A made-up code must not reset the password.
    const reset = await req('/api/cloud/forgot/reset', { body: { name: 'Ravi', code: '000000', password: 'hacked-123' }, company: null });
    expect(reset.status).not.toBe(200);
    // And the old password still works, the planted one does not.
    expect((await req('/api/login', { body: { name: 'Ravi', password: 'ravi-pass-1' } })).status).toBe(200);
    expect((await req('/api/login', { body: { name: 'Ravi', password: 'hacked-123' } })).status).not.toBe(200);
  });

  // ---------------------------------------------------------------- cross-tenant company header
  it('a firm Owner cannot open another customer\'s company by changing the company header', async () => {
    const auth = { authorization: `Bearer ${srv.setupKey}` };
    const add = await req('/api/admin/customers', { body: { id: 'acme2', name: 'Acme2', company: { name: 'Acme Two Traders' }, owner: { name: 'AcmeBoss2', password: 'acme-pass-2' } }, company: null, headers: auth });
    expect(add.status, JSON.stringify(add.body)).toBe(200);
    const A = add.body.company.id as string;
    // The main firm's Owner cookie is for company C only; point it at the tenant's company.
    const asTenant = await req('/api/vouchers', { cookie: owner, company: A });
    const sess = await req('/api/session', { cookie: owner, company: A });
    const list = await req('/api/companies/list', { cookie: owner, company: A });
    log('owner cookie on tenant company', asTenant.status, 'session', sess.status, sess.body?.user?.name ?? null, 'list names', JSON.stringify((list.body?.companies ?? []).map((c: any) => c.name)));
    expect(asTenant.status, 'cross-tenant read with wrong cookie').toBe(401);
    // The tenant's company must not show up in the main firm's list.
    expect((list.body?.companies ?? []).some((c: any) => c.id === A)).toBe(false);
  });

  // ---------------------------------------------------------------- Ask Stockwell access control
  it('Ask Stockwell needs a login and runs under the asker\'s own role', async () => {
    const anon = await req('/api/ask', { body: { question: 'what is my profit?' }, cookie: '' });
    const asOp = await req('/api/ask', { body: { question: 'what is my profit this month?' }, cookie: op });
    log('ask anon', anon.status, 'ask operator', asOp.status, JSON.stringify(asOp.body).slice(0, 120));
    expect(anon.status, 'Ask is open to anyone').toBe(401);
    // With no AI binding the helper answers offline tips only; it must not return actual P&L figures to an operator
    // (who is blocked from profit on every normal route).
    const text = JSON.stringify(asOp.body).toLowerCase();
    expect(asOp.status).not.toBe(500);
    expect(/net profit|gross profit|profit for the (month|year)|balance sheet total/.test(text), 'operator got profit figures from Ask').toBe(false);
  });

  // ---------------------------------------------------------------- stored XSS on the printed bill (real browser)
  it('a malicious party name / narration does not run as script on the printed bill', async () => {
    const groups = (await req('/api/groups', { cookie: owner })).body as any[];
    const debtors = groups.find((x) => x.name === 'Sundry Debtors').id;
    const payload = `<img src=x onerror="window.__xss=1"><script>window.__xss=1<\/script><div id="xss-marker">x</div>`;
    const xParty = (await req('/api/ledgers', { body: { name: `XSS ${payload}`, group_id: debtors }, cookie: owner })).body.id as number;
    const rec = await req('/api/vouchers', { body: { type: 'receipt', date: todayISO(), accountId: bankLedger, entries: [{ ledgerId: xParty, amount: 500 }], narration: payload }, cookie: owner });
    expect(rec.status, JSON.stringify(rec.body)).toBe(200);
    const vid = rec.body.id as number;

    const cookieObjs = owner.split('; ').map((c) => { const i = c.indexOf('='); return { name: c.slice(0, i), value: c.slice(i + 1), url: srv.base, httpOnly: true, sameSite: 'Strict' as const }; });
    const browser = await chromium.launch();
    let fired = false; let markerExists = false; let cspHeader = '';
    try {
      const ctx = await browser.newContext();
      await ctx.addCookies(cookieObjs);
      const page = await ctx.newPage();
      page.on('dialog', async (d) => { fired = true; await d.dismiss(); });
      page.on('console', (m) => { if (/xss/i.test(m.text())) fired = true; });
      const resp = await page.goto(`${srv.base}/api/vouchers/${vid}/print`, { waitUntil: 'networkidle' });
      cspHeader = resp?.headers()['content-security-policy'] ?? '';
      await page.waitForTimeout(300);
      // If the payload were injected as HTML, an onerror handler would set window.__xss and the marker div would exist.
      fired = fired || (await page.evaluate(() => (window as any).__xss === 1));
      markerExists = await page.evaluate(() => !!document.getElementById('xss-marker'));
    } finally {
      await browser.close();
    }
    log('bill XSS: script fired?', fired, 'marker element present?', markerExists, 'CSP', cspHeader.slice(0, 60));
    expect(fired, 'stored party name/narration executed as script on the bill').toBe(false);
    expect(markerExists, 'stored party name was injected as live HTML on the bill').toBe(false);
  }, 60_000);
});
