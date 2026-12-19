// Stockwell Console: the page where whoever looks after Stockwell sees every firm's copy at a glance. Each firm's
// Stockwell Cloud runs on the firm's own Cloudflare account; this runs on the vendor's. Copies send an hourly report
// (src/cloud/report.ts: version, use of the free allowance, backups, plan; never the books), and this checks every
// 15 minutes that each one answers. Problems are listed at the top and kept in a log.
//
// One login: the CONSOLE_PASSWORD secret. Each copy has its own report key, made here and shown once.
import { DurableObject } from 'cloudflare:workers';

export interface ConsoleEnv {
  STORE: DurableObjectNamespace<ConsoleStore>;
  ASSETS: Fetcher;
  /** The console's password (wrangler secret put CONSOLE_PASSWORD). At least 12 characters. */
  CONSOLE_PASSWORD?: string;
  CF_VERSION?: { id: string; timestamp?: string };
}

/** A copy's report as the console reads it (see CopyReport in src/cloud/report.ts). */
interface Report {
  at: string; version: string; deploy?: { id: string; at: string }; moved_to: string | null;
  customers: { id: string; plan: string; status: string; valid_until: string; companies: number }[];
  companies: { id: string; customer: string; bytes: number; requests_today: number; requests_30d: number; logins: number; last_backup: { at: string; ok: boolean; places: { place: string; ok: boolean }[] } | null; last_good_backup: string }[];
  backup_places: string[];
}

interface CopyRow {
  id: string; name: string; url: string; key_hash: string; added_at: string;
  report_at: string; report: string; ping_at: string; ping_ok: number | null; ping_ms: number; ping_error: string; ping_version: string; down_since: string;
}

export interface CopyView {
  id: string; name: string; url: string; added_at: string;
  status: 'good' | 'warn' | 'bad'; problems: { level: 'bad' | 'warn' | 'info'; text: string }[];
  version: string; report_at: string; report: Report | null;
  ping: { at: string; ok: boolean | null; ms: number; error: string; down_since: string };
}

const HOUR = 3600_000;
/** Cloudflare's free allowance a day (requests) and storage, to warn before a copy runs into them. */
const FREE_REQUESTS = 100_000;
const FREE_BYTES = 5 * 1024 ** 3;
const ID = /^[a-z0-9][a-z0-9-]{1,39}$/;

const hex = (b: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
const sha256 = async (t: string) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)));
const fail = (msg: string): never => { throw new Error(msg); };
const ago = (iso: string, now = Date.now()) => {
  const h = (now - Date.parse(iso)) / HOUR;
  return h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : h < 48 ? `${Math.round(h)} hours` : `${Math.round(h / 24)} days`;
};

/** Reads one copy's state into what the page shows, with its problems worst first. */
export function viewOf(c: CopyRow, now = Date.now()): CopyView {
  const problems: CopyView['problems'] = [];
  let report: Report | null = null;
  try { report = c.report ? JSON.parse(c.report) : null; } catch { report = null; }
  if (c.ping_ok === 0) problems.push({ level: 'bad', text: `Not answering${c.down_since ? ` for ${ago(c.down_since, now)}` : ''}: ${c.ping_error || 'no answer'}` });
  if (!report) problems.push({ level: 'warn', text: 'No report yet. Its report key may not be set on its Cloudflare yet.' });
  else {
    if (now - Date.parse(c.report_at) > 3 * HOUR) problems.push({ level: 'bad', text: `No report for ${ago(c.report_at, now)} (it reports every hour)` });
    if (report.moved_to) problems.push({ level: 'info', text: `Old copy: moved to ${report.moved_to}. Read-only.` });
    for (const co of report.companies) {
      if (report.moved_to) break;
      const name = `Company ${co.id}${report.customers.length > 1 ? ` (${co.customer})` : ''}`;
      if (!report.backup_places.length) { problems.push({ level: 'bad', text: 'No backup place is set up (Google Drive or GitHub)' }); break; }
      if (!co.last_backup) problems.push({ level: 'warn', text: `${name}: no backup yet (the first runs at 2 AM India time)` });
      else if (!co.last_backup.ok) problems.push({ level: 'bad', text: `${name}: last backup failed (${co.last_backup.places.filter((p) => !p.ok).map((p) => p.place).join(', ') || 'see the copy'})` });
      if (co.last_backup && (!co.last_good_backup || now - Date.parse(co.last_good_backup) > 36 * HOUR)) problems.push({ level: 'bad', text: `${name}: no good backup for ${co.last_good_backup ? ago(co.last_good_backup, now) : 'ever'}` });
    }
    const today = report.companies.reduce((a, x) => a + x.requests_today, 0);
    if (today > FREE_REQUESTS * 0.7) problems.push({ level: today > FREE_REQUESTS * 0.9 ? 'bad' : 'warn', text: `${today.toLocaleString('en-IN')} requests today, of Cloudflare's free ${FREE_REQUESTS.toLocaleString('en-IN')}` });
    const bytes = report.companies.reduce((a, x) => a + x.bytes, 0);
    if (bytes > FREE_BYTES * 0.7) problems.push({ level: 'warn', text: `Storage ${(bytes / 1024 ** 3).toFixed(1)} GB of the free 5 GB` });
    for (const cu of report.customers) {
      if (cu.status === 'paused') problems.push({ level: 'info', text: `Customer ${cu.id} is paused` });
      else if (cu.valid_until && cu.valid_until < new Date(now).toISOString().slice(0, 10)) problems.push({ level: 'info', text: `Customer ${cu.id}: plan ended ${cu.valid_until} (read-only)` });
    }
  }
  const order = { bad: 0, warn: 1, info: 2 };
  problems.sort((a, b) => order[a.level] - order[b.level]);
  const status = problems.some((p) => p.level === 'bad') ? 'bad' : problems.some((p) => p.level === 'warn') ? 'warn' : 'good';
  return {
    id: c.id, name: c.name, url: c.url, added_at: c.added_at, status, problems,
    version: report?.version ?? c.ping_version ?? '', report_at: c.report_at, report,
    ping: { at: c.ping_at, ok: c.ping_ok === null ? null : !!c.ping_ok, ms: c.ping_ms, error: c.ping_error, down_since: c.down_since },
  };
}

