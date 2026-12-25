// Stockwell Cloud's front door (a Cloudflare Worker). The screens are static files; every /api/ request is
// passed to the company it names (one Durable Object per company). The company list and the first setup
// are answered here.
import crypto from 'node:crypto';
import { securityHeaders } from '../server/http/router';
import { companyOf, directoryOf, COMPANY_ID, type CloudEnv } from './env';
import { MAIN_CUSTOMER, type Customer } from './directory';
import { cookieName } from '../server/http/router';
import type { CompanyInfo } from './company';
import { driveAvailable, driveFinishSignIn } from './drive';
import { handleInstall, InstallError } from './install';
import { relocate } from './relocate';
import { sendReport } from './report';
import { vendor, VendorError } from './vendor';
import { AccountError, forgot, forgotReset } from './account';
import { CLOUD_VERSION } from './company';

export { CompanyBooks } from './company';
export { Directory } from './directory';

const json = (status: number, body: unknown) => {
  const h = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  securityHeaders(h);
  return new Response(JSON.stringify(body), { status, headers: h });
};

const sameSecret = (a: string, b: string) => {
  const x = crypto.createHash('sha256').update(a).digest();
  const y = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(x, y);
};

/** The firm's name given in Register on Stockwell's front page (the console), read with this copy's report key. */
async function registeredName(env: CloudEnv): Promise<string> {
  if (!env.CONSOLE_URL || !env.CONSOLE_KEY) return '';
  try {
    const r = await fetch(new URL('/api/registered', env.CONSOLE_URL), { headers: { authorization: `Bearer ${env.CONSOLE_KEY}`, 'user-agent': 'stockwell-copy' }, signal: AbortSignal.timeout(3000) });
    const d = r.ok ? await r.json() as { name?: unknown } : null;
    return typeof d?.name === 'string' ? d.name.slice(0, 100) : '';
  } catch { return ''; }
}

/** The very first company and its Owner. Needs the setup key, and works only while no company exists. */
async function setup(req: Request, env: CloudEnv): Promise<Response> {
  if (!env.SETUP_KEY || env.SETUP_KEY.length < 16) return json(403, { error: 'This Stockwell has no setup key yet, so it cannot be set up from here. Whoever put it on Cloudflare adds the setup key (SETUP_KEY, at least 16 letters) and then opens this page again.' });
  let b: { key?: unknown; company?: { name?: unknown; books_from?: unknown }; owner?: { name?: unknown; password?: unknown } };
  try { b = await req.json(); } catch { return json(400, { error: 'The request was not understood. Please try again.' }); }
  if (typeof b.key !== 'string' || !sameSecret(b.key, env.SETUP_KEY)) return json(403, { error: 'Wrong setup key.' });
  const dir = directoryOf(env);
  // Only the firm's own companies count: a company kept for the service's self-test does not.
  if ((await dir.list(MAIN_CUSTOMER)).length) return json(409, { error: 'Stockwell is already set up. Make more companies from inside Stockwell (Alt+F3).' });
  const name = typeof b.company?.name === 'string' ? b.company.name.trim() : '';
  const owner = { name: typeof b.owner?.name === 'string' ? b.owner.name : '', password: typeof b.owner?.password === 'string' ? b.owner.password : '' };
  if (!name) return json(400, { error: 'Give the company a name.' });
  let id: string;
  try { id = await dir.reserve(name); } catch (e) { return json(400, { error: (e as Error).message }); }
  try {
    const made = await companyOf(env, id).init({ id, name, books_from: typeof b.company?.books_from === 'string' ? b.company.books_from : undefined, owner });
    await dir.ready(id, made.name);
    return json(200, { ...made, token: null });
  } catch (e) {
    await dir.release(id);
    return json(400, { error: (e as Error).message });
  }
}

/** The login cookie the browser holds for a company, if any. */
function loginToken(req: Request, companyId: string): string | null {
  const want = cookieName(companyId);
  for (const part of (req.headers.get('cookie') ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === want) return part.slice(i + 1).trim() || null;
  }
  return null;
}

