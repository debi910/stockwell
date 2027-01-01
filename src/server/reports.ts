import type { Books, Group } from './books';
import { addDays, daysBetween, financialYear, todayISO } from '../core/dates';
import { ledgerSums, stockSums, voucherTotals, type StockSums } from './totals';

export interface BalanceRow { id: number; name: string; group_id: number; balance: number }

export interface GroupNode {
  id: number;
  name: string;
  nature: string;
  balance: number; // +Dr
  groups: GroupNode[];
  ledgers: { id: number; name: string; balance: number }[];
}

/** Closing balance of every ledger on a date (+Dr / -Cr), opening included; with from, only the movement from then. */
export function ledgerBalances(books: Books, asOf: string, from?: string): BalanceRow[] {
  const moved = ledgerSums(books.db, from ?? '0000-01-01', asOf);
  const rows = books.db.prepare(`SELECT id, name, group_id, opening FROM ledgers ORDER BY name`).all() as (BalanceRow & { opening: number })[];
  return rows.map((l) => ({ id: l.id, name: l.name, group_id: l.group_id, balance: (from ? 0 : l.opening) + (moved.get(l.id) ?? 0) }));
}

/** First day of the financial year of a date, but never before the books begin. */
export function yearStart(books: Books, asOf: string): string {
  const fy = financialYear(asOf).start;
  const from = books.company().books_from;
  return fy > from ? fy : from;
}

const INCOME_EXPENSE = `SELECT l.id FROM ledgers l JOIN groups g ON g.id=l.group_id WHERE g.nature IN ('income','expense')`;

/**
 * Balances as Tally shows them in the trial balance: assets and liabilities carry forward,
 * income and expense ledgers start again at zero each April.
 */
export function yearBalances(books: Books, asOf: string): BalanceRow[] {
  const start = yearStart(books, asOf);
  const ie = new Set((books.db.prepare(INCOME_EXPENSE).all() as { id: number }[]).map((r) => r.id));
  const thisYear = new Map(ledgerBalances(books, asOf, start).map((b) => [b.id, b.balance]));
  return ledgerBalances(books, asOf).map((b) => (ie.has(b.id) ? { ...b, balance: thisYear.get(b.id) ?? 0 } : b));
}

export function groupTree(books: Books, balances: BalanceRow[], include: (g: Group) => boolean = () => true): GroupNode[] {
  const groups = books.groups();
  const nodes = new Map<number, GroupNode>();
  for (const g of groups) nodes.set(g.id, { id: g.id, name: g.name, nature: g.nature, balance: 0, groups: [], ledgers: [] });
  for (const b of balances) {
    if (b.balance === 0) continue;
    nodes.get(b.group_id)!.ledgers.push({ id: b.id, name: b.name, balance: b.balance });
  }
  const roots: GroupNode[] = [];
  for (const g of groups) {
    const n = nodes.get(g.id)!;
    if (g.parent_id) nodes.get(g.parent_id)!.groups.push(n);
    else if (include(g)) roots.push(n);
  }
  const total = (n: GroupNode): number => {
    n.balance = n.ledgers.reduce((a, l) => a + l.balance, 0) + n.groups.reduce((a, g) => a + total(g), 0);
    return n.balance;
  };
  roots.forEach(total);
  const prune = (n: GroupNode): GroupNode | null => {
    n.groups = n.groups.map(prune).filter(Boolean) as GroupNode[];
    return n.groups.length || n.ledgers.length ? n : null;
  };
  return roots.map(prune).filter(Boolean) as GroupNode[];
}

// ---------- stock ----------
export interface StockRow {
  id: number; name: string; unit: string; stock_group: string | null; hsn: string; gst_rate: number;
  opening_qty: number; inward: number; outward: number; closing_qty: number; rate: number; value: number; reorder_level: number;
}

