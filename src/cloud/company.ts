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
import { companyOf, directoryOf, type CloudEnv } from './env';
import type { Licence } from './directory';

export const CLOUD_VERSION = '0.5.0';

export interface CompanyInfo {
  id: string; name: string; books_from: string; gstin: string; city: string; folder: string; vouchers: number | null; last_entry: string | null;
}
type UserRow = { name: string; role: Role; salt: string; hash: string; active: number; totp_secret: string; totp_step: number; recovery: string };
const USER_COPY = 'name, role, salt, hash, active, totp_secret, totp_step, recovery';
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
      const ins = site.books.db.prepare(`INSERT INTO users (${USER_COPY}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const u of input.users ?? []) ins.run(u.name, u.role, u.salt, u.hash, u.active, u.totp_secret ?? '', u.totp_step ?? 0, u.recovery ?? '[]');
      if (input.owner) site.users.create({ name: input.owner.name, role: 'owner', password: input.owner.password });
    });
    const token = input.loginFor ? this.open(input.id).users.sessionFor(input.loginFor) : null;
    return { ...this.info(input.id)!, token };
  }

  /**
   * The company's line in the company list. Its details (GSTIN, city, counts) are only for someone logged in
   * to it: the list is open before login, and in the cloud anyone on the internet could ask for it.
   */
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
    for (const [method, path] of [['GET', '/api/tally/companies'], ['POST', '/api/tally/import'], ['GET', '/api/tally/jobs/:job'], ['POST', '/api/export/companies'], ['POST', '/api/backup'], ['GET', '/api/backup/cloud-folders']] as const) {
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
    // The company list shows each company's name: keep it in step when the Owner renames one.
    if (request.method === 'PUT' && new URL(request.url).pathname === '/api/company' && res.ok && this.site) {
      await directoryOf(this.env).rename(this.site.id, this.site.books.company().name);
    }
    return res;
  }
}
