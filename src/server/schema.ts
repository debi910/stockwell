// The books' tables, upgrades for files made by older versions, and the starting chart of accounts.
// Runs on any driver (see sql/types.ts), so a company is set up the same way on a PC and on Cloudflare.
import type { SqlDb } from './sql/types';
import { parseDate } from '../core/dates';

/** dd-mm-yy or dd-mm-yyyy as typed into an early build; a two-digit year is 20yy. */
function parseExpiry(t: string): string | null {
  const m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(t.trim());
  if (!m) return null;
  const y = m[3].length === 2 ? `20${m[3]}` : m[3];
  return parseDate(`${m[1]}-${m[2]}-${y}`);
}
import { TOTALS_SQL } from './totals';
import { OFFLINE_KEY_TABLES } from './offlineKey';
import { DEFAULT_GROUPS, DEFAULT_LEDGERS, DEFAULT_UNITS } from '../core/groups';

export type DB = SqlDb;

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS company (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL DEFAULT 'My Company',
  address TEXT DEFAULT '',
  city TEXT DEFAULT '',
  pincode TEXT DEFAULT '',
  state_code TEXT NOT NULL DEFAULT '21',
  gstin TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  email TEXT DEFAULT '',
  upi_id TEXT DEFAULT '',
  bank_details TEXT DEFAULT '',
  books_from TEXT NOT NULL DEFAULT '2026-04-01',
  ewb_threshold INTEGER NOT NULL DEFAULT 5000000,
  udyam_no TEXT DEFAULT '',
  msme_interest_rate REAL DEFAULT 0,
  expiry_alert_days INTEGER NOT NULL DEFAULT 30,
  invoice_terms TEXT DEFAULT 'Goods once sold will not be taken back. Subject to local jurisdiction.',
  backup_dir TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS groups (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  parent_id INTEGER REFERENCES groups(id),
  nature TEXT NOT NULL CHECK (nature IN ('asset','liability','income','expense')),
  direct INTEGER NOT NULL DEFAULT 0,
  builtin INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS ledgers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  group_id INTEGER NOT NULL REFERENCES groups(id),
  opening INTEGER NOT NULL DEFAULT 0,
  gstin TEXT DEFAULT '',
  state_code TEXT DEFAULT '',
  address TEXT DEFAULT '',
  city TEXT DEFAULT '',
  pincode TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  credit_days INTEGER DEFAULT 0,
  beat TEXT DEFAULT '',
  salesman TEXT DEFAULT '',
  msme_supplier INTEGER NOT NULL DEFAULT 0,
  msme_buyer INTEGER NOT NULL DEFAULT 0,
  udyam_no TEXT DEFAULT '',
  tax_kind TEXT DEFAULT NULL,
  builtin INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS units (
  id INTEGER PRIMARY KEY,
  symbol TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  uqc TEXT NOT NULL DEFAULT 'OTH'
);

CREATE TABLE IF NOT EXISTS stock_groups (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
);

CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  stock_group_id INTEGER REFERENCES stock_groups(id),
  unit_id INTEGER NOT NULL REFERENCES units(id),
  hsn TEXT DEFAULT '',
  gst_rate REAL NOT NULL DEFAULT 0,
  mrp INTEGER DEFAULT 0,
  sale_rate INTEGER DEFAULT 0,
  purchase_rate INTEGER DEFAULT 0,
  track_batch INTEGER NOT NULL DEFAULT 0,
  reorder_level REAL DEFAULT 0,
  scheme_buy REAL DEFAULT 0,
  scheme_free REAL DEFAULT 0,
  opening_qty REAL NOT NULL DEFAULT 0,
  opening_value INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS batches (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES items(id),
  batch_no TEXT NOT NULL,
  mfg_date TEXT DEFAULT NULL,
  expiry_date TEXT DEFAULT NULL,
  mrp INTEGER DEFAULT 0,
  opening_qty REAL NOT NULL DEFAULT 0,
  UNIQUE (item_id, batch_no)
);

CREATE TABLE IF NOT EXISTS vouchers (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL,
  number TEXT NOT NULL,
  seq INTEGER NOT NULL,
  date TEXT NOT NULL,
  party_id INTEGER REFERENCES ledgers(id),
  account_id INTEGER REFERENCES ledgers(id),
  narration TEXT DEFAULT '',
  place_of_supply TEXT DEFAULT NULL,
  intra INTEGER NOT NULL DEFAULT 1,
  taxable INTEGER NOT NULL DEFAULT 0,
  cgst INTEGER NOT NULL DEFAULT 0,
  sgst INTEGER NOT NULL DEFAULT 0,
  igst INTEGER NOT NULL DEFAULT 0,
  round_off INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  ref_no TEXT DEFAULT '',
  ref_date TEXT DEFAULT NULL,
  vehicle_no TEXT DEFAULT '',
  distance_km INTEGER DEFAULT 0,
  transporter_name TEXT DEFAULT '',
  transporter_id TEXT DEFAULT '',
  ewb_no TEXT DEFAULT '',
  cancelled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS vouchers_date ON vouchers(date);
CREATE UNIQUE INDEX IF NOT EXISTS vouchers_number ON vouchers(type, number);

CREATE TABLE IF NOT EXISTS entries (
  id INTEGER PRIMARY KEY,
  voucher_id INTEGER NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
  ledger_id INTEGER NOT NULL REFERENCES ledgers(id),
  amount INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS entries_ledger ON entries(ledger_id);
CREATE INDEX IF NOT EXISTS entries_voucher ON entries(voucher_id);

CREATE TABLE IF NOT EXISTS inventory (
  id INTEGER PRIMARY KEY,
  voucher_id INTEGER NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL,
  item_id INTEGER NOT NULL REFERENCES items(id),
  batch_id INTEGER REFERENCES batches(id),
  qty REAL NOT NULL,
  free_qty REAL NOT NULL DEFAULT 0,
  rate INTEGER NOT NULL,
  discount_pct REAL NOT NULL DEFAULT 0,
  gst_rate REAL NOT NULL DEFAULT 0,
  taxable INTEGER NOT NULL,
  cgst INTEGER NOT NULL DEFAULT 0,
  sgst INTEGER NOT NULL DEFAULT 0,
  igst INTEGER NOT NULL DEFAULT 0,
  direction INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS bills (
  id INTEGER PRIMARY KEY,
  voucher_id INTEGER REFERENCES vouchers(id) ON DELETE CASCADE,
  ledger_id INTEGER NOT NULL REFERENCES ledgers(id),
  ref TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('new','agst','onacc')),
  amount INTEGER NOT NULL,
  date TEXT NOT NULL,
  due_date TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS bills_ledger ON bills(ledger_id, ref);

CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  entity TEXT NOT NULL,
  entity_id INTEGER,
  action TEXT NOT NULL,
  data TEXT,
  user_name TEXT
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  role TEXT NOT NULL CHECK (role IN ('owner','operator')),
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

/** Small upgrades for databases made by older versions. */
function migrate(db: DB) {
  const add = (table: string, column: string, def: string) => {
    const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
  };
  add('audit', 'user_name', 'TEXT');
  // taxable | nil | exempt | nongst: how a 0% line is reported in GSTR-1 Table 8 and GSTR-3B 3.1(c)/(e).
  add('items', 'taxability', "TEXT NOT NULL DEFAULT 'taxable'");
  // The party's GSTIN and state as they were on the bill, so old returns never change when a master is edited.
  add('vouchers', 'party_gstin', "TEXT NOT NULL DEFAULT ''");
  add('vouchers', 'party_state', "TEXT NOT NULL DEFAULT ''");
  add('company', 'allow_negative_stock', 'INTEGER NOT NULL DEFAULT 0');
  add('company', 'last_backup', "TEXT NOT NULL DEFAULT ''");
  add('vouchers', 'client_key', 'TEXT');
  // Early builds stored an opening batch expiry exactly as typed (e.g. 15-12-26); turn those into real dates.
  for (const b of db.prepare(`SELECT id, expiry_date FROM batches WHERE expiry_date IS NOT NULL AND expiry_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'`).all() as { id: number; expiry_date: string }[]) {
    db.prepare(`UPDATE batches SET expiry_date=? WHERE id=?`).run(parseExpiry(b.expiry_date), b.id);
  }
  // Group names exactly as TallyPrime spells them, so Tally imports and staff habits line up.
  db.prepare(`UPDATE groups SET name='Branch/Divisions' WHERE name='Branch / Divisions'`).run();
  db.prepare(`UPDATE groups SET name='Misc. Expenses (ASSET)' WHERE name='Misc. Expenses (Asset)'`).run();
  // ---- v0.2: the rest of TallyPrime's features ----
  add('vouchers', 'mode', "TEXT NOT NULL DEFAULT 'item'"); // item | accounting (Ctrl+H "as voucher")
  add('vouchers', 'optional', 'INTEGER NOT NULL DEFAULT 0'); // Ctrl+L: kept out of the books until made regular
  add('vouchers', 'pdc', 'INTEGER NOT NULL DEFAULT 0'); // Ctrl+T post-dated
  add('vouchers', 'cheque_no', "TEXT NOT NULL DEFAULT ''");
  add('vouchers', 'cheque_date', 'TEXT DEFAULT NULL');
  add('vouchers', 'bank_name', "TEXT NOT NULL DEFAULT ''");
  add('vouchers', 'bank_date', 'TEXT DEFAULT NULL'); // bank reconciliation
  add('vouchers', 'against_id', 'INTEGER DEFAULT NULL'); // order or delivery/receipt note this voucher follows
  add('vouchers', 'bounce_of', 'INTEGER DEFAULT NULL'); // a cheque-bounce journal points at its receipt
  add('vouchers', 'bounced_by', 'INTEGER DEFAULT NULL');
  add('vouchers', 'charges', 'INTEGER NOT NULL DEFAULT 0'); // freight, discount and other bill lines, net
  add('inventory', 'godown_id', 'INTEGER DEFAULT NULL'); // NULL = Main Location
  add('inventory', 'alt_qty', 'REAL DEFAULT NULL'); // quantity as typed in the alternate unit
  add('inventory', 'base_taxable', 'INTEGER DEFAULT NULL'); // before freight/discount spread over the lines
  // What the bill said at the time: a later change to the item master or batch must not rewrite filed returns or reprints.
  add('inventory', 'mrp', 'INTEGER DEFAULT NULL');
  add('inventory', 'hsn', 'TEXT DEFAULT NULL');
  add('inventory', 'uqc', 'TEXT DEFAULT NULL');
  add('items', 'alt_unit_id', 'INTEGER DEFAULT NULL');
  add('items', 'alt_conv', 'REAL NOT NULL DEFAULT 0'); // base units in one alternate unit, e.g. 24 Pcs in a Case
  add('ledgers', 'credit_limit', 'INTEGER NOT NULL DEFAULT 0');
  add('ledgers', 'block_overdue', 'INTEGER NOT NULL DEFAULT 0');
  add('ledgers', 'price_level', "TEXT NOT NULL DEFAULT ''");
  add('ledgers', 'assessable', 'INTEGER NOT NULL DEFAULT 0'); // freight etc.: include in the GST taxable value
  add('ledgers', 'tds_section', "TEXT NOT NULL DEFAULT ''");
  add('ledgers', 'tds_rate', 'REAL NOT NULL DEFAULT 0');
  add('company', 'gst_filing', "TEXT NOT NULL DEFAULT 'monthly'"); // monthly | quarterly (QRMP)
  add('company', 'price_levels', "TEXT NOT NULL DEFAULT ''"); // comma separated, e.g. Wholesale, Retail
  db.exec(`
    CREATE TABLE IF NOT EXISTS godowns (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE);
    INSERT OR IGNORE INTO godowns (id, name) VALUES (1, 'Main Location');
    CREATE TABLE IF NOT EXISTS tax_lines (
      id INTEGER PRIMARY KEY, voucher_id INTEGER NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE, line_no INTEGER NOT NULL,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id), hsn TEXT NOT NULL DEFAULT '', gst_rate REAL NOT NULL DEFAULT 0,
      taxable INTEGER NOT NULL, cgst INTEGER NOT NULL DEFAULT 0, sgst INTEGER NOT NULL DEFAULT 0, igst INTEGER NOT NULL DEFAULT 0,
      taxability TEXT NOT NULL DEFAULT 'taxable', base INTEGER);
    CREATE INDEX IF NOT EXISTS tax_lines_voucher ON tax_lines(voucher_id);
    CREATE TABLE IF NOT EXISTS voucher_charges (
      id INTEGER PRIMARY KEY, voucher_id INTEGER NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE, line_no INTEGER NOT NULL,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id), amount INTEGER NOT NULL, assessable INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS voucher_charges_voucher ON voucher_charges(voucher_id);
    CREATE TABLE IF NOT EXISTS item_gst_rates (
      id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE, from_date TEXT NOT NULL, gst_rate REAL NOT NULL,
      UNIQUE (item_id, from_date));
    CREATE TABLE IF NOT EXISTS price_list (
      item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE, level TEXT NOT NULL COLLATE NOCASE, rate INTEGER NOT NULL,
      PRIMARY KEY (item_id, level));
    CREATE INDEX IF NOT EXISTS vouchers_against ON vouchers(against_id);
    -- Payment reminders sent from Stockwell (the WhatsApp button), so "when was this party last reminded?" has an answer.
    CREATE TABLE IF NOT EXISTS reminders (
      id INTEGER PRIMARY KEY, ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE, at TEXT NOT NULL,
      user_name TEXT, due INTEGER NOT NULL DEFAULT 0, how TEXT NOT NULL DEFAULT 'whatsapp');
    CREATE INDEX IF NOT EXISTS reminders_ledger ON reminders(ledger_id, at);
    DROP VIEW IF EXISTS gst_lines;
    CREATE VIEW gst_lines AS
      SELECT iv.voucher_id, iv.line_no, iv.item_id, COALESCE(iv.hsn, i.hsn) AS hsn, i.name AS item_name, COALESCE(iv.uqc, u.uqc) AS uqc, iv.qty, iv.free_qty, iv.gst_rate,
        iv.taxable, iv.cgst, iv.sgst, iv.igst, i.taxability
      FROM inventory iv JOIN items i ON i.id=iv.item_id JOIN units u ON u.id=i.unit_id
      UNION ALL
      SELECT t.voucher_id, 1000 + t.line_no, NULL, t.hsn, l.name, 'NA', 0, 0, t.gst_rate, t.taxable, t.cgst, t.sgst, t.igst, t.taxability
      FROM tax_lines t JOIN ledgers l ON l.id=t.ledger_id WHERE t.taxability<>'outside';
  `);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS vouchers_client_key ON vouchers(client_key) WHERE client_key IS NOT NULL`);
  // ---- v0.3: what the accounts staff asked for ----
  add('items', 'opening_date', 'TEXT DEFAULT NULL'); // opening stock counts from this date; NULL = the books start date
  add('ledgers', 'created_on', "TEXT NOT NULL DEFAULT ''");
  add('vouchers', 'salesman', "TEXT NOT NULL DEFAULT ''"); // who made the sale or collected the money
  add('company', 'cloud_backup_dir', "TEXT NOT NULL DEFAULT ''"); // e.g. the Google Drive folder on this PC
  add('company', 'backup_every_hours', 'INTEGER NOT NULL DEFAULT 4'); // 0 = once a day
  add('company', 'last_cloud_backup', "TEXT NOT NULL DEFAULT ''");
  add('company', 'backup_error', "TEXT NOT NULL DEFAULT ''");
  // ---- v0.5: the cloud ----
  add('company', 'bill_paper', "TEXT NOT NULL DEFAULT 'a4'"); // a4, 80mm or 58mm (thermal roll)
  // Books locked up to this date (GST returns filed): no voucher on or before it is made, changed or removed.
  add('company', 'lock_upto', "TEXT NOT NULL DEFAULT ''");
  // Two-step login: the phone app's secret (empty = off), one waiting to be confirmed, the last code's time step
  // (so a code works once), and the one-use recovery codes (hashes, as JSON).
  add('users', 'totp_secret', "TEXT NOT NULL DEFAULT ''");
  add('users', 'totp_pending', "TEXT NOT NULL DEFAULT ''");
  add('users', 'totp_step', 'INTEGER NOT NULL DEFAULT 0');
  add('users', 'recovery', "TEXT NOT NULL DEFAULT '[]'");
  // A Manager: sees and manages everything except Owners' logins. Kept as role 'operator' + manager=1, so the
  // role column's old CHECK stays valid and an older Stockwell reading these books treats a Manager as limited.
  add('users', 'manager', 'INTEGER NOT NULL DEFAULT 0');
  // When each login last logged in (UTC, ISO), for the Users screen and the support console's list of who logged in.
  add('users', 'last_login_at', "TEXT NOT NULL DEFAULT ''");
  // The login's own email, for a code when the password is forgotten (cloud, with the firm's Gmail connected).
  add('users', 'email', "TEXT NOT NULL DEFAULT ''");
  // ---- v0.4: brought in from TallyPrime ----
  add('vouchers', 'tally_id', 'TEXT DEFAULT NULL'); // the voucher's GUID in Tally, so importing again skips it
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS vouchers_tally_id ON vouchers(tally_id) WHERE tally_id IS NOT NULL`);
  add('vouchers', 'tally_alter', 'INTEGER DEFAULT NULL'); // Tally's ALTERID when it came in; a higher one means it was altered there
  db.exec(`
    CREATE TABLE IF NOT EXISTS salesmen (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, phone TEXT NOT NULL DEFAULT '', area TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1);
    INSERT OR IGNORE INTO salesmen (name) SELECT DISTINCT TRIM(salesman) FROM ledgers WHERE TRIM(COALESCE(salesman,''))<>'';
    CREATE INDEX IF NOT EXISTS vouchers_salesman ON vouchers(salesman) WHERE salesman<>'';
    -- v0.5: a bill's own lines are read by voucher; without these each lookup read every line of the year.
    CREATE INDEX IF NOT EXISTS inventory_voucher ON inventory(voucher_id);
    CREATE INDEX IF NOT EXISTS inventory_batch ON inventory(batch_id) WHERE batch_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS bills_voucher ON bills(voucher_id);
    CREATE INDEX IF NOT EXISTS vouchers_party ON vouchers(party_id, type);
    -- v0.5: logins kept in the books (hash of the token only), so they survive a restart.
    CREATE TABLE IF NOT EXISTS sessions (
      key TEXT PRIMARY KEY, uid INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('login','ticket')), last_seen INTEGER NOT NULL, expires INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS sessions_uid ON sessions(uid);
    CREATE TABLE IF NOT EXISTS login_failures (key TEXT PRIMARY KEY, count INTEGER NOT NULL, until INTEGER NOT NULL, at INTEGER NOT NULL);
    -- v0.5: a link a customer can open to see a bill (cloud), kept as a hash, for a limited time.
    CREATE TABLE IF NOT EXISTS bill_links (
      key TEXT PRIMARY KEY, voucher_id INTEGER NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS bill_links_voucher ON bill_links(voucher_id);
    -- v0.5: the cloud's backups of these books: when, where to, and whether each copy was checked.
    -- v0.5: requests to this company in the cloud, per day (the usage meter).
    CREATE TABLE IF NOT EXISTS usage (day TEXT PRIMARY KEY, requests INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS backup_runs (
      id INTEGER PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, ok INTEGER NOT NULL, bytes INTEGER NOT NULL DEFAULT 0, detail TEXT NOT NULL DEFAULT '[]');
  `);
  // v0.5 (cloud, free plan): each stock line carries its voucher's date, so one item's stock from a date on is read
  // without reading its whole history. Kept in step by the database (see the triggers below).
  add('inventory', 'date', 'TEXT DEFAULT NULL');
  db.exec(`
    UPDATE inventory SET date=(SELECT v.date FROM vouchers v WHERE v.id=inventory.voucher_id) WHERE date IS NULL;
    CREATE INDEX IF NOT EXISTS inventory_item_date ON inventory(item_id, date);
    DROP INDEX IF EXISTS inventory_item;
    DROP TRIGGER IF EXISTS inventory_date_fill;
    CREATE TRIGGER inventory_date_fill AFTER INSERT ON inventory WHEN NEW.date IS NULL OR NEW.date IS NOT (SELECT date FROM vouchers WHERE id=NEW.voucher_id) BEGIN
      UPDATE inventory SET date=(SELECT date FROM vouchers WHERE id=NEW.voucher_id) WHERE id=NEW.id;
    END;
    DROP TRIGGER IF EXISTS inventory_date_follow;
    CREATE TRIGGER inventory_date_follow AFTER UPDATE OF date ON vouchers WHEN NEW.date IS NOT OLD.date BEGIN
      UPDATE inventory SET date=NEW.date WHERE voucher_id=NEW.id;
    END;
    -- A number typed by hand is checked against the series in any case.
    CREATE INDEX IF NOT EXISTS vouchers_number_nocase ON vouchers(type, number COLLATE NOCASE);
  `);
  // ---- Email alerts (v0.6): payment reminders to retailers and the firm's morning summary, from the firm's own Gmail ----
  add('ledgers', 'email', "TEXT NOT NULL DEFAULT ''");
  add('company', 'email_reminders', 'INTEGER NOT NULL DEFAULT 0'); // retailers get their statement by email (off until switched on)
  add('company', 'email_remind_every', 'INTEGER NOT NULL DEFAULT 7'); // days between two reminders to the same party
  add('company', 'email_due_soon', 'INTEGER NOT NULL DEFAULT 3'); // also a note this many days before a bill falls due (0 = no)
  add('company', 'email_min_due', 'INTEGER NOT NULL DEFAULT 10000'); // paise: smaller dues are not chased
  add('company', 'email_summary', 'INTEGER NOT NULL DEFAULT 1'); // the morning summary for the firm
  add('company', 'email_summary_to', "TEXT NOT NULL DEFAULT ''"); // blank = the firm's Gmail itself
  add('company', 'email_error', "TEXT NOT NULL DEFAULT ''"); // the last problem with the mail account, kept by Stockwell
  db.exec(`
    CREATE TABLE IF NOT EXISTS email_log (
      id INTEGER PRIMARY KEY, at TEXT NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL, ledger_id INTEGER,
      to_addr TEXT NOT NULL DEFAULT '', subject TEXT NOT NULL DEFAULT '', ok INTEGER NOT NULL, error TEXT NOT NULL DEFAULT '', user_name TEXT);
    CREATE INDEX IF NOT EXISTS email_log_day ON email_log(day);
  `);
  db.exec(TOTALS_SQL);
  db.exec(`UPDATE vouchers SET party_gstin=COALESCE((SELECT gstin FROM ledgers WHERE id=vouchers.party_id),''),
    party_state=COALESCE(place_of_supply,'') WHERE party_gstin='' AND party_state='' AND party_id IS NOT NULL`);
}

function seed(db: DB) {
  const done = db.prepare(`SELECT value FROM meta WHERE key='seeded'`).get();
  if (done) return;
  const tx = db.transaction(() => {
    db.prepare(`INSERT OR IGNORE INTO company (id) VALUES (1)`).run();
    const insGroup = db.prepare(`INSERT INTO groups (name, parent_id, nature, direct, builtin) VALUES (?, ?, ?, ?, 1)`);
    const idOf = (name: string) => (db.prepare(`SELECT id FROM groups WHERE name=?`).get(name) as { id: number }).id;
    for (const g of DEFAULT_GROUPS) {
      insGroup.run(g.name, g.parent ? idOf(g.parent) : null, g.nature, g.direct ? 1 : 0);
    }
    const insLedger = db.prepare(`INSERT INTO ledgers (name, group_id, tax_kind, builtin) VALUES (?, ?, ?, 1)`);
    for (const l of DEFAULT_LEDGERS) insLedger.run(l.name, idOf(l.group), l.taxKind ?? null);
    const insUnit = db.prepare(`INSERT INTO units (symbol, name, uqc) VALUES (?, ?, ?)`);
    for (const u of DEFAULT_UNITS) insUnit.run(u.symbol, u.name, u.uqc);
    db.prepare(`INSERT INTO meta (key, value) VALUES ('seeded', '1'), ('schema_version', '1')`).run();
  });
  tx();
}

/** Makes a new company's tables, brings an older company up to date, and seeds the chart of accounts. */
export function setupBooks(db: DB) {
  // Already set up by this very build: nothing to do (a Cloudflare company object starts often, and each run of the
  // upgrades below would read whole tables).
  const stamp = SETUP_STAMP();
  try {
    if ((db.prepare(`SELECT value FROM meta WHERE key='setup_stamp'`).get() as { value: string } | undefined)?.value === stamp) return;
  } catch { /* a new company: no meta table yet */ }
  db.exec(SCHEMA);
  db.exec(OFFLINE_KEY_TABLES);
  migrate(db);
  seed(db);
  // A ledger made before dates were kept (or one Stockwell made itself) is dated by its entry in the edit log,
  // else the books start date. Runs after seeding, so a new company's own ledgers get a date too.
  db.exec(`UPDATE ledgers SET created_on=COALESCE(
      (SELECT date(MIN(a.at), '+330 minutes') FROM audit a WHERE a.entity='ledger' AND a.entity_id=ledgers.id AND a.action='create'),
      (SELECT books_from FROM company WHERE id=1), '2026-04-01') WHERE created_on=''`);
  db.prepare(`INSERT INTO meta (key, value) VALUES ('setup_stamp', ?) ON CONFLICT (key) DO UPDATE SET value=excluded.value`).run(stamp);
}

/** A fingerprint of the set-up code itself: any change to the tables or upgrades runs the set-up again once. */
let stampCache = '';
function SETUP_STAMP() {
  if (stampCache) return stampCache;
  const text = SCHEMA + OFFLINE_KEY_TABLES + TOTALS_SQL + migrate.toString() + seed.toString() + setupBooks.toString();
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return (stampCache = `${h.toString(16)}-${text.length}`);
}
