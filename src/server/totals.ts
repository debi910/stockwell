// Running totals: each ledger's and each item's movement per month, and the last number of each voucher series,
// kept up to date by the database itself (triggers) as vouchers are saved, changed, cancelled or deleted.
// Reports read a few hundred of these rows plus the current month's vouchers, instead of every voucher since the
// books began. That keeps every screen fast, and inside Cloudflare's free daily allowance of rows read.
//
// They are worked out from the vouchers, so they are never backed up: after a restore or a big import they are
// switched off (live=0) while rows go in, and made again in one pass the first time something reads them.
import type { SqlDb } from './sql/types';

/** "2026-11" for a date. */
export const monthOf = (iso: string) => iso.slice(0, 7);
const nextMonth = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  return mo === 12 ? `${String(y + 1).padStart(4, '0')}-01` : `${String(y).padStart(4, '0')}-${String(mo + 1).padStart(2, '0')}`;
};
const lastDayOf = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  return `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`;
};

/** The tables made from the vouchers; never in a backup, made again after a restore. */
export const TOTALS_TABLES = ['ledger_month', 'stock_month', 'ledger_day', 'ledger_all', 'stock_all', 'voucher_day', 'bill_open', 'voucher_series', 'totals_state'];

// How each stock line counts: quantity in or out, and what it adds to the average cost (purchases, less returns to
// the supplier) or, for goods that only come in another way, to the rate of those entries.
const STOCK_KEYS = ['in_qty', 'out_qty', 'bought_qty', 'bought_value', 'made_qty', 'made_value'] as const;
const stockExprs = (iv: string, type: string) => {
  const q = `${iv}.qty+${iv}.free_qty`;
  const made = `${iv}.direction>0 AND ${type} NOT IN ('purchase','debit_note','credit_note','rejection_in')`;
  return [
    `CASE WHEN ${iv}.direction>0 THEN ${q} ELSE 0 END`,
    `CASE WHEN ${iv}.direction<0 THEN ${q} ELSE 0 END`,
    `CASE WHEN ${type}='purchase' THEN ${q} WHEN ${type}='debit_note' THEN -(${q}) ELSE 0 END`,
    `CASE WHEN ${type}='purchase' THEN ${iv}.taxable WHEN ${type}='debit_note' THEN -${iv}.taxable ELSE 0 END`,
    `CASE WHEN ${made} THEN ${q} ELSE 0 END`,
    `CASE WHEN ${made} THEN ${iv}.taxable ELSE 0 END`,
  ];
};
/** The six stock columns: each times a sign, summed, and/or named. */
const STOCK_COLS = (iv: string, type: string, o: { sign?: string; sum?: boolean; named?: boolean } = {}) =>
  stockExprs(iv, type).map((e, i) => {
    let x = o.sign ? `${o.sign} * (${e})` : `(${e})`;
    if (o.sum) x = `SUM(${x})`;
    return o.named ? `${x} AS ${STOCK_KEYS[i]}` : x;
  }).join(',\n  ');
/** Totals are kept per month (for long ranges) and per day (for the days of a month at either end of a range). */
const LEVELS = [
  { ledger: 'ledger_month', stock: 'stock_month', col: ', month', of: (d: string) => `, substr(${d},1,7)`, keys: 1 },
  { ledger: 'ledger_day', stock: null, col: ', day', of: (d: string) => `, ${d}`, keys: 1 },
  // Since the books began: "as of today" is this, less the few days after today.
  { ledger: 'ledger_all', stock: 'stock_all', col: '', of: () => '', keys: 0 },
];
const STOCK_UPSERT = (col: string) => `ON CONFLICT (item_id, godown_id, batch_id${col}) DO UPDATE SET
  in_qty=in_qty+excluded.in_qty, out_qty=out_qty+excluded.out_qty, bought_qty=bought_qty+excluded.bought_qty,
  bought_value=bought_value+excluded.bought_value, made_qty=made_qty+excluded.made_qty, made_value=made_value+excluded.made_value`;
