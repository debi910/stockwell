// FINAL QA (books): shared helpers. A way to call Stockwell (PC server in this process, the Cloudflare driver in this
// process, or Stockwell Cloud on this computer through Wrangler), and small maths helpers.
// Nothing here touches a live site.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../../../../src/server/app';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from '../../../e2e/server';

export type Res = { status: number; body: any };
export interface Api {
  mode: 'pc' | 'durable' | 'cloud';
  req(method: string, url: string, body?: unknown): Promise<Res>;
  close(): Promise<void>;
  /** The raw database (PC and durable only), to read what no API shows. */
  db?: any;
}

/** Tools (beancount, fast-check) and outputs live outside the repo. */
export const TOOLS = '/tmp/tools/books';
export const OUT = path.join(TOOLS, 'out');
fs.mkdirSync(OUT, { recursive: true });

/** The PC server (or, with driver 'durable', the Cloudflare driver over SQLite) in this process. */
export async function inProcess(driver: 'pc' | 'durable', name: string): Promise<Api> {
  const prev = process.env.STOCKWELL_SQL_DRIVER;
  if (driver === 'durable') process.env.STOCKWELL_SQL_DRIVER = 'durable-emulator'; else delete process.env.STOCKWELL_SQL_DRIVER;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `books-${name}-`));
  const { app, books } = await buildApp({ dbPath: path.join(dir, 'books.db') });
  if (prev === undefined) delete process.env.STOCKWELL_SQL_DRIVER; else process.env.STOCKWELL_SQL_DRIVER = prev;
  return {
    mode: driver,
    db: books.db,
    async req(method, url, body) {
      // Let Node run native finalizers between requests, as a real server does between connections (without this,
      // better-sqlite3's statements pile up in a long synchronous run: see the report's note on memory).
      await new Promise((resolve) => setImmediate(resolve));
      const r = await app.inject({ method: method as never, url, payload: body as never });
      let b: any = null;
      try { b = r.body ? JSON.parse(r.body) : null; } catch { b = r.body; }
      return { status: r.statusCode, body: b };
    },
    async close() { await app.close?.(); },
  };
}

/** Stockwell Cloud on this computer (wrangler dev), logged in as the Owner. */
export async function cloud(name: string): Promise<Api> {
  const srv: TestServer = await startServer({ name, company: 'Mahanadi FMCG Distributors' });
  const r = await fetch(srv.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(CLOUD_OWNER) });
  const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  return {
    mode: 'cloud',
    async req(method, url, body) {
      const res = await fetch(srv.base + url, {
        method,
        headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), cookie, origin: srv.base },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      let b: any = null;
      try { b = text ? JSON.parse(text) : null; } catch { b = text; }
      return { status: res.status, body: b };
    },
    close: () => srv.close(),
  };
}

export async function open(name: string, driver?: 'pc' | 'durable'): Promise<Api> {
  if (onCloud && !driver) return cloud(name);
  return inProcess(driver ?? (process.env.STOCKWELL_SQL_DRIVER === 'durable-emulator' ? 'durable' : 'pc'), name);
}

export async function ok(api: Api, method: string, url: string, body?: unknown) {
  const r = await api.req(method, url, body);
  if (r.status !== 200) throw new Error(`${method} ${url} -> ${r.status} ${JSON.stringify(r.body)?.slice(0, 400)}\n${JSON.stringify(body)?.slice(0, 600)}`);
  return r.body;
}

/** Deterministic random numbers (mulberry32), so every run and every server gets the same year. */
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(xs: T[]): T => xs[Math.floor(next() * xs.length)],
    chance: (p: number) => next() < p,
  };
}

const CH = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** A GSTIN with a correct check digit, for a made-up PAN. */
export function gstin(state: string, pan: string, entity = '1'): string {
  const body = `${state}${pan}${entity}Z`;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const p = CH.indexOf(body[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return body + CH[(36 - (sum % 36)) % 36];
}

export const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
export const monthEnd = (m: string) => { const [y, mo] = m.split('-').map(Number); return `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`; };
export const rupees = (p: number) => (p / 100).toFixed(2);
/** Half-up to the paisa, as Stockwell rounds. */
export const roundHalfUp = (x: number) => Math.sign(x) * Math.round(Math.abs(x) + 1e-9);
