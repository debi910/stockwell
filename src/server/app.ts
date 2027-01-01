// The Stockwell server on the main PC (the Windows app). The routes themselves are shared with Stockwell Cloud
// (src/server/http); this file adds what only the PC has: company folders, backups to folders and pen drives,
// exports to folders, TallyPrime on port 9000, and the screens served from disk.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { Hono, type Context } from 'hono';
import { CompanyStore, companyContext, perCompany, type Company } from './companies';
import { rawDatabase } from './db';
import { fileFromBody, unpackSnapshot } from './snapshot';
import { CloudCopy } from './cloudCopy';
import { OfflineSync, Outbox, offlineGate } from './offline';
import { Books, BooksError } from './books';
import { fetchTallyCompanies } from './tally';
import { importJob, startTallyImport } from './tallyImport';
import { exportCompanyFolder } from './tallyFolder';
import type { Users } from './users';
import { Router, securityHeaders, type Host } from './http/router';
import { bookRoutes } from './http/bookRoutes';
import { askLite } from './askLite';
import { todayISO } from '../core/dates';

export const VERSION = '0.5.1';

export interface AppOptions {
  /** One books file (tests, or a single company). */
  dbPath?: string;
  /** The folder holding Companies\<id>\stockwell.db: several companies, like TallyPrime. */
  dataDir?: string;
  uiDir?: string;
  logger?: boolean;
  /** File where unexpected errors are written, so a problem can be traced later. */
  errorLog?: string;
  /** Where backups go when no folder is chosen in Company settings (Documents\\Stockwell\\Backups on Windows). */
  defaultBackupDir?: string;
  /** Where company exports go when no folder is chosen (Documents\\Stockwell\\Exports). */
  exportDir?: string;
  /** Start the hourly copy from Stockwell Cloud when it is switched on (the desktop app; off in tests). */
  cloudCopyTimer?: boolean;
  /** The Windows app linked to Stockwell Cloud: these books are its copy, for working without internet (offline.ts). */
  offline?: boolean;
  /** Stockwell Lite: the Windows app on its own. The books stay on the main PC, one more PC may connect, there is no
   *  Stockwell Cloud, and Ask Stockwell is the basic helper that works on the PC (askLite.ts). */
  edition?: 'full' | 'lite';
}

/** How many PCs Stockwell Lite works on: the main PC and one more. */
export const LITE_PCS = 2;
/** A PC that has not asked for 2 minutes has closed Stockwell (open screens ask every few seconds). */
export const PC_IDLE_MS = 2 * 60_000;

/**
 * Stockwell Lite's limit on PCs. The main PC itself always works; of the other PCs on the office network, only as
 * many as the limit allows at a time. A PC that closed Stockwell frees its place after PC_IDLE_MS. The setup page's
 * check (/api/meta) is always answered, so a third PC finds the main PC and is then told plainly why it cannot open.
 */
export function pcLimit(max: number, idleMs = PC_IDLE_MS, now = () => Date.now()) {
  const seen = new Map<string, number>();
  return (ip: string, route: string): string | null => {
    if (isLoopback(ip) || route === '/api/meta') return null;
    const t = now();
    for (const [k, at] of seen) if (t - at > idleMs) seen.delete(k);
    if (seen.has(ip) || seen.size < max - 1) { seen.set(ip, t); return null; }
    return `Stockwell Lite works on ${max} PCs: the main PC and one more. Another PC (${[...seen.keys()].map((x) => x.replace(/^::ffff:/, '')).join(', ')}) is using it now. `
      + 'Close Stockwell Lite on that PC, wait two minutes and try again. For more PCs, move up to Stockwell.';
  };
}

/** Appends one line to the error log; never throws (a full disk must not crash the server). */
export function logError(file: string | undefined, where: string, err: unknown) {
  const e = err as Error;
  const line = `${new Date().toISOString()} [${where}] ${e?.message ?? String(err)}\n${e?.stack ?? ''}\n`;
  if (!file) { console.error(line); return; }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file) && fs.statSync(file).size > 5 * 1024 * 1024) fs.renameSync(file, `${file}.old`);
    fs.appendFileSync(file, line);
  } catch { console.error(line); }
}

type Q = Record<string, string | undefined>;

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
export const isLoopback = (ip: string | undefined) => !!ip && LOOPBACK.has(ip);

/** A web page on another site could try to reach Stockwell through a made-up name pointing at this PC
 *  (DNS rebinding). Only accept names that are plainly this PC: an IP address, localhost, or the PC's own name. */