const STOCK_INTO = (t: string, col: string) => `INSERT INTO ${t} (item_id, godown_id, batch_id${col}, in_qty, out_qty, bought_qty, bought_value, made_qty, made_value)`;
const LEDGER_INTO = (t: string, col: string) => `INSERT INTO ${t} (ledger_id${col}, amount)`;
const LEDGER_UPSERT = (col: string) => `ON CONFLICT (ledger_id${col}) DO UPDATE SET amount=amount+excluded.amount`;
const LIVE = `(SELECT live FROM totals_state WHERE id=1)=1`;
const COUNTED = (v: string) => `${v}.cancelled=0 AND ${v}.optional=0`;
const FY = (d: string) => `(CASE WHEN substr(${d},6,2)>='04' THEN substr(${d},1,4) ELSE printf('%04d', substr(${d},1,4)-1) END)`;
const SERIES_MAX = (type: string, fy: string) =>
  `(SELECT COALESCE(MAX(seq),0) FROM vouchers WHERE type=${type} AND date BETWEEN ${fy}||'-04-01' AND printf('%04d', ${fy}+1)||'-03-31')`;

/** One line of stock or of an entry, added (sign 1) or taken out (sign -1), if its voucher counts. */
const ledgerLine = (e: 'NEW' | 'OLD', sign: 1 | -1) => LEVELS.map((L) => `
  ${LEDGER_INTO(L.ledger, L.col)} SELECT ${e}.ledger_id${L.of('v.date')}, ${sign} * ${e}.amount FROM vouchers v WHERE v.id=${e}.voucher_id AND ${COUNTED('v')}
  ${LEDGER_UPSERT(L.col)};`).join('');
const stockLine = (iv: 'NEW' | 'OLD', sign: 1 | -1) => LEVELS.filter((L) => L.stock).map((L) => `
  ${STOCK_INTO(L.stock!, L.col)} SELECT ${iv}.item_id, COALESCE(${iv}.godown_id,1), COALESCE(${iv}.batch_id,0)${L.of('v.date')}, ${STOCK_COLS(iv, 'v.type', { sign: String(sign) })}
  FROM vouchers v WHERE v.id=${iv}.voucher_id AND ${COUNTED('v')}
  ${STOCK_UPSERT(L.col)};`).join('');
/** All of one voucher's lines, as the voucher was (OLD) or is now (NEW). */
const wholeVoucher = (v: 'NEW' | 'OLD', sign: 1 | -1) => LEVELS.map((L) => `
  ${LEDGER_INTO(L.ledger, L.col)} SELECT e.ledger_id${L.of(`${v}.date`)}, ${sign} * SUM(e.amount) FROM entries e
    WHERE e.voucher_id=${v}.id AND ${COUNTED(v)} GROUP BY e.ledger_id
  ${LEDGER_UPSERT(L.col)};
  ${L.stock ? `${STOCK_INTO(L.stock, L.col)} SELECT iv.item_id, COALESCE(iv.godown_id,1), COALESCE(iv.batch_id,0)${L.of(`${v}.date`)},
    ${STOCK_COLS('iv', `${v}.type`, { sign: String(sign), sum: true })}
    FROM inventory iv WHERE iv.voucher_id=${v}.id AND ${COUNTED(v)} GROUP BY 1, 2, 3
  ${STOCK_UPSERT(L.col)};` : ''}`).join('');

const voucherDay = (v: 'NEW' | 'OLD', sign: 1 | -1, when = '1') => `
  INSERT INTO voucher_day (day, type, n, amount) SELECT ${v}.date, ${v}.type, ${sign}, ${sign} * ${v}.total WHERE ${when}
  ON CONFLICT (day, type) DO UPDATE SET n=n+excluded.n, amount=amount+excluded.amount;`;
/** A bill settled to nothing is dropped, so what is left is only the open bills. */
const billOpen = (b: 'NEW' | 'OLD', sign: 1 | -1) => `
  INSERT INTO bill_open (ledger_id, ref, amount) VALUES (${b}.ledger_id, ${b}.ref, ${sign} * ${b}.amount)
  ON CONFLICT (ledger_id, ref) DO UPDATE SET amount=amount+excluded.amount;
  DELETE FROM bill_open WHERE ledger_id=${b}.ledger_id AND ref=${b}.ref AND amount=0;`;

