import crypto from 'node:crypto';
import { Books, BooksError } from './books';

export type Role = 'owner' | 'operator';
export interface User { id: number; name: string; role: Role; active: number }

const hashOf = (password: string, salt: string) => crypto.scryptSync(password, salt, 32).toString('hex');
const hashAsync = (password: string, salt: string) =>
  new Promise<string>((resolve, reject) => crypto.scrypt(password, salt, 32, (err, key) => (err ? reject(err) : resolve(key.toString('hex')))));
const fail = (msg: string): never => { throw new BooksError(msg); };

const MIN_PASSWORD = 6;
const IDLE_MS = 12 * 60 * 60 * 1000; // a login lasts 12 hours without use
// Made on first use: Cloudflare does not allow random numbers while a module loads.
let dummySalt = '';
const DUMMY_SALT = () => (dummySalt ||= crypto.randomBytes(16).toString('hex'));

/**
 * User logins, like TallyPrime's "Users and Passwords".
 * Until the first user is made, Stockwell opens without a login, but only on the main PC itself.
 * After that, every request needs a login token.
 */
/** Logins are kept in the books (only a hash of each token), so they survive a restart of the server
 *  or of a Cloudflare company object, and a stolen copy of the books holds no usable token. */
const tokenKey = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
const TOUCH_MS = 60_000; // how often "last used" is written for a login in use

export class Users {
  constructor(private books: Books) {}

  private get db() { return this.books.db; }

  enabled(): boolean {
    return !!this.db.prepare(`SELECT 1 FROM users WHERE active=1 LIMIT 1`).get();
  }

  list(): User[] {
    return this.db.prepare(`SELECT id, name, role, active FROM users ORDER BY role, name`).all() as User[];
  }

  get(id: number): User {
    return (this.db.prepare(`SELECT id, name, role, active FROM users WHERE id=?`).get(id) as User) ?? fail('User not found.');
  }

  private checkPassword(p: unknown) {
    if (typeof p !== 'string' || p.length < MIN_PASSWORD) fail(`Password must be at least ${MIN_PASSWORD} characters.`);
    if ((p as string).length > 200) fail('Password is too long.');
  }

  create(u: { name: string; role: Role; password: string }): User {
    if (!u || typeof u !== 'object') fail('User details are missing.');
    const name = (typeof u.name === 'string' ? u.name.trim() : '') || fail('User name is required.');
    if (name.length > 60) fail('User name is too long.');
    if (!['owner', 'operator'].includes(u.role)) fail('Role must be Owner or Billing operator.');
    if (!this.enabled() && u.role !== 'owner') fail('The first user must be an Owner, so someone can always manage the others.');
    this.checkPassword(u.password);
    const salt = crypto.randomBytes(16).toString('hex');
    return this.db.transaction(() => {
      const r = this.db.prepare(`INSERT INTO users (name, role, salt, hash) VALUES (?, ?, ?, ?)`).run(name, u.role, salt, hashOf(u.password, salt));
      const user = this.get(Number(r.lastInsertRowid));
      this.books.audit('user', user.id, 'create', { name: user.name, role: user.role });
      return user;
    })();
  }

  update(id: number, patch: { role?: Role; active?: boolean; password?: string }): User {
    if (!patch || typeof patch !== 'object') fail('Nothing to change.');
    const before = this.get(id);
    const role = patch.role ?? before.role;
    if (!['owner', 'operator'].includes(role)) fail('Role must be Owner or Billing operator.');
    const active = patch.active === undefined ? before.active : patch.active ? 1 : 0;
    if (patch.password !== undefined) this.checkPassword(patch.password);
    if (before.role === 'owner' && before.active && (role !== 'owner' || !active)) {
      const owners = this.db.prepare(`SELECT COUNT(*) n FROM users WHERE role='owner' AND active=1`).get() as { n: number };
      if (owners.n <= 1) fail('Keep at least one active Owner.');
    }
    this.db.transaction(() => {
      this.db.prepare(`UPDATE users SET role=?, active=? WHERE id=?`).run(role, active, id);
      if (patch.password !== undefined) {
        const salt = crypto.randomBytes(16).toString('hex');
        this.db.prepare(`UPDATE users SET salt=?, hash=? WHERE id=?`).run(salt, hashOf(patch.password, salt), id);
      }
      this.books.audit('user', id, 'update', { role, active, passwordChanged: patch.password !== undefined });
    })();
    // A new password, a new role or a disabled login ends that user's open sessions.
    if (!active || patch.password !== undefined || role !== before.role) this.endSessions(id);
    return this.get(id);
  }

  private endSessions(uid: number) {
    this.db.prepare(`DELETE FROM sessions WHERE uid=?`).run(uid);
  }

