// A company's whole books as one portable file (".swbk"): made in the cloud (nightly backups, a download for
// the Owner, the office PC's hourly copy) and on the PC (moving the books up to the cloud), and brought back
// on either. The same code runs on both database drivers.
//
// File layout: "SWBK" · 1 byte kind (0 = packed only, 1 = locked with a backup key) · for kind 1, 16 bytes salt
// and 12 bytes IV · then the gzip of the snapshot's JSON (for kind 1, sealed with AES-256-GCM; the header is
// bound in as additional data, so changing any byte is caught).
import { pauseTotals, TOTALS_TABLES } from './totals';
import type { SqlDb } from './sql/types';
import { BooksError, VOUCHER_TYPES, type VoucherType } from './books';

export const SNAPSHOT_FORMAT = 'stockwell-books';
export const SNAPSHOT_VERSION = 1;

export interface Snapshot {
  format: typeof SNAPSHOT_FORMAT;
  version: number;
  /** The Stockwell version that made it. */
  app: string;
  made_at: string;
  company: { id: string; name: string };
  tables: Record<string, { columns: string[]; rows: unknown[][] }>;
  /** SHA-256 (hex) of the tables as written, in a file that is not locked ("Download the books"): a file changed by
   *  hand afterwards is refused. Older Stockwells ignore it; a file without it is still read. */
  check?: string;
}

/** Kept out of a snapshot: logins in use and wrong-password counts belong to one running server. (Tables of
 *  SQLite itself, Cloudflare's own (_cf_) and the local test runtime's (__) are never part of the books.) */
/** Totals worked out from the vouchers (totals.ts) are left out too, and made again after a restore. */
// offline_secrets: each login's offline secret (see offlineKey.ts) never leaves the books it was made in.
const LEFT_OUT = new Set(['sessions', 'login_failures', 'offline_secrets', ...TOTALS_TABLES]);
const fail = (msg: string): never => { throw new BooksError(msg); };