export const TOTALS_SQL = `
  CREATE TABLE IF NOT EXISTS ledger_month (ledger_id INTEGER NOT NULL, month TEXT NOT NULL, amount INTEGER NOT NULL,
    PRIMARY KEY (ledger_id, month)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS stock_month (item_id INTEGER NOT NULL, godown_id INTEGER NOT NULL, batch_id INTEGER NOT NULL, month TEXT NOT NULL,
    in_qty REAL NOT NULL, out_qty REAL NOT NULL, bought_qty REAL NOT NULL, bought_value INTEGER NOT NULL, made_qty REAL NOT NULL, made_value INTEGER NOT NULL,
    PRIMARY KEY (item_id, godown_id, batch_id, month)) WITHOUT ROWID;
  -- Per day, read by date: the days of a month at either end of a range. (Stock for those days is read from the
  -- vouchers: a stock line per item per day would cost more to keep than it saves.)
  CREATE TABLE IF NOT EXISTS ledger_day (day TEXT NOT NULL, ledger_id INTEGER NOT NULL, amount INTEGER NOT NULL,
    PRIMARY KEY (day, ledger_id)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS ledger_all (ledger_id INTEGER PRIMARY KEY, amount INTEGER NOT NULL) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS stock_all (item_id INTEGER NOT NULL, godown_id INTEGER NOT NULL, batch_id INTEGER NOT NULL,
    in_qty REAL NOT NULL, out_qty REAL NOT NULL, bought_qty REAL NOT NULL, bought_value INTEGER NOT NULL, made_qty REAL NOT NULL, made_value INTEGER NOT NULL,
    PRIMARY KEY (item_id, godown_id, batch_id)) WITHOUT ROWID;
  -- Months are also read from a date on ("everything after the 26th"); a row is added once a month, so this costs little.
  CREATE INDEX IF NOT EXISTS ledger_month_by_month ON ledger_month(month);
  CREATE INDEX IF NOT EXISTS stock_month_by_month ON stock_month(month);
  -- Count and value of each kind of voucher per day (the Owner's page), and what is still open on each bill.
  CREATE TABLE IF NOT EXISTS voucher_day (day TEXT NOT NULL, type TEXT NOT NULL, n INTEGER NOT NULL, amount INTEGER NOT NULL,
    PRIMARY KEY (day, type)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS bill_open (ledger_id INTEGER NOT NULL, ref TEXT NOT NULL, amount INTEGER NOT NULL,
    PRIMARY KEY (ledger_id, ref)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS voucher_series (type TEXT NOT NULL, fy TEXT NOT NULL, last_seq INTEGER NOT NULL, PRIMARY KEY (type, fy)) WITHOUT ROWID;
  -- live=1: the tables above are right and the triggers keep them so. 0: made again on first use.
  CREATE TABLE IF NOT EXISTS totals_state (id INTEGER PRIMARY KEY CHECK (id=1), live INTEGER NOT NULL DEFAULT 0);
  INSERT OR IGNORE INTO totals_state (id, live) VALUES (1, 0);

  DROP TRIGGER IF EXISTS totals_entry_add;
  CREATE TRIGGER totals_entry_add AFTER INSERT ON entries WHEN ${LIVE} BEGIN ${ledgerLine('NEW', 1)} END;
  DROP TRIGGER IF EXISTS totals_entry_remove;
  CREATE TRIGGER totals_entry_remove AFTER DELETE ON entries WHEN ${LIVE} BEGIN ${ledgerLine('OLD', -1)} END;
  DROP TRIGGER IF EXISTS totals_entry_change;
  CREATE TRIGGER totals_entry_change AFTER UPDATE OF ledger_id, amount, voucher_id ON entries WHEN ${LIVE} BEGIN ${ledgerLine('OLD', -1)} ${ledgerLine('NEW', 1)} END;

  DROP TRIGGER IF EXISTS totals_stock_add;
  CREATE TRIGGER totals_stock_add AFTER INSERT ON inventory WHEN ${LIVE} BEGIN ${stockLine('NEW', 1)} END;
  DROP TRIGGER IF EXISTS totals_stock_remove;
  CREATE TRIGGER totals_stock_remove AFTER DELETE ON inventory WHEN ${LIVE} BEGIN ${stockLine('OLD', -1)} END;
  DROP TRIGGER IF EXISTS totals_stock_change;
  CREATE TRIGGER totals_stock_change AFTER UPDATE OF item_id, godown_id, batch_id, qty, free_qty, taxable, direction, voucher_id ON inventory WHEN ${LIVE}
    BEGIN ${stockLine('OLD', -1)} ${stockLine('NEW', 1)} END;

  -- A voucher that moves to another date, is cancelled, or is made regular moves all its lines.
  DROP TRIGGER IF EXISTS totals_voucher_change;
  CREATE TRIGGER totals_voucher_change AFTER UPDATE OF date, cancelled, optional, type ON vouchers
    WHEN ${LIVE} AND (OLD.date IS NOT NEW.date OR OLD.cancelled IS NOT NEW.cancelled OR OLD.optional IS NOT NEW.optional OR OLD.type IS NOT NEW.type)
    BEGIN ${wholeVoucher('OLD', -1)} ${wholeVoucher('NEW', 1)} END;
  -- A voucher deleted with its lines still there (they would go by cascade, unseen by the totals): take them out first.
  DROP TRIGGER IF EXISTS totals_voucher_delete;
  CREATE TRIGGER totals_voucher_delete BEFORE DELETE ON vouchers WHEN ${LIVE} BEGIN
    DELETE FROM entries WHERE voucher_id=OLD.id;
    DELETE FROM inventory WHERE voucher_id=OLD.id;
  END;

  DROP TRIGGER IF EXISTS totals_day_add;
  CREATE TRIGGER totals_day_add AFTER INSERT ON vouchers WHEN ${LIVE} AND ${COUNTED('NEW')} BEGIN ${voucherDay('NEW', 1)} END;
  DROP TRIGGER IF EXISTS totals_day_remove;
  CREATE TRIGGER totals_day_remove AFTER DELETE ON vouchers WHEN ${LIVE} AND ${COUNTED('OLD')} BEGIN ${voucherDay('OLD', -1)} END;
  DROP TRIGGER IF EXISTS totals_day_change;
  CREATE TRIGGER totals_day_change AFTER UPDATE OF date, type, total, cancelled, optional ON vouchers
    WHEN ${LIVE} AND (OLD.date IS NOT NEW.date OR OLD.type IS NOT NEW.type OR OLD.total IS NOT NEW.total OR OLD.cancelled IS NOT NEW.cancelled OR OLD.optional IS NOT NEW.optional) BEGIN
    ${voucherDay('OLD', -1, COUNTED('OLD'))} ${voucherDay('NEW', 1, COUNTED('NEW'))}
  END;

  DROP TRIGGER IF EXISTS totals_bill_add;
  CREATE TRIGGER totals_bill_add AFTER INSERT ON bills WHEN ${LIVE} BEGIN ${billOpen('NEW', 1)} END;
  DROP TRIGGER IF EXISTS totals_bill_remove;
  CREATE TRIGGER totals_bill_remove AFTER DELETE ON bills WHEN ${LIVE} BEGIN ${billOpen('OLD', -1)} END;
  DROP TRIGGER IF EXISTS totals_bill_change;
  CREATE TRIGGER totals_bill_change AFTER UPDATE OF ledger_id, ref, amount ON bills WHEN ${LIVE} BEGIN ${billOpen('OLD', -1)} ${billOpen('NEW', 1)} END;

  -- The last number of each series in each financial year, so the next number is found without reading the year.
  DROP TRIGGER IF EXISTS totals_series_add;
  CREATE TRIGGER totals_series_add AFTER INSERT ON vouchers WHEN ${LIVE} BEGIN
    INSERT INTO voucher_series (type, fy, last_seq) VALUES (NEW.type, ${FY('NEW.date')}, NEW.seq)
    ON CONFLICT (type, fy) DO UPDATE SET last_seq=MAX(last_seq, excluded.last_seq);
  END;
  DROP TRIGGER IF EXISTS totals_series_remove;
  CREATE TRIGGER totals_series_remove AFTER DELETE ON vouchers WHEN ${LIVE} BEGIN
    UPDATE voucher_series SET last_seq=${SERIES_MAX('OLD.type', 'fy')} WHERE type=OLD.type AND fy=${FY('OLD.date')} AND last_seq<=OLD.seq;
  END;
  DROP TRIGGER IF EXISTS totals_series_change;
  CREATE TRIGGER totals_series_change AFTER UPDATE OF type, date, seq ON vouchers
    WHEN ${LIVE} AND (OLD.type IS NOT NEW.type OR OLD.date IS NOT NEW.date OR OLD.seq IS NOT NEW.seq) BEGIN
    UPDATE voucher_series SET last_seq=${SERIES_MAX('OLD.type', 'fy')} WHERE type=OLD.type AND fy=${FY('OLD.date')} AND last_seq<=OLD.seq;
    INSERT INTO voucher_series (type, fy, last_seq) VALUES (NEW.type, ${FY('NEW.date')}, NEW.seq)
    ON CONFLICT (type, fy) DO UPDATE SET last_seq=MAX(last_seq, excluded.last_seq);
  END;
`;

