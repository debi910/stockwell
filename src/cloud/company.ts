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

export const CLOUD_VERSION = '0.5.0';

export interface CompanyInfo {
  id: string; name: string; books_from: string; gstin: string; city: string; folder: string; vouchers: number; last_entry: string | null;
}
type UserRow = { name: string; role: Role; salt: string; hash: string; active: number };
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

export class CompanyBooks extends DurableObject<CloudEnv> {
  private site: Site | null = null;
  private app: Hono | null = null;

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
      const ins = site.books.db.prepare(`INSERT INTO users (name, role, salt, hash, active) VALUES (?, ?, ?, ?, ?)`);
      for (const u of input.users ?? []) ins.run(u.name, u.role, u.salt, u.hash, u.active);
      if (input.owner) site.users.create({ name: input.owner.name, role: 'owner', password: input.owner.password });
    });
    const token = input.loginFor ? this.open(input.id).users.sessionFor(input.loginFor) : null;
    return { ...this.info(input.id)!, token };
  }

  info(id: string): CompanyInfo | null {
    if (!this.exists()) return null;
    const { books } = this.open(id);
    const co = books.company();
    const v = books.db.prepare(`SELECT COUNT(*) n, MAX(date) d FROM vouchers`).get() as { n: number; d: string | null };
    return { id, name: co.name, books_from: co.books_from, gstin: co.gstin, city: co.city, folder: '', vouchers: v.n, last_entry: v.d };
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
    bookRoutes(r, { version: CLOUD_VERSION, host: 'cloud', shareLinks: true, logError: host.logError, companyExtras: () => ({ default_backup_dir: '', backup_subfolder: '' }) });

    // A new company, made by an Owner of this one; this company's logins come along, as on the PC.
    r.post('/api/companies', async (req, reply) => {
      const b = (req.body ?? {}) as { name?: unknown; books_from?: unknown };
      const name = typeof b.name === 'string' ? b.name.trim().replace(/\s+/g, ' ') : '';
      if (name.length > 100) throw new BooksError('The company name is too long.');
      const from = b.books_from === undefined || b.books_from === '' ? undefined : String(b.books_from);
      const dir = directoryOf(env);
      let id: string;
      try { id = await dir.reserve(name); } catch (e) { throw new BooksError((e as Error).message); }
      try {
        const users = req.site.books.db.prepare(`SELECT name, role, salt, hash, active FROM users`).all() as UserRow[];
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
    const res = await this.app.fetch(request);
    // The company list shows each company's name: keep it in step when the Owner renames one.
    if (request.method === 'PUT' && new URL(request.url).pathname === '/api/company' && res.ok && this.site) {
      await directoryOf(this.env).rename(this.site.id, this.site.books.company().name);
    }
    return res;
  }
}
