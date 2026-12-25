// Proof that an entry sent up by an office PC was made by the person it names.
//
// An office PC holds a copy key, which lets it download the books and send up what was made there without internet.
// The key alone must not be enough to post entries in someone's name: a key can leak (a copied settings file, a PC
// sold or repaired). So each login also has an "offline secret", known only to Stockwell Cloud. When the person logs
// in to the cloud with their password, the cloud locks a copy of their secret with that password and keeps the locked
// copy in the books; the secret itself never leaves the cloud (it is left out of every copy and backup).
// On the office PC, without internet, the person logs in with the same password: the PC unlocks the secret with it,
// and signs each entry they make. The cloud checks the signature against the secret. With the key but without a
// password, nothing can be signed, so nothing goes into the books; it is only kept aside for an Owner to look at.
import crypto from 'node:crypto';
import type { SqlDb } from './sql/types';

type Db = { prepare(sql: string): { get(...a: unknown[]): unknown; run(...a: unknown[]): unknown } };

/** Strong enough to slow guessing, light enough for a login (once per password, not every login). */
const ROUNDS = 100_000;
const derive = (password: string, salt: string) => crypto.pbkdf2Sync(password, Buffer.from(salt, 'hex'), ROUNDS, 32, 'sha256');
const xor = (a: Buffer, b: Buffer) => Buffer.from(a.map((x, i) => x ^ b[i]));
const check = (secret: Buffer) => crypto.createHash('sha256').update(secret).digest('hex').slice(0, 16);

export const OFFLINE_KEY_TABLES = `
CREATE TABLE IF NOT EXISTS offline_secrets (user_id INTEGER PRIMARY KEY, secret TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS offline_wraps (user_id INTEGER PRIMARY KEY, salt TEXT NOT NULL, wrap TEXT NOT NULL, check_value TEXT NOT NULL);
`;

/**
 * At a cloud login with the right password: makes sure the person has a secret, and a copy of it locked with this
 * password (made again after a password change or a restore).
 */
export function ensureOfflineKey(db: Db, uid: number, password: string) {
  const s = db.prepare(`SELECT secret FROM offline_secrets WHERE user_id=?`).get(uid) as { secret: string } | undefined;
  const w = db.prepare(`SELECT check_value FROM offline_wraps WHERE user_id=?`).get(uid) as { check_value: string } | undefined;
  if (s && w && w.check_value === check(Buffer.from(s.secret, 'hex'))) return;
  const secret = s ? Buffer.from(s.secret, 'hex') : crypto.randomBytes(32);
  const salt = crypto.randomBytes(16).toString('hex');
  db.prepare(`INSERT INTO offline_secrets (user_id, secret) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET secret=excluded.secret`).run(uid, secret.toString('hex'));
  db.prepare(`INSERT INTO offline_wraps (user_id, salt, wrap, check_value) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET salt=excluded.salt, wrap=excluded.wrap, check_value=excluded.check_value`).run(uid, salt, xor(secret, derive(password, salt)).toString('hex'), check(secret));
}

/** A new password: the copy locked with the old one is dropped (made again at the next cloud login). */
export function dropOfflineWrap(db: Db, uid: number) {
  db.prepare(`DELETE FROM offline_wraps WHERE user_id=?`).run(uid);
}

/** On the office PC: the secret, unlocked with the password the person just logged in with (null if there is none). */
export function unlockOfflineKey(db: Db, uid: number, password: string): string | null {
  let w: { salt: string; wrap: string; check_value: string } | undefined;
  try { w = db.prepare(`SELECT salt, wrap, check_value FROM offline_wraps WHERE user_id=?`).get(uid) as typeof w; } catch { return null; }
  if (!w) return null;
  const secret = xor(Buffer.from(w.wrap, 'hex'), derive(password, w.salt));
  return check(secret) === w.check_value ? secret.toString('hex') : null;
}

/** A login's locked offline secret, as kept in the books (and sent to the office PC). */
export interface OfflineWrap { user_id: number; salt: string; wrap: string; check_value: string }

/** On the office PC: has this login a locked secret here (so it can sign once its password unlocks it)? */
export function hasOfflineWrap(db: Db, uid: number): boolean {
  try { return !!db.prepare(`SELECT 1 FROM offline_wraps WHERE user_id=?`).get(uid); } catch { return false; }
}

/** In the cloud: every login's locked secret, for the office PCs' minute-by-minute check (a few rows). */
export function offlineWraps(db: SqlDb): OfflineWrap[] {
  return db.prepare(`SELECT user_id, salt, wrap, check_value FROM offline_wraps ORDER BY user_id`).all() as OfflineWrap[];
}

/** On the office PC: the locked secrets as the cloud has them now (written only when they changed). */
export function setOfflineWraps(db: SqlDb, rows: OfflineWrap[]) {
  const clean = rows.filter((r) => r && Number.isInteger(r.user_id) && [r.salt, r.wrap, r.check_value].every((x) => typeof x === 'string' && /^[0-9a-f]{1,128}$/.test(x)));
  if (JSON.stringify(offlineWraps(db)) === JSON.stringify([...clean].sort((a, b) => a.user_id - b.user_id).map((r) => ({ user_id: r.user_id, salt: r.salt, wrap: r.wrap, check_value: r.check_value })))) return;
  db.transaction(() => {
    db.prepare(`DELETE FROM offline_wraps`).run();
    for (const r of clean) db.prepare(`INSERT OR REPLACE INTO offline_wraps (user_id, salt, wrap, check_value) VALUES (?, ?, ?, ?)`).run(r.user_id, r.salt, r.wrap, r.check_value);
  })();
}

/** What an entry's signature covers: the company, the kind of entry, who made it, and the entry's own key. */
export const offlineSigned = (company: string, kind: string, user: string, key: string) => `${company}|${kind}|${user.toLowerCase()}|${key}`;
export const signOffline = (secretHex: string, text: string) => crypto.createHmac('sha256', Buffer.from(secretHex, 'hex')).update(text).digest('hex');

/** In the cloud: is this the person's own signature? */
export function offlineSigOk(db: Db, uid: number, text: string, sig: unknown): boolean {
  if (typeof sig !== 'string' || !/^[0-9a-f]{64}$/.test(sig)) return false;
  const s = db.prepare(`SELECT secret FROM offline_secrets WHERE user_id=?`).get(uid) as { secret: string } | undefined;
  if (!s) return false;
  return crypto.timingSafeEqual(Buffer.from(signOffline(s.secret, text), 'hex'), Buffer.from(sig, 'hex'));
}
