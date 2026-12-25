import crypto from 'node:crypto';
import { Books, BooksError } from './books';
import { isEmail } from './mail/mime';
import { base32Encode, matchStep, newSecret, otpauthUri } from './totp';
import { dropOfflineWrap, ensureOfflineKey } from './offlineKey';

/** owner: everything. manager: everything except Owners' and Managers' logins. operator: Billing operator. */
export type Role = 'owner' | 'manager' | 'operator';
const ROLES: Role[] = ['owner', 'manager', 'operator'];
const ROLE_MSG = 'Role must be Owner, Manager or Billing operator.';
/** How a role is kept in the books: a Manager is role "operator" with manager=1 (see schema.ts). */
const stored = (r: Role) => ({ role: r === 'owner' ? 'owner' : 'operator', manager: r === 'manager' ? 1 : 0 });
/** two_step: 1 when the user's login also asks for a code from a phone app. */
export interface User { id: number; name: string; role: Role; active: number; two_step: number }
const USER_COLS = `id, name, CASE WHEN manager=1 THEN 'manager' ELSE role END AS role, active, (totp_secret<>'') AS two_step`;
const RECOVERY_CODES = 8;
/** A recovery code as typed: letters and digits, any case, dashes and spaces ignored. */
/** Codes use base32 (no 0, 1, 8 or 9), so a 0 typed for O, or 1 for I, is read as meant. */
const recoveryKey = (code: string) => crypto.createHash('sha256').update(code.toUpperCase().replace(/[\s-]/g, '').replace(/0/g, 'O').replace(/1/g, 'I')).digest('hex');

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
  /** offlineKeys: Stockwell Cloud, where each login gets an offline secret for the office PCs (see offlineKey.ts). */
  constructor(private books: Books, private opts: { offlineKeys?: boolean } = {}) {}

  private get db() { return this.books.db; }

  enabled(): boolean {
    return !!this.db.prepare(`SELECT 1 FROM users WHERE active=1 LIMIT 1`).get();
  }

  list(): (User & { last_login_at: string; email: string })[] {
    return this.db.prepare(`SELECT ${USER_COLS}, last_login_at, email FROM users ORDER BY CASE WHEN role='owner' THEN 0 WHEN manager=1 THEN 1 ELSE 2 END, name`).all() as (User & { last_login_at: string; email: string })[];
  }

  /** Who logged in when: each login with its last login, how many of its logins are open now and when one was last used. */
  activity(): (User & { last_login_at: string; email: string; open: number; last_seen: string })[] {
    const open = new Map((this.db.prepare(`SELECT uid, COUNT(*) n, MAX(last_seen) seen FROM sessions WHERE kind='login' AND last_seen>=? GROUP BY uid`)
      .all(Date.now() - IDLE_MS) as { uid: number; n: number; seen: number }[]).map((r) => [r.uid, r]));
    return this.list().map((u) => ({ ...u, open: open.get(u.id)?.n ?? 0, last_seen: open.get(u.id) ? new Date(open.get(u.id)!.seen).toISOString() : '' }));
  }

  /** Logs one user out everywhere (their open logins end; the login itself stays). */
  signOut(id: number) {
    const u = this.get(id);
    this.endSessions(id);
    this.books.audit('user', id, 'signed-out', { name: u.name });
  }

  get(id: number): User {
    return (this.db.prepare(`SELECT ${USER_COLS} FROM users WHERE id=?`).get(id) as User) ?? fail('User not found.');
  }

  private checkPassword(p: unknown) {
    if (typeof p !== 'string' || p.length < MIN_PASSWORD) fail(`Password must be at least ${MIN_PASSWORD} characters.`);
    if ((p as string).length > 200) fail('Password is too long.');
  }

  create(u: { name: string; role: Role; password: string }): User {
    if (!u || typeof u !== 'object') fail('User details are missing.');
    const name = (typeof u.name === 'string' ? u.name.trim() : '') || fail('User name is required.');
    if (name.length > 60) fail('User name is too long.');
    if (!ROLES.includes(u.role)) fail(ROLE_MSG);
    if (!this.enabled() && u.role !== 'owner') fail('The first user must be an Owner, so someone can always manage the others.');
    this.checkPassword(u.password);
    const salt = crypto.randomBytes(16).toString('hex');
    return this.db.transaction(() => {
      const s = stored(u.role);
      const r = this.db.prepare(`INSERT INTO users (name, role, manager, salt, hash) VALUES (?, ?, ?, ?, ?)`).run(name, s.role, s.manager, salt, hashOf(u.password, salt));
      const user = this.get(Number(r.lastInsertRowid));
      // The password is known now: the login's offline key is made at once, so it reaches the office PC with the next
      // copy, even for someone who only ever works there.
      if (this.opts.offlineKeys) ensureOfflineKey(this.db, user.id, u.password);
      this.books.audit('user', user.id, 'create', { name: user.name, role: user.role });
      return user;
    })();
  }

  /** keepToken: the login making the change, when it changes its own password (it stays logged in; others end). */
  update(id: number, patch: { role?: Role; active?: boolean; password?: string; twoStep?: boolean; email?: string }, keepToken?: string | null): User {
    if (!patch || typeof patch !== 'object') fail('Nothing to change.');
    const before = this.get(id);
    const role = patch.role ?? before.role;
    if (!ROLES.includes(role)) fail(ROLE_MSG);
    const active = patch.active === undefined ? before.active : patch.active ? 1 : 0;
    if (patch.password !== undefined) this.checkPassword(patch.password);
    const email = patch.email === undefined ? undefined : typeof patch.email === 'string' ? patch.email.trim().toLowerCase() : fail('Type an email address.');
    if (email && (email.length > 120 || !isEmail(email))) fail('That email address does not look right.');
    // An Owner can only switch someone's two-step login off (for a lost phone); each user turns it on for themselves.
    if (patch.twoStep !== undefined && patch.twoStep !== false) fail('Each user turns on two-step login for themselves, from their own login.');
    const twoStepOff = patch.twoStep === false && !!before.two_step;
    if (before.role === 'owner' && before.active && (role !== 'owner' || !active)) {
      const owners = this.db.prepare(`SELECT COUNT(*) n FROM users WHERE role='owner' AND active=1`).get() as { n: number };
      if (owners.n <= 1) fail('Keep at least one active Owner.');
    }
    this.db.transaction(() => {
      const s = stored(role);
      this.db.prepare(`UPDATE users SET role=?, manager=?, active=? WHERE id=?`).run(s.role, s.manager, active, id);
      if (patch.password !== undefined) {
        const salt = crypto.randomBytes(16).toString('hex');
        this.db.prepare(`UPDATE users SET salt=?, hash=? WHERE id=?`).run(salt, hashOf(patch.password, salt), id);
        // The copy locked with the old password goes; one locked with the new one is made (the secret stays the same).
        if (this.opts.offlineKeys) { dropOfflineWrap(this.db, id); ensureOfflineKey(this.db, id, patch.password); }
        // A new password ends a lockout for that name: the person who just set it can log in with it at once.
        const prefix = `${before.name.toLowerCase().slice(0, 60)}|`;
        this.db.prepare(`DELETE FROM login_failures WHERE substr(key, 1, ?)=?`).run(prefix.length, prefix);
      }
      if (email !== undefined) this.db.prepare(`UPDATE users SET email=? WHERE id=?`).run(email, id);
      if (twoStepOff) this.db.prepare(`UPDATE users SET totp_secret='', totp_pending='', totp_step=0, recovery='[]' WHERE id=?`).run(id);
      this.books.audit('user', id, 'update', { role, active, passwordChanged: patch.password !== undefined, ...(email !== undefined ? { email } : {}), ...(twoStepOff ? { twoStep: 'off' } : {}) });
    })();
    // A new password, a new role, a disabled login or two-step switched off ends that user's open sessions.
    if (!active || role !== before.role || twoStepOff) this.endSessions(id);
    else if (patch.password !== undefined) this.endSessions(id, keepToken);
    return this.get(id);
  }

  /** Ends a user's open logins, except the one given (the person who just changed their own password). */
  private endSessions(uid: number, keepToken?: string | null) {
    if (keepToken) this.db.prepare(`DELETE FROM sessions WHERE uid=? AND key<>?`).run(uid, tokenKey(keepToken));
    else this.db.prepare(`DELETE FROM sessions WHERE uid=?`).run(uid);
  }

  /** Whether this active login's password is right. Counts no wrong try (the cloud login asks this first; see worker.ts). */
  async passwordMatches(name: unknown, password: unknown): Promise<boolean> {
    const n = typeof name === 'string' ? name.trim() : '';
    const p = typeof password === 'string' ? password : '';
    const row = this.db.prepare(`SELECT salt, hash FROM users WHERE name=? AND active=1`).get(n) as { salt: string; hash: string } | undefined;
    const hash = await hashAsync(p, row?.salt ?? DUMMY_SALT());
    return !!row && crypto.timingSafeEqual(Buffer.from(row.hash, 'hex'), Buffer.from(hash, 'hex'));
  }

  /** A user changes their own password: the current one must be right. Their other open logins end; this one stays. */
  async changeOwnPassword(uid: number, current: unknown, password: unknown, keepToken?: string | null): Promise<User> {
    const u = this.get(uid);
    if (typeof current !== 'string' || !current) fail('Type your current password.');
    if (!(await this.passwordMatches(u.name, current))) fail('Your current password is not right.');
    this.checkPassword(password);
    if (password === current) fail('The new password is the same as the current one.');
    return this.update(uid, { password: password as string }, keepToken);
  }

  async login(name: unknown, password: unknown, from: string, code?: unknown): Promise<{ token: string; user: User }> {
    const n = typeof name === 'string' ? name.trim() : '';
    const p = typeof password === 'string' ? password : '';
    const key = `${n.toLowerCase().slice(0, 60)}|${from}`;
    const now = Date.now();
    const f = this.db.prepare(`SELECT count, until FROM login_failures WHERE key=?`).get(key) as { count: number; until: number } | undefined;
    if (f && f.until > now) fail(`Too many wrong tries. Wait ${Math.ceil((f.until - now) / 1000)} seconds and try again.`);
    type Row = User & { salt: string; hash: string; totp_secret: string; totp_step: number; recovery: string };
    const row = this.db.prepare(`SELECT * FROM users WHERE name=? AND active=1`).get(n) as Row | undefined;
    // Hash even for an unknown name, so the reply time does not reveal which names exist.
    const hash = await hashAsync(p, row?.salt ?? DUMMY_SALT());
    const passwordOk = !!row && crypto.timingSafeEqual(Buffer.from(row.hash, 'hex'), Buffer.from(hash, 'hex'));
    // Two-step login: the right password alone is not enough. Without a code, ask for one (this is not a miss).
    const typed = typeof code === 'string' ? code.trim() : '';
    if (passwordOk && row!.totp_secret && !typed) {
      const e = new BooksError('Enter the 6-digit code from the phone app (or a recovery code).');
      e.code = 'two-step';
      throw e;
    }
    let step: number | null = null;
    let usedRecovery: string[] | null = null;
    if (passwordOk && row!.totp_secret) {
      step = matchStep(row!.totp_secret, typed, Date.now(), row!.totp_step);
      if (step === null && typed.replace(/[\s-]/g, '').length === 10) {
        const left = JSON.parse(row!.recovery || '[]') as string[];
        const k = recoveryKey(typed);
        if (left.includes(k)) usedRecovery = left.filter((x) => x !== k);
      }
    }
    const ok = passwordOk && (!row!.totp_secret || step !== null || usedRecovery !== null);
    if (!ok) {
      const count = (f?.count ?? 0) + 1;
      // After 5 wrong tries, wait 1 minute; it doubles after each further miss (at most 30 minutes).
      const until = count >= 5 ? Date.now() + Math.min(30 * 60_000, 60_000 * 2 ** (count - 5)) : 0;
      this.db.transaction(() => {
        this.db.prepare(`INSERT INTO login_failures (key, count, until, at) VALUES (?, ?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET count=excluded.count, until=excluded.until, at=excluded.at`).run(key, count, until, Date.now());
        // Old misses are forgotten after a day, so the table stays small.
        this.db.prepare(`DELETE FROM login_failures WHERE at<? AND until<?`).run(Date.now() - 86_400_000, Date.now());
        this.books.audit('login', row?.id ?? null, 'failed', { name: n.slice(0, 60), from, ...(passwordOk ? { reason: 'code' } : {}) });
      })();
      // A switched-off login with the right password: say so, rather than "wrong password" (which leads to retries).
      if (!row && n && p) {
        const off = this.db.prepare(`SELECT salt, hash FROM users WHERE name=? AND active=0`).get(n) as { salt: string; hash: string } | undefined;
        if (off && crypto.timingSafeEqual(Buffer.from(off.hash, 'hex'), Buffer.from(await hashAsync(p, off.salt), 'hex'))) {
          const e = new BooksError('Your login is switched off. Ask your Owner or Manager to switch it on.');
          e.code = 'disabled';
          throw e;
        }
      }
      if (passwordOk) {
        const e = new BooksError('That code is not right. Codes change every 30 seconds, and each works once. Check the phone\'s time is set automatically.');
        e.code = 'two-step';
        throw e;
      }
      fail('Wrong user name or password.');
    }
    const token = crypto.randomBytes(24).toString('hex');
    this.db.transaction(() => {
      this.db.prepare(`DELETE FROM login_failures WHERE key=?`).run(key);
      if (step !== null) this.db.prepare(`UPDATE users SET totp_step=? WHERE id=?`).run(step, row!.id);
      if (usedRecovery) this.db.prepare(`UPDATE users SET recovery=? WHERE id=?`).run(JSON.stringify(usedRecovery), row!.id);
      this.db.prepare(`DELETE FROM sessions WHERE (kind='login' AND last_seen<?) OR (kind='ticket' AND expires<?)`).run(Date.now() - IDLE_MS, Date.now());
      this.db.prepare(`INSERT INTO sessions (key, uid, kind, last_seen, expires) VALUES (?, ?, 'login', ?, 0)`).run(tokenKey(token), row!.id, Date.now());
      this.db.prepare(`UPDATE users SET last_login_at=? WHERE id=?`).run(new Date().toISOString(), row!.id);
      if (this.opts.offlineKeys) ensureOfflineKey(this.db, row!.id, p);
      this.books.audit('login', row!.id, 'login', { name: row!.name, from, ...(usedRecovery ? { recoveryCode: true, recoveryLeft: usedRecovery.length } : {}) });
    })();
    return { token, user: this.get(row!.id) };
  }

  // ----- two-step login, set up by each user for their own login -----

  /** Starts turning on two-step login: a new secret for the phone app. Nothing changes until a code confirms it. */
  startTwoStep(uid: number, issuer: string): { secret: string; uri: string } {
    const u = this.get(uid);
    if (u.two_step) fail('Two-step login is already on for this user.');
    const secret = newSecret();
    this.db.prepare(`UPDATE users SET totp_pending=? WHERE id=?`).run(secret, uid);
    return { secret, uri: otpauthUri(secret, u.name, issuer) };
  }

  /** Turns it on once the phone app's first code matches. Gives the one-use recovery codes, shown only now. */
  confirmTwoStep(uid: number, code: unknown): { recoveryCodes: string[] } {
    const row = this.db.prepare(`SELECT totp_pending, totp_secret FROM users WHERE id=?`).get(uid) as { totp_pending: string; totp_secret: string } | undefined;
    if (!row) fail('User not found.');
    if (row!.totp_secret) fail('Two-step login is already on for this user.');
    if (!row!.totp_pending) fail('Start again: press "Turn on two-step login".');
    const step = matchStep(row!.totp_pending, typeof code === 'string' ? code : '', Date.now(), 0);
    if (step === null) fail('That code is not right. Type the 6 digits the phone app shows now.');
    const codes = Array.from({ length: RECOVERY_CODES }, () => {
      const c = base32Encode(crypto.randomBytes(7)).slice(0, 10);
      return `${c.slice(0, 5)}-${c.slice(5)}`;
    });
    this.db.transaction(() => {
      this.db.prepare(`UPDATE users SET totp_secret=totp_pending, totp_pending='', totp_step=?, recovery=? WHERE id=?`)
        .run(step, JSON.stringify(codes.map(recoveryKey)), uid);
      this.books.audit('user', uid, 'update', { twoStep: 'on' });
    })();
    return { recoveryCodes: codes };
  }

  /** The user switches it off for themselves; the password is asked again so a login left open is not enough. */
  async stopTwoStep(uid: number, password: unknown): Promise<User> {
    const row = this.db.prepare(`SELECT salt, hash, totp_secret FROM users WHERE id=?`).get(uid) as { salt: string; hash: string; totp_secret: string } | undefined;
    if (!row) fail('User not found.');
    if (!row!.totp_secret) fail('Two-step login is not on for this user.');
    const hash = await hashAsync(typeof password === 'string' ? password : '', row!.salt);
    if (!crypto.timingSafeEqual(Buffer.from(row!.hash, 'hex'), Buffer.from(hash, 'hex'))) fail('Wrong password.');
    this.db.transaction(() => {
      this.db.prepare(`UPDATE users SET totp_secret='', totp_pending='', totp_step=0, recovery='[]' WHERE id=?`).run(uid);
      this.books.audit('user', uid, 'update', { twoStep: 'off' });
    })();
    return this.get(uid);
  }

  /** How many recovery codes are left. */
  recoveryLeft(uid: number): number {
    const r = this.db.prepare(`SELECT recovery FROM users WHERE id=?`).get(uid) as { recovery: string } | undefined;
    return r ? (JSON.parse(r.recovery || '[]') as string[]).length : 0;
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
    const u = this.db.prepare(`SELECT ${USER_COLS} FROM users WHERE id=?`).get(s.uid) as User | undefined;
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
    const u = this.db.prepare(`SELECT ${USER_COLS} FROM users WHERE id=?`).get(x.uid) as User | undefined;
    return u && u.active ? u : null;
  }
}

