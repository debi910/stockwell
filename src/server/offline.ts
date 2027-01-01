// Working without internet on the office PC (the Windows app linked to Stockwell Cloud).
//
// While the internet works, the Windows app shows Stockwell Cloud itself, and every few minutes keeps a fresh copy of
// each company's books here. When the internet goes, the app opens that copy instead: staff log in with the same names
// and passwords, see everything, and can make new bills, receipts and other vouchers, and new parties and items.
// Each of those is noted in an "outbox", and sent up to Stockwell Cloud, in order, as the person who made it, as soon
// as the internet is back. Then the copy here is refreshed from the cloud, so both hold the same books again.
//
// Bills made offline continue the same number series as the cloud (S/2026-27/106): while the internet works, the PC
// asks the cloud for the next number of each series every minute, so it knows where to carry on. Usually nobody bills
// online while the office internet is down, and the number printed stays the bill's number in the cloud. If the cloud
// gave that number to another bill meanwhile (someone billed online, or on a second office PC), the bill takes the
// series' next free number when it goes up, and this PC asks for it to be reprinted. Changing or deleting older
// entries, and settings, wait for the internet. A bill the cloud refuses (say, the party's credit limit was used up
// online meanwhile) is kept there as an optional voucher with the reason, for an Owner or Manager to check.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { financialYear } from '../core/dates';
import { VOUCHER_TYPES, regularNumber, type Books, type VoucherType } from './books';
import type { CompanyStore } from './companies';
import { PC_COPY_HEADERS, type CloudCopy } from './cloudCopy';
import { unpackSnapshot, type Snapshot } from './snapshot';
import { hasOfflineWrap, offlineSigned, setOfflineWraps, signOffline, unlockOfflineKey, type OfflineWrap } from './offlineKey';

export type OutboxKind = 'voucher' | 'ledger' | 'item';
export interface OutboxItem {
  n: number;
  company: string;
  kind: OutboxKind;
  /** Its id in the books on this PC. */
  localId: number;
  /** Vouchers: the number it was saved (and printed) with. */
  number?: string;
  /** Parties and items: the name; vouchers: the party's. */
  name?: string;
  /** Vouchers: the amount (paise). */
  total?: number;
  type?: string;
  input: Record<string, unknown>;
  user: string;
  /** The maker's signature, made with their offline secret (unlocked by their password at login; see offlineKey.ts). */
  sig?: string;
  at: string;
  state: 'waiting' | 'sending' | 'sent' | 'kept' | 'failed' | 'dropped';
  cloudId?: number;
  cloudNumber?: string;
  error?: string;
  tries?: number;
  sentAt?: string;
}
/**
 * The highest ids in a company's books as they came from the cloud: anything above was made on this PC. audit: the
 * cloud's last edit-log line in that copy, so the cloud can tell a party renamed since from one deleted (and its
 * number given to a new party) since.
 */
interface Base { ledger: number; item: number; voucher: number; batch: number; audit?: number }
/** The cloud's next number of each series ("sales 2026-27" -> 106), per company, as last heard. */
export type SeriesNext = Record<string, number>;
interface OutboxFile { next: number; items: OutboxItem[]; base: Record<string, Base>; lastSync?: string; lastError?: string; numbers?: Record<string, SeriesNext>; numbersAt?: string }

export const OFFLINE_LOGIN_AGAIN = 'Stockwell was started again. Log in again to bill without internet.';
export const OFFLINE_NO_KEY = 'This PC cannot send your bills to Stockwell Cloud yet: log in once on Stockwell Cloud while the internet works. Until then, what you make here without internet is kept aside for an Owner or Manager to check.';
export const OFFLINE_REFUSED = 'Stockwell is working without internet now. New bills, receipts and other vouchers, and new parties and items, can be made here and go up to Stockwell Cloud when the internet is back. Changing older entries and settings waits for the internet.';

