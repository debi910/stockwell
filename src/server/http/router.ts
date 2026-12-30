// Stockwell's web routes, written once and served two ways: by the Windows app on the main PC (Node) and by
// Cloudflare (one Durable Object per company). Built on Hono, which runs in both. No Node-only imports here.
//
// Each route is registered through Router, which does for every request, in this order (as the old Fastify
// server did): host check, company, login and role rules, body, address checks, then the route itself.
import { AsyncLocalStorage } from 'node:async_hooks';
import { Hono, type Context } from 'hono';
import { Books, BooksError, currentUser, isoDate } from '../books';
import type { User, Users } from '../users';
import { managerBlocked, operatorBlocked, operatorBodyBlocked, OPEN_ROUTES } from './rules';

/** The company a request works in. */
export interface Site {
  id: string;
  books: Books;
  users: Users;
}

/** The company of the request being answered. */
export const siteContext = new AsyncLocalStorage<Site>();

export type CurrentUser = { id: number; name: string; role: 'owner' | 'manager' | 'operator' } | null;

/** What differs between the main PC and Cloudflare. */
export interface Host {
  /** The caller's address. */
  ip(c: Context): string;
  /** True only for the main PC itself (before the Owner's login exists, the books open only there). */
  isLocal(ip: string): boolean;
  /** A web page elsewhere must not reach Stockwell through a made-up name (DNS rebinding). */
  hostAllowed?(host: string | undefined): boolean;
  /** Whether this PC may use the books now (Stockwell Lite: two PCs at most). A message refuses it. */
  admit?(ip: string, route: string): string | null;
  /** Which company: a Site, or an answer to send instead (an unknown company). */
  site(c: Context, route: string): Site | Response;
  /** Runs a route with the company set for code that asks for "the current company". */
  inSite?<T>(site: Site, fn: () => T): T;
  logError(where: string, err: unknown): void;
  /** Cloudflare: the login lives in a secure cookie that page scripts cannot read. The PC uses a header. */
  cookies?: { secure: boolean };
}

export interface Req {
  method: string;
  url: string;
  /** The route pattern, e.g. /api/vouchers/:id */
  route: string;
  params: Record<string, string>;
  query: Record<string, string | undefined>;
  body: unknown;
  ip: string;
  /** The caller is the main PC itself. */
  isLocal: boolean;
  /** https://stockwell.example.com: for links back to this server. */
  origin: string;
  headers: Record<string, string | undefined>;
  site: Site;
  user: CurrentUser;
  /** The login token this request came with (header or cookie). */
  token: string | undefined;
}

export interface Reply {
  status(code: number): Reply;
  type(contentType: string): Reply;
  header(name: string, value: string): Reply;
  /** Logins travel in a cookie here (Cloudflare), not in a header (PC). */
  readonly usesCookies: boolean;
  /** Sets the login cookie (Cloudflare only; ignored on the PC). Empty value clears it. Another company's when named. */
  loginCookie(token: string, companyId?: string): Reply;
}

export type Handler = (req: Req, reply: Reply) => unknown;
interface RouteOpts { bodyLimit?: number }
type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
interface RouteDef { method: Method; path: string; handler: Handler; opts: RouteOpts }

const DEFAULT_BODY_LIMIT = 1024 * 1024;
const SESSION_COOKIE = 'stockwell_login';
/** One login cookie per company, as each company keeps its own logins. */
export const cookieName = (companyId: string) => `${SESSION_COOKIE}_${companyId.replace(/[^A-Za-z0-9_-]/g, '')}`;

class HttpError extends Error {
  constructor(public statusCode: number, message: string) { super(message); }
}

/** The answer for an error, the same on the PC and on Cloudflare. */
export function errorAnswer(err: unknown, where: string, logError: Host['logError']): { status: number; body: Record<string, unknown> } {
  const e = err as Error & { statusCode?: number; code?: string };
  if (err instanceof BooksError) return { status: err.status || 400, body: { error: err.message, ...(err.code ? { code: err.code } : {}) } };
  if (e?.code === 'SQLITE_CONSTRAINT_UNIQUE') return { status: 400, body: { error: 'That name is already used.' } };
  if (e?.code === 'SQLITE_CONSTRAINT_FOREIGNKEY') return { status: 400, body: { error: 'This is used in other entries, so it cannot be removed or changed this way.' } };
  if (e?.code === 'SQLITE_BUSY' || e?.code === 'SQLITE_LOCKED') return { status: 503, body: { error: 'The books are busy with another save. Please press Ctrl+A again.' } };
  if (e?.code === 'SQLITE_FULL') { logError('disk', err); return { status: 507, body: { error: 'The disk on the main PC is full. Nothing was saved. Free some space and try again.' } }; }
  if (err instanceof HttpError) return { status: e.statusCode!, body: { error: e.message } };
  // A field of the wrong kind (a number where text belongs, a list that is not a list) is the sender's mistake, not a crash.
  if (err instanceof TypeError || err instanceof RangeError || /datatype mismatch|parameter values|bind|SQLite3 can only bind/i.test(e?.message ?? '')) {
    logError(`bad input ${where}`, err);
    return { status: 400, body: { error: 'Some details were not in the right form (text, number or date). Check the entry and try again.' } };
  }
  logError(`server ${where}`, err);
  return { status: 500, body: { error: `Something went wrong and nothing was saved. (${e?.message || 'unknown error'})` } };
}