function hostAllowed(host: string | undefined): boolean {
  if (!host) return true; // old HTTP/1.0 clients; the token still protects everything
  const name = host.replace(/^\[(.*)\](:\d+)?$/, '$1').replace(/:\d+$/, '').toLowerCase();
  if (name === 'localhost' || /^\d{1,3}(\.\d{1,3}){3}$/.test(name) || name.includes(':')) return true;
  const me = os.hostname().toLowerCase();
  return name === me || name === `${me}.local` || name === `${me}.lan`;
}

/** What the Node server hands each request: the connection, for the caller's address. */
type NodeBindings = { incoming?: { socket?: { remoteAddress?: string } } };

export interface InjectOptions { method?: string; url: string; payload?: unknown; headers?: Record<string, string>; remoteAddress?: string }
export interface InjectResult { statusCode: number; body: string; /** The bytes as sent (a file download). */ rawPayload: Buffer; headers: Record<string, string>; json(): any }

/** The PC server: answers on the office network, or in-process for tests and the desktop app's own checks. */
export class PcServer {
  private http: http.Server | null = null;
  /** The listening server (after listen). */
  get server(): http.Server {
    if (!this.http) throw new Error('The server is not listening.');
    return this.http;
  }
  constructor(private hono: Hono<{ Bindings: NodeBindings }>, private onClose: () => void) {}

  /** A request without the network, as Fastify's inject did (the caller is this PC unless remoteAddress says otherwise). */
  async inject(o: InjectOptions): Promise<InjectResult> {
    const headers = new Headers(o.headers ?? {});
    let body: string | undefined;
    if (o.payload !== undefined && o.payload !== null) {
      if (typeof o.payload === 'string') body = o.payload;
      else { body = JSON.stringify(o.payload); if (!headers.has('content-type')) headers.set('content-type', 'application/json'); }
      headers.set('content-length', String(Buffer.byteLength(body)));
    }
    if (!headers.has('host')) headers.set('host', 'localhost:80');
    const method = (o.method ?? 'GET').toUpperCase();
    const res = await this.hono.fetch(new Request(new URL(o.url, 'http://localhost'), { method, headers, body: method === 'GET' || method === 'HEAD' ? undefined : body }),
      { incoming: { socket: { remoteAddress: o.remoteAddress ?? '127.0.0.1' } } });
    const raw = Buffer.from(await res.arrayBuffer());
    const text = raw.toString('utf8');
    const h: Record<string, string> = {};
    res.headers.forEach((v, k) => { h[k] = v; });
    return { statusCode: res.status, body: text, rawPayload: raw, headers: h, json: () => JSON.parse(text) };
  }

  listen(o: { port: number; host: string }): Promise<string> {
    return new Promise((resolve, reject) => {
      const s = serve({ fetch: this.hono.fetch, port: o.port, hostname: o.host }) as http.Server;
      this.http = s;
      const failed = (e: Error) => { this.http = null; reject(e); };
      s.once('error', failed);
      s.once('listening', () => { s.off('error', failed); const a = s.address() as AddressInfo; resolve(`http://${a.address}:${a.port}`); });
    });
  }

  async close() {
    const s = this.http;
    this.http = null;
    if (s) await new Promise<void>((resolve) => { s.close(() => resolve()); s.closeAllConnections?.(); });
    this.onClose();
  }
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2',
  '.woff': 'font/woff', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json',
};

/** The screens from disk; any other address gets index.html (the screens pick the page). */
function staticFile(uiDir: string, pathname: string): Response {
  let rel: string;
  try { rel = decodeURIComponent(pathname); } catch { rel = '/'; }
  const root = path.resolve(uiDir);
  let file = path.resolve(root, `.${rel}`);
  if (!file.startsWith(root + path.sep) && file !== root) file = path.join(root, 'index.html');
  let stat: fs.Stats | null = null;
  try { stat = fs.statSync(file); } catch { stat = null; }
  if (!stat || stat.isDirectory()) file = path.join(root, 'index.html');
  const h = new Headers({ 'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream' });
  securityHeaders(h);
  return new Response(fs.readFileSync(file), { status: 200, headers: h });
}