/** The outbox, kept in a file next to the books (written whole each time, never half). */
export class Outbox {
  private data: OutboxFile;
  /** Set when the outbox file could not be read: nothing is made offline until someone looks at it. */
  broken = '';
  constructor(private file: string) {
    let text: string | null = null;
    try { text = fs.readFileSync(file, 'utf8'); } catch { /* no outbox yet */ }
    try {
      this.data = text === null ? { next: 1, items: [], base: {} } : JSON.parse(text);
      if (!this.data || typeof this.data !== 'object' || !Array.isArray(this.data.items)) throw new Error('not an outbox');
      this.data.base ??= {};
      this.data.next ??= this.data.items.reduce((m, i) => Math.max(m, i.n + 1), 1);
    } catch {
      // A damaged file (a power cut, a disk error) is never overwritten: it is put aside, whole, and the bills in it
      // are not lost. Until it is looked at, no new entries are made here without internet.
      const aside = `${file}.broken-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      try { fs.renameSync(file, aside); } catch { /* keep going */ }
      this.broken = `The list of entries waiting to go up to Stockwell Cloud could not be read, so it was put aside as ${path.basename(aside)}. Entries in it may not have gone up. Ask for help before making new entries without internet.`;
      this.data = { next: 1, items: [], base: {} };
    }
    // A send cut short by the app closing is tried again (the cloud knows a repeat by its key).
    for (const i of this.data.items) if (i.state === 'sending') i.state = 'waiting';
  }
  private save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1));
    fs.renameSync(tmp, this.file);
  }
  get items(): readonly OutboxItem[] { return this.data.items; }
  get lastSync() { return this.data.lastSync ?? ''; }
  get lastError() { return this.data.lastError ?? ''; }
  noteSync(error = '') { this.data.lastSync = new Date().toISOString(); this.data.lastError = error; this.save(); }
  noteError(error: string) { this.data.lastError = error; this.save(); }
  add(i: Omit<OutboxItem, 'n' | 'at' | 'state'>): OutboxItem {
    const item: OutboxItem = { ...i, n: this.data.next++, at: new Date().toISOString(), state: 'waiting' };
    this.data.items.push(item);
    this.save();
    return item;
  }
  update(n: number, patch: Partial<OutboxItem>) {
    const i = this.data.items.find((x) => x.n === n);
    if (i) { Object.assign(i, patch); this.save(); }
  }
  /** The entry made here as this id in the books here now (entries done before the copy was last refreshed have none). */
  find(company: string, kind: OutboxKind, localId: number) {
    return [...this.data.items].reverse().find((i) => i.company === company && i.kind === kind && i.localId === localId && i.state !== 'dropped');
  }
  /** A voucher already noted under this key (the same save sent twice), whatever its state. */
  findKey(company: string, clientKey: string) {
    return this.data.items.find((i) => i.company === company && i.kind === 'voucher' && i.input.clientKey === clientKey);
  }
  /**
   * The copy here was refreshed from the cloud: ids here start again from the cloud's, so the entries already done no
   * longer stand for any row here (a new bill may get the same id as an old refused one).
   */
  forget(company: string) {
    let changed = false;
    for (const i of this.data.items) if (i.company === company && i.localId && i.state !== 'waiting' && i.state !== 'sending') { i.localId = 0; changed = true; }
    if (changed) this.save();
  }
  /** Numbers printed here on vouchers of a series, whatever became of them: never printed on another bill. */
  printed(company: string, type: string): string[] {
    return this.data.items.filter((i) => i.company === company && i.kind === 'voucher' && i.type === type && i.number && i.state !== 'dropped').map((i) => i.number!);
  }
  /** Signs entries waiting without a signature (made before this version, or before the login's key reached this PC). */
  signWaiting(company: string, user: string, sign: (i: OutboxItem) => string | undefined) {
    let changed = false;
    for (const i of this.data.items) {
      if (i.company !== company || i.state !== 'waiting' || i.sig || i.user.toLowerCase() !== user.toLowerCase()) continue;
      const sig = sign(i);
      if (sig) { i.sig = sig; changed = true; }
    }
    if (changed) this.save();
  }
  waiting(company?: string) { return this.data.items.filter((i) => (i.state === 'waiting' || i.state === 'sending') && (!company || i.company === company)); }
  base(company: string): Base | null { return this.data.base[company] ?? null; }
  /** The cloud's next bill numbers, kept in the file so they hold even if the app is started without internet. */
  numbers(company: string): SeriesNext { return this.data.numbers?.[company] ?? {}; }
  get numbersAt() { return this.data.numbersAt ?? ''; }
  setNumbers(all: Record<string, SeriesNext>) {
    const same = JSON.stringify(all) === JSON.stringify(this.data.numbers ?? {});
    this.data.numbers = all;
    this.data.numbersAt = new Date().toISOString();
    // Written only when a number moved (the time alone is not worth a disk write every minute).
    if (!same) this.save();
  }
  setBase(company: string, b: Base) { this.data.base[company] = b; this.save(); }
  dropBase(company: string) { delete this.data.base[company]; this.save(); }
  /**
   * Done items are kept a week, so the screen can say what went up; then forgotten. One the cloud did not take at all
   * ("failed") is never forgotten: it holds the only full record of that bill (what was printed, for whom, by whom).
   */
  prune(now = Date.now()) {
    const before = this.data.items.length;
    this.data.items = this.data.items.filter((i) => i.state === 'waiting' || i.state === 'sending' || i.state === 'failed' || now - Date.parse(i.sentAt ?? i.at) < 7 * 86_400_000);
    if (this.data.items.length !== before) this.save();
  }
}

/**
 * The number a voucher made without internet gets: the next of the regular series (S/2026-27/106), past both the
 * books here and what the cloud last said its next number was (bills made online after the copy here was taken).
 */
export function offlineNumber(books: Books, type: VoucherType, date: string, cloud: SeriesNext = {}, printed: string[] = []): string {
  const fy = financialYear(date).label;
  let n = Math.max(books.nextNumber(type, date).seq, Number(cloud[`${type} ${fy}`]) || 0);
  // Bills made here offline carry their number as typed, so they are counted from the numbers themselves; so are
  // numbers printed here earlier on bills no longer in the books here (one the cloud refused, then the copy refreshed).
  const rows = books.db.prepare(`SELECT number FROM vouchers WHERE type=? AND number LIKE ?`).all(type, `${VOUCHER_TYPES[type].prefix}/${fy}/%`) as { number: string }[];
  for (const num of [...rows.map((r) => r.number), ...printed]) { const k = regularNumber(type, num); if (k && k.fy === fy && k.n >= n) n = k.n + 1; }
  return `${VOUCHER_TYPES[type].prefix}/${fy}/${n}`;
}

export function baseOf(books: Books): Base {
  const max = (t: string) => (books.db.prepare(`SELECT COALESCE(MAX(id), 0) AS m FROM ${t}`).get() as { m: number }).m;
  return { ledger: max('ledgers'), item: max('items'), voucher: max('vouchers'), batch: max('batches'), audit: max('audit') };
}

type Fetch = (req: Request, env?: unknown) => Response | Promise<Response>;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const ALWAYS = new Set(['/api/login', '/api/logout', '/api/client-error', '/api/print-ticket', '/api/gst/eway-json', '/api/offline/sync']);

/**
 * Wraps the PC server: lets through what may be done offline, gives new vouchers their offline number, and notes
 * each new entry in the outbox.
 */
export function offlineGate(inner: Fetch, o: { store: CompanyStore; outbox: Outbox; onChange?: () => void }): Fetch {
  /**
   * Each person's offline secret, unlocked with their password as they log in here (company|name -> secret). Only in
   * memory: after the app is started again, each person logs in again before making entries (see below).
   */
  const secrets = new Map<string, string>();
  /** Logins made here since the app started (company|name), with or without a secret. */
  const tried = new Set<string>();
  const signFor = (companyId: string, secret: string, kind: OutboxKind, who: string, key: string) => key ? signOffline(secret, offlineSigned(companyId, kind, who, key)) : undefined;
  const keyOf = (i: Pick<OutboxItem, 'kind' | 'input'>) => String((i.kind === 'voucher' ? i.input.clientKey : i.input.name) ?? '');
  return async (req, env) => {
    const url = new URL(req.url);
    const p = url.pathname;
    if (p === '/api/login' && req.method === 'POST') {
      const b = await req.clone().json().catch(() => null) as { password?: unknown } | null;
      const res = await inner(req, env);
      if (res.ok && b && typeof b.password === 'string') {
        try {
          const companyId = req.headers.get('x-stockwell-company') || o.store.defaultId();
          const reply = await res.clone().json() as { user?: { id?: number; name?: string } };
          const who = reply.user;
          const company = o.store.get(companyId);
          if (who?.id && who.name) {
            const secret = unlockOfflineKey(company.books.db, who.id, b.password);
            tried.add(`${companyId}|${who.name.toLowerCase()}`);
            if (secret) {
              secrets.set(`${companyId}|${who.name.toLowerCase()}`, secret);
              // Entries this person made here that wait without a signature (made by the Windows app before this
              // version, or before their key reached this PC): their password is proven now, so they are signed.
              o.outbox.signWaiting(companyId, who.name, (i) => signFor(companyId, secret, i.kind, i.user, keyOf(i)));
            } else {
              // Said at login, before a day of bills: without the key, what is made here is kept aside in the cloud
              // for an Owner or Manager to check, not put in the books.
              const h = new Headers(res.headers);
              h.delete('content-length');
              return new Response(JSON.stringify({ ...reply, warning: OFFLINE_NO_KEY }), { status: res.status, headers: h });
            }
          }
        } catch { /* entries made without a signature are kept aside in the cloud, not lost */ }
      }
      return res;
    }
    if (req.method === 'GET' || req.method === 'HEAD' || !p.startsWith('/api/') || ALWAYS.has(p)) return inner(req, env);
    if (o.outbox.broken) return json(503, { error: o.outbox.broken, code: 'offline' });
    const companyId = req.headers.get('x-stockwell-company') || o.store.defaultId();
    let company: ReturnType<CompanyStore['get']>;
    try { company = o.store.get(companyId); } catch { return inner(req, env); }
    const me = company.users.fromToken(req.headers.get('x-stockwell-token') ?? undefined);
    const user = () => me?.name ?? '';
    const sign = (kind: OutboxKind, who: string, key: string) => {
      const secret = secrets.get(`${companyId}|${who.toLowerCase()}`);
      return secret ? signFor(companyId, secret, kind, who, key) : undefined;
    };
    // Still logged in from before the app was started again (a Windows update, a power cut): the key that signs this
    // person's entries is unlocked only by their password, so they log in again before anything is saved.
    if (me && !tried.has(`${companyId}|${me.name.toLowerCase()}`) && hasOfflineWrap(company.books.db, me.id)) {
      return json(401, { error: OFFLINE_LOGIN_AGAIN, code: 'login-again' });
    }
    const body = async () => { try { return (await req.clone().json()) as Record<string, unknown>; } catch { return null; } };
    const send = (b: Record<string, unknown>) => {
      const h = new Headers(req.headers);
      h.delete('content-length');
      h.set('content-type', 'application/json');
      return inner(new Request(req.url, { method: req.method, headers: h, body: JSON.stringify(b) }), env);
    };

    // A new voucher: the offline series' number, then noted.
    if (p === '/api/vouchers' && req.method === 'POST') {
      const b = await body();
      if (!b) return inner(req, env);
      const type = String(b.type ?? '') as VoucherType;
      const real = Object.prototype.hasOwnProperty.call(VOUCHER_TYPES, type) && !VOUCHER_TYPES[type].memo && b.optional !== true;
      const input: Record<string, unknown> = { ...b, clientKey: typeof b.clientKey === 'string' && b.clientKey ? b.clientKey : `pc-${randomUUID()}` };
      if (real && typeof b.date === 'string') input.number = offlineNumber(company.books, type, b.date, o.outbox.numbers(companyId), o.outbox.printed(companyId, type));
      const res = await send(input);
      if (res.ok) {
        const v = await res.clone().json() as { id: number; number: string };
        if (!o.outbox.findKey(companyId, String(input.clientKey))) {
          const party = (company.books.db.prepare(`SELECT COALESCE(p.name, '') AS name, v.total FROM vouchers v LEFT JOIN ledgers p ON p.id=v.party_id WHERE v.id=?`).get(v.id) as { name: string; total: number } | undefined);
          const who = user();
          o.outbox.add({ company: companyId, kind: 'voucher', localId: v.id, number: v.number, type, name: party?.name || undefined, total: party?.total, input: { ...input, number: v.number }, user: who, sig: sign('voucher', who, String(input.clientKey)) });
          o.onChange?.();
        }
      }
      return res;
    }
    // A new party or item.
    if ((p === '/api/ledgers' || p === '/api/items') && req.method === 'POST') {
      const b = await body();
      const res = await inner(req, env);
      if (res.ok && b) {
        const made = await res.clone().json() as { id: number; name: string };
        const who = user();
        const kind = p === '/api/ledgers' ? 'ledger' : 'item';
        o.outbox.add({ company: companyId, kind, localId: made.id, name: made.name, input: b, user: who, sig: sign(kind, who, String(b.name ?? '')) });
        o.onChange?.();
      }
      return res;
    }
    // A voucher made offline and not sent yet may still be corrected, cancelled or deleted.
    const m = /^\/api\/vouchers\/(\d+)(\/cancel)?$/.exec(p);
    if (m && ((req.method === 'PUT' && !m[2]) || (req.method === 'POST' && m[2]) || (req.method === 'DELETE' && !m[2]))) {
      const item = o.outbox.find(companyId, 'voucher', Number(m[1]));
      if (!item || item.state !== 'waiting') {
        return json(403, { error: item?.state === 'sending' ? 'This voucher is being sent to Stockwell Cloud right now. Try again in a moment.' : item ? 'This voucher is already in Stockwell Cloud. Change it there when the internet is back.' : OFFLINE_REFUSED, code: 'offline' });
      }
      if (req.method === 'PUT') {
        const b = await body();
        if (!b) return inner(req, env);
        const input = { ...b, number: item.number, clientKey: item.input.clientKey };
        const res = await send(input);
        if (res.ok) { o.outbox.update(item.n, { input: { ...input, rev: undefined } }); o.onChange?.(); }
        return res;
      }
      const res = await inner(req, env);
      if (res.ok) { o.outbox.update(item.n, { state: 'dropped', sentAt: new Date().toISOString() }); o.onChange?.(); }
      return res;
    }
    return json(403, { error: OFFLINE_REFUSED, code: 'offline' });
  };
}

/** Rewrites a voucher's ids from this PC's books to the cloud's: parties, items and orders made offline get their new ids. */
export function forCloud(input: Record<string, unknown>, books: Books, base: Base, ids: { ledger: Map<number, number>; item: Map<number, number>; voucher: Map<number, number> }, renumbered: Map<string, string> = new Map()): { input: Record<string, unknown> } | { missing: string } {
  const out = JSON.parse(JSON.stringify(input)) as Record<string, any>;
  delete out.rev;
  // A bill made offline that took another number in the cloud: receipts and notes against it follow it there.
  const ref = (r: unknown) => (typeof r === 'string' && renumbered.has(r) ? renumbered.get(r) : r);
  if (out.againstRef) out.againstRef = ref(out.againstRef);
  if (Array.isArray(out.entries)) for (const e of out.entries) if (e && Array.isArray(e.bills)) for (const b of e.bills) if (b) b.ref = ref(b.ref);
  let missing = '';
  // Parties and items that came from the cloud go by their ids there; their names go along, so the cloud can tell if
  // one was deleted (and its id given to a new one) while this PC was offline.
  const names = { ledgers: {} as Record<string, string>, items: {} as Record<string, string> };
  const nameOf = (table: 'ledgers' | 'items', n: number) => {
    const r = books.db.prepare(`SELECT name FROM ${table} WHERE id=?`).get(n) as { name?: string } | undefined;
    if (r?.name) names[table][String(n)] = r.name;
  };
  const ledger = (id: unknown) => {
    const n = Number(id);
    if (n && n <= base.ledger && Number.isFinite(base.ledger)) nameOf('ledgers', n);
    if (!n || n <= base.ledger) return id;
    if (ids.ledger.has(n)) return ids.ledger.get(n);
    missing ||= `the party or ledger "${(books.db.prepare(`SELECT name FROM ledgers WHERE id=?`).get(n) as { name?: string } | undefined)?.name ?? n}", which could not be sent`;
    return id;
  };
  const item = (id: unknown) => {
    const n = Number(id);
    if (n && n <= base.item && Number.isFinite(base.item)) nameOf('items', n);
    if (!n || n <= base.item) return id;
    if (ids.item.has(n)) return ids.item.get(n);
    missing ||= `the item "${(books.db.prepare(`SELECT name FROM items WHERE id=?`).get(n) as { name?: string } | undefined)?.name ?? n}", which could not be sent`;
    return id;
  };
  for (const k of ['partyId', 'accountId']) if (out[k] !== undefined && out[k] !== null) out[k] = ledger(out[k]);
  for (const list of ['entries', 'taxLines', 'charges']) if (Array.isArray(out[list])) for (const l of out[list]) if (l && l.ledgerId !== undefined) l.ledgerId = ledger(l.ledgerId);
  if (Array.isArray(out.lines)) {
    for (const l of out.lines) {
      if (!l) continue;
      // A batch goes by its number, which is the same in both books (ids differ for batches made offline).
      if (l.batchId) {
        const b = books.db.prepare(`SELECT batch_no, expiry_date, mfg_date FROM batches WHERE id=?`).get(Number(l.batchId)) as { batch_no: string; expiry_date: string | null; mfg_date: string | null } | undefined;
        if (b) { delete l.batchId; l.batchNo = b.batch_no; l.expiryDate ??= b.expiry_date; l.mfgDate ??= b.mfg_date; }
      }
      if (l.itemId !== undefined) l.itemId = item(l.itemId);
    }
  }
  if (out.againstId) {
    const n = Number(out.againstId);
    if (n > base.voucher) { if (ids.voucher.has(n)) out.againstId = ids.voucher.get(n); else delete out.againstId; }
  }
  if (Object.keys(names.ledgers).length || Object.keys(names.items).length) {
    out._names = names;
    // The copy's last edit-log line: a party or item made in the cloud after it under the same number is another one.
    if (Number.isInteger(base.audit)) out._since = base.audit;
  }
  return missing ? { missing } : { input: out };
}

export interface OfflineStatus {
  online: boolean;
  url: string;
  linked: boolean;
  waiting: number;
  lastSync: string;
  lastError: string;
  recent: { n: number; kind: OutboxKind; number?: string; name?: string; total?: number; type?: string; user: string; at: string; state: OutboxItem['state']; cloudNumber?: string; error?: string }[];
}

/** Sends the outbox up and keeps the copy here fresh. */
export class OfflineSync {
  /** Set by the Windows app: can Stockwell Cloud be reached? */
  online = false;
  /** Set by the Windows app: is someone working in the offline books right now? (Then they are not swapped.) */
  viewing = false;
  private busy: Promise<void> | null = null;

  constructor(private o: { store: CompanyStore; outbox: Outbox; copy: CloudCopy; fetchImpl?: typeof fetch; log?: (where: string, e: unknown) => void }) {}

  private timers: NodeJS.Timeout[] = [];
  /**
   * Waiting entries go up within a minute of the internet coming back; the copy here is refreshed every 10 minutes,
   * and the cloud's next bill numbers are asked for every minute (so bills made offline continue the same series).
   */
  start(copyEveryMs = 10 * 60_000) {
    this.stop();
    const t1 = setInterval(() => {
      if (!this.online) return;
      if (this.o.outbox.waiting().length) this.sync().catch(() => {});
      else this.refreshNumbers().catch(() => {});
    }, 60_000);
    const t2 = setInterval(() => { if (this.online) this.sync().catch(() => {}); }, copyEveryMs);
    for (const t of [t1, t2]) { t.unref?.(); this.timers.push(t); }
  }

  /**
   * Asks the cloud for the next number of each bill series of every company, and each login's locked offline key
   * (made at a cloud login, or when a password is set there), so a key made since the last copy is here before the
   * internet goes. The numbers are not taken while entries made here still wait to go up: until they are in the
   * cloud, the cloud's numbers are behind the ones already printed here.
   */
  async refreshNumbers(): Promise<boolean> {
    const s = this.o.copy.state();
    if (!s.url || !s.key) return false;
    try {
      const r = await (this.o.fetchImpl ?? fetch)(`${s.url}/api/copy/numbers`, { headers: { authorization: `Bearer ${s.key}`, ...PC_COPY_HEADERS }, signal: AbortSignal.timeout(20_000) });
      if (!r.ok) return false;
      const body = await r.json() as { numbers?: unknown; wraps?: unknown };
      if (body.wraps && typeof body.wraps === 'object') {
        for (const [id, rows] of Object.entries(body.wraps as Record<string, unknown>)) {
          if (!/^\d{6}$/.test(id) || !Array.isArray(rows)) continue;
          try { setOfflineWraps(this.o.store.get(id).books.db, rows as OfflineWrap[]); } catch (e) { this.o.log?.('offline keys', e); }
        }
      }
      if (this.o.outbox.waiting().length) return false;
      if (!body.numbers || typeof body.numbers !== 'object') return false;
      const clean: Record<string, SeriesNext> = {};
      for (const [id, m] of Object.entries(body.numbers as Record<string, unknown>)) {
        if (!/^\d{6}$/.test(id) || !m || typeof m !== 'object') continue;
        clean[id] = Object.fromEntries(Object.entries(m as Record<string, unknown>).filter(([, n]) => Number.isInteger(n) && (n as number) > 0)) as SeriesNext;
      }
      this.o.outbox.setNumbers(clean);
      return true;
    } catch { return false; }
  }
  stop() { for (const t of this.timers) clearInterval(t); this.timers = []; }

  status(): OfflineStatus {
    this.o.outbox.prune();
    const s = this.o.copy.state();
    return {
      online: this.online, url: s.url, linked: !!s.key,
      waiting: this.o.outbox.waiting().length, lastSync: this.o.outbox.lastSync, lastError: this.o.outbox.broken || this.o.outbox.lastError,
      recent: this.o.outbox.items.slice(-50).reverse().filter((i) => i.state !== 'dropped').map((i) => ({ n: i.n, kind: i.kind, number: i.number, name: i.name, total: i.total, type: i.type, user: i.user, at: i.at, state: i.state, cloudNumber: i.cloudNumber, error: i.error })),
    };
  }

  /** Sends what is waiting, then refreshes the copy here (each company only once nothing of it is waiting). */
  sync(): Promise<void> {
    this.busy ??= (async () => {
      try {
        const pushed = await this.push();
        // Entries just went up: the copy here is fetched again now, so it holds them under their cloud numbers.
        await this.o.copy.run(pushed.sent + pushed.failed > 0);
        await this.refreshNumbers();
      } catch (e) { this.o.log?.('offline sync', e); }
    })().finally(() => { this.busy = null; });
    return this.busy;
  }

  /** Sends the waiting entries, oldest first. Stops at the first one the cloud cannot be reached for. */
  async push(): Promise<{ sent: number; failed: number }> {
    const s = this.o.copy.state();
    const doFetch = this.o.fetchImpl ?? fetch;
    let sent = 0, failed = 0;
    if (!s.url || !s.key) return { sent, failed };
    for (const item of [...this.o.outbox.waiting()]) {
      if (item.state !== 'waiting') continue;
      let company: ReturnType<CompanyStore['get']>;
      try { company = this.o.store.get(item.company); } catch { this.o.outbox.update(item.n, { state: 'failed', error: 'The company is no longer on this PC.' }); failed++; continue; }
      const base = this.o.outbox.base(item.company) ?? { ledger: Infinity, item: Infinity, voucher: Infinity, batch: Infinity };
      if (!Number.isFinite(base.ledger) && item.kind === 'voucher') {
        // Which parties and items were made here is not known (the copy here was never set up as working books):
        // sending ids as they are could land a bill on someone else.
        this.o.outbox.update(item.n, { state: 'failed', error: 'This PC does not know which parties and items it made itself. Enter it again in Stockwell Cloud.', sentAt: new Date().toISOString() });
        failed++; continue;
      }
      const done = this.o.outbox.items.filter((i) => i.company === item.company && (i.state === 'sent' || i.state === 'kept') && i.cloudId);
      const ids = {
        ledger: new Map(done.filter((i) => i.kind === 'ledger').map((i) => [i.localId, i.cloudId!])),
        item: new Map(done.filter((i) => i.kind === 'item').map((i) => [i.localId, i.cloudId!])),
        voucher: new Map(done.filter((i) => i.kind === 'voucher' && i.state === 'sent').map((i) => [i.localId, i.cloudId!])),
      };
      let input = item.input;
      if (item.kind === 'voucher') {
        const renumbered = new Map(done.filter((i) => i.kind === 'voucher' && i.state === 'sent' && i.number && i.cloudNumber && i.cloudNumber !== i.number).map((i) => [i.number!, i.cloudNumber!]));
        const t = forCloud(item.input, company.books, base, ids, renumbered);
        if ('missing' in t) { this.o.outbox.update(item.n, { state: 'failed', error: `It uses ${t.missing}.`, sentAt: new Date().toISOString() }); failed++; continue; }
        input = t.input;
      }
      this.o.outbox.update(item.n, { state: 'sending' });
      let res: Response;
      try {
        res = await doFetch(`${s.url}/api/copy/companies/${item.company}/offline`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${s.key}` },
          body: JSON.stringify({ user: item.user, kind: item.kind, input, sig: item.sig, at: item.at }),
          signal: AbortSignal.timeout(60_000),
        });
      } catch (e) {
        this.o.outbox.update(item.n, { state: 'waiting' });
        this.o.outbox.noteError(`Stockwell Cloud could not be reached (${(e as Error).message}).`);
        break;
      }
      const body = await res.json().catch(() => ({})) as { id?: number; number?: string; optional?: number | boolean; error?: string; kept?: { id: number; number: string } };
      // Saved, but outside the books (optional): it is not in the books, so it is "kept", never "sent".
      if (res.ok && body.id && body.optional && !body.kept) body.kept = { id: body.id, number: body.number ?? '' };
      if (res.ok && body.id && !body.kept) {
        // body.renumberedFrom: the number printed here was given to another bill meanwhile, so it took body.number.
        this.o.outbox.update(item.n, { state: 'sent', cloudId: body.id, cloudNumber: body.number ?? item.number, error: undefined, sentAt: new Date().toISOString() });
        sent++;
      } else if (res.status >= 500 || res.status === 401 || res.status === 429) {
        // The cloud is unwell, or this PC was unlinked: try again later, nothing is lost.
        const tries = (item.tries ?? 0) + 1;
        this.o.outbox.update(item.n, { state: 'waiting', tries, error: body.error ?? `Stockwell Cloud answered ${res.status}.` });
        this.o.outbox.noteError(body.error ?? `Stockwell Cloud answered ${res.status}.`);
        break;
      } else if (body.kept) {
        this.o.outbox.update(item.n, { state: 'kept', cloudId: body.kept.id, cloudNumber: body.kept.number, error: body.error ?? 'Refused', sentAt: new Date().toISOString() });
        failed++;
      } else {
        this.o.outbox.update(item.n, { state: 'failed', error: body.error ?? `Stockwell Cloud answered ${res.status}.`, sentAt: new Date().toISOString() });
        failed++;
      }
    }
    if (!this.o.outbox.waiting().length) this.o.outbox.noteSync();
    return { sent, failed };
  }

  /** Called with each fresh copy from the cloud: it becomes the books here, unless entries of it still wait. */
  install(id: string, snap: Snapshot) {
    if (this.viewing || this.o.outbox.waiting(id).length) {
      // The books stay as they are, but the logins' locked offline keys are taken: someone who logged in to the
      // cloud since can then sign what they made here (at their next login here).
      const w = snap.tables.offline_wraps;
      if (w) { try { setOfflineWraps(this.o.store.get(id).books.db, w.rows.map((r) => Object.fromEntries(w.columns.map((c, i) => [c, r[i]])) as unknown as OfflineWrap)); } catch { /* the next copy brings them */ } }
      return false;
    }
    this.o.store.install(id, snap);
    this.o.outbox.setBase(id, baseOf(this.o.store.get(id).books));
    this.o.outbox.forget(id);
    return true;
  }

  /**
   * At start: a company whose copy was never made into working books here (the PC was linked from the setup page,
   * then the internet went) gets the newest backup copy kept on this PC.
   */
  installFromFiles() {
    const root = this.o.copy.folder();
    let dirs: string[] = [];
    try { dirs = fs.readdirSync(root).filter((d) => /^\d{6} /.test(d)); } catch { return; }
    for (const d of dirs) {
      const id = d.slice(0, 6);
      if (this.o.outbox.base(id)) continue;
      const newest = fs.readdirSync(path.join(root, d)).filter((n) => n.endsWith('.swbk')).sort().pop();
      if (!newest) continue;
      try {
        const bytes = new Uint8Array(fs.readFileSync(path.join(root, d, newest)));
        unpackSnapshot(bytes).then((snap) => { if (!this.o.outbox.base(id)) { this.install(id, snap); this.keepOnly(dirs.map((x) => x.slice(0, 6))); } }).catch((e) => this.o.log?.('offline copy', e));
      } catch (e) { this.o.log?.('offline copy', e); }
    }
  }

  /** Companies no longer in the cloud (and the empty one made at first start) are taken off this PC. */
  keepOnly(ids: string[]) {
    if (this.viewing) return;
    for (const c of this.o.store.list()) {
      if (ids.includes(c.id) || this.o.outbox.waiting(c.id).length) continue;
      this.o.store.remove(c.id);
      this.o.outbox.dropBase(c.id);
    }
  }
}