/** Works the totals out again from the vouchers, and switches the triggers on. */
export function rebuildTotals(db: SqlDb) {
  db.transaction(() => {
    for (const t of TOTALS_TABLES) if (t !== 'totals_state') db.exec(`DELETE FROM ${t}`);
    db.exec(`INSERT INTO voucher_day (day, type, n, amount) SELECT date, type, COUNT(*), SUM(total) FROM vouchers v WHERE ${COUNTED('v')} GROUP BY 1, 2`);
    db.exec(`INSERT INTO bill_open (ledger_id, ref, amount) SELECT ledger_id, ref, SUM(amount) FROM bills GROUP BY 1, 2 HAVING SUM(amount)<>0`);
    for (const L of LEVELS) {
      db.exec(`${LEDGER_INTO(L.ledger, L.col)} SELECT e.ledger_id${L.of('v.date')}, SUM(e.amount) FROM vouchers v JOIN entries e ON e.voucher_id=v.id
        WHERE ${COUNTED('v')} GROUP BY ${L.keys ? '1, 2' : '1'}`);
      if (L.stock) db.exec(`${STOCK_INTO(L.stock, L.col)} SELECT iv.item_id, COALESCE(iv.godown_id,1), COALESCE(iv.batch_id,0)${L.of('v.date')},
        ${STOCK_COLS('iv', 'v.type', { sum: true })}
        FROM vouchers v JOIN inventory iv ON iv.voucher_id=v.id WHERE ${COUNTED('v')} GROUP BY ${L.keys ? '1, 2, 3, 4' : '1, 2, 3'}`);
    }
    db.exec(`INSERT INTO voucher_series (type, fy, last_seq) SELECT type, ${FY('date')}, MAX(seq) FROM vouchers GROUP BY 1, 2`);
    db.exec(`UPDATE totals_state SET live=1 WHERE id=1`);
  })();
}

