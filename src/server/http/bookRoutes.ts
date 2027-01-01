// Every route that works on one company's books, the same on the main PC and on Cloudflare.
// Routes that need the PC itself (company folders, backups to folders, TallyPrime on port 9000) are in app.ts.
import { BooksError, VOUCHER_TYPES, type Books } from '../books';
import * as R from '../reports';
import { gstr1, gstr3b, gstr2bMatch, ewayBillJson, ewayCandidates, periodRange } from '../gstExport';
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { packSnapshot, takeSnapshot } from '../snapshot';
import { billMessage, invoiceHtml, reminderMessage, BILL_PAPERS, type BillPaper } from '../invoice';
import { tallyDayBookXml, tallyMastersXml } from '../tallyExport';
import { fetchTallyMasters, importTallyMasters, parseTallyMasters } from '../tally';
import { importTallyXml } from '../tallyImport';
import { STATES, GST_RATES } from '../../core/gst';
import { financialYear, todayISO } from '../../core/dates';
import { siteContext, type Router, type Site } from './router';
import type { Users } from '../users';

export interface BookRouteOptions {
  version: string;
  logError(where: string, err: unknown): void;
  /** Extra company fields the screens use on this kind of server (backup folders on the PC). */
  companyExtras?(site: Site): Record<string, unknown>;
  /** Masters straight from TallyPrime: only where Stockwell runs next to TallyPrime (the main PC). */
  tallyFromUrl?: boolean;
  /** Where this server runs, for the screens: the PC app, or the cloud. */
  host: 'pc' | 'cloud';
  /** Bills can be opened by the customer from a link (only where the server is on the internet). */
  shareLinks?: boolean;
  /** Checked before a new login is made: the cloud's plan may limit how many users a company has. */
  beforeUserCreate?(site: Site): Promise<void> | void;
  /** After a login's password was changed or it was switched off or on: the cloud does the same in the firm's other
   *  companies (one login opens them all). by: who made the change. */
  afterUserChange?(site: Site, c: { by: { id: number; name: string; role: string }; name: string; patch: { password?: string; active?: boolean } }): Promise<void> | void;
  /** More for the screens in /api/meta (the cloud's licence state). */
  metaExtras?(site: Site): Promise<Record<string, unknown>> | Record<string, unknown>;
}

const LINK_DAYS = 90;
const linkKey = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
const BILL_PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

type Q = Record<string, string | undefined>;

