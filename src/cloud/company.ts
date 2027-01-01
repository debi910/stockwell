// One company's books on Cloudflare: a Durable Object with its own SQLite database, answering the same
// routes as the main PC (src/server/http). Cloudflare runs one copy of it at a time, so saves never clash.
import { DurableObject } from 'cloudflare:workers';
import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { Books, BooksError, cleanName, regularNumber, type VoucherType } from '../server/books';
import { offlineSigOk, offlineSigned, offlineWraps, type OfflineWrap } from '../server/offlineKey';
import { offlineMadeOn } from '../server/http/rules';
import { setupBooks } from '../server/schema';
import { DurableSqlDb, type DurableStorageLike } from '../server/sql/durable';
import { Users, type Role } from '../server/users';
import { Router, cookieName, securityHeaders, type Host, type Site } from '../server/http/router';
import { bookRoutes } from '../server/http/bookRoutes';
import { addDays, financialYear, todayISO } from '../core/dates';

/** How far back an entry sent up by an office PC (made without internet) may be dated. */
const OFFLINE_BACK_DAYS = 7;
/** An entry sent up by an office PC: who made it, when (on the PC's clock), and their signature (offlineKey.ts). */
interface OfflineEntry { user: string; kind: 'voucher' | 'ledger' | 'item'; input: Record<string, unknown>; sig?: unknown; at?: unknown; renumberedFrom?: string }
import { companyOf, directoryOf, type CloudEnv } from './env';
import { bringIn, copyUsers, fileFromBody, finishBringIn, fingerprint, freeName, packSnapshot, restoreBegin, restoreCheck, restorePiece, restorePlan, snapshotFingerprint, takeSnapshot, unpackSnapshot, USER_COPY_COLUMNS, type RestorePiece, type UserCopy } from '../server/snapshot';
import { rebuildTotalsPart, totalsDiffer } from '../server/totals';
import type { SqlDb } from '../server/sql/types';
import { backupPlaces, sendEverywhere, type PlaceResult } from './backup';
import { driveAvailable, driveRevoke, driveSignInUrl } from './drive';
import { MAIN_CUSTOMER, type Licence } from './directory';
import { cloudConnect, mailServer } from './mail';
import { checkAccount, sendOne, DAILY_CAP, emailLog, MailSetupError, runDailyEmails, sendPartyReminder, sentToday, testLog, type MailDeps, type RunResult } from '../server/mail/run';
import { emailSettings, partyStatement, reminderCandidates } from '../server/mail/alerts';
import { explainSmtp } from '../server/mail/smtp';
import { escHtml, isEmail } from '../server/mail/mime';
import { answer, AskLimitError, DEFAULT_MODELS, offline, runModels, type AskMessage, type Role as AskRole } from './ask';

export const CLOUD_VERSION = '0.5.2';

export interface CompanyInfo {
  id: string; name: string; books_from: string; gstin: string; city: string; folder: string; vouchers: number | null; last_entry: string | null;
}
type UserRow = UserCopy & { role: Role };
/** One login as Stockwell support's console sees it: no password, no email address, no books. */
export interface PersonRow { name: string; role: Role; active: boolean; two_step: boolean; has_email: boolean; last_login_at: string; open: number; last_seen: string }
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

/** Moving books up in parts (initFromBackup): up to this many rows go in at once; more go in parts. */
const MOVE_INLINE_ROWS = 8_000;
const MOVE_PIECE_ROWS = 500;
/** Rows written for a move each day (UTC), leaving the rest of the free 100,000 for the day's work; and per alarm run. */
const MOVE_DAY_WRITES = 60_000;
const MOVE_STEP_WRITES = 6_000;
interface MoveJob {
  state: 'moving' | 'finishing' | 'totals' | 'ready' | 'failed';
  setup: { id: string; name: string; usersFrom: UserCopy[]; importer: UserCopy | null; maxUsers: number | null };
  next: number; parts: number; rows_done: number; rows_total: number; counts: Record<string, number>;
  totals_at: string | null; day: string; day_written: number; written: number; started: string; made_at: string; error: string;
  /** When the day's allowance ran out, the time the next run was booked for (a new allowance by then). */
  resume_at?: number;
}
export interface MoveStatus {
  id: string; name: string; state: MoveJob['state']; rows_done: number; rows_total: number; percent: number;
  nights_left: number; started: string; made_at: string; error: string;
}

