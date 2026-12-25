// What a Billing operator may not do. Checked on the server, so a changed screen cannot get around it.
// Matched on the router's own route pattern (already decoded), never the raw address, so %-encoding cannot slip past.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Books } from '../books';
import { addDays, todayISO } from '../../core/dates';

/** Requests anyone may make without logging in. */
export const OPEN_ROUTES = ['/api/meta', '/api/session', '/api/login', '/api/companies/list', '/api/bill/:company/:token'];

/** How far back a Billing operator may enter or change vouchers: today and the 3 days before (late bills). */
export const OPERATOR_BACK_DAYS = 3;
/**
 * The day an entry sent up by an office PC was made there (set by Stockwell Cloud around that one save, never by a
 * request): a Billing operator's days are counted from it, so bills made on the first day of a long outage still count.
 */
export const offlineMadeOn = new AsyncLocalStorage<string>();
const earliestForOperator = () => {
  const made = offlineMadeOn.getStore();
  return addDays(made && made < todayISO() ? made : todayISO(), -OPERATOR_BACK_DAYS);
};
const OPERATOR_DATES = `A Billing operator can enter and change vouchers from the last ${OPERATOR_BACK_DAYS} days only. Ask an Owner or Manager for an older date.`;

/**
 * A Billing operator does all the day's work (bills, receipts, payments, notes, orders, masters, rates, cheques,
 * GST files, every report about parties and stock) but cannot delete, cancel, reach back more than a few days,
 * see profit and the balance sheet, or change the company, users, imports and backups.
 */
export function operatorBlocked(m: string, route: string, params: Record<string, string>, books: Books): string | null {
  const id = Number(params?.id);
  if (m === 'DELETE') return 'Only an Owner or Manager can delete.';
  if (route.startsWith('/api/users')) return 'Only an Owner or Manager can manage users.';
  if (m === 'PUT' && route === '/api/company') return 'Only an Owner or Manager can change company settings.';
  if (route === '/api/vouchers/:id/cancel') return 'Only an Owner or Manager can cancel a voucher.';
  if (m === 'PUT' && (route === '/api/vouchers/:id' || route === '/api/vouchers/:id/ewb')) {
    const v = books.db.prepare(`SELECT date FROM vouchers WHERE id=?`).get(id) as { date: string } | undefined;
    if (v && v.date < earliestForOperator()) return OPERATOR_DATES;
  }
  if (['/api/reports/profit-loss', '/api/reports/balance-sheet', '/api/reports/trial-balance'].includes(route)) return 'Only an Owner or Manager can see this report.';
  if (route === '/api/audit') return 'Only an Owner or Manager can see the edit log.';
  if (route === '/api/dashboard' || route === '/api/usage') return 'Only an Owner or Manager can see this.';
  if (route.startsWith('/api/import/') || route.startsWith('/api/tally/') || route.startsWith('/api/export/')) return 'Only an Owner or Manager can import or export data.';
  if (m !== 'GET' && route.startsWith('/api/companies')) return 'Only an Owner or Manager can create a company.';
  if (route === '/api/companies/moving') return 'Only an Owner or Manager can see this.';
  if (route.startsWith('/api/drive')) return 'Only an Owner or Manager can connect Google Drive.';
  if (route.startsWith('/api/backup') || route.startsWith('/api/cloud-copy')) return 'Only an Owner or Manager can make or take a backup.';
  // A GST rate change applies to every bill from its date: the books' tax, so not a day's work.
  if (route === '/api/items/gst-rate') return 'Only an Owner or Manager can change GST rates.';
  return null;
}

/** What a Manager may not do: Owners' and Managers' logins, and the keys that copy every company's books. */
export function managerBlocked(m: string, route: string, params: Record<string, string>, books: Books, self?: number): string | null {
  // Copy keys: Stockwell Cloud checks these itself (a Manager may when the Owner hands the backup setup over).
  if (route === '/api/backup/key') return 'Only an Owner can see the backup key.';
  if (m !== 'GET' && route === '/api/users/:id') {
    const target = books.db.prepare(`SELECT role, manager FROM users WHERE id=?`).get(Number(params?.id)) as { role: string; manager: number } | undefined;
    if (target && (target.role === 'owner' || (target.manager === 1 && Number(params?.id) !== self))) return "Only an Owner can change an Owner's or another Manager's login.";
  }
  return null;
}

const STOCK_JOURNAL = 'A Billing operator can move stock between godowns (the same quantity of each item out and in). Making or writing off stock is for an Owner or Manager.';
/** A Stock Journal that only moves goods: for each item, as much goes in (to some godown) as comes out. */
function balancedTransfer(body: unknown): boolean {
  const lines = (body as { lines?: unknown } | null)?.lines;
  if (!Array.isArray(lines) || !lines.length) return false;
  const net = new Map<string, number>();
  for (const l of lines as { itemId?: unknown; qty?: unknown; direction?: unknown }[]) {
    if (!l || typeof l !== 'object') return false;
    const q = Number(l.qty);
    if (!Number.isFinite(q)) return false;
    const k = String(l.itemId);
    net.set(k, (net.get(k) ?? 0) + (l.direction === 'out' ? -q : q));
  }
  return [...net.values()].every((v) => Math.abs(v) < 1e-9);
}

