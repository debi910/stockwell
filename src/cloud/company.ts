// One company's books on Cloudflare: a Durable Object with its own SQLite database, answering the same
// routes as the main PC (src/server/http). Cloudflare runs one copy of it at a time, so saves never clash.
import { DurableObject } from 'cloudflare:workers';
import { Hono } from 'hono';
import { Books, BooksError } from '../server/books';
import { setupBooks } from '../server/schema';
import { DurableSqlDb, type DurableStorageLike } from '../server/sql/durable';
import { Users, type Role } from '../server/users';
import { Router, securityHeaders, type Host, type Site } from '../server/http/router';
import { bookRoutes } from '../server/http/bookRoutes';
import { financialYear, todayISO } from '../core/dates';
import { companyOf, directoryOf, drillOf, type CloudEnv } from './env';
import { bringIn, copyUsers, fileFromBody, fingerprint, freeName, packSnapshot, restoreSnapshot, takeSnapshot, unpackSnapshot, USER_COPY_COLUMNS, type UserCopy } from '../server/snapshot';
import { backupPlaces, sendEverywhere, type PlaceResult } from './backup';
import type { Licence } from './directory';

export const CLOUD_VERSION = '0.5.0';

export interface CompanyInfo {
  id: string; name: string; books_from: string; gstin: string; city: string; folder: string; vouchers: number | null; last_entry: string | null;
}
type UserRow = UserCopy & { role: Role };
const USER_COPY = USER_COPY_COLUMNS;
export interface InitInput {
  id: string;
  name: string;
  books_from?: string;
  /** Logins copied from the company it was made from (same names, passwords and roles), as on the PC. */
  users?: UserRow[];
  /** The first Owner, for the very first company. */
  owner?: { name: string; password: string };
  /** Log this user (by name) in to the new company straight away. */
  loginFor?: string;
}

const json = (status: number, body: unknown) => {
  const h = new Headers({ 'content-type': 'application/json; charset=utf-8' });
  securityHeaders(h);
  return new Response(JSON.stringify(body), { status, headers: h });
};

/** Today's date in India, for backup file names. */
const todayIST = todayISO;
export interface BackupRun { at: string; kind: string; ok: boolean; bytes: number; places: PlaceResult[]; drill?: DrillResult; error?: string }
export interface DrillResult { ok: boolean; place?: string; checked?: Record<string, number>; error?: string }

const PC_ONLY = 'This works in Stockwell on the office PC. In the cloud version it comes in the next update.';
/** How long a company trusts the licence it last read from the directory. */
const LICENCE_MS = 60_000;
/** What may still be done when the plan's time is over (read-only) or the account is paused. */
const READ_ONLY_OK = new Set(['/api/login', '/api/logout', '/api/print-ticket']);
const PAUSED_OK = new Set(['/api/meta', '/api/session', '/api/logout']);
const PAUSED = 'This Stockwell account is paused. The books are kept safe; ask the person who looks after Stockwell to switch it back on.';
const ENDED = 'The plan has ended, so nothing new can be saved. Everything can still be seen, printed and taken out. Ask to renew the plan.';

export class CompanyBooks extends DurableObject<CloudEnv> {
  private site: Site | null = null;
  private app: Hono | null = null;
  private licence: { value: Licence | null; at: number } | null = null;
  private customer: string | null = null;

  // The usage meter: requests are counted here and written at most once a minute (a count lost when Cloudflare
  // stops the object is at most a minute's worth).
  private hits = { day: '', n: 0, at: 0 };
  private countRequest() {
    const day = todayISO();
    if (this.hits.day && this.hits.day !== day) this.flushHits();
    this.hits.day = day;
    this.hits.n++;
    if (Date.now() - this.hits.at > 60_000) this.flushHits();
  }
  private flushHits() {
    if (!this.hits.n || !this.site) { this.hits.at = Date.now(); return; }
    this.site.books.db.prepare(`INSERT INTO usage (day, requests) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET requests=requests+excluded.requests`).run(this.hits.day, this.hits.n);
    this.site.books.db.prepare(`DELETE FROM usage WHERE day < ?`).run(new Date(Date.now() - 400 * 86_400_000).toISOString().slice(0, 10));
    this.hits.n = 0;
    this.hits.at = Date.now();
  }