/** Stock position on a date, valued at weighted average purchase cost. */
export function stockSummary(books: Books, asOf: string, from?: string): StockRow[] {
  const items = books.db.prepare(`
    SELECT i.*, u.symbol AS unit, sg.name AS stock_group FROM items i JOIN units u ON u.id=i.unit_id
    LEFT JOIN stock_groups sg ON sg.id=i.stock_group_id ORDER BY sg.name, i.name`).all() as
    { id: number; name: string; unit: string; stock_group: string | null; hsn: string; gst_rate: number; opening_qty: number; opening_value: number; opening_date: string | null; reorder_level: number }[];
  const start = from ?? '0000-01-01';
  const none: StockSums = { in_qty: 0, out_qty: 0, bought_qty: 0, bought_value: 0, made_qty: 0, made_value: 0 };
  const before = start > '0000-01-01' ? stockSums(books.db, '0000-01-01', addDays(start, -1)) : new Map<number, StockSums>();
  const during = stockSums(books.db, start, asOf);
  return items.map((i) => {
    const b = before.get(i.id) ?? none, d = during.get(i.id) ?? none;
    const m = {
      in_before: b.in_qty, out_before: b.out_qty, inward: d.in_qty, outward: d.out_qty,
      bought_qty: b.bought_qty + d.bought_qty, bought_value: b.bought_value + d.bought_value,
      made_qty: b.made_qty + d.made_qty, made_value: b.made_value + d.made_value,
    };
    // Opening stock counts from its own date: before the period it is part of the opening, inside it it comes in.
    const od = i.opening_date ?? '0000-01-01';
    const counted = od <= asOf;
    const opening = (od < start ? i.opening_qty : 0) + m.in_before - m.out_before;
    const inward = m.inward + (counted && od >= start ? i.opening_qty : 0);
    const closing = opening + inward - m.outward;
    const costQty = (counted ? i.opening_qty : 0) + m.bought_qty;
    // Cost is the average of opening stock and purchases. Goods that only ever came in another way (made or found by
    // a Stock Journal, or received on a note not billed yet) are valued at the rate of those entries, never at nothing.
    const rate = costQty > 0 ? ((counted ? i.opening_value : 0) + m.bought_value) / costQty : m.made_qty > 0 ? m.made_value / m.made_qty : 0;
    return {
      id: i.id, name: i.name, unit: i.unit, stock_group: i.stock_group, hsn: i.hsn, gst_rate: i.gst_rate,
      opening_qty: round3(opening), inward: round3(inward), outward: round3(m.outward), closing_qty: round3(closing),
      rate: Math.round(rate), value: Math.round(closing * rate), reorder_level: i.reorder_level,
    };
  });
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function stockValue(books: Books, asOf: string): number {
  return stockSummary(books, asOf).reduce((a, r) => a + r.value, 0);
}

/** Value of the opening stock entered on items, counting only items whose opening date falls between the two dates
 *  (no date = the books start, so always counted). */
export function openingStockValue(books: Books, upTo = '9999-12-31', from = '0000-01-01'): number {
  return (books.db.prepare(`SELECT COALESCE(SUM(opening_value),0) v FROM items WHERE COALESCE(opening_date,'0000-01-01') BETWEEN ? AND ?`).get(from, upTo) as { v: number }).v;
}

// ---------- statements ----------
export function trialBalance(books: Books, asOf: string) {
  const start = yearStart(books, asOf);
  const booksFrom = books.company().books_from;
  const balances = yearBalances(books, asOf);
  const tree = groupTree(books, balances);
  const openingStockBooks = openingStockValue(books, asOf);
  // From the second year on, earlier years' result sits in the Profit & Loss A/c line, and the year
  // opens with the stock that was on hand at its start (as in Tally).
  let profitLossAc = 0;
  let openingStock = openingStockBooks;
  if (start > booksFrom) {
    const ie = new Set((books.db.prepare(INCOME_EXPENSE).all() as { id: number }[]).map((r) => r.id));
    const earlierIE = ledgerBalances(books, addDays(start, -1)).filter((b) => ie.has(b.id)).reduce((a, b) => a + b.balance, 0);
    // Items whose opening stock is dated inside this year open the year with it.
    openingStock = stockValue(books, addDays(start, -1)) + openingStockValue(books, asOf, start);
    profitLossAc = earlierIE + openingStockBooks - openingStock; // +Dr: a loss; -Cr: a profit
  }
  const dr = balances.filter((b) => b.balance > 0).reduce((a, b) => a + b.balance, 0) + Math.max(0, profitLossAc);
  const cr = -balances.filter((b) => b.balance < 0).reduce((a, b) => a + b.balance, 0) + Math.max(0, -profitLossAc);
  const openingDiff = (books.db.prepare(`SELECT COALESCE(SUM(opening),0) s FROM ledgers`).get() as { s: number }).s + openingStockBooks;
  return { asOf, from: start, tree, openingStock, profitLossAc, openingDiff, totalDr: dr + openingStock, totalCr: cr };
}

function sumNature(tree: GroupNode[], pick: (n: GroupNode) => boolean) {
  return tree.filter(pick);
}

export function profitAndLoss(books: Books, from: string, to: string) {
  const balances = ledgerBalances(books, to, from);
  const groups = books.groups();
  const byId = new Map(groups.map((g) => [g.id, g]));
  const tree = groupTree(books, balances, (g) => g.nature === 'income' || g.nature === 'expense');
  const direct = (n: GroupNode) => !!byId.get(n.id)?.direct;
  // Opening stock dated inside the period is part of the period's opening stock, so it never shows as profit.
  const openingStock = from <= books.company().books_from ? openingStockValue(books, to) : stockValue(books, addDays(from, -1)) + openingStockValue(books, to, from);
  const closingStock = stockValue(books, to);
  const tradingDr = sumNature(tree, (n) => n.nature === 'expense' && direct(n));
  const tradingCr = sumNature(tree, (n) => n.nature === 'income' && direct(n));
  const indirectDr = sumNature(tree, (n) => n.nature === 'expense' && !direct(n));
  const indirectCr = sumNature(tree, (n) => n.nature === 'income' && !direct(n));
  const t = (list: GroupNode[]) => list.reduce((a, n) => a + n.balance, 0);
  const grossProfit = -t(tradingCr) + closingStock - openingStock - t(tradingDr);
  const netProfit = grossProfit - t(indirectDr) - t(indirectCr);
  return { from, to, openingStock, closingStock, tradingDr, tradingCr, indirectDr, indirectCr, grossProfit, netProfit };
}

export function balanceSheet(books: Books, asOf: string) {
  const fy = financialYear(asOf);
  const from = fy.start < books.company().books_from ? books.company().books_from : fy.start;
  const pl = profitAndLoss(books, from, asOf);
  // Profit of earlier years stays inside the P&L account until it is moved to capital.
  const earlier = from > books.company().books_from ? profitAndLoss(books, books.company().books_from, addDays(from, -1)).netProfit : 0;
  const balances = ledgerBalances(books, asOf);
  const tree = groupTree(books, balances, (g) => g.nature === 'asset' || g.nature === 'liability');
  const liabilities = tree.filter((n) => n.nature === 'liability');
  const assets = tree.filter((n) => n.nature === 'asset');
  const openingStock = openingStockValue(books, asOf);
  const openingDiff = (books.db.prepare(`SELECT COALESCE(SUM(opening),0) s FROM ledgers`).get() as { s: number }).s + openingStock;
  const totalLiab = -liabilities.reduce((a, n) => a + n.balance, 0) + pl.netProfit + earlier + (openingDiff > 0 ? openingDiff : 0);
  const totalAssets = assets.reduce((a, n) => a + n.balance, 0) + pl.closingStock + (openingDiff < 0 ? -openingDiff : 0);
  return {
    asOf, liabilities, assets, profit: pl.netProfit + earlier, closingStock: pl.closingStock, openingDiff,
    totalLiabilities: totalLiab, totalAssets,
  };
}

export function ledgerStatement(books: Books, ledgerId: number, from: string, to: string) {
  const l = books.ledger(ledgerId);
  // Income and expense ledgers start each financial year at zero.
  const nature = books.group(l.group_id).nature;
  const pl = nature === 'income' || nature === 'expense';
  const floor = pl ? yearStart(books, from) : '0000-01-01';
  const before = books.db.prepare(`
    SELECT COALESCE(SUM(e.amount),0) s FROM entries e JOIN vouchers v ON v.id=e.voucher_id
    WHERE e.ledger_id=? AND v.cancelled=0 AND v.optional=0 AND v.date<? AND v.date>=?`).get(ledgerId, from, floor) as { s: number };
  const opening = (pl ? 0 : l.opening) + before.s;
  const rows = books.db.prepare(`
    SELECT v.id AS voucher_id, v.date, v.type, v.number, v.narration, e.amount,
      (SELECT GROUP_CONCAT(l2.name, ', ') FROM entries e2 JOIN ledgers l2 ON l2.id=e2.ledger_id
        WHERE e2.voucher_id=v.id AND e2.ledger_id<>e.ledger_id AND SIGN(e2.amount)<>SIGN(e.amount)) AS particulars
    FROM entries e JOIN vouchers v ON v.id=e.voucher_id
    WHERE e.ledger_id=? AND v.cancelled=0 AND v.optional=0 AND v.date BETWEEN ? AND ? ORDER BY v.date, v.id`).all(ledgerId, from, to) as
    { voucher_id: number; date: string; type: string; number: string; narration: string; amount: number; particulars: string }[];
  let running = opening;
  const lines = rows.map((r) => ({ ...r, balance: (running += r.amount) }));
  return { ledger: l, from, to, opening, lines, closing: running };
}

export function dayBook(books: Books, from: string, to: string, salesman?: string) {
  return books.vouchers({ from, to, salesman });
}

// ---------- alerts ----------
export function alerts(books: Books, asOf = todayISO(), host: 'pc' | 'cloud' = 'pc') {
  const company = books.company();
  const pending = books.pendingBills({ asOf });
  // What each party owes in all, after money received on account and returns not set against a bill.
  const owes = new Map<number, number>();
  for (const b of pending) owes.set(b.ledger_id, (owes.get(b.ledger_id) ?? 0) + b.pending);
  // A party's late amount is never more than what it owes: an on-account receipt pays the late bills first.
  const late = new Map<number, { ledger_id: number; name: string; phone: string; amount: number; days: number; bills: number }>();
  for (const b of pending) {
    if (!(b.pending > 0 && b.overdue_days > 0)) continue;
    const x = late.get(b.ledger_id) ?? late.set(b.ledger_id, { ledger_id: b.ledger_id, name: b.ledger_name, phone: b.phone, amount: 0, days: 0, bills: 0 }).get(b.ledger_id)!;
    x.amount += b.pending; x.days = Math.max(x.days, b.overdue_days); x.bills++;
  }
  for (const [id, x] of late) { x.amount = Math.min(x.amount, Math.max(0, owes.get(id) ?? 0)); if (x.amount <= 0) late.delete(id); }
  const overdueParties = [...late.values()].sort((x, y) => y.amount - x.amount);
  const overdue = pending.filter((b) => b.pending > 0 && b.overdue_days > 0 && late.has(b.ledger_id))
    .sort((a, b) => b.overdue_days - a.overdue_days);

  // MSMED Act: payment is due within the agreed period, at most 45 days, or 15 days if nothing was agreed.
  const msmeLimit = (creditDays: number) => Math.min(creditDays > 0 ? creditDays : 15, 45);
  const rate = company.msme_interest_rate || 0;
  /** s.16 MSMED Act: compound interest with monthly rests from the day after the due date until payment. */
  const interestOn = (amount: number, lateDays: number) => {
    if (rate <= 0 || lateDays <= 0 || amount <= 0) return 0;
    const months = Math.floor(lateDays / 30);
    const days = lateDays - months * 30;
    return Math.round(amount * (Math.pow(1 + rate / 1200, months) * (1 + (rate / 100) * days / 365) - 1));
  };
  // Every MSME buyer's bill that was (or still is) paid late, including bills already settled late:
  // interest runs until the day each part was paid.
  const fyStart = financialYear(asOf).start;
  const msmeBills = books.db.prepare(`
    SELECT b.ledger_id, l.name AS ledger_name, l.phone, l.credit_days, b.ref, b.date AS bill_date, b.amount AS bill_amount
    FROM ledgers l CROSS JOIN bills b ON b.ledger_id=l.id -- the few MSME buyers first, then only their bills
    -- bills of the old books typed one by one count too; the leftover "Opening" has no real date, so it does not
    WHERE l.msme_buyer=1 AND b.kind='new' AND (b.voucher_id IS NOT NULL OR b.ref<>'Opening') AND b.amount>0 AND b.date<=?`).all(asOf) as
    { ledger_id: number; ledger_name: string; phone: string; credit_days: number; ref: string; bill_date: string; bill_amount: number }[];
  const paymentsQ = books.db.prepare(`SELECT date, -amount AS paid FROM bills WHERE ledger_id=? AND ref=? AND kind='agst' AND date<=? ORDER BY date`);
  const msmeReceivables = msmeBills.map((b) => {
    const due = addDays(b.bill_date, msmeLimit(b.credit_days));
    let pending = b.bill_amount;
    let interest = 0;
    let lastPaid: string | null = null;
    for (const p of paymentsQ.all(b.ledger_id, b.ref, asOf) as { date: string; paid: number }[]) {
      const part = Math.min(pending, p.paid);
      interest += interestOn(part, daysBetween(due, p.date));
      pending -= part;
      lastPaid = p.date;
    }
    interest += interestOn(pending, daysBetween(due, asOf));
    const lateDays = Math.max(0, daysBetween(due, pending > 0 ? asOf : (lastPaid ?? asOf)));
    return { ...b, pending, msme_due: due, late_days: lateDays, interest, paid_late: pending <= 0 };
  }).filter((b) => b.late_days > 0 && (b.pending > 0 || (b.bill_date >= fyStart && b.interest > 0) || (b.bill_date >= fyStart && rate === 0)))
    .sort((a, b) => b.late_days - a.late_days);

  // Section 43B(h): our own purchases from MSME suppliers must be paid within the same limit to stay tax-deductible.
  const msmePayables = pending
    .filter((b) => b.pending < 0 && b.msme_supplier)
    .map((b) => {
      const limit = msmeLimit(b.credit_days);
      return { ...b, pay_by: addDays(b.bill_date, limit), days_left: limit - b.age_days };
    })
    .filter((b) => b.days_left <= 7)
    .sort((a, b) => a.days_left - b.days_left);

  const expiring = books.db.prepare(`SELECT id, name FROM items WHERE track_batch=1`).all() as { id: number; name: string }[];
  const expiringBatches = expiring.flatMap((i) =>
    books.batches(i.id, asOf)
      .filter((b) => b.qty > 0 && b.expiry_date && daysBetween(asOf, b.expiry_date) <= company.expiry_alert_days)
      .map((b) => ({ item_id: i.id, item_name: i.name, batch_no: b.batch_no, expiry_date: b.expiry_date!, qty: b.qty, days_left: daysBetween(asOf, b.expiry_date!) })))
    .sort((a, b) => a.days_left - b.days_left);

  const lowStock = stockSummary(books, asOf).filter((s) => s.reorder_level > 0 && s.closing_qty <= s.reorder_level);

  // Backup health, so a pen drive left out or a stopped Google Drive is noticed on the Gateway, not on the day the copy is needed.
  const hoursSince = (iso: string) => (iso ? (Date.now() - new Date(iso).getTime()) / 3600_000 : Infinity);
  // In the cloud there is no local copy: only the nightly backup counts.
  const backup = host === 'cloud'
    ? { last: company.last_cloud_backup, lastCloud: company.last_cloud_backup, cloudSet: true, error: company.backup_error, stale: hoursSince(company.last_cloud_backup) > 48 }
    : {
      last: company.last_backup, lastCloud: company.last_cloud_backup, cloudSet: !!company.cloud_backup_dir, error: company.backup_error,
      stale: hoursSince(company.last_backup) > 48 || (!!company.cloud_backup_dir && hoursSince(company.last_cloud_backup) > 48),
    };
  return {
    asOf,
    backup,
    overdue,
    overdueParties,
    overdueTotal: overdueParties.reduce((a, p) => a + p.amount, 0),
    msmeReceivables,
    msmeNote: 'Interest under the MSMED Act can be claimed only if your Udyam registration is as a manufacturer or service provider. Traders are generally not covered, so treat these figures as a guide.',
    msmePayables,
    expiringBatches,
    lowStock,
  };
}

// ---------- registers and analysis (v0.2) ----------
const LIVE = `v.cancelled=0 AND v.optional=0`;

/** Sales/Purchase/... Register: month-wise totals and the vouchers, as Tally's Display → Account Books → Sales Register. */
export function register(books: Books, type: string, from: string, to: string, salesman?: string) {
  const rows = books.db.prepare(`
    SELECT v.id, v.number, v.date, v.ref_no, p.name AS party, v.salesman, COALESCE(v.party_gstin,'') AS gstin, v.taxable, v.cgst, v.sgst, v.igst,
      v.charges, v.round_off, v.total, v.cancelled
    FROM vouchers v LEFT JOIN ledgers p ON p.id=v.party_id
    WHERE v.type=? AND v.optional=0 AND v.date BETWEEN ? AND ? AND (? IS NULL OR v.salesman=? COLLATE NOCASE) ORDER BY v.date, v.seq, v.id`).all(type, from, to, salesman ?? null, salesman ?? null) as
    { id: number; number: string; date: string; ref_no: string; party: string; gstin: string; taxable: number; cgst: number; sgst: number; igst: number; charges: number; round_off: number; total: number; cancelled: number }[];
  const months = new Map<string, { month: string; count: number; cancelled: number; taxable: number; tax: number; total: number }>();
  for (const r of rows) {
    const m = months.get(r.date.slice(0, 7)) ?? { month: r.date.slice(0, 7), count: 0, cancelled: 0, taxable: 0, tax: 0, total: 0 };
    months.set(m.month, m);
    // A month with only cancelled bills is still listed, so those bills can be reached.
    if (r.cancelled) { m.cancelled++; continue; }
    m.count++; m.taxable += r.taxable; m.tax += r.cgst + r.sgst + r.igst; m.total += r.total;
    months.set(m.month, m);
  }
  const live = rows.filter((r) => !r.cancelled);
  return {
    type, from, to, rows, months: [...months.values()],
    totals: { count: live.length, taxable: live.reduce((a, r) => a + r.taxable, 0), tax: live.reduce((a, r) => a + r.cgst + r.sgst + r.igst, 0), total: live.reduce((a, r) => a + r.total, 0) },
  };
}

export interface SalesFilter {
  salesman?: string; beat?: string; partyId?: number; itemId?: number; stockGroupId?: number;
  /** Only the sales: no money collected or still due (which reads every pending bill), and each row's last bill date. */
  lite?: boolean;
}

/** Sales net of credit notes, grouped by salesman, area (beat), party, item, brand (stock group) or month, and narrowed by
 *  any of the same (e.g. one salesman's sales, item by item). Like Marg's salesman-wise analysis.
 *  A bill counts for the salesman written on it; older bills without one count for the party's salesman. */
export function salesBy(books: Books, by: string, from: string, to: string, f: SalesFilter = {}) {
  const SALESMAN = `COALESCE(NULLIF(v.salesman,''), NULLIF(p.salesman,''), '(no salesman)')`;
  const BEAT = `COALESCE(NULLIF(p.beat,''),'(no area)')`;
  const col: Record<string, string> = {
    salesman: SALESMAN, beat: BEAT, party: `COALESCE(p.name,'(no party)')`, month: `substr(v.date,1,7)`,
    item: 'i.name', stock_group: `COALESCE(sg.name,'(no group)')`,
  };
  if (!(by in col)) by = 'party';
  const c = col[by];
  const where: string[] = [LIVE, `v.type IN ('sales','credit_note')`, 'v.date BETWEEN @from AND @to'];
  const args: Record<string, unknown> = { from, to };
  if (f.salesman) { where.push(`${SALESMAN}=@salesman COLLATE NOCASE`); args.salesman = f.salesman; }
  if (f.beat) { where.push(`${BEAT}=@beat COLLATE NOCASE`); args.beat = f.beat; }
  if (f.partyId) { where.push('v.party_id=@party'); args.party = f.partyId; }
  if (f.itemId) { where.push('iv.item_id=@item'); args.item = f.itemId; }
  if (f.stockGroupId) { where.push('i.stock_group_id=@sg'); args.sg = f.stockGroupId; }
  // Item-wise figures come from the bill lines; party-level ones from the bills (which also covers bills in accounting mode).
  const itemLevel = by === 'item' || by === 'stock_group' || !!f.itemId || !!f.stockGroupId;
  const rows = (itemLevel
    ? books.db.prepare(`
      SELECT ${c} AS name, SUM(CASE WHEN v.type='sales' THEN iv.qty + iv.free_qty ELSE -(iv.qty + iv.free_qty) END) AS qty,
        SUM(CASE WHEN v.type='sales' THEN iv.taxable ELSE -iv.taxable END) AS value,
        SUM(CASE WHEN v.type='sales' THEN iv.taxable + iv.cgst + iv.sgst + iv.igst ELSE -(iv.taxable + iv.cgst + iv.sgst + iv.igst) END) AS total,
        COUNT(DISTINCT CASE WHEN v.type='sales' THEN v.id END) AS bills${f.lite ? `, MAX(CASE WHEN v.type='sales' THEN v.date END) AS last_date, MIN(CASE WHEN v.type='sales' THEN v.date END) AS first_date` : ''}
      FROM inventory iv JOIN vouchers v ON v.id=iv.voucher_id JOIN items i ON i.id=iv.item_id LEFT JOIN stock_groups sg ON sg.id=i.stock_group_id
      LEFT JOIN ledgers p ON p.id=v.party_id
      WHERE ${where.join(' AND ')} GROUP BY 1 ORDER BY ${by === 'month' ? 'name' : 'value DESC'}`).all(args)
    : books.db.prepare(`
      SELECT ${c} AS name, SUM(CASE WHEN v.type='sales' THEN v.taxable ELSE -v.taxable END) AS value,
        SUM(CASE WHEN v.type='sales' THEN v.total ELSE -v.total END) AS total, SUM(v.type='sales') AS bills${f.lite ? `, MAX(CASE WHEN v.type='sales' THEN v.date END) AS last_date, MIN(CASE WHEN v.type='sales' THEN v.date END) AS first_date` : ''}
      FROM vouchers v LEFT JOIN ledgers p ON p.id=v.party_id
      WHERE ${where.join(' AND ')} GROUP BY 1 ORDER BY ${by === 'month' ? 'name' : 'value DESC'}`).all(args)) as { name: string; value: number; total: number; bills: number; qty?: number }[];

  // Money collected (receipts from parties) and still due, by the same grouping, for party-level views.
  let collected: Map<string, number> | null = null;
  let due: Map<string, number> | null = null;
  if (!itemLevel && by !== 'month' && !f.lite) {
    collected = new Map();
    const rw = [LIVE, `v.type='receipt'`, 'v.date BETWEEN @from AND @to', 'e.amount<0', `g.name IN ('Sundry Debtors','Sundry Creditors')`];
    if (f.salesman) rw.push(`${SALESMAN}=@salesman COLLATE NOCASE`);
    if (f.beat) rw.push(`${BEAT}=@beat COLLATE NOCASE`);
    if (f.partyId) rw.push('p.id=@party');
    const rec = books.db.prepare(`
      SELECT ${c} AS name, -SUM(e.amount) AS amount FROM entries e JOIN vouchers v ON v.id=e.voucher_id
      JOIN ledgers p ON p.id=e.ledger_id JOIN groups g ON g.id=p.group_id
      WHERE ${rw.join(' AND ')} GROUP BY 1`).all(args) as { name: string; amount: number }[];
    for (const r of rec) collected.set(r.name, r.amount);
    due = new Map();
    const keyOf = (b: { beat: string; salesman: string; ledger_name: string }) =>
      by === 'beat' ? b.beat || '(no area)' : by === 'salesman' ? b.salesman || '(no salesman)' : b.ledger_name;
    // What customers still owe, as on the Outstandings screen: an advance or on-account receipt lowers it.
    const debtorGroups = groupsUnder(books, ['Sundry Debtors']);
    const debtors = new Set((books.db.prepare(`SELECT id, group_id FROM ledgers`).all() as { id: number; group_id: number }[]).filter((l) => debtorGroups.has(l.group_id)).map((l) => l.id));
    for (const b of books.pendingBills({ asOf: to })) {
      if (!debtors.has(b.ledger_id) || !b.pending) continue;
      if (f.salesman && (b.salesman || '').toLowerCase() !== f.salesman.toLowerCase()) continue;
      if (f.beat && (b.beat || '(no area)').toLowerCase() !== f.beat.toLowerCase()) continue;
      if (f.partyId && b.ledger_id !== f.partyId) continue;
      due.set(keyOf(b), (due.get(keyOf(b)) ?? 0) + b.pending);
    }
  }
  const out = rows.map((r) => ({ ...r, collected: collected?.get(r.name) ?? 0, outstanding: due?.get(r.name) ?? 0 }));
  // A salesman who only collected money this period still shows.
  if (collected) for (const [name, amount] of collected) if (!out.some((r) => r.name === name)) out.push({ name, value: 0, total: 0, bills: 0, collected: amount, outstanding: due?.get(name) ?? 0 });
  const sum = (k: 'value' | 'total' | 'bills' | 'collected' | 'outstanding') => out.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  return {
    by, from, to, filter: f, itemLevel, rows: out,
    totals: { value: sum('value'), total: sum('total'), bills: by === 'item' || by === 'stock_group' ? null : sum('bills'), collected: sum('collected'), outstanding: sum('outstanding'), qty: itemLevel ? Math.round(out.reduce((a, r) => a + (Number(r.qty) || 0), 0) * 1000) / 1000 : null },
  };
}

/** Stock in each godown on a date. */
export function godownStock(books: Books, asOf: string) {
  const godowns = books.godowns();
  const rows = books.db.prepare(`
    SELECT i.id, i.name, u.symbol AS unit, COALESCE(iv.godown_id,1) AS godown_id, SUM(iv.direction * (iv.qty + iv.free_qty)) AS qty
    FROM inventory iv JOIN vouchers v ON v.id=iv.voucher_id JOIN items i ON i.id=iv.item_id JOIN units u ON u.id=i.unit_id
    WHERE ${LIVE} AND v.date<=? GROUP BY i.id, 4`).all(asOf) as { id: number; name: string; unit: string; godown_id: number; qty: number }[];
  const items = books.db.prepare(`SELECT i.id, i.name, u.symbol AS unit, i.opening_qty, i.opening_date FROM items i JOIN units u ON u.id=i.unit_id ORDER BY i.name`).all() as { id: number; name: string; unit: string; opening_qty: number; opening_date: string | null }[];
  const out = items.map((i) => {
    const by: Record<number, number> = { 1: !i.opening_date || i.opening_date <= asOf ? i.opening_qty : 0 };
    for (const r of rows.filter((x) => x.id === i.id)) by[r.godown_id] = Math.round(((by[r.godown_id] ?? 0) + r.qty) * 1000) / 1000;
    return { id: i.id, name: i.name, unit: i.unit, godowns: by };
  }).filter((r) => Object.values(r.godowns).some((q) => q !== 0));
  return { asOf, godowns, rows: out };
}

/** Free goods given under company schemes: what to claim from Patanjali, Parag, ITC and others, at purchase cost. */
export function schemeClaims(books: Books, from: string, to: string) {
  const cost = new Map(stockSummary(books, to).map((s) => [s.id, s.rate]));
  const rows = books.db.prepare(`
    SELECT i.id, i.name, COALESCE(sg.name,'(no group)') AS stock_group, u.symbol AS unit, i.scheme_buy, i.scheme_free,
      SUM(CASE WHEN v.type='sales' THEN iv.free_qty ELSE -iv.free_qty END) AS free_qty,
      SUM(CASE WHEN v.type='sales' THEN iv.qty ELSE -iv.qty END) AS sold_qty, COUNT(DISTINCT v.id) AS bills
    FROM inventory iv JOIN vouchers v ON v.id=iv.voucher_id JOIN items i ON i.id=iv.item_id JOIN units u ON u.id=i.unit_id
    LEFT JOIN stock_groups sg ON sg.id=i.stock_group_id
    WHERE ${LIVE} AND v.type IN ('sales','credit_note') AND v.date BETWEEN ? AND ? AND iv.free_qty<>0
    GROUP BY i.id ORDER BY stock_group, i.name`).all(from, to) as { id: number; name: string; stock_group: string; unit: string; scheme_buy: number; scheme_free: number; free_qty: number; sold_qty: number; bills: number }[];
  const list = rows.map((r) => ({ ...r, rate: cost.get(r.id) ?? 0, value: Math.round(r.free_qty * (cost.get(r.id) ?? 0)) }));
  const groups = new Map<string, number>();
  for (const r of list) groups.set(r.stock_group, (groups.get(r.stock_group) ?? 0) + r.value);
  return { from, to, rows: list, byGroup: [...groups.entries()].map(([name, value]) => ({ name, value })), total: list.reduce((a, r) => a + r.value, 0) };
}

/** Bank reconciliation for one bank ledger: entries the bank has not shown yet (no bank date, or a later one). */
export function bankReconciliation(books: Books, ledgerId: number, asOf: string) {
  const l = books.ledger(ledgerId);
  const rows = books.db.prepare(`
    SELECT v.id, v.date, v.type, v.number, v.cheque_no, v.cheque_date, v.bank_date, v.narration, e.amount,
      (SELECT GROUP_CONCAT(l2.name, ', ') FROM entries e2 JOIN ledgers l2 ON l2.id=e2.ledger_id WHERE e2.voucher_id=v.id AND e2.ledger_id<>e.ledger_id) AS particulars
    FROM entries e JOIN vouchers v ON v.id=e.voucher_id
    WHERE e.ledger_id=? AND ${LIVE} AND v.date<=? ORDER BY v.date, v.id`).all(ledgerId, asOf) as
    { id: number; date: string; type: string; number: string; cheque_no: string; cheque_date: string | null; bank_date: string | null; narration: string; amount: number; particulars: string }[];
  const booksBalance = l.opening + rows.reduce((a, r) => a + r.amount, 0);
  const pending = rows.filter((r) => !r.bank_date || r.bank_date > asOf);
  const notInBank = pending.reduce((a, r) => a + r.amount, 0);
  return {
    ledger: { id: l.id, name: l.name }, asOf, booksBalance, bankBalance: booksBalance - notInBank, notInBank,
    pending, cleared: rows.filter((r) => r.bank_date && r.bank_date <= asOf).slice(-200),
  };
}

/** Post-dated cheques (Ctrl+T) still to come, and those already due. */
export function pdcRegister(books: Books, asOf: string) {
  return books.db.prepare(`
    SELECT v.id, v.type, v.number, v.date, v.cheque_no, v.cheque_date, v.bank_name, v.total, v.narration,
      COALESCE(p.name, (SELECT l.name FROM entries e JOIN ledgers l ON l.id=e.ledger_id WHERE e.voucher_id=v.id AND e.ledger_id<>v.account_id LIMIT 1)) AS party,
      a.name AS account, v.date > ? AS upcoming
    FROM vouchers v LEFT JOIN ledgers p ON p.id=v.party_id LEFT JOIN ledgers a ON a.id=v.account_id
    WHERE v.pdc=1 AND ${LIVE} ORDER BY v.date`).all(asOf);
}

/** Orders and delivery/receipt notes not yet billed in full (Tally's order and tracking outstanding). */
export function pendingOrders(books: Books, kind: 'sales' | 'purchase' | 'rejection_in' | 'rejection_out') {
  // Rejection notes wait for their credit or debit note, the way delivery notes wait for the bill.
  const rejection = kind === 'rejection_in' || kind === 'rejection_out';
  const orderType = rejection ? kind : kind === 'sales' ? 'sales_order' : 'purchase_order';
  const noteType = rejection ? kind : kind === 'sales' ? 'delivery_note' : 'receipt_note';
  const orders = books.db.prepare(`
    SELECT v.id, v.type, v.number, v.date, p.name AS party, v.party_id, v.total FROM vouchers v JOIN ledgers p ON p.id=v.party_id
    WHERE v.type IN (?, ?) AND ${LIVE} ORDER BY v.date, v.id`).all(orderType, noteType) as { id: number; type: string; number: string; date: string; party: string; party_id: number; total: number }[];
  const ordered = books.db.prepare(`SELECT iv.item_id, i.name, u.symbol AS unit, SUM(iv.qty + iv.free_qty) AS qty FROM inventory iv JOIN items i ON i.id=iv.item_id JOIN units u ON u.id=i.unit_id WHERE iv.voucher_id=? GROUP BY iv.item_id`);
  const done = books.db.prepare(`SELECT iv.item_id, SUM(iv.qty + iv.free_qty) AS qty FROM inventory iv JOIN vouchers v ON v.id=iv.voucher_id WHERE v.against_id=? AND ${LIVE} GROUP BY iv.item_id`);
  const out = [];
  for (const o of orders) {
    const got = new Map((done.all(o.id) as { item_id: number; qty: number }[]).map((d) => [d.item_id, d.qty]));
    const lines = (ordered.all(o.id) as { item_id: number; name: string; unit: string; qty: number }[])
      .map((l) => ({ ...l, done: got.get(l.item_id) ?? 0, pending: Math.round((l.qty - (got.get(l.item_id) ?? 0)) * 1000) / 1000 }))
      .filter((l) => l.pending > 0);
    // A note is billed once, in full.
    if (o.type === noteType && got.size) continue;
    if (lines.length) out.push({ ...o, lines });
  }
  return out;
}

/** TDS: what was booked to each ledger marked with a TDS section, and the TDS credited in those vouchers. */
export function tdsRegister(books: Books, from: string, to: string) {
  const ledgers = books.db.prepare(`
    SELECT l.id, l.name, l.tds_section, l.tds_rate,
      COALESCE(SUM(CASE WHEN e.amount<0 THEN -e.amount END),0) AS credited,
      COALESCE(SUM(CASE WHEN e.amount>0 THEN e.amount END),0) AS debited
    FROM ledgers l LEFT JOIN entries e ON e.ledger_id=l.id
      AND e.voucher_id IN (SELECT id FROM vouchers v WHERE ${LIVE} AND v.date BETWEEN ? AND ?)
    WHERE l.tds_section<>'' GROUP BY l.id ORDER BY l.tds_section, l.name`).all(from, to) as { id: number; name: string; tds_section: string; tds_rate: number; credited: number; debited: number; tds?: number }[];
  const tds = new Map<number, number>(ledgers.map((l) => [l.id, 0]));
  const rateOf = new Map(ledgers.map((l) => [l.id, l.tds_rate]));
  // Per voucher: the TDS deducted (TDS ledgers credited; a deposit to the government is a debit and is not a deduction)
  // is shared among that voucher's TDS-section ledgers by the TDS each one should bear (amount × its rate).
  const rows = books.db.prepare(`
    SELECT e.voucher_id, e.ledger_id, e.amount, l.tax_kind, l.tds_section FROM entries e JOIN ledgers l ON l.id=e.ledger_id JOIN vouchers v ON v.id=e.voucher_id
    WHERE ${LIVE} AND v.date BETWEEN ? AND ? AND e.voucher_id IN (
      SELECT e2.voucher_id FROM entries e2 JOIN ledgers t ON t.id=e2.ledger_id WHERE t.tax_kind='tds')`).all(from, to) as { voucher_id: number; ledger_id: number; amount: number; tax_kind: string | null; tds_section: string }[];
  const byVoucher = new Map<number, typeof rows>();
  for (const r of rows) byVoucher.set(r.voucher_id, [...(byVoucher.get(r.voucher_id) ?? []), r]);
  for (const list of byVoucher.values()) {
    const deducted = list.filter((r) => r.tax_kind === 'tds' && r.amount < 0).reduce((a, r) => a - r.amount, 0);
    if (!deducted) continue;
    const parts = list.filter((r) => r.tax_kind !== 'tds' && r.tds_section && tds.has(r.ledger_id) && r.amount > 0)
      .map((r) => ({ id: r.ledger_id, w: r.amount * ((rateOf.get(r.ledger_id) || 0) || 1) }));
    const total = parts.reduce((a, p) => a + p.w, 0);
    if (!total) continue;
    let left = deducted;
    parts.forEach((p, i) => {
      const share = i === parts.length - 1 ? left : Math.round((deducted * p.w) / total);
      left -= share;
      tds.set(p.id, (tds.get(p.id) ?? 0) + share);
    });
  }
  return ledgers.map((l) => ({ ...l, tds: tds.get(l.id) ?? 0 }));
}

/** Every group under (and including) the named builtin groups. */
export function groupsUnder(books: Books, names: string[]): Set<number> {
  const all = books.db.prepare(`SELECT id, name, parent_id FROM groups`).all() as { id: number; name: string; parent_id: number | null }[];
  const out = new Set(all.filter((g) => names.includes(g.name)).map((g) => g.id));
  for (let grew = true; grew;) {
    grew = false;
    for (const g of all) if (g.parent_id !== null && out.has(g.parent_id) && !out.has(g.id)) { out.add(g.id); grew = true; }
  }
  return out;
}

/**
 * The Owner's day at a glance (the phone page): today's and this month's business, money in hand and in the bank,
 * what customers owe and how much is late, stock to reorder, and whether the books are backed up.
 */
export function dashboard(books: Books, asOf = todayISO(), host: 'pc' | 'cloud' = 'pc') {
  const month = asOf.slice(0, 8) + '01';
  const sum = (types: string[], from: string) => voucherTotals(books.db, types, from, asOf);
  const net = (from: string) => { const s = sum(['sales'], from); return { ...s, amount: s.amount - sum(['credit_note'], from).amount }; };
  // Money received or paid today: the cash and bank side of receipts and payments.
  const cashBank = groupsUnder(books, ['Cash-in-Hand', 'Bank Accounts', 'Bank OD A/c']);
  const debtors = groupsUnder(books, ['Sundry Debtors']);
  const all = ledgerBalances(books, asOf);
  const balances = all.filter((b) => cashBank.has(b.group_id));
  // What customers owe: the debtors' balances (a payment not yet set against a bill still lowers it).
  const owed = all.filter((b) => debtors.has(b.group_id)).reduce((t, b) => t + b.balance, 0);
  const a = alerts(books, asOf, host);
  return {
    asOf,
    company: books.company().name,
    // Sales are net of sales returns (credit notes), as the P&L and GSTR-3B count them; returns are shown beside.
    today: { sales: net(asOf), returns: sum(['credit_note'], asOf), receipts: sum(['receipt'], asOf), payments: sum(['payment'], asOf), purchases: sum(['purchase'], asOf) },
    month: { sales: net(month), returns: sum(['credit_note'], month), receipts: sum(['receipt'], month), purchases: sum(['purchase'], month) },
    money: { total: balances.reduce((t, b) => t + b.balance, 0), accounts: balances.filter((b) => b.balance !== 0).map((b) => ({ name: b.name, balance: b.balance })) },
    receivable: { total: owed, overdue: a.overdueTotal, parties: a.overdueParties.slice(0, 8).map((p) => ({ name: p.name, phone: p.phone, overdue: p.amount, days: p.days })) },
    stock: { low: a.lowStock.length, lowItems: a.lowStock.slice(0, 8).map((x) => ({ name: x.name, qty: x.closing_qty, reorder: x.reorder_level })), expiring: a.expiringBatches.length },
    backup: a.backup,
  };
}
