// A bench Worker: a year of the firm's volume in one company object, and each screen's work as one request,
// so the runner can see the time and the database rows each one costs on Cloudflare's own runtime (workerd).
import { DurableSqlDb, type DurableStorageLike } from '../../../../src/server/sql/durable';
import { setupBooks } from '../../../../src/server/schema';
import { Books } from '../../../../src/server/books';
import { Users } from '../../../../src/server/users';
import * as R from '../../../../src/server/reports';
import { gstr1, gstr3b, ewayCandidates } from '../../../../src/server/gstExport';
import { tallyDayBookXml, tallyMastersXml } from '../../../../src/server/tallyExport';
import { takeSnapshot, packSnapshot, unpackSnapshot, restoreSnapshot, fingerprint } from '../../../../src/server/snapshot';

interface Ctx { storage: DurableStorageLike }
const DAYS = Number((globalThis as any).BENCH_DAYS ?? 365), BILLS = 30, LINES = 8, PARTIES = 300, ITEMS = 400;
const day0 = Date.UTC(2026, 3, 1);
const dateOf = (d: number) => new Date(day0 + d * 864e5).toISOString().slice(0, 10);
const AS_OF = dateOf(DAYS - 1);

function seedMasters(b: Books) {
  setupBooks(b.db);
  const g = (n: string) => b.groupByName(n).id;
  b.updateCompany({ name: 'Bench Traders', books_from: '2026-04-01', gstin: gstin(9999), state_code: '21' } as never);
  const pcs = (b.units() as { id: number; symbol: string }[]).find((u) => u.symbol === 'Pcs')!.id;
  for (let i = 0; i < PARTIES; i++) b.createLedger({ name: `Shop ${i}`, group_id: g('Sundry Debtors'), credit_days: 15, state_code: '21', gstin: i % 2 ? '' : gstin(i), beat: `Beat ${i % 6}` } as never);
  b.createLedger({ name: 'Supplier', group_id: g('Sundry Creditors'), state_code: '21' } as never);
  b.createLedger({ name: 'SBI', group_id: g('Bank Accounts') } as never);
  for (let i = 0; i < ITEMS; i++) b.createItem({ name: `Item ${i}`, unit_id: pcs, hsn: '0405', gst_rate: [0, 5, 12, 18][i % 4], sale_rate: 10000, purchase_rate: 9000, opening_qty: 1_000_000, opening_value: 9_000_000_000 } as never);
}
const C = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** A GSTIN with the right check digit, for a made-up PAN. */
function gstin(n: number) {
  const g = `21AAAP${String.fromCharCode(65 + (n % 26))}${String(n).padStart(4, '0')}F1Z`;
  let sum = 0;
  for (let i = 0; i < 14; i++) { const p = C.indexOf(g[i]) * (i % 2 ? 2 : 1); sum += Math.floor(p / 36) + (p % 36); }
  return g + C[(36 - (sum % 36)) % 36];
}
const ids = (b: Books, sql: string) => (b.db.prepare(sql).all() as { id: number }[]).map((r) => r.id);

function seedDays(b: Books, from: number, to: number) {
  const parties = ids(b, `SELECT l.id FROM ledgers l JOIN groups g ON g.id=l.group_id WHERE g.name='Sundry Debtors' ORDER BY l.id`);
  const items = ids(b, `SELECT id FROM items ORDER BY id`);
  const bank = (b.db.prepare(`SELECT id FROM ledgers WHERE name='SBI'`).get() as { id: number }).id;
  for (let day = from; day < Math.min(to, DAYS); day++) {
    const date = dateOf(day);
    for (let k = 0; k < BILLS; k++) {
      const lines = Array.from({ length: LINES }, (_, j) => ({ itemId: items[(day * 7 + k * 13 + j * 31) % ITEMS], qty: 1 + j, rate: 10000 }));
      const v = b.createVoucher({ type: 'sales', date, partyId: parties[(day * BILLS + k) % PARTIES], lines } as never) as { number: string; total: number; party_id: number };
      // Two in three bills are paid a week later.
      if (k % 3 && day + 7 < DAYS) {
        b.createVoucher({ type: 'receipt', date: dateOf(day + 7), accountId: bank, entries: [{ ledgerId: parties[(day * BILLS + k) % PARTIES], amount: v.total, bills: [{ ref: v.number, amount: v.total }] }] } as never);
      }
    }
  }
}