/**
 * The companies of one customer: the one the asked company belongs to, else the own firm. Each company's
 * details are shown only where this browser is logged in to it; otherwise just its number and name.
 */
/**
 * The service's own controls, for whoever runs Stockwell Cloud (not for a firm's staff): customers, plans and
 * limits. Needs the service key (the SETUP_KEY secret) as "Authorization: Bearer <key>".
 */
async function admin(req: Request, url: URL, env: CloudEnv): Promise<Response> {
  if (!env.SETUP_KEY || env.SETUP_KEY.length < 16) return json(403, { error: 'The service controls are switched off on this server.' });
  const auth = req.headers.get('authorization') ?? '';
  if (!auth.startsWith('Bearer ') || !sameSecret(auth.slice(7), env.SETUP_KEY)) return json(403, { error: 'Wrong service key.' });
  const dir = directoryOf(env);
  const path = url.pathname.slice('/api/admin'.length);
  const body = async () => { try { return (await req.json()) as Record<string, any>; } catch { throw new Error('The request was not understood.'); } };
  try {
    if (path === '/customers' && req.method === 'GET') return json(200, await dir.customers());
    // A new customer with its first company and Owner.
    if (path === '/customers' && req.method === 'POST') {
      const b = await body();
      const terms = { id: b.id, name: b.name, plan: b.plan, status: b.status, max_companies: b.max_companies, max_users: b.max_users, valid_until: b.valid_until } as Customer;
      const companyName = typeof b.company?.name === 'string' ? b.company.name.trim() : '';
      if (!companyName) return json(400, { error: 'Give the first company a name.' });
      if (typeof b.owner?.name !== 'string' || typeof b.owner?.password !== 'string') return json(400, { error: 'Give the first Owner a name and password.' });
      const customer = await dir.addCustomer(terms);
      let id: string | null = null;
      try {
        id = await dir.reserve(companyName, customer.id);
        const made = await companyOf(env, id).init({ id, name: companyName, books_from: typeof b.company?.books_from === 'string' ? b.company.books_from : undefined, owner: { name: b.owner.name, password: b.owner.password } });
        await dir.ready(id, made.name);
        return json(200, { customer, company: { ...made, token: null } });
      } catch (e) {
        if (id) await dir.release(id);
        await dir.removeCustomer(customer.id);
        throw e;
      }
    }
    const m = /^\/customers\/([a-z0-9-]+)$/.exec(path);
    if (m && req.method === 'PUT') {
      const c = await dir.setTerms(m[1], (await body()) as Partial<Customer>);
      // Its companies count the new terms at once, not after their minute of trust.
      await Promise.all((await dir.list(c.id)).map((x) => companyOf(env, x.id).forgetLicence()));
      return json(200, c);
    }
    if (m && req.method === 'DELETE') { await dir.removeCustomer(m[1]); return json(200, { ok: true }); }
    // Backs up one company, or all, now (with a restore drill when asked): what the nightly timer does.
    if (path === '/backup' && req.method === 'POST') {
      const b = await body();
      const ids = typeof b.company === 'string' ? [b.company] : (await dir.list()).map((c) => c.id);
      const runs: Record<string, unknown> = {};
      for (const id of ids) {
        if (!COMPANY_ID.test(id) || !(await dir.has(id))) { runs[id] = { ok: false, error: 'No such company.' }; continue; }
        runs[id] = await companyOf(env, id).backup(id, 'nightly', !!b.drill);
      }
      return json(200, runs);
    }
    // A forgotten password: a new one for one login, shown once (the firm's Owner can change it after logging in).
    if (path === '/password' && req.method === 'POST') {
      const b = await body();
      const id = typeof b.company === 'string' ? b.company : '';
      if (!COMPANY_ID.test(id) || !(await dir.has(id))) return json(400, { error: 'No such company.' });
      return json(200, await companyOf(env, id).servicePassword(id, String(b.name ?? '')));
    }
    // The live probe (tests/live/probe.ts): some CPU work inside a company object, to find the plan's real limit.
    if (path === '/probe' && req.method === 'POST') {
      const b = await body();
      const id = typeof b.company === 'string' ? b.company : '';
      if (!COMPANY_ID.test(id) || !(await dir.has(id))) return json(400, { error: 'No such company.' });
      return json(200, await companyOf(env, id).burn(Math.min(5_000_000, Math.max(1, Number(b.n) || 1))));
    }
    return json(404, { error: 'Not found' });
  } catch (e) {
    return json(400, { error: (e as Error).message });
  }
}