/** The address's query as Fastify gave it: a repeated name becomes a list. */
function queryOf(url: URL): Record<string, string | undefined> {
  const q: Record<string, unknown> = {};
  for (const [k, v] of url.searchParams) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const had = q[k];
    q[k] = had === undefined ? v : Array.isArray(had) ? [...had, v] : [had, v];
  }
  return q as Record<string, string | undefined>;
}

function cookieOf(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

/** Dates and months in report links must be real ones: a typo gives a clear message, never a crash or a blank report. */
function checkAddress(query: Record<string, unknown>, params: Record<string, string>) {
  for (const k of ['asOf', 'from', 'to', 'date']) if (query[k] !== undefined && query[k] !== '') isoDate(query[k], `The ${k === 'asOf' ? 'as-on' : k} date`);
  for (const k of ['period', 'toPeriod']) {
    if (query[k] !== undefined && query[k] !== '' && !/^\d{4}-(0[1-9]|1[0-2])$/.test(String(query[k]))) throw new BooksError(`The ${k === 'period' ? 'month' : 'last month'} must look like 2026-10.`);
  }
  for (const [k, v] of Object.entries(params)) if (/id$/i.test(k) && !/^\d+$/.test(String(v))) throw new BooksError('That entry was not found.');
  for (const k of ['ledgerId', 'partyId', 'itemId', 'stockGroupId']) if (query[k] !== undefined && query[k] !== '' && !/^\d+$/.test(String(query[k]))) throw new BooksError('That entry was not found.');
}

async function readBody(c: Context, limit: number): Promise<unknown> {
  const len = Number(c.req.header('content-length') ?? '');
  if (Number.isFinite(len) && len > limit) throw new HttpError(413, 'Request body is too large');
  const type = (c.req.header('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (c.req.method === 'GET' || c.req.method === 'HEAD') return undefined;
  const text = await c.req.text();
  if (new TextEncoder().encode(text).length > limit) throw new HttpError(413, 'Request body is too large');
  if (!type) return text === '' ? undefined : text;
  if (type === 'application/json' || type.endsWith('+json')) {
    if (text === '') throw new HttpError(400, 'The request was not understood. Please try again.');
    try { return JSON.parse(text); } catch { throw new HttpError(400, 'The request was not understood. Please try again.'); }
  }
  if (type === 'text/plain') return text;
  throw new HttpError(415, 'Unsupported Media Type');
}

/** Basic browser protections for every page and answer. */
export function securityHeaders(h: Headers) {
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('X-Frame-Options', 'DENY');
  h.set('Referrer-Policy', 'no-referrer');
  // The books' figures must never sit in a shared or browser cache.
  if (!h.has('Cache-Control')) h.set('Cache-Control', 'no-store');
}

export class Router {
  private defs: RouteDef[] = [];
  constructor(private host: Host) {}

  get(path: string, handler: Handler, opts: RouteOpts = {}) { this.defs.push({ method: 'GET', path, handler, opts }); }
  post(path: string, handler: Handler, opts: RouteOpts = {}) { this.defs.push({ method: 'POST', path, handler, opts }); }
  put(path: string, handler: Handler, opts: RouteOpts = {}) { this.defs.push({ method: 'PUT', path, handler, opts }); }
  delete(path: string, handler: Handler, opts: RouteOpts = {}) { this.defs.push({ method: 'DELETE', path, handler, opts }); }

  /** Adds every route to the app. A fixed name (/api/vouchers/next-number) always wins over a slot (/api/vouchers/:id). */
  mount(app: Hono) {
    const rank = (p: string) => p.split('/').map((s) => (s.startsWith(':') ? '1' : '0')).join('');
    const sorted = [...this.defs].sort((a, b) => rank(a.path).localeCompare(rank(b.path)));
    const seen = new Set<string>();
    for (const d of sorted) {
      const key = `${d.method} ${d.path}`;
      if (seen.has(key)) throw new Error(`Route ${key} is defined twice.`);
      seen.add(key);
      app.on(d.method, d.path, (c) => this.run(c, d));
    }
  }

  private async run(c: Context, d: RouteDef): Promise<Response> {
    const url = new URL(c.req.url);
    const where = `${c.req.method} ${url.pathname}`;
    const json = (status: number, body: unknown, headers?: Headers) => {
      const h = headers ?? new Headers();
      h.set('content-type', 'application/json; charset=utf-8');
      securityHeaders(h);
      return new Response(JSON.stringify(body), { status, headers: h });
    };
    const out = new Headers();
    try {
      const host = this.host;
      if (host.hostAllowed && !host.hostAllowed(c.req.header('host'))) return json(421, { error: 'Open Stockwell using the main PC\'s address.' });
      const ip = host.ip(c);
      const refused = host.admit?.(ip, d.path);
      if (refused) return json(403, { error: refused, code: 'pc-limit' });
      const site = host.site(c, d.path);
      if (site instanceof Response) return site;
      const headers: Record<string, string | undefined> = {};
      c.req.raw.headers.forEach((v, k) => { headers[k] = v; });
      const query = queryOf(url);
      const params = c.req.param() as Record<string, string>;
      const cookieToken = host.cookies ? cookieOf(headers.cookie, cookieName(site.id)) : undefined;
      const headerToken = host.cookies ? undefined : (typeof headers['x-stockwell-token'] === 'string' && headers['x-stockwell-token'] ? headers['x-stockwell-token'] : undefined);
      const token = cookieToken ?? headerToken;

      // ----- who is asking -----
      let user: CurrentUser = null;
      const open = OPEN_ROUTES.includes(d.path);
      if (!open) {
        if (!site.users.enabled()) {
          // Before the Owner's login exists, the books open only on the main PC itself, never over the network.
          if (!host.isLocal(ip)) return json(403, { error: "Set up the Owner's login on the main PC first (Settings > Users). Until then the books open only on the main PC." });
        } else {
          let u: User | null = site.users.fromToken(token);
          // A printed bill opens in its own window, so it carries a one-use pass instead of the login token.
          if (!u && c.req.method === 'GET' && d.path === '/api/vouchers/:id/print') u = site.users.useTicket(typeof query.ticket === 'string' ? query.ticket : undefined);
          if (!u) return json(401, { error: 'Please log in.' });
          user = { id: u.id, name: u.name, role: u.role };
          // A cookie goes with every request a browser makes, so a change must come from Stockwell's own page.
          if (cookieToken && c.req.method !== 'GET') {
            const origin = headers.origin;
            if (origin && origin !== url.origin) return json(403, { error: 'This request did not come from Stockwell\'s own page.' });
          }
          if (user.role === 'operator') {
            const why = operatorBlocked(c.req.method, d.path, params, site.books);
            if (why) return json(403, { error: why });
          }
          if (user.role === 'manager') {
            const why = managerBlocked(c.req.method, d.path, params, site.books, user.id);
            if (why) return json(403, { error: why });
          }
        }
      }
      const body = await readBody(c, d.opts.bodyLimit ?? DEFAULT_BODY_LIMIT);
      checkAddress(query, params);
      if (user?.role === 'manager' && (d.path === '/api/users' || d.path === '/api/users/:id') && c.req.method !== 'GET') {
        // A Manager looks after Billing operators' logins only: never makes or promotes an Owner or a Manager.
        const r = (body as { role?: unknown } | null)?.role;
        if (r !== undefined && r !== 'operator') return json(403, { error: 'Only an Owner can make an Owner or a Manager.' });
      }
      if (user?.role === 'operator') {
        const why = operatorBodyBlocked(c.req.method, d.path, body, params, site?.books);
        if (why) return json(403, { error: why });
      }

      // ----- the route -----
      let status = 200;
      let type: string | null = null;
      const reply: Reply = {
        status(code) { status = code; return reply; },
        type(t) { type = t; return reply; },
        header(k, v) { out.set(k, v); return reply; },
        usesCookies: !!host.cookies,
        loginCookie(t, companyId = site.id) {
          if (!host.cookies) return reply;
          const attrs = ['Path=/', 'HttpOnly', 'SameSite=Strict', ...(host.cookies.secure ? ['Secure'] : [])];
          const name = cookieName(companyId);
          out.append('set-cookie', t ? `${name}=${t}; ${attrs.join('; ')}` : `${name}=; ${attrs.join('; ')}; Max-Age=0`);
          return reply;
        },
      };
      const req: Req = { method: c.req.method, url: url.pathname + url.search, route: d.path, params, query, body, ip, isLocal: host.isLocal(ip), origin: url.origin, headers, site, user, token };
      const call = () => siteContext.run(site, () => currentUser.run(user, () => d.handler(req, reply)));
      const value = await (host.inSite ? host.inSite(site, call) : call());

      securityHeaders(out);
      if (value instanceof Response) return value;
      if (value === undefined) return new Response(null, { status, headers: out });
      if (value instanceof Uint8Array) {
        out.set('content-type', type ?? 'application/octet-stream');
        return new Response(value as BodyInit, { status, headers: out });
      }
      if (typeof value === 'string') {
        out.set('content-type', type ?? 'text/plain; charset=utf-8');
        return new Response(value, { status, headers: out });
      }
      out.set('content-type', type ?? 'application/json; charset=utf-8');
      return new Response(JSON.stringify(value), { status, headers: out });
    } catch (err) {
      const a = errorAnswer(err, where, this.host.logError);
      return json(a.status, a.body);
    }
  }
}
