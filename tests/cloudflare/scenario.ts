// One business month, run through the accounting core on any database driver. The test runs it on a PC
// (better-sqlite3), through the Cloudflare driver on a PC, and inside Cloudflare's real runtime (workerd),
// and expects every figure to match to the paisa. No Node-only imports: this file is bundled into a Worker.
import { Books, BooksError } from '../../src/server/books';
import { setupBooks } from '../../src/server/schema';
import type { SqlDb } from '../../src/server/sql/types';
import * as R from '../../src/server/reports';
import { gstr1, gstr3b } from '../../src/server/gstExport';
import { tallyDayBookXml, tallyMastersXml } from '../../src/server/tallyExport';
import { importTallyXml } from '../../src/server/tallyImport';

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
function gstin(state: string, pan: string): string {
  const body = `${state}${pan}1Z`;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const p = GSTIN_CHARS.indexOf(body[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return body + GSTIN_CHARS[(36 - (sum % 36)) % 36];
}

/** What a failed call said, so failures are compared too. */
function attempt(f: () => unknown): string {
  try { f(); return 'ok'; } catch (e) {
    const err = e as { name?: string; code?: string; message?: string };
    return `${err instanceof BooksError ? 'BooksError' : err.name}${err.code ? ` ${err.code}` : ''}: ${err.message}`;
  }
}

/** Time stamps differ between runs; everything else must not. */
function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).filter(([k]) => !['at', 'created_at', 'updated_at', 'last_backup', 'rev'].includes(k)).map(([k, x]) => [k, stable(x)]));
  }
  return v;
}

/** How the driver itself behaves: the rules the core relies on. */
export function driverChecks(db: SqlDb) {
  const out: Record<string, unknown> = {};
  db.exec(`CREATE TABLE t_probe (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, parent INTEGER REFERENCES t_probe(id), note TEXT DEFAULT 'it''s @fine ? :x')`);
  const ins = db.prepare(`INSERT INTO t_probe (name, parent) VALUES (?, ?)`);
  out.insert = ins.run('a', null);
  out.insert2 = db.prepare(`INSERT INTO t_probe (name, parent) VALUES (@name, @parent)`).run({ name: 'b', parent: 1 });
  out.numbered = db.prepare(`SELECT ?2 AS two, ?1 AS one, ?2 AS again`).get({ 1: 'x', 2: 'y' });
  out.numberedPositional = attempt(() => db.prepare(`SELECT ?2 AS two, ?1 AS one`).get(1, 2));
  out.mixed = db.prepare(`SELECT ? AS a, @b AS b, ? AS c`).get(1, { b: 2 }, 3);
  out.arrayArgs = db.prepare(`SELECT ? AS a, ? AS b`).get([5, 6]);
  out.quotedMarks = db.prepare(`SELECT note AS "?n", '?' AS q, ':x @y' AS "@y" FROM t_probe /* ? */ WHERE id=? -- ?
`).get(1);
  out.update = db.prepare(`UPDATE t_probe SET note='x' WHERE id>?`).run(0);
  out.none = db.prepare(`SELECT * FROM t_probe WHERE id=?`).get(999) ?? 'undefined';
  out.dupColumns = db.prepare(`SELECT 1 AS v, 2 AS v`).get();
  out.undefinedIsNull = db.prepare(`SELECT ? AS v`).get(undefined);
  out.unique = attempt(() => ins.run('a', null));
  out.foreignKey = attempt(() => ins.run('c', 999));
  out.notNull = attempt(() => ins.run(null, null));
  out.boolean = attempt(() => db.prepare(`SELECT ? AS v`).get(true));
  out.tooFew = attempt(() => db.prepare(`SELECT ? AS a, ? AS b`).get(1));
  out.tooMany = attempt(() => db.prepare(`SELECT ? AS a`).get(1, 2));
  out.missingName = attempt(() => db.prepare(`SELECT @a AS a`).get({ b: 1 }));
  out.badSql = attempt(() => db.prepare(`SELEC 1`).all());
  // A transaction keeps all or nothing; an inner one that fails rolls back alone and its error comes through as is.
  const tx = db.transaction((name: string) => {
    ins.run(name, null);
    let inner = '';
    try { db.transaction(() => { ins.run(`${name}-inner`, null); throw new BooksError('inner refused'); })(); } catch (e) { inner = `${(e as Error).constructor.name}:${(e as Error).message}:${e instanceof BooksError}`; }
    return inner;
  });
  out.nested = tx('d');
  out.outerFails = attempt(() => db.transaction(() => { ins.run('e', null); throw new BooksError('outer refused'); })());
  out.rows = db.prepare(`SELECT id, name, parent FROM t_probe ORDER BY id`).all();
  out.tableInfo = (db.prepare(`PRAGMA table_info(t_probe)`).all() as { name: string }[]).map((c) => c.name);
  db.exec(`DROP TABLE t_probe`);
  return out;
}