/**
 * The office PC's copy: with a PC copy key (made by an Owner), the list of the customer's companies and each one's
 * books as a .swbk file, and the next bill numbers. One write: entries made on the PC without internet, which go into
 * the books only with the maker's own signature (made with their password; the key alone cannot sign, see
 * offlineKey.ts). Nothing else can be reached with the key.
 */
async function pcCopy(req: Request, url: URL, env: CloudEnv): Promise<Response> {
  const auth = req.headers.get('authorization') ?? '';
  const dir = directoryOf(env);
  const customer = auth.startsWith('Bearer ') ? await dir.copyKeyCustomer(auth.slice(7).trim()) : null;
  if (!customer) return json(401, { error: 'This office PC is no longer linked (it may have been unlinked). Link it again: in Stockwell Cloud, Backup → Link an office PC.' });
  const companies = await dir.list(customer);
  // An entry made on the office PC while the internet was down: saved as the person who made it (see offlineSave).
  const off = /^\/api\/copy\/companies\/(\d{6})\/offline$/.exec(url.pathname);
  if (off && req.method === 'POST') {
    if (!companies.some((c) => c.id === off[1])) return json(404, { error: 'That company was not found.' });
    let b: { user?: unknown; kind?: unknown; input?: unknown; sig?: unknown; at?: unknown };
    try { b = await req.json(); } catch { return json(400, { error: 'The request was not understood.' }); }
    const kind = b.kind === 'ledger' || b.kind === 'item' ? b.kind : 'voucher';
    if (typeof b.user !== 'string' || !b.input || typeof b.input !== 'object') return json(400, { error: 'The request was not understood.' });
    const r = JSON.parse(await companyOf(env, off[1]).offlineSave(off[1], url.origin, { user: b.user, kind, input: b.input as Record<string, unknown>, sig: typeof b.sig === 'string' ? b.sig : undefined, at: typeof b.at === 'string' ? b.at.slice(0, 40) : undefined })) as { status: number; body: any; kept?: unknown };
    return json(r.status, { ...(r.body ?? {}), ...(r.kept ? { kept: r.kept } : {}) });
  }
  if (req.method !== 'GET') return json(405, { error: 'Only reading (and sending up signed offline entries) is allowed with a PC copy key.' });
  if (url.pathname === '/api/copy/companies') {
    // pc: this PC's letter for its offline bill numbers, so two PCs never number alike.
    const pc = await dir.copyKeyMark(auth.slice(7).trim());
    // stamp: each company's change mark, so the PC fetches a copy (which reads the whole company) only after a change.
    const stamps = await Promise.all(companies.map((c) => companyOf(env, c.id).copyStamp(c.id).catch(() => '')));
    return json(200, { companies: companies.map((c, i) => ({ id: c.id, name: c.name, ...(stamps[i] ? { stamp: stamps[i] } : {}) })), ...(pc ? { pc } : {}) });
  }
  if (url.pathname === '/api/copy/numbers') {
    // Every minute or so: the next number of each bill series, so that bills made on the PC without internet
    // continue the same series (S/2026-27/106) right where the cloud is.
    // With them, each login's locked offline key (made at a cloud login, or when a password is set here), so a key
    // made since the PC's last copy is there before the internet goes. Same one call to each company.
    const out: Record<string, Record<string, number>> = {};
    const wraps: Record<string, unknown[]> = {};
    await Promise.all(companies.map(async (c) => { const r = await companyOf(env, c.id).pcPoll(c.id); out[c.id] = r.numbers; wraps[c.id] = r.wraps; }));
    return json(200, { numbers: out, wraps });
  }
  const m = /^\/api\/copy\/companies\/(\d{6})$/.exec(url.pathname);
  if (!m || !companies.some((c) => c.id === m[1])) return json(404, { error: 'That company was not found.' });
  // An office PC on a Windows app older than the offline keys does not say so: its copy leaves them out (it would
  // refuse the whole copy for a table it does not know, and stop keeping the firm's second backup).
  const bytes = await companyOf(env, m[1]).packed(m[1], undefined, !(Number(req.headers.get('x-stockwell-pc')) >= 2));
  const h = new Headers({ 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'content-disposition': `attachment; filename="${m[1]}.swbk"` });
  securityHeaders(h);
  return new Response(bytes as BodyInit, { status: 200, headers: h });
}

