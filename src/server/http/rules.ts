// What a Billing operator may not do. Checked on the server, so a changed screen cannot get around it.
// Matched on the router's own route pattern (already decoded), never the raw address, so %-encoding cannot slip past.
import type { Books } from '../books';
import { todayISO } from '../../core/dates';

/** Requests anyone may make without logging in. */
export const OPEN_ROUTES = ['/api/meta', '/api/session', '/api/login', '/api/companies/list', '/api/bill/:company/:token'];

export function operatorBlocked(m: string, route: string, params: Record<string, string>, books: Books): string | null {
  const id = Number(params?.id);
  if (m === 'DELETE') return 'Only an Owner can delete.';
  if (route.startsWith('/api/users')) return 'Only an Owner can manage users.';
  if (m === 'PUT' && route === '/api/company') return 'Only an Owner can change company settings.';
  if (m === 'PUT' && ['/api/ledgers/:id', '/api/items/:id', '/api/salesmen/:id', '/api/groups/:id', '/api/units/:id', '/api/stock-groups/:id'].includes(route)) return 'Only an Owner can alter masters. You can still create new ones.';
  if (route === '/api/vouchers/:id/cancel') return 'Only an Owner can cancel a voucher.';
  if (m === 'PUT' && (route === '/api/vouchers/:id' || route === '/api/vouchers/:id/ewb')) {
    const v = books.db.prepare(`SELECT date FROM vouchers WHERE id=?`).get(id) as { date: string } | undefined;
    if (v && v.date !== todayISO()) return "A Billing operator can only change today's vouchers.";
  }
  if (['/api/reports/profit-loss', '/api/reports/balance-sheet', '/api/reports/trial-balance'].includes(route)) return 'Only an Owner can see this report.';
  if (route === '/api/audit') return 'Only an Owner can see the edit log.';
  if (route === '/api/dashboard' || route === '/api/usage') return 'Only an Owner can see this.';
  if (route.startsWith('/api/import/') || route.startsWith('/api/tally/') || route.startsWith('/api/export/')) return 'Only an Owner can import or export data.';
  if (m !== 'GET' && route.startsWith('/api/companies')) return 'Only an Owner can create a company.';
  if (route === '/api/companies/moving') return 'Only an Owner can see this.';
  if (route.startsWith('/api/backup') || route.startsWith('/api/cloud-copy')) return 'Only an Owner can make or take a backup.';
  if (route === '/api/items/gst-rate' || route === '/api/items/:id/prices' || (m !== 'GET' && route.startsWith('/api/godowns'))) return 'Only an Owner can change rates and godowns.';
  if (route === '/api/vouchers/:id/bounce' || route === '/api/vouchers/:id/bank-date') return 'Only an Owner can mark cheques and bank dates.';
  if (['/api/reports/tds', '/api/reports/brs/:ledgerId', '/api/gst/gstr2b'].includes(route)) return 'Only an Owner can see this report.';
  return null;
}

/** Checks that need the request's body. */
export function operatorBodyBlocked(m: string, route: string, body: unknown): string | null {
  if (m === 'PUT' && route === '/api/vouchers/:id') {
    const d = (body as { date?: string } | null)?.date;
    if (d !== todayISO()) return "A Billing operator can only keep a voucher on today's date.";
  }
  if (m === 'POST' && route === '/api/vouchers') {
    const b = (body ?? {}) as { date?: string; type?: string };
    // Back-dated entries and stock counts change closed days or stock value: the owner does those.
    if (b.date !== todayISO()) return "A Billing operator can only make vouchers on today's date. Ask the owner for an older date.";
    if (b.type === 'physical_stock') return 'Only an Owner can post a stock count (Physical Stock).';
  }
  return null;
}