  async login(name: unknown, password: unknown, from: string): Promise<{ token: string; user: User }> {
    const n = typeof name === 'string' ? name.trim() : '';
    const p = typeof password === 'string' ? password : '';
    const key = `${n.toLowerCase().slice(0, 60)}|${from}`;
    const now = Date.now();
    const f = this.db.prepare(`SELECT count, until FROM login_failures WHERE key=?`).get(key) as { count: number; until: number } | undefined;
    if (f && f.until > now) fail(`Too many wrong tries. Wait ${Math.ceil((f.until - now) / 1000)} seconds and try again.`);
    const row = this.db.prepare(`SELECT * FROM users WHERE name=? AND active=1`).get(n) as (User & { salt: string; hash: string }) | undefined;
    // Hash even for an unknown name, so the reply time does not reveal which names exist.
    const hash = await hashAsync(p, row?.salt ?? DUMMY_SALT());
    const ok = !!row && crypto.timingSafeEqual(Buffer.from(row.hash, 'hex'), Buffer.from(hash, 'hex'));
    if (!ok) {
      const count = (f?.count ?? 0) + 1;
      // After 5 wrong tries, wait 1 minute; it doubles after each further miss (at most 30 minutes).
      const until = count >= 5 ? Date.now() + Math.min(30 * 60_000, 60_000 * 2 ** (count - 5)) : 0;
      this.db.transaction(() => {
        this.db.prepare(`INSERT INTO login_failures (key, count, until, at) VALUES (?, ?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET count=excluded.count, until=excluded.until, at=excluded.at`).run(key, count, until, Date.now());
        // Old misses are forgotten after a day, so the table stays small.
        this.db.prepare(`DELETE FROM login_failures WHERE at<? AND until<?`).run(Date.now() - 86_400_000, Date.now());
        this.books.audit('login', row?.id ?? null, 'failed', { name: n.slice(0, 60), from });
      })();
      fail('Wrong user name or password.');
    }
    const token = crypto.randomBytes(24).toString('hex');
    this.db.transaction(() => {
      this.db.prepare(`DELETE FROM login_failures WHERE key=?`).run(key);
      this.db.prepare(`DELETE FROM sessions WHERE (kind='login' AND last_seen<?) OR (kind='ticket' AND expires<?)`).run(Date.now() - IDLE_MS, Date.now());
      this.db.prepare(`INSERT INTO sessions (key, uid, kind, last_seen, expires) VALUES (?, ?, 'login', ?, 0)`).run(tokenKey(token), row!.id, Date.now());
      this.books.audit('login', row!.id, 'login', { name: row!.name, from });
    })();
    return { token, user: this.get(row!.id) };
  }

  /** A login for a user of the same name, for a company just made from this one (its logins were copied). */
  sessionFor(name: string): string | null {
    const row = this.db.prepare(`SELECT id FROM users WHERE name=? AND active=1`).get(name) as { id: number } | undefined;
    if (!row) return null;
    const token = crypto.randomBytes(24).toString('hex');
    this.db.prepare(`INSERT INTO sessions (key, uid, kind, last_seen, expires) VALUES (?, ?, 'login', ?, 0)`).run(tokenKey(token), row.id, Date.now());
    return token;
  }

  logout(token: string) {
    this.db.prepare(`DELETE FROM sessions WHERE key=? AND kind='login'`).run(tokenKey(token));
  }

  fromToken(token: string | undefined): User | null {
    if (!token || token.length > 200) return null;
    const key = tokenKey(token);
    const s = this.db.prepare(`SELECT uid, last_seen FROM sessions WHERE key=? AND kind='login'`).get(key) as { uid: number; last_seen: number } | undefined;
    if (!s) return null;
    const now = Date.now();
    if (now - s.last_seen > IDLE_MS) { this.db.prepare(`DELETE FROM sessions WHERE key=?`).run(key); return null; }
    if (now - s.last_seen > TOUCH_MS) this.db.prepare(`UPDATE sessions SET last_seen=? WHERE key=?`).run(now, key);
    const u = this.db.prepare(`SELECT id, name, role, active FROM users WHERE id=?`).get(s.uid) as User | undefined;
    return u && u.active ? u : null;
  }

  /** A one-use pass for opening a printed bill in a new window, so the login token never sits in a URL. */
  ticket(uid: number): string {
    const t = crypto.randomBytes(18).toString('hex');
    this.db.prepare(`INSERT INTO sessions (key, uid, kind, last_seen, expires) VALUES (?, ?, 'ticket', ?, ?)`).run(tokenKey(t), uid, Date.now(), Date.now() + 60_000);
    return t;
  }

  useTicket(t: string | undefined): User | null {
    if (!t || t.length > 200) return null;
    const key = tokenKey(t);
    const x = this.db.prepare(`SELECT uid, expires FROM sessions WHERE key=? AND kind='ticket'`).get(key) as { uid: number; expires: number } | undefined;
    if (!x) return null;
    this.db.prepare(`DELETE FROM sessions WHERE key=?`).run(key);
    if (x.expires < Date.now()) return null;
    const u = this.db.prepare(`SELECT id, name, role, active FROM users WHERE id=?`).get(x.uid) as User | undefined;
    return u && u.active ? u : null;
  }
}