/** The office PC brings the short code shown in Stockwell Cloud, and gets its own copy key for the hourly copy. */
async function copyLink(req: Request, env: CloudEnv): Promise<Response> {
  let b: { code?: unknown; label?: unknown };
  try { b = await req.json(); } catch { return json(400, { error: 'The request was not understood. Please try again.' }); }
  const label = typeof b.label === 'string' && b.label.trim() ? b.label.trim().slice(0, 60) : 'Office PC';
  const got = await directoryOf(env).claimLinkCode(typeof b.code === 'string' ? b.code : String(b.code ?? ''), label);
  return 'key' in got ? json(200, { key: got.key, ...(got.pc ? { pc: got.pc } : {}) }) : json(403, { error: got.error });
}

async function companyList(req: Request, env: CloudEnv, asked: string | null): Promise<Response> {
  const dir = directoryOf(env);
  const customer = (asked && COMPANY_ID.test(asked) ? await dir.customerOf(asked) : null) ?? MAIN_CUSTOMER;
  const listed = await dir.list(customer);
  // Only the companies this browser is logged in to: nobody learns the firm's (or another firm's) company names
  // without a login, as the login page shows none either.
  const mine = listed.filter((c) => loginToken(req, c.id));
  const infos = await Promise.all(mine.map(async (c) => (await companyOf(env, c.id).info(c.id, loginToken(req, c.id))) as CompanyInfo | null));
  const companies = infos.map((x, i) => x ?? { id: mine[i].id, name: mine[i].name, books_from: '', gstin: '', city: '', folder: '', vouchers: null, last_entry: null, error: 'Could not be opened.' })
    .filter((x) => x.vouchers !== null || 'error' in x);
  const current = asked && companies.some((c) => c.id === asked) ? asked : companies[0]?.id ?? null;
  return json(200, { multi: true, current, companies });
}

/**
 * One login for the whole firm: the name and password are tried in every company of the firm that has a login with
 * that name, and each one that accepts them gets its own login cookie. The screens then open the last company used
 * (or the first), and only these companies are offered. No company list is shown before logging in.
 */