export async function buildApp(opts: AppOptions): Promise<{ app: PcServer; books: Books; users: Users; store: CompanyStore; cloudCopy: CloudCopy | null; sync: OfflineSync | null }> {
  const store = new CompanyStore({ dataDir: opts.dataDir, dbPath: opts.dbPath });
  // Every route works on the company the request names; outside a request (or with no name) it is the default company.
  const current = (): Company => companyContext.getStore() ?? store.get(store.defaultId());
  const books = perCompany(() => current().books);
  const users = perCompany(() => current().users);
  const ipOf = (c: Context) => (c.env as NodeBindings | undefined)?.incoming?.socket?.remoteAddress ?? '127.0.0.1';

  const lite = opts.edition === 'lite';
  const host: Host = {
    ip: ipOf,
    isLocal: isLoopback,
    hostAllowed,
    ...(lite ? { admit: pcLimit(LITE_PCS) } : {}),
    logError: (where, err) => logError(opts.errorLog, where, err),
    inSite: (site, fn) => companyContext.run(site as Company, fn),
    // Which company: the header from the screens, or ?company= on a link opened in its own window (a printed bill).
    site(c, route) {
      const h = c.req.header('x-stockwell-company');
      const q = c.req.query('company');
      const id = h ? h : q ? q : store.defaultId();
      try { return store.get(id); } catch (e) {
        if (route === '/api/companies/list' || route === '/api/meta') return store.get(store.defaultId());
        const res = new Response(JSON.stringify({ error: (e as Error).message, code: 'no-company' }), { status: 404, headers: { 'content-type': 'application/json; charset=utf-8' } });
        securityHeaders(res.headers);
        return res;
      }
    },
  };

  const r = new Router(host);
  bookRoutes(r, {
    version: VERSION,
    host: 'pc',
    logError: host.logError,
    tallyFromUrl: true,
    ...(lite ? { metaExtras: () => ({ edition: 'lite', max_pcs: LITE_PCS }) } : {}),
    companyExtras: (site) => ({ default_backup_dir: opts.defaultBackupDir ?? '', backup_subfolder: store.multi ? backupFolderName(site as Company) : '' }),
  });

  // ----- companies (each in its own folder) -----
  // The list is shown before logging in, as TallyPrime shows its company list first.
  r.get('/api/companies/list', async (req) => ({
    multi: store.multi,
    current: req.site.id,
    companies: store.list().map((c) => ({ ...c, folder: isLoopback(req.ip) ? c.folder : '' })),
  }));
  r.post('/api/companies', async (req) => {
    const c = store.create((req.body ?? {}) as Record<string, unknown>, current().books);
    // The same person is logged in to the new company too (its logins came from this one), so an import can fill it.
    const token = req.user ? c.users.sessionFor(req.user.name) : null;
    return { ...store.list().find((x) => x.id === c.id), token };
  });

  // A Stockwell backup (.swbk, from the cloud or another PC) brought in as a new company.
  r.post('/api/companies/from-backup', async (req) => {
    const b = (req.body ?? {}) as { data?: unknown; key?: unknown; name?: unknown };
    const snap = await unpackSnapshot(fileFromBody(b.data), typeof b.key === 'string' && b.key ? b.key : undefined);
    const made = store.createFromBackup(snap, { name: typeof b.name === 'string' ? b.name : undefined, from: current().books, importer: req.user?.name ?? null });
    const token = req.user ? made.company.users.sessionFor(req.user.name) : null;
    return { ...store.list().find((x) => x.id === made.company.id), token, addedLogin: made.addedLogin, made_at: snap.made_at };
  }, { bodyLimit: 300 * 1024 * 1024 });

  // ----- the hourly copy of Stockwell Cloud on this PC (the main PC with a data folder only) -----
  let sync: OfflineSync | null = null;
  const outbox = opts.offline && opts.dataDir ? new Outbox(path.join(opts.dataDir, 'offline-outbox.json')) : null;
  const cloudCopy = opts.dataDir && !lite ? new CloudCopy(opts.dataDir, fetch, outbox ? {
    onCopy: (id, snap) => { sync?.install(id, snap); },
    onList: (ids) => sync?.keepOnly(ids),
    fileEveryMs: 55 * 60_000,
    // A copy reads the whole company in the cloud: at most hourly, and only when something changed there.
    fetchEveryMs: 55 * 60_000,
  } : {}) : null;
  if (outbox && cloudCopy) sync = new OfflineSync({ store, outbox, copy: cloudCopy, log: host.logError });
  if (sync) {
    const s = sync;
    r.get('/api/offline/status', async () => s.status());
    r.post('/api/offline/sync', async () => { await s.sync(); return s.status(); });
  }
  const needCopy = () => cloudCopy ?? (() => {
    throw new BooksError(lite ? 'Stockwell Lite keeps the books on the main PC only; it does not use Stockwell Cloud.' : 'Copies from Stockwell Cloud are kept by the desktop app on the main PC.');
  })();
  r.get('/api/cloud-copy', async () => needCopy().view());
  r.put('/api/cloud-copy', async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (typeof b.dir === 'string' && b.dir.trim() && !isLoopback(req.ip)) throw new BooksError('The folder can be chosen only on the main PC.');
    return needCopy().set({ on: b.on !== false, url: String(b.url ?? ''), key: typeof b.key === 'string' ? b.key : '', keepKey: true, dir: typeof b.dir === 'string' ? b.dir : '' });
  });
  r.post('/api/cloud-copy/now', async () => needCopy().run(true));
  r.post('/api/cloud-copy/link', async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    return needCopy().link({ url: b.url, code: b.code, label: b.label ?? os.hostname() });
  });
  if (cloudCopy && opts.cloudCopyTimer && !sync) cloudCopy.schedule();

  // ----- Ask Stockwell, basic (Stockwell Lite): worked out on this PC, no AI and no internet -----
  if (lite) {
    r.post('/api/ask', async (req) => {
      const b = (req.body ?? {}) as { question?: unknown; earlier?: unknown };
      const question = typeof b.question === 'string' ? b.question.trim().slice(0, 500) : '';
      const earlier = Array.isArray(b.earlier) ? b.earlier.filter((x): x is string => typeof x === 'string').slice(-3) : [];
      if (!question) throw new BooksError('Type a question.');
      // Each read goes through these same routes with the asker's own login, so their role's rules apply.
      const pass = ['x-stockwell-token', 'x-stockwell-company'];
      const get = async (p: string) => {
        const headers: Record<string, string> = {};
        for (const k of pass) { const v = req.headers[k]; if (v) headers[k] = v; }
        const res = await pc.inject({ url: p, headers, remoteAddress: req.ip });
        let body: unknown = null;
        try { body = res.body ? JSON.parse(res.body) : null; } catch { body = { error: res.body.slice(0, 200) }; }
        return { status: res.statusCode, body };
      };
      const role = (req.user?.role ?? 'owner') as 'owner' | 'manager' | 'operator';
      return askLite(question, earlier, { get, role, today: todayISO(), company: req.site.books.company().name });
    });
  }

  // ----- TallyPrime, export folders and backups: the PC only -----
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 100) : undefined);
  // Straight from TallyPrime: the companies open there, then a whole company (masters and every voucher) as a job.
  r.get('/api/tally/companies', async (req) => fetchTallyCompanies(text((req.query as Q).url) || 'http://localhost:9000'));
  r.post('/api/tally/import', async (req) => {
    const b = (req.body ?? {}) as { url?: unknown; companies?: unknown; into?: unknown };
    const into = b.into === 'current' ? 'current' : 'new';
    return startTallyImport(store, { url: text(b.url) || 'http://localhost:9000', companies: b.companies as string[], into, current: current() });
  });
  r.get('/api/tally/jobs/:job', async (req) => importJob(Number((req.params as Q).job)) ?? (() => { throw new BooksError('That import was not found.'); })());
  // Each company's data as Tally XML, in a folder of its own: <folder>\<Company (100000)>\Masters.xml and DayBook.xml.
  r.post('/api/export/companies', async (req) => {
    const b = (req.body ?? {}) as { all?: unknown; dir?: unknown };
    const chosen = text(b.dir);
    if (chosen && !isLoopback(req.ip)) throw new BooksError('A folder can be chosen only on the main PC. From this PC the export goes to the main PC\'s Documents\\Stockwell\\Exports.');
    const dir = chosen || opts.exportDir || (opts.defaultBackupDir ? path.join(path.dirname(opts.defaultBackupDir), 'Exports') : '');
    if (!dir) throw new BooksError('Choose a folder for the export.');
    if (chosen && !path.isAbsolute(chosen)) throw new BooksError('Choose the export folder with the Browse button.');
    const which = b.all === true ? store.all() : [current()];
    const done: { id: string; name: string; folder: string; vouchers: number }[] = [];
    for (const c of which) {
      try { done.push({ id: c.id, name: c.books.company().name, ...exportCompanyFolder(c.books, c.id, dir) }); } catch (e) {
        throw new BooksError(`Could not write the export to ${dir}: ${(e as Error).message}`);
      }
    }
    return { dir, companies: done };
  });
  r.post('/api/backup', async () => {
    if (!books.company().backup_dir && !opts.defaultBackupDir) throw new BooksError('Choose a backup folder in Company settings first.');
    const res = await backupAll(books, opts.defaultBackupDir ?? '', store.multi ? backupFolderName(current()) : '');
    if (!res.local && !res.cloud) throw new BooksError(res.errors.join(' '));
    return res;
  });
  // Folders on this (main) PC that a cloud drive keeps in step with the internet, e.g. Google Drive for desktop.
  r.get('/api/backup/cloud-folders', async () => cloudFolders());

  const inner = new Hono<{ Bindings: NodeBindings }>();
  r.mount(inner as unknown as Hono);
  inner.all('*', (c) => {
    const p = new URL(c.req.url).pathname;
    if (p.startsWith('/api/') || p === '/api' || !opts.uiDir || !fs.existsSync(opts.uiDir) || !['GET', 'HEAD'].includes(c.req.method)) {
      const h = new Headers({ 'content-type': 'application/json; charset=utf-8' });
      securityHeaders(h);
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: h });
    }
    if (!hostAllowed(c.req.header('host'))) return new Response(JSON.stringify({ error: 'Open Stockwell using the main PC\'s address.' }), { status: 421, headers: { 'content-type': 'application/json' } });
    return staticFile(opts.uiDir, p);
  });

  // Without internet (the Windows app linked to the cloud): only new entries are let through, and each is noted.
  let app = inner;
  if (sync && outbox) {
    const gate = offlineGate((req, env) => inner.fetch(req, env as NodeBindings), { store, outbox });
    app = new Hono<{ Bindings: NodeBindings }>();
    app.all('*', (c) => gate(c.req.raw, c.env));
  }
  const pc = new PcServer(app, () => { cloudCopy?.stop(); sync?.stop(); store.closeAll(); });
  return { app: pc, books, users, store, cloudCopy, sync };
}