/** A Books (or Users) that always means "the company this request is for". */
export function perSite<T extends object>(pick: (s: Site) => T): T {
  const target = () => {
    const s = siteContext.getStore();
    if (!s) throw new Error('No company for this request.');
    return pick(s) as Record<string | symbol, unknown>;
  };
  return new Proxy({} as T, {
    get(_t, k) {
      const t = target();
      const v = t[k];
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
    set(_t, k, v) { target()[k] = v; return true; },
    has(_t, k) { return k in target(); },
  });
}

const maxDate = (a: string, b: string) => (a > b ? a : b);

export function bookRoutes(r: Router, opts: BookRouteOptions) {
  const books = perSite<Books>((s) => s.books);
  const users = perSite<Users>((s) => s.users);
  const num = (v: string | undefined) => (v === undefined || v === '' ? undefined : Number(v));
  /** A text filter from the address: blank means no filter. */
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 100) : undefined);
  const asOf = (q: Q) => q.to || q.asOf || todayISO();

  // ----- logins -----
  r.get('/api/session', async (req) => ({
    usersEnabled: users.enabled(),
    user: users.fromToken(req.token),
    // Tells a second PC why it cannot open the books yet.
    needsOwnerSetup: !users.enabled() && !req.isLocal,
  }));
  r.post('/api/login', async (req, reply) => {
    const b = (req.body ?? {}) as { name?: unknown; password?: unknown; code?: unknown };
    const r2 = await users.login(b.name, b.password, req.ip, b.code);
    // With a login cookie the token never reaches the page's scripts.
    if (reply.usesCookies) { reply.loginCookie(r2.token); return { token: null, user: r2.user }; }
    return r2;
  });
  r.post('/api/logout', async (req, reply) => { if (req.token) users.logout(req.token); reply.loginCookie(''); return { ok: true }; });
  r.post('/api/print-ticket', async (req) => ({ ticket: req.user ? users.ticket(req.user.id) : null }));
  r.get('/api/users', async () => users.list());
  r.post('/api/users', async (req) => { await opts.beforeUserCreate?.(req.site); return users.create(req.body as never); });
  r.put('/api/users/:id', async (req) => {
    const id = Number((req.params as Q).id);
    const patch = (req.body ?? {}) as { active?: unknown; password?: unknown; role?: unknown };
    const self = req.user?.id === id;
    if (self && patch.active === false) throw new BooksError('You cannot switch off your own login. Ask an Owner.');
    // Switching a disabled login back on counts against the plan's users, like a new one.
    if (patch.active === true && !users.get(id).active) await opts.beforeUserCreate?.(req.site);
    const before = users.get(id);
    const after = users.update(id, req.body as never, self ? req.token : null);
    if (req.user) await opts.afterUserChange?.(req.site, { by: req.user, name: before.name, patch: { ...(typeof patch.password === 'string' ? { password: patch.password } : {}), ...(typeof patch.active === 'boolean' ? { active: patch.active } : {}) } });
    return after;
  });
  // Anyone logged in changes their own password (a Billing operator too), with the current one.
  r.put('/api/me/password', async (req) => {
    const b = (req.body ?? {}) as { current?: unknown; password?: unknown };
    const u = await users.changeOwnPassword(me(req).id, b.current, b.password, req.token);
    await opts.afterUserChange?.(req.site, { by: req.user!, name: u.name, patch: { password: b.password as string } });
    return { ok: true };
  });

  // The whole company as one .swbk file (not locked): the Owner keeps it, or brings it in elsewhere
  // (Stockwell Cloud from the office PC, or the office PC from the cloud).
  r.get('/api/backup/download', async (req, reply) => {
    const co = books.company();
    const name = co.name.replace(/[^A-Za-z0-9 &().-]+/g, '').trim().slice(0, 60) || req.site.id;
    reply.header('content-disposition', `attachment; filename="${name} ${todayISO()}.swbk"`).header('cache-control', 'no-store');
    return packSnapshot(takeSnapshot(books.db, { app: opts.version, company: { id: req.site.id, name: co.name } }), undefined, { check: true });
  });

  // Two-step login: each user turns it on for their own login, with a phone app (Google or Microsoft Authenticator).
  const me = (req: { user: { id: number } | null }) => req.user ?? (() => { throw new BooksError('Log in first: two-step login belongs to a user\'s own login.'); })();
  r.get('/api/two-step', async (req) => {
    const u = users.get(me(req).id);
    return { on: !!u.two_step, recoveryLeft: u.two_step ? users.recoveryLeft(u.id) : 0 };
  });
  r.post('/api/two-step/start', async (req) => {
    const s = users.startTwoStep(me(req).id, `Stockwell (${books.company().name})`.slice(0, 60));
    const svg = await QRCode.toString(s.uri, { type: 'svg', margin: 1, width: 200 });
    return { ...s, qr: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` };
  });
  r.post('/api/two-step/confirm', async (req) => users.confirmTwoStep(me(req).id, (req.body as { code?: unknown } | null)?.code));
  r.post('/api/two-step/off', async (req) => users.stopTwoStep(me(req).id, (req.body as { password?: unknown } | null)?.password));

  // ----- reference data -----
  r.get('/api/meta', async (req) => ({
    ...(await opts.metaExtras?.(req.site)),
    states: STATES, gstRates: GST_RATES, voucherTypes: VOUCHER_TYPES, today: todayISO(), version: opts.version, host: opts.host, shareLinks: !!opts.shareLinks, godowns: books.godowns(), priceLevels: books.priceLevels(),
  }));
  // Every change to the books writes an edit-log row, so its newest id tells open screens on any PC that something changed.
  // Each open Stockwell asks every few seconds, which also tells the main PC how many PCs are working now.
  const lastSeen = new Map<string, number>();
  r.get('/api/changes', async (req) => {
    const now = Date.now();
    lastSeen.set(req.ip, now);
    for (const [ip, t] of lastSeen) if (now - t > 20_000) lastSeen.delete(ip);
    // c: a short fingerprint of the company settings (one row), so open screens pick up a change made elsewhere.
    let c = 5381;
    for (const ch of JSON.stringify(books.company())) c = ((c * 33) ^ ch.charCodeAt(0)) >>> 0;
    return { v: (books.db.prepare(`SELECT COALESCE(MAX(id),0) AS v FROM audit`).get() as { v: number }).v, pcs: lastSeen.size, c };
  });
  r.get('/api/company', async (req) => ({
    ...books.company(), fy: financialYear(todayISO()), ...(opts.companyExtras?.(req.site) ?? { default_backup_dir: '', backup_subfolder: '' }),
    // The main PC's folders mean nothing on another PC, and are not for every PC on the network to read.
    ...(opts.host === 'pc' && !req.isLocal ? { backup_dir: '', cloud_backup_dir: '', default_backup_dir: '' } : {}),
    id: req.site.id,
  }));
  r.put('/api/company', async (req) => {
    // _before: the settings as the screen showed them, for the fields it changes. If someone else changed one of
    // those meanwhile, the save is refused, so nobody's change is silently undone (the lock date above all).
    const { _before, ...patch } = (req.body ?? {}) as Record<string, unknown> & { _before?: Record<string, unknown> };
    if (_before && typeof _before === 'object') {
      const now = books.company() as unknown as Record<string, unknown>;
      const same = (a: unknown, b: unknown) => String(a ?? '').trim() === String(b ?? '').trim() || (a !== '' && b !== '' && a != null && b != null && Number(a) === Number(b));
      const clash = Object.keys(patch).filter((k) => k in _before && k in now && !same(_before[k], now[k]) && !same(patch[k], now[k]));
      if (clash.length) throw new BooksError(`Someone else changed ${clash.map((k) => k.replace(/_/g, ' ')).join(', ')} after you opened this screen. Press Esc and open it again to see their change, then make yours.`);
    }
    return books.updateCompany(patch as Record<string, never>);
  });

  // ----- accounting masters -----
  r.get('/api/groups', async () => books.groups());
  r.get('/api/salesmen', async () => books.salesmen());
  // Areas (beats/routes) already used on parties, for the pick lists.
  r.get('/api/areas', async () => (books.db.prepare(`SELECT DISTINCT beat AS name FROM ledgers WHERE TRIM(COALESCE(beat,''))<>'' ORDER BY beat COLLATE NOCASE`).all() as { name: string }[]).map((r) => r.name));
  r.post('/api/salesmen', async (req) => books.createSalesman(req.body as Record<string, unknown>));
  r.put('/api/salesmen/:id', async (req) => books.updateSalesman(Number((req.params as Q).id), req.body as Record<string, unknown>));
  r.delete('/api/salesmen/:id', async (req) => books.deleteSalesman(Number((req.params as Q).id)));
  r.post('/api/groups', async (req) => books.createGroup(req.body as never));
  r.put('/api/groups/:id', async (req) => books.updateGroup(Number((req.params as Q).id), req.body as never));
  r.delete('/api/groups/:id', async (req) => { books.deleteGroup(Number((req.params as Q).id)); return { ok: true }; });
  r.get('/api/ledgers', async (req) => {
    const balances = new Map(R.yearBalances(books, asOf(req.query as Q)).map((b) => [b.id, b.balance]));
    return books.ledgers().map((l) => ({ ...l, balance: balances.get(l.id) ?? 0, bill_wise: books.isBillWise(l.id) }));
  });
  r.get('/api/ledgers/:id', async (req) => {
    const id = Number((req.params as Q).id);
    return { ...books.ledger(id), rev: books.rev('ledger', id), bill_wise: books.isBillWise(id), opening_bills: books.openingBills(id) };
  });
  r.post('/api/ledgers', async (req) => books.createLedger(req.body as never));
  r.put('/api/ledgers/:id', async (req) => books.updateLedger(Number((req.params as Q).id), req.body as never));
  r.delete('/api/ledgers/:id', async (req) => { books.deleteLedger(Number((req.params as Q).id)); return { ok: true }; });

  // ----- inventory masters -----
  r.get('/api/units', async () => books.units());
  r.post('/api/units', async (req) => books.createUnit(req.body as never));
  r.put('/api/units/:id', async (req) => books.updateUnit(Number((req.params as Q).id), req.body as never));
  r.delete('/api/units/:id', async (req) => { books.deleteUnit(Number((req.params as Q).id)); return { ok: true }; });
  r.get('/api/stock-groups', async () => books.stockGroups());
  r.put('/api/stock-groups/:id', async (req) => books.updateStockGroup(Number((req.params as Q).id), (req.body as { name?: string } | null)?.name ?? ''));
  r.delete('/api/stock-groups/:id', async (req) => { books.deleteStockGroup(Number((req.params as Q).id)); return { ok: true }; });
  r.post('/api/stock-groups', async (req) => books.createStockGroup((req.body as { name: string }).name));
  r.get('/api/items', async () => {
    const stock = new Map(R.stockSummary(books, todayISO()).map((s) => [s.id, s.closing_qty]));
    return (books.items() as { id: number }[]).map((i) => ({ ...i, stock: stock.get(i.id) ?? 0 }));
  });
  r.get('/api/items/:id', async (req) => {
    const id = Number((req.params as Q).id);
    const item = books.item(id);
    return {
      ...item,
      rev: books.rev('item', id),
      rates: books.db.prepare(`SELECT from_date, gst_rate FROM item_gst_rates WHERE item_id=? ORDER BY from_date`).all(id),
      prices: Object.fromEntries((books.db.prepare(`SELECT level, rate FROM price_list WHERE item_id=?`).all(id) as { level: string; rate: number }[]).map((p) => [p.level, p.rate])),
    };
  });
  r.post('/api/items', async (req) => books.createItem(req.body as never));
  r.put('/api/items/:id', async (req) => books.updateItem(Number((req.params as Q).id), req.body as never));
  r.delete('/api/items/:id', async (req) => { books.deleteItem(Number((req.params as Q).id)); return { ok: true }; });
  r.get('/api/items/:id/batches', async (req) => {
    const q = req.query as Q;
    return books.batches(Number((req.params as Q).id), q.asOf, 0, q.godownId ? Number(q.godownId) : null);
  });
  r.post('/api/items/gst-rate', async (req) => books.changeGstRate(req.body as never));
  r.delete('/api/items/:id/gst-rate', async (req) => books.removeGstRate(Number((req.params as Q).id), String((req.query as Q).from ?? '')));
  r.put('/api/items/:id/prices', async (req) => books.setPrices(Number((req.params as Q).id), (req.body ?? {}) as Record<string, unknown>));
  r.get('/api/godowns', async () => books.godowns());
  r.post('/api/godowns', async (req) => books.createGodown((req.body as { name?: string } | null)?.name ?? ''));
  r.put('/api/godowns/:id', async (req) => books.renameGodown(Number((req.params as Q).id), (req.body as { name?: string } | null)?.name ?? ''));
  /** Alt+S stock query: stock by godown and batch, and the last rates, for one item. */
  r.delete('/api/godowns/:id', async (req) => { books.deleteGodown(Number((req.params as Q).id)); return { ok: true }; });
  r.get('/api/items/:id/query', async (req) => {
    const id = Number((req.params as Q).id);
    const item = books.item(id);
    const on = (req.query as Q).asOf || todayISO();
    const godowns = books.godowns().map((g) => ({ ...g, qty: books.stockOf(id, on, 0, g.id) })).filter((g) => g.qty !== 0 || g.id === 1);
    const lastRate = (type: string) => books.db.prepare(`SELECT v.date, v.number, p.name AS party, iv.rate FROM inventory iv JOIN vouchers v ON v.id=iv.voucher_id
      LEFT JOIN ledgers p ON p.id=v.party_id WHERE iv.item_id=? AND v.type=? AND v.cancelled=0 AND v.optional=0 ORDER BY v.date DESC, v.id DESC LIMIT 5`).all(id, type);
    return { item, rate: books.rateOn(item, on), stock: books.stockOf(id, on), godowns, batches: books.batches(id, on).filter((b) => b.qty !== 0), purchases: lastRate('purchase'), sales: lastRate('sales') };
  });

  // ----- vouchers -----
  r.get('/api/vouchers', async (req) => {
    const q = req.query as Q;
    return books.vouchers({ from: q.from, to: q.to, type: q.type, ledgerId: num(q.ledgerId) });
  });
  r.get('/api/vouchers/next-number', async (req) => {
    const q = req.query as Q;
    return books.nextNumber(q.type as never, q.date || todayISO());
  });
  r.get('/api/vouchers/:id', async (req) => books.voucher(Number((req.params as Q).id)));
  r.post('/api/vouchers', async (req) => books.createVoucher(req.body as never));
  r.put('/api/vouchers/:id', async (req) => books.updateVoucher(Number((req.params as Q).id), req.body as never));
  r.delete('/api/vouchers/:id', async (req) => books.deleteVoucher(Number((req.params as Q).id)));
  r.post('/api/vouchers/:id/cancel', async (req) => books.cancelVoucher(Number((req.params as Q).id)));
  r.post('/api/vouchers/:id/bounce', async (req) => books.bounceCheque(Number((req.params as Q).id), (req.body ?? {}) as never));
  r.put('/api/vouchers/:id/bank-date', async (req) => books.setBankDate(Number((req.params as Q).id), (req.body as { date?: string } | null)?.date ?? null));
  /** Page Up / Page Down in a voucher: the previous or next voucher of the same type. */
  r.get('/api/vouchers/:id/neighbour', async (req) => {
    const id = Number((req.params as Q).id);
    const q = req.query as Q;
    const next = q.dir === 'next';
    if (!id) {
      const last = books.db.prepare(`SELECT id, type FROM vouchers WHERE type=? ORDER BY date DESC, id DESC LIMIT 1`).get(q.type ?? '');
      return last ?? null;
    }
    const v = books.db.prepare(`SELECT id, type, date FROM vouchers WHERE id=?`).get(id) as { id: number; type: string; date: string } | undefined;
    if (!v) throw new BooksError('Voucher not found.');
    return books.db.prepare(`SELECT id, type FROM vouchers WHERE type=? AND ${next ? '(date>? OR (date=? AND id>?))' : '(date<? OR (date=? AND id<?))'}
      ORDER BY date ${next ? 'ASC' : 'DESC'}, id ${next ? 'ASC' : 'DESC'} LIMIT 1`).get(v.type, v.date, v.date, v.id) ?? null;
  });
  /** Ctrl+R / Alt+R: the narration of the last voucher of this type (and party, with Alt+R). */
  r.get('/api/vouchers/last-narration', async (req) => {
    const q = req.query as Q;
    const row = books.db.prepare(`SELECT narration FROM vouchers WHERE type=? AND narration<>'' ${q.partyId ? 'AND party_id=?' : ''} ORDER BY id DESC LIMIT 1`)
      .get(...[q.type ?? '', ...(q.partyId ? [Number(q.partyId)] : [])]) as { narration: string } | undefined;
    return { narration: row?.narration ?? '' };
  });
  r.put('/api/vouchers/:id/ewb', async (req) => {
    const id = Number((req.params as Q).id);
    const ewbNo = String((req.body as { ewbNo?: unknown } | null)?.ewbNo ?? '').trim();
    if (ewbNo && !/^\d{12}$/.test(ewbNo)) throw new BooksError('An e-Way Bill number has 12 digits.');
    const v = books.db.prepare(`SELECT ewb_no, cancelled, date, number FROM vouchers WHERE id=?`).get(id) as { ewb_no: string | null; cancelled: number; date: string; number: string } | undefined;
    if (!v) throw new BooksError('Voucher not found.');
    // The e-Way Bill number is printed on the bill: a bill in a locked (GST-filed) period keeps the one it had.
    books.assertOpen(v.date, v.number);
    if (v.cancelled) throw new BooksError('This voucher is cancelled. Cancel its e-Way Bill on the portal too.');
    books.db.transaction(() => {
      books.db.prepare(`UPDATE vouchers SET ewb_no=? WHERE id=?`).run(ewbNo || null, id);
      books.audit('voucher', id, 'ewb', { before: v.ewb_no ?? '', after: ewbNo });
    })();
    return books.voucher(id);
  });
  r.get('/api/vouchers/:id/print', async (req, reply) => {
    const paper = (req.query as Q).paper;
    if (paper !== undefined && !BILL_PAPERS.includes(paper as BillPaper)) throw new BooksError('Bill paper must be a4, a5, 80mm or 58mm.');
    reply.type('text/html; charset=utf-8');
    // The bill page runs no scripts at all, whatever a name or address in it says.
    reply.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:");
    reply.header('X-Content-Type-Options', 'nosniff');
    return invoiceHtml(books, Number((req.params as Q).id), paper as BillPaper | undefined);
  });
  r.get('/api/vouchers/:id/whatsapp', async (req) => {
    const id = Number((req.params as Q).id);
    // In the cloud the customer gets a link to the bill (a browser cannot attach a PDF to a WhatsApp chat).
    if (!opts.shareLinks || (req.query as Q).link !== '1') return billMessage(books, id);
    const v = books.db.prepare(`SELECT type, cancelled FROM vouchers WHERE id=?`).get(id) as { type: string; cancelled: number } | undefined;
    if (!v) throw new BooksError('Voucher not found.');
    const token = crypto.randomBytes(24).toString('hex');
    books.db.prepare(`DELETE FROM bill_links WHERE expires<?`).run(Date.now());
    books.db.prepare(`INSERT INTO bill_links (key, voucher_id, expires) VALUES (?, ?, ?)`).run(linkKey(token), id, Date.now() + LINK_DAYS * 86_400_000);
    return { ...billMessage(books, id, `${req.origin}/api/bill/${req.site.id}/${token}`), linkDays: LINK_DAYS };
  });
  // The bill a customer opens from the link: no login, only that one bill, for a limited time.
  if (opts.shareLinks) {
    r.get('/api/bill/:company/:token', async (req, reply) => {
      const p = req.params as Q;
      const row = /^[0-9a-f]{48}$/.test(p.token ?? '') && p.company === req.site.id
        ? books.db.prepare(`SELECT voucher_id, expires FROM bill_links WHERE key=?`).get(linkKey(p.token!)) as { voucher_id: number; expires: number } | undefined : undefined;
      reply.header('Content-Security-Policy', BILL_PAGE_CSP).header('Cache-Control', 'private, no-store');
      if (!row || row.expires < Date.now()) {
        reply.status(404).type('text/html; charset=utf-8');
        return '<!doctype html><meta charset="utf-8"><title>Bill</title><p style="font-family:sans-serif;padding:24px">This bill link has expired or is not right. Please ask the shop to send it again.</p>';
      }
      reply.type('text/html; charset=utf-8');
      return invoiceHtml(books, row.voucher_id);
    });
  }

  // ----- reports -----
  r.get('/api/reports/trial-balance', async (req) => R.trialBalance(books, asOf(req.query as Q)));
  r.get('/api/reports/profit-loss', async (req) => {
    const q = req.query as Q;
    const to = asOf(q);
    return R.profitAndLoss(books, q.from || maxDate(financialYear(to).start, books.company().books_from), to);
  });
  r.get('/api/reports/balance-sheet', async (req) => R.balanceSheet(books, asOf(req.query as Q)));
  r.get('/api/reports/ledger/:id', async (req) => {
    const q = req.query as Q;
    const to = asOf(q);
    return R.ledgerStatement(books, Number((req.params as Q).id), q.from || maxDate(financialYear(to).start, books.company().books_from), to);
  });
  r.get('/api/reports/day-book', async (req) => {
    const q = req.query as Q;
    const to = asOf(q);
    return R.dayBook(books, q.from || to, to, text(q.salesman));
  });
  r.get('/api/reports/stock-summary', async (req) => {
    const q = req.query as Q;
    return R.stockSummary(books, asOf(q), q.from);
  });
  r.get('/api/reports/outstanding', async (req) => {
    const q = req.query as Q;
    const bills = books.pendingBills({ asOf: asOf(q), ledgerId: num(q.ledgerId) });
    const kind = q.kind ?? 'receivable';
    const sm = text(q.salesman)?.toLowerCase();
    // By party, as in Tally: a customer's advance or on-account receipt stays with the customer (and reduces what he
    // owes), so the receivables total always equals the debtors' ledger balances. The same for suppliers.
    const side = new Map<number, 'receivable' | 'payable'>();
    const sideOf = (ledgerId: number) => {
      if (!side.has(ledgerId)) side.set(ledgerId, books.groupPath(books.ledger(ledgerId).group_id).includes('Sundry Creditors') ? 'payable' : 'receivable');
      return side.get(ledgerId)!;
    };
    // kind=all: both sides in one read of the pending bills, each bill marked with its side.
    if (kind === 'all') return bills.filter((b) => !sm || (b.salesman || '').toLowerCase() === sm).map((b) => ({ ...b, side: sideOf(b.ledger_id) }));
    return bills.filter((b) => sideOf(b.ledger_id) === kind && (!sm || (b.salesman || '').toLowerCase() === sm));
  });
  r.get('/api/reports/pending-bills/:ledgerId', async (req) => books.pendingBills({ ledgerId: Number((req.params as Q).ledgerId), asOf: (req.query as Q).asOf || undefined }));
  r.get('/api/reports/alerts', async (req) => R.alerts(books, asOf(req.query as Q), opts.host));
  r.get('/api/dashboard', async (req) => R.dashboard(books, asOf(req.query as Q), opts.host));
  const range = (q: Q) => {
    const to = asOf(q);
    return { from: q.from || maxDate(financialYear(to).start, books.company().books_from), to };
  };
  r.get('/api/reports/register', async (req) => { const q = req.query as Q; const r = range(q); return R.register(books, q.type || 'sales', r.from, r.to, text(q.salesman)); });
  r.get('/api/reports/sales-by', async (req) => { const q = req.query as Q; const r = range(q); return R.salesBy(books, q.by || 'party', r.from, r.to, {
      salesman: text(q.salesman), beat: text(q.beat), partyId: num(q.partyId), itemId: num(q.itemId), stockGroupId: num(q.stockGroupId),
      ...(q.lite === '1' ? { lite: true } : {}),
    });
  });
  r.get('/api/reports/godown-stock', async (req) => R.godownStock(books, asOf(req.query as Q)));
  r.get('/api/reports/scheme-claims', async (req) => { const r = range(req.query as Q); return R.schemeClaims(books, r.from, r.to); });
  r.get('/api/reports/brs/:ledgerId', async (req) => R.bankReconciliation(books, Number((req.params as Q).ledgerId), asOf(req.query as Q)));
  r.get('/api/reports/pdc', async (req) => R.pdcRegister(books, asOf(req.query as Q)));
  r.get('/api/reports/pending-orders', async (req) => {
    const kind = String((req.query as Q).kind ?? '');
    return R.pendingOrders(books, kind === 'purchase' || kind === 'rejection_in' || kind === 'rejection_out' ? kind : 'sales');
  });
  r.get('/api/reports/tds', async (req) => { const r = range(req.query as Q); return R.tdsRegister(books, r.from, r.to); });
  r.get('/api/reports/reminder/:ledgerId', async (req) => reminderMessage(books, Number((req.params as Q).ledgerId)));
  // Said by the screens once WhatsApp has been opened with the reminder.
  r.post('/api/reports/reminder/:ledgerId/sent', async (req) => {
    const id = Number((req.params as Q).ledgerId);
    books.noteReminder(id, reminderMessage(books, id).total);
    return { ok: true };
  });
  r.get('/api/reports/reminders', async (req) => books.lastReminders(num((req.query as Q).ledgerId)));

  // ----- GST -----
  r.get('/api/gst/gstr1', async (req) => {
    const q = req.query as Q;
    return gstr1(books, q.period || todayISO().slice(0, 7), { toPeriod: q.toPeriod || undefined, iff: q.iff === '1' });
  });
  r.get('/api/gst/gstr3b', async (req) => { const q = req.query as Q; return gstr3b(books, q.period || todayISO().slice(0, 7), q.toPeriod || undefined); });
  r.post('/api/gst/gstr2b', async (req) => {
    const b = (req.body ?? {}) as { json?: unknown; period?: string; toPeriod?: string };
    let data = b.json;
    if (typeof data === 'string') { try { data = JSON.parse(data); } catch { throw new BooksError('The GSTR-2B file is not valid JSON.'); } }
    const { from, to } = periodRange(b.period || todayISO().slice(0, 7), b.toPeriod || undefined);
    return gstr2bMatch(books, data, from, to);
  }, { bodyLimit: 20 * 1024 * 1024 });
  r.get('/api/gst/eway-candidates', async (req) => {
    const q = req.query as Q;
    const to = asOf(q);
    return ewayCandidates(books, q.from || to, to, q.all === '1');
  });
  r.post('/api/gst/eway-json', async (req) => ewayBillJson(books, Array.isArray((req.body as { ids?: unknown })?.ids) ? (req.body as { ids: number[] }).ids : (() => { throw new BooksError('Choose the bills for the e-Way Bill.'); })()));

  // ----- utilities -----
  // A Tally export file (masters, Day Book or both), or (on the main PC) the masters straight from TallyPrime.
  r.post('/api/import/tally', async (req) => {
    const body = (req.body ?? {}) as { xml?: string; url?: string };
    if (body.xml !== undefined && typeof body.xml !== 'string') throw new BooksError('The Tally file could not be read.');
    if (body.xml !== undefined) return importTallyXml(books, body.xml);
    if (!opts.tallyFromUrl) throw new BooksError('Bringing masters straight from TallyPrime works from Stockwell on the office PC. Here, choose the Tally export file instead.');
    const m = parseTallyMasters(await fetchTallyMasters(text(body.url) || 'http://localhost:9000'));
    return { ...importTallyMasters(books, m), vouchers: null };
  }, { bodyLimit: 400 * 1024 * 1024 });
  // One company's Tally XML files, for a browser to download (the PC app writes them into a folder instead).
  r.get('/api/export/tally-files', async (req) => {
    const day = tallyDayBookXml(books);
    return { id: req.site.id, name: books.company().name, masters: tallyMastersXml(books), dayBook: day.xml, vouchers: day.count };
  });
  r.get('/api/audit', async (req) => books.auditLog(req.query as Q));
  r.post('/api/client-error', async (req) => {
    const b = (req.body ?? {}) as { message?: string; stack?: string };
    opts.logError('screen', Object.assign(new Error(String(b.message ?? '').slice(0, 500)), { stack: String(b.stack ?? '').slice(0, 8000) }));
    return { ok: true };
  }, { bodyLimit: 32 * 1024 });
}