function bookTables(db: SqlDb): string[] {
  return (db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' AND name NOT GLOB '__*' ORDER BY name`).all() as { name: string }[])
    .map((t) => t.name).filter((n) => !LEFT_OUT.has(n));
}
const columnsOf = (db: SqlDb, table: string) => (db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map((c) => c.name);
const parentsOf = (db: SqlDb, table: string) => (db.prepare(`PRAGMA foreign_key_list("${table}")`).all() as { table: string; from: string; to: string }[]);

/** Tables in an order where every table comes after the ones it points to. */
function parentFirst(db: SqlDb, tables: string[]): string[] {
  const set = new Set(tables);
  const done: string[] = [];
  const seen = new Set<string>();
  const visit = (t: string, path: string[]) => {
    if (seen.has(t)) return;
    if (path.includes(t)) fail(`The books' tables point at each other in a circle (${[...path, t].join(' → ')}).`);
    for (const p of parentsOf(db, t)) if (p.table !== t && set.has(p.table)) visit(p.table, [...path, t]);
    seen.add(t);
    done.push(t);
  };
  for (const t of tables) visit(t, []);
  return done;
}

/** leaveOut: tables a reader of this copy would not know (an office PC on an older Windows app). */
export function takeSnapshot(db: SqlDb, meta: { app: string; company: { id: string; name: string } }, leaveOut: string[] = []): Snapshot {
  const tables: Snapshot['tables'] = {};
  // One transaction, so a save in the middle cannot give a half-old, half-new copy.
  db.transaction(() => {
    for (const t of bookTables(db)) {
      if (leaveOut.includes(t)) continue;
      const columns = columnsOf(db, t);
      const rows = (db.prepare(`SELECT ${columns.map((c) => `"${c}"`).join(', ')} FROM "${t}" ORDER BY rowid`).all() as Record<string, unknown>[])
        .map((r) => columns.map((c) => {
          const v = r[c];
          if (v instanceof Uint8Array || v instanceof ArrayBuffer) fail(`Table ${t} holds binary data, which a backup cannot carry yet.`);
          return typeof v === 'bigint' ? Number(v) : v;
        }));
      tables[t] = { columns, rows };
    }
  })();
  return { format: SNAPSHOT_FORMAT, version: SNAPSHOT_VERSION, app: meta.app, made_at: new Date().toISOString(), company: meta.company, tables };
}

/** Checks a snapshot's shape before anything is changed. */
export function checkSnapshot(s: unknown): Snapshot {
  const x = s as Snapshot;
  if (!x || typeof x !== 'object' || x.format !== SNAPSHOT_FORMAT) fail('This is not a Stockwell backup.');
  if (typeof x.version !== 'number' || x.version > SNAPSHOT_VERSION) fail('This backup was made by a newer Stockwell. Update Stockwell first.');
  if (!x.tables || typeof x.tables !== 'object') fail('The backup is damaged (no tables).');
  for (const [t, d] of Object.entries(x.tables)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(t)) fail(`The backup is damaged (table "${t.slice(0, 40)}").`);
    if (!Array.isArray(d?.columns) || !Array.isArray(d?.rows)) fail(`The backup is damaged (table ${t}).`);
    for (const c of d.columns) if (typeof c !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(c)) fail(`The backup is damaged (a column of ${t}).`);
    for (const r of d.rows) {
      if (!Array.isArray(r) || r.length !== d.columns.length) fail(`The backup is damaged (a row of ${t}).`);
      for (const v of r) if (v !== null && !['string', 'number'].includes(typeof v)) fail(`The backup is damaged (a value in ${t}).`);
    }
  }
  if (!x.tables.company?.rows.length) fail('The backup has no company details.');
  return x;
}

/** One part of a restore: some rows of one table, in the order they must go in. */
export interface RestorePiece { t: string; columns: string[]; rows: unknown[][] }

/**
 * Checks a snapshot against these books and lays out its rows in the order a restore puts them in (parents first),
 * in parts of at most `size` rows. The books must already have this version's tables (setupBooks); a column the
 * snapshot lacks takes its default, and one the books lack means the backup is from a newer Stockwell.
 */
export function restorePlan(db: SqlDb, input: unknown, size = Infinity): { pieces: RestorePiece[]; counts: Record<string, number>; rows: number } {
  const snap = checkSnapshot(input);
  const here = new Set(bookTables(db));
  for (const t of Object.keys(snap.tables)) {
    if (LEFT_OUT.has(t)) continue;
    if (!here.has(t)) fail(`The backup has a table this Stockwell does not know (${t}). Update Stockwell first.`);
    const cols = new Set(columnsOf(db, t));
    for (const c of snap.tables[t].columns) if (!cols.has(c)) fail(`The backup has a column this Stockwell does not know (${t}.${c}). Update Stockwell first.`);
  }
  checkReferences(db, snap, here);
  checkBalanced(snap);
  const pieces: RestorePiece[] = [];
  const counts: Record<string, number> = {};
  let rows = 0;
  for (const t of parentFirst(db, [...here])) {
    const d = snap.tables[t];
    counts[t] = d?.rows.length ?? 0;
    if (!d?.rows.length) continue;
    const ordered = selfParentsFirst(db, t, d);
    for (let i = 0; i < ordered.length; i += size) pieces.push({ t, columns: d.columns, rows: ordered.slice(i, i + size) });
    rows += ordered.length;
  }
  return { pieces, counts, rows };
}

/** Every row that points at another row (a voucher's party, a line's voucher) finds it in the backup itself, as the
 *  database would insist on a restore. Checked in memory, so a backup can be proved sound without writing it. */
function checkReferences(db: SqlDb, snap: Snapshot, here: Set<string>) {
  const keysOf = new Map<string, Set<unknown>>();
  const keys = (t: string, col: string) => {
    const k = `${t}.${col}`;
    let set = keysOf.get(k);
    if (!set) {
      const d = snap.tables[t];
      const i = d ? d.columns.indexOf(col) : -1;
      set = new Set(d && i >= 0 ? d.rows.map((r) => r[i]) : []);
      keysOf.set(k, set);
    }
    return set;
  };
  for (const t of here) {
    const d = snap.tables[t];
    if (!d?.rows.length) continue;
    for (const fk of parentsOf(db, t)) {
      const i = d.columns.indexOf(fk.from);
      if (i < 0 || !here.has(fk.table)) continue;
      const parent = keys(fk.table, fk.to ?? 'id');
      for (const r of d.rows) {
        if (r[i] !== null && !parent.has(r[i])) fail(`The backup is damaged (${t}.${fk.from} = ${String(r[i]).slice(0, 20)} points at a ${fk.table} row that is not there).`);
      }
    }
  }
}

/** Every voucher's entries add up to nothing (debits = credits), as the books insist on every save: a file whose
 *  amounts were changed by hand is refused, not brought in as books that do not add up. Checked in memory. */
function checkBalanced(snap: Snapshot) {
  const v = snap.tables.vouchers, e = snap.tables.entries;
  if (!v || !e) return;
  const [vid, vtype, vcan, vnum] = ['id', 'type', 'cancelled', 'number'].map((c) => v.columns.indexOf(c));
  const [evid, eamt] = ['voucher_id', 'amount'].map((c) => e.columns.indexOf(c));
  if (vid < 0 || evid < 0 || eamt < 0) return;
  const sum = new Map<unknown, number>();
  for (const r of e.rows) sum.set(r[evid], (sum.get(r[evid]) ?? 0) + Number(r[eamt]));
  const off: string[] = [];
  for (const r of v.rows) {
    const t = VOUCHER_TYPES[String(r[vtype]) as VoucherType];
    // Cancelled vouchers and memorandum ones are outside the books (Tally's may not balance).
    if ((vcan >= 0 && Number(r[vcan])) || t?.memo) continue;
    if ((sum.get(r[vid]) ?? 0) !== 0) off.push(String(vnum >= 0 ? r[vnum] : r[vid]));
  }
  if (off.length) fail(`The backup is damaged or was changed by hand: the debits and credits of ${off.length > 1 ? `${off.length} vouchers` : 'voucher'} ${off.slice(0, 5).join(', ')}${off.length > 5 ? '…' : ''} do not match. Nothing was brought in.`);
}

/** Empties the books for a restore: running totals off, logins in use out, then every table, children first. */
export function restoreBegin(db: SqlDb) {
  pauseTotals(db);
  // Logins in use point at users, so they go first.
  for (const t of ['sessions', 'login_failures']) if (columnsOf(db, t).length) db.prepare(`DELETE FROM "${t}"`).run();
  for (const t of [...parentFirst(db, bookTables(db))].reverse()) db.prepare(`DELETE FROM "${t}"`).run();
}

/** Puts one part's rows in. */
export function restorePiece(db: SqlDb, p: RestorePiece): number {
  const ins = db.prepare(`INSERT INTO "${p.t}" (${p.columns.map((c) => `"${c}"`).join(', ')}) VALUES (${p.columns.map(() => '?').join(', ')})`);
  for (const r of p.rows) ins.run(...r);
  return p.rows.length;
}

/** After the last part: every table holds exactly the rows the backup had. */
export function restoreCheck(db: SqlDb, counts: Record<string, number>) {
  for (const t of bookTables(db)) {
    const want = counts[t] ?? 0;
    const got = (db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get() as { n: number }).n;
    if (got !== want) fail(`The backup did not come back whole (${t}: ${got} of ${want} rows).`);
  }
}

/**
 * Replaces everything in these books with the snapshot. All or nothing: on any problem the books stay as they
 * were. (Stockwell Cloud moves a big company up in parts instead; see the company object.)
 */
export function restoreSnapshot(db: SqlDb, input: unknown): { tables: number; rows: number } {
  const plan = restorePlan(db, input);
  db.transaction(() => {
    restoreBegin(db);
    for (const p of plan.pieces) restorePiece(db, p);
    restoreCheck(db, plan.counts);
  })();
  return { tables: Object.keys(checkSnapshot(input).tables).length, rows: plan.rows };
}

/** The numbers a restore must give back, worked out from the backup itself without writing anything. */
export function snapshotFingerprint(input: unknown): Record<string, number> {
  const snap = checkSnapshot(input);
  const count = (t: string) => snap.tables[t]?.rows.length ?? 0;
  const amounts = (() => {
    const e = snap.tables.entries;
    const i = e ? e.columns.indexOf('amount') : -1;
    let dr = 0, cr = 0;
    if (e && i >= 0) for (const r of e.rows) { const a = Number(r[i]); if (a > 0) dr += a; else cr += a; }
    return { dr, cr };
  })();
  return { vouchers: count('vouchers'), entries: count('entries'), debits: amounts.dr, credits: amounts.cr, inventory: count('inventory'), ledgers: count('ledgers'), items: count('items'), users: count('users') };
}

/** Rows of a table that points at itself (a group inside a group), parents first, so every row's parent exists. */
function selfParentsFirst(db: SqlDb, table: string, d: { columns: string[]; rows: unknown[][] }): unknown[][] {
  const self = parentsOf(db, table).filter((p) => p.table === table);
  if (!self.length) return d.rows;
  const out: unknown[][] = [];
  const placed = new Set<unknown>();
  const keys = self.map((p) => ({ from: d.columns.indexOf(p.from), to: d.columns.indexOf(p.to ?? 'id') }));
  let left = d.rows;
  while (left.length) {
    const next: unknown[][] = [];
    for (const r of left) {
      if (keys.every((k) => k.from < 0 || r[k.from] === null || placed.has(r[k.from]))) {
        out.push(r);
        for (const k of keys) if (k.to >= 0) placed.add(r[k.to]);
      } else next.push(r);
    }
    if (next.length === left.length) fail(`The backup is damaged (${table} rows point at rows that are not there).`);
    left = next;
  }
  return out;
}

// ----- packing: gzip, and with a backup key, AES-256-GCM -----

const MAGIC = [0x53, 0x57, 0x42, 0x4b]; // "SWBK"
const enc = new TextEncoder();

async function squeeze(data: Uint8Array, how: 'compress' | 'decompress'): Promise<Uint8Array> {
  const stream = new Blob([data as unknown as ArrayBuffer]).stream().pipeThrough(how === 'compress' ? new CompressionStream('gzip') : new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A backup key is long and random (made by newBackupKey): it is kept by the owner, never in the books. */
export function checkBackupKey(key: string) {
  if (typeof key !== 'string' || key.replace(/[\s-]/g, '').length < 24) fail('The backup key must be at least 24 letters and digits.');
}
const keyText = (key: string) => key.replace(/[\s-]/g, '').toUpperCase();

async function aesKey(key: string, salt: Uint8Array, use: 'encrypt' | 'decrypt') {
  const base = await crypto.subtle.importKey('raw', enc.encode(keyText(key)), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: salt as BufferSource, info: enc.encode('stockwell-backup-v1') }, base, { name: 'AES-GCM', length: 256 }, false, [use]);
}

/** A new backup key: 160 random bits as 32 letters and digits, in groups of 4 for writing down. */
export function newBackupKey(): string {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0, 1: easy to read back from paper
  const b = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(b, (x) => A[x & 31]).join('').replace(/(.{4})(?=.)/g, '$1-');
}

const sha256 = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text))), (b) => b.toString(16).padStart(2, '0')).join('');