export class CompanyBooks {
  constructor(private ctx: Ctx) {}
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    // ?trace=1 lists the statements that read the most rows.
    const trace = new Map<string, { n: number; read: number; written: number }>();
    const storage: DurableStorageLike = url.searchParams.get('trace') ? {
      transactionSync: (fn) => this.ctx.storage.transactionSync(fn),
      sql: { exec: (sql: string, ...v: unknown[]) => {
        const c = this.ctx.storage.sql.exec(sql, ...v);
        const rows = [...c.raw()];
        const t = trace.get(sql) ?? { n: 0, read: 0, written: 0 };
        t.n++; t.read += c.rowsRead ?? 0; t.written += c.rowsWritten ?? 0; trace.set(sql, t);
        return { raw: () => rows[Symbol.iterator](), columnNames: c.columnNames, rowsRead: c.rowsRead, rowsWritten: c.rowsWritten };
      } },
    } : this.ctx.storage;
    const db = new DurableSqlDb(storage);
    const b = new Books(db);
    const q = (k: string) => url.searchParams.get(k) ?? '';
    const party = () => (b.db.prepare(`SELECT id FROM ledgers WHERE name='Shop 5'`).get() as { id: number }).id;
    try {
      let out: unknown = null;
      switch (url.pathname) {
        case '/masters': seedMasters(b); break;
        case '/days': seedDays(b, Number(q('from')), Number(q('to'))); break;
        case '/user': new Users(b).create({ name: 'Papa', role: 'owner', password: 'secret123' }); break;
        case '/login': out = (await new Users(b).login('Papa', 'secret123', 'bench')).user.name; break;
        case '/session': { // what every screen's request does first: find the login
          const t = (await new Users(b).login('Papa', 'secret123', 'bench')).token;
          out = t.length; break;
        }
        case '/sale': out = (b.createVoucher({ type: 'sales', date: AS_OF, partyId: party(), lines: Array.from({ length: LINES }, (_, j) => ({ itemId: j + 1, qty: 1, rate: 10000 })) } as never) as { number: string }).number; break;
        case '/trial-balance': out = R.trialBalance(b, AS_OF).totalDr; break;
        case '/balance-sheet': R.balanceSheet(b, AS_OF); break;
        case '/profit-loss': R.profitAndLoss(b, '2026-04-01', AS_OF); break;
        case '/stock-summary': out = R.stockSummary(b, AS_OF).length; break;
        case '/day-book': out = R.dayBook(b, AS_OF, AS_OF).length; break;
        case '/ledger': R.ledgerStatement(b, party(), '2026-04-01', AS_OF); break;
        case '/pending-bills': out = b.pendingBills({ asOf: AS_OF }).length; break;
        case '/alerts': R.alerts(b, AS_OF, 'cloud'); break;
        case '/dashboard': R.dashboard(b, AS_OF, 'cloud'); break;
        case '/sales-register': R.register(b, 'sales', '2026-04-01', AS_OF); break;
        case '/sales-by-party': R.salesBy(b, 'party', '2026-04-01', AS_OF); break;
        case '/gstr1-month': gstr1(b, AS_OF.slice(0, 7)); break;
        case '/gstr3b-month': gstr3b(b, AS_OF.slice(0, 7)); break;
        case '/gstr1-quarter': gstr1(b, '2026-07', { toPeriod: '2026-09' }); break;
        // Ask Stockwell: the reports each kind of question reads, as its answer reads them through the routes.
        case '/ask-balance': R.yearBalances(b, AS_OF); b.pendingBills({ ledgerId: party() }); break;
        case '/ask-compare': for (const [f, t] of [[dateOf(DAYS - 30), AS_OF], [dateOf(DAYS - 60), dateOf(DAYS - 31)]]) R.salesBy(b, 'party', f, t, { lite: true }); break;
        case '/ask-lapsed': R.salesBy(b, 'party', dateOf(DAYS - 30), AS_OF, { lite: true }); R.salesBy(b, 'party', dateOf(DAYS - 120), dateOf(DAYS - 31), { lite: true }); break;
        case '/ask-slow': R.stockSummary(b, AS_OF, dateOf(DAYS - 60)); break;
        case '/ask-margin': R.salesBy(b, 'item', dateOf(DAYS - 30), AS_OF, { lite: true }); R.stockSummary(b, AS_OF); break;
        case '/ask-margin-year': R.salesBy(b, 'item', '2026-04-01', AS_OF, { lite: true }); R.stockSummary(b, AS_OF); break;
        case '/ask-compare-year': for (const [f, t] of [['2026-04-01', AS_OF], ['2025-04-01', '2025-11-26']]) R.salesBy(b, 'party', f, t, { lite: true }); break;
        case '/ask-party': {
          const id = party();
          R.yearBalances(b, AS_OF); b.pendingBills({ ledgerId: id }); R.ledgerStatement(b, id, dateOf(DAYS - 180), AS_OF);
          R.salesBy(b, 'month', dateOf(DAYS - 150), AS_OF, { partyId: id, lite: true }); R.salesBy(b, 'item', dateOf(DAYS - 90), AS_OF, { partyId: id, lite: true });
          break;
        }
        case '/ask-item': {
          R.stockSummary(b, AS_OF); b.stockOf(7, AS_OF); b.batches(7, AS_OF); // the item list, the Alt+S query
          R.salesBy(b, 'month', dateOf(DAYS - 150), AS_OF, { itemId: 7, lite: true }); R.salesBy(b, 'party', dateOf(DAYS - 90), AS_OF, { itemId: 7, lite: true });
          R.stockSummary(b, AS_OF);
          break;
        }
        case '/ask-brief': {
          const m = AS_OF.slice(0, 8) + '01';
          R.salesBy(b, 'month', m, AS_OF, { lite: true }); R.salesBy(b, 'month', dateOf(DAYS - 52), dateOf(DAYS - 31), { lite: true });
          R.dayBook(b, AS_OF, AS_OF); R.yearBalances(b, AS_OF); R.stockSummary(b, AS_OF); b.pendingBills({ asOf: AS_OF }); R.profitAndLoss(b, m, AS_OF);
          R.salesBy(b, 'party', dateOf(DAYS - 30), AS_OF, { lite: true }); R.salesBy(b, 'party', dateOf(DAYS - 120), dateOf(DAYS - 31), { lite: true });
          break;
        }
        case '/snapshot': out = (await packSnapshot(takeSnapshot(db, { app: 'bench', company: { id: '100001', name: 'Bench' } }), 'k'.repeat(40))).length; break;
        case '/fingerprint': out = fingerprint(db); break;
        case '/restore': {
          setupBooks(db);
          const bytes = new Uint8Array(await req.arrayBuffer());
          out = restoreSnapshot(db, await unpackSnapshot(bytes, 'k'.repeat(40))); break;
        }
        case '/snapshot-bytes': {
          const bytes = await packSnapshot(takeSnapshot(db, { app: 'bench', company: { id: '100001', name: 'Bench' } }), 'k'.repeat(40));
          return new Response(bytes as never, { headers: { 'x-rows-read': String(db.usage.rowsRead), 'x-rows-written': String(db.usage.rowsWritten) } });
        }
        // Month-end and year-end work on a full year (FINAL QA books).
        case '/ye-pl-year': R.profitAndLoss(b, '2026-04-01', AS_OF); break;
        case '/ye-bs': R.balanceSheet(b, AS_OF); break;
        case '/ye-tb': R.trialBalance(b, AS_OF); break;
        case '/ye-tb-next': R.trialBalance(b, '2027-04-30'); break;
        case '/ye-bs-next': R.balanceSheet(b, '2027-04-30'); break;
        case '/ye-pl-next': R.profitAndLoss(b, '2027-04-01', '2027-04-30'); break;
        case '/ye-stock-year': R.stockSummary(b, AS_OF, '2026-04-01'); break;
        case '/ye-outstanding-past': out = b.pendingBills({ asOf: '2026-09-30' }).length; break;
        case '/ye-outstanding-now': out = b.pendingBills({ asOf: AS_OF }).length; break;
        case '/ye-alerts-past': R.alerts(b, '2026-12-31', 'cloud'); break;
        case '/ye-gstr1-march': gstr1(b, '2027-03'); break;
        case '/ye-gstr1-q4': gstr1(b, '2027-01', { toPeriod: '2027-03' }); break;
        case '/ye-gstr1-year': gstr1(b, '2026-04', { toPeriod: '2027-03' }); break;
        case '/ye-gstr3b-year': gstr3b(b, '2026-04', '2027-03'); break;
        case '/ye-register-year': out = R.register(b, 'sales', '2026-04-01', AS_OF).rows.length; break;
        case '/ye-by-salesman': R.salesBy(b, 'salesman', '2026-04-01', AS_OF); break;
        case '/ye-by-beat': R.salesBy(b, 'beat', '2026-04-01', AS_OF); break;
        case '/ye-by-item': R.salesBy(b, 'item', '2026-04-01', AS_OF); break;
        case '/ye-by-month': R.salesBy(b, 'month', '2026-04-01', AS_OF); break;
        case '/ye-daybook-month': out = R.dayBook(b, '2027-03-01', AS_OF).length; break;
        case '/ye-ledger-bank-year': { const id = (b.db.prepare(`SELECT id FROM ledgers WHERE name='SBI'`).get() as { id: number }).id; out = R.ledgerStatement(b, id, '2026-04-01', AS_OF).lines.length; break; }
        case '/ye-scheme': R.schemeClaims(b, '2026-04-01', AS_OF); break;
        case '/ye-godown': R.godownStock(b, AS_OF); break;
        case '/ye-eway-march': ewayCandidates(b, '2027-03-01', AS_OF); break;
        case '/ye-tally-export': out = tallyDayBookXml(b).xml.length + tallyMastersXml(b).length; break;
        case '/count': out = (b.db.prepare(`SELECT (SELECT COUNT(*) FROM vouchers) v, (SELECT COUNT(*) FROM inventory) i, (SELECT COUNT(*) FROM tax_lines) t, (SELECT COUNT(*) FROM bills) bl, (SELECT COUNT(*) FROM audit) a, (SELECT COUNT(*) FROM entries) e`).get()); break;
        default: return new Response('not found', { status: 404 });
      }
      const top = [...trace].sort((a, b) => b[1].read - a[1].read).slice(0, 8).map(([sql, t]) => ({ sql: sql.replace(/\s+/g, ' ').slice(0, 220), ...t }));
      return Response.json({ out, ...db.usage, ...(top.length ? { top } : {}) });
    } catch (e) {
      const err = e as Error;
      return Response.json({ crashed: `${err.name}: ${err.message}`, stack: err.stack }, { status: 500 });
    }
  }
}

interface Env { BOOKS: { idFromName(n: string): unknown; get(id: unknown): { fetch(r: Request): Promise<Response> } } }
export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const company = new URL(req.url).searchParams.get('company') ?? 'bench';
    return env.BOOKS.get(env.BOOKS.idFromName(company)).fetch(req);
  },
};