/**
 * The same as rebuildTotals, a month at a time, for books too big to do in one go within a day's allowance of
 * rows written. Call with null first, then with what each call gives back, until it gives back 'done'.
 */
export function rebuildTotalsPart(db: SqlDb, month: string | null): string | 'done' {
  return db.transaction(() => {
    const nextAfter = (m: string) => (db.prepare(`SELECT substr(MIN(date),1,7) AS m FROM vouchers WHERE date>=?`).get(`${nextMonth(m)}-01`) as { m: string | null }).m;
    if (month === null) {
      db.exec(`UPDATE totals_state SET live=0 WHERE id=1`);
      for (const t of TOTALS_TABLES) if (t !== 'totals_state') db.exec(`DELETE FROM ${t}`);
      return (db.prepare(`SELECT substr(MIN(date),1,7) AS m FROM vouchers`).get() as { m: string | null }).m ?? finish();
    }
    const range = [`${month}-01`, lastDayOf(month)];
    for (const L of LEVELS) {
      db.prepare(`${LEDGER_INTO(L.ledger, L.col)} SELECT e.ledger_id${L.of('v.date')}, SUM(e.amount) FROM vouchers v JOIN entries e ON e.voucher_id=v.id
        WHERE v.date BETWEEN ? AND ? AND ${COUNTED('v')} GROUP BY ${L.keys ? '1, 2' : '1'} ${LEDGER_UPSERT(L.col)}`).run(...range);
      if (L.stock) db.prepare(`${STOCK_INTO(L.stock, L.col)} SELECT iv.item_id, COALESCE(iv.godown_id,1), COALESCE(iv.batch_id,0)${L.of('v.date')},
        ${STOCK_COLS('iv', 'v.type', { sum: true })}
        FROM vouchers v JOIN inventory iv ON iv.voucher_id=v.id WHERE v.date BETWEEN ? AND ? AND ${COUNTED('v')} GROUP BY ${L.keys ? '1, 2, 3, 4' : '1, 2, 3'}
        ${STOCK_UPSERT(L.col)}`).run(...range);
    }
    db.prepare(`INSERT INTO voucher_day (day, type, n, amount) SELECT date, type, COUNT(*), SUM(total) FROM vouchers v
      WHERE date BETWEEN ? AND ? AND ${COUNTED('v')} GROUP BY 1, 2`).run(...range);
    return nextAfter(month) ?? finish();
  })();
  function finish(): 'done' {
    db.exec(`INSERT INTO bill_open (ledger_id, ref, amount) SELECT ledger_id, ref, SUM(amount) FROM bills GROUP BY 1, 2 HAVING SUM(amount)<>0`);
    db.exec(`INSERT INTO voucher_series (type, fy, last_seq) SELECT type, ${FY('date')}, MAX(seq) FROM vouchers GROUP BY 1, 2`);
    db.exec(`UPDATE totals_state SET live=1 WHERE id=1`);
    return 'done';
  }
}