export class ConsoleStore extends DurableObject<ConsoleEnv> {
  constructor(ctx: DurableObjectState, env: ConsoleEnv) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS copies (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL UNIQUE, key_hash TEXT NOT NULL UNIQUE, added_at TEXT NOT NULL,
      report_at TEXT NOT NULL DEFAULT '', report TEXT NOT NULL DEFAULT '',
      ping_at TEXT NOT NULL DEFAULT '', ping_ok INTEGER, ping_ms INTEGER NOT NULL DEFAULT 0, ping_error TEXT NOT NULL DEFAULT '',
      ping_version TEXT NOT NULL DEFAULT '', down_since TEXT NOT NULL DEFAULT '')`);
    sql.exec(`CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, at TEXT NOT NULL, copy TEXT NOT NULL, level TEXT NOT NULL, text TEXT NOT NULL)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  }
  private get sql() { return this.ctx.storage.sql; }
  private rows(): CopyRow[] { return this.sql.exec(`SELECT * FROM copies ORDER BY name`).toArray() as unknown as CopyRow[]; }
  private row(id: string): CopyRow | null { return (this.sql.exec(`SELECT * FROM copies WHERE id=?`, id).toArray()[0] as unknown as CopyRow) ?? null; }

  private note(copy: string, level: string, text: string) {
    this.sql.exec(`INSERT INTO events (at, copy, level, text) VALUES (?, ?, ?, ?)`, new Date().toISOString(), copy, level, text);
    this.sql.exec(`DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY id DESC LIMIT 500)`);
  }

  /** Keeps a log of problems as they start and end, by comparing what the page shows before and after a change. */
  private logChanges(id: string, before: CopyView | null) {
    const r = this.row(id);
    if (!r) return;
    const after = viewOf(r);
    const was = new Set((before?.problems ?? []).filter((p) => p.level !== 'info').map((p) => p.text.replace(/\d+ (min|hours|days)/g, '')));
    const now = new Set(after.problems.filter((p) => p.level !== 'info').map((p) => p.text.replace(/\d+ (min|hours|days)/g, '')));
    for (const p of after.problems) if (p.level !== 'info' && !was.has(p.text.replace(/\d+ (min|hours|days)/g, ''))) this.note(id, p.level, p.text);
    if (before && before.status !== 'good' && after.status === 'good' && [...was].some((t) => !now.has(t))) this.note(id, 'good', 'All well again');
  }

  list(): CopyView[] { return this.rows().map((r) => viewOf(r)); }
  events(): { at: string; copy: string; level: string; text: string }[] {
    return this.sql.exec(`SELECT at, copy, level, text FROM events ORDER BY id DESC LIMIT 100`).toArray() as never;
  }

  async add(name: string, url: string): Promise<{ id: string; key: string }> {
    const n = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';
    if (!n || n.length > 80) fail('Give the firm a name (up to 80 letters).');
    let origin = '';
    try { const u = new URL(String(url).trim()); if (u.protocol === 'https:' || /^(localhost|127\.0\.0\.1)$/.test(u.hostname)) origin = u.origin; } catch { /* below */ }
    if (!origin) fail('Give the copy\'s web address, like https://stockwell.firmname.workers.dev');
    if (this.sql.exec(`SELECT 1 FROM copies WHERE url=?`, origin).toArray().length) fail('That address is already in the list.');
    let id = n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'firm';
    if (!ID.test(id)) id = `firm-${id}`.slice(0, 30);
    for (let i = 2; this.row(id); i++) id = `${id.replace(/-\d+$/, '')}-${i}`;
    const key = `swr_${hex(crypto.getRandomValues(new Uint8Array(24)))}`;
    this.sql.exec(`INSERT INTO copies (id, name, url, key_hash, added_at) VALUES (?, ?, ?, ?, ?)`, id, n, origin, await sha256(key), new Date().toISOString());
    this.note(id, 'info', `Added (${origin})`);
    return { id, key };
  }

  async newKey(id: string): Promise<{ key: string }> {
    if (!this.row(id)) fail('That copy is not in the list.');
    const key = `swr_${hex(crypto.getRandomValues(new Uint8Array(24)))}`;
    this.sql.exec(`UPDATE copies SET key_hash=? WHERE id=?`, await sha256(key), id);
    this.note(id, 'info', 'New report key made (the old one stops working)');
    return { key };
  }

  remove(id: string) {
    if (!this.row(id)) fail('That copy is not in the list.');
    this.sql.exec(`DELETE FROM copies WHERE id=?`, id);
    this.note(id, 'info', 'Removed from the list');
  }

  /** A copy's hourly report: kept (the latest only) if the key is one of ours. */
  async report(key: string, body: string): Promise<boolean> {
    if (!/^swr_[0-9a-f]{48}$/.test(key)) return false;
    const r = this.sql.exec(`SELECT id FROM copies WHERE key_hash=?`, await sha256(key)).toArray()[0];
    if (!r) return false;
    const id = String(r.id);
    const before = viewOf(this.row(id)!);
    this.sql.exec(`UPDATE copies SET report=?, report_at=? WHERE id=?`, body, new Date().toISOString(), id);
    this.logChanges(id, before);
    return true;
  }

  /** Asks each copy (or one) whether it is up. */
  async ping(only?: string): Promise<void> {
    for (const c of this.rows()) {
      if (only && c.id !== only) continue;
      const before = viewOf(c);
      const t0 = Date.now();
      let ok = false, error = '', version = c.ping_version;
      try {
        const r = await fetch(new URL('/api/health', c.url), { signal: AbortSignal.timeout(10_000), headers: { 'user-agent': 'stockwell-console' } });
        const j = (await r.json().catch(() => null)) as { ok?: boolean; version?: string } | null;
        ok = r.ok && j?.ok === true;
        if (j?.version) version = j.version;
        if (!ok) error = r.ok ? 'answered, but not as Stockwell' : `answered ${r.status}`;
      } catch (e) { error = (e as Error).name === 'TimeoutError' ? 'no answer in 10 seconds' : 'could not be reached'; }
      const now = new Date().toISOString();
      this.sql.exec(`UPDATE copies SET ping_at=?, ping_ok=?, ping_ms=?, ping_error=?, ping_version=?, down_since=? WHERE id=?`,
        now, ok ? 1 : 0, Date.now() - t0, error, version, ok ? '' : c.down_since || now, c.id);
      this.logChanges(c.id, before);
    }
  }

  /** Wrong passwords: at most 10 in 15 minutes, then the login waits. */
  loginAllowed(): boolean {
    const v = this.sql.exec(`SELECT value FROM state WHERE key='fails'`).toArray()[0];
    const f = v ? JSON.parse(String(v.value)) as { n: number; since: number } : { n: 0, since: 0 };
    return !(f.n >= 10 && Date.now() - f.since < 15 * 60_000);
  }
  loginFailed() {
    const v = this.sql.exec(`SELECT value FROM state WHERE key='fails'`).toArray()[0];
    let f = v ? JSON.parse(String(v.value)) as { n: number; since: number } : { n: 0, since: Date.now() };
    if (Date.now() - f.since > 15 * 60_000) f = { n: 0, since: Date.now() };
    f.n++;
    this.sql.exec(`INSERT INTO state (key, value) VALUES ('fails', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, JSON.stringify(f));
  }
  loginOk() { this.sql.exec(`DELETE FROM state WHERE key='fails'`); }
}

// ----- the Worker: login, the page's API, the copies' reports, the timer -----

const store = (env: ConsoleEnv) => env.STORE.get(env.STORE.idFromName('console'));
const COOKIE = 'stockwell_console';
const DAYS = 14;

function json(status: number, body: unknown, extra?: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', ...extra },
  });
}

async function hmac(secret: string, text: string) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(`console-session:${secret}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(text)));
}
async function sameText(a: string, b: string) {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return d === 0;
}
function cookieValue(req: Request) {
  for (const part of (req.headers.get('cookie') ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
  }
  return '';
}
/** A login lasts 14 days; changing the password ends every login. */
async function loggedIn(req: Request, env: ConsoleEnv) {
  const pw = env.CONSOLE_PASSWORD;
  const [until, sig] = cookieValue(req).split('.');
  if (!pw || !until || !sig || !/^\d+$/.test(until) || Number(until) < Date.now()) return false;
  return sameText(sig, await hmac(pw, until));
}

async function api(req: Request, url: URL, env: ConsoleEnv): Promise<Response> {
  const path = url.pathname;
  // The copies' reports: their own key, no login.
  if (path === '/api/report' && req.method === 'POST') {
    const auth = req.headers.get('authorization') ?? '';
    const body = await req.text();
    if (body.length > 256 * 1024) return json(413, { error: 'Too big.' });
    try { if ((JSON.parse(body) as { format?: string }).format !== 'stockwell-report') return json(400, { error: 'Not a Stockwell report.' }); } catch { return json(400, { error: 'Not a Stockwell report.' }); }
    return (await store(env).report(auth.startsWith('Bearer ') ? auth.slice(7).trim() : '', body)) ? json(200, { ok: true }) : json(403, { error: 'Unknown report key.' });
  }
  if (req.method !== 'GET') {
    const origin = req.headers.get('origin');
    if (origin && origin !== url.origin) return json(403, { error: 'This request did not come from the console\'s own page.' });
  }
  if (path === '/api/login' && req.method === 'POST') {
    const pw = env.CONSOLE_PASSWORD;
    if (!pw || pw.length < 12) return json(503, { error: 'The console has no password yet. Set CONSOLE_PASSWORD on Cloudflare (at least 12 characters).' });
    const s = store(env);
    if (!(await s.loginAllowed())) return json(429, { error: 'Too many wrong passwords. Wait 15 minutes.' });
    const b = (await req.json().catch(() => ({}))) as { password?: unknown };
    if (typeof b.password !== 'string' || !(await sameText(b.password, pw))) { await s.loginFailed(); return json(401, { error: 'Wrong password.' }); }
    await s.loginOk();
    const until = String(Date.now() + DAYS * 86_400_000);
    return json(200, { ok: true }, { 'set-cookie': `${COOKIE}=${until}.${await hmac(pw, until)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${DAYS * 86400}` });
  }
  if (path === '/api/logout' && req.method === 'POST') return json(200, { ok: true }, { 'set-cookie': `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0` });
  if (!(await loggedIn(req, env))) return json(401, { error: 'Log in first.', code: 'login' });
  const s = store(env);
  try {
    if (path === '/api/copies' && req.method === 'GET') return json(200, { copies: await s.list(), events: await s.events(), console: { deploy: env.CF_VERSION?.id ?? '' } });
    if (path === '/api/copies' && req.method === 'POST') {
      const b = (await req.json().catch(() => ({}))) as { name?: unknown; url?: unknown };
      const made = await s.add(String(b.name ?? ''), String(b.url ?? ''));
      await s.ping(made.id);
      return json(200, { ...made, console_url: url.origin });
    }
    const m = /^\/api\/copies\/([a-z0-9-]+)(\/key|\/check)?$/.exec(path);
    if (m && req.method === 'POST' && m[2] === '/key') return json(200, { ...(await s.newKey(m[1])), console_url: url.origin });
    if (m && req.method === 'POST' && m[2] === '/check') { await s.ping(m[1]); return json(200, { ok: true }); }
    if (m && !m[2] && req.method === 'DELETE') { await s.remove(m[1]); return json(200, { ok: true }); }
    return json(404, { error: 'Not found' });
  } catch (e) {
    return json(400, { error: (e as Error).message });
  }
}

export default {
  async fetch(req: Request, env: ConsoleEnv): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      try { return await api(req, url, env); } catch (e) { console.error('[console]', (e as Error)?.stack ?? e); return json(500, { error: 'Something went wrong.' }); }
    }
    return env.ASSETS.fetch(req);
  },
  async scheduled(_e: ScheduledController, env: ConsoleEnv, ctx: ExecutionContext) {
    ctx.waitUntil(store(env).ping());
  },
} satisfies ExportedHandler<ConsoleEnv>;