/** Folders a cloud drive app keeps in step with the internet on this PC (Google Drive first: it is free up to 15 GB). */
export function cloudFolders(env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } }) {
  const found: { name: string; path: string }[] = [];
  const add = (name: string, p: string | undefined) => { if (p && exists(p) && !found.some((f) => f.path === p)) found.push({ name, path: path.join(p, 'Stockwell Backups') }); };
  if (process.platform === 'win32' || env.STOCKWELL_TEST_CLOUD) {
    for (const d of 'DEFGHIJKLMNOPQRSTUVWXYZ') add('Google Drive', `${d}:\\My Drive`);
  }
  const home = env.USERPROFILE || env.HOME;
  if (home) { add('Google Drive', path.join(home, 'Google Drive')); add('Google Drive', path.join(home, 'My Drive')); }
  add('OneDrive', env.OneDrive);
  if (home) add('Dropbox', path.join(home, 'Dropbox'));
  return found;
}

/** Backs up to the backup folder (or Documents) and to the cloud folder, if one is set. One failing does not stop the other.
 *  When each last worked, and what went wrong, is kept in the company record so every PC can show it. */
/** With several companies, each one's backups go in a folder of its own inside the backup folder. */
export const backupFolderName = (c: Company) => {
  const name = c.books.company().name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/[. ]+$/, '').trim().slice(0, 60);
  return name ? `${name} (${c.id})` : `Company ${c.id}`;
};