/** Checks that need the request's body. */
export function operatorBodyBlocked(m: string, route: string, body: unknown, params?: Record<string, string>, books?: Books): string | null {
  // Masters may be altered, but not their opening balances or opening stock: those change every year's books.
  if (m === 'PUT' && books && (route === '/api/ledgers/:id' || route === '/api/items/:id')) {
    const table = route === '/api/ledgers/:id' ? 'ledgers' : 'items';
    const fields = table === 'ledgers' ? ['opening'] : ['opening_qty', 'opening_value', 'opening_date'];
    const before = books.db.prepare(`SELECT ${fields.join(', ')} FROM ${table} WHERE id=?`).get(Number(params?.id)) as Record<string, unknown> | undefined;
    const b = (body ?? {}) as Record<string, unknown>;
    // Compared as the books keep them: amounts as numbers, and an opening date on the books' first day is no date
    // (the item screen sends the first day for an item that has none, which must not count as a change).
    const from = books.company().books_from;
    const same = (f: string) => {
      if (f === 'opening_date') {
        const day = (v: unknown) => (v === null || v === undefined || String(v).trim() === '' || String(v).trim() === from ? '' : String(v).trim());
        return day(b[f]) === day(before?.[f]);
      }
      return Number(b[f] ?? 0) === Number(before?.[f] ?? 0);
    };
    if (before && fields.some((f) => f in b && !same(f))) return 'Only an Owner or Manager can change opening balances or opening stock.';
    // The bills that make up a party's opening balance are part of it.
    if (table === 'ledgers' && 'opening_bills' in b && b.opening_bills !== undefined) {
      const norm = (list: unknown) => JSON.stringify((Array.isArray(list) ? list : []).map((x) => {
        const o = (x ?? {}) as { ref?: unknown; date?: unknown; amount?: unknown };
        return [String(o.ref ?? '').trim(), String(o.date ?? '').trim(), Math.abs(Number(o.amount ?? 0))];
      }).sort());
      if (norm(b.opening_bills) !== norm(books.openingBills(Number(params?.id)))) return 'Only an Owner or Manager can change opening balances or opening stock.';
    }
    // An item's GST rate is the books' tax (as /api/items/gst-rate): the item screen sends it unchanged.
    if (table === 'items') {
      const tax = books.db.prepare(`SELECT gst_rate, taxability FROM items WHERE id=?`).get(Number(params?.id)) as { gst_rate: number; taxability: string } | undefined;
      if (tax && (('gst_rate' in b && Number(b.gst_rate ?? 0) !== Number(tax.gst_rate)) || ('taxability' in b && b.taxability !== undefined && String(b.taxability) !== String(tax.taxability)))) {
        return 'Only an Owner or Manager can change GST rates.';
      }
    }
  }
  if (m === 'PUT' && route === '/api/vouchers/:id') {
    const t = (books?.db.prepare(`SELECT type FROM vouchers WHERE id=?`).get(Number(params?.id)) as { type: string } | undefined)?.type;
    if (t === 'stock_journal' && !balancedTransfer(body)) return STOCK_JOURNAL;
    const d = (body as { date?: string } | null)?.date;
    if (typeof d !== 'string' || d < earliestForOperator() || d > todayISO()) return OPERATOR_DATES;
  }
  // A new party or item starts with nothing carried in: an opening balance or opening stock is the Owner's or Manager's.
  if (m === 'POST' && (route === '/api/ledgers' || route === '/api/items')) {
    const b = (body ?? {}) as Record<string, unknown>;
    const fields = route === '/api/ledgers' ? ['opening'] : ['opening_qty', 'opening_value'];
    if (fields.some((f) => f in b && Number(b[f] ?? 0) !== 0)) return 'Only an Owner or Manager can enter opening balances or opening stock.';
  }
  if (m === 'POST' && route === '/api/vouchers/:id/bounce') {
    // A cheque from any day may bounce, but the bounce entry is dated within the operator's days (with no date given,
    // it takes the receipt's own date).
    let d = (body as { date?: unknown } | null)?.date;
    if (d === undefined || d === null || d === '') d = (books?.db.prepare(`SELECT date FROM vouchers WHERE id=?`).get(Number(params?.id)) as { date: string } | undefined)?.date;
    if (d !== undefined && (typeof d !== 'string' || d < earliestForOperator() || d > todayISO())) return OPERATOR_DATES;
  }
  if (m === 'POST' && route === '/api/vouchers') {
    const b = (body ?? {}) as { date?: string; type?: string };
    // Older entries change closed days, and stock counts change stock value: an Owner or Manager does those.
    if (typeof b.date !== 'string' || b.date < earliestForOperator() || b.date > todayISO()) return OPERATOR_DATES;
    if (b.type === 'physical_stock') return 'Only an Owner or Manager can post a stock count (Physical Stock).';
    if (b.type === 'stock_journal' && !balancedTransfer(body)) return STOCK_JOURNAL;
  }
  return null;
}