/** Makes sure the totals can be read (made again after a restore or import). */
export function ensureTotals(db: SqlDb) {
  const s = db.prepare(`SELECT live FROM totals_state WHERE id=1`).get() as { live: number } | undefined;
  if (s?.live !== 1) rebuildTotals(db);
}

/** Switches the totals off while many rows go in (a restore or a big import); they are made again on first use. */
export function pauseTotals(db: SqlDb) {
  db.exec(`UPDATE totals_state SET live=0 WHERE id=1 AND live<>0`);
}

/** The highest number used so far in a series in the financial year starting on fyStart. */
export function lastSeq(db: SqlDb, type: string, fyStart: string): number {
  ensureTotals(db);
  const r = db.prepare(`SELECT last_seq FROM voucher_series WHERE type=? AND fy=?`).get(type, fyStart.slice(0, 4)) as { last_seq: number } | undefined;
  return r?.last_seq ?? 0;
}

/**
 * Splits a date range into whole months (read from the totals) and the days at either end (read from the vouchers).
 * Dates outside 0001..9998 are pulled in, so "since the beginning" and "till the end" work.
 */
function split(from: string, to: string) {
  const f = from < '0001-01-01' ? '0001-01-01' : from;
  const t = to > '9998-12-31' ? '9998-12-31' : to;
  if (f > t) return null;
  const fm = monthOf(f), tm = monthOf(t);
  const firstWhole = f.endsWith('-01') ? fm : nextMonth(fm);
  const endWhole = t === lastDayOf(tm) ? nextMonth(tm) : tm; // exclusive
  if (firstWhole >= endWhole) return { months: null, days: [[f, t]] as [string, string][] };
  const days: [string, string][] = [];
  if (firstWhole !== fm) days.push([f, lastDayOf(fm)]);
  if (endWhole === tm) days.push([`${tm}-01`, t]);
  return { months: [firstWhole, endWhole] as [string, string], days };
}

/** True for a range that starts with the books (or before). */
const fromStart = (from: string) => from <= '0001-01-01';
/** The day after a date, or null at the end of its month. */
const dayAfterInMonth = (t: string) => (t === lastDayOf(monthOf(t)) ? null : addDay(t));
const addDay = (iso: string) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };

/** Each ledger's net movement (+Dr / -Cr) between two dates, both included. */
export function ledgerSums(db: SqlDb, from: string, to: string): Map<number, number> {
  const out = new Map<number, number>();
  const add = (rows: { id: number; amount: number }[], sign = 1) => { for (const r of rows) out.set(r.id, (out.get(r.id) ?? 0) + sign * r.amount); };
  if (fromStart(from) && to >= '0001-01-01') {
    // Everything since the start, less what came after the date (for today: nothing, or a few post-dated vouchers).
    ensureTotals(db);
    const t = to > '9998-12-31' ? '9998-12-31' : to;
    add(db.prepare(`SELECT ledger_id AS id, amount FROM ledger_all`).all() as never);
    add(db.prepare(`SELECT ledger_id AS id, SUM(amount) AS amount FROM ledger_month INDEXED BY ledger_month_by_month WHERE month>? GROUP BY ledger_id`).all(monthOf(t)) as never, -1);
    const next = dayAfterInMonth(t);
    if (next) add(db.prepare(`SELECT ledger_id AS id, SUM(amount) AS amount FROM ledger_day WHERE day BETWEEN ? AND ? GROUP BY ledger_id`).all(next, lastDayOf(monthOf(t))) as never, -1);
    return out;
  }
  const s = split(from, to);
  if (!s) return out;
  ensureTotals(db);
  if (s.months) add(db.prepare(`SELECT ledger_id AS id, SUM(amount) AS amount FROM ledger_month WHERE month>=? AND month<? GROUP BY ledger_id`).all(...s.months) as never);
  for (const [a, b] of s.days) add(db.prepare(`SELECT ledger_id AS id, SUM(amount) AS amount FROM ledger_day WHERE day BETWEEN ? AND ? GROUP BY ledger_id`).all(a, b) as never);
  return out;
}

export interface StockSums { in_qty: number; out_qty: number; bought_qty: number; bought_value: number; made_qty: number; made_value: number }
const zeroStock = (): StockSums => ({ in_qty: 0, out_qty: 0, bought_qty: 0, bought_value: 0, made_qty: 0, made_value: 0 });
const STOCK_SUMS = `SUM(in_qty) AS in_qty, SUM(out_qty) AS out_qty, SUM(bought_qty) AS bought_qty, SUM(bought_value) AS bought_value,
  SUM(made_qty) AS made_qty, SUM(made_value) AS made_value`;