export async function backupAll(books: Books, defaultDir: string, sub = '') {
  const c = books.company();
  const inSub = (d: string) => (d && sub ? path.join(d, sub) : d);
  const errors: string[] = [];
  const now = new Date().toISOString();
  let local: string | null = null;
  let cloud: string | null = null;
  const localDir = c.backup_dir || defaultDir;
  try { if (localDir) local = (await backup(books, inSub(localDir))).file; } catch (e) {
    errors.push((e as Error).message);
    // A pen drive that is not plugged in should not stop the copy: fall back to Documents.
    if (defaultDir && localDir !== defaultDir) { try { local = (await backup(books, inSub(defaultDir))).file; } catch (e2) { errors.push((e2 as Error).message); } }
  }
  if (c.cloud_backup_dir && path.resolve(c.cloud_backup_dir) !== path.resolve(localDir || '.')) {
    try { cloud = (await backup(books, inSub(c.cloud_backup_dir))).file; } catch (e) { errors.push(`Cloud folder: ${(e as Error).message}`); }
  }
  books.db.prepare(`UPDATE company SET last_backup=CASE WHEN @local THEN @now ELSE last_backup END,
    last_cloud_backup=CASE WHEN @cloud THEN @now ELSE last_cloud_backup END, backup_error=@err WHERE id=1`)
    .run({ local: local ? 1 : 0, cloud: cloud ? 1 : 0, now, err: errors.join(' ').slice(0, 500) });
  return { local, cloud, errors };
}