const PC_ONLY = 'This works in Stockwell on the office PC. In the cloud version it comes in the next update.';
/** How long a company trusts the licence it last read from the directory. */
const LICENCE_MS = 60_000;
/** What may still be done when the plan's time is over (read-only) or the account is paused. */
const READ_ONLY_OK = new Set(['/api/login', '/api/logout', '/api/print-ticket']);
const PAUSED_OK = new Set(['/api/meta', '/api/session', '/api/logout']);
const PAUSED = 'This Stockwell account is paused. The books are kept safe; ask the person who looks after Stockwell to switch it back on.';
const movedText = (to: string) => `Stockwell has moved to ${to}. This old address is kept only for looking, so nothing can be saved here. Please use the new address.`;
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
    this.site = { id, books, users: new Users(books, { offlineKeys: true }) };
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
  /**
   * Makes this object a new company holding a backup's books (moving books up from the PC, or a restore).
   * Small books go in at once. Big ones (a year of bills is some 400,000 rows written, counting each index) would
   * use up Cloudflare's free allowance of 100,000 rows written a day, so they are put in a few thousand rows at a
   * time by the object's alarm, at most MOVE_DAY_WRITES a day, and the company is ready when the last part is in.
   */
  async initFromBackup(id: string, bytes: Uint8Array, key: string | undefined, name: string, o: { usersFrom: UserCopy[]; importer: string | null; maxUsers: number | null }): Promise<CompanyInfo & { token: string | null; addedLogin: boolean; made_at: string; moving?: MoveStatus }> {
    if (this.exists()) throw new Error(`Company ${id} already exists.`);
    const snap = await unpackSnapshot(bytes, key);
    const setup = { id, name, usersFrom: o.usersFrom, importer: o.usersFrom.find((u) => u.name === o.importer) ?? null, maxUsers: o.maxUsers };
    let addedLogin = false;
    let moving = false;
    try {
      this.ctx.storage.transactionSync(() => {
        const site = this.open(id);
        const plan = restorePlan(site.books.db, snap, Number(this.env.MOVE_PIECE_ROWS ?? MOVE_PIECE_ROWS));
        if (plan.rows <= Number(this.env.MOVE_INLINE_ROWS ?? MOVE_INLINE_ROWS)) {
          addedLogin = bringIn(site.books.db, snap, { name, usersFrom: setup.usersFrom, importer: setup.importer }).addedLogin;
          this.checkUsers(site.books.db, o.maxUsers);
          setupBooks(site.books.db);
          return;
        }
        // In parts: the parts wait in tables of their own (never in a backup), and the books are emptied for them.
        const db = site.books.db;
        db.exec(`CREATE TABLE __move_parts (n INTEGER PRIMARY KEY, piece TEXT NOT NULL);
          CREATE TABLE __move (id INTEGER PRIMARY KEY CHECK (id=1), job TEXT NOT NULL)`);
        const ins = db.prepare(`INSERT INTO __move_parts (n, piece) VALUES (?, ?)`);
        plan.pieces.forEach((p, i) => ins.run(i + 1, JSON.stringify(p)));
        const job: MoveJob = {
          state: 'moving', setup, next: 1, parts: plan.pieces.length, rows_done: 0, rows_total: plan.rows, counts: plan.counts,
          totals_at: null, day: '', day_written: 0, written: 0, started: new Date().toISOString(), made_at: snap.made_at, error: '',
        };
        db.prepare(`INSERT INTO __move (id, job) VALUES (1, ?)`).run(JSON.stringify(job));
        restoreBegin(db);
        moving = true;
      });
    } catch (e) {
      // Nothing is left behind: the object is emptied so the number can be used again.
      this.site = null;
      await this.ctx.storage.deleteAll();
      throw e;
    }
    if (moving) {
      await this.ctx.storage.setAlarm(Date.now());
      return { id, name, books_from: '', gstin: '', city: '', folder: '', vouchers: null, last_entry: null, token: null, addedLogin: false, made_at: snap.made_at, moving: this.moveStatus()! };
    }
    const token = o.importer ? this.open(id).users.sessionFor(o.importer) : null;
    return { ...this.info(id)!, token, addedLogin, made_at: snap.made_at };
  }

  private checkUsers(db: SqlDb, maxUsers: number | null) {
    const active = (db.prepare(`SELECT COUNT(*) n FROM users WHERE active=1`).get() as { n: number }).n;
    if (maxUsers !== null && active > maxUsers) throw new BooksError(`The backup has ${active} logins, and the plan allows ${maxUsers}. Disable some in the backup first, or ask to raise the limit.`);
  }

  private moveJob(): MoveJob | null {
    if (!this.ctx.storage.sql.exec(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='__move'`).toArray().length) return null;
    const r = this.ctx.storage.sql.exec(`SELECT job FROM __move WHERE id=1`).toArray()[0] as { job: string } | undefined;
    return r ? JSON.parse(r.job) : null;
  }

  /** How far a company moving up in parts has got (null when it is not moving). */
  moveStatus(): MoveStatus | null {
    const j = this.moveJob();
    if (!j) return null;
    const perDay = Number(this.env.MOVE_DAY_WRITES ?? MOVE_DAY_WRITES);
    // Writes still to come: the rows left at the rate seen so far (about 3.5 a row), and the totals at the end.
    const perRow = j.rows_done > 0 ? j.written / j.rows_done : 3.5;
    const left = j.state === 'moving' ? (j.rows_total - j.rows_done) * perRow + j.rows_total * 0.4 : j.state === 'failed' ? 0 : j.rows_total * 0.2;
    const todayLeft = j.day === new Date().toISOString().slice(0, 10) ? Math.max(0, perDay - j.day_written) : perDay;
    return {
      id: j.setup.id, name: j.setup.name, state: j.state, rows_done: j.rows_done, rows_total: j.rows_total,
      percent: j.state === 'moving' ? Math.min(95, Math.floor((j.rows_done / Math.max(1, j.rows_total)) * 95)) : j.state === 'failed' ? 0 : 97,
      nights_left: j.state === 'failed' ? 0 : Math.max(0, Math.ceil((left - todayLeft) / perDay)),
      started: j.started, made_at: j.made_at, error: j.error,
    };
  }

  /**
   * A new password for a login that was forgotten, set by whoever looks after Stockwell (with the service key; see
   * worker.ts). Shown once to them, never kept. The login's sessions end, and the change is written in the edit log.
   */
  servicePassword(id: string, name: string): { name: string; password: string } {
    if (!this.exists()) throw new Error('That company was not found.');
    const { users, books } = this.open(id);
    const u = users.list().find((x) => x.name.toLowerCase() === String(name ?? '').trim().toLowerCase());
    if (!u) throw new Error('That company has no login of that name.');
    const A = 'abcdefghjkmnpqrstuvwxyz23456789';
    const b = crypto.getRandomValues(new Uint8Array(12));
    const password = Array.from(b, (x) => A[x % A.length]).join('').replace(/(.{4})(?=.)/g, '$1-');
    this.ctx.storage.transactionSync(() => {
      users.update(u.id, { password });
      books.db.prepare(`DELETE FROM sessions WHERE uid=?`).run(u.id);
      books.audit('user', u.id, 'password-reset-by-service', { name: u.name });
    });
    return { name: u.name, password };
  }

  /** For the console's hourly report (report.ts): use and backups only, never the books. Not counted as a request. */
  health(id: string): Omit<import('./report').CompanyHealth, 'customer'> | null {
    if (!this.exists() || this.moveJob()) return null;
    const { books } = this.open(id);
    this.flushHits();
    const db = books.db;
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    const req30 = Number((db.prepare(`SELECT SUM(requests) n FROM usage WHERE day >= ?`).get(since) as { n: number | null }).n ?? 0);
    const today = Number((db.prepare(`SELECT requests n FROM usage WHERE day = ?`).get(todayISO()) as { n: number } | undefined)?.n ?? 0);
    const logins = (db.prepare(`SELECT COUNT(*) n FROM users WHERE active=1`).get() as { n: number }).n;
    const last = db.prepare(`SELECT at, ok, detail FROM backup_runs ORDER BY id DESC LIMIT 1`).get() as { at: string; ok: number; detail: string } | undefined;
    const good = db.prepare(`SELECT at FROM backup_runs WHERE ok=1 ORDER BY id DESC LIMIT 1`).get() as { at: string } | undefined;
    const places = last ? ((JSON.parse(last.detail || '{}').places ?? []) as { place: string; ok: boolean }[]).map((p) => ({ place: p.place, ok: !!p.ok })) : [];
    return {
      id, bytes: this.ctx.storage.sql.databaseSize, requests_today: today, requests_30d: req30, logins,
      last_backup: last ? { at: last.at, ok: !!last.ok, places } : null, last_good_backup: good?.at ?? '',
    };
  }

  // ----- logins: for Stockwell support (vendor.ts) and forgotten passwords (account.ts) -----

  /**
   * Who can log in and when each last did, and the last logins and wrong tries, for Stockwell support's console.
   * Names and times only, never the books. The edit log is read only in its newest 3,000 rows, so this stays light.
   */
  people(id: string): { users: PersonRow[]; recent: { at: string; name: string; ok: boolean }[] } | null {
    if (!this.exists() || this.moveJob()) return null;
    const { books, users } = this.open(id);
    const top = Number((books.db.prepare(`SELECT MAX(id) n FROM audit`).get() as { n: number | null }).n ?? 0);
    const rows = books.db.prepare(`SELECT at, action, data FROM audit WHERE id > ? AND entity='login' ORDER BY id DESC LIMIT 30`).all(top - 3000) as { at: string; action: string; data: string | null }[];
    const recent = rows.map((r) => {
      let name = '';
      try { name = String((JSON.parse(r.data || '{}') as { name?: unknown }).name ?? ''); } catch { /* old row */ }
      return { at: /Z$/.test(r.at) ? r.at : `${r.at.replace(' ', 'T')}Z`, name: name.slice(0, 60), ok: r.action === 'login' };
    });
    return {
      users: users.activity().map((u) => ({ name: u.name, role: u.role, active: !!u.active, two_step: !!u.two_step, has_email: !!u.email, last_login_at: u.last_login_at, open: u.open, last_seen: u.last_seen })),
      recent,
    };
  }

  /** One of support's actions on a login, asked from the console (vendor.ts). Written in the edit log as support's. */
  supportUser(id: string, name: string, action: 'enable' | 'disable' | 'signout' | 'password', password?: string): { done: boolean; error?: string } {
    if (!this.exists() || this.moveJob()) return { done: false, error: 'This company is not open.' };
    const { users, books } = this.open(id);
    const u = users.list().find((x) => x.name.toLowerCase() === String(name ?? '').trim().toLowerCase());
    if (!u) return { done: false };
    try {
      this.ctx.storage.transactionSync(() => {
        if (action === 'signout') users.signOut(u.id);
        else if (action === 'password') users.update(u.id, { password: password ?? '' });
        else users.update(u.id, { active: action === 'enable' });
        books.audit('user', u.id, `support-${action}`, { name: u.name });
      });
      return { done: true };
    } catch (e) { return { done: false, error: (e as Error).message }; }
  }

  /**
   * A login's password was changed, or it was switched off or on, in another company of the firm (see afterUserChange):
   * the same here, when the person who made it may do that here too (an Owner here; a Manager here for a Billing
   * operator; anyone for their own password). Written in the edit log with the company it came from.
   */
  async followLogin(id: string, c: { by: string; name: string; patch: { password?: string; active?: boolean }; from: string }): Promise<boolean> {
    if (!this.exists() || this.moveJob()) return false;
    const { users, books } = this.open(id);
    const low = (x: string) => String(x ?? '').trim().toLowerCase();
    const list = users.list();
    const target = list.find((u) => low(u.name) === low(c.name));
    const by = list.find((u) => low(u.name) === low(c.by) && u.active);
    if (!target || !by) return false;
    const self = target.id === by.id;
    const may = by.role === 'owner' || (by.role === 'manager' && (target.role === 'operator' || self)) || (self && c.patch.active === undefined);
    if (!may) return false;
    const patch: { password?: string; active?: boolean } = {};
    if (c.patch.password !== undefined) patch.password = c.patch.password;
    // Never the last Owner switched off here, and never one switched on beyond the plan's users.
    if (c.patch.active !== undefined && !!target.active !== c.patch.active) {
      if (c.patch.active) {
        const l = await this.licenceNow(id);
        const n = (books.db.prepare(`SELECT COUNT(*) n FROM users WHERE active=1`).get() as { n: number }).n;
        if (l?.max_users == null || n < l.max_users) patch.active = true;
      } else patch.active = false;
    }
    if (!Object.keys(patch).length) return false;
    try {
      this.ctx.storage.transactionSync(() => {
        users.update(target.id, patch);
        books.audit('user', target.id, 'update-in-other-company', { name: target.name, by: by.name, company: c.from, ...(patch.active !== undefined ? { active: patch.active } : {}), passwordChanged: patch.password !== undefined });
      });
      return true;
    } catch { return false; }
  }

  /** Whether the password is right for this login here, without counting a wrong try (the cloud login asks first). */
  async passwordMatches(id: string, name: string, password: string): Promise<boolean> {
    if (!this.exists() || this.moveJob()) return false;
    return this.open(id).users.passwordMatches(name, password);
  }

  /** A login's own email, for a forgotten-password code (empty when it has none, or is switched off). */
  loginEmail(id: string, name: string): string {
    if (!this.exists()) return '';
    const { books } = this.open(id);
    const r = books.db.prepare(`SELECT email FROM users WHERE name=? AND active=1`).get(String(name ?? '').trim()) as { email: string } | undefined;
    return r?.email ?? '';
  }

  /** Emails the code for a forgotten password from the firm's Gmail. */
  async sendResetCode(id: string, to: string, name: string, code: string): Promise<void> {
    const { books } = this.open(id);
    const deps = await this.mailDeps(id);
    if (!deps.account) throw new Error('The firm\'s Gmail is not connected.');
    const firm = books.company().name;
    await sendOne(deps, [to], `${code} is your Stockwell code`,
      `Hello ${name},\n\nSomeone (hopefully you) asked to set a new Stockwell password for ${firm}.\n\nYour code: ${code}\n\nIt works for 15 minutes. If you did not ask, ignore this email: your password stays as it is.`,
      `<p>Hello ${escHtml(name)},</p><p>Someone (hopefully you) asked to set a new Stockwell password for <b>${escHtml(firm)}</b>.</p><p style="font-size:24px;letter-spacing:4px"><b>${code}</b></p><p>It works for 15 minutes. If you did not ask, ignore this email: your password stays as it is.</p>`,
      `${firm} (Stockwell)`);
  }

  /** A new password after the emailed code was typed right (account.ts). Open logins of that person end. */
  resetPassword(id: string, name: string, password: string): boolean {
    if (!this.exists() || this.moveJob()) return false;
    const { users, books } = this.open(id);
    const u = users.list().find((x) => x.name.toLowerCase() === String(name ?? '').trim().toLowerCase() && x.active);
    if (!u) return false;
    this.ctx.storage.transactionSync(() => {
      users.update(u.id, { password });
      books.audit('user', u.id, 'password-reset-by-email', { name: u.name });
    });
    return true;
  }

  // ----- moving the whole copy to another Cloudflare account (relocate.ts) -----

  /** The whole books (without logins in use and worked-out totals), as text for the move. */
  relocateOut(id: string): string {
    if (!this.exists()) throw new Error(`Company ${id} does not exist.`);
    if (this.moveJob()) throw new Error(`Company ${id} is still moving up in parts; wait until it is done.`);
    const { books } = this.open(id);
    return JSON.stringify(takeSnapshot(books.db, { app: CLOUD_VERSION, company: { id, name: books.company().name } }));
  }

  /** Takes in books moved from the old copy, exactly as they were (same logins, same name). Big ones go in parts. */
  async relocateIn(id: string, snapshot: string): Promise<{ moving: boolean }> {
    const snap = JSON.parse(snapshot) as { company: { name: string } };
    const r = await this.initFromBackup(id, await packSnapshot(snap as never), undefined, snap.company.name, { usersFrom: [], importer: null, maxUsers: null });
    return { moving: !!r.moving };
  }

  /** Rows and a fingerprint of every table, the totals check and the money figures: to prove a move is whole. */
  async relocateCheck(id: string): Promise<{ state: string; tables: Record<string, { rows: number; hash: string }>; fingerprint: Record<string, number> | null; totals: string[] }> {
    if (!this.exists()) return { state: 'missing', tables: {}, fingerprint: null, totals: [] };
    const job = this.moveJob();
    if (job) return { state: `moving (${job.state}, ${job.rows_done} of ${job.rows_total} rows)`, tables: {}, fingerprint: null, totals: [] };
    const { books } = this.open(id);
    const snap = takeSnapshot(books.db, { app: CLOUD_VERSION, company: { id, name: books.company().name } });
    const tables: Record<string, { rows: number; hash: string }> = {};
    for (const [t, d] of Object.entries(snap.tables)) {
      // The usage meter counts this copy's own requests, so it is compared by days only.
      const rows = t === 'usage' ? d.rows.map((r) => r[d.columns.indexOf('day')]) : d.rows;
      tables[t] = { rows: d.rows.length, hash: createHash('sha256').update(JSON.stringify([d.columns, rows])).digest('hex') };
    }
    return { state: 'ready', tables, fingerprint: fingerprint(books.db), totals: totalsDiffer(books.db) };
  }

  /** CPU work for the live probe only: n rounds of hashing, touching nothing. */
  burn(n: number): { n: number; out: string } {
    let h = new Uint8Array(32);
    for (let i = 0; i < n; i++) h = new Uint8Array(createHash('sha256').update(h).digest());
    return { n, out: Array.from(h.slice(0, 4), (x) => x.toString(16).padStart(2, '0')).join('') };
  }

  /** Stops a move and empties the object (the Owner's "cancel", or after a failure). */
  async cancelMove(): Promise<void> {
    if (!this.moveJob()) throw new BooksError('This company is not moving up.');
    this.site = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  /** The object's one alarm serves both jobs: moving books up in parts, and the morning emails' next batch. */
  async alarm(): Promise<void> {
    await this.moveStep();
    await this.emailStep();
  }

  /** Books the alarm for `at`, unless it is already booked sooner (two jobs share it). */
  private async bookAlarm(at: number): Promise<void> {
    const cur = await this.ctx.storage.getAlarm();
    if (cur === null || cur <= Date.now() || at < cur) await this.ctx.storage.setAlarm(at);
  }

  /** Puts the next parts of a moving company in, within the day's allowance, and books the next run. */
  private async moveStep(): Promise<void> {
    const job = this.moveJob();
    if (!job || job.state === 'failed') return;
    const db = new DurableSqlDb(this.ctx.storage as unknown as DurableStorageLike); // its own count of rows written
    const perDay = Number(this.env.MOVE_DAY_WRITES ?? MOVE_DAY_WRITES);
    const today = new Date().toISOString().slice(0, 10); // Cloudflare's day runs on UTC
    if (job.day !== today || (job.resume_at && Date.now() >= job.resume_at)) { job.day = today; job.day_written = 0; job.resume_at = undefined; }
    const save = () => db.prepare(`UPDATE __move SET job=? WHERE id=1`).run(JSON.stringify(job));
    try {
      while (db.usage.rowsWritten < MOVE_STEP_WRITES && job.day_written + db.usage.rowsWritten < perDay) {
        const before = db.usage.rowsWritten;
        if (job.state === 'moving') {
          const row = db.prepare(`SELECT piece FROM __move_parts WHERE n=?`).get(job.next) as { piece: string } | undefined;
          if (!row) { job.state = 'finishing'; continue; }
          const piece = JSON.parse(row.piece) as RestorePiece;
          this.ctx.storage.transactionSync(() => {
            restorePiece(db, piece);
            job.next++; job.rows_done += piece.rows.length;
            job.written += db.usage.rowsWritten - before;
            save();
          });
        } else if (job.state === 'finishing') {
          this.ctx.storage.transactionSync(() => {
            restoreCheck(db, job.counts);
            finishBringIn(db, job.setup);
            this.checkUsers(db, job.setup.maxUsers);
            setupBooks(db);
            job.totals_at = rebuildTotalsPart(db, null);
            job.state = job.totals_at === 'done' ? 'ready' : 'totals';
            save();
          });
        } else if (job.state === 'totals') {
          this.ctx.storage.transactionSync(() => {
            job.totals_at = rebuildTotalsPart(db, job.totals_at);
            if (job.totals_at === 'done') job.state = 'ready';
            save();
          });
        } else {
          // All in: the company joins the list, and the parts go (a dropped table costs no rows written).
          await directoryOf(this.env).ready(job.setup.id, job.setup.name);
          this.site = null;
          this.ctx.storage.sql.exec(`DROP TABLE __move_parts`);
          this.ctx.storage.sql.exec(`DROP TABLE __move`);
          return;
        }
      }
      job.day_written += db.usage.rowsWritten;
      save();
      // More today, a moment from now; else just after midnight UTC (5:40 in the morning in India), when the allowance is new.
      const tomorrow = Date.parse(`${today}T00:00:00Z`) + 86_400_000 + 10 * 60_000;
      const resume = this.env.MOVE_RESUME_MS ? Date.now() + Number(this.env.MOVE_RESUME_MS) : tomorrow;
      if (job.day_written >= perDay) { job.resume_at = resume; save(); }
      await this.bookAlarm(job.day_written < perDay ? Date.now() + 100 : resume);
    } catch (e) {
      job.state = 'failed';
      job.error = (e as Error).message;
      try { save(); } catch { /* the status shows the last saved state */ }
      console.error(`[move ${job.setup.id}]`, (e as Error).stack ?? e);
    }
  }

  /** Whether this company has an active login with this exact name (the cloud login asks before trying a password). */
  hasLogin(id: string, name: string, evenOff = false): boolean {
    if (!this.exists() || typeof name !== 'string') return false;
    const { books } = this.open(id);
    return !!books.db.prepare(`SELECT 1 FROM users WHERE name=? ${evenOff ? '' : 'AND active=1'}`).get(name.trim());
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
  /**
   * An entry made on the office PC while the internet was down, sent up now. It is saved as the person who made it,
   * through the same routes and rules as the screens (their role, the dates they may use, stock and credit checks).
   * A bill that is refused now (say, a party's credit was used up online meanwhile) is not lost: it is kept as an
   * optional voucher (outside the books, Ctrl+L) with the reason, for an Owner or Manager to check and make regular.
   */
  /**
   * Offline entries are saved one at a time: two office PCs sending at the same moment would otherwise both be given
   * the series' next number (the save itself waits between picking the number and writing the bill).
   */
  private offlineQueue: Promise<unknown> = Promise.resolve();
  async offlineSave(id: string, origin: string, o: OfflineEntry): Promise<string> {
    const run = this.offlineQueue.then(() => this.offlineSaving(id, origin, o));
    this.offlineQueue = run.catch(() => undefined);
    return JSON.stringify(await run);
  }
  private async offlineSaving(id: string, origin: string, o: OfflineEntry): Promise<{ status: number; body: any; kept?: { id: number; number: string } }> {
    if (!this.exists()) return { status: 404, body: { error: 'That company was not found.' } };
    const site = this.open(id);
    const books = site.books;
    // What the PC says the parties and items on the entry were called (for ids that came from the cloud): checked
    // below, then not passed on.
    const names = (o.input as { _names?: unknown })._names;
    // ... and the last edit-log line of the copy the PC had: a party or item made after it under the same number is
    // another one (an older PC does not send it: then the names are compared).
    const since = Number((o.input as { _since?: unknown })._since);
    if ('_names' in o.input || '_since' in o.input) { const { _names: _drop, _since: _drop2, ...rest } = o.input as Record<string, unknown>; o = { ...o, input: rest }; }
    /** Keeps a bill that cannot be saved as an optional voucher (outside the books), with the reason. */
    const keep = (who: string, why: string) => {
      const narration = `[Made on the office PC without internet by ${who}${o.input.number ? `, numbered ${o.input.number}` : ''}. Not saved because: ${why} Check it and make it regular (Ctrl+L), or delete it.] ${String(o.input.narration ?? '')}`.slice(0, 500);
      const rest: Record<string, unknown> = { ...o.input };
      delete rest.number;
      const v = books.createVoucher({ ...rest, optional: true, narration } as never) as unknown as { id: number; number: string };
      // A bill printed offline with a number of the regular series (S/2026-27/106) keeps that number while it waits,
      // so no other bill is given it meanwhile: two different bills never go out with the same number.
      const printed = typeof o.input.number === 'string' ? o.input.number : '';
      if (printed && printed !== v.number && regularNumber(String(o.input.type) as VoucherType, printed)
        && !books.db.prepare(`SELECT 1 FROM vouchers WHERE type=? AND number=? COLLATE NOCASE`).get(String(o.input.type), printed)) {
        books.db.prepare(`UPDATE vouchers SET number=? WHERE id=? AND optional=1`).run(printed, v.id);
        v.number = printed;
      }
      books.audit('voucher', v.id, 'offline-kept-optional', { by: who, number: o.input.number ?? '', why });
      return { id: v.id, number: v.number };
    };
    const keptAnswer = (status: number, who: string, why: string) => {
      try { return { status, body: { error: why }, kept: keep(who, why) }; } catch (e) { return { status, body: { error: `${why} ${(e as Error).message}` } }; }
    };
    const clientKey = typeof o.input.clientKey === 'string' ? o.input.clientKey.slice(0, 64) : '';

    // A repeat of a send that already arrived (the answer was lost on the way back) gets the first answer again,
    // before anything else is checked: whatever changed since (a lock date, a login switched off), it is the same entry.
    if (o.kind === 'voucher' && clientKey) {
      const prior = books.db.prepare(`SELECT id, optional, number FROM vouchers WHERE client_key=?`).get(clientKey) as { id: number; optional: number; number: string } | undefined;
      if (prior) {
        if (prior.optional) return { status: 409, body: { error: 'It arrived earlier and was kept aside as an optional voucher, for an Owner or Manager to check.' }, kept: { id: prior.id, number: prior.number } };
        return { status: 200, body: books.voucher(prior.id) };
      }
    }

    // Who made it: an active login, proven by their signature (made on the PC with their password; see offlineKey.ts).
    // The PC's key alone proves nothing about who made an entry, so without the signature nothing goes into the books.
    const who = String(o.user || 'someone').slice(0, 60);
    const user = site.users.list().find((u) => u.name.toLowerCase() === who.toLowerCase() && u.active);
    const signedKey = o.kind === 'voucher' ? clientKey : String((o.input as { name?: unknown }).name ?? '');
    const proven = !!user && !!signedKey && offlineSigOk(books.db, user.id, offlineSigned(id, o.kind, user.name, signedKey), o.sig);
    const notProven = !user
      ? `${who} has no active login in Stockwell Cloud (it may have been switched off).`
      : typeof o.sig !== 'string' || !o.sig
        // No signature at all: an older Windows app (it cannot sign), or a login whose key had not reached the PC.
        ? `It was made on the office PC without ${user.name}'s signature (by a Windows app older than this Stockwell, or before ${user.name}'s login could sign there). Update the Windows app on the office PC. An Owner or Manager should check it here and make it regular (Ctrl+L).`
        : `Its signature is not ${user.name}'s (their password may have changed since). An Owner or Manager should check it here and make it regular (Ctrl+L), or delete it.`;

    if (o.kind !== 'voucher') {
      // A party or item made offline may have been made online too in the meantime: the same name, in the same group
      // (a customer is never merged into a supplier of the same name), is the same one.
      const name = typeof o.input?.name === 'string' ? cleanName(o.input.name).toLowerCase() : '';
      const all = (o.kind === 'ledger' ? books.ledgers() : books.items()) as unknown as { id: number; name: string; group_id?: number }[];
      const same = all.find((x) => x.name.toLowerCase() === name);
      const groupId = o.kind === 'ledger' ? Number((o.input as { group_id?: unknown }).group_id) : 0;
      if (same && (o.kind === 'item' || same.group_id === groupId)) return { status: 200, body: same };
      let input = o.input;
      if (same) {
        // Another ledger has this name in a different group: this one is made under a name of its own.
        let n = 2;
        const base = String(o.input.name).trim().slice(0, 240);
        while (all.some((x) => x.name.toLowerCase() === `${base} (${n})`.toLowerCase())) n++;
        input = { ...input, name: `${base} (${n})` };
      }
      // Nobody of that name has a login here at all: nothing is made on the key's word.
      if (!proven && !site.users.list().some((u) => u.name.toLowerCase() === who.toLowerCase())) return { status: 403, body: { error: notProven } };
      if (!proven) {
        // A login switched off meanwhile, or one that could not sign: made as it was (bills made offline with it are
        // kept aside for an Owner, and need it), but never with an opening balance or opening stock; noted for an Owner.
        try {
          const clean: Record<string, unknown> = { ...input };
          for (const f of ['opening', 'opening_bills', 'opening_qty', 'opening_value', 'opening_date']) delete clean[f];
          const made = (o.kind === 'ledger' ? books.createLedger(clean as never) : books.createItem(clean as never)) as unknown as { id: number };
          books.audit(o.kind, made.id, 'offline-made', { by: who, why: notProven });
          return { status: 200, body: made };
        } catch (e) {
          return { status: 403, body: { error: `${notProven} ${(e as Error).message}` } };
        }
      }
      o = { ...o, input };
    } else {
      if (!proven) return keptAnswer(403, who, notProven);
      // What an office PC sends is a day's work made while the internet was down: dated in the last few days (never
      // ahead of today: a PC clock set wrong), and numbered in the regular series (S/2026-27/106, continued on the PC),
      // in an older PC's own series (SXA/…/1) or not at all. Anything else is kept for an Owner to check.
      const date = String(o.input.date ?? '');
      const today = todayISO();
      const num = o.input.number === undefined || o.input.number === null ? '' : String(o.input.number);
      const regular = num ? regularNumber(String(o.input.type) as VoucherType, num) : null;
      const odd = !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < addDays(today, -OFFLINE_BACK_DAYS) ? `It is dated ${date || 'without a date'}, more than ${OFFLINE_BACK_DAYS} days back for an entry made without internet.`
        : date > addDays(today, 1) ? `It is dated ${date}, after today: the office PC's date may be set wrong.`
        : num && !regular && !/^[A-Z]{1,4}X[A-Z]?\//.test(num) ? `Its number ${num} is not in the regular series or an office PC's own series.` : '';
      if (odd) return keptAnswer(400, user!.name, odd);
      // The parties and items it names must still be the ones the PC had: one deleted online meanwhile, whose number
      // went to a new party, must not take the bill.
      // A party or item only renamed (a spelling fixed) is the same one, so the bill goes in. The test is whether that
      // number was given to a new one since the PC's copy (one edit-log read of what changed since then).
      if (names && typeof names === 'object') {
        // The edit log is read only when a name differs (rare), and only what was written since the PC's copy.
        const changed: string[] = [];
        let madeSince: Set<string> | null | undefined;
        const made = () => (madeSince ??= Number.isInteger(since) && since >= 0
          ? new Set((books.db.prepare(`SELECT entity, entity_id FROM audit WHERE id>? AND action='create' AND entity IN ('ledger','item')`).all(since) as { entity: string; entity_id: number }[]).map((r) => `${r.entity}s ${r.entity_id}`))
          : null);
        for (const [kind, table] of [['ledgers', 'ledgers'], ['items', 'items']] as const) {
          const m = (names as Record<string, unknown>)[kind];
          if (!m || typeof m !== 'object') continue;
          for (const [rid, nm] of Object.entries(m as Record<string, unknown>).slice(0, 600)) {
            const now = books.db.prepare(`SELECT name FROM ${table} WHERE id=?`).get(Number(rid)) as { name: string } | undefined;
            const renamed = !!now && cleanName(now.name).toLowerCase() !== cleanName(String(nm)).toLowerCase();
            const other = !now || (renamed && (made()?.has(`${table} ${Number(rid)}`) ?? true));
            if (other) changed.push(`"${String(nm).slice(0, 60)}"`);
          }
        }
        // Not kept aside as an optional voucher: it would show the party that now has that number. The PC keeps it as
        // not sent, with the reason, to be entered again in Stockwell Cloud; the edit log here notes it too.
        if (changed.length) {
          const why = `${changed.join(', ')} ${changed.length > 1 ? 'were' : 'was'} deleted in Stockwell Cloud while the office PC was offline. Enter this bill again in Stockwell Cloud.`;
          books.audit('voucher', null, 'offline-refused', { by: user!.name, number: o.input.number ?? '', date, type: o.input.type, names, why });
          return { status: 409, body: { error: why } };
        }
      }
      // The PC continued the regular series from the last number it knew. If the cloud has given that number to
      // another bill meanwhile (someone billed online during the outage, or on a second PC), this bill takes the
      // series' next free number instead, so there is never a clash or a gap; the PC then asks for a reprint.
      if (regular && o.input.optional !== true) {
        try {
          const next = books.nextNumber(String(o.input.type) as VoucherType, date).number;
          if (next !== num) { o = { ...o, input: { ...o.input, number: next } }; o.renumberedFrom = num; }
        } catch { /* the save below gives the reason */ }
      }
    }
    const token = site.users.sessionFor(user!.name);
    if (!token) return { status: 403, body: { error: 'Could not log in as the person who made it.' } };
    const path = o.kind === 'voucher' ? '/api/vouchers' : o.kind === 'ledger' ? '/api/ledgers' : '/api/items';
    // A Billing operator's "last 3 days" is counted from the day the entry was made on the PC (a long outage must not
    // push their first day's bills out), never more than OFFLINE_BACK_DAYS back.
    const at = typeof o.at === 'string' && /^\d{4}-\d{2}-\d{2}/.test(o.at) ? o.at.slice(0, 10) : '';
    const madeOn = at && at <= todayISO() && at >= addDays(todayISO(), -OFFLINE_BACK_DAYS) ? at : todayISO();
    try {
      const req = new Request(new URL(path, origin), {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'x-stockwell-company': id, cookie: `${cookieName(id)}=${token}` },
        body: JSON.stringify(o.input),
      });
      const send = (input: Record<string, unknown>) => offlineMadeOn.run(madeOn, () => this.fetch(new Request(req.url, { method: 'POST', headers: req.headers, body: JSON.stringify(input) })));
      let res = await send(o.input);
      let body = await res.json().catch(() => ({ error: `Stockwell Cloud answered ${res.status}.` })) as any;
      // A bill made online took the number in the moment between picking it and saving: the next free one, once.
      const printed = o.kind === 'voucher' && typeof o.input.number === 'string' ? regularNumber(String(o.input.type) as VoucherType, o.input.number) : null;
      if (!res.ok && printed && /already used/i.test(String(body?.error ?? '')) && o.input.optional !== true) {
        const was = String(o.input.number);
        const next = books.nextNumber(String(o.input.type) as VoucherType, String(o.input.date)).number;
        o = { ...o, input: { ...o.input, number: next }, renumberedFrom: o.renumberedFrom || was };
        res = await send(o.input);
        body = await res.json().catch(() => ({ error: `Stockwell Cloud answered ${res.status}.` })) as any;
      }
      const renumberedFrom = o.renumberedFrom ?? '';
      if (res.ok && renumberedFrom && body?.id) {
        books.audit('voucher', body.id, 'offline-renumbered', { by: user!.name, from: renumberedFrom, to: body.number });
        body.renumberedFrom = renumberedFrom;
      }
      if (!res.ok && renumberedFrom) o = { ...o, input: { ...o.input, number: renumberedFrom } };
      if (res.ok || o.kind !== 'voucher' || res.status >= 500 || ['licence-paused', 'licence-ended', 'moved'].includes(body?.code)) return { status: res.status, body };
      // Refused: keep it as an optional voucher with the reason, made directly (it does not touch the books).
      try {
        return { status: res.status, body, kept: keep(user!.name, String(body?.error ?? 'refused').slice(0, 200)) };
      } catch { return { status: res.status, body }; }
    } finally {
      site.users.logout(token);
    }
  }

  /** A mark that moves with every change to the books (each change writes an edit-log line): one row read. */
  async copyStamp(id: string): Promise<string> {
    if (!this.exists()) return '';
    const { books } = this.open(id);
    const v = (books.db.prepare(`SELECT COALESCE(MAX(id),0) AS v FROM audit`).get() as { v: number }).v;
    return `${v}`;
  }

  /** The next number of each regular series, for an office PC to continue from if the internet goes (see seriesNext). */
  async seriesNext(id: string): Promise<Record<string, number>> {
    if (!this.exists()) return {};
    const today = todayISO();
    return this.open(id).books.seriesNext([...new Set([today, addDays(today, -OFFLINE_BACK_DAYS)])]);
  }

  /** olderPc: a copy for an office PC on an older Windows app, which would refuse the logins' offline keys. */
  async packed(id: string, key?: string, olderPc = false): Promise<Uint8Array> {
    const { books } = this.open(id);
    return packSnapshot(takeSnapshot(books.db, { app: CLOUD_VERSION, company: { id, name: books.company().name } }, olderPc ? ['offline_wraps'] : []), key);
  }

  /** The office PC's minute-by-minute check: the next bill numbers, and the logins' locked offline keys (a few rows). */
  async pcPoll(id: string): Promise<{ numbers: Record<string, number>; wraps: OfflineWrap[] }> {
    if (!this.exists()) return { numbers: {}, wraps: [] };
    return { numbers: await this.seriesNext(id), wraps: offlineWraps(this.open(id).books.db) };
  }

  /**
   * Backs these books up to every place set up (Google Drive, GitHub), checks each copy, prunes old ones, and
   * notes the result in the books. On Sundays (or when asked) the copy is also fetched back, checked row by row
   * and its totals compared: a restore drill (see drillFrom).
   */
  /** The backup settings as they stand: the key (set on Cloudflare, or made at setup) and the Drive the Owner connected. */
  private async backupEnv(id: string): Promise<CloudEnv> {
    const dir = directoryOf(this.env);
    this.customer ??= await dir.customerOf(id);
    // The Drive belongs to the firm: a company the service keeps for its own checks never sends its copy there.
    const firms = this.customer === MAIN_CUSTOMER;
    const [key, drive] = await Promise.all([dir.backupKey(this.env.BACKUP_KEY), firms ? dir.drive() : null]);
    return { ...this.env, BACKUP_KEY: key, ...(drive ? { GDRIVE_REFRESH_TOKEN: drive.refresh } : {}) };
  }

  async backup(id: string, kind: 'nightly' | 'owner', drill = false): Promise<BackupRun> {
    if (!this.exists()) throw new Error(`Company ${id} does not exist.`);
    const at = new Date().toISOString();
    const { books } = this.open(id);
    let run: BackupRun;
    const env = await this.backupEnv(id);
    const key = env.BACKUP_KEY;
    const { places, problems } = backupPlaces(env);
    if (!key || (!places.length && !problems.length)) {
      run = { at, kind, ok: false, bytes: 0, places: [], error: 'Backups are not set up on this server yet (no backup key or no place to keep them).' };
    } else {
      try {
        // The books' totals at the moment of the copy: the drill compares with these, so saves made while the copy
        // travels do not look like a damaged copy.
        const atCopy = fingerprint(books.db);
        const bytes = await this.packed(id, key);
        const results: PlaceResult[] = [...problems.map((p) => ({ place: p.split(':')[0], ok: false, error: p })), ...await sendEverywhere(places, id, todayIST(), bytes)];
        run = { at, kind, ok: results.length > 0 && results.every((r) => r.ok), bytes: bytes.length, places: results };
        if (drill) {
          // The copy is fetched again from where it is kept, as a real restore would.
          const sent = results.find((r) => r.ok && r.stored);
          const place = sent && places.find((p) => p.label === sent.place);
          run.drill = place && sent?.stored ? await this.drillFrom(id, place.label, await place.get(sent.stored), key, atCopy)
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

  /**
   * The restore drill: the copy fetched back from where it is kept is opened, every row checked as a restore would
   * check it (each row's parent is there, each table known), and its totals compared with these books now. Nothing
   * is written, so it costs nothing of the free daily allowance. (The office PC's hourly copy also brings each copy
   * back whole into a scratch database: the full proof, on the PC, for free.)
   */
  private async drillFrom(id: string, place: string, bytes: Uint8Array, key: string, atCopy?: Record<string, number>): Promise<DrillResult> {
    const db = this.open(id).books.db;
    const want = atCopy ?? fingerprint(db);
    try {
      const snap = await unpackSnapshot(bytes, key);
      restorePlan(db, snap);
      const got = snapshotFingerprint(snap);
      const diff = Object.keys(want).filter((k) => want[k] !== got[k]);
      // Compared with the books as they were when the copy was made: any difference means the copy is faulty.
      return diff.length ? { ok: false, place, checked: got, error: `The copy from ${place} came back different (${diff.join(', ')}).` } : { ok: true, place, checked: got };
    } catch (e) {
      return { ok: false, place, error: (e as Error).message };
    }
  }

  /** The nightly run, started by the Worker's timer for each company. Sundays include the restore drill. */
  async nightly(id: string): Promise<BackupRun> {
    const sunday = new Date(Date.now() + 5.5 * 3600_000).getUTCDay() === 0;
    return this.backup(id, 'nightly', sunday);
  }

  // ---------- payment emails (src/server/mail) ----------
  private async mailDeps(id: string): Promise<MailDeps> {
    const dir = directoryOf(this.env);
    this.customer ??= await dir.customerOf(id);
    // The Gmail is the firm's: a company the service keeps for any other customer never sends from it.
    const account = this.customer === MAIN_CUSTOMER ? await dir.mailAccount() : null;
    return {
      connect: cloudConnect, server: mailServer(this.env), account: account ? { user: account.user, pass: account.pass } : null,
      ...(this.env.EMAIL_BATCH ? { batch: Number(this.env.EMAIL_BATCH) } : {}),
    };
  }

  /** The morning run (about 7:35 am in India, from the Worker's hourly timer): reminders in batches, then the firm's summary. */
  async dailyEmails(id: string): Promise<RunResult | null> {
    if (!this.exists() || this.moveJob()) return null;
    const { books } = this.open(id);
    const deps = await this.mailDeps(id);
    if (!deps.account) return null;
    const r = await runDailyEmails(books, deps);
    books.db.prepare(`INSERT INTO meta (key, value) VALUES ('email_more', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(r.more ? id : '');
    if (r.more) await this.bookAlarm(Date.now() + (Number(this.env.EMAIL_NEXT_MS) || 60_000));
    return r;
  }

  /** The next batch of the morning's reminders, if some are waiting. */
  private async emailStep(): Promise<void> {
    if (!this.exists()) return;
    const id = (this.ctx.storage.sql.exec(`SELECT value FROM meta WHERE key='email_more'`).toArray()[0] as { value: string } | undefined)?.value;
    if (!id) return;
    try {
      await this.dailyEmails(id);
    } catch (e) {
      console.error(`[email ${id}]`, (e as Error)?.stack ?? e);
      this.ctx.storage.sql.exec(`UPDATE meta SET value='' WHERE key='email_more'`);
    }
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
      // One login opens every company of the firm: a new password, or switching a login off or on, is done in the
      // firm's other companies too, wherever the person who made the change may make it there.
      afterUserChange: async (site, c) => {
        if (c.patch.password === undefined && c.patch.active === undefined) return;
        const dir = directoryOf(env);
        // A request for a new password is answered once one is set.
        if (c.patch.password !== undefined) await dir.passwordHelped(c.name).catch(() => {});
        this.customer ??= await dir.customerOf(site.id);
        const others = (await dir.list(this.customer ?? undefined)).filter((x) => x.id !== site.id);
        await Promise.all(others.map((x) => companyOf(env, x.id).followLogin(x.id, { by: c.by.name, name: c.name, patch: c.patch, from: site.books.company().name })
          .catch((e) => console.error(`[follow login ${x.id}]`, (e as Error)?.message ?? e))));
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
      const { places, problems } = backupPlaces(await this.backupEnv(req.site.id));
      const own = await firms(req.site.id);
      const drive = own ? await directoryOf(env).drive() : null;
      const driveError = drive ? '' : ((await directoryOf(env).setting('drive_error')) ?? '');
      return {
        set_up: places.length > 0,
        drive: { available: own && driveAvailable(env), connected: !!drive, email: drive?.email ?? '', at: drive?.at ?? '', by: drive?.by ?? '', error: driveError },
        places: places.map((p) => p.label), problems,
        runs: rows.map((x) => ({ at: x.at, kind: x.kind, ok: !!x.ok, bytes: x.bytes, ...JSON.parse(x.detail || '{}') })),
      };
    });
    // Google Drive: the Owner or a Manager connects the firm's Google account once; the nightly copy goes there.
    // The Drive connection and the backup key are the firm's: a company kept for any other customer cannot see or change them.
    const firms = async (id: string) => { this.customer ??= await directoryOf(env).customerOf(id); return this.customer === MAIN_CUSTOMER; };
    const firmOnly = async (id: string) => { if (!(await firms(id))) throw new BooksError('This company cannot use the firm\'s Google Drive or backup key.'); };
    r.post('/api/drive/start', async (req) => {
      await firmOnly(req.site.id);
      if (!driveAvailable(env)) throw new BooksError('Google Drive is not switched on for this Stockwell yet. Whoever runs it needs to add the Google sign-in keys once.');
      const state = await directoryOf(env).newDriveState(req.site.id, req.user?.name ?? '');
      return { url: driveSignInUrl(env, req.origin, state) };
    });
    r.post('/api/drive/disconnect', async (req) => {
      await firmOnly(req.site.id);
      const dir = directoryOf(env);
      const d = await dir.drive();
      if (d) { await driveRevoke(env, d.refresh); await dir.setDrive(null); req.site.books.audit('backup', null, 'drive-disconnect', { email: d.email, by: req.user?.name ?? '' }); }
      return { ok: true };
    });
    // The backup key, for the Owner to write down: without it the nightly copies cannot be opened.
    r.get('/api/backup/key', async (req) => { await firmOnly(req.site.id); return { key: await directoryOf(env).backupKey(env.BACKUP_KEY) }; });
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
        // A big company moves up in parts and joins the list by itself when the last part is in.
        if (made.moving) return { ...made, token: null };
        await dir.ready(id, made.name);
        if (made.token) reply.loginCookie(made.token, id);
        return { ...made, token: null };
      } catch (e) {
        await dir.release(id);
        throw new BooksError((e as Error).message);
      }
    }, { bodyLimit: 300 * 1024 * 1024 });
    // Companies of this customer still moving up in parts: how far each has got, and a way to stop one.
    r.get('/api/companies/moving', async (req) => {
      const dir = directoryOf(env);
      this.customer ??= await dir.customerOf(req.site.id);
      const list = await dir.creating(this.customer ?? 'main');
      return (await Promise.all(list.map((c) => companyOf(env, c.id).moveStatus()))).filter(Boolean);
    });
    r.delete('/api/companies/moving/:id', async (req) => {
      const id = String((req.params as { id: string }).id);
      const dir = directoryOf(env);
      this.customer ??= await dir.customerOf(req.site.id);
      if (!(await dir.creating(this.customer ?? 'main')).some((c) => c.id === id)) throw new BooksError('That company is not moving up.');
      await companyOf(env, id).cancelMove();
      await dir.release(id);
      return { ok: true };
    });
    // Keys for the office PC's hourly copy of every company of this customer (Owner only; shown once).
    const customerOf = async (id: string) => (this.customer ??= await directoryOf(env).customerOf(id)) ?? (() => { throw new BooksError('This company is not in the directory.'); })();
    // A Manager makes and removes them only while the Owner has handed the backup setup to the Managers.
    const keysAllowed = async (req: { site: { id: string }; user?: { role: string } | null }) => {
      if (req.user?.role === 'operator') { const e = new BooksError('Only an Owner or Manager can link an office PC.'); e.status = 403; throw e; }
      if (req.user?.role !== 'manager') return;
      if ((await directoryOf(env).backupSetup(await customerOf(req.site.id))).handed !== 'manager') {
        const e = new BooksError('Only an Owner can make or remove copy keys, unless the Owner hands the backup setup to the Managers.');
        e.status = 403;
        throw e;
      }
    };
    r.get('/api/cloud-copy-keys', async (req) => { await keysAllowed(req); return directoryOf(env).copyKeys(await customerOf(req.site.id)); });
    r.post('/api/cloud-copy-keys', async (req) => {
      await keysAllowed(req);
      try { return await directoryOf(env).addCopyKey(await customerOf(req.site.id), String((req.body as { label?: unknown } | null)?.label ?? ''), req.user?.name ?? ''); } catch (e) { throw new BooksError((e as Error).message); }
    });
    r.delete('/api/cloud-copy-keys/:id', async (req) => { await keysAllowed(req); await directoryOf(env).removeCopyKey(await customerOf(req.site.id), Number(req.params.id)); return { ok: true }; });
    // Linking an office PC: a short code to type there, instead of a key to copy.
    r.post('/api/copy-link', async (req) => {
      await keysAllowed(req);
      return directoryOf(env).newLinkCode(await customerOf(req.site.id), req.user?.name ?? '');
    });
    // The backup setup asked for on opening: Google Drive and the office PC's copy, until both are done.
    const hasManager = (users: Users) => users.list().some((u) => u.role === 'manager' && u.active);
    r.get('/api/backup/setup', async (req) => {
      const dir = directoryOf(env);
      const cust = await customerOf(req.site.id);
      const own = cust === MAIN_CUSTOMER;
      const [drive, keys, who] = await Promise.all([own ? dir.drive() : null, dir.copyKeys(cust), dir.backupSetup(cust)]);
      const role = req.user?.role ?? 'owner';
      const copied = keys.filter((k) => k.last_used).sort((a, b) => b.last_used.localeCompare(a.last_used))[0];
      // Without Google sign-in keys on this copy, Drive cannot be asked for: the office PC's copy is enough then.
      const done = (!!drive || !(own && driveAvailable(env))) && !!copied;
      // Handed to the Managers while none is active (all switched off): the Owner is asked again.
      const handed = who.handed === 'manager' && hasManager(req.site.users) ? 'manager' : null;
      const mine = role === 'owner' ? handed !== 'manager' : role === 'manager' && handed === 'manager';
      return {
        drive: { available: own && driveAvailable(env), connected: !!drive, email: drive?.email ?? '' },
        pc: { keys: keys.length, copied: !!copied, last: copied?.last_used ?? '', label: copied?.label ?? '' },
        handed: who.handed, handed_by: who.by, done, ask: !done && mine,
        can_keys: role === 'owner' || who.handed === 'manager',
      };
    });
    r.post('/api/backup/setup', async (req) => {
      if (req.user && req.user.role !== 'owner') { const e = new BooksError('Only an Owner can hand the backup setup over.'); e.status = 403; throw e; }
      const hand = (req.body as { hand?: unknown } | null)?.hand === 'manager' ? 'manager' : null;
      if (hand && !hasManager(req.site.users)) throw new BooksError('There is no Manager yet. Add a Manager first (F3 → Users and passwords), then hand the backup setup over.');
      const cust = await customerOf(req.site.id);
      await directoryOf(env).setBackupSetup(cust, hand, req.user?.name ?? '');
      req.site.books.audit('backup', null, hand ? 'setup-handed-to-managers' : 'setup-taken-back', { by: req.user?.name ?? '' });
      return { ok: true, handed: hand };
    });
    // ----- Payment emails, from the firm's own Gmail (an app password; free, about 500 a day) -----
    const mailAdmin = (req: { user?: { role: string } | null }) => {
      if (req.user?.role === 'operator') { const e = new BooksError('Only an Owner or Manager can change the email settings.'); e.status = 403; throw e; }
    };
    const mailError = (e: unknown) => { if (e instanceof MailSetupError) throw new BooksError(e.message); throw e; };
    // Anyone may ask whether email works (the Email reminder button shows only then); never the app password.
    r.get('/api/email/status', async (req) => {
      const own = await firms(req.site.id);
      const acc = own ? await directoryOf(env).mailAccount() : null;
      const c = req.site.books.company();
      return {
        available: own, connected: !!acc, address: acc?.user ?? '', at: acc?.at ?? '', by: acc?.by ?? '',
        error: c.email_error, sent_today: sentToday(req.site.books), daily_cap: DAILY_CAP,
        settings: emailSettings(c),
      };
    });
    // Saving the account: Stockwell logs in to Gmail first and sends a test email, so a wrong password is caught now.
    r.post('/api/email/account', async (req) => {
      mailAdmin(req);
      await firmOnly(req.site.id);
      const b = (req.body ?? {}) as { address?: unknown; password?: unknown };
      const user = String(b.address ?? '').trim().toLowerCase();
      // Google shows the app password in four groups of four: spaces are not part of it.
      const pass = String(b.password ?? '').replace(/\s+/g, '');
      if (!isEmail(user)) throw new BooksError('Type the firm\'s full Gmail address, like knopff.accounts@gmail.com.');
      if (!/^[a-z]{16}$/i.test(pass)) throw new BooksError('The app password is the 16 letters Google shows (like abcd efgh ijkl mnop). Copy all of them.');
      const books = req.site.books;
      const to = emailSettings(books.company()).summaryTo;
      const sendTo = to.length ? to : [user];
      const base = await this.mailDeps(req.site.id);
      try {
        await checkAccount({ ...base, account: { user, pass } }, { sendTo, firm: books.company().name });
      } catch (e) {
        const why = explainSmtp(e);
        testLog(books, sendTo, false, why);
        throw new BooksError(why);
      }
      await directoryOf(env).setMailAccount({ user, pass, at: new Date().toISOString(), by: req.user?.name ?? '' });
      testLog(books, sendTo, true);
      books.audit('email', null, 'connect', { address: user, by: req.user?.name ?? '' });
      return { ok: true, address: user, test_to: sendTo };
    });
    r.post('/api/email/disconnect', async (req) => {
      mailAdmin(req);
      await firmOnly(req.site.id);
      const dir = directoryOf(env);
      const acc = await dir.mailAccount();
      if (acc) { await dir.setMailAccount(null); req.site.books.audit('email', null, 'disconnect', { address: acc.user, by: req.user?.name ?? '' }); }
      return { ok: true };
    });
    r.post('/api/email/test', async (req) => {
      mailAdmin(req);
      const deps = await this.mailDeps(req.site.id);
      if (!deps.account) throw new BooksError('Connect the firm\'s Gmail first.');
      const books = req.site.books;
      const to = emailSettings(books.company()).summaryTo;
      const sendTo = to.length ? to : [deps.account.user];
      try { await checkAccount({ ...deps, account: deps.account }, { sendTo, firm: books.company().name }); } catch (e) { const why = explainSmtp(e); testLog(books, sendTo, false, why, true); throw new BooksError(why); }
      testLog(books, sendTo, true);
      return { ok: true, to: sendTo };
    });
    // Today's reminders and summary now, instead of waiting for the morning run (what is already sent today is not sent again).
    r.post('/api/email/run', async (req) => {
      mailAdmin(req);
      const deps = await this.mailDeps(req.site.id);
      if (!deps.account) throw new BooksError('Connect the firm\'s Gmail first.');
      const books = req.site.books;
      const r2 = await runDailyEmails(books, deps, { force: !!(req.body as { summary?: unknown } | null)?.summary });
      books.db.prepare(`INSERT INTO meta (key, value) VALUES ('email_more', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(r2.more ? req.site.id : '');
      if (r2.more) await this.bookAlarm(Date.now() + (Number(env.EMAIL_NEXT_MS) || 60_000));
      return r2;
    });
    r.post('/api/email/remind/:ledgerId', async (req) => {
      const deps = await this.mailDeps(req.site.id);
      try { return await sendPartyReminder(req.site.books, deps, Number((req.params as { ledgerId: string }).ledgerId)); } catch (e) { return mailError(e); }
    });
    // Who would get a reminder now, and the email one party would get: for the settings screen.
    r.get('/api/email/preview', async (req) => {
      mailAdmin(req);
      const books = req.site.books;
      const s = { ...emailSettings(books.company()), reminders: true };
      const c = reminderCandidates(books, s);
      const id = Number((req.query as { ledgerId?: string }).ledgerId) || c.send[0]?.ledger_id;
      const st = id ? partyStatement(books, id) : null;
      return { send: c.send, no_email: c.noEmail, recent: c.recent, sample: st ? { party: st.party, to: st.to, subject: st.subject, html: st.html } : null };
    });
    r.get('/api/email/log', async (req) => { mailAdmin(req); return emailLog(req.site.books, Number((req.query as { limit?: string }).limit) || 100); });

    // Ask Stockwell: questions about the books in plain words, answered from the books by the person's own rules.
    r.post('/api/ask', async (req) => {
      const b = (req.body ?? {}) as { question?: unknown; earlier?: unknown };
      const question = typeof b.question === 'string' ? b.question.trim().slice(0, 500) : '';
      const earlier = Array.isArray(b.earlier) ? b.earlier.filter((x): x is string => typeof x === 'string').slice(-3) : [];
      const role = (req.user?.role ?? 'owner') as AskRole;
      if (!question) throw new BooksError('Type a question.');
      const dir = directoryOf(env);
      const cust = await customerOf(req.site.id);
      const limit = Math.max(1, Number(env.ASK_DAILY_LIMIT) || 150);
      const today = todayISO();
      if (!env.AI && !env.AI_TEST_URL) return { ...offline(question, role), note: 'The AI helper is not switched on for this Stockwell, so only quick tips are shown.' };
      const staff = !!req.user && role !== 'owner' && role !== 'manager';
      const count = await dir.askToday(cust, today, limit, req.user ? { id: `${req.site.id}:${req.user.id}`, staff } : undefined);
      if (!count.ok) return { ...offline(question, role), note: count.mine ? 'Today\'s questions are used up for you (the rest are kept for the Owner). Ask Stockwell is back for you tomorrow at 12 midnight.' : `Today's ${limit} questions are used up. Ask Stockwell is back tomorrow at 12 midnight.`, limited: true };
      // Each read goes through these same routes with the asker's own login, so their role's rules apply.
      const pass = ['cookie', 'x-stockwell-token', 'x-stockwell-company', 'cf-connecting-ip', 'user-agent'];
      const get = async (path: string) => {
        const h = new Headers();
        for (const k of pass) { const v = req.headers[k]; if (v) h.set(k, v); }
        const res = await this.app!.fetch(new Request(new URL(path, req.origin), { headers: h }));
        const t = await res.text();
        let body: unknown = null;
        try { body = t ? JSON.parse(t) : null; } catch { body = { error: t.slice(0, 200) }; }
        return { status: res.status, body };
      };
      const models = (env.AI_MODELS ?? '').split(',').map((m) => m.trim()).filter(Boolean);
      const remembered = await dir.askModel();
      const model = async (messages: AskMessage[], purpose: 'route' | 'explain' = 'route') => runModels({
        models: models.length ? models : DEFAULT_MODELS,
        first: remembered,
        messages,
        call: async (m, msgs) => {
          // Short answers only: a line of JSON, or a few sentences.
          const input = { messages: msgs, max_tokens: purpose === 'explain' ? 300 : 260, temperature: purpose === 'explain' ? 0.2 : 0 };
          if (env.AI_TEST_URL) {
            const res = await fetch(env.AI_TEST_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: m, ...input }) });
            const out = await res.json() as { response?: string; error?: string };
            if (!res.ok) throw new Error(out.error ?? `AI ${res.status}`);
            return out;
          }
          return env.AI!.run(m, input);
        },
        worked: (m) => { void dir.setAskModel(m); },
      });
      try {
        return { ...(await answer(question, earlier, { get, model, role, today, company: req.site.books.company().name })), left: limit - count.used };
      } catch (e) {
        if (e instanceof AskLimitError) return { ...offline(question, role), note: 'Cloudflare\'s free AI is used up for today. Ask Stockwell is back at 5:30 am.', limited: true };
        console.error('ask', (e as Error)?.message ?? e);
        return { ...offline(question, role), note: 'The AI helper could not answer just now, so only quick tips are shown. Please try again in a minute.' };
      }
    });
    // Stockwell support's access to the firm's logins (the Owner's switch), and who asked for help with a forgotten
    // password. Named under /api/users so a Billing operator cannot reach them (rules.ts).
    r.get('/api/users-support', async (req) => {
      const dir = directoryOf(env);
      const own = (await customerOf(req.site.id)) === MAIN_CUSTOMER;
      return { ...(await dir.support()), linked: !!(env.CONSOLE_URL && env.CONSOLE_KEY), own, help: own ? await dir.passwordHelp() : [], mail: own && !!(await dir.mailAccount()) };
    });
    r.put('/api/users-support', async (req) => {
      if (req.user?.role !== 'owner') { const e = new BooksError('Only an Owner can change what Stockwell support may do.'); e.status = 403; throw e; }
      if ((await customerOf(req.site.id)) !== MAIN_CUSTOMER) throw new BooksError('This company cannot change this.');
      const on = (req.body as { on?: unknown } | null)?.on;
      if (typeof on !== 'boolean') throw new BooksError('Say on or off.');
      await directoryOf(env).setSupport(on, req.user?.name ?? '');
      req.site.books.audit('company', 1, 'support', { on });
      return directoryOf(env).support();
    });
    r.delete('/api/users-help/:name', async (req) => {
      await directoryOf(env).passwordHelped(decodeURIComponent(String((req.params as { name: string }).name)));
      return { ok: true };
    });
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
      if (l?.moved_to && !['GET', 'HEAD'].includes(request.method) && !READ_ONLY_OK.has(path)) return json(403, { error: movedText(l.moved_to), code: 'moved', moved_to: l.moved_to });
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