/** Each item's stock movement between two dates, both included. */
export function stockSums(db: SqlDb, from: string, to: string): Map<number, StockSums> {
  const out = new Map<number, StockSums>();
  const add = (rows: (StockSums & { id: number })[], sign = 1) => {
    for (const r of rows) {
      const x = out.get(r.id) ?? zeroStock();
      for (const k of Object.keys(x) as (keyof StockSums)[]) x[k] += sign * Number(r[k] ?? 0);
      out.set(r.id, x);
    }
  };
  if (fromStart(from) && to >= '0001-01-01') {
    ensureTotals(db);
    const t = to > '9998-12-31' ? '9998-12-31' : to;
    add(db.prepare(`SELECT item_id AS id, ${STOCK_SUMS} FROM stock_all GROUP BY item_id`).all() as never);
    add(db.prepare(`SELECT item_id AS id, ${STOCK_SUMS} FROM stock_month INDEXED BY stock_month_by_month WHERE month>? GROUP BY item_id`).all(monthOf(t)) as never, -1);
    const next = dayAfterInMonth(t);
    if (next) add(db.prepare(`SELECT id, ${STOCK_SUMS} FROM (SELECT iv.item_id AS id, ${STOCK_COLS('iv', 'v.type', { named: true })}
      FROM vouchers v JOIN inventory iv ON iv.voucher_id=v.id WHERE v.date BETWEEN ? AND ? AND ${COUNTED('v')}) GROUP BY id`).all(next, lastDayOf(monthOf(t))) as never, -1);
    return out;
  }
  const s = split(from, to);
  if (!s) return out;
  ensureTotals(db);
  if (s.months) add(db.prepare(`SELECT item_id AS id, ${STOCK_SUMS} FROM stock_month WHERE month>=? AND month<? GROUP BY item_id`).all(...s.months) as never);
  for (const [a, b] of s.days) add(db.prepare(`SELECT id, ${STOCK_SUMS} FROM (SELECT iv.item_id AS id, ${STOCK_COLS('iv', 'v.type', { named: true })}
      FROM vouchers v JOIN inventory iv ON iv.voucher_id=v.id WHERE v.date BETWEEN ? AND ? AND ${COUNTED('v')}) GROUP BY id`).all(a, b) as never);
  return out;
}

/** Count and value of vouchers of some kinds between two dates (cancelled and optional ones left out). */
export function voucherTotals(db: SqlDb, types: string[], from: string, to: string): { n: number; amount: number } {
  ensureTotals(db);
  const r = db.prepare(`SELECT COALESCE(SUM(n),0) AS n, COALESCE(SUM(amount),0) AS amount FROM voucher_day
    WHERE day BETWEEN ? AND ? AND type IN (${types.map(() => '?').join(',')})`).get(from, to, ...types) as { n: number; amount: number };
  return { n: Number(r.n), amount: Number(r.amount) };
}

/** The bills still open (ledger and bill name), for a pending-bills list as of a date on or after every bill. */
export function openBills(db: SqlDb, ledgerId?: number): { ledger_id: number; ref: string }[] {
  ensureTotals(db);
  return db.prepare(`SELECT ledger_id, ref FROM bill_open ${ledgerId ? 'WHERE ledger_id=?' : ''}`).all(...(ledgerId ? [ledgerId] : [])) as never;
}

/** Stock of one item in each godown or batch before a month began: key → quantity in less out. */
export function stockBefore(db: SqlDb, itemId: number, month: string, by: 'item' | 'godown' | 'batch'): Map<number, number> {
  ensureTotals(db);
  const key = by === 'item' ? '0' : by === 'godown' ? 'godown_id' : 'batch_id';
  const rows = db.prepare(`SELECT ${key} AS k, SUM(in_qty - out_qty) AS q FROM stock_month WHERE item_id=? AND month<? ${by === 'batch' ? 'AND batch_id<>0' : ''} GROUP BY 1`)
    .all(itemId, month) as { k: number; q: number }[];
  return new Map(rows.map((r) => [r.k, r.q]));
}