  /** This company's share of the account's use: storage, and requests per day for the last 30 days. */
  usage(id: string): { id: string; bytes: number; today: number; days: { day: string; requests: number }[] } | null {
    if (!this.exists()) return null;
    this.open(id);
    this.flushHits();
    const days = this.site!.books.db.prepare(`SELECT day, requests FROM usage WHERE day >= ? ORDER BY day`).all(new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10)) as { day: string; requests: number }[];
    return { id, bytes: this.ctx.storage.sql.databaseSize, today: days.find((d) => d.day === todayISO())?.requests ?? 0, days };
  }

  /** Called when the service changes the customer's plan, so it counts at once. */
  forgetLicence() { this.licence = null; }

  /** This company's licence, from the directory, kept for a minute. */
  private async licenceNow(id: string): Promise<Licence | null> {
    if (this.licence && Date.now() - this.licence.at < LICENCE_MS) return this.licence.value;
    const value = await directoryOf(this.env).licenceFor(id);
    this.licence = { value, at: Date.now() };
    return value;
  }

  /** Has this object been made into a company? Checked without writing anything. */
  private exists(): boolean {
    return this.ctx.storage.sql.exec(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='company'`).toArray().length > 0;
  }

  private open(id: string): Site {
    if (this.site) return this.site;
    const db = new DurableSqlDb(this.ctx.storage as unknown as DurableStorageLike);
    setupBooks(db); // brings an older company's tables up to this version
    const books = new Books(db);
    this.site = { id, books, users: new Users(books) };
    return this.site;
  }

  /** Makes this object a new company. */
  async init(input: InitInput): Promise<CompanyInfo & { token: string | null }> {
    if (this.exists()) throw new Error(`Company ${input.id} already exists.`);
    const name = String(input.name ?? '').trim().replace(/\s+/g, ' ');
    if (name.length > 100) throw new Error('The company name is too long.');
    this.ctx.storage.transactionSync(() => {
      const site = this.open(input.id);
      const from = input.books_from ? input.books_from : financialYear(todayISO()).start;
      site.books.updateCompany({ ...(name ? { name } : {}), books_from: from } as never);
      copyUsers(site.books.db, input.users ?? []);
      if (input.owner) site.users.create({ name: input.owner.name, role: 'owner', password: input.owner.password });
    });
    const token = input.loginFor ? this.open(input.id).users.sessionFor(input.loginFor) : null;
    return { ...this.info(input.id)!, token };
  }

  /**
   * The company's line in the company list. Its details (GSTIN, city, counts) are only for someone logged in
   * to it: the list is open before login, and in the cloud anyone on the internet could ask for it.
   */
  /** Makes this object a new company holding a backup's books (moving books up from the PC, or a restore). */
  async initFromBackup(id: string, bytes: Uint8Array, key: string | undefined, name: string, o: { usersFrom: UserCopy[]; importer: string | null; maxUsers: number | null }): Promise<CompanyInfo & { token: string | null; addedLogin: boolean; made_at: string }> {
    if (this.exists()) throw new Error(`Company ${id} already exists.`);
    const snap = await unpackSnapshot(bytes, key);
    let addedLogin = false;
    try {
      this.ctx.storage.transactionSync(() => {
        const site = this.open(id);
        addedLogin = bringIn(site.books.db, snap, { name, usersFrom: o.usersFrom, importer: o.usersFrom.find((u) => u.name === o.importer) ?? null }).addedLogin;
        const active = (site.books.db.prepare(`SELECT COUNT(*) n FROM users WHERE active=1`).get() as { n: number }).n;
        if (o.maxUsers !== null && active > o.maxUsers) throw new BooksError(`The backup has ${active} logins, and the plan allows ${o.maxUsers}. Disable some in the backup first, or ask to raise the limit.`);
        setupBooks(site.books.db);
      });
    } catch (e) {
      // Nothing is left behind: the object is emptied so the number can be used again.
      this.site = null;
      await this.ctx.storage.deleteAll();
      throw e;
    }
    const token = o.importer ? this.open(id).users.sessionFor(o.importer) : null;
    return { ...this.info(id)!, token, addedLogin, made_at: snap.made_at };
  }

  info(id: string, token?: string | null): CompanyInfo | null {
    if (!this.exists()) return null;
    const { books, users } = this.open(id);
    const co = books.company();
    if (token === undefined || users.fromToken(token ?? undefined)) {
      const v = books.db.prepare(`SELECT COUNT(*) n, MAX(date) d FROM vouchers`).get() as { n: number; d: string | null };
      return { id, name: co.name, books_from: co.books_from, gstin: co.gstin, city: co.city, folder: '', vouchers: v.n, last_entry: v.d };
    }
    return { id, name: co.name, books_from: '', gstin: '', city: '', folder: '', vouchers: null, last_entry: null };
  }

  /** The whole books as a .swbk file: locked with the backup key when one is given. */
  async packed(id: string, key?: string): Promise<Uint8Array> {
    const { books } = this.open(id);
    return packSnapshot(takeSnapshot(books.db, { app: CLOUD_VERSION, company: { id, name: books.company().name } }), key);
  }

  /**
   * Backs these books up to every place set up (Google Drive, GitHub), checks each copy, prunes old ones, and
   * notes the result in the books. On Sundays (or when asked) the copy is also brought back whole in a scratch
   * object and its totals compared: a restore drill.
   */
  async backup(id: string, kind: 'nightly' | 'owner', drill = false): Promise<BackupRun> {
    if (!this.exists()) throw new Error(`Company ${id} does not exist.`);
    const at = new Date().toISOString();
    const { books } = this.open(id);
    let run: BackupRun;
    const key = this.env.BACKUP_KEY;
    const { places, problems } = backupPlaces(this.env);
    if (!key || (!places.length && !problems.length)) {
      run = { at, kind, ok: false, bytes: 0, places: [], error: 'Backups are not set up on this server yet (no backup key or no place to keep them).' };
    } else {
      try {
        const bytes = await this.packed(id, key);
        const results: PlaceResult[] = [...problems.map((p) => ({ place: p.split(':')[0], ok: false, error: p })), ...await sendEverywhere(places, id, todayIST(), bytes)];
        run = { at, kind, ok: results.length > 0 && results.every((r) => r.ok), bytes: bytes.length, places: results };
        if (drill) {
          // The copy is fetched again from where it is kept, as a real restore would.
          const sent = results.find((r) => r.ok && r.stored);
          const place = sent && places.find((p) => p.label === sent.place);
          run.drill = place && sent?.stored ? await this.drillFrom(id, place.label, await place.get(sent.stored), key)
            : { ok: false, error: 'No copy reached a backup place, so there was nothing to bring back.' };
          if (!run.drill.ok) run.ok = false;
        }
      } catch (e) {
        run = { at, kind, ok: false, bytes: 0, places: [], error: (e as Error).message };
      }
    }
    const firstError = run.error ?? run.places.find((p) => !p.ok)?.error ?? (run.drill && !run.drill.ok ? `Restore drill: ${run.drill.error}` : '');
    books.db.transaction(() => {
      run.places = run.places.map(({ stored: _s, ...rest }) => rest);
      books.db.prepare(`INSERT INTO backup_runs (at, kind, ok, bytes, detail) VALUES (?, ?, ?, ?, ?)`).run(at, kind, run.ok ? 1 : 0, run.bytes, JSON.stringify({ places: run.places, drill: run.drill, error: run.error }));
      books.db.prepare(`DELETE FROM backup_runs WHERE id NOT IN (SELECT id FROM backup_runs ORDER BY id DESC LIMIT 120)`).run();
      books.db.prepare(`UPDATE company SET backup_error=?${run.ok ? ', last_cloud_backup=?' : ''}`).run(...(run.ok ? [firstError, at] : [firstError]));
    })();
    return run;
  }

  /** Brings a backup back whole in the scratch object and compares its totals with these books now. */
  private async drillFrom(id: string, place: string, bytes: Uint8Array, key: string): Promise<DrillResult> {
    const want = fingerprint(this.open(id).books.db);
    try {
      const got = await drillOf(this.env, id).restoreDrill(bytes, key);
      const diff = Object.keys(want).filter((k) => want[k] !== got[k]);
      // A save between the backup and the drill would differ; the backup is taken just before, so this means a fault.
      return diff.length ? { ok: false, place, checked: got, error: `The copy from ${place} came back different (${diff.join(', ')}).` } : { ok: true, place, checked: got };
    } catch (e) {
      return { ok: false, place, error: (e as Error).message };
    }
  }

  /** Only on a scratch object: open a backup, bring it back whole, give its totals, and empty the object again. */
  async restoreDrill(bytes: Uint8Array, key: string): Promise<Record<string, number>> {
    if (this.exists() && !(await this.ctx.storage.get('drill'))) throw new Error('A restore drill only runs on a scratch object.');
    await this.ctx.storage.put('drill', true);
    try {
      const db = new DurableSqlDb(this.ctx.storage as unknown as DurableStorageLike);
      setupBooks(db);
      restoreSnapshot(db, await unpackSnapshot(bytes, key));
      setupBooks(db);
      return fingerprint(db);
    } finally {
      this.site = null;
      await this.ctx.storage.deleteAll();
    }
  }

  /** The nightly run, started by the Worker's timer for each company. Sundays include the restore drill. */
  async nightly(id: string): Promise<BackupRun> {
    const sunday = new Date(Date.now() + 5.5 * 3600_000).getUTCDay() === 0;
    return this.backup(id, 'nightly', sunday);
  }

  private build(): Hono {
    const env = this.env;
    const host: Host = {
      ip: (c) => c.req.header('cf-connecting-ip') ?? 'unknown',
      isLocal: () => false, // nobody is "the main PC" in the cloud: every company has an Owner's login from the start
      cookies: { secure: true },
      logError: (where, err) => console.error(`[${where}]`, (err as Error)?.stack ?? err),
      site: (c) => {
        const id = c.req.header('x-stockwell-company') ?? '';
        if (!this.exists()) return json(404, { error: 'That company was not found.', code: 'no-company' });
        return this.open(id);
      },
    };
    const r = new Router(host);
    bookRoutes(r, {
      version: CLOUD_VERSION, host: 'cloud', shareLinks: true, logError: host.logError,
      companyExtras: () => ({ default_backup_dir: '', backup_subfolder: '' }),
      metaExtras: async (site) => {
        const l = await this.licenceNow(site.id);
        return { licence: l ? { state: l.state, plan: l.plan, valid_until: l.valid_until } : null };
      },
      // The plan may limit how many people log in to a company.
      beforeUserCreate: async (site) => {
        const l = await this.licenceNow(site.id);
        if (l?.max_users == null) return;
        const n = (site.books.db.prepare(`SELECT COUNT(*) n FROM users WHERE active=1`).get() as { n: number }).n;
        if (n >= l.max_users) throw new BooksError(`The plan allows ${l.max_users} ${l.max_users === 1 ? 'user' : 'users'} in a company. Disable one, or ask to raise the limit.`);
      },
    });

    // A new company, made by an Owner of this one; this company's logins come along, as on the PC.
    r.post('/api/companies', async (req, reply) => {
      const b = (req.body ?? {}) as { name?: unknown; books_from?: unknown };
      const name = typeof b.name === 'string' ? b.name.trim().replace(/\s+/g, ' ') : '';
      if (name.length > 100) throw new BooksError('The company name is too long.');
      const from = b.books_from === undefined || b.books_from === '' ? undefined : String(b.books_from);
      const dir = directoryOf(env);
      let id: string;
      // The new company belongs to the same customer as this one, and counts against its plan.
      this.customer ??= await dir.customerOf(req.site.id);
      try { id = await dir.reserve(name, this.customer ?? undefined); } catch (e) { throw new BooksError((e as Error).message); }
      try {
        const users = req.site.books.db.prepare(`SELECT ${USER_COPY} FROM users`).all() as UserRow[];
        const made = await companyOf(env, id).init({ id, name, books_from: from, users, loginFor: req.user?.name });
        await dir.ready(id, made.name);
        // The same person is logged in to the new company too (its logins came from this one), so an import can fill it.
        if (made.token) reply.loginCookie(made.token, id);
        return { ...made, token: null };
      } catch (e) {
        await dir.release(id);
        throw new BooksError((e as Error).message);
      }
    });
    // Backups: the Owner can back up now (with a restore drill), see the last runs, and download the books.
    r.post('/api/backup', async (req) => {
      const run = await this.backup(req.site.id, 'owner', !!(req.body as { drill?: unknown } | null)?.drill);
      if (!run.ok) throw new BooksError(run.error ?? run.places.find((p) => !p.ok)?.error ?? (run.drill?.error ? `Restore drill: ${run.drill.error}` : 'The backup did not finish.'));
      return run;
    });
    r.get('/api/backup/status', async (req) => {
      const rows = req.site.books.db.prepare(`SELECT at, kind, ok, bytes, detail FROM backup_runs ORDER BY id DESC LIMIT 30`).all() as { at: string; kind: string; ok: number; bytes: number; detail: string }[];
      const { places, problems } = backupPlaces(env);
      return {
        set_up: !!env.BACKUP_KEY && places.length > 0,
        places: places.map((p) => p.label), problems,
        runs: rows.map((x) => ({ at: x.at, kind: x.kind, ok: !!x.ok, bytes: x.bytes, ...JSON.parse(x.detail || '{}') })),
      };
    });
    // A Stockwell backup (.swbk: from the office PC, or downloaded earlier) brought in as a new company.
    r.post('/api/companies/from-backup', async (req, reply) => {
      const b = (req.body ?? {}) as { data?: unknown; key?: unknown; name?: unknown };
      const bytes = fileFromBody(b.data);
      const key = typeof b.key === 'string' && b.key ? b.key : undefined;
      const peek = await unpackSnapshot(bytes, key); // a wrong key or a damaged file is caught before a number is taken
      const dir = directoryOf(env);
      this.customer ??= await dir.customerOf(req.site.id);
      const taken = (await dir.list(this.customer ?? undefined)).map((c) => c.name);
      const name = freeName(typeof b.name === 'string' && b.name.trim() ? b.name : peek.company?.name ?? '', taken, peek.made_at);
      let id: string;
      try { id = await dir.reserve(name, this.customer ?? undefined); } catch (e) { throw new BooksError((e as Error).message); }
      try {
        const usersFrom = req.site.books.db.prepare(`SELECT ${USER_COPY} FROM users`).all() as UserRow[];
        const lic = await this.licenceNow(req.site.id);
        const made = await companyOf(env, id).initFromBackup(id, bytes, key, name, { usersFrom, importer: req.user?.name ?? null, maxUsers: lic?.max_users ?? null });
        await dir.ready(id, made.name);
        if (made.token) reply.loginCookie(made.token, id);
        return { ...made, token: null };
      } catch (e) {
        await dir.release(id);
        throw new BooksError((e as Error).message);
      }
    }, { bodyLimit: 300 * 1024 * 1024 });
    // Keys for the office PC's hourly copy of every company of this customer (Owner only; shown once).
    const customerOf = async (id: string) => (this.customer ??= await directoryOf(env).customerOf(id)) ?? (() => { throw new BooksError('This company is not in the directory.'); })();
    r.get('/api/cloud-copy-keys', async (req) => directoryOf(env).copyKeys(await customerOf(req.site.id)));
    r.post('/api/cloud-copy-keys', async (req) => {
      try { return await directoryOf(env).addCopyKey(await customerOf(req.site.id), String((req.body as { label?: unknown } | null)?.label ?? '')); } catch (e) { throw new BooksError((e as Error).message); }
    });
    r.delete('/api/cloud-copy-keys/:id', async (req) => { await directoryOf(env).removeCopyKey(await customerOf(req.site.id), Number(req.params.id)); return { ok: true }; });
    // The usage meter for all of this customer's companies, against Cloudflare's free allowance.
    r.get('/api/usage', async (req) => {
      const list = await directoryOf(env).list(await customerOf(req.site.id));
      const companies = await Promise.all(list.map(async (c) => ({ name: c.name, ...((await companyOf(env, c.id).usage(c.id)) ?? { id: c.id, bytes: 0, today: 0, days: [] }) })));
      return {
        companies,
        bytes: companies.reduce((t, c) => t + c.bytes, 0),
        today: companies.reduce((t, c) => t + c.today, 0),
        free: { requestsPerDay: 100_000, bytes: 5 * 1024 ** 3 },
      };
    });
    for (const [method, path] of [['GET', '/api/tally/companies'], ['POST', '/api/tally/import'], ['GET', '/api/tally/jobs/:job'], ['POST', '/api/export/companies'], ['GET', '/api/backup/cloud-folders']] as const) {
      const fail = () => { throw new BooksError(PC_ONLY); };
      if (method === 'GET') r.get(path, fail); else r.post(path, fail);
    }

    const app = new Hono();
    r.mount(app);
    app.all('*', () => json(404, { error: 'Not found' }));
    return app;
  }

  async fetch(request: Request): Promise<Response> {
    this.app ??= this.build();
    // The licence: a paused account answers almost nothing; one whose plan has ended can be read but not changed.
    const path = new URL(request.url).pathname;
    const id = request.headers.get('x-stockwell-company') ?? '';
    if (this.exists() && !path.startsWith('/api/bill/')) {
      const l = await this.licenceNow(id);
      if (l?.state === 'paused' && !PAUSED_OK.has(path)) return json(403, { error: PAUSED, code: 'licence-paused' });
      if (l?.state === 'read-only' && !['GET', 'HEAD'].includes(request.method) && !READ_ONLY_OK.has(path)) return json(403, { error: ENDED, code: 'licence-ended' });
    }
    const res = await this.app.fetch(request);
    if (this.site) this.countRequest();
    // The company list shows each company's name: keep it in step when the Owner renames one.
    if (request.method === 'PUT' && new URL(request.url).pathname === '/api/company' && res.ok && this.site) {
      await directoryOf(this.env).rename(this.site.id, this.site.books.company().name);
    }
    return res;
  }
}