/** A month at a distributor: masters, purchases, sales with schemes and batches, notes, receipts, journals,
 *  a cancelled bill and an alteration. Returns the books' reports. */
export function runScenario(db: SqlDb) {
  setupBooks(db);
  const books = new Books(db);
  const g = (n: string) => books.groupByName(n).id;
  books.updateCompany({ name: 'Samal Distributors', address: 'Plot 12, Saheed Nagar', city: 'Bhubaneswar', pincode: '751007',
    gstin: gstin('21', 'ABCDE1234F'), books_from: '2026-04-01', msme_interest_rate: 19.5 } as never);
  const pcs = (books.units() as { id: number; symbol: string }[]).find((u) => u.symbol === 'Pcs')!.id;
  const patanjali = books.createStockGroup('Patanjali') as { id: number };
  const parag = books.createStockGroup('Parag Milk Foods') as { id: number };
  const ramesh = books.createLedger({ name: 'Ramesh Stores', group_id: g('Sundry Debtors'), gstin: gstin('21', 'RAMES1234K'), phone: '9861012345', credit_days: 15, beat: 'Saheed Nagar', msme_buyer: 1 } as never);
  const kalpana = books.createLedger({ name: 'Kalpana Kirana', group_id: g('Sundry Debtors'), phone: '9861099999', credit_days: 7, beat: 'Old Town' } as never);
  const kolkata = books.createLedger({ name: 'Kolkata Traders', group_id: g('Sundry Debtors'), gstin: gstin('19', 'KOLKA1234T'), credit_days: 30 } as never);
  const supplier = books.createLedger({ name: 'Parag Milk Foods Ltd', group_id: g('Sundry Creditors'), gstin: gstin('27', 'PARAG1234M'), credit_days: 30, msme_supplier: 1 } as never);
  const bank = books.createLedger({ name: 'SBI Current A/c', group_id: g('Bank Accounts'), opening: 50000000 } as never);
  books.createLedger({ name: 'Capital', group_id: g('Capital Account'), opening: -50000000 } as never);
  const rent = books.createLedger({ name: 'Shop Rent', group_id: g('Indirect Expenses') } as never);
  const freight = books.createLedger({ name: 'Freight Outward', group_id: g('Indirect Expenses') } as never);
  const ghee = books.createItem({ name: 'Patanjali Cow Ghee 1L', unit_id: pcs, stock_group_id: patanjali.id, hsn: '0405', gst_rate: 12, sale_rate: 60000, purchase_rate: 55000, scheme_buy: 10, scheme_free: 1, reorder_level: 5 } as never);
  const curd = books.createItem({ name: 'Gowardhan Dahi 400g', unit_id: pcs, stock_group_id: parag.id, hsn: '0403', gst_rate: 5, sale_rate: 4500, purchase_rate: 4000, track_batch: 1 } as never);
  const atta = books.createItem({ name: 'Chakki Atta 5kg', unit_id: pcs, hsn: '1101', gst_rate: 0, sale_rate: 30000, purchase_rate: 27000, opening_qty: 40, opening_value: 1080000 } as never);
  books.createGodown('Cuttack Store');
  books.createSalesman({ name: 'Bikash', phone: '9000000001', area: 'Old Town' });

  const v = (input: Record<string, unknown>) => books.createVoucher(input as never) as { id: number; number: string; total: number };
  v({ type: 'purchase', date: '2026-10-01', partyId: supplier.id, refNo: 'PMF/889', lines: [
    { itemId: ghee.id, qty: 50, rate: 55000 },
    { itemId: curd.id, qty: 100, rate: 4000, batchNo: 'D101', expiryDate: '2026-10-20' },
    { itemId: curd.id, qty: 100, rate: 4000, batchNo: 'D102', expiryDate: '2026-11-15' },
  ] });
  const s1 = v({ type: 'sales', date: '2026-10-05', partyId: ramesh.id, salesman: 'Bikash', lines: [{ itemId: ghee.id, qty: 20, rate: 60000 }, { itemId: curd.id, qty: 150, rate: 4500 }] });
  const s2 = v({ type: 'sales', date: '2026-10-06', partyId: kalpana.id, lines: [{ itemId: atta.id, qty: 5, rate: 30000 }, { itemId: ghee.id, qty: 2, rate: 61000, discountPct: 2 }],
    charges: [{ ledgerId: freight.id, amount: 5000 }] });
  const s3 = v({ type: 'sales', date: '2026-10-07', partyId: kolkata.id, lines: [{ itemId: ghee.id, qty: 10, rate: 58000 }] });
  const s4 = v({ type: 'sales', date: '2026-10-08', partyId: kalpana.id, lines: [{ itemId: atta.id, qty: 1, rate: 30000 }] });
  books.cancelVoucher(s4.id);
  v({ type: 'credit_note', date: '2026-10-10', partyId: ramesh.id, againstRef: s1.number, lines: [{ itemId: ghee.id, qty: 1, rate: 60000 }] });
  v({ type: 'receipt', date: '2026-10-12', accountId: bank.id, entries: [{ ledgerId: ramesh.id, amount: s1.total - 60000 + 10000, bills: [{ ref: s1.number, amount: 500000 }] }] });
  v({ type: 'payment', date: '2026-10-15', accountId: bank.id, entries: [{ ledgerId: rent.id, amount: 1500000 }] });
  v({ type: 'journal', date: '2026-10-31', entries: [{ ledgerId: rent.id, amount: 250000 }, { ledgerId: bank.id, amount: -250000 }] });
  const failures = {
    duplicateLedger: attempt(() => books.createLedger({ name: 'ramesh stores', group_id: g('Sundry Debtors') } as never)),
    overSell: attempt(() => v({ type: 'sales', date: '2026-10-20', partyId: kalpana.id, lines: [{ itemId: ghee.id, qty: 5000, rate: 60000 }] })),
    unbalanced: attempt(() => v({ type: 'journal', date: '2026-10-20', entries: [{ ledgerId: rent.id, amount: 100 }, { ledgerId: bank.id, amount: -50 }] })),
    deleteUsedGroup: attempt(() => books.deleteGroup(g('Sundry Debtors'))),
  };
  // Alter a bill: the stock and the books follow.
  const s2v = books.voucher(s2.id) as { rev: number };
  books.updateVoucher(s2.id, { type: 'sales', date: '2026-10-06', partyId: kalpana.id, rev: s2v.rev, lines: [{ itemId: atta.id, qty: 6, rate: 30000 }, { itemId: ghee.id, qty: 2, rate: 61000, discountPct: 2 }],
    charges: [{ ledgerId: freight.id, amount: 5000 }] } as never);

  const asOf = '2026-10-31';
  return stable({
    failures,
    trialBalance: R.trialBalance(books, asOf),
    profitLoss: R.profitAndLoss(books, '2026-04-01', asOf),
    balanceSheet: R.balanceSheet(books, asOf),
    stock: R.stockSummary(books, asOf),
    batches: books.batches(curd.id, asOf),
    dayBook: R.dayBook(books, '2026-10-01', asOf),
    ledger: R.ledgerStatement(books, ramesh.id, '2026-04-01', asOf),
    pending: books.pendingBills({ asOf }),
    alerts: R.alerts(books, '2026-11-10'),
    register: R.register(books, 'sales', '2026-04-01', asOf),
    salesBySalesman: R.salesBy(books, 'salesman', '2026-04-01', asOf),
    gstr1: gstr1(books, '2026-10'),
    gstr3b: gstr3b(books, '2026-10'),
    s3Igst: (books.voucher(s3.id) as unknown as { igst: number }).igst,
    auditCount: (books.auditLog({ limit: 5000 }) as unknown[]).length,
    tally: { masters: tallyMastersXml(books), dayBook: tallyDayBookXml(books).xml },
  });
}

/** Tally's own files from the scenario, brought into a fresh company: the result must be the same books. */
export function runTallyImport(db: SqlDb, mastersXml: string, dayBookXml: string) {
  setupBooks(db);
  const books = new Books(db);
  const masters = importTallyXml(books, mastersXml);
  const vouchers = importTallyXml(books, dayBookXml);
  const asOf = '2026-10-31';
  return stable({
    masters: { ...masters, vouchers: undefined },
    vouchers: vouchers.vouchers,
    trialBalance: R.trialBalance(books, asOf),
    stock: R.stockSummary(books, asOf),
    gstr1: gstr1(books, '2026-10').json,
  });
}
