// Stockwell Cloud's directory: the customers (each firm using Stockwell, with its plan and limits) and their
// companies. One object for the whole service. Only the Worker and the company objects talk to it.
import { DurableObject } from 'cloudflare:workers';
import type { CloudEnv } from './env';
import { todayISO } from '../core/dates';

export interface DirectoryCompany { id: string; name: string; customer: string; created_at: string }

/** What a customer may do. A limit of null means no limit; valid_until '' means it does not end. */
export interface Customer {
  id: string;
  name: string;
  plan: string;
  status: 'active' | 'paused';
  max_companies: number | null;
  max_users: number | null;
  valid_until: string;
  created_at: string;
}

/** The licence as a company sees it: 'ok', 'read-only' (the plan's time is over: books can be seen and taken
 *  out, but nothing new saved) or 'paused' (switched off by the service; the books are kept). */
export interface Licence {
  customer: string;
  plan: string;
  state: 'ok' | 'read-only' | 'paused';
  valid_until: string;
  max_users: number | null;
  max_companies: number | null;
  /** Set while this copy has been moved to another address (relocate.ts): it is then read-only. */
  moved_to?: string;
}

const FIRST_ID = 100000;
/** The firm Stockwell was made for: every limit off. */
export const MAIN_CUSTOMER = 'main';
const CUSTOMER_ID = /^[a-z0-9][a-z0-9-]{1,39}$/;

const realDate = (d: string) => { const t = new Date(`${d}T00:00:00Z`); return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d; };
const fail = (msg: string): never => { throw new Error(msg); };
const sha256 = async (t: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].map((b) => b.toString(16).padStart(2, '0')).join('');
const todayIST = todayISO;
/** The directory's tables a move to another account carries, parents first. */
const RELOCATE_TABLES = ['customers', 'companies', 'copy_keys', 'settings'];
/** Settings that last minutes or a day, and the moved mark itself: not carried to the new copy. */
const TRANSIENT_SETTINGS = `key NOT LIKE 'drive_state:%' AND key NOT LIKE 'link:%' AND key <> 'link_fails' AND key NOT LIKE 'ask_count:%' AND key <> 'moved_to' AND key NOT LIKE 'reset:%'`;

export function licenceOf(c: Customer, today = todayIST()): Licence {
  const state = c.status === 'paused' ? 'paused' : c.valid_until && c.valid_until < today ? 'read-only' : 'ok';
  return { customer: c.id, plan: c.plan, state, valid_until: c.valid_until, max_users: c.max_users, max_companies: c.max_companies };
}