/** Whether the automatic backup is due: every few hours as set (or once a day), counted from the last good copy. */
export function backupDue(books: Books, now = new Date()): boolean {
  const c = books.company();
  if (!c.last_backup) return true;
  const last = new Date(c.last_backup);
  if (Number.isNaN(last.getTime())) return true;
  const hours = Number(c.backup_every_hours) || 24; // 0 = once a day
  // A missed cloud copy is tried again on the next round too.
  const cloudBehind = !!c.cloud_backup_dir && (!c.last_cloud_backup || c.last_cloud_backup < c.last_backup);
  return now.getTime() - last.getTime() >= hours * 3600_000 || (cloudBehind && now.getTime() - last.getTime() >= 15 * 60_000);
}

/** Copies the live database to a dated file and keeps the newest 30 copies. */
export async function backup(books: Books, dir: string) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch {
    throw new BooksError(`Cannot use the backup folder ${dir}. Is the pen drive plugged in?`);
  }
  // The file name carries this PC's own date and time, so the right copy is easy to pick when restoring.
  const n = new Date();
  const p2 = (x: number) => String(x).padStart(2, '0');
  const stamp = `${n.getFullYear()}-${p2(n.getMonth() + 1)}-${p2(n.getDate())}-${p2(n.getHours())}-${p2(n.getMinutes())}`;
  const file = path.join(dir, `stockwell-${stamp}.db`);
  const part = `${file}.part`;
  await rawDatabase(books.db).backup(part);
  // Open the copy and check it, so a bad pen drive is found today and not on the day the copy is needed.
  try {
    const copy = new Database(part, { readonly: true });
    try {
      const r = copy.pragma('integrity_check', { simple: true });
      if (r !== 'ok') throw new Error(String(r));
      copy.prepare('SELECT COUNT(*) FROM vouchers').get();
    } finally { copy.close(); }
  } catch (e) {
    for (const x of ['', '-shm', '-wal']) fs.rmSync(part + x, { force: true });
    throw new BooksError(`The backup copy did not check out (${(e as Error).message}). Try another folder or pen drive.`);
  }
  fs.renameSync(part, file);
  for (const x of ['-shm', '-wal']) fs.rmSync(part + x, { force: true }); // left by the check above; not part of the copy
  prune(dir);
  return { file };
}

/** Keeps the newest 30 copies, plus the last copy of each older month for two years. */
function prune(dir: string) {
  const all = fs.readdirSync(dir).filter((f) => /^stockwell-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}\.db$/.test(f)).sort().reverse();
  const keep = new Set(all.slice(0, 30));
  const months = new Set<string>();
  for (const f of all) {
    const month = f.slice(10, 17);
    if (!months.has(month)) { months.add(month); if (months.size <= 24) keep.add(f); }
  }
  for (const f of all) if (!keep.has(f)) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* in use; try next time */ } }
  for (const f of fs.readdirSync(dir)) if (/\.db\.part(-shm|-wal)?$/.test(f)) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* ignore */ } }
}

/** Checks that a file is a whole Stockwell books file before it is restored. */
export function checkBackupFile(file: string): { company: string; vouchers: number; lastDate: string | null } {
  let db: Database.Database;
  try { db = new Database(file, { readonly: true, fileMustExist: true }); } catch { throw new BooksError('That file could not be opened.'); }
  try {
    const r = db.pragma('integrity_check', { simple: true });
    if (r !== 'ok') throw new BooksError('That backup is damaged and cannot be restored.');
    const c = db.prepare(`SELECT name FROM company WHERE id=1`).get() as { name: string } | undefined;
    const v = db.prepare(`SELECT COUNT(*) n, MAX(date) d FROM vouchers`).get() as { n: number; d: string | null };
    return { company: c?.name ?? '', vouchers: v.n, lastDate: v.d };
  } catch (e) {
    if (e instanceof BooksError) throw e;
    throw new BooksError('That file is not a Stockwell backup.');
  } finally { db.close(); }
}