/** Checks the totals against the vouchers (tests, and the "check the books" screen). Empty when they agree. */
export function totalsDiffer(db: SqlDb): string[] {
  ensureTotals(db);
  const bad: string[] = [];
  const kept = (sql: string) => new Map((db.prepare(sql).all() as { k: string; v: string }[]).map((r) => [r.k, r.v]));
  const compare = (what: string, a: Map<string, string>, b: Map<string, string>) => {
    for (const [k, v] of a) if ((b.get(k) ?? null) !== v) bad.push(`${what} ${k}: kept ${v}, vouchers say ${b.get(k) ?? 'nothing'}`);
    for (const [k, v] of b) if (!a.has(k)) bad.push(`${what} ${k}: kept nothing, vouchers say ${v}`);
  };
  const r3 = (x: string) => `printf('%.3f', ${x})`;
  compare('ledger',
    kept(`SELECT ledger_id||' '||month AS k, amount AS v FROM ledger_month WHERE amount<>0`),
    kept(`SELECT e.ledger_id||' '||substr(v.date,1,7) AS k, SUM(e.amount) AS v FROM vouchers v JOIN entries e ON e.voucher_id=v.id
      WHERE ${COUNTED('v')} GROUP BY 1 HAVING SUM(e.amount)<>0`));
  const cols = STOCK_KEYS;
  compare('stock',
    kept(`SELECT item_id||' '||godown_id||' '||batch_id||' '||month AS k, ${cols.map((c) => r3(c)).join("||' '||")} AS v FROM stock_month
      WHERE ${cols.map((c) => `ABS(${c})>0.0005`).join(' OR ')}`),
    kept(`SELECT k, ${cols.map((c) => r3(`SUM(${c})`)).join("||' '||")} AS v FROM (SELECT iv.item_id||' '||COALESCE(iv.godown_id,1)||' '||COALESCE(iv.batch_id,0)||' '||substr(v.date,1,7) AS k,
      ${STOCK_COLS('iv', 'v.type', { named: true })}
      FROM vouchers v JOIN inventory iv ON iv.voucher_id=v.id WHERE ${COUNTED('v')}) GROUP BY k HAVING ${cols.map((c) => `ABS(SUM(${c}))>0.0005`).join(' OR ')}`));
  compare('ledger day',
    kept(`SELECT ledger_id||' '||day AS k, amount AS v FROM ledger_day WHERE amount<>0`),
    kept(`SELECT e.ledger_id||' '||v.date AS k, SUM(e.amount) AS v FROM vouchers v JOIN entries e ON e.voucher_id=v.id
      WHERE ${COUNTED('v')} GROUP BY 1 HAVING SUM(e.amount)<>0`));
  compare('ledger since start',
    kept(`SELECT ledger_id AS k, amount AS v FROM ledger_all WHERE amount<>0`),
    kept(`SELECT e.ledger_id AS k, SUM(e.amount) AS v FROM vouchers v JOIN entries e ON e.voucher_id=v.id WHERE ${COUNTED('v')} GROUP BY 1 HAVING SUM(e.amount)<>0`));
  compare('stock since start',
    kept(`SELECT item_id||' '||godown_id||' '||batch_id AS k, ${cols.map((c) => r3(c)).join("||' '||")} AS v FROM stock_all
      WHERE ${cols.map((c) => `ABS(${c})>0.0005`).join(' OR ')}`),
    kept(`SELECT k, ${cols.map((c) => r3(`SUM(${c})`)).join("||' '||")} AS v FROM (SELECT iv.item_id||' '||COALESCE(iv.godown_id,1)||' '||COALESCE(iv.batch_id,0) AS k,
      ${STOCK_COLS('iv', 'v.type', { named: true })}
      FROM vouchers v JOIN inventory iv ON iv.voucher_id=v.id WHERE ${COUNTED('v')}) GROUP BY k HAVING ${cols.map((c) => `ABS(SUM(${c}))>0.0005`).join(' OR ')}`));
  compare('vouchers per day',
    kept(`SELECT day||' '||type AS k, n||' '||amount AS v FROM voucher_day WHERE n<>0 OR amount<>0`),
    kept(`SELECT date||' '||type AS k, COUNT(*)||' '||SUM(total) AS v FROM vouchers v WHERE ${COUNTED('v')} GROUP BY 1`));
  compare('open bills',
    kept(`SELECT ledger_id||' '||ref AS k, amount AS v FROM bill_open`),
    kept(`SELECT ledger_id||' '||ref AS k, SUM(amount) AS v FROM bills GROUP BY ledger_id, ref HAVING SUM(amount)<>0`));
  compare('series',
    kept(`SELECT type||' '||fy AS k, last_seq AS v FROM voucher_series WHERE last_seq>0`),
    kept(`SELECT type||' '||${FY('date')} AS k, MAX(seq) AS v FROM vouchers GROUP BY 1`));
  return bad;
}