export class Directory extends DurableObject<CloudEnv> {
  constructor(ctx: DurableObjectState, env: CloudEnv) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS customers (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, plan TEXT NOT NULL DEFAULT 'unlimited', created_at TEXT NOT NULL)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS companies (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, customer TEXT NOT NULL REFERENCES customers(id),
        created_at TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('creating','ready')))`);
    // Added in v0.5 phase 4 (plans and limits); a directory made earlier gets them here.
    const cols = sql.exec(`PRAGMA table_info(customers)`).toArray().map((r) => r.name as string);
    const add = (col: string, def: string) => { if (!cols.includes(col)) sql.exec(`ALTER TABLE customers ADD COLUMN ${col} ${def}`); };
    add('status', "TEXT NOT NULL DEFAULT 'active'");
    add('max_companies', 'INTEGER DEFAULT NULL');
    add('max_users', 'INTEGER DEFAULT NULL');
    add('valid_until', "TEXT NOT NULL DEFAULT ''");
    // Keys that let an office PC fetch copies of a customer's books (hash only; the key is shown once).
    sql.exec(`CREATE TABLE IF NOT EXISTS copy_keys (
        id INTEGER PRIMARY KEY, customer TEXT NOT NULL REFERENCES customers(id), label TEXT NOT NULL,
        hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, last_used TEXT NOT NULL DEFAULT '')`);
    if (!sql.exec(`PRAGMA table_info(copy_keys)`).toArray().some((r) => r.name === 'made_by')) sql.exec(`ALTER TABLE copy_keys ADD COLUMN made_by TEXT NOT NULL DEFAULT ''`);
    // Each office PC's letter (A, B, …) in its offline bill numbers (SXA/2026-27/1), so two PCs never number alike.
    if (!sql.exec(`PRAGMA table_info(copy_keys)`).toArray().some((r) => r.name === 'mark')) sql.exec(`ALTER TABLE copy_keys ADD COLUMN mark TEXT NOT NULL DEFAULT ''`);
    // The firm's own settings made from the screens: the Google Drive connection, the backup key made at setup.
    sql.exec(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  }

  setting(key: string): string | null {
    const r = this.sql.exec(`SELECT value FROM settings WHERE key=?`, key).toArray()[0];
    return r ? String(r.value) : null;
  }

  setSetting(key: string, value: string | null) {
    if (value === null) this.sql.exec(`DELETE FROM settings WHERE key=?`, key);
    else this.sql.exec(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, key, value);
  }

  /** The backup key: the one set on Cloudflare if any, else one made here the first time it is needed and kept. */
  backupKey(fromEnv?: string): string {
    if (fromEnv) return fromEnv;
    let k = this.setting('backup_key');
    if (!k) {
      const b = new Uint8Array(32);
      crypto.getRandomValues(b);
      k = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
      this.setSetting('backup_key', k);
    }
    return k;
  }

  /** A one-use, 15-minute pass for the Google sign-in to come back with. */
  newDriveState(companyId: string, user: string): string {
    const b = new Uint8Array(24);
    crypto.getRandomValues(b);
    const state = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    this.sql.exec(`DELETE FROM settings WHERE key LIKE 'drive_state:%' AND CAST(json_extract(value, '$.until') AS INTEGER) < ?`, Date.now());
    this.setSetting(`drive_state:${state}`, JSON.stringify({ companyId, user, until: Date.now() + 15 * 60_000 }));
    return state;
  }

  takeDriveState(state: string): { companyId: string; user: string } | null {
    if (!/^[0-9a-f]{48}$/.test(state)) return null;
    const v = this.setting(`drive_state:${state}`);
    this.setSetting(`drive_state:${state}`, null);
    if (!v) return null;
    const x = JSON.parse(v) as { companyId: string; user: string; until: number };
    return x.until >= Date.now() ? { companyId: x.companyId, user: x.user } : null;
  }

  /** Who sets up the firm's backups: the Owner, or a Manager the Owner handed the job to. */
  backupSetup(customer: string): { handed: 'manager' | null; by: string; at: string } {
    const v = this.setting(`backup_setup:${customer}`);
    return v ? JSON.parse(v) : { handed: null, by: '', at: '' };
  }

  setBackupSetup(customer: string, handed: 'manager' | null, by: string) {
    this.setSetting(`backup_setup:${customer}`, JSON.stringify({ handed, by, at: new Date().toISOString() }));
  }

  /** The Google Drive connection: the refresh token stays here and is never sent to a screen. */
  /**
   * Ask Stockwell: counts one question for this customer today (India's date) and says whether it is within the day's
   * allowance. Only the count is kept, never the question; yesterday's counts are cleared.
   */
  /**
   * Counts a question against the firm's day. A Billing operator (staff) may use at most half the day's questions,
   * and never the last quarter, which is kept for the Owner and Managers.
   */
  askToday(customer: string, day: string, limit: number, asker?: { id: string; staff: boolean }): { ok: boolean; used: number; mine?: boolean } {
    this.sql.exec(`DELETE FROM settings WHERE key LIKE 'ask_count:%' AND key NOT LIKE ?`, `ask_count:${day}:%`);
    const key = `ask_count:${day}:${customer}`;
    const used = Number(this.setting(key) ?? 0);
    if (used >= limit) return { ok: false, used };
    let personKey = '';
    if (asker?.staff) {
      personKey = `ask_count:${day}:${customer}:u:${asker.id}`;
      const mine = Number(this.setting(personKey) ?? 0);
      if (mine >= Math.max(1, Math.floor(limit / 2)) || used >= Math.max(1, Math.floor(limit * 3 / 4))) return { ok: false, used, mine: true };
      this.setSetting(personKey, String(mine + 1));
    }
    this.setSetting(key, String(used + 1));
    return { ok: true, used: used + 1 };
  }
  /** The AI model that answered last, tried first next time (some models are not on Cloudflare's free plan). */
  askModel(): string { return this.setting('ask_model') ?? ''; }
  setAskModel(model: string) { if (this.setting('ask_model') !== model) this.setSetting('ask_model', model); }

  drive(): { refresh: string; email: string; at: string; by: string } | null {
    const v = this.setting('drive');
    return v ? JSON.parse(v) : null;
  }

  setDrive(d: { refresh: string; email: string; at: string; by: string } | null) {
    this.setSetting('drive', d ? JSON.stringify(d) : null);
  }

  /** The firm's Gmail for payment emails: the address and its app password (never shown again once saved). */
  mailAccount(): { user: string; pass: string; at: string; by: string } | null {
    const v = this.setting('mail');
    return v ? JSON.parse(v) : null;
  }

  setMailAccount(m: { user: string; pass: string; at: string; by: string } | null) {
    this.setSetting('mail', m ? JSON.stringify(m) : null);
  }

  // ----- Stockwell support, and forgotten passwords -----

  /** Whether Stockwell support (the vendor console) may see the firm's logins and help with them. On unless the Owner switched it off. */
  support(): { on: boolean; by: string; at: string } {
    const v = this.setting('support');
    if (!v) return { on: true, by: '', at: '' };
    const x = JSON.parse(v) as { on: boolean; by: string; at: string };
    return { on: x.on !== false, by: x.by ?? '', at: x.at ?? '' };
  }
  setSupport(on: boolean, by: string) {
    this.setSetting('support', JSON.stringify({ on: !!on, by, at: new Date().toISOString() }));
  }

  /**
   * A 6-digit code for a forgotten password, kept here as a hash for 15 minutes. At most one a minute and five an hour
   * for one name, so nobody can flood a person's inbox. Answers the code (to be emailed), or how long to wait.
   */
  async newResetCode(name: string): Promise<{ code: string } | { wait: number }> {
    const key = `reset:${name.trim().toLowerCase().slice(0, 60)}`;
    const now = Date.now();
    this.sql.exec(`DELETE FROM settings WHERE key LIKE 'reset:%' AND CAST(json_extract(value, '$.window') AS INTEGER) < ?`, now - 3_600_000);
    const old = this.setting(key);
    const x = old ? JSON.parse(old) as { hash: string; until: number; tries: number; at: number; window: number; sent: number } : null;
    if (x && now - x.at < 60_000) return { wait: Math.ceil((60_000 - (now - x.at)) / 1000) };
    const inWindow = x && now - x.window < 3_600_000;
    if (inWindow && x!.sent >= 5) return { wait: Math.ceil((3_600_000 - (now - x!.window)) / 1000) };
    const b = new Uint32Array(1);
    crypto.getRandomValues(b);
    const code = String(b[0] % 1_000_000).padStart(6, '0');
    this.setSetting(key, JSON.stringify({ hash: await sha256(`${key}|${code}`), until: now + 15 * 60_000, tries: 0, at: now, window: inWindow ? x!.window : now, sent: inWindow ? x!.sent + 1 : 1 }));
    return { code };
  }

  /** Checks a code typed for a forgotten password: five tries, then a new code is needed. A right code is used up. */
  async useResetCode(name: string, code: string): Promise<'ok' | 'wrong' | 'expired'> {
    const key = `reset:${name.trim().toLowerCase().slice(0, 60)}`;
    const v = this.setting(key);
    if (!v) return 'expired';
    const x = JSON.parse(v) as { hash: string; until: number; tries: number };
    if (!x.hash || x.until < Date.now() || x.tries >= 5) return 'expired';
    if ((await sha256(`${key}|${String(code).replace(/\D/g, '')}`)) !== x.hash) {
      this.setSetting(key, JSON.stringify({ ...x, tries: x.tries + 1 }));
      return x.tries + 1 >= 5 ? 'expired' : 'wrong';
    }
    // Used: the hash goes, the limits on asking stay.
    this.setSetting(key, JSON.stringify({ ...x, hash: '', until: 0 }));
    return 'ok';
  }

  /** People who asked for help with a forgotten password (no email to send a code to): the Owner and support see them. */
  passwordHelp(): { name: string; at: string }[] {
    const v = this.setting('password_help');
    const list = v ? JSON.parse(v) as { name: string; at: string }[] : [];
    return list.filter((h) => Date.now() - Date.parse(h.at) < 14 * 86_400_000);
  }
  askPasswordHelp(name: string) {
    const n = name.trim().slice(0, 60);
    const list = this.passwordHelp().filter((h) => h.name.toLowerCase() !== n.toLowerCase());
    list.unshift({ name: n, at: new Date().toISOString() });
    this.setSetting('password_help', JSON.stringify(list.slice(0, 20)));
  }
  passwordHelped(name: string) {
    const list = this.passwordHelp();
    const left = list.filter((h) => h.name.toLowerCase() !== name.trim().toLowerCase());
    if (left.length !== list.length) this.setSetting('password_help', left.length ? JSON.stringify(left) : null);
  }

  private get sql() { return this.ctx.storage.sql; }

  list(customer?: string): DirectoryCompany[] {
    const rows = customer
      ? this.sql.exec(`SELECT id, name, customer, created_at FROM companies WHERE state='ready' AND customer=? ORDER BY id`, customer)
      : this.sql.exec(`SELECT id, name, customer, created_at FROM companies WHERE state='ready' ORDER BY id`);
    return rows.toArray() as unknown as DirectoryCompany[];
  }

  /** Companies still being made (a big one moving up in parts), of one customer. */
  creating(customer: string): DirectoryCompany[] {
    return this.sql.exec(`SELECT id, name, customer, created_at FROM companies WHERE state='creating' AND customer=? ORDER BY id`, customer).toArray() as unknown as DirectoryCompany[];
  }

  has(id: string): boolean {
    return this.sql.exec(`SELECT 1 FROM companies WHERE id=? AND state='ready'`, id).toArray().length > 0;
  }

  /** The customer a company belongs to, or null. */
  customerOf(companyId: string): string | null {
    const r = this.sql.exec(`SELECT customer FROM companies WHERE id=?`, companyId).toArray()[0];
    return r ? String(r.customer) : null;
  }

  private customerRow(id: string): Customer | null {
    const r = this.sql.exec(`SELECT id, name, plan, status, max_companies, max_users, valid_until, created_at FROM customers WHERE id=?`, id).toArray()[0];
    return (r as unknown as Customer) ?? null;
  }

  /** The licence of the customer that owns this company. A company not in the directory gets none. */
  licenceFor(companyId: string): Licence | null {
    const cust = this.customerOf(companyId);
    const c = cust ? this.customerRow(cust) : null;
    if (!c) return null;
    const moved = this.setting('moved_to');
    return moved ? { ...licenceOf(c), moved_to: moved } : licenceOf(c);
  }

  // ----- moving this whole copy to another Cloudflare account (relocate.ts) -----

  /** The address this copy moved to, or null while it is the live one. */
  movedTo(): string | null { return this.setting('moved_to'); }
  setMovedTo(url: string | null) { this.setSetting('moved_to', url); }

  /** Every row of the directory's tables that belongs to the firm (not passes that last minutes, nor today's counts). */
  relocateExport(): Record<string, { columns: string[]; rows: unknown[][] }> {
    const out: Record<string, { columns: string[]; rows: unknown[][] }> = {};
    for (const t of RELOCATE_TABLES) {
      const columns = this.sql.exec(`PRAGMA table_info(${t})`).toArray().map((r) => String(r.name));
      const where = t === 'settings' ? ` WHERE ${TRANSIENT_SETTINGS}` : '';
      const rows = this.sql.exec(`SELECT ${columns.join(', ')} FROM ${t}${where} ORDER BY rowid`).toArray().map((r) => columns.map((c) => r[c] as unknown));
      out[t] = { columns, rows };
    }
    return out;
  }

  /** Puts an exported directory into this one, which must have no companies yet. Companies come in as 'creating'. */
  relocateImport(tables: Record<string, { columns: string[]; rows: unknown[][] }>) {
    if ((this.sql.exec(`SELECT COUNT(*) AS n FROM companies`).one() as { n: number }).n) fail('This Stockwell already has companies, so another copy cannot be moved into it.');
    this.ctx.storage.transactionSync(() => {
      for (const t of [...RELOCATE_TABLES].reverse()) this.sql.exec(`DELETE FROM ${t}`);
      for (const t of RELOCATE_TABLES) {
        const d = tables[t];
        if (!d) continue;
        const here = new Set(this.sql.exec(`PRAGMA table_info(${t})`).toArray().map((r) => String(r.name)));
        for (const c of d.columns) if (!here.has(c) || !/^[a-z_]+$/.test(c)) fail(`The moved directory has a column this Stockwell does not know (${t}.${c}).`);
        for (const r of d.rows) {
          const vals = t === 'companies' ? d.columns.map((c, i) => (c === 'state' ? 'creating' : r[i])) : r;
          this.sql.exec(`INSERT INTO ${t} (${d.columns.join(', ')}) VALUES (${d.columns.map(() => '?').join(', ')})`, ...(vals as (string | number | null)[]));
        }
      }
    });
  }

  /** Rows and a fingerprint of each directory table, to prove a move brought everything (companies' state left out). */
  async relocateCheck(): Promise<Record<string, { rows: number; hash: string }>> {
    const x = this.relocateExport();
    const out: Record<string, { rows: number; hash: string }> = {};
    for (const [t, d] of Object.entries(x)) {
      const si = t === 'companies' ? d.columns.indexOf('state') : -1;
      const rows = si >= 0 ? d.rows.map((r) => r.filter((_, i) => i !== si)) : d.rows;
      out[t] = { rows: rows.length, hash: await sha256(JSON.stringify(rows)) };
    }
    return out;
  }

  private ensureMain() {
    if (!this.customerRow(MAIN_CUSTOMER)) {
      this.sql.exec(`INSERT INTO customers (id, name, plan, created_at) VALUES (?, 'Own firm', 'unlimited', ?)`, MAIN_CUSTOMER, new Date().toISOString());
    }
  }

  /** Holds the next company number while the company is being made, so two at once never get the same one. */
  reserve(name: string, customer = MAIN_CUSTOMER): string {
    if (customer === MAIN_CUSTOMER) this.ensureMain();
    const c = this.customerRow(customer) ?? fail('That customer was not found.');
    const lic = licenceOf(c);
    if (lic.state !== 'ok') fail(lic.state === 'paused' ? 'This Stockwell account is paused, so no new company can be made.' : 'The plan has ended, so no new company can be made. The books can still be seen and taken out.');
    const clean = name.trim().toLowerCase();
    if (clean && this.sql.exec(`SELECT 1 FROM companies WHERE lower(name)=? AND customer=?`, clean, customer).toArray().length) {
      fail(`There is already a company called "${name.trim()}".`);
    }
    if (c.max_companies !== null) {
      const n = (this.sql.exec(`SELECT COUNT(*) AS n FROM companies WHERE customer=?`, customer).one() as { n: number }).n;
      if (n >= c.max_companies) fail(`The plan allows ${c.max_companies} ${c.max_companies === 1 ? 'company' : 'companies'}. Ask to raise the limit to make another.`);
    }
    const row = this.sql.exec(`SELECT MAX(CAST(id AS INTEGER)) AS m FROM companies`).one() as { m: number | null };
    const id = String(row.m ? row.m + 1 : FIRST_ID);
    if (Number(id) > 999999) fail('No more company numbers are free.');
    this.sql.exec(`INSERT INTO companies (id, name, customer, created_at, state) VALUES (?, ?, ?, ?, 'creating')`, id, name.trim(), customer, new Date().toISOString());
    return id;
  }

  ready(id: string, name: string) {
    this.sql.exec(`UPDATE companies SET state='ready', name=? WHERE id=?`, name, id);
  }

  /** A company that could not be made is let go, so its number is used again. */
  release(id: string) {
    this.sql.exec(`DELETE FROM companies WHERE id=? AND state='creating'`, id);
  }

  rename(id: string, name: string) {
    this.sql.exec(`UPDATE companies SET name=? WHERE id=?`, name, id);
  }

  // ----- keys for the office PC's copies -----

  async addCopyKey(customer: string, label: string, by = ''): Promise<{ id: number; key: string }> {
    const name = (typeof label === 'string' ? label.trim() : '').slice(0, 60) || 'Office PC';
    if ((this.sql.exec(`SELECT COUNT(*) AS n FROM copy_keys WHERE customer=?`, customer).one() as { n: number }).n >= 10) fail('There are already 10 PC copy keys. Remove one first.');
    const key = `swc_${[...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
    this.sql.exec(`INSERT INTO copy_keys (customer, label, hash, created_at, made_by) VALUES (?, ?, ?, ?, ?)`, customer, name, await sha256(key), new Date().toISOString(), String(by).slice(0, 60));
    const id = (this.sql.exec(`SELECT last_insert_rowid() AS id`).one() as { id: number }).id;
    return { id, key };
  }

  copyKeys(customer: string): { id: number; label: string; created_at: string; last_used: string; made_by: string }[] {
    return this.sql.exec(`SELECT id, label, created_at, last_used, made_by FROM copy_keys WHERE customer=? ORDER BY id`, customer).toArray() as never;
  }

  removeCopyKey(customer: string, id: number) {
    this.sql.exec(`DELETE FROM copy_keys WHERE customer=? AND id=?`, customer, id);
  }

  // ----- linking an office PC with a short code (instead of copying a key by hand) -----

  /** A one-use code, good for 15 minutes, that an office PC trades for its own copy key. */
  newLinkCode(customer: string, by: string): { code: string; until: string } {
    const now = Date.now();
    this.sql.exec(`DELETE FROM settings WHERE key LIKE 'link:%' AND CAST(json_extract(value, '$.until') AS INTEGER) < ?`, now);
    let code = '';
    do {
      const b = new Uint32Array(2);
      crypto.getRandomValues(b);
      code = String(b[0] % 100_000_000).padStart(8, '0');
    } while (this.setting(`link:${code}`));
    const until = now + 15 * 60_000;
    this.setSetting(`link:${code}`, JSON.stringify({ customer, by, until }));
    return { code, until: new Date(until).toISOString() };
  }

  /**
   * The office PC brings the code: a right one gives that PC its copy key (once). Wrong codes are counted for the
   * whole service: after 20 in 15 minutes every waiting code is cancelled, so guessing one is hopeless.
   */
  async claimLinkCode(raw: string, label: string): Promise<{ key: string; pc?: string } | { error: string }> {
    const code = String(raw ?? '').replace(/\D/g, '');
    const now = Date.now();
    const fails = JSON.parse(this.setting('link_fails') ?? '{"n":0,"since":0}') as { n: number; since: number };
    if (now - fails.since > 15 * 60_000) { fails.n = 0; fails.since = now; }
    const v = code.length === 8 ? this.setting(`link:${code}`) : null;
    const x = v ? (JSON.parse(v) as { customer: string; by: string; until: number }) : null;
    if (!x || x.until < now) {
      fails.n++;
      this.setSetting('link_fails', JSON.stringify(fails));
      if (fails.n >= 20) this.sql.exec(`DELETE FROM settings WHERE key LIKE 'link:%'`);
      return { error: 'That code is not right, or it is more than 15 minutes old. Make a new one in Stockwell Cloud (Backup → Link an office PC).' };
    }
    this.setSetting(`link:${code}`, null);
    // The same Windows PC linked again (named after the computer) replaces its old key instead of adding a row.
    const name = String(label ?? '').trim().slice(0, 60);
    if (/ \(Windows app\)$/.test(name)) this.sql.exec(`DELETE FROM copy_keys WHERE customer=? AND label=?`, x.customer, name);
    const made = await this.addCopyKey(x.customer, label, x.by);
    const pc = await this.copyKeyMark(made.key);
    return { key: made.key, ...(pc ? { pc } : {}) };
  }

  /**
   * A PC copy key's own letter (its mark in that PC's offline bill numbers: SXA/2026-27/1), or null. Given on first
   * ask: the first letter no other key of the customer has (a PC linked again usually gets its old letter back).
   */
  async copyKeyMark(key: string): Promise<string | null> {
    if (typeof key !== 'string' || !/^swc_[0-9a-f]{48}$/.test(key)) return null;
    const r = this.sql.exec(`SELECT id, customer, mark FROM copy_keys WHERE hash=?`, await sha256(key)).toArray()[0];
    if (!r) return null;
    if (r.mark) return String(r.mark);
    const used = new Set(this.sql.exec(`SELECT mark FROM copy_keys WHERE customer=? AND id<>?`, r.customer, r.id).toArray().map((x) => String(x.mark)));
    const mark = 'ABCDEFGHJKLMNPQRSTUVWYZ'.split('').find((l) => !used.has(l)) ?? null;
    if (mark) this.sql.exec(`UPDATE copy_keys SET mark=? WHERE id=?`, mark, r.id);
    return mark;
  }

  /** The customer a PC copy key belongs to (and notes its use), or null. A paused customer gets nothing. */
  async copyKeyCustomer(key: string): Promise<string | null> {
    if (typeof key !== 'string' || !/^swc_[0-9a-f]{48}$/.test(key)) return null;
    const r = this.sql.exec(`SELECT id, customer, last_used FROM copy_keys WHERE hash=?`, await sha256(key)).toArray()[0];
    if (!r) return null;
    const c = this.customerRow(String(r.customer));
    if (!c || licenceOf(c).state === 'paused') return null;
    // Noted at most every 10 minutes: the PC asks for the bill numbers every minute, and each write costs.
    const now = new Date();
    if (!r.last_used || now.getTime() - Date.parse(String(r.last_used)) >= 10 * 60_000) this.sql.exec(`UPDATE copy_keys SET last_used=? WHERE id=?`, now.toISOString(), r.id);
    return String(r.customer);
  }

  // ----- the service's own controls (behind the service key; see worker.ts) -----

  customers(): (Customer & { companies: DirectoryCompany[] })[] {
    this.ensureMain();
    const all = this.sql.exec(`SELECT id, name, plan, status, max_companies, max_users, valid_until, created_at FROM customers ORDER BY created_at, id`).toArray() as unknown as Customer[];
    return all.map((c) => ({ ...c, companies: this.list(c.id) }));
  }

  private checkTerms(t: Partial<Customer>) {
    if (t.name !== undefined && (typeof t.name !== 'string' || !t.name.trim() || t.name.length > 100)) fail('Give the customer a name (up to 100 letters).');
    if (t.plan !== undefined && (typeof t.plan !== 'string' || !/^[a-z0-9-]{1,30}$/.test(t.plan))) fail('A plan is a short name in small letters, like "basic".');
    if (t.status !== undefined && !['active', 'paused'].includes(t.status)) fail('Status is active or paused.');
    for (const k of ['max_companies', 'max_users'] as const) {
      const v = t[k];
      if (v !== undefined && v !== null && !(Number.isInteger(v) && v >= 1 && v <= 1000)) fail(`${k} is a whole number from 1 to 1000, or null for no limit.`);
    }
    if (t.valid_until !== undefined && t.valid_until !== '' && !(typeof t.valid_until === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.valid_until) && realDate(t.valid_until))) {
      fail('valid_until is a date (YYYY-MM-DD), or empty for no end.');
    }
  }

  addCustomer(t: Partial<Customer> & { id: string; name: string }): Customer {
    if (typeof t.id !== 'string' || !CUSTOMER_ID.test(t.id)) fail('A customer id is 2 to 40 small letters, digits or dashes.');
    if (this.customerRow(t.id)) fail('That customer id is already used.');
    this.checkTerms(t);
    this.sql.exec(`INSERT INTO customers (id, name, plan, status, max_companies, max_users, valid_until, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      t.id, t.name.trim(), t.plan ?? 'basic', t.status ?? 'active', t.max_companies ?? null, t.max_users ?? null, t.valid_until ?? '', new Date().toISOString());
    return this.customerRow(t.id)!;
  }

  setTerms(id: string, t: Partial<Customer>): Customer {
    if (!this.customerRow(id)) fail('That customer was not found.');
    this.checkTerms(t);
    for (const k of ['name', 'plan', 'status', 'max_companies', 'max_users', 'valid_until'] as const) {
      if (t[k] !== undefined) this.sql.exec(`UPDATE customers SET ${k}=? WHERE id=?`, k === 'name' ? String(t.name).trim() : t[k] ?? null, id);
    }
    return this.customerRow(id)!;
  }

  /** A customer with no companies (one just added by mistake) can be taken out. */
  removeCustomer(id: string) {
    if (id === MAIN_CUSTOMER) fail('The own firm cannot be removed.');
    if (this.list(id).length || this.sql.exec(`SELECT 1 FROM companies WHERE customer=?`, id).toArray().length) fail('This customer still has companies.');
    this.sql.exec(`DELETE FROM customers WHERE id=?`, id);
  }
}