/** check: put a checksum of the tables in (a file that is not locked, given to people: "Download the books"). */
export async function packSnapshot(snap: Snapshot, key?: string, o: { check?: boolean } = {}): Promise<Uint8Array> {
  const json = o.check && !key ? JSON.stringify({ ...snap, check: await sha256(JSON.stringify(snap.tables)) }) : JSON.stringify(snap);
  const body = await squeeze(enc.encode(json), 'compress');
  if (!key) return concat(new Uint8Array([...MAGIC, 0]), body);
  checkBackupKey(key);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const head = concat(new Uint8Array([...MAGIC, 1]), salt);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: head as BufferSource }, await aesKey(key, salt, 'encrypt'), body as BufferSource));
  return concat(head, iv, sealed);
}

/** Whether a packed backup needs a key to open. */
export function isLocked(bytes: Uint8Array): boolean {
  if (bytes.length < 5 || MAGIC.some((m, i) => bytes[i] !== m)) fail('This is not a Stockwell backup file (.swbk).');
  if (bytes[4] > 1) fail('This backup was made by a newer Stockwell. Update Stockwell first.');
  return bytes[4] === 1;
}

export async function unpackSnapshot(bytes: Uint8Array, key?: string): Promise<Snapshot> {
  let body: Uint8Array;
  if (isLocked(bytes)) {
    if (!key) fail('This backup is locked. Type its backup key.');
    checkBackupKey(key!);
    if (bytes.length < 5 + 16 + 12 + 16) fail('The backup file is cut short.');
    const head = bytes.subarray(0, 21);
    const iv = bytes.subarray(21, 33);
    try {
      body = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv as BufferSource, additionalData: head as BufferSource }, await aesKey(key!, bytes.subarray(5, 21), 'decrypt'), bytes.subarray(33) as BufferSource));
    } catch {
      return fail('Wrong backup key, or the file was changed or damaged.');
    }
  } else body = bytes.subarray(5);
  let text: string;
  try { text = new TextDecoder().decode(await squeeze(body, 'decompress')); } catch { return fail('The backup file is damaged (cannot unpack it).'); }
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return fail('The backup file is damaged (not readable).'); }
  const check = (parsed as Snapshot | null)?.check;
  if (typeof check === 'string' && check !== await sha256(JSON.stringify((parsed as Snapshot).tables))) fail('The backup file was changed after Stockwell made it, so it is not brought in. Use the file as it was downloaded.');
  return checkSnapshot(parsed);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** The numbers that must match after a restore: a quick proof the books came back whole. */
