// A measuring Worker for tests/agents/abuse/limits.test.ts: one company object filled with a large distributor's
// books (2,000 parties, 500 items, thousands of bills), and each heavy job as one request, run in workerd (Miniflare).
import { DurableSqlDb, type DurableStorageLike } from '../../../src/server/sql/durable';
import { setupBooks } from '../../../src/server/schema';
import { Books } from '../../../src/server/books';
import { Users } from '../../../src/server/users';
import * as R from '../../../src/server/reports';
import { gstr1, gstr3b } from '../../../src/server/gstExport';
import { tallyDayBookXml, tallyMastersXml } from '../../../src/server/tallyExport';
import { takeSnapshot, packSnapshot, unpackSnapshot, restoreSnapshot, fingerprint } from '../../../src/server/snapshot';

interface Ctx { storage: DurableStorageLike }
const FY0 = '2026-04-01';
const day0 = Date.UTC(2026, 3, 1);
const dateOf = (d: number) => new Date(day0 + d * 864e5).toISOString().slice(0, 10);
const KEY = 'k'.repeat(40);

export class CompanyBooks {
  constructor(private ctx: Ctx) {}
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const db = new DurableSqlDb(this.ctx.storage);
    const b = new Books(db);
    const q = (k: string) => url.searchParams.get(k) ?? '';
    const asOf = q('asOf') || dateOf(300);
    try {
      let out: unknown = null;
      switch (url.pathname) {
        case '/masters': {
          setupBooks(b.db);
          const g = (n: string) => b.groupByName(n).id;
          b.updateCompany({ name: 'Big Distributor', books_from: FY0, state_code: '21' } as never);
          const pcs = (b.units() as { id: number; symbol: string }[]).find((u) => u.symbol === 'Pcs')!.id;
          for (let i = 0; i < Number(q('parties')); i++) b.createLedger({ name: `Shop ${i}`, group_id: g('Sundry Debtors'), credit_days: 15, state_code: '21', beat: `Beat ${i % 20}` } as never);
          b.createLedger({ name: 'SBI', group_id: g('Bank Accounts') } as never);
          for (let i = 0; i < Number(q('items')); i++) b.createItem({ name: `Item ${i}`, unit_id: pcs, hsn: '0405', gst_rate: [0, 5, 12, 18][i % 4], sale_rate: 10000, opening_qty: 1_000_000, opening_value: 9_000_000_000 } as never);
          new Users(b).create({ name: 'Papa', role: 'owner', password: 'secret123' });
          break;
        }
        case '/bills': { // n sales bills (8 lines) spread over `days` days from start; a third paid by receipt
          const parties = (b.db.prepare(`SELECT l.id FROM ledgers l JOIN groups g ON g.id=l.group_id WHERE g.name='Sundry Debtors' ORDER BY l.id`).all() as { id: number }[]).map((r) => r.id);
          const items = (b.db.prepare(`SELECT id FROM items ORDER BY id`).all() as { id: number }[]).map((r) => r.id);
          const bank = (b.db.prepare(`SELECT id FROM ledgers WHERE name='SBI'`).get() as { id: number }).id;
          const from = Number(q('from')), n = Number(q('n')), days = Number(q('days'));
          for (let k = from; k < from + n; k++) {
            const date = dateOf(Math.floor((k / Number(q('total'))) * days));
            const p = parties[(k * 7) % parties.length];
            const lines = Array.from({ length: 8 }, (_, j) => ({ itemId: items[(k * 13 + j * 31) % items.length], qty: 1 + j, rate: 10000 }));
            const v = b.createVoucher({ type: 'sales', date, partyId: p, lines } as never) as { number: string; total: number };
            if (k % 3 === 0) b.createVoucher({ type: 'receipt', date, accountId: bank, entries: [{ ledgerId: p, amount: v.total, bills: [{ ref: v.number, amount: v.total }] }] } as never);
          }
          break;
        }
        case '/count': out = b.db.prepare(`SELECT (SELECT COUNT(*) FROM vouchers) v, (SELECT COUNT(*) FROM inventory) i, (SELECT COUNT(*) FROM ledgers) l, (SELECT COUNT(*) FROM items) it`).get(); break;
        case '/sale': out = (b.createVoucher({ type: 'sales', date: asOf, partyId: 30, lines: Array.from({ length: 8 }, (_, j) => ({ itemId: j + 1, qty: 1, rate: 10000 })) } as never) as { number: string }).number; break;
        case '/login': out = (await new Users(b).login('Papa', 'secret123', 'bench')).user.name; break;
        case '/series-next': out = b.seriesNext([asOf, dateOf(293)]); break;
        case '/ledgers': out = b.ledgers().length; break;
        case '/items': out = b.items().length; break;
        case '/vouchers-year': out = b.vouchers({ from: FY0, to: asOf }).length; break;
        case '/day-book-year': out = R.dayBook(b, FY0, asOf).length; break;
        case '/day-book-day': out = R.dayBook(b, asOf, asOf).length; break;
        case '/stock-summary': out = R.stockSummary(b, asOf).length; break;
        case '/trial-balance': out = R.trialBalance(b, asOf).totalDr; break;
        case '/outstanding': out = b.pendingBills({ asOf }).length; break;
        case '/dashboard': R.dashboard(b, asOf, 'cloud'); break;
        case '/gstr1-month': gstr1(b, asOf.slice(0, 7)); break;
        case '/gstr1-year': out = JSON.stringify(gstr1(b, '2026-04', { toPeriod: '2027-03' })).length; break;
        case '/gstr3b-year': gstr3b(b, '2026-04', '2027-03'); break;
        case '/tally-export': { const d = tallyDayBookXml(b); out = tallyMastersXml(b).length + d.xml.length; break; }
        case '/snapshot': {
          const bytes = await packSnapshot(takeSnapshot(db, { app: 'abuse', company: { id: '100001', name: 'Big' } }), KEY);
          return new Response(bytes as never, { headers: { 'x-rows-read': String(db.usage.rowsRead) } });
        }
        case '/fingerprint': fingerprint(db); break;
        case '/restore': {
          setupBooks(db);
          out = restoreSnapshot(db, await unpackSnapshot(new Uint8Array(await req.arrayBuffer()), KEY));
          break;
        }
        default: return new Response('not found', { status: 404 });
      }
      return Response.json({ out, ...db.usage });
    } catch (e) {
      return Response.json({ crashed: `${(e as Error).name}: ${(e as Error).message}`, stack: (e as Error).stack }, { status: 500 });
    }
  }
}

interface Env { BOOKS: { idFromName(n: string): unknown; get(id: unknown): { fetch(r: Request): Promise<Response> } } }
export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const company = new URL(req.url).searchParams.get('company') ?? 'big';
    return env.BOOKS.get(env.BOOKS.idFromName(company)).fetch(req);
  },
};