async function cloudLogin(req: Request, env: CloudEnv): Promise<Response> {
  let b: { name?: unknown; password?: unknown; code?: unknown };
  try { b = await req.json(); } catch { return json(400, { error: 'The request was not understood. Please try again.' }); }
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name || typeof b.password !== 'string' || !b.password) return json(400, { error: 'Type your name and password.' });
  const listed = await directoryOf(env).list(MAIN_CUSTOMER);
  if (!listed.length) return json(404, { error: 'Stockwell is not set up yet. Ask whoever runs it to make the first company.', code: 'no-company' });
  const has = await Promise.all(listed.map((c) => companyOf(env, c.id).hasLogin(c.id, name).catch(() => false)));
  // An unknown name is still tried in one company, so the answer takes as long and wrong tries are still counted.
  let tryIn = listed.filter((_, i) => has[i]);
  if (!tryIn.length) {
    // A login switched off everywhere is tried where it exists, so the answer can say it is switched off.
    const off = await Promise.all(listed.map((c) => companyOf(env, c.id).hasLogin(c.id, name, true).catch(() => false)));
    tryIn.push(listed[off.indexOf(true)] ?? listed[0]);
  }
  // A person whose password differs from one company to another: where the password is right, only those companies
  // are logged in to, so the others do not count a wrong try (which would lock the name out there). When it is right
  // nowhere, every company counts it, as before.
  if (tryIn.length > 1) {
    const right = await Promise.all(tryIn.map((c) => companyOf(env, c.id).passwordMatches(c.id, name, b.password as string).catch(() => false)));
    if (right.some(Boolean)) tryIn = tryIn.filter((_, i) => right[i]);
  }
  const body = JSON.stringify({ name, password: b.password, code: b.code });
  const tries = await Promise.all(tryIn.map(async (c) => {
    const fwd = new Request(new URL('/api/login', req.url), { method: 'POST', headers: req.headers, body });
    fwd.headers.set('x-stockwell-company', c.id);
    const r = await companyOf(env, c.id).fetch(fwd);
    return { c, r, data: (await r.json().catch(() => null)) as any };
  }));
  const ok = tries.filter((t) => t.r.ok && t.data?.user);
  if (!ok.length) {
    // The clearest refusal: a two-step code asked for, then a lock-out, then a plain wrong password.
    const pick = tries.find((t) => t.data?.code === 'two-step') ?? tries.find((t) => /Wait/.test(t.data?.error ?? '')) ?? tries.find((t) => t.data?.code === 'disabled') ?? tries[0];
    return json(pick.r.status === 200 ? 401 : pick.r.status, pick.data ?? { error: 'Wrong name or password.' });
  }
  const res = json(200, { user: ok[0].data.user, companies: ok.map((t) => ({ id: t.c.id, name: t.c.name, role: t.data.user.role })) });
  for (const t of ok) for (const ck of t.r.headers.getSetCookie()) res.headers.append('set-cookie', ck);
  return res;
}

/** Logs out of every company of the firm this browser is logged in to. */
async function cloudLogout(req: Request, env: CloudEnv): Promise<Response> {
  const res = json(200, { ok: true });
  for (const c of await directoryOf(env).list(MAIN_CUSTOMER)) {
    if (!loginToken(req, c.id)) continue;
    const fwd = new Request(new URL('/api/logout', req.url), { method: 'POST', headers: req.headers, body: '{}' });
    fwd.headers.set('x-stockwell-company', c.id);
    const r = await companyOf(env, c.id).fetch(fwd).catch(() => null);
    for (const ck of r?.headers.getSetCookie() ?? []) res.headers.append('set-cookie', ck);
  }
  return res;
}

/**
 * Google's sign-in comes back here (not inside a company: Google knows only this one address). The state is the
 * one-use pass made when the Owner pressed "Connect Google Drive"; the refresh token is kept in the directory and
 * never shown. Then back to Stockwell's screens with the result in the address.
 */
async function driveCallback(url: URL, env: CloudEnv): Promise<Response> {
  // Only a fixed word goes in the address, never text: a link made by someone else cannot put words on Stockwell's screen.
  const back = (q: string) => new Response(null, { status: 302, headers: { location: `/?${q}`, 'cache-control': 'no-store' } });
  const dir = directoryOf(env);
  const pass = await dir.takeDriveState(url.searchParams.get('state') ?? '');
  if (!pass) return back('drive=failed&why=late');
  if (url.searchParams.get('error')) {
    if (url.searchParams.get('error') === 'access_denied') return back('drive=failed&why=denied');
    await dir.setSetting('drive_error', `Google said: ${String(url.searchParams.get('error')).slice(0, 200)}`);
    return back('drive=failed&why=google');
  }
  if (!driveAvailable(env)) return back('drive=failed&why=off');
  try {
    const got = await driveFinishSignIn(env, url.origin, url.searchParams.get('code') ?? '');
    await dir.setDrive({ refresh: got.refresh, email: got.email, at: new Date().toISOString(), by: pass.user });
    await dir.setSetting('drive_error', null);
    return back('drive=connected');
  } catch (e) {
    await dir.setSetting('drive_error', (e as Error).message.slice(0, 300));
    return back('drive=failed&why=google');
  }
}

const NIGHTLY_CRON = '30 20 * * *';
/** The hourly timer's run at 02:05 UTC (07:35 in India) also sends the payment reminders and the firm's morning
 *  summary (src/server/mail). No timer of its own: Cloudflare's free plan allows only 5 timers per account. */