export function fingerprint(db: SqlDb): Record<string, number> {
  const one = (sql: string) => Number((db.prepare(sql).get() as { n: number | null }).n ?? 0);
  return {
    vouchers: one(`SELECT COUNT(*) n FROM vouchers`),
    entries: one(`SELECT COUNT(*) n FROM entries`),
    debits: one(`SELECT SUM(CASE WHEN amount>0 THEN amount ELSE 0 END) n FROM entries`),
    credits: one(`SELECT SUM(CASE WHEN amount<0 THEN amount ELSE 0 END) n FROM entries`),
    inventory: one(`SELECT COUNT(*) n FROM inventory`),
    ledgers: one(`SELECT COUNT(*) n FROM ledgers`),
    items: one(`SELECT COUNT(*) n FROM items`),
    users: one(`SELECT COUNT(*) n FROM users`),
  };
}

/** A login row as copied between companies (same name, password and two-step). */
export interface UserCopy { name: string; role: string; salt: string; hash: string; active: number; totp_secret?: string; totp_step?: number; recovery?: string; manager?: number }
export const USER_COPY_COLUMNS = 'name, role, salt, hash, active, totp_secret, totp_step, recovery, manager';

export function copyUsers(db: SqlDb, users: UserCopy[]) {
  const ins = db.prepare(`INSERT INTO users (${USER_COPY_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const u of users) ins.run(u.name, u.role, u.salt, u.hash, u.active, u.totp_secret ?? '', u.totp_step ?? 0, u.recovery ?? '[]', u.manager ?? 0);
}

/**
 * Fills a just-made company with a backup's books, under the name chosen for it. The person bringing it in keeps
 * a way in: when the backup has no login of that name, theirs is added (as an Owner); a backup with no logins
 * at all (a PC that never turned them on) gets the logins of the company it was brought in from.
 */
export function bringIn(db: SqlDb, snap: Snapshot, o: { name: string; importer?: UserCopy | null; usersFrom?: UserCopy[] }): { name: string; addedLogin: boolean } {
  let r = { name: o.name, addedLogin: false };
  db.transaction(() => {
    restoreSnapshot(db, snap);
    r = finishBringIn(db, o);
  })();
  return r;
}

/** After the rows are in: the company's new name, and logins (the backup's own, else those of the company it was
 *  brought in from, and the person bringing it in as an Owner if the backup has no login of that name). */
export function finishBringIn(db: SqlDb, o: { name: string; importer?: UserCopy | null; usersFrom?: UserCopy[] }): { name: string; addedLogin: boolean } {
  let added = false;
  db.prepare(`UPDATE company SET name=?`).run(o.name);
  const n = (db.prepare(`SELECT COUNT(*) AS n FROM users`).get() as { n: number }).n;
  // Someone who is not an Owner (a Manager) brings it in: the logins come from the company they are in, never from
  // the file, so an edited backup cannot make them an Owner.
  const notOwner = !!o.importer && (o.importer.role !== 'owner' || !!o.importer.manager);
  if (notOwner && o.usersFrom?.length) {
    db.prepare(`DELETE FROM users`).run();
    copyUsers(db, o.usersFrom);
  } else if (!n && o.usersFrom?.length) copyUsers(db, o.usersFrom);
  else if (o.importer && !db.prepare(`SELECT 1 FROM users WHERE name=?`).get(o.importer.name)) {
    copyUsers(db, [{ ...o.importer, role: 'owner', active: 1, manager: 0 }]);
    added = true;
  }
  return { name: o.name, addedLogin: added };
}

/** A name for a brought-in company that is not already used. */
export function freeName(wanted: string, taken: string[], madeAt: string): string {
  const used = new Set(taken.map((t) => t.toLowerCase()));
  const base = wanted.trim().replace(/\s+/g, ' ').slice(0, 80) || 'Company';
  if (!used.has(base.toLowerCase())) return base;
  const dated = `${base} (backup ${madeAt.slice(0, 10)})`;
  if (!used.has(dated.toLowerCase())) return dated;
  for (let i = 2; i < 100; i++) if (!used.has(`${dated} ${i}`.toLowerCase())) return `${dated} ${i}`;
  return fail('Choose another name for the company.');
}

/** A backup file sent by a screen: base64 text, at most about 150 MB. */
export function fileFromBody(data: unknown): Uint8Array {
  if (typeof data !== 'string' || !data) fail('Choose a backup file (.swbk).');
  const clean = (data as string).replace(/^data:[^,]*,/, '');
  if (clean.length > 200 * 1024 * 1024) fail('The backup file is too big to bring in this way.');
  if (!/^[A-Za-z0-9+/=\s]+$/.test(clean)) fail('The backup file did not arrive whole. Choose it again.');
  return Uint8Array.from(Buffer.from(clean, 'base64'));
}