const EMAIL_HOUR_UTC = 2;

/** Every morning: each of the firm's companies sends its emails (nothing happens until a Gmail is connected). */
async function morningEmails(env: CloudEnv) {
  const dir = directoryOf(env);
  if (await dir.movedTo() || !(await dir.mailAccount())) return;
  for (const c of await dir.list(MAIN_CUSTOMER)) {
    try {
      const r = await companyOf(env, c.id).dailyEmails(c.id);
      if (r?.error) console.error(`[email] ${c.id}: ${r.error}`);
    } catch (e) {
      console.error(`[email] ${c.id}:`, (e as Error)?.stack ?? e);
    }
  }
}

/** Every night: each company backs itself up, one after another, so one failure does not stop the rest. */
async function nightly(env: CloudEnv) {
  // A copy that has moved to another account leaves the backups to the new one.
  if (await directoryOf(env).movedTo()) return;
  for (const c of await directoryOf(env).list()) {
    try {
      const run = await companyOf(env, c.id).nightly(c.id);
      if (!run.ok) console.error(`[backup] ${c.id}: ${run.error ?? JSON.stringify(run.places)}`);
    } catch (e) {
      console.error(`[backup] ${c.id}:`, (e as Error)?.stack ?? e);
    }
  }
}

/** The setup wizard's steps (install.ts): a new firm's own Stockwell Cloud, put on its own Cloudflare account. */
async function install(request: Request, url: URL, env: CloudEnv): Promise<Response> {
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) return json(403, { error: 'This request did not come from Stockwell\'s own page.' });
  let body: Record<string, unknown>;
  try { body = await request.json() as Record<string, unknown>; } catch { return json(400, { error: 'The request was not understood. Please try again.' }); }
  if (!body || typeof body !== 'object') return json(400, { error: 'The request was not understood. Please try again.' });
  const ctx = {
    readFile: (p: string) => env.ASSETS.fetch(new Request(new URL(p, url.origin))),
    fetch: (u: string, init?: RequestInit) => fetch(u, init),
    apiBase: env.CF_API_BASE,
  };
  const readyHost = env.INSTALL_READY_HOST ? new RegExp(`^${env.INSTALL_READY_HOST.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) : undefined;
  try {
    return json(200, await handleInstall(url.pathname.slice('/api/install/'.length), body, ctx, readyHost));
  } catch (e) {
    if (e instanceof InstallError) return json(e.status, { error: e.message });
    console.error('install', e);
    return json(500, { error: 'Something went wrong while installing. Try again; nothing is half-done that cannot be redone.' });
  }
}

export default {
  async scheduled(event: ScheduledController, env: CloudEnv, ctx: ExecutionContext) {
    // 20:30 UTC: the nightly backups (then the report, so the console sees how they went); every other hour: the report.
    if (event.cron === NIGHTLY_CRON) { ctx.waitUntil(nightly(env).then(() => sendReport(env))); return; }
    // The morning emails before that hour's report, so the console sees how they went.
    const morning = new Date(event.scheduledTime).getUTCHours() === EMAIL_HOUR_UTC;
    ctx.waitUntil(morning ? morningEmails(env).finally(() => sendReport(env)) : sendReport(env));
  },
  async fetch(request: Request, env: CloudEnv, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    // The install package is read only by the setup wizard below, never handed out.
    if (url.pathname.startsWith('/_install/')) return json(404, { error: 'Not found.' });
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (url.pathname.startsWith('/api/install/') && request.method === 'POST') return install(request, url, env);
    try {
      if (url.pathname === '/api/setup' && request.method === 'POST') return await setup(request, env);
      // The screens ask this first: an answer means "this is Stockwell Cloud", so they show the login straight away.
      if (url.pathname === '/api/drive/callback' && request.method === 'GET') return await driveCallback(url, env);
      if (url.pathname === '/api/cloud/hello' && request.method === 'GET') {
        const dir = directoryOf(env);
        const [list, moved] = await Promise.all([dir.list(MAIN_CUSTOMER), dir.movedTo()]);
        // Before the first company: the firm's name as typed in Register, so its first page need not ask it again.
        const firm = list.length || moved ? '' : await registeredName(env);
        return json(200, { cloud: true, ready: list.length > 0, ...(moved ? { moved_to: moved } : {}), ...(firm ? { firm } : {}) });
      }
      // For the console's check every few minutes: up or not, and which version. Nothing else.
      if (url.pathname === '/api/health' && request.method === 'GET') return json(200, { ok: true, version: CLOUD_VERSION, deploy: env.CF_VERSION?.id ?? '' });
      if (url.pathname.startsWith('/api/admin/relocate/')) return await relocate(request, url, env);
      // A copy that has moved: nothing new is linked or sent up here (the books are read-only; see company.ts).
      if ((url.pathname === '/api/copy/link' || /^\/api\/copy\/companies\/\d{6}\/offline$/.test(url.pathname) || url.pathname === '/api/setup') && request.method === 'POST') {
        const moved = await directoryOf(env).movedTo();
        if (moved) return json(403, { error: `Stockwell has moved to ${moved}. Type the new address in the Stockwell app's cloud settings, then link again.`, code: 'moved', moved_to: moved });
      }
      if (url.pathname.startsWith('/api/cloud/') && request.method === 'POST') {
        const origin = request.headers.get('origin');
        if (origin && origin !== url.origin) return json(403, { error: 'This request did not come from Stockwell\'s own page.' });
      }
      if (url.pathname === '/api/copy/link' && request.method === 'POST') return await copyLink(request, env);
      if (url.pathname === '/api/cloud/login' && request.method === 'POST') return await cloudLogin(request, env);
      if (url.pathname === '/api/cloud/logout' && request.method === 'POST') return await cloudLogout(request, env);
      if ((url.pathname === '/api/cloud/forgot' || url.pathname === '/api/cloud/forgot/reset') && request.method === 'POST') {
        let b: Record<string, unknown>;
        try { b = await request.json() as Record<string, unknown>; } catch { return json(400, { error: 'The request was not understood. Please try again.' }); }
        try {
          return json(200, url.pathname === '/api/cloud/forgot' ? await forgot(b ?? {}, env, ctx) : await forgotReset(b ?? {}, env));
        } catch (e) {
          if (e instanceof AccountError) return json(e.status, { error: e.message, ...(e.code ? { code: e.code } : {}) });
          throw e;
        }
      }
      // Stockwell support's console (vendor.ts): signed by the console, never by a browser.
      if (url.pathname === '/api/vendor' && request.method === 'POST') {
        try { return json(200, await vendor(request, url, env, ctx)); } catch (e) {
          if (e instanceof VendorError) return json(e.status, { error: e.message });
          throw e;
        }
      }
      // A customer's bill link names its company in the path.
      const billLink = /^\/api\/bill\/(\d{6})\//.exec(url.pathname);
      const asked = billLink ? billLink[1] : request.headers.get('x-stockwell-company') || url.searchParams.get('company');
      if (url.pathname === '/api/companies/list' && request.method === 'GET') return await companyList(request, env, asked);
      if (url.pathname.startsWith('/api/admin/')) return await admin(request, url, env);
      if (url.pathname.startsWith('/api/copy/')) return await pcCopy(request, url, env);
      let id = asked;
      if (!id) {
        // Not chosen yet (a first visit): the first company, as the PC opens its first company folder.
        id = (await directoryOf(env).list(MAIN_CUSTOMER))[0]?.id ?? null;
        if (!id) return json(404, { error: 'No company is set up yet.', code: 'no-company' });
      }
      if (!COMPANY_ID.test(id)) return json(404, { error: 'That company was not found.', code: 'no-company' });
      const forward = new Request(request);
      forward.headers.set('x-stockwell-company', id);
      return await companyOf(env, id).fetch(forward);
    } catch (e) {
      console.error('[worker]', (e as Error)?.stack ?? e);
      return json(500, { error: `Something went wrong and nothing was saved. (${(e as Error)?.message || 'unknown error'})` });
    }
  },
} satisfies ExportedHandler<CloudEnv>;
