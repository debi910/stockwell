import { AsyncLocalStorage } from 'node:async_hooks';
import type { DB } from './db';
import { GST_RATES, STATES, computeBill, isIntraState, isValidGstin, schemeFreeQty, stateFromGstin } from '../core/gst';
import { addDays, daysBetween, financialYear, parseDate, shortDate, todayISO } from '../core/dates';
import { lastSeq, monthOf, openBills, stockBefore } from './totals';
import { formatINR } from '../core/money';
import { parseAddresses } from './mail/mime';
import type { Nature } from '../core/groups';

/** Who is making the current request, so the edit log can name them. */
export const currentUser = new AsyncLocalStorage<{ id: number; name: string; role: 'owner' | 'manager' | 'operator' } | null>();

export class BooksError extends Error {
  status = 400;
  /** 'credit': the party is over its credit limit or has overdue bills; an owner may save anyway. */
  code?: string;
}
const fail = (msg: string): never => {
  throw new BooksError(msg);
};
/** A date as YYYY-MM-DD that really exists, or null when empty; anything else is refused. */
export const isoDate = (v: unknown, what: string): string | null => {
  if (v === undefined || v === null || v === '') return null;
  const t = String(v);
  const d = new Date(`${t}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== t) fail(`${what} is not a valid date.`);
  return t;
};

export type VoucherType =
  | 'sales' | 'purchase' | 'credit_note' | 'debit_note'
  | 'receipt' | 'payment' | 'contra' | 'journal'
  | 'sales_order' | 'purchase_order' | 'rejection_in' | 'rejection_out' | 'stock_journal' | 'physical_stock'
  | 'delivery_note' | 'receipt_note' | 'memorandum' | 'reversing_journal';

/** TallyPrime's voucher types and their keys (help.tallysolutions.com/keyboard-shortcuts-tally-prime).
 *  inventory: party + item lines. stock: item lines only. books: posts to ledgers. move: stock direction. */
export const VOUCHER_TYPES: Record<VoucherType, { label: string; prefix: string; inventory: boolean; stock?: boolean; books: boolean; move: -1 | 0 | 1; memo?: boolean }> = {
  sales: { label: 'Sales', prefix: 'S', inventory: true, books: true, move: -1 },
  purchase: { label: 'Purchase', prefix: 'P', inventory: true, books: true, move: 1 },
  credit_note: { label: 'Credit Note', prefix: 'CN', inventory: true, books: true, move: 1 },
  debit_note: { label: 'Debit Note', prefix: 'DN', inventory: true, books: true, move: -1 },
  receipt: { label: 'Receipt', prefix: 'R', inventory: false, books: true, move: 0 },
  payment: { label: 'Payment', prefix: 'PY', inventory: false, books: true, move: 0 },
  contra: { label: 'Contra', prefix: 'C', inventory: false, books: true, move: 0 },
  journal: { label: 'Journal', prefix: 'J', inventory: false, books: true, move: 0 },
  // Orders: a record of what was ordered; no stock or ledger effect until the bill is made.
  sales_order: { label: 'Sales Order', prefix: 'SO', inventory: true, books: false, move: 0 },
  purchase_order: { label: 'Purchase Order', prefix: 'PO', inventory: true, books: false, move: 0 },
  // Rejections: goods coming back or going back with no money effect yet (a credit or debit note settles it later).
  rejection_in: { label: 'Rejection In', prefix: 'RI', inventory: true, books: false, move: 1 },
  rejection_out: { label: 'Rejection Out', prefix: 'RO', inventory: true, books: false, move: -1 },
  // Stock only: moving, writing off (damage, expiry) or counting stock.
  stock_journal: { label: 'Stock Journal', prefix: 'SJ', inventory: false, stock: true, books: false, move: 0 },
  physical_stock: { label: 'Physical Stock', prefix: 'PS', inventory: false, stock: true, books: false, move: 0 },
  // Goods sent or received before the bill: stock moves now, the Sales/Purchase made against it later posts the money.
  delivery_note: { label: 'Delivery Note', prefix: 'DL', inventory: true, books: false, move: -1 },
  receipt_note: { label: 'Receipt Note', prefix: 'GRN', inventory: true, books: false, move: 1 },
  // Never in the books: a note for later (Memorandum) or an adjustment for "what if" reports (Reversing Journal).
  memorandum: { label: 'Memorandum', prefix: 'M', inventory: false, books: false, move: 0, memo: true },
  reversing_journal: { label: 'Reversing Journal', prefix: 'RJ', inventory: false, books: false, move: 0, memo: true },
};

/** Which earlier voucher a voucher can be made against (Tally's order and note tracking). */
const FOLLOWS: Partial<Record<VoucherType, VoucherType[]>> = {
  sales: ['sales_order', 'delivery_note'], purchase: ['purchase_order', 'receipt_note'],
  delivery_note: ['sales_order'], receipt_note: ['purchase_order'],
  credit_note: ['rejection_in'], debit_note: ['rejection_out'],
};
/** Ledger-style vouchers with Dr and Cr lines. */
const JOURNAL_LIKE = ['journal', 'memorandum', 'reversing_journal'];

export interface Company {
  name: string; address: string; city: string; pincode: string; state_code: string; gstin: string;
  phone: string; email: string; upi_id: string; bank_details: string; books_from: string;
  ewb_threshold: number; udyam_no: string; msme_interest_rate: number; expiry_alert_days: number;
  invoice_terms: string; backup_dir: string; allow_negative_stock: number; last_backup: string;
  gst_filing: string; price_levels: string;
  cloud_backup_dir: string; backup_every_hours: number; last_cloud_backup: string; backup_error: string;
  bill_paper: 'a4' | 'a5' | '80mm' | '58mm';
  /** Books locked up to this date ('' = not locked), e.g. once that month's GST returns are filed. */
  lock_upto: string;
  email_reminders: number; email_remind_every: number; email_due_soon: number; email_min_due: number;
  email_summary: number; email_summary_to: string; email_error: string;
}

export interface Group { id: number; name: string; parent_id: number | null; nature: Nature; direct: number; builtin: number }

export interface Ledger {
  id: number; name: string; group_id: number; opening: number; gstin: string; state_code: string;
  address: string; city: string; pincode: string; phone: string; email: string; credit_days: number; beat: string; salesman: string; created_on: string;
  msme_supplier: number; msme_buyer: number; udyam_no: string; tax_kind: string | null; builtin: number;
  credit_limit: number; block_overdue: number; price_level: string; assessable: number; tds_section: string; tds_rate: number;
}

export interface Item {
  id: number; name: string; stock_group_id: number | null; unit_id: number; hsn: string; gst_rate: number;
  mrp: number; sale_rate: number; purchase_rate: number; track_batch: number; reorder_level: number;
  scheme_buy: number; scheme_free: number; opening_qty: number; opening_value: number; opening_date: string | null;
  taxability: 'taxable' | 'nil' | 'exempt' | 'nongst';
  alt_unit_id: number | null; alt_conv: number;
}

/** A number from the request, or a clear error (text, NaN and Infinity are refused). */
const num = (v: unknown, what: string): number => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) fail(`The ${what} must be a number.`);
  return n as number;
};

const HSN_RE = /^\d{4}(\d{2}){0,2}$/;
const TAXABILITY = ['taxable', 'nil', 'exempt', 'nongst'];

export interface InventoryLineInput {
  itemId: number;
  batchId?: number | null;
  /** For purchases: create the batch if it does not exist yet. */
  batchNo?: string;
  mfgDate?: string | null;
  expiryDate?: string | null;
  qty: number;
  freeQty?: number;
  rate: number; // paise
  discountPct?: number;
  gstRate?: number;
  /** 'alt': qty and rate are in the item's alternate unit (e.g. Case), converted to the base unit. */
  unit?: 'alt' | 'base';
  godownId?: number | null;
  /** MRP printed on the pack, kept on the batch (purchases). */
  mrp?: number;
}

export interface TaxLineInput { ledgerId: number; amount: number; gstRate?: number; hsn?: string; taxability?: string }
export interface ChargeLineInput { ledgerId: number; amount: number }

/** A number of a voucher type's regular series (S/2026-27/106): its financial year and place, or null. */
export function regularNumber(type: VoucherType, number: string): { fy: string; n: number } | null {
  const vt = VOUCHER_TYPES[type];
  if (!vt || !Object.prototype.hasOwnProperty.call(VOUCHER_TYPES, type) || vt.memo) return null;
  const m = /^([A-Z]+)\/(\d{4}-\d{2})\/([1-9]\d{0,8})$/.exec(String(number ?? ''));
  return m && m[1] === vt.prefix ? { fy: m[2], n: Number(m[3]) } : null;
}

export interface BillAllocation { ref: string; amount: number; kind?: 'agst' | 'onacc' | 'new' }

export interface VoucherInput {
  type: VoucherType;
  date: string;
  number?: string;
  /** Set by the screen once per voucher; a repeated save with the same key returns the first voucher. */
  clientKey?: string;
  narration?: string;
  /** Who made the sale or collected the money. Left out: the party's own salesman (or, on an alteration, as before). */
  salesman?: string;
  // item invoices
  partyId?: number;
  accountId?: number; // sales/purchase ledger for invoices; cash/bank ledger for receipt/payment/contra
  lines?: InventoryLineInput[];
  refNo?: string;
  refDate?: string | null;
  vehicleNo?: string;
  distanceKm?: number;
  transporterName?: string;
  transporterId?: string;
  ewbNo?: string;
  /** Credit/debit note: which bill it reduces. */
  againstRef?: string;
  /** item (default) or accounting: Tally's "as voucher" mode (Ctrl+H), with ledger lines instead of items. */
  mode?: 'item' | 'accounting';
  taxLines?: TaxLineInput[];
  /** Extra ledgers on a bill: freight, packing, discount (negative), TCS. */
  charges?: ChargeLineInput[];
  /** Rounding as on the supplier's bill (paise), instead of rounding to the rupee. */
  roundOff?: number | null;
  /** The order, delivery/receipt note or rejection this voucher follows. */
  againstId?: number | null;
  /** Ctrl+L: saved but kept out of the books until made regular. */
  optional?: boolean;
  /** Ctrl+T: a post-dated cheque. */
  pdc?: boolean;
  chequeNo?: string;
  chequeDate?: string | null;
  bankName?: string;
  /** Save even though the party is over its credit limit (owners only). */
  overrideCredit?: boolean;
  // accounting vouchers
  /** Receipt/payment/contra: the other side; journal: all lines (+Dr, -Cr). */
  entries?: { ledgerId: number; amount: number; bills?: BillAllocation[] }[];
}

const DEBTOR_GROUPS = ['Sundry Debtors', 'Sundry Creditors'];
/** Cyrillic and Greek letters that look like Latin ones ("Mаa" with a Cyrillic а): folded to compare names. */
const LOOK_ALIKE: Record<string, string> = Object.fromEntries([
  ['а', 'a'], ['е', 'e'], ['о', 'o'], ['р', 'p'], ['с', 'c'], ['у', 'y'], ['х', 'x'], ['і', 'i'], ['ј', 'j'], ['ѕ', 's'], ['ԁ', 'd'], ['ӏ', 'l'],
  ['А', 'A'], ['В', 'B'], ['Е', 'E'], ['К', 'K'], ['М', 'M'], ['Н', 'H'], ['О', 'O'], ['Р', 'P'], ['С', 'C'], ['Т', 'T'], ['Х', 'X'], ['І', 'I'], ['Ѕ', 'S'],
  ['α', 'a'], ['ο', 'o'], ['ρ', 'p'], ['ν', 'v'], ['Α', 'A'], ['Β', 'B'], ['Ε', 'E'], ['Ζ', 'Z'], ['Η', 'H'], ['Ι', 'I'], ['Κ', 'K'], ['Μ', 'M'], ['Ν', 'N'], ['Ο', 'O'], ['Ρ', 'P'], ['Τ', 'T'], ['Χ', 'X'], ['Υ', 'Y'],
]);
const LOOK_ALIKE_RE = /[\u0370-\u03ff\u0400-\u04ff]/;
const foldLookAlike = (n: string) => n.replace(/[\u0370-\u03ff\u0400-\u04ff]/g, (c) => LOOK_ALIKE[c] ?? c).toLowerCase();

/** GST rates that exist: the usual slabs and the few special ones (0.1% merchant exports, 1%, 1.5%, 7.5%). */
const VALID_GST = new Set([...GST_RATES, 0.1, 1, 1.5, 7.5]);
const gstRateOk = (r: number) => VALID_GST.has(r);
const GST_RATE_MSG = `A GST rate must be one of ${[...VALID_GST].sort((a, b) => a - b).join(', ')}%.`;
/** Who can be the party on a bill (as in Tally): customers, suppliers, cash and bank. */
const PARTY_GROUPS = ['Sundry Debtors', 'Sundry Creditors', 'Cash-in-Hand', 'Bank Accounts', 'Bank OD A/c', 'Branch / Divisions'];

/**
 * A master's name as kept: Unicode in its usual form, no control or invisible characters, single spaces. So
 * "Maa  Tarini", "Maa\u00a0Tarini" and "Maa Tarini\u200b" are all the one "Maa Tarini", and cannot be made as twins.
 * (The joiners that Odia and Hindi need inside a word, U+200C and U+200D, are kept.)
 */
export function cleanName(s: string): string {
  return s.normalize('NFKC').replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u200b\u200e\u200f\u2060\ufeff\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
}
const LEDGER_COLS = ['name', 'group_id', 'opening', 'gstin', 'state_code', 'address', 'city', 'pincode', 'phone', 'email',
  'credit_days', 'beat', 'salesman', 'msme_supplier', 'msme_buyer', 'udyam_no',
  'credit_limit', 'block_overdue', 'price_level', 'assessable', 'tds_section', 'tds_rate', 'tax_kind', 'created_on'] as const;
const NUMERIC_LEDGER_COLS: string[] = ['opening', 'credit_days', 'msme_supplier', 'msme_buyer', 'credit_limit', 'block_overdue', 'assessable', 'tds_rate'];
const ITEM_COLS = ['name', 'stock_group_id', 'unit_id', 'hsn', 'gst_rate', 'mrp', 'sale_rate', 'purchase_rate', 'track_batch',
  'reorder_level', 'scheme_buy', 'scheme_free', 'opening_qty', 'opening_value', 'taxability', 'alt_unit_id', 'alt_conv', 'opening_date'] as const;

export class Books {
  constructor(public db: DB) {}

  // ---------- company ----------
  company(): Company {
    return this.db.prepare(`SELECT * FROM company WHERE id=1`).get() as Company;
  }

  updateCompany(patch: Partial<Company>) {
    // When the last backups ran is kept by Stockwell itself, never typed in.
    const allowed = Object.keys(this.company()).filter((k) => !['id', 'last_backup', 'last_cloud_backup', 'backup_error', 'email_error'].includes(k));
    const keys = Object.keys(patch).filter((k) => allowed.includes(k));
    // Kept as the 15 capital letters, however it was typed or pasted (" 21aakfm 1234c1z0 "): it goes on every bill.
    if (typeof patch.gstin === 'string') patch.gstin = patch.gstin.replace(/\s+/g, '').toUpperCase();
    if (patch.gstin && !isValidGstin(patch.gstin)) fail('The company GSTIN is not valid. Check the 15 characters.');
    if (patch.name !== undefined) {
      if (typeof patch.name !== 'string' || !patch.name.trim()) fail('The company name cannot be empty.');
      patch.name = patch.name.trim();
    }
    if (patch.pincode !== undefined && patch.pincode !== null && String(patch.pincode).trim() !== '' && !/^[1-9]\d{5}$/.test(String(patch.pincode).trim())) fail('The PIN code is 6 digits.');
    if (patch.email !== undefined && patch.email !== null && String(patch.email).trim() !== '' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(patch.email).trim())) fail('The e-mail address does not look right.');
    if (patch.phone !== undefined && patch.phone !== null && String(patch.phone).trim() !== '' && !/^[0-9+\-() ,/]{6,40}$/.test(String(patch.phone).trim())) fail('The phone number may have only digits, spaces and + - ( ) , /');
    // The books start date may be typed like every other date (1-4-26).
    if (typeof patch.books_from === 'string' && !/^\d{4}-\d{2}-\d{2}$/.test(patch.books_from)) patch.books_from = parseDate(patch.books_from) ?? patch.books_from;
    if (patch.gstin) patch.state_code = stateFromGstin(patch.gstin) ?? patch.state_code;
    if (!keys.length) return this.company();
    const before = this.company();
    if (patch.books_from !== undefined && patch.books_from !== before.books_from) {
      if (!isoDate(patch.books_from, 'The books start date')) fail('Enter the books start date as YYYY-MM-DD.');
      const earlier = this.db.prepare(`SELECT number, date FROM vouchers WHERE date<? LIMIT 1`).get(patch.books_from) as { number: string; date: string } | undefined;
      if (earlier) fail(`Voucher ${earlier.number} is dated ${shortDate(earlier.date)}, before ${shortDate(patch.books_from)}. The books start date cannot move past existing vouchers.`);
    }
    for (const k of ['ewb_threshold', 'expiry_alert_days'] as const) {
      if (patch[k] !== undefined && !(Number(patch[k]) >= 0)) fail('Amounts and days in settings cannot be negative.');
    }
    if (patch.lock_upto !== undefined) {
      const t = String(patch.lock_upto ?? '').trim();
      patch.lock_upto = t ? (/^\d{4}-\d{2}-\d{2}$/.test(t) ? t : parseDate(t) ?? '') : '';
      if (t && !isoDate(patch.lock_upto, 'The lock date')) fail('Enter the date the books are locked up to, like 30-11-26, or leave it blank.');
      if (patch.lock_upto && patch.lock_upto > todayISO()) fail('The books cannot be locked beyond today.');
    }
    if (patch.gst_filing !== undefined && !['monthly', 'quarterly'].includes(String(patch.gst_filing))) fail('GST filing must be monthly or quarterly.');
    if (patch.price_levels !== undefined) {
      const seen = new Set<string>();
      patch.price_levels = String(patch.price_levels ?? '').split(',').map((x) => x.trim()).filter((x) => x && !seen.has(x.toLowerCase()) && !!seen.add(x.toLowerCase())).slice(0, 10).join(', ');
    }
    if (patch.backup_every_hours !== undefined && ![0, 1, 2, 4, 8, 12].includes(Number(patch.backup_every_hours))) fail('Back up every 1, 2, 4, 8 or 12 hours, or 0 for once a day.');
    if (patch.bill_paper !== undefined && !['a4', 'a5', '80mm', '58mm'].includes(String(patch.bill_paper))) fail('Bill paper must be A4, A5, 80 mm or 58 mm.');
    for (const k of ['backup_dir', 'cloud_backup_dir'] as const) {
      if (patch[k] !== undefined && typeof patch[k] !== 'string') fail('A backup folder must be a folder path.');
      if (patch[k]) patch[k] = String(patch[k]).trim();
      // A folder name alone would land inside Stockwell's own program folder.
      if (patch[k] && !/^([A-Za-z]:[\\/]|\\\\|\/)/.test(String(patch[k]))) fail('Give the full path of the backup folder, like D:\\Stockwell Backups.');
    }
    const dirs = { backup: patch.backup_dir ?? before.backup_dir, cloud: patch.cloud_backup_dir ?? before.cloud_backup_dir };
    const same = (a: unknown, b: unknown) => !!a && !!b && String(a).replace(/[\\/]+$/, '').toLowerCase() === String(b).replace(/[\\/]+$/, '').toLowerCase();
    if ((patch.backup_dir !== undefined || patch.cloud_backup_dir !== undefined) && same(dirs.backup, dirs.cloud)) fail('The cloud backup folder must be a different folder from the backup folder.');
    if (patch.allow_negative_stock !== undefined) patch.allow_negative_stock = patch.allow_negative_stock ? 1 : 0;
    for (const k of ['email_reminders', 'email_summary'] as const) if (patch[k] !== undefined) patch[k] = patch[k] ? 1 : 0;
    if (patch.email_remind_every !== undefined && !(Number.isInteger(Number(patch.email_remind_every)) && Number(patch.email_remind_every) >= 1 && Number(patch.email_remind_every) <= 60)) fail('Remind a party every 1 to 60 days.');
    if (patch.email_due_soon !== undefined && !(Number.isInteger(Number(patch.email_due_soon)) && Number(patch.email_due_soon) >= 0 && Number(patch.email_due_soon) <= 30)) fail('Tell parties 0 to 30 days before a bill falls due.');
    if (patch.email_min_due !== undefined && !(Number(patch.email_min_due) >= 0 && Number(patch.email_min_due) < 1e11)) fail('The smallest amount to remind about must be zero or more.');
    if (patch.email_min_due !== undefined) patch.email_min_due = Math.round(Number(patch.email_min_due));
    if (patch.email_summary_to !== undefined) {
      const { list, bad } = parseAddresses(patch.email_summary_to, 5);
      if (bad.length) fail(`The summary address "${bad[0]}" does not look right. Put commas between two or more addresses (at most 5).`);
      patch.email_summary_to = list.join(', ');
    }
    if (patch.msme_interest_rate !== undefined && !(Number(patch.msme_interest_rate) >= 0 && Number(patch.msme_interest_rate) <= 100)) fail('Enter the MSME interest rate as a yearly percentage, e.g. 16.5.');
    this.db.prepare(`UPDATE company SET ${keys.map((k) => `${k}=@${k}`).join(', ')} WHERE id=1`).run(patch);
    if (patch.books_from !== undefined && patch.books_from !== before.books_from) {
      for (const { id } of this.db.prepare(`SELECT id FROM ledgers WHERE opening<>0`).all() as { id: number }[]) this.syncOpeningBill(id);
    }
    this.audit('company', 1, 'update', patch);
    return this.company();
  }

  // ---------- groups & ledgers ----------
  groups(): Group[] {
    return this.db.prepare(`SELECT * FROM groups ORDER BY name`).all() as Group[];
  }

  createGroup(g: { name: string; parentId: number | null; nature?: Nature }) {
    if (!g || typeof g !== 'object') fail('The group details are missing.');
    const name = this.masterName(g.name, 'Group name');
    if (this.db.prepare(`SELECT 1 FROM groups WHERE name=?`).get(name)) fail(`A group named "${name}" already exists.`);
    let parent: Group | null = null;
    if (g.parentId === undefined || g.parentId === null || (g.parentId as unknown) === '') {
      // A primary group (Tally's "Under: Primary") needs its nature, since there is no parent to take it from.
      if (!['asset', 'liability', 'income', 'expense'].includes(String(g.nature))) fail('Choose the group it comes under.');
    } else parent = this.group(g.parentId);
    const r = this.db.prepare(`INSERT INTO groups (name, parent_id, nature, direct) VALUES (?, ?, ?, ?)`)
      .run(name, parent?.id ?? null, parent?.nature ?? g.nature, parent?.direct ?? 0);
    this.audit('group', Number(r.lastInsertRowid), 'create', { name });
    return this.group(Number(r.lastInsertRowid));
  }

  /**
   * A name with Cyrillic or Greek letters that look Latin ("Mаa Tarini" with a Cyrillic а) must not make a twin of
   * an existing one. Checked only for such names (rare), so ordinary saves read nothing more.
   */
  private noLookAlike(table: 'ledgers' | 'items', name: string, exceptId: number) {
    if (!LOOK_ALIKE_RE.test(name)) return;
    const key = foldLookAlike(name);
    const twin = (this.db.prepare(`SELECT id, name FROM ${table} WHERE id<>?`).all(exceptId) as { id: number; name: string }[]).find((r) => foldLookAlike(r.name) === key);
    if (twin) fail(`"${name}" looks the same as "${twin.name}", which already exists (some letters in it are Cyrillic or Greek). Use the existing one, or type the name again.`);
  }

  /** A master's name: needed, trimmed, and short enough to print. */
  private masterName(v: unknown, what: string, max = 100): string {
    if (typeof v !== 'string' || !cleanName(v)) fail(`${what} is required.`);
    const n = cleanName(v as string);
    if (n.length > max) fail(`${what} is too long (at most ${max} letters).`);
    return n;
  }

  private subGroupIds(id: number): number[] {
    const out: number[] = [];
    const walk = (p: number) => { for (const c of this.db.prepare(`SELECT id FROM groups WHERE parent_id=?`).all(p) as { id: number }[]) { out.push(c.id); walk(c.id); } };
    walk(id);
    return out;
  }

  updateGroup(id: number, patch: { name?: string; parentId?: number | null }) {
    const before = this.group(id);
    if (!patch || typeof patch !== 'object') fail('The group details are missing.');
    const name = patch.name === undefined ? before.name : this.masterName(patch.name, 'Group name');
    const parentId = patch.parentId === undefined ? before.parent_id : patch.parentId;
    if (before.builtin && (name !== before.name || parentId !== before.parent_id)) fail(`"${before.name}" is one of Stockwell's own groups (reports depend on it) and cannot be changed. Make a group under it instead.`);
    if (name.toLowerCase() !== before.name.toLowerCase() && this.db.prepare(`SELECT 1 FROM groups WHERE name=?`).get(name)) fail(`A group named "${name}" already exists.`);
    let nature = before.nature, direct = before.direct;
    if (parentId !== before.parent_id) {
      if (parentId === null) fail('Choose the group it comes under.');
      const parent = this.group(parentId as number);
      if (parent.id === id || this.subGroupIds(id).includes(parent.id)) fail('A group cannot come under itself.');
      if (parent.nature !== before.nature) {
        const ids = [id, ...this.subGroupIds(id)];
        const used = this.db.prepare(`SELECT COUNT(*) n FROM ledgers WHERE group_id IN (${ids.join(',')})`).get() as { n: number };
        if (used.n) fail(`"${before.name}" has ledgers, so it can only move under another ${before.nature} group.`);
      }
      nature = parent.nature; direct = parent.direct;
    }
    this.db.transaction(() => {
      this.db.prepare(`UPDATE groups SET name=?, parent_id=?, nature=?, direct=? WHERE id=?`).run(name, parentId, nature, direct, id);
      for (const c of this.subGroupIds(id)) this.db.prepare(`UPDATE groups SET nature=?, direct=? WHERE id=?`).run(nature, direct, c);
      this.audit('group', id, 'update', { name, before: before.name });
    })();
    return this.group(id);
  }

  deleteGroup(id: number) {
    const g = this.group(id);
    if (g.builtin) fail(`"${g.name}" is one of Stockwell's own groups and cannot be deleted.`);
    if (this.db.prepare(`SELECT 1 FROM groups WHERE parent_id=?`).get(id)) fail(`"${g.name}" has groups under it. Delete or move those first.`);
    const used = this.db.prepare(`SELECT COUNT(*) n FROM ledgers WHERE group_id=?`).get(id) as { n: number };
    if (used.n) fail(`"${g.name}" has ${used.n} ledger${used.n === 1 ? '' : 's'} under it. Move them to another group first.`);
    this.db.transaction(() => { this.db.prepare(`DELETE FROM groups WHERE id=?`).run(id); this.audit('group', id, 'delete', g); })();
  }

  group(id: number): Group {
    return (this.db.prepare(`SELECT * FROM groups WHERE id=?`).get(id) as Group) ?? fail(`Group ${id} not found.`);
  }

  groupByName(name: string): Group {
    return (this.db.prepare(`SELECT * FROM groups WHERE name=?`).get(name) as Group) ?? fail(`Group "${name}" not found.`);
  }

  /** Names of the group and all its ancestors, nearest first. */
  groupPath(groupId: number): string[] {
    const path: string[] = [];
    let g: Group | undefined = this.group(groupId);
    while (g) {
      path.push(g.name);
      g = g.parent_id ? this.group(g.parent_id) : undefined;
    }
    return path;
  }

  isBillWise(ledgerId: number): boolean {
    const l = this.ledger(ledgerId);
    return this.groupPath(l.group_id).some((n) => DEBTOR_GROUPS.includes(n));
  }

  ledgers(): (Ledger & { group_name: string })[] {
    return this.db.prepare(`SELECT l.*, g.name AS group_name FROM ledgers l JOIN groups g ON g.id=l.group_id ORDER BY l.name`).all() as (Ledger & { group_name: string })[];
  }

  ledger(id: number): Ledger {
    return (this.db.prepare(`SELECT * FROM ledgers WHERE id=?`).get(id) as Ledger) ?? fail('A ledger on this entry was not found: it may have just been deleted by someone else. Pick the party or ledger again.');
  }

  ledgerByName(name: string): Ledger | undefined {
    // A name from Tally with a double space or a stray control character is kept tidied (cleanName): found either way.
    return (this.db.prepare(`SELECT * FROM ledgers WHERE name=?`).get(name) ?? this.db.prepare(`SELECT * FROM ledgers WHERE name=?`).get(cleanName(name))) as Ledger | undefined;
  }

  /** The ledger a bill posts to when none is picked: Stockwell's own Sales / Purchase ledger, whatever it is now called. */
  defaultAccount(kind: 'sales' | 'purchase'): Ledger | undefined {
    const group = kind === 'sales' ? 'Sales Accounts' : 'Purchase Accounts';
    return this.db.prepare(`SELECT l.* FROM ledgers l JOIN groups g ON g.id=l.group_id WHERE g.name=? ORDER BY l.builtin DESC, l.id LIMIT 1`).get(group) as Ledger | undefined;
  }

  taxLedger(kind: 'cgst' | 'sgst' | 'igst' | 'roundoff'): Ledger {
    return (this.db.prepare(`SELECT * FROM ledgers WHERE tax_kind=? ORDER BY id LIMIT 1`).get(kind) as Ledger)
      ?? fail(`No ledger is set up for ${kind.toUpperCase()}.`);
  }

  private cleanLedger(input: Partial<Ledger>): Partial<Ledger> {
    if (!input || typeof input !== 'object') fail('The ledger details are missing.');
    const l: Partial<Ledger> = { ...input };
    for (const k of ['name', 'gstin', 'phone', 'email', 'address', 'pan', 'state_code', 'price_level', 'tds_section', 'beat', 'salesman', 'created_on'] as const) {
      const v = (l as Record<string, unknown>)[k];
      if (v !== undefined && v !== null && typeof v !== 'string') fail(`The ledger's ${k.replace('_', ' ')} must be text.`);
    }
    if (l.name !== undefined) {
      l.name = cleanName(l.name ?? '') || fail('Ledger name is required.');
      // Never cut a name short: a party's bills from Tally must find it under the same name.
      if (l.name.length > 250) fail('A ledger name can be at most 250 letters.');
    }
    if (l.state_code) {
      l.state_code = String(l.state_code).trim().padStart(2, '0');
      const n = Number(l.state_code);
      if (!/^\d{2}$/.test(l.state_code) || !((n >= 1 && n <= 38) || n === 97)) fail(`State code ${l.state_code} is not a GST state code (01 to 38, or 97 for other territory).`);
    }
    if (l.gstin) {
      l.gstin = l.gstin.trim().toUpperCase();
      if (!isValidGstin(l.gstin)) fail(`GSTIN ${l.gstin} is not valid. Check the 15 characters.`);
      const fromGstin = stateFromGstin(l.gstin);
      // Never change a state the user picked behind their back: say which one is wrong.
      if (fromGstin && l.state_code && l.state_code !== fromGstin) fail(stateMismatch(l.gstin, fromGstin, l.state_code));
      l.state_code = fromGstin ?? l.state_code;
    }
    if (l.phone) l.phone = l.phone.replace(/[^\d+]/g, '');
    // Up to three addresses, for payment reminders (the owner's and the accountant's, say).
    if (l.email !== undefined && l.email !== null) {
      const { list, bad } = parseAddresses(l.email, 3);
      if (bad.length) fail(`The email address "${bad[0]}" does not look right. Write it like name@gmail.com; put commas between two or three addresses.`);
      l.email = list.join(', ');
    }
    if (l.opening !== undefined) {
      const o = Number(l.opening);
      if (!Number.isFinite(o) || Math.abs(o) >= 1e13) fail('Opening balance must be a number below ₹1 lakh crore.');
      if (!Number.isInteger(o)) fail('Opening balance must be in whole paise.');
      l.opening = o;
    }
    if (l.credit_days !== undefined && !(Number(l.credit_days) >= 0 && Number(l.credit_days) <= 3650)) fail('Credit days must be between 0 and 3650.');
    if (l.credit_limit !== undefined) {
      if (!(Number(l.credit_limit) >= 0 && Number(l.credit_limit) < 1e13)) fail('The credit limit must be zero or more.');
      l.credit_limit = Math.round(Number(l.credit_limit));
    }
    if (l.tds_rate !== undefined && !(Number(l.tds_rate) >= 0 && Number(l.tds_rate) <= 100)) fail('The TDS rate must be between 0 and 100%.');
    for (const k of ['block_overdue', 'assessable'] as const) if (l[k] !== undefined) l[k] = l[k] ? 1 : 0;
    if (l.price_level !== undefined) {
      l.price_level = String(l.price_level ?? '').trim().slice(0, 40);
      if (l.price_level && !this.priceLevels().includes(l.price_level)) fail(`There is no price level "${l.price_level}". Add it in Company Features (F11) first.`);
    }
    if (l.tds_section !== undefined) l.tds_section = String(l.tds_section ?? '').trim().slice(0, 20);
    if (l.beat !== undefined) l.beat = String(l.beat ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
    if (l.salesman !== undefined) l.salesman = String(l.salesman ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
    // The ledger's date (when it was opened with the firm). Blank on an alteration keeps the old date.
    if (l.created_on !== undefined) {
      if (!l.created_on) delete l.created_on;
      else l.created_on = isoDate(l.created_on, 'The ledger date')!;
    }
    // Users may mark their own TDS/TCS ledgers; the GST and round-off ledgers are Stockwell's own.
    if (l.tax_kind !== undefined) {
      const k = String(l.tax_kind ?? '');
      if (!['', 'tds', 'tcs'].includes(k)) fail('A ledger can be marked only as TDS or TCS.');
      l.tax_kind = k || null;
    }
    return l;
  }

  /** Income and expense ledgers start every year at zero (as in Tally), so they cannot carry an opening balance. */
  private checkOpening(groupId: number, opening: number | undefined) {
    if (!opening) return;
    const nature = this.group(groupId).nature;
    if (nature === 'income' || nature === 'expense') fail('Income and expense ledgers cannot have an opening balance. Put last year\'s figures into Capital or the Profit & Loss A/c instead.');
  }

  createLedger(input: Partial<Ledger> & { name: string; group_id: number; opening_bills?: unknown }) {
    const l = this.cleanLedger(input);
    if (l.group_id === undefined || l.group_id === null) fail('Choose the group this ledger comes under.');
    this.group(l.group_id!);
    if (this.ledgerByName(l.name!)) fail(`A ledger named "${l.name}" already exists.`);
    this.noLookAlike('ledgers', l.name!, 0);
    this.checkOpening(l.group_id!, l.opening);
    const cols = LEDGER_COLS;
    const row: Record<string, unknown> = {};
    for (const c of cols) row[c] = (l as Record<string, unknown>)[c] ?? (c === 'tax_kind' ? null : NUMERIC_LEDGER_COLS.includes(c) ? 0 : '');
    row.msme_supplier = row.msme_supplier ? 1 : 0;
    row.msme_buyer = row.msme_buyer ? 1 : 0;
    if (!row.created_on) row.created_on = todayISO();
    return this.db.transaction(() => {
      row.salesman = this.ensureSalesman(row.salesman as string);
      const r = this.db.prepare(`INSERT INTO ledgers (${cols.join(',')}) VALUES (${cols.map((c) => '@' + c).join(',')})`).run(row);
      const id = Number(r.lastInsertRowid);
      if (input.opening_bills !== undefined) this.writeOpeningBills(id, input.opening_bills);
      this.syncOpeningBill(id);
      this.audit('ledger', id, 'create', row);
      return this.ledger(id);
    })();
  }

  /** A master's edit count (its last line in the edit log), so two people editing it at once cannot undo each other. */
  rev(entity: 'ledger' | 'item', id: number): number {
    return (this.db.prepare(`SELECT COALESCE(MAX(id),0) r FROM audit WHERE entity=? AND entity_id=?`).get(entity, id) as { r: number }).r;
  }

  private checkRev(entity: 'ledger' | 'item', id: number, name: string, patch: unknown) {
    const r = (patch as { rev?: unknown } | null)?.rev;
    if (r !== undefined && r !== null && Number(r) !== this.rev(entity, id)) {
      fail(`"${name}" was changed by someone else after you opened it. Press Esc and open it again to see the change, then make yours.`);
    }
  }

  updateLedger(id: number, patch: Partial<Ledger> & { opening_bills?: unknown }) {
    const before = this.ledger(id);
    this.checkRev('ledger', id, before.name, patch);
    if (['cgst', 'sgst', 'igst', 'roundoff'].includes(before.tax_kind ?? '')) { patch = { ...patch }; delete patch.tax_kind; }
    const l = this.cleanLedger(patch);
    if (l.state_code && !('gstin' in patch) && before.gstin) {
      const fromGstin = stateFromGstin(before.gstin);
      if (fromGstin && fromGstin !== l.state_code) fail(stateMismatch(before.gstin, fromGstin, l.state_code));
    }
    if (l.name && l.name.toLowerCase() !== before.name.toLowerCase() && this.ledgerByName(l.name)) fail(`A ledger named "${l.name}" already exists.`);
    if (l.name) this.noLookAlike('ledgers', l.name, id);
    const keys = Object.keys(l).filter((k) => (LEDGER_COLS as readonly string[]).includes(k) && !(k === 'tax_kind' && ['cgst', 'sgst', 'igst', 'roundoff'].includes(before.tax_kind ?? '')));
    this.checkOpening(l.group_id ?? before.group_id, l.opening ?? before.opening);
    if (l.group_id && l.group_id !== before.group_id) {
      this.group(l.group_id);
      // A customer or supplier with bills still open stays one: moved elsewhere, its bills would drop out of the
      // outstanding report while the money is still owed.
      if (this.isBillWise(id) && !this.groupPath(l.group_id).some((n) => DEBTOR_GROUPS.includes(n))
        && this.db.prepare(`SELECT 1 FROM bills WHERE ledger_id=? GROUP BY ref HAVING SUM(amount)<>0 LIMIT 1`).get(id)) {
        fail(`${before.name} still has open bills. Settle them first, or move it to another customer or supplier group.`);
      }
    }
    // Opening balances are dated the day the books begin: once that day is locked (GST returns filed), they stay.
    const lock = this.company().lock_upto;
    if (lock && lock >= this.company().books_from) {
      const norm = (list: unknown) => JSON.stringify((Array.isArray(list) ? list : []).map((x) => {
        const o = (x ?? {}) as { ref?: unknown; date?: unknown; amount?: unknown };
        return [String(o.ref ?? '').trim(), String(o.date ?? '').trim(), Math.abs(Number(o.amount ?? 0))];
      }).sort());
      if ((l.opening !== undefined && Number(l.opening ?? 0) !== Number(before.opening ?? 0))
        || (patch.opening_bills !== undefined && norm(patch.opening_bills) !== norm(this.openingBills(id)))) {
        fail(`The books are locked up to ${shortDate(lock)}, so opening balances cannot change. An Owner or Manager can move the lock date in Company settings (F3) if a correction is really needed.`);
      }
    }
    return this.db.transaction(() => {
      if (keys.length) {
        const row: Record<string, unknown> = { id };
        for (const k of keys) row[k] = (l as Record<string, unknown>)[k];
        if ('msme_supplier' in row) row.msme_supplier = row.msme_supplier ? 1 : 0;
        if ('msme_buyer' in row) row.msme_buyer = row.msme_buyer ? 1 : 0;
        if ('salesman' in row) row.salesman = this.ensureSalesman(row.salesman as string);
        this.db.prepare(`UPDATE ledgers SET ${keys.map((k) => `${k}=@${k}`).join(', ')} WHERE id=@id`).run(row);
      }
      const refsBefore = this.openingRefs(id);
      if (patch.opening_bills !== undefined) this.writeOpeningBills(id, patch.opening_bills);
      this.syncOpeningBill(id);
      this.assertOpeningNotOverSettled(id, [...new Set([...refsBefore, ...this.openingRefs(id)])]);
      this.audit('ledger', id, 'update', { before, patch });
      return this.ledger(id);
    })();
  }

  // ---------- salesmen ----------
  salesmen() {
    return this.db.prepare(`
      SELECT s.*, (SELECT COUNT(*) FROM ledgers l WHERE l.salesman=s.name COLLATE NOCASE) AS parties,
        (SELECT COUNT(*) FROM vouchers v WHERE v.salesman=s.name COLLATE NOCASE) AS vouchers
      FROM salesmen s ORDER BY s.active DESC, s.name`).all() as { id: number; name: string; phone: string; area: string; active: number; parties: number; vouchers: number }[];
  }

  salesman(id: number) {
    const s = this.db.prepare(`SELECT * FROM salesmen WHERE id=?`).get(id) as { id: number; name: string; phone: string; area: string; active: number } | undefined;
    return s ?? fail(`Salesman ${id} not found.`);
  }

  private cleanSalesman(input: Record<string, unknown>, partial: boolean) {
    if (!input || typeof input !== 'object') fail('The salesman details are missing.');
    for (const k of ['name', 'phone', 'area'] as const) {
      if (input[k] !== undefined && input[k] !== null && typeof input[k] !== 'string') fail(`The salesman's ${k} must be text.`);
    }
    const out: { name?: string; phone?: string; area?: string; active?: number } = {};
    if (input.name !== undefined || !partial) {
      out.name = String(input.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
      if (!out.name) fail('Salesman name is required.');
    }
    if (input.phone !== undefined) out.phone = String(input.phone ?? '').replace(/[^\d+]/g, '').slice(0, 15);
    if (input.area !== undefined) out.area = String(input.area ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
    if (input.active !== undefined) out.active = input.active ? 1 : 0;
    return out;
  }

  createSalesman(input: Record<string, unknown>) {
    const s = this.cleanSalesman(input, false);
    if (this.db.prepare(`SELECT 1 FROM salesmen WHERE name=? COLLATE NOCASE`).get(s.name)) fail(`A salesman named "${s.name}" already exists.`);
    return this.db.transaction(() => {
      const r = this.db.prepare(`INSERT INTO salesmen (name, phone, area, active) VALUES (?, ?, ?, ?)`).run(s.name, s.phone ?? '', s.area ?? '', s.active ?? 1);
      const id = Number(r.lastInsertRowid);
      this.audit('salesman', id, 'create', s);
      return this.salesman(id);
    })();
  }

  /** A new name is carried to the parties and vouchers of that salesman, so reports keep them together. */
  updateSalesman(id: number, patch: Record<string, unknown>) {
    const before = this.salesman(id);
    const s = this.cleanSalesman(patch, true);
    if (s.name && s.name.toLowerCase() !== before.name.toLowerCase() && this.db.prepare(`SELECT 1 FROM salesmen WHERE name=? COLLATE NOCASE`).get(s.name)) {
      fail(`A salesman named "${s.name}" already exists.`);
    }
    return this.db.transaction(() => {
      const keys = Object.keys(s) as (keyof typeof s)[];
      if (keys.length) this.db.prepare(`UPDATE salesmen SET ${keys.map((k) => `${k}=@${k}`).join(', ')} WHERE id=@id`).run({ ...s, id });
      if (s.name && s.name !== before.name) {
        this.db.prepare(`UPDATE ledgers SET salesman=? WHERE salesman=? COLLATE NOCASE`).run(s.name, before.name);
        this.db.prepare(`UPDATE vouchers SET salesman=? WHERE salesman=? COLLATE NOCASE`).run(s.name, before.name);
      }
      this.audit('salesman', id, 'update', { before, patch: s });
      return this.salesman(id);
    })();
  }

  deleteSalesman(id: number) {
    const s = this.salesman(id);
    const used = this.db.prepare(`SELECT (SELECT COUNT(*) FROM vouchers WHERE salesman=? COLLATE NOCASE) + (SELECT COUNT(*) FROM ledgers WHERE salesman=? COLLATE NOCASE) n`).get(s.name, s.name) as { n: number };
    if (used.n) fail(`"${s.name}" is on parties or vouchers, so the name must stay for the reports. Mark the salesman as not active instead.`);
    this.db.transaction(() => {
      this.db.prepare(`DELETE FROM salesmen WHERE id=?`).run(id);
      this.audit('salesman', id, 'delete', s);
    })();
    return { ok: true };
  }

  /** The salesman's name as kept in the list (a new name is added to the list). Blank stays blank. */
  ensureSalesman(name: string | undefined | null): string {
    const n = String(name ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
    if (!n) return '';
    const s = this.db.prepare(`SELECT name FROM salesmen WHERE name=? COLLATE NOCASE`).get(n) as { name: string } | undefined;
    if (s) return s.name;
    const r = this.db.prepare(`INSERT INTO salesmen (name) VALUES (?)`).run(n);
    this.audit('salesman', Number(r.lastInsertRowid), 'create', { name: n });
    return n;
  }

  deleteLedger(id: number) {
    const l = this.ledger(id);
    if (l.builtin) fail(`"${l.name}" is needed by Stockwell and cannot be deleted.`);
    const used = this.db.prepare(`SELECT COUNT(*) n FROM entries WHERE ledger_id=?`).get(id) as { n: number };
    if (used.n) fail(`"${l.name}" has entries and cannot be deleted.`);
    if (l.opening) fail(`"${l.name}" has an opening balance. Set it to zero first, so the opening totals stay right.`);
    this.db.transaction(() => {
      this.db.prepare(`DELETE FROM bills WHERE ledger_id=? AND voucher_id IS NULL`).run(id);
      this.db.prepare(`DELETE FROM ledgers WHERE id=?`).run(id);
      this.audit('ledger', id, 'delete', l);
    })();
  }

  /** The bills a party owed (or was owed) when the books started, one by one, as typed on the ledger (not the
   *  leftover bill named "Opening"). Amounts are positive, on the side of the opening balance. */
  openingBills(ledgerId: number) {
    return this.db.prepare(`SELECT ref, date, due_date, ABS(amount) AS amount FROM bills
      WHERE ledger_id=? AND voucher_id IS NULL AND kind='new' AND ref<>'Opening' ORDER BY date, id`).all(ledgerId) as { ref: string; date: string; due_date: string; amount: number }[];
  }

  /** Checks a typed list of opening bills: a bill number, a date before the books start and an amount each,
   *  together no more than the opening balance. */
  cleanOpeningBills(ledgerId: number, input: unknown, opening: number) {
    if (input === null) return [];
    if (!Array.isArray(input)) fail('The opening bills must be a list.');
    const list = input as unknown[];
    if (list.length > 1000) fail('A ledger can have at most 1,000 opening bills. Put older small ones together.');
    if (list.length && !this.isBillWise(ledgerId)) fail('Only customers and suppliers (Sundry Debtors and Creditors) keep opening bills.');
    if (list.length && !opening) fail('Enter the opening balance first; the opening bills make it up.');
    const from = this.company().books_from;
    const seen = new Set<string>();
    const out = list.map((x, i) => {
      if (!x || typeof x !== 'object') fail(`Opening bill ${i + 1} is empty.`);
      const b = x as { ref?: unknown; date?: unknown; amount?: unknown };
      const ref = String(b.ref ?? '').trim().replace(/\s+/g, ' ');
      if (!ref) fail(`Enter the bill number of opening bill ${i + 1}.`);
      if (ref.length > 40) fail(`Bill number "${ref.slice(0, 20)}…" is too long (40 letters at most).`);
      if (ref.toLowerCase() === 'opening') fail('"Opening" is kept for the part of the balance not in any bill. Use the bill\'s own number.');
      if (seen.has(ref.toLowerCase())) fail(`Bill ${ref} is typed twice.`);
      seen.add(ref.toLowerCase());
      const date = isoDate(b.date, `The date of bill ${ref}`) ?? fail(`Enter the date of bill ${ref}.`);
      if (date >= from) fail(`Bill ${ref} is dated ${shortDate(date)}, on or after the books start (${shortDate(from)}). Opening bills are the ones from before the books start. If you began using Stockwell later than that, change Books begin from (F3 → Company) to the day you began, then type the old bills here. (Do not enter an old bill as a sales or purchase voucher: it was already filed in GST from the old books.)`);
      const amount = num(b.amount, `amount of bill ${ref}`);
      if (!Number.isInteger(amount) || amount <= 0 || amount > 1e13) fail(`Enter the pending amount of bill ${ref}.`);
      return { ref, date, amount: Math.sign(opening) * amount };
    });
    const sum = out.reduce((a, b) => a + Math.abs(b.amount), 0);
    if (sum > Math.abs(opening)) fail(`The opening bills add up to ₹${formatINR(sum)}, more than the opening balance of ₹${formatINR(Math.abs(opening))}.`);
    return out;
  }

  private writeOpeningBills(ledgerId: number, input: unknown) {
    const l = this.ledger(ledgerId);
    const bills = this.cleanOpeningBills(ledgerId, input, l.opening);
    this.db.prepare(`DELETE FROM bills WHERE ledger_id=? AND voucher_id IS NULL`).run(ledgerId);
    const ins = this.db.prepare(`INSERT INTO bills (voucher_id, ledger_id, ref, kind, amount, date, due_date) VALUES (NULL, ?, ?, 'new', ?, ?, ?)`);
    for (const b of bills) ins.run(ledgerId, b.ref, b.amount, b.date, addDays(b.date, l.credit_days || 0));
  }

  private openingRefs(ledgerId: number): string[] {
    return (this.db.prepare(`SELECT ref FROM bills WHERE ledger_id=? AND voucher_id IS NULL AND kind='new'`).all(ledgerId) as { ref: string }[]).map((r) => r.ref);
  }

  /** A receipt or payment already set against an opening bill must still fit it after the opening is changed. */
  private assertOpeningNotOverSettled(ledgerId: number, refs: string[]) {
    for (const ref of refs) {
      const r = this.db.prepare(`SELECT COALESCE(SUM(CASE WHEN voucher_id IS NULL AND kind='new' THEN amount END),0) AS bill,
          COALESCE(SUM(CASE WHEN kind='agst' THEN amount END),0) AS settled,
          (SELECT GROUP_CONCAT(DISTINCT v.number) FROM bills b2 JOIN vouchers v ON v.id=b2.voucher_id WHERE b2.ledger_id=? AND b2.ref=? AND b2.kind='agst' AND v.cancelled=0) AS used
        FROM bills WHERE ledger_id=? AND ref=?`).get(ledgerId, ref, ledgerId, ref) as { bill: number; settled: number; used: string | null };
      if (!r.settled) continue;
      if (!r.bill || Math.abs(r.settled) > Math.abs(r.bill) || Math.sign(r.settled) === Math.sign(r.bill)) {
        fail(`${r.used ?? 'A voucher'} is set against opening bill ${ref} (₹${formatINR(Math.abs(r.settled))}), so the bill cannot be ${r.bill ? `less than that` : 'removed'}. Alter ${r.used ?? 'that voucher'} first.`);
      }
    }
  }

  /** Opening balance of a party shows in outstandings: as the pending bills brought from Tally, and whatever
   *  part of the balance they do not cover as one bill named "Opening". */
  private syncOpeningBill(ledgerId: number) {
    this.db.prepare(`DELETE FROM bills WHERE ledger_id=? AND voucher_id IS NULL AND ref='Opening'`).run(ledgerId);
    const l = this.ledger(ledgerId);
    if (!this.isBillWise(ledgerId)) return;
    const listed = (this.db.prepare(`SELECT COALESCE(SUM(amount),0) s FROM bills WHERE ledger_id=? AND voucher_id IS NULL`).get(ledgerId) as { s: number }).s;
    const rest = l.opening - listed;
    if (rest) {
      const from = this.company().books_from;
      this.db.prepare(`INSERT INTO bills (voucher_id, ledger_id, ref, kind, amount, date, due_date) VALUES (NULL, ?, 'Opening', 'new', ?, ?, ?)`)
        .run(ledgerId, rest, addDays(from, -1), addDays(from, -1));
    }
  }

  /** Pending bills carried in from the old books (Tally's bill-wise opening). */
  setOpeningBills(ledgerId: number, bills: { ref: string; date: string | null; amount: number; creditDays?: number }[]) {
    const from = this.company().books_from;
    this.db.transaction(() => {
      this.db.prepare(`DELETE FROM bills WHERE ledger_id=? AND voucher_id IS NULL`).run(ledgerId);
      for (const b of bills) {
        const date = b.date && b.date < from ? b.date : addDays(from, -1);
        this.db.prepare(`INSERT INTO bills (voucher_id, ledger_id, ref, kind, amount, date, due_date) VALUES (NULL, ?, ?, 'new', ?, ?, ?)`)
          .run(ledgerId, String(b.ref).slice(0, 40), Math.round(b.amount), date, addDays(date, b.creditDays || 0));
      }
      this.syncOpeningBill(ledgerId);
      this.audit('ledger', ledgerId, 'opening-bills', bills);
    })();
  }

  // ---------- inventory masters ----------
  units() {
    return this.db.prepare(`SELECT * FROM units ORDER BY symbol`).all();
  }

  private cleanUnit(u: { symbol?: unknown; name?: unknown; uqc?: unknown }, selfId = 0) {
    if (!u || typeof u !== 'object') fail('The unit details are missing.');
    const symbol = this.masterName(u.symbol, 'Unit symbol', 20);
    if (this.db.prepare(`SELECT 1 FROM units WHERE symbol=? AND id<>?`).get(symbol, selfId)) fail(`A unit named "${symbol}" already exists.`);
    const name = typeof u.name === 'string' && u.name.trim() ? this.masterName(u.name, 'Formal name', 60) : symbol;
    const uqc = String(u.uqc || 'OTH').trim().toUpperCase();
    if (!/^[A-Z]{2,3}$/.test(uqc)) fail('The GST unit (UQC) is three letters, like PCS or KGS.');
    return { symbol, name, uqc };
  }

  createUnit(u: { symbol: string; name?: string; uqc?: string }) {
    const c = this.cleanUnit(u);
    const r = this.db.prepare(`INSERT INTO units (symbol, name, uqc) VALUES (?, ?, ?)`).run(c.symbol, c.name, c.uqc);
    this.audit('unit', Number(r.lastInsertRowid), 'create', c);
    return this.db.prepare(`SELECT * FROM units WHERE id=?`).get(r.lastInsertRowid);
  }

  updateUnit(id: number, u: { symbol?: string; name?: string; uqc?: string }) {
    const before = (this.db.prepare(`SELECT * FROM units WHERE id=?`).get(id) as { symbol: string; name: string; uqc: string } | undefined) ?? fail('Unit not found.');
    const c = this.cleanUnit({ ...before, ...u }, id);
    this.db.prepare(`UPDATE units SET symbol=?, name=?, uqc=? WHERE id=?`).run(c.symbol, c.name, c.uqc, id);
    this.audit('unit', id, 'update', { ...c, before: before.symbol });
    return this.db.prepare(`SELECT * FROM units WHERE id=?`).get(id);
  }

  deleteUnit(id: number) {
    const u = (this.db.prepare(`SELECT * FROM units WHERE id=?`).get(id) as { symbol: string } | undefined) ?? fail('Unit not found.');
    const used = this.db.prepare(`SELECT COUNT(*) n FROM items WHERE unit_id=? OR alt_unit_id=?`).get(id, id) as { n: number };
    if (used.n) fail(`"${u.symbol}" is the unit of ${used.n} stock item${used.n === 1 ? '' : 's'} and cannot be deleted.`);
    this.db.transaction(() => { this.db.prepare(`DELETE FROM units WHERE id=?`).run(id); this.audit('unit', id, 'delete', u); })();
  }

  stockGroups() {
    return this.db.prepare(`SELECT * FROM stock_groups ORDER BY name`).all();
  }

  createStockGroup(name: string) {
    const n = this.masterName(name, 'Stock group name');
    if (this.db.prepare(`SELECT 1 FROM stock_groups WHERE name=?`).get(n)) fail(`A stock group named "${n}" already exists.`);
    const r = this.db.prepare(`INSERT INTO stock_groups (name) VALUES (?)`).run(n);
    this.audit('stock group', Number(r.lastInsertRowid), 'create', { name: n });
    return this.db.prepare(`SELECT * FROM stock_groups WHERE id=?`).get(r.lastInsertRowid);
  }

  updateStockGroup(id: number, name: string) {
    const before = (this.db.prepare(`SELECT * FROM stock_groups WHERE id=?`).get(id) as { name: string } | undefined) ?? fail('Stock group not found.');
    const n = this.masterName(name, 'Stock group name');
    if (this.db.prepare(`SELECT 1 FROM stock_groups WHERE name=? AND id<>?`).get(n, id)) fail(`A stock group named "${n}" already exists.`);
    this.db.prepare(`UPDATE stock_groups SET name=? WHERE id=?`).run(n, id);
    this.audit('stock group', id, 'update', { name: n, before: before.name });
    return this.db.prepare(`SELECT * FROM stock_groups WHERE id=?`).get(id);
  }

  deleteStockGroup(id: number) {
    const g = (this.db.prepare(`SELECT * FROM stock_groups WHERE id=?`).get(id) as { name: string } | undefined) ?? fail('Stock group not found.');
    const used = this.db.prepare(`SELECT COUNT(*) n FROM items WHERE stock_group_id=?`).get(id) as { n: number };
    if (used.n) fail(`"${g.name}" has ${used.n} stock item${used.n === 1 ? '' : 's'}. Move them to another stock group first.`);
    this.db.transaction(() => { this.db.prepare(`DELETE FROM stock_groups WHERE id=?`).run(id); this.audit('stock group', id, 'delete', g); })();
  }

  deleteItem(id: number) {
    const i = this.item(id);
    const used = this.db.prepare(`SELECT COUNT(*) n FROM inventory WHERE item_id=?`).get(id) as { n: number };
    if (used.n) fail(`"${i.name}" is used in vouchers and cannot be deleted.`);
    if (i.opening_qty || i.opening_value) fail(`"${i.name}" has opening stock. Set it to zero first, so the opening totals stay right.`);
    this.db.transaction(() => {
      this.db.prepare(`DELETE FROM batches WHERE item_id=?`).run(id);
      this.db.prepare(`DELETE FROM items WHERE id=?`).run(id);
      this.audit('item', id, 'delete', i);
    })();
  }

  deleteGodown(id: number) {
    const g = (this.db.prepare(`SELECT * FROM godowns WHERE id=?`).get(id) as { name: string } | undefined) ?? fail('Godown not found.');
    if (id === 1) fail(`"${g.name}" is the main godown and cannot be deleted.`);
    if (this.db.prepare(`SELECT 1 FROM inventory WHERE godown_id=? LIMIT 1`).get(id)) fail(`"${g.name}" is used in vouchers and cannot be deleted.`);
    this.db.transaction(() => { this.db.prepare(`DELETE FROM godowns WHERE id=?`).run(id); this.audit('godown', id, 'delete', g); })();
  }

  items() {
    const rows = this.db.prepare(`SELECT i.*, u.symbol AS unit, au.symbol AS alt_unit, sg.name AS stock_group FROM items i JOIN units u ON u.id=i.unit_id
      LEFT JOIN units au ON au.id=i.alt_unit_id LEFT JOIN stock_groups sg ON sg.id=i.stock_group_id ORDER BY i.name`).all() as Record<string, unknown>[];
    const rates = new Map<number, { from_date: string; gst_rate: number }[]>();
    for (const r of this.db.prepare(`SELECT item_id, from_date, gst_rate FROM item_gst_rates ORDER BY from_date`).all() as { item_id: number; from_date: string; gst_rate: number }[]) {
      rates.set(r.item_id, [...(rates.get(r.item_id) ?? []), { from_date: r.from_date, gst_rate: r.gst_rate }]);
    }
    const prices = new Map<number, Record<string, number>>();
    for (const p of this.db.prepare(`SELECT item_id, level, rate FROM price_list`).all() as { item_id: number; level: string; rate: number }[]) {
      prices.set(p.item_id, { ...(prices.get(p.item_id) ?? {}), [p.level]: p.rate });
    }
    // The rate in force today (after any dated change), for lists; `gst_rate` stays the item's base rate.
    const today = todayISO();
    const now = (id: number, base: number) => (rates.get(id) ?? []).filter((x) => x.from_date <= today).pop()?.gst_rate ?? base;
    return rows.map((r) => ({ ...r, id: r.id as number, gst_rate_now: now(r.id as number, r.gst_rate as number), rates: rates.get(r.id as number) ?? [], prices: prices.get(r.id as number) ?? {} }));
  }

  // ---------- GST rate changes (applicable from a date) ----------
  /** The GST rate of an item on a date: its latest rate change on or before the date, else the rate on the item. */
  rateOn(item: Item, date: string): number {
    const r = this.db.prepare(`SELECT gst_rate FROM item_gst_rates WHERE item_id=? AND from_date<=? ORDER BY from_date DESC LIMIT 1`).get(item.id, date) as { gst_rate: number } | undefined;
    return r ? r.gst_rate : item.gst_rate;
  }

  /** Sets a new GST rate from a date for one or many items (Tally's GST rate setup, with "applicable from"). */
  changeGstRate(input: { itemIds: number[]; rate: number; from: string }) {
    const ids = Array.isArray(input?.itemIds) ? input.itemIds.map((x) => num(x, 'item')) : [];
    if (!ids.length) fail('Choose at least one item.');
    if (ids.length > 5000) fail('Too many items at once.');
    const rate = num(input.rate, 'GST rate');
    if (rate < 0 || rate > 40) fail('GST rate must be between 0 and 40%.');
    const from = isoDate(input.from, 'The applicable-from date') ?? fail('Enter the date the new rate applies from.');
    return this.db.transaction(() => {
      for (const id of ids) {
        const item = this.item(id);
        this.db.prepare(`INSERT INTO item_gst_rates (item_id, from_date, gst_rate) VALUES (?, ?, ?) ON CONFLICT(item_id, from_date) DO UPDATE SET gst_rate=excluded.gst_rate`).run(id, from, rate);
        if (rate > 0 && item.taxability !== 'taxable') this.db.prepare(`UPDATE items SET taxability='taxable' WHERE id=?`).run(id);
      }
      this.audit('item', null, 'gst-rate', { itemIds: ids, rate, from });
      return { ok: true, count: ids.length };
    })();
  }

  removeGstRate(itemId: number, from: string) {
    this.db.prepare(`DELETE FROM item_gst_rates WHERE item_id=? AND from_date=?`).run(itemId, from);
    this.audit('item', itemId, 'gst-rate-remove', { from });
    return { ok: true };
  }

  // ---------- price levels ----------
  priceLevels(): string[] {
    return this.company().price_levels.split(',').map((x) => x.trim()).filter(Boolean);
  }

  setPrices(itemId: number, prices: Record<string, unknown>) {
    this.item(itemId);
    const levels = this.priceLevels();
    return this.db.transaction(() => {
      for (const [level, v] of Object.entries(prices ?? {})) {
        if (!levels.some((l) => l.toLowerCase() === level.toLowerCase())) fail(`"${level}" is not a price level. Add it in Company settings first.`);
        if (v === null || v === '' || v === undefined || Number(v) === 0) { this.db.prepare(`DELETE FROM price_list WHERE item_id=? AND level=?`).run(itemId, level); continue; }
        const rate = num(v, 'rate');
        if (!(rate >= 0) || rate > 1e11) fail('Enter a valid rate.');
        this.db.prepare(`INSERT INTO price_list (item_id, level, rate) VALUES (?, ?, ?) ON CONFLICT(item_id, level) DO UPDATE SET rate=excluded.rate`).run(itemId, level, Math.round(rate));
      }
      this.audit('item', itemId, 'prices', prices);
      return { ok: true };
    })();
  }

  // ---------- godowns ----------
  godowns() {
    return this.db.prepare(`SELECT * FROM godowns ORDER BY id=1 DESC, name`).all() as { id: number; name: string }[];
  }

  createGodown(name: string) {
    const n = String(name ?? '').trim() || fail('Godown name is required.');
    if (n.length > 60) fail('The godown name is too long.');
    if (this.db.prepare(`SELECT 1 FROM godowns WHERE name=?`).get(n)) fail(`A godown named "${n}" already exists.`);
    const r = this.db.prepare(`INSERT INTO godowns (name) VALUES (?)`).run(n);
    this.audit('godown', Number(r.lastInsertRowid), 'create', { name: n });
    return { id: Number(r.lastInsertRowid), name: n };
  }

  renameGodown(id: number, name: string) {
    const n = String(name ?? '').trim() || fail('Godown name is required.');
    if (n.length > 60) fail('The godown name is too long.');
    if (!this.db.prepare(`SELECT 1 FROM godowns WHERE id=?`).get(id)) fail('Godown not found.');
    if (this.db.prepare(`SELECT 1 FROM godowns WHERE name=? AND id<>?`).get(n, id)) fail(`A godown named "${n}" already exists.`);
    this.db.prepare(`UPDATE godowns SET name=? WHERE id=?`).run(n, id);
    return { id, name: n };
  }

  private godownId(v: unknown): number {
    if (v === undefined || v === null || v === '') return 1;
    const id = num(v, 'godown');
    if (!this.db.prepare(`SELECT 1 FROM godowns WHERE id=?`).get(id)) fail('That godown does not exist.');
    return id;
  }

  item(id: number): Item {
    return (this.db.prepare(`SELECT * FROM items WHERE id=?`).get(id) as Item) ?? fail('A stock item on this entry was not found: it may have just been deleted by someone else. Pick the item again.');
  }

  createItem(input: Partial<Item> & { name: string; unit_id: number; opening_batch_no?: string; opening_expiry?: string | null }) {
    return this.db.transaction(() => {
      const item = this.createItemRow(input);
      if (item.track_batch && item.opening_qty) {
        this.db.prepare(`INSERT INTO batches (item_id, batch_no, expiry_date, opening_qty) VALUES (?, ?, ?, ?)`)
          .run(item.id, input.opening_batch_no?.trim() || 'Opening', isoDate(input.opening_expiry, 'The opening batch expiry'), item.opening_qty);
      }
      return item;
    })();
  }

  private checkItem(i: Partial<Item>) {
    if (i.hsn !== undefined && i.hsn !== null && String(i.hsn).trim() !== '') {
      i.hsn = String(i.hsn).replace(/\s/g, '');
      if (!HSN_RE.test(i.hsn)) fail('HSN code must be 4, 6 or 8 digits.');
    }
    if (i.gst_rate !== undefined && !gstRateOk(Number(i.gst_rate))) fail(GST_RATE_MSG);
    if (i.taxability !== undefined && !TAXABILITY.includes(i.taxability)) fail('Taxability must be taxable, nil, exempt or non-GST.');
    if (!i || typeof i !== 'object') fail('The item details are missing.');
    for (const k of ['name', 'hsn'] as const) {
      const v = (i as Record<string, unknown>)[k];
      if (v !== undefined && v !== null && typeof v !== 'string') fail(`The item's ${k === 'hsn' ? 'HSN' : k} must be text.`);
    }
    for (const k of ['opening_qty', 'reorder_level', 'scheme_buy', 'scheme_free', 'mrp', 'sale_rate', 'purchase_rate', 'opening_value'] as const) {
      if (i[k] !== undefined && i[k] !== null && !(Number(i[k]) >= 0)) fail('Quantities and rates on an item cannot be negative.');
      const qtyField = k === 'opening_qty' || k === 'reorder_level' || k === 'scheme_buy' || k === 'scheme_free';
      if (i[k] !== undefined && i[k] !== null && Number(i[k]) > (qtyField ? 1e7 : 1e13)) fail(`That ${qtyField ? 'quantity' : 'amount'} is too large.`);
    }
    if (i.opening_value !== undefined && i.opening_value !== null) i.opening_value = Math.round(Number(i.opening_value));
    // The date the opening stock was counted. Blank (or the books start) = the books start date. A back date
    // (stock counted before the books start, e.g. at the last Tally year end) is kept as typed and counts from the
    // books start, since nothing comes before it. A later date: stock before it does not include it.
    if (i.opening_date !== undefined) {
      if (i.opening_date !== null && typeof i.opening_date !== 'string') fail('The opening stock date must be a date.');
      const d = isoDate(i.opening_date, 'The opening stock date');
      if (d && d > addDays(todayISO(), 366)) fail(`The opening stock date ${shortDate(d)} is too far ahead.`);
      i.opening_date = d && d !== this.company().books_from ? d : null;
    }
    if (i.unit_id !== undefined && !this.db.prepare(`SELECT 1 FROM units WHERE id=?`).get(i.unit_id)) fail('Choose a unit for the item.');
    if (i.alt_unit_id) {
      if (!this.db.prepare(`SELECT 1 FROM units WHERE id=?`).get(i.alt_unit_id)) fail('Choose the alternate unit from the list.');
      if (i.unit_id !== undefined && Number(i.alt_unit_id) === Number(i.unit_id)) fail('The alternate unit must differ from the main unit.');
      if (!(Number(i.alt_conv) > 0 && Number(i.alt_conv) <= 1e6)) fail('Say how many of the main unit make one alternate unit (e.g. 24 Pcs in 1 Case).');
    }
  }

  private createItemRow(input: Partial<Item> & { name: string; unit_id: number }) {
    const name = (typeof input?.name === 'string' ? cleanName(input.name) : '') || fail('Item name is required.');
    if (name.length > 250) fail('An item name can be at most 250 letters.');
    this.checkItem(input);
    if (this.db.prepare(`SELECT id FROM items WHERE name=?`).get(name)) fail(`An item named "${name}" already exists.`);
    this.noLookAlike('items', name, 0);
    const cols = ITEM_COLS;
    const row: Record<string, unknown> = {};
    for (const c of cols) row[c] = (input as Record<string, unknown>)[c] ?? (c === 'stock_group_id' || c === 'alt_unit_id' || c === 'opening_date' ? null : c === 'hsn' ? '' : c === 'taxability' ? (Number(input.gst_rate) > 0 ? 'taxable' : 'nil') : 0);
    if (!row.alt_unit_id) { row.alt_unit_id = null; row.alt_conv = 0; }
    row.name = name;
    row.track_batch = row.track_batch ? 1 : 0;
    const r = this.db.prepare(`INSERT INTO items (${cols.join(',')}) VALUES (${cols.map((c) => '@' + c).join(',')})`).run(row);
    const id = Number(r.lastInsertRowid);
    this.audit('item', id, 'create', row);
    return this.item(id);
  }

  updateItem(id: number, patch: Partial<Item>) {
    return this.db.transaction(() => {
      this.checkRev('item', id, this.item(id).name, patch);
      const lows = this.stockLows([id]);
      const r = this.updateItemRow(id, patch);
      this.assertStockKept(lows, [id], `With the new opening stock,`);
      return r;
    })();
  }

  private updateItemRow(id: number, patch: Partial<Item>) {
    if (!patch || typeof patch !== 'object') fail('The item details are missing.');
    const before = this.item(id);
    const keys = Object.keys(patch).filter((k) => (ITEM_COLS as readonly string[]).includes(k));
    const checked: Partial<Item> = { ...patch, unit_id: patch.unit_id ?? before.unit_id, alt_unit_id: 'alt_unit_id' in patch ? patch.alt_unit_id : before.alt_unit_id, alt_conv: patch.alt_conv ?? before.alt_conv };
    this.checkItem(checked);
    // Keep what the check tidied up (rounded value, opening date as a real date or none).
    patch = { ...patch };
    for (const k of ['opening_value', 'opening_date', 'hsn'] as const) if (k in patch) (patch as Record<string, unknown>)[k] = checked[k];
    if ('alt_unit_id' in patch && !patch.alt_unit_id) { patch.alt_unit_id = null; patch.alt_conv = 0; if (!keys.includes('alt_conv')) keys.push('alt_conv'); }
    // Opening stock counts from the books' first day (or its own date): once that day is locked, it stays.
    const lock = this.company().lock_upto;
    if (lock) {
      const from = this.company().books_from;
      const day = (v: unknown) => (v === null || v === undefined || String(v).trim() === '' ? from : String(v).trim());
      const changes = (['opening_qty', 'opening_value'] as const).some((k) => k in patch && Number(patch[k] ?? 0) !== Number(before[k] ?? 0))
        || ('opening_date' in patch && day(patch.opening_date) !== day(before.opening_date));
      if (changes && (day(before.opening_date) <= lock || day(patch.opening_date ?? before.opening_date) <= lock)) {
        fail(`The books are locked up to ${shortDate(lock)}, so ${before.name}'s opening stock cannot change. An Owner or Manager can move the lock date in Company settings (F3) if a correction is really needed.`);
      }
    }
    if (patch.name !== undefined) {
      patch.name = cleanName(String(patch.name)) || fail('Item name is required.');
      if (patch.name.length > 250) fail('An item name can be at most 250 letters.');
      const other = this.db.prepare(`SELECT id FROM items WHERE name=? AND id<>?`).get(patch.name, id);
      if (other) fail(`An item named "${patch.name}" already exists.`);
      this.noLookAlike('items', patch.name, id);
    }
    if (keys.length) {
      const row: Record<string, unknown> = { ...patch, id };
      if ('track_batch' in row) row.track_batch = row.track_batch ? 1 : 0;
      this.db.prepare(`UPDATE items SET ${keys.map((k) => `${k}=@${k}`).join(', ')} WHERE id=@id`).run(row);
    }
    // Batch items keep their opening stock in batches: move the difference into the "Opening" batch, so batch-wise stock matches.
    const after = this.item(id);
    if (after.track_batch && !before.track_batch) {
      // Batches switched on for an item that already has stock: what is on the shelf goes into one batch ("Opening"),
      // so it can still be sold. New purchases then bring their own batches.
      const moved = this.db.prepare(`SELECT 1 FROM inventory WHERE item_id=? AND batch_id IS NULL LIMIT 1`).get(id);
      const inBatches = (this.db.prepare(`SELECT COALESCE(SUM(opening_qty),0) q FROM batches WHERE item_id=?`).get(id) as { q: number }).q;
      if (moved || after.opening_qty - inBatches > 0) {
        const ob = this.db.prepare(`SELECT id FROM batches WHERE item_id=? AND batch_no='Opening'`).get(id) as { id: number } | undefined;
        const bid = ob?.id ?? Number(this.db.prepare(`INSERT INTO batches (item_id, batch_no, opening_qty) VALUES (?, 'Opening', 0)`).run(id).lastInsertRowid);
        this.db.prepare(`UPDATE batches SET opening_qty=opening_qty+? WHERE id=?`).run(Math.round((after.opening_qty - inBatches) * 1000) / 1000, bid);
        this.db.prepare(`UPDATE inventory SET batch_id=? WHERE item_id=? AND batch_id IS NULL`).run(bid, id);
      }
    }
    if (after.track_batch && patch.opening_qty !== undefined && Number(patch.opening_qty) !== before.opening_qty) {
      const inBatches = (this.db.prepare(`SELECT COALESCE(SUM(opening_qty),0) q FROM batches WHERE item_id=?`).get(id) as { q: number }).q;
      const diff = Math.round((after.opening_qty - inBatches) * 1000) / 1000;
      if (diff) {
        const ob = this.db.prepare(`SELECT id, opening_qty FROM batches WHERE item_id=? AND batch_no='Opening'`).get(id) as { id: number; opening_qty: number } | undefined
          ?? this.db.prepare(`SELECT id, opening_qty FROM batches WHERE item_id=? AND opening_qty>0 ORDER BY id DESC LIMIT 1`).get(id) as { id: number; opening_qty: number } | undefined;
        if (ob && ob.opening_qty + diff >= 0) this.db.prepare(`UPDATE batches SET opening_qty=? WHERE id=?`).run(ob.opening_qty + diff, ob.id);
        else if (!ob && diff > 0) this.db.prepare(`INSERT INTO batches (item_id, batch_no, opening_qty) VALUES (?, 'Opening', ?)`).run(id, diff);
        else fail(`The opening batches of ${after.name} hold ${inBatches}. Lower the batch openings first, or set the opening to at least that.`);
      }
    }
    this.audit('item', id, 'update', { before, patch });
    return this.item(id);
  }

  /** Batches of an item with the quantity left, soonest expiry first (FEFO). */
  batches(itemId: number, asOf = '9999-12-31', excludeVoucher = 0, godownId: number | null = null) {
    // Opening stock sits in the Main Location (godown 1), from the item's opening date.
    const od = (this.db.prepare(`SELECT opening_date FROM items WHERE id=?`).get(itemId) as { opening_date: string | null } | undefined)?.opening_date;
    const op = !od || od <= asOf ? 1 : 0;
    return this.db.prepare(`
      SELECT b.*, (CASE WHEN @op=1 AND (@g IS NULL OR @g=1) THEN b.opening_qty ELSE 0 END) + COALESCE((
        SELECT SUM(iv.direction * (iv.qty + iv.free_qty)) FROM inventory iv JOIN vouchers v ON v.id=iv.voucher_id
        WHERE iv.batch_id=b.id AND v.cancelled=0 AND v.optional=0 AND v.date<=@asOf AND v.id<>@ex AND (@g IS NULL OR COALESCE(iv.godown_id,1)=@g)), 0) AS qty
      FROM batches b WHERE b.item_id=@item ORDER BY COALESCE(b.expiry_date,'9999-12-31'), b.id`).all({ asOf, ex: excludeVoucher, item: itemId, g: godownId, op }) as
      { id: number; batch_no: string; expiry_date: string | null; mfg_date: string | null; mrp: number; qty: number }[];
  }

  private ensureBatch(itemId: number, l: InventoryLineInput): number | null {
    if (l.batchId) return l.batchId;
    if (!l.batchNo) return null;
    if (typeof l.batchNo !== 'string' && typeof l.batchNo !== 'number') fail('The batch number must be text.');
    const existing = this.db.prepare(`SELECT id, expiry_date FROM batches WHERE item_id=? AND batch_no=?`).get(itemId, String(l.batchNo)) as { id: number; expiry_date: string | null } | undefined;
    if (existing) {
      const exp = isoDate(l.expiryDate, `The expiry date of batch ${l.batchNo}`);
      if (exp && existing.expiry_date && exp !== existing.expiry_date) fail(`Batch ${l.batchNo} is already in stock with expiry ${shortDate(existing.expiry_date)}, not ${shortDate(exp)}. Check the expiry, or use a different batch number.`);
      if (exp && !existing.expiry_date) this.db.prepare(`UPDATE batches SET expiry_date=? WHERE id=?`).run(exp, existing.id);
      return existing.id;
    }
    const mfg = isoDate(l.mfgDate, 'The manufacturing date');
    const exp = isoDate(l.expiryDate, `The expiry date of batch ${l.batchNo}`);
    if (mfg && exp && exp < mfg) fail(`Batch ${l.batchNo}: the expiry date ${exp} is before the manufacturing date ${mfg}.`);
    const r = this.db.prepare(`INSERT INTO batches (item_id, batch_no, mfg_date, expiry_date) VALUES (?, ?, ?, ?)`)
      .run(itemId, String(l.batchNo).slice(0, 40), isoDate(l.mfgDate, 'The manufacturing date'), isoDate(l.expiryDate, `The expiry date of batch ${l.batchNo}`));
    return Number(r.lastInsertRowid);
  }

  // ---------- vouchers ----------
  /**
   * The next number of each regular series (sales, receipts, …) for the financial years of the given dates, as
   * "type fy" -> number: what an office PC working without internet continues from (see src/server/offline.ts).
   */
  seriesNext(dates: string[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const date of dates) {
      const fy = financialYear(date).label;
      for (const type of Object.keys(VOUCHER_TYPES) as VoucherType[]) if (!VOUCHER_TYPES[type].memo) out[`${type} ${fy}`] = this.nextNumber(type, date).seq;
    }
    return out;
  }

  nextNumber(type: VoucherType, date: string): { number: string; seq: number } {
    if (!VOUCHER_TYPES[type] || !Object.prototype.hasOwnProperty.call(VOUCHER_TYPES, type)) fail(`Unknown voucher type ${type}.`);
    const fy = financialYear(date);
    let seq = lastSeq(this.db, type, fy.start) + 1;
    const taken = this.db.prepare(`SELECT 1 FROM vouchers WHERE type=? AND number=?`);
    const make = (n: number) => `${VOUCHER_TYPES[type].prefix}/${fy.label}/${n}`;
    // A number typed by hand may already sit ahead of the series: skip over it instead of getting stuck.
    while (taken.get(type, make(seq))) seq++;
    return { number: make(seq), seq };
  }

  /** Vouchers on or before the lock date (a month whose GST returns are filed) are not made, changed or removed. */
  assertOpen(date: unknown, what: string) {
    const lock = this.company().lock_upto;
    if (lock && typeof date === 'string' && date <= lock) {
      const e = new BooksError(`The books are locked up to ${shortDate(lock)}, as the GST returns for that period are filed, so ${what} dated ${shortDate(date)} cannot be made or changed. An Owner or Manager can move the lock date in Company settings (F3) if a correction is really needed.`);
      e.code = 'locked';
      throw e;
    }
  }

  createVoucher(input: VoucherInput) {
    this.assertOpen(input?.date, 'a voucher');
    return this.db.transaction(() => {
      const key = typeof input?.clientKey === 'string' ? input.clientKey.slice(0, 64) : '';
      if (key) {
        const done = this.db.prepare(`SELECT id FROM vouchers WHERE client_key=?`).get(key) as { id: number } | undefined;
        if (done) return this.voucher(done.id); // the same save arriving twice
      }
      const touched = this.lineItemIds(input);
      const since = typeof input?.date === 'string' ? input.date : undefined;
      const before = this.stockLows(touched, since);
      const v = this.writeVoucher(input, null);
      this.assertStockKept(before, touched, `With ${v.number},`, since);
      if (key) this.db.prepare(`UPDATE vouchers SET client_key=? WHERE id=?`).run(key, v.id);
      return this.voucher(v.id);
    })();
  }

  updateVoucher(id: number, input: VoucherInput & { rev?: number }) {
    return this.db.transaction(() => {
      if (!this.db.prepare(`SELECT 1 FROM vouchers WHERE id=?`).get(id)) fail('This voucher is no longer in the books: someone else deleted it. Press Esc to leave it.');
      const before = this.voucher(id);
      this.assertOpen(before.date, before.number);
      this.assertOpen(input?.date, before.number);
      if (before.cancelled) fail('A cancelled voucher cannot be changed.');
      // Two PCs with the same voucher open: the second save must not quietly undo the first.
      if (input.rev !== undefined && input.rev !== null && Number(input.rev) !== before.rev) {
        fail(`${before.number} was changed by someone else after you opened it. Press Esc and open it again to see the change, then make yours.`);
      }
      const touched = [...this.itemsOf(id), ...this.lineItemIds(input)];
      const since = typeof input?.date === 'string' && input.date < before.date ? input.date : before.date;
      const lows = this.stockLows(touched, since);
      const v = this.writeVoucher({ ...input, type: before.type as VoucherType }, before);
      this.assertStockKept(lows, touched, `After this change to ${before.number},`, since);
      return v;
    })();
  }

  /** Bills of other vouchers that settle the bills this voucher raised (receipts against an invoice, etc.). */
  private dependants(v: { id: number; number: string; party_id: number | null }) {
    const own = this.db.prepare(`SELECT ledger_id, ref FROM bills WHERE voucher_id=? AND kind='new'`).all(v.id) as { ledger_id: number; ref: string }[];
    const found: { number: string; ref: string }[] = [];
    for (const b of own) {
      const rows = this.db.prepare(`
        SELECT DISTINCT v2.number FROM bills b JOIN vouchers v2 ON v2.id=b.voucher_id
        WHERE b.ledger_id=? AND b.ref=? AND b.kind='agst' AND b.voucher_id<>? AND v2.cancelled=0 AND v2.optional=0`).all(b.ledger_id, b.ref, v.id) as { number: string }[];
      for (const r of rows) found.push({ number: r.number, ref: b.ref });
    }
    return { own, found };
  }

  cancelVoucher(id: number) {
    return this.db.transaction(() => {
      const v = this.voucher(id);
      this.assertOpen(v.date, v.number);
      if (v.cancelled) fail(`${v.number} is already cancelled.`);
      const dep = this.dependants(v);
      if (dep.found.length) {
        fail(`${v.number} cannot be cancelled: ${[...new Set(dep.found.map((d) => d.number))].join(', ')} ${dep.found.length > 1 ? 'are' : 'is'} set against it. Alter or cancel ${dep.found.length > 1 ? 'those' : 'that'} first.`);
      }
      this.checkLinks(v);
      const touched = this.itemsOf(id);
      const lows = this.stockLows(touched, v.date);
      if (!v.optional) this.checkStockWithout(v);
      this.db.prepare(`UPDATE vouchers SET cancelled=1, updated_at=datetime('now') WHERE id=?`).run(id);
      this.assertStockKept(lows, touched, `Without ${v.number},`, v.date);
      if (v.bounce_of) this.db.prepare(`UPDATE vouchers SET bounced_by=NULL WHERE id=?`).run(v.bounce_of);
      this.db.prepare(`DELETE FROM bills WHERE voucher_id=?`).run(id);
      this.audit('voucher', id, 'cancel', v);
      return this.voucher(id);
    })();
  }

  /** Deletes a voucher for good (Tally's Alt+D). The edit log keeps a full copy, and GSTR-1 Table 13
   *  still counts the missing number. A cancel (Alt+X) is usually better for sales bills. */
  deleteVoucher(id: number) {
    return this.db.transaction(() => {
      const v = this.voucher(id);
      this.assertOpen(v.date, v.number);
      const dep = this.dependants(v);
      if (dep.found.length) {
        fail(`${v.number} cannot be deleted: ${[...new Set(dep.found.map((d) => d.number))].join(', ')} ${dep.found.length > 1 ? 'are' : 'is'} set against it. Alter or delete ${dep.found.length > 1 ? 'those' : 'that'} first.`);
      }
      this.checkLinks(v);
      if (!v.cancelled && !v.optional) this.checkStockWithout(v);
      if ((v as unknown as { ewb_no?: string }).ewb_no && !v.cancelled) fail(`${v.number} has an e-Way Bill (${(v as unknown as { ewb_no?: string }).ewb_no}). Cancel the e-Way Bill on the portal and then cancel this voucher (Alt+X) instead.`);
      this.audit('voucher', id, 'delete', v);
      const touched = this.itemsOf(id);
      const lows = this.stockLows(touched, v.date);
      for (const t of ['entries', 'inventory', 'bills', 'tax_lines', 'voucher_charges']) this.db.prepare(`DELETE FROM ${t} WHERE voucher_id=?`).run(id);
      this.assertStockKept(lows, touched, `Without ${v.number},`, v.date);
      this.db.prepare(`DELETE FROM vouchers WHERE id=?`).run(id);
      if (v.bounce_of) this.db.prepare(`UPDATE vouchers SET bounced_by=NULL WHERE id=?`).run(v.bounce_of);
      this.db.prepare(`UPDATE vouchers SET against_id=NULL WHERE against_id=?`).run(id);
      // A batch that only this voucher brought in goes too.
      this.db.prepare(`DELETE FROM batches WHERE opening_qty=0 AND NOT EXISTS (SELECT 1 FROM inventory iv WHERE iv.batch_id=batches.id)`).run();
      return { ok: true, number: v.number };
    })();
  }

  /** A voucher that another one is made against (an order or note that was billed), or a receipt whose cheque bounced, stays. */
  private checkLinks(v: { id: number; number: string; bounced_by?: unknown }) {
    const f = this.db.prepare(`SELECT number FROM vouchers WHERE against_id=? AND cancelled=0`).get(v.id) as { number: string } | undefined;
    if (f) fail(`${f.number} is made against ${v.number}. Cancel or alter ${f.number} first.`);
    if (v.bounced_by) fail(`The cheque in ${v.number} bounced. Delete the bounce entry first.`);
  }

  /**
   * Cheque bounce: a journal that puts the receipt back (Dr party, Cr bank) and reopens the bills it settled.
   * Bank charges for the bounce, if any, are a separate payment.
   */
  bounceCheque(id: number, input: { date?: string; narration?: string } = {}) {
    return this.db.transaction(() => {
      const r = this.voucher(id);
      if (r.type !== 'receipt') fail('Only a receipt can bounce.');
      if (r.cancelled || r.optional) fail(`${r.number} is cancelled or optional.`);
      if (r.bounced_by) fail(`${r.number} is already marked as bounced.`);
      const date = isoDate(input.date, 'The bounce date') ?? r.date;
      if (date < r.date) fail('The bounce date cannot be before the receipt.');
      this.assertOpen(date, 'the bounce entry');
      const entries = (r.entries as { ledger_id: number; amount: number }[]).map((e) => ({ ledger_id: e.ledger_id, amount: -e.amount }));
      const no = this.nextNumber('journal', date);
      const text = String(input.narration ?? '').slice(0, 500) || `Cheque ${r.cheque_no || ''} in ${r.number} bounced`.replace('  ', ' ');
      const row = this.db.prepare(`INSERT INTO vouchers (type, number, seq, date, narration, party_id, account_id, total, bounce_of, cheque_no, bank_name)
        VALUES ('journal', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(no.number, no.seq, date, text, r.party_id, r.account_id, r.total, r.id, r.cheque_no ?? '', r.bank_name ?? '');
      const jid = Number(row.lastInsertRowid);
      const insE = this.db.prepare(`INSERT INTO entries (voucher_id, ledger_id, amount) VALUES (?, ?, ?)`);
      for (const e of entries) insE.run(jid, e.ledger_id, e.amount);
      // The bills the receipt settled become pending again.
      for (const b of r.bills as { ledger_id: number; ref: string; kind: string; amount: number }[]) {
        this.db.prepare(`INSERT INTO bills (voucher_id, ledger_id, ref, kind, amount, date, due_date) VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .run(jid, b.ledger_id, b.ref, b.kind === 'onacc' ? 'onacc' : 'agst', -b.amount, date, date);
      }
      this.db.prepare(`UPDATE vouchers SET bounced_by=? WHERE id=?`).run(jid, r.id);
      this.audit('voucher', jid, 'bounce', { receipt: r.number });
      return this.voucher(jid);
    })();
  }

  /**
   * Bank reconciliation: the date the bank shows the entry (blank = not yet cleared). Allowed on a voucher in a locked
   * period, as in Tally: a cheque written in March clears in April, after March's returns are filed. It changes no
   * amount, tax or return; only the bank date the reconciliation shows.
   */
  setBankDate(id: number, date: unknown) {
    const v = this.voucher(id);
    const d = isoDate(date, 'The bank date');
    if (d && d < v.date) fail('The bank date cannot be before the voucher date.');
    if (d && d > addDays(v.date, 400)) fail(`The bank date ${shortDate(d)} is more than a year after the voucher (${shortDate(v.date)}). Check the year.`);
    const bank = this.db.prepare(`
      WITH RECURSIVE g(id) AS (SELECT id FROM groups WHERE name IN ('Bank Accounts', 'Bank OD A/c') UNION SELECT c.id FROM groups c JOIN g ON c.parent_id=g.id)
      SELECT 1 FROM entries e JOIN ledgers l ON l.id=e.ledger_id WHERE e.voucher_id=? AND l.group_id IN (SELECT id FROM g) LIMIT 1`).get(id);
    if (!bank) fail(`${v.number} does not touch a bank account, so it has no bank date.`);
    this.db.prepare(`UPDATE vouchers SET bank_date=? WHERE id=?`).run(d, id);
    this.audit('voucher', id, 'bank-date', { date: d });
    return { id, bank_date: d };
  }


  /**
   * The lowest stock an item reaches on any day (overall, in each godown and in each batch), with the first day it
   * goes below zero. Used before and after a change: a change may not make stock go below zero on ANY date,
   * not just on the voucher's own date or at year end (a back-dated sale, or a purchase altered after its goods were sold).
   */
  /**
   * The lowest stock of each item (and of each godown and batch of it) on any day from `since` on. Days before it
   * cannot change, so they are not read: the stock on the first of since's month comes from the monthly totals.
   */
  private stockLows(itemIds: Iterable<number>, since = '0000-01-01') {
    const lows = new Map<string, { min: number; date: string; what: string }>();
    const note = (key: string, min: number, date: string, what: string) => lows.set(key, { min, date, what });
    const from = /^\d{4}-\d{2}-\d{2}$/.test(since) && since > '0001-01-01' ? `${monthOf(since)}-01` : '0000-01-01';
    for (const itemId of new Set(itemIds)) {
      const item = this.db.prepare(`SELECT id, name, opening_qty, opening_date FROM items WHERE id=?`).get(itemId) as { id: number; name: string; opening_qty: number; opening_date: string | null } | undefined;
      if (!item) continue;
      const runs = (partition: string, select: string) => this.db.prepare(`
        SELECT k, date, SUM(delta) OVER (PARTITION BY k ORDER BY date) AS run FROM (
          SELECT ${select} AS k, v.date, SUM(iv.direction * (iv.qty + iv.free_qty)) AS delta
          FROM inventory iv JOIN vouchers v ON v.id=iv.voucher_id
          WHERE iv.item_id=? AND iv.date>=? AND v.cancelled=0 AND v.optional=0 AND iv.direction<>0 ${partition}
          GROUP BY k, v.date)`).all(itemId, from) as { k: number | string; date: string; run: number }[];
      const scan = (rows: { k: number | string; date: string; run: number }[], base: Map<number, number>, opening: (k: number | string) => number, label: (k: number | string) => string, prefix: string) => {
        const seen = new Set<string>();
        for (const r of rows) {
          const key = `${prefix}|${itemId}|${r.k}`;
          // Opening stock is there only from its own date: goods sold before it was counted would go below zero.
          const q = Math.round(((!item.opening_date || r.date >= item.opening_date ? opening(r.k) : 0) + (base.get(Number(r.k)) ?? 0) + r.run) * 1000) / 1000;
          const cur = lows.get(key);
          if (!seen.has(key)) { seen.add(key); note(key, Math.min(0, q), q < 0 ? r.date : '', label(r.k)); continue; }
          if (cur && q < cur.min) note(key, q, cur.date || r.date, label(r.k));
        }
      };
      const before = (by: 'item' | 'godown' | 'batch') => (from > '0000-01-01' ? stockBefore(this.db, itemId, monthOf(from), by) : new Map<number, number>());
      scan(runs('', '0'), before('item'), () => item.opening_qty, () => item.name, 'i');
      scan(runs('', 'COALESCE(iv.godown_id,1)'), before('godown'), (g) => (Number(g) === 1 ? item.opening_qty : 0), (g) => `${item.name} in ${this.godownName(Number(g))}`, 'g');
      const bOpen = new Map((this.db.prepare(`SELECT id, batch_no, opening_qty FROM batches WHERE item_id=?`).all(itemId) as { id: number; batch_no: string; opening_qty: number }[]).map((b) => [b.id, b]));
      scan(runs('AND iv.batch_id IS NOT NULL', 'iv.batch_id'), before('batch'), (b) => bOpen.get(Number(b))?.opening_qty ?? 0, (b) => `batch ${bOpen.get(Number(b))?.batch_no ?? b} of ${item.name}`, 'b');
    }
    return lows;
  }

  /** Fails when a change made stock go below zero on some date where it did not before. */
  private assertStockKept(before: Map<string, { min: number; date: string; what: string }>, itemIds: Iterable<number>, why: string, since?: string) {
    if (this.company().allow_negative_stock) return;
    for (const [key, now] of this.stockLows(itemIds, since)) {
      const was = before.get(key)?.min ?? 0;
      if (now.min < -1e-9 && now.min < was - 1e-9) {
        fail(`${why} the stock of ${now.what} would go below zero on ${shortDate(now.date)} (${now.min}), because other vouchers take it out. Check the dates and quantities.`);
      }
    }
  }

  private lineItemIds(input: VoucherInput): number[] {
    const lines = Array.isArray(input?.lines) ? input.lines : [];
    return lines.map((l) => Number((l as { itemId?: unknown })?.itemId)).filter((n) => Number.isInteger(n) && n > 0);
  }

  private itemsOf(voucherId: number) {
    return (this.db.prepare(`SELECT DISTINCT item_id FROM inventory WHERE voucher_id=?`).all(voucherId) as { item_id: number }[]).map((r) => r.item_id);
  }

  /** Taking out a purchase (or other stock coming in) must not leave later bills selling stock that is not there. */
  private checkStockWithout(v: { id: number; number: string }) {
    if (this.company().allow_negative_stock) return;
    const inward = this.db.prepare(`SELECT DISTINCT item_id, batch_id, COALESCE(godown_id,1) AS godown_id FROM inventory WHERE voucher_id=? AND direction=1`).all(v.id) as { item_id: number; batch_id: number | null; godown_id: number }[];
    for (const l of inward) {
      if (this.stockOf(l.item_id, '9999-12-31', v.id) < 0) fail(`Without ${v.number}, the stock of ${this.item(l.item_id).name} would go below zero, because later bills sold it. Alter those bills first.`);
      if (this.stockOf(l.item_id, '9999-12-31', v.id, l.godown_id) < 0) fail(`Without ${v.number}, the stock of ${this.item(l.item_id).name} in its godown would go below zero, because later vouchers took it out.`);
      if (l.batch_id) {
        const b = this.batches(l.item_id, '9999-12-31', v.id).find((x) => x.id === l.batch_id);
        if (b && b.qty < 0) fail(`Without ${v.number}, batch ${b.batch_no} of ${this.item(l.item_id).name} would go below zero, because later bills sold from it.`);
      }
    }
  }

  /** Stock Journal and Physical Stock lines. Stock Journal: each line goes 'in' or 'out' (damage written off,
   *  stock moved or repacked). Physical Stock: each line is the counted quantity, and the difference is posted. */
  private stockLines(type: VoucherType, input: VoucherInput, excludeId: number, out: Record<string, unknown>[], allowNegative: number) {
    const lines = Array.isArray(input.lines) ? input.lines : [];
    if (!lines.length) fail('Add at least one item.');
    if (lines.length > 500) fail('A voucher can have at most 500 item lines.');
    const take = new Map<string, number>();
    let total = 0;
    let gid = 1;
    const push = (item: Item, batchId: number | null, qty: number, rate: number, direction: 1 | -1) => {
      const value = Math.round(qty * rate);
      out.push({ line_no: out.length + 1, item_id: item.id, batch_id: batchId, qty, free_qty: 0, rate, discount_pct: 0, gst_rate: 0, taxable: value, cgst: 0, sgst: 0, igst: 0, direction, godown_id: gid === 1 ? null : gid, alt_qty: null, base_taxable: null });
      if (direction < 0) take.set(`${item.id}|${gid}`, (take.get(`${item.id}|${gid}`) ?? 0) + qty);
      total += value;
    };
    for (const l of lines as (InventoryLineInput & { direction?: string })[]) {
      if (!l || typeof l !== 'object') fail('An item line is empty.');
      const item = this.item(num(l.itemId, 'item'));
      gid = this.godownId(l.godownId);
      const qty = num(l.qty, 'quantity');
      if (qty < 0 || qty > 1e7) fail(`Enter a quantity for ${item.name}.`);
      const rate = l.rate === undefined || l.rate === null ? (item.purchase_rate || (item.opening_qty ? Math.round(item.opening_value / item.opening_qty) : 0)) : num(l.rate, 'rate');
      if (!(rate >= 0) || rate > 1e11) fail(`Enter a rate for ${item.name}.`);
      if (type === 'physical_stock' && l.direction === undefined) {
        // Counted stock: post the difference from what the books say.
        let batchId: number | null = null;
        let booked: number;
        if (item.track_batch && (l.batchId || l.batchNo)) {
          batchId = l.batchId ? this.ownBatch(item.id, l.batchId) : this.ensureBatch(item.id, l);
          booked = this.batches(item.id, input.date, excludeId, gid).find((b) => b.id === batchId)?.qty ?? 0;
        } else {
          if (item.track_batch) fail(`Choose the batch you counted for ${item.name}.`);
          booked = this.stockOf(item.id, input.date, excludeId, gid);
        }
        const diff = Math.round((qty - booked) * 1000) / 1000;
        if (diff) push(item, batchId, Math.abs(diff), rate, diff > 0 ? 1 : -1);
        continue;
      }
      if (!(qty > 0)) fail(`Enter a quantity for ${item.name}.`);
      const dir = l.direction === 'in' ? 1 : l.direction === 'out' ? -1 : fail(`Say whether ${item.name} goes in or out.`);
      if (!item.track_batch) { push(item, null, qty, rate, dir); continue; }
      if (dir > 0) {
        const bid = l.batchId ? this.ownBatch(item.id, l.batchId) : this.ensureBatch(item.id, l);
        if (!bid) fail(`Enter a batch number for ${item.name}.`);
        push(item, bid, qty, rate, 1);
      } else if (l.batchId) {
        push(item, this.ownBatch(item.id, l.batchId), qty, rate, -1);
      } else {
        // Damaged or expired stock may come from expired batches too, so take the soonest-expiring first.
        let left = qty;
        for (const b of this.batches(item.id, input.date, excludeId, gid)) {
          if (left <= 0) break;
          const q = Math.min(left, b.qty);
          if (q > 0) { push(item, b.id, q, rate, -1); left -= q; }
        }
        if (left > 1e-9) {
          if (!allowNegative) fail(`Not enough stock of ${item.name} in its batches.`);
          push(item, null, left, rate, -1);
        }
      }
    }
    if (!out.length) fail('The counted stock matches the books, so there is nothing to post.');
    if (!allowNegative) {
      for (const [key, need] of take) {
        const [itemId, g] = key.split('|').map(Number);
        const have = this.stockOf(itemId, input.date, excludeId, g);
        if (need > have + 1e-9) fail(`Not enough stock of ${this.item(itemId).name}${g !== 1 ? ` in ${this.godownName(g)}` : ''}: ${have} in stock on ${shortDate(input.date)}, this voucher takes out ${need}.`);
      }
    }
    return { total, party_id: null, account_id: null };
  }

  private godownName(id: number) {
    return (this.db.prepare(`SELECT name FROM godowns WHERE id=?`).get(id) as { name: string } | undefined)?.name ?? 'the godown';
  }

  /** Stock of an item on a date, leaving out one voucher (the one being altered). */
  stockOf(itemId: number, date: string, excludeVoucher = 0, godownId: number | null = null): number {
    const item = this.item(itemId);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail('Enter a valid date.');
    // Months before the date's month from the totals, that month's own days from the vouchers.
    const from = `${monthOf(date)}-01`;
    const base = stockBefore(this.db, itemId, monthOf(date), godownId === null ? 'item' : 'godown').get(godownId ?? 0) ?? 0;
    const sum = (where: string) => (this.db.prepare(`
      SELECT COALESCE(SUM(iv.direction * (iv.qty + iv.free_qty)), 0) q FROM inventory iv JOIN vouchers v ON v.id=iv.voucher_id
      WHERE iv.item_id=@item AND v.cancelled=0 AND v.optional=0 AND (@g IS NULL OR COALESCE(iv.godown_id,1)=@g) AND ${where}`)
      .get({ item: itemId, date, from, ex: excludeVoucher, g: godownId }) as { q: number }).q;
    const r = { q: base + sum(`iv.date BETWEEN @from AND @date AND v.date<=@date AND v.id<>@ex`) - (excludeVoucher ? sum(`iv.voucher_id=@ex AND v.date<@from`) : 0) };
    const opening = (godownId === null || godownId === 1) && (!item.opening_date || item.opening_date <= date) ? item.opening_qty : 0;
    return Math.round((opening + r.q) * 1000) / 1000;
  }

  private writeVoucher(input: VoucherInput, existing: ReturnType<Books['voucher']> | null) {
    if (!input || typeof input !== 'object') fail('The voucher is empty.');
    const type = input.type;
    if (typeof type !== 'string' || !Object.prototype.hasOwnProperty.call(VOUCHER_TYPES, type)) fail(`Unknown voucher type ${String(type)}.`);
    if (typeof input.date !== 'string' || !isoDate(input.date, 'The date')) fail('Enter a valid date.');
    for (const k of ['number', 'narration', 'refNo', 'vehicleNo', 'transporterName', 'transporterId', 'ewbNo', 'againstRef', 'chequeNo', 'bankName'] as const) {
      if (input[k] !== undefined && input[k] !== null && typeof input[k] !== 'string') fail(`${k} must be text.`);
    }
    if ((input.narration ?? '').length > 2000) fail('The narration is too long (2000 characters at most).');
    const company = this.company();
    if (input.date < company.books_from) fail(`The date is before the books begin (${company.books_from}).`);
    // Post-dated entries are fine, but not years ahead: that is a typing slip (2099 for 2026).
    if (input.date > addDays(todayISO(), 366)) fail(`The date ${shortDate(input.date)} is more than a year ahead. Check the year.`);
    const excludeId = existing?.id ?? 0;
    const vt = VOUCHER_TYPES[type];
    // Memorandum and Reversing Journal never touch the books; any other voucher can be saved as Optional (Ctrl+L).
    const memo = !!vt.memo;
    const optional = memo || input.optional === true;
    const wasOptional = !!(existing as { optional?: number } | null)?.optional;

    let numbering: { number: string; seq: number };
    const sameFy = existing && financialYear(existing.date).label === financialYear(input.date).label;
    const typed = input.number?.trim();
    if (optional && !memo) {
      // Optional vouchers take their own series, so the real series (and GSTR-1 Table 13) has no gaps.
      if (existing && wasOptional && sameFy) numbering = { number: typed || existing.number, seq: 0 };
      else {
        const fy = financialYear(input.date).label;
        let n = 1;
        const taken = this.db.prepare(`SELECT 1 FROM vouchers WHERE type=? AND number=?`);
        while (taken.get(type, `OPT/${fy}/${n}`)) n++;
        numbering = { number: `OPT/${fy}/${n}`, seq: 0 };
      }
    } else if (existing && sameFy && !(wasOptional && !memo)) numbering = { number: typed || existing.number, seq: existing.seq };
    else {
      // New voucher, one moved into another financial year, or an optional one made regular: next number of the series.
      numbering = this.nextNumber(type, input.date);
      // A number typed in another form (or an older office PC's offline series, SX/…) is not part of the regular series:
      // it must not use up the series' next number, or the series would have a gap.
      if (typed && (!existing || typed !== existing.number) && !typed.startsWith('OPT/') && typed !== numbering.number) numbering = { number: typed, seq: 0 };
      // An optional bill made regular keeps a regular number it already holds (one printed on the office PC and
      // given to the customer), as long as no other bill has it: no gap in the series, and the paper matches the books.
      if (existing && wasOptional && !memo && sameFy) {
        const held = regularNumber(type, existing.number);
        if (held && held.fy === financialYear(input.date).label && (!typed || typed === existing.number)
          && !this.db.prepare(`SELECT 1 FROM vouchers WHERE type=? AND number=? COLLATE NOCASE AND id<>?`).get(type, existing.number, existing.id)) numbering = { number: existing.number, seq: held.n };
      }
    }
    // A number typed in the regular form belongs to its own financial year's series.
    {
      const k = !optional && numbering.seq === 0 ? regularNumber(type, numbering.number) : null;
      if (k && k.fy !== financialYear(input.date).label) fail(`${numbering.number} is a number of the ${k.fy} series, but the date is in ${financialYear(input.date).label}.`);
    }
    if (numbering.number.length > 40) fail('The voucher number is too long.');
    if (type === 'sales' && !optional && numbering.number.length > 16) fail('A GST invoice number can have at most 16 characters.');
    if (type === 'sales' && !/^[A-Za-z0-9/-]+$/.test(numbering.number)) fail('A GST invoice number may use only letters, digits, / and -.');
    // GST treats S/1 and s/1 as the same invoice number.
    const clash = this.db.prepare(`SELECT id FROM vouchers WHERE type=? AND number=? COLLATE NOCASE AND id<>?`).get(type, numbering.number, excludeId);
    if (clash) fail(`${vt.label} number ${numbering.number} is already used.`);

    const entries: { ledgerId: number; amount: number }[] = [];
    let bills: { ledgerId: number; ref: string; kind: 'new' | 'agst' | 'onacc'; amount: number; due: string }[] = [];
    const invLines: Record<string, unknown>[] = [];
    const taxRows: Record<string, unknown>[] = [];
    const chargeRows: Record<string, unknown>[] = [];
    let header: Record<string, unknown> = { taxable: 0, cgst: 0, sgst: 0, igst: 0, round_off: 0, total: 0, intra: 1, place_of_supply: null, charges: 0 };
    let snapshot = { gstin: '', state: '' };
    let mode: 'item' | 'accounting' = 'item';
    let againstId: number | null = null;

    /** Checks a settlement against a pending bill of the party and returns it, or fails with a clear message. */
    const pendingFor = (ledgerId: number, ref: string) => {
      // Opening bills (and bills brought in from Tally) have no voucher, so they always count.
      const row = this.db.prepare(`SELECT COALESCE(SUM(amount),0) p, SUM(kind='new') n, MIN(CASE WHEN kind='new' THEN date END) d FROM bills WHERE ledger_id=? AND ref=? AND COALESCE(voucher_id,-1)<>?`)
        .get(ledgerId, ref, excludeId) as { p: number; n: number; d: string | null };
      if (row.n && row.d && row.d > input.date) fail(`Bill ${ref} is dated ${row.d}, after this voucher. A payment made before the bill goes on account (or as an advance).`);
      return row;
    };

    if (vt.stock) {
      header = { ...header, ...this.stockLines(type, input, excludeId, invLines, company.allow_negative_stock) };
    } else if (vt.inventory) {
      const party = this.ledger(input.partyId == null || (input.partyId as unknown) === '' ? fail('Choose the party (customer or supplier).') : num(input.partyId, 'party'));
      mode = input.mode === 'accounting' ? 'accounting' : 'item';
      if (mode === 'accounting' && !vt.books) fail(`A ${vt.label} always has items.`);
      const account = vt.books && mode === 'item'
        ? this.ledger(input.accountId ?? this.defaultAccount(type === 'sales' || type === 'credit_note' ? 'sales' : 'purchase')?.id ?? fail('Choose the sales or purchase ledger.'))
        : null;
      if (account && account.id === party.id) fail('The party and the sales/purchase ledger cannot be the same.');
      // The party is a customer, supplier, cash or bank; the sales ledger is under Sales Accounts and the purchase
      // ledger under Purchase Accounts (or an expense or fixed asset bought). A tax ledger or Capital cannot be either.
      if (!this.groupPath(party.group_id).some((g) => PARTY_GROUPS.includes(g))) fail(`${party.name} cannot be the party on a ${vt.label}: choose a customer, supplier, cash or bank ledger.`);
      if (account) {
        const path = this.groupPath(account.group_id);
        const ok = type === 'sales' || type === 'credit_note' ? path.includes('Sales Accounts')
          : path.some((g) => ['Purchase Accounts', 'Fixed Assets', 'Direct Expenses', 'Indirect Expenses'].includes(g));
        if (!ok) fail(`${account.name} cannot be the ${type === 'sales' || type === 'credit_note' ? 'sales' : 'purchase'} ledger: choose a ledger under ${type === 'sales' || type === 'credit_note' ? 'Sales Accounts' : 'Purchase Accounts'}.`);
      }
      // Altering a bill for the same party keeps the place of supply and GSTIN it was made with (as Tally keeps them
      // in the voucher): a party that moved state later does not turn an old bill's CGST/SGST into IGST.
      const keepParty = !!existing && existing.party_id === party.id && !!(existing as { party_state?: string }).party_state && (input as { refreshParty?: unknown }).refreshParty !== true;
      const pos = keepParty ? String((existing as { party_state?: string }).party_state) : (party.state_code || company.state_code);
      const intra = isIntraState(company.state_code, pos);
      const outward = ['sales', 'debit_note', 'sales_order', 'rejection_out', 'delivery_note'].includes(type);
      const purchaseSide = ['purchase', 'debit_note', 'purchase_order', 'rejection_in', 'receipt_note'].includes(type);
      const keptGstin = keepParty ? String((existing as { party_gstin?: string }).party_gstin ?? '') : null;
      const registered = isValidGstin(keptGstin ?? party.gstin ?? '');
      snapshot = { gstin: registered ? (keptGstin ?? party.gstin) : '', state: pos };

      // Made against an order, a delivery/receipt note or a rejection: goods that already moved do not move again.
      let move: number = vt.move;
      // The goods a delivery/receipt note or rejection moved: the bill or note made against it must be for those goods.
      let noteQty: Map<number, number> | null = null;
      let noteNumber = '';
      if (input.againstId !== undefined && input.againstId !== null && (input.againstId as unknown) !== '') {
        const src = this.db.prepare(`SELECT id, type, number, party_id, cancelled, optional FROM vouchers WHERE id=?`).get(num(input.againstId, 'order or note')) as
          { id: number; type: VoucherType; number: string; party_id: number; cancelled: number; optional: number } | undefined;
        if (!src || src.cancelled || src.optional) fail('The order or note this is made against was not found, or is cancelled.');
        if (!(FOLLOWS[type] ?? []).includes(src!.type)) fail(`A ${vt.label} cannot be made against a ${VOUCHER_TYPES[src!.type].label}.`);
        if (src!.party_id !== party.id) fail(`${src!.number} is for a different party.`);
        if (src!.type !== 'sales_order' && src!.type !== 'purchase_order') {
          const used = this.db.prepare(`SELECT number FROM vouchers WHERE against_id=? AND cancelled=0 AND optional=0 AND id<>?`).get(src!.id, excludeId) as { number: string } | undefined;
          if (used && !optional) fail(`${src!.number} is already billed in ${used.number}.`);
          move = 0;
          noteQty = new Map();
          for (const r of this.db.prepare(`SELECT item_id, SUM(qty + free_qty) q FROM inventory WHERE voucher_id=? GROUP BY item_id`).all(src!.id) as { item_id: number; q: number }[]) noteQty.set(r.item_id, r.q);
          noteNumber = src!.number;
        }
        againstId = src!.id;
      }

      // Credit/debit notes against a bill keep that bill's GST rates (rates change; a return is taxed as originally billed).
      const originalRates = new Map<number, number>();
      const originalHsn = new Map<number, string>();
      const againstRef = input.againstRef?.trim();
      if ((type === 'credit_note' || type === 'debit_note') && againstRef) {
        const orig = this.db.prepare(`
          SELECT gl.item_id, gl.gst_rate, gl.hsn FROM gst_lines gl JOIN vouchers v ON v.id=gl.voucher_id
          JOIN bills b ON b.voucher_id=v.id AND b.kind='new' AND b.ref=? AND b.ledger_id=?
          WHERE v.cancelled=0 AND v.optional=0`).all(againstRef, party.id) as { item_id: number | null; gst_rate: number; hsn: string }[];
        // A return on a bill made while the party was unregistered stays B2C in the returns, even if it registers later.
        const origBill = this.db.prepare(`SELECT v.party_gstin FROM vouchers v JOIN bills b ON b.voucher_id=v.id AND b.kind='new' AND b.ref=? AND b.ledger_id=?
          WHERE v.cancelled=0 AND v.optional=0 LIMIT 1`).get(againstRef, party.id) as { party_gstin: string } | undefined;
        if (origBill && !origBill.party_gstin) snapshot = { ...snapshot, gstin: '' };
        for (const o of orig) {
          if (o.item_id) originalRates.set(o.item_id, o.gst_rate);
          if (o.hsn && !originalHsn.has(o.gst_rate)) originalHsn.set(o.gst_rate, o.hsn);
        }
      }

      // Extra ledgers on the bill (freight, packing, discount, TCS).
      const charges = Array.isArray(input.charges) ? input.charges : [];
      if (charges.length && !vt.books) fail(`A ${vt.label} has no extra ledgers; add them on the bill.`);
      if (charges.length > 20) fail('A bill can have at most 20 extra ledgers.');
      const chargeLedgers = charges.map((c) => {
        if (!c || typeof c !== 'object') fail('An extra ledger line is empty.');
        const l = this.ledger(num(c.ledgerId, 'ledger'));
        const amount = num(c.amount, 'amount');
        if (!Number.isInteger(amount) || !amount || Math.abs(amount) > 1e13) fail(`Enter the amount for ${l.name} in whole paise.`);
        if (l.id === party.id || l.id === account?.id) fail(`${l.name} is already on this bill.`);
        if (l.tax_kind === 'cgst' || l.tax_kind === 'sgst' || l.tax_kind === 'igst' || l.tax_kind === 'roundoff') fail(`${l.name} is calculated by Stockwell; do not add it by hand.`);
        // A customer's or supplier's ledger keeps bills: it is never an extra line on someone else's bill.
        if (this.isBillWise(l.id)) fail(`${l.name} is a customer or supplier, so it cannot be an extra ledger on a bill.`);
        return { ledger: l, amount };
      });
      let roundOff: number | null = null;
      if (input.roundOff !== undefined && input.roundOff !== null && (input.roundOff as unknown) !== '') {
        if (!vt.books) fail(`A ${vt.label} has no round off.`);
        roundOff = num(input.roundOff, 'round off');
        if (!Number.isInteger(roundOff) || Math.abs(roundOff) > 1000) fail('Round off can be at most ₹10 either way.');
      }

      type Prepared = { item: Item | null; mrp?: number | null; ledger?: Ledger; qty: number; free: number; rate: number; disc: number; gstRate: number; batchId: number | null; godownId: number; altQty: number | null; hsn?: string; taxability?: string };
      const prepared: Prepared[] = [];
      if (mode === 'accounting') {
        const tl = Array.isArray(input.taxLines) ? input.taxLines : [];
        if (!tl.length) fail('Add at least one ledger line.');
        if (tl.length > 100) fail('A voucher can have at most 100 ledger lines.');
        for (const t of tl) {
          if (!t || typeof t !== 'object') fail('A ledger line is empty.');
          const l = this.ledger(num(t.ledgerId, 'ledger'));
          if (l.id === party.id) fail('The party cannot also be a ledger line.');
          if (['cgst', 'sgst', 'igst', 'roundoff'].includes(l.tax_kind ?? '')) fail(`${l.name} is calculated by Stockwell; do not add it by hand.`);
          if (this.groupPath(l.group_id).some((g) => PARTY_GROUPS.includes(g))) fail(`${l.name} is a party, cash or bank ledger, so it cannot be a line of a bill. Choose a sales, purchase, income or expense ledger.`);
          const amount = num(t.amount, 'amount');
          if (!Number.isInteger(amount) || amount <= 0 || amount > 1e13) fail(`Enter the amount for ${l.name}.`);
          let gstRate = t.gstRate === undefined || t.gstRate === null || (t.gstRate as unknown) === '' ? 0 : num(t.gstRate, 'GST rate');
          if (!gstRateOk(gstRate)) fail(`GST rate for ${l.name}: ${GST_RATE_MSG}`);
          if (purchaseSide && !registered) gstRate = 0;
          let hsn = String(t.hsn ?? '').replace(/\s/g, '') || originalHsn.get(gstRate) || '';
          if (hsn && !HSN_RE.test(hsn)) fail(`HSN/SAC for ${l.name} must be 4, 6 or 8 digits.`);
          if ((type === 'sales' || type === 'credit_note') && gstRate > 0 && !hsn) fail(`Enter the HSN/SAC for ${l.name}. GSTR-1 needs it.`);
          // A line with no GST (a cash discount, interest) is outside GST and is left out of the returns.
          const taxability = gstRate > 0 ? 'taxable' : (TAXABILITY.includes(String(t.taxability)) ? String(t.taxability) : 'outside');
          if (gstRate === 0) hsn = hsn || '';
          prepared.push({ item: null, ledger: l, qty: 1, free: 0, rate: amount, disc: 0, gstRate, batchId: null, godownId: 1, altQty: null, hsn, taxability });
        }
      } else {
        const lines = Array.isArray(input.lines) ? input.lines : [];
        if (!lines.length) fail('Add at least one item.');
        if (lines.length > 500) fail('A voucher can have at most 500 item lines.');
        const needByItem = new Map<string, number>();
        for (const l of lines) {
          if (!l || typeof l !== 'object') fail('An item line is empty.');
          const item = this.item(num(l.itemId, 'item'));
          let qty = num(l.qty, 'quantity');
          let rate = num(l.rate, 'rate');
          let altQty: number | null = null;
          if (l.unit === 'alt') {
            if (!item.alt_unit_id || !(item.alt_conv > 0)) fail(`${item.name} has no alternate unit. Set it in the stock item first.`);
            altQty = qty;
            qty = Math.round(qty * item.alt_conv * 1000) / 1000;
            rate = rate / item.alt_conv;
          }
          const gid = this.godownId(l.godownId);
          const free = l.freeQty === undefined || l.freeQty === null ? (type === 'sales' ? schemeFreeQty(qty, item.scheme_buy, item.scheme_free) : 0) : num(l.freeQty, 'free quantity');
          const disc = l.discountPct === undefined || l.discountPct === null ? 0 : num(l.discountPct, 'discount');
          if (!(qty > 0) || qty > 1e7) fail(`Enter a quantity for ${item.name}.`);
          if (!(rate >= 0) || rate > 1e11) fail(`Enter a rate for ${item.name}.`);
          if (free < 0 || free > 1e7) fail(`Free quantity for ${item.name} cannot be negative.`);
          if (disc < 0 || disc > 100) fail(`Discount for ${item.name} must be between 0 and 100%.`);
          const usual = originalRates.get(item.id) ?? this.rateOn(item, input.date);
          let gstRate = l.gstRate === undefined || l.gstRate === null ? usual : num(l.gstRate, 'GST rate');
          if (!gstRateOk(gstRate)) fail(`GST rate for ${item.name}: ${GST_RATE_MSG}`);
          // The rate comes from the item (or the bill a return is made against). A Billing operator cannot type
          // another one, as they cannot change the item's rate; an Owner or Manager can (the change is in the edit log).
          if (item.taxability === 'taxable' && !(purchaseSide && !registered) && gstRate !== usual && currentUser.getStore()?.role === 'operator') {
            fail(`${item.name} is billed at ${usual}% GST. Only an Owner or Manager can bill it at another rate.`);
          }
          if (item.taxability !== 'taxable') gstRate = 0;
          // An unregistered supplier cannot charge GST, so there is no tax (and no input credit) on the purchase.
          if (purchaseSide && !registered) gstRate = 0;
          // GSTR-1's HSN summary (Table 12) needs a code for every line of goods, nil-rated and exempt too; non-GST goods stay out of it.
          if ((type === 'sales' || type === 'credit_note') && (gstRate > 0 || (item.taxability !== 'nongst' && !!company.gstin)) && !HSN_RE.test(item.hsn || '')) {
            fail(`Add a 4, 6 or 8 digit HSN code to "${item.name}" first (Alter → Stock Item). GSTR-1 needs it.`);
          }
          // Keep the rate to 1/100 paise, so landing rates like ₹42.3729 are not cut short before qty × rate.
          // A rate per case/box is kept exact per piece, so cases × case rate comes out to the paisa.
          const exactRate = altQty !== null ? rate : Math.round(rate * 100) / 100;
          const lineMrp = l.mrp !== undefined && l.mrp !== null && (l.mrp as unknown) !== '' && Number(l.mrp) > 0 ? Math.round(Number(l.mrp)) : null;
          const base = { item, qty, free, rate: exactRate, disc, gstRate, godownId: gid, altQty, mrp: lineMrp };
          needByItem.set(`${item.id}|${gid}`, (needByItem.get(`${item.id}|${gid}`) ?? 0) + qty + free);
          if (l.mrp !== undefined && l.mrp !== null && (l.mrp as unknown) !== '' && !(num(l.mrp, 'MRP') >= 0)) fail(`MRP for ${item.name} cannot be negative.`);

          if (!item.track_batch || move === 0) {
            if (l.batchId) this.ownBatch(item.id, l.batchId);
            prepared.push({ ...base, batchId: l.batchId && item.track_batch ? num(l.batchId, 'batch') : null });
            continue;
          }
          if (move > 0) {
            const bid = l.batchId ? this.ownBatch(item.id, l.batchId) : this.ensureBatch(item.id, l);
            if (!bid) fail(`Enter a batch number for ${item.name}.`);
            if (type === 'purchase' || type === 'receipt_note') {
              const b = this.db.prepare(`SELECT batch_no, expiry_date FROM batches WHERE id=?`).get(bid) as { batch_no: string; expiry_date: string | null };
              if (b.expiry_date && b.expiry_date < input.date) fail(`Batch ${b.batch_no} of ${item.name} expired on ${shortDate(b.expiry_date)}, before this bill. Check the expiry date.`);
            }
            if (l.mrp && Number(l.mrp) > 0) this.db.prepare(`UPDATE batches SET mrp=? WHERE id=?`).run(Math.round(Number(l.mrp)), bid);
            prepared.push({ ...base, batchId: bid });
            continue;
          }
          if (l.batchId) {
            const bid = this.ownBatch(item.id, l.batchId);
            if (type === 'sales' || type === 'delivery_note') {
              const b = this.db.prepare(`SELECT batch_no, expiry_date FROM batches WHERE id=?`).get(bid) as { batch_no: string; expiry_date: string | null };
              if (b.expiry_date && b.expiry_date < input.date) fail(`Batch ${b.batch_no} of ${item.name} expired on ${shortDate(b.expiry_date)}. Expired stock cannot be sold; send it back with Rejection Out or write it off with a Stock Journal.`);
            }
            prepared.push({ ...base, batchId: bid });
            continue;
          }
          // Outward without a chosen batch: take from the soonest-expiring batches that are not expired (FEFO),
          // splitting the line when one batch does not have enough.
          for (const part of this.allocateBatches(item, qty, free, input.date, excludeId, gid, type === 'debit_note' || type === 'rejection_out')) prepared.push({ ...base, ...part, altQty: altQty === null ? null : Math.round((altQty * part.qty / qty) * 1000) / 1000 });
        }

        if (noteQty) {
          const billed = new Map<number, number>();
          for (const p of prepared) if (p.item) billed.set(p.item.id, (billed.get(p.item.id) ?? 0) + p.qty + p.free);
          for (const [itemId, q] of billed) {
            const had = noteQty.get(itemId);
            if (had === undefined) fail(`${this.item(itemId).name} is not on ${noteNumber}. Bill only the goods it moved, or make a separate voucher for the rest.`);
            if (Math.abs(q - had!) > 1e-9) fail(`${noteNumber} moved ${had} of ${this.item(itemId).name}; this voucher has ${q}. They must match, because the stock already moved with ${noteNumber}.`);
          }
          for (const [itemId, had] of noteQty) if (!billed.has(itemId)) fail(`${noteNumber} also moved ${had} of ${this.item(itemId).name}. Bill all of its goods.`);
        }
        // A return made against a bill returns goods that were on that bill, and no more than it had (less what
        // earlier notes against it returned already).
        if ((type === 'credit_note' || type === 'debit_note') && againstRef && !optional) {
          const billedQty = new Map<number, number>();
          const src = this.db.prepare(`SELECT DISTINCT v.id FROM vouchers v JOIN bills b ON b.voucher_id=v.id AND b.kind='new' AND b.ref=? AND b.ledger_id=?
            WHERE v.cancelled=0 AND v.optional=0 AND v.type IN ('sales','purchase')`).all(againstRef, party.id) as { id: number }[];
          if (src.length) {
            for (const v of src) for (const r of this.db.prepare(`SELECT item_id, SUM(qty + free_qty) q FROM inventory WHERE voucher_id=? GROUP BY item_id`).all(v.id) as { item_id: number; q: number }[]) {
              billedQty.set(r.item_id, (billedQty.get(r.item_id) ?? 0) + r.q);
            }
            const returned = new Map<number, number>();
            for (const r of this.db.prepare(`SELECT i.item_id, SUM(i.qty + i.free_qty) q FROM inventory i JOIN vouchers v ON v.id=i.voucher_id
              WHERE v.type=? AND v.party_id=? AND v.ref_no=? AND v.cancelled=0 AND v.optional=0 AND v.id<>? GROUP BY i.item_id`).all(type, party.id, againstRef, excludeId) as { item_id: number; q: number }[]) returned.set(r.item_id, r.q);
            const now = new Map<number, number>();
            for (const p of prepared) if (p.item) now.set(p.item.id, (now.get(p.item.id) ?? 0) + p.qty + p.free);
            for (const [itemId, q] of now) {
              const had = billedQty.get(itemId);
              if (had === undefined) fail(`${this.item(itemId).name} is not on bill ${againstRef}. Make the return against the bill it was sold or bought on.`);
              const left = Math.round((had! - (returned.get(itemId) ?? 0)) * 1000) / 1000;
              if (q > left + 1e-9) fail(`Bill ${againstRef} had ${had} of ${this.item(itemId).name}${returned.get(itemId) ? `, and ${returned.get(itemId)} came back already` : ''}: at most ${Math.max(0, left)} can be returned against it.`);
            }
          }
        }
        if (move < 0 && !company.allow_negative_stock && !optional) {
          for (const [key, need] of needByItem) {
            const [itemId, g] = key.split('|').map(Number);
            const have = this.stockOf(itemId, input.date, excludeId, g);
            if (need > have + 1e-9) fail(`Not enough stock of ${this.item(itemId).name}${g !== 1 ? ` in ${this.godownName(g)}` : ''}: ${have} in stock on ${shortDate(input.date)}, this voucher needs ${need}.`);
          }
        }
      }

      const totals = computeBill(prepared.map((p) => ({ qty: p.qty, rate: p.rate, discountPct: p.disc, gstRate: p.gstRate })), intra,
        chargeLedgers.map((c) => ({ amount: c.amount, assessable: !!c.ledger.assessable })), roundOff);
      if (totals.lines.some((t) => t.taxable < 0)) fail('The discount is more than the value of the items.');
      if (totals.total < 0) fail('The bill total cannot be below zero.');
      const direction = move;
      prepared.forEach((p, i) => {
        const t = totals.lines[i];
        if (p.item) {
          invLines.push({
            line_no: invLines.length + 1, item_id: p.item.id, batch_id: p.batchId, qty: p.qty, free_qty: p.free, rate: p.rate,
            discount_pct: p.disc, gst_rate: p.gstRate, taxable: t.taxable, cgst: t.cgst, sgst: t.sgst, igst: t.igst, direction,
            godown_id: p.godownId === 1 ? null : p.godownId, alt_qty: p.altQty, base_taxable: totals.allocated[i] ? totals.baseTaxable[i] : null,
            hsn: p.item.hsn || '', uqc: (this.db.prepare(`SELECT uqc FROM units WHERE id=?`).get(p.item.unit_id) as { uqc: string } | undefined)?.uqc ?? 'OTH',
            mrp: p.mrp ?? ((p.batchId ? (this.db.prepare(`SELECT mrp FROM batches WHERE id=?`).get(p.batchId) as { mrp: number } | undefined)?.mrp : 0) || p.item.mrp || null),
          });
        } else {
          taxRows.push({ line_no: taxRows.length + 1, ledger_id: p.ledger!.id, hsn: p.hsn ?? '', gst_rate: p.gstRate, taxable: t.taxable, cgst: t.cgst, sgst: t.sgst, igst: t.igst, taxability: p.taxability ?? 'taxable', base: totals.baseTaxable[i] });
        }
      });
      chargeLedgers.forEach((c, i) => chargeRows.push({ line_no: i + 1, ledger_id: c.ledger.id, amount: c.amount, assessable: c.ledger.assessable ? 1 : 0 }));
      // Sales and debit notes debit the party; purchases and credit notes credit it.
      const partySign = outward ? 1 : -1;
      if (vt.books) {
        entries.push({ ledgerId: party.id, amount: partySign * totals.total });
        if (account) entries.push({ ledgerId: account.id, amount: -partySign * totals.baseTaxable.reduce((a, x) => a + x, 0) });
        else taxRows.forEach((t) => entries.push({ ledgerId: t.ledger_id as number, amount: -partySign * (t.base as number) }));
        for (const c of chargeLedgers) entries.push({ ledgerId: c.ledger.id, amount: -partySign * c.amount });
        if (totals.cgst) entries.push({ ledgerId: this.taxLedger('cgst').id, amount: -partySign * totals.cgst });
        if (totals.sgst) entries.push({ ledgerId: this.taxLedger('sgst').id, amount: -partySign * totals.sgst });
        if (totals.igst) entries.push({ ledgerId: this.taxLedger('igst').id, amount: -partySign * totals.igst });
        if (totals.roundOff) entries.push({ ledgerId: this.taxLedger('roundoff').id, amount: -partySign * totals.roundOff });
      }
      header = {
        taxable: totals.taxable, cgst: totals.cgst, sgst: totals.sgst, igst: totals.igst, round_off: totals.roundOff,
        total: totals.total, intra: intra ? 1 : 0, place_of_supply: pos, charges: totals.charges,
      };
      header.party_id = party.id;
      header.account_id = account?.id ?? (taxRows[0]?.ledger_id as number | undefined) ?? null;

      // Credit control: a sale that takes the party past its credit limit, or to a party with overdue bills, needs the owner.
      if (type === 'sales' && !optional && (party.credit_limit > 0 || party.block_overdue)) {
        const user = currentUser.getStore();
        const mayOverride = !user || user.role !== 'operator';
        if (!(input.overrideCredit && mayOverride)) {
          const bal = (this.db.prepare(`SELECT COALESCE(SUM(e.amount),0) s FROM entries e JOIN vouchers v ON v.id=e.voucher_id
            WHERE e.ledger_id=? AND v.cancelled=0 AND v.optional=0 AND v.id<>?`).get(party.id, excludeId) as { s: number }).s + party.opening;
          const problems: string[] = [];
          if (party.credit_limit > 0 && bal + totals.total > party.credit_limit) {
            problems.push(`${party.name} would owe ₹${formatINR(Math.round(bal + totals.total))}, over the credit limit of ₹${formatINR(party.credit_limit)}.`);
          }
          if (party.block_overdue) {
            const overdue = this.pendingBills({ ledgerId: party.id, asOf: input.date }).filter((b) => b.pending > 0 && b.overdue_days > 0);
            if (overdue.length) problems.push(`${party.name} has ${overdue.length} overdue bill${overdue.length > 1 ? 's' : ''} (oldest ${overdue.sort((a, b) => b.overdue_days - a.overdue_days)[0].overdue_days} days).`);
          }
          if (problems.length) {
            const e = new BooksError(`${problems.join(' ')}${mayOverride ? ' Save anyway?' : ' Ask the owner to allow this bill.'}`);
            e.code = 'credit';
            throw e;
          }
        }
      }

      if (vt.books && this.isBillWise(party.id)) {
        if (type === 'sales' || type === 'purchase') {
          let ref = numbering.number;
          if (type === 'purchase' && input.refNo?.trim()) {
            ref = input.refNo.trim().slice(0, 40);
            const prior = this.db.prepare(`SELECT b.date FROM bills b WHERE b.ledger_id=? AND b.ref=? COLLATE NOCASE AND b.kind='new' AND COALESCE(b.voucher_id,-1)<>?`)
              .get(party.id, ref, excludeId) as { date: string } | undefined;
            if (prior) {
              if (financialYear(prior.date).label === financialYear(input.date).label) fail(`Supplier bill ${ref} from ${party.name} is already entered.`);
              // Suppliers restart their numbering every April: keep last year's bill separate.
              ref = `${ref} (${financialYear(input.date).label})`;
            }
          }
          bills.push({ ledgerId: party.id, ref, kind: 'new', amount: partySign * totals.total, due: addDays(input.date, party.credit_days || 0) });
        } else if (againstRef) {
          const p = pendingFor(party.id, againstRef);
          if (!p.n) fail(`There is no bill ${againstRef} for ${party.name}.`);
          // Reduce the bill by what is still due on it; anything more stays on account.
          const amount = partySign * totals.total;
          const room = Math.sign(p.p) === -Math.sign(amount) ? Math.min(Math.abs(p.p), Math.abs(amount)) : 0;
          if (room) bills.push({ ledgerId: party.id, ref: againstRef, kind: 'agst', amount: Math.sign(amount) * room, due: input.date });
          if (Math.abs(amount) - room) bills.push({ ledgerId: party.id, ref: numbering.number, kind: 'onacc', amount: Math.sign(amount) * (Math.abs(amount) - room), due: input.date });
        } else {
          bills.push({ ledgerId: party.id, ref: numbering.number, kind: 'onacc', amount: partySign * totals.total, due: input.date });
        }
      }
    } else {
      const lines = Array.isArray(input.entries) ? input.entries : [];
      if (!lines.length) fail('Add at least one ledger line.');
      if (lines.length > 500) fail('A voucher can have at most 500 lines.');
      const amountOf = (v: unknown) => {
        const a = num(v, 'amount');
        if (!Number.isInteger(a) || Math.abs(a) > 1e13) fail('Amounts must be whole paise below ₹1 lakh crore.');
        return a;
      };
      const journal = JOURNAL_LIKE.includes(type);
      if (journal) {
        for (const e of lines) entries.push({ ledgerId: this.ledger(num(e?.ledgerId, 'ledger')).id, amount: amountOf(e.amount) });
        if (entries.some((e) => e.amount === 0)) fail('Each line needs an amount.');
      } else {
        const account = this.ledger(input.accountId == null || (input.accountId as unknown) === '' ? fail('Choose the cash or bank account.') : num(input.accountId, 'account'));
        // Receipt: money comes in, account is debited and particulars credited. Payment/contra: the reverse.
        const sign = type === 'receipt' ? -1 : 1;
        let sum = 0;
        for (const e of lines) {
          const signedAmt = amountOf(e?.amount);
          // The amount received or paid is typed as it is; a minus amount would turn a payment into a receipt.
          if (signedAmt < 0) fail('An amount cannot be below zero. To reverse an entry, use the other voucher type (a Receipt for money in, a Payment for money out).');
          const amt = signedAmt;
          if (!amt) fail('Each line needs an amount.');
          const l = this.ledger(num(e.ledgerId, 'ledger'));
          if (l.id === account.id) fail('The account and the particulars cannot be the same ledger.');
          entries.push({ ledgerId: l.id, amount: sign * amt });
          sum += amt;
        }
        entries.push({ ledgerId: account.id, amount: -sign * sum });
        header.account_id = account.id;
        if (lines.length === 1) header.party_id = lines[0].ledgerId;
      }
      for (const e of lines) {
        if (!this.isBillWise(e.ledgerId)) continue;
        const signed = journal ? Math.round(e.amount) : (type === 'receipt' ? -1 : 1) * Math.abs(Math.round(e.amount));
        let left = signed;
        const allocs = Array.isArray(e.bills) ? e.bills : [];
        const usedHere = new Map<string, number>();
        for (const b of allocs) {
          if (!b || typeof b.ref !== 'string' || !b.ref.trim()) fail('Each bill allocation needs a bill reference.');
          const amt = Math.sign(signed) * Math.abs(amountOf(b.amount));
          if (!amt) continue;
          const kind = b.kind === 'new' || b.kind === 'onacc' ? b.kind : 'agst';
          if (kind === 'new') {
            // A new bill gets a reference of its own: one already used for this party (an invoice, say) would mix
            // two documents in one bill.
            const ref = b.ref.trim();
            if (this.db.prepare(`SELECT 1 FROM bills WHERE ledger_id=? AND ref=? COLLATE NOCASE AND kind='new' AND COALESCE(voucher_id,-1)<>?`).get(e.ledgerId, ref, excludeId)
              || bills.some((x) => x.kind === 'new' && x.ledgerId === e.ledgerId && x.ref.toLowerCase() === ref.toLowerCase())) {
              fail(`${this.ledger(e.ledgerId).name} already has a bill ${ref}. Give the new bill another reference, or set this against ${ref} (Agst Ref).`);
            }
          }
          if (kind === 'agst') {
            const p = pendingFor(e.ledgerId, b.ref);
            if (!p.n && b.ref !== 'Opening') fail(`There is no bill ${b.ref} for ${this.ledger(e.ledgerId).name}.`);
            const already = usedHere.get(b.ref) ?? 0;
            if (Math.sign(p.p) !== -Math.sign(amt) || Math.abs(amt) + already > Math.abs(p.p)) {
              fail(`Bill ${b.ref} has only ₹${(Math.abs(p.p) / 100).toFixed(2)} pending; the rest can go on account.`);
            }
            usedHere.set(b.ref, already + Math.abs(amt));
          }
          if (Math.abs(amt) > Math.abs(left)) fail('The bill allocations add up to more than the line amount.');
          // A new bill raised in a journal (a transporter's freight bill) falls due after the party's credit days, like an invoice.
          bills.push({ ledgerId: e.ledgerId, ref: b.ref.trim(), kind, amount: amt, due: kind === 'new' ? addDays(input.date, this.ledger(e.ledgerId).credit_days || 0) : input.date });
          left -= amt;
        }
        if (left) bills.push({ ledgerId: e.ledgerId, ref: numbering.number, kind: 'onacc', amount: left, due: input.date });
      }
      header.total = entries.filter((e) => e.amount > 0).reduce((a, e) => a + e.amount, 0);
    }

    for (const e of entries) if (!Number.isSafeInteger(e.amount)) fail('An amount is too large.');
    const net = entries.reduce((a, e) => a + e.amount, 0);
    if (net !== 0) fail(`Debit and credit do not match (difference ${(net / 100).toFixed(2)}).`);
    // Orders, notes and rejections may carry no prices; everything else needs an amount.
    if (header.total === 0 && !vt.stock && (vt.books || !vt.inventory)) fail('The voucher total is zero.');
    // An optional voucher, memorandum or reversing journal is shown but never settles or raises bills.
    if (optional) bills = [];

    if (existing) {
      // Bills that other vouchers settle must keep their party and reference.
      const dep = this.dependants(existing);
      if (dep.found.length) {
        const keeps = dep.own.every((o) => bills.some((b) => b.kind === 'new' && b.ledgerId === o.ledger_id && b.ref === o.ref));
        if (!keeps) fail(`${existing.number} has ${[...new Set(dep.found.map((d) => d.number))].join(', ')} set against it, so its party and bill number cannot change.`);
        for (const o of dep.own) {
          const settled = (this.db.prepare(`SELECT COALESCE(SUM(b.amount),0) s FROM bills b JOIN vouchers v2 ON v2.id=b.voucher_id
            WHERE b.ledger_id=? AND b.ref=? AND b.kind='agst' AND b.voucher_id<>? AND v2.cancelled=0 AND v2.optional=0`).get(o.ledger_id, o.ref, existing.id) as { s: number }).s;
          const raised = bills.filter((b) => b.kind === 'new' && b.ledgerId === o.ledger_id && b.ref === o.ref).reduce((a, b) => a + b.amount, 0);
          if (Math.abs(settled) > Math.abs(raised)) fail(`₹${(Math.abs(settled) / 100).toFixed(2)} has already been received or adjusted against ${o.ref}, more than the new total of ₹${(Math.abs(raised) / 100).toFixed(2)}. Alter the receipt first.`);
        }
      }
      const follower = this.db.prepare(`SELECT number FROM vouchers WHERE against_id=? AND cancelled=0 AND optional=0`).get(existing.id) as { number: string } | undefined;
      if (follower && ['delivery_note', 'receipt_note', 'rejection_in', 'rejection_out'].includes(type)) {
        const qtyMap = (rows: { item_id: unknown; qty: unknown; free_qty: unknown }[]) => {
          const m = new Map<number, number>();
          for (const r of rows) m.set(Number(r.item_id), (m.get(Number(r.item_id)) ?? 0) + Number(r.qty) + Number(r.free_qty || 0));
          return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}:${v}`).join(',');
        };
        if (qtyMap(existing.lines as never) !== qtyMap(invLines as never)) fail(`${follower.number} is made against ${existing.number}, so its items and quantities cannot change. Alter or cancel ${follower.number} first.`);
      }
      if (follower && (optional || header.party_id !== existing.party_id)) fail(`${follower.number} is made against ${existing.number}, so its party cannot change and it cannot become optional.`);
      if ((existing as { bounced_by?: number | null }).bounced_by) fail(`The cheque in ${existing.number} bounced. Delete the bounce entry first to change it.`);
    }

    const pdc = !!input.pdc && !vt.inventory && !vt.stock;
    let salesman: string;
    if (input.salesman !== undefined && input.salesman !== null) {
      if (typeof input.salesman !== 'string') fail('The salesman must be text.');
      const n = input.salesman.trim().replace(/\s+/g, ' ');
      const found = n ? this.db.prepare(`SELECT name FROM salesmen WHERE name=? COLLATE NOCASE`).get(n) as { name: string } | undefined : undefined;
      if (n && !found) fail(`There is no salesman "${n}". Add the name first (Create → Salesman).`);
      salesman = found?.name ?? '';
    } else if (existing) salesman = (existing as { salesman?: string }).salesman ?? '';
    else salesman = header.party_id ? (this.db.prepare(`SELECT salesman FROM ledgers WHERE id=?`).get(header.party_id) as { salesman: string } | undefined)?.salesman ?? '' : '';
    const row = {
      type, number: numbering.number, seq: numbering.seq, date: input.date, narration: input.narration ?? '',
      party_id: header.party_id ?? null, account_id: header.account_id ?? null, place_of_supply: header.place_of_supply ?? null,
      intra: header.intra, taxable: header.taxable, cgst: header.cgst, sgst: header.sgst, igst: header.igst,
      round_off: header.round_off, total: header.total, ref_no: (input.refNo?.trim() || ((type === 'credit_note' || type === 'debit_note') ? input.againstRef?.trim() : '') || '').slice(0, 40), ref_date: isoDate(input.refDate, 'The reference date'),
      vehicle_no: (input.vehicleNo ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 15), distance_km: Math.max(0, Math.min(4000, Math.round(Number(input.distanceKm) || 0))),
      transporter_name: (input.transporterName ?? '').slice(0, 100), transporter_id: (input.transporterId ?? '').slice(0, 15), ewb_no: (input.ewbNo ?? ((existing as Record<string, unknown> | null)?.ewb_no as string) ?? '').replace(/\D/g, '').slice(0, 12),
      party_gstin: snapshot.gstin, party_state: snapshot.state,
      mode, optional: optional ? 1 : 0, pdc: pdc ? 1 : 0, cheque_no: (input.chequeNo ?? '').trim().slice(0, 20),
      cheque_date: isoDate(input.chequeDate, 'The cheque date'), bank_name: (input.bankName ?? '').trim().slice(0, 60),
      against_id: againstId, charges: header.charges ?? 0, salesman,
    };
    let id: number;
    if (existing) {
      id = existing.id;
      this.db.prepare(`UPDATE vouchers SET ${Object.keys(row).map((k) => `${k}=@${k}`).join(', ')}, updated_at=datetime('now') WHERE id=@id`).run({ ...row, id });
      for (const t of ['entries', 'inventory', 'bills', 'tax_lines', 'voucher_charges']) this.db.prepare(`DELETE FROM ${t} WHERE voucher_id=?`).run(id);
    } else {
      const r = this.db.prepare(`INSERT INTO vouchers (${Object.keys(row).join(',')}) VALUES (${Object.keys(row).map((k) => '@' + k).join(',')})`).run(row);
      id = Number(r.lastInsertRowid);
    }
    const insE = this.db.prepare(`INSERT INTO entries (voucher_id, ledger_id, amount) VALUES (?, ?, ?)`);
    for (const e of entries) if (e.amount) insE.run(id, e.ledgerId, e.amount);
    const insI = this.db.prepare(`INSERT INTO inventory (voucher_id, line_no, item_id, batch_id, qty, free_qty, rate, discount_pct, gst_rate, taxable, cgst, sgst, igst, direction, godown_id, alt_qty, base_taxable, mrp, hsn, uqc, date)
      VALUES (@voucher_id, @line_no, @item_id, @batch_id, @qty, @free_qty, @rate, @discount_pct, @gst_rate, @taxable, @cgst, @sgst, @igst, @direction, @godown_id, @alt_qty, @base_taxable, @mrp, @hsn, @uqc, @date)`);
    for (const l of invLines) insI.run({ godown_id: null, alt_qty: null, base_taxable: null, mrp: null, hsn: null, uqc: null, ...l, voucher_id: id, date: row.date });
    const insT = this.db.prepare(`INSERT INTO tax_lines (voucher_id, line_no, ledger_id, hsn, gst_rate, taxable, cgst, sgst, igst, taxability, base)
      VALUES (@voucher_id, @line_no, @ledger_id, @hsn, @gst_rate, @taxable, @cgst, @sgst, @igst, @taxability, @base)`);
    for (const t of taxRows) insT.run({ ...t, voucher_id: id });
    const insC = this.db.prepare(`INSERT INTO voucher_charges (voucher_id, line_no, ledger_id, amount, assessable) VALUES (@voucher_id, @line_no, @ledger_id, @amount, @assessable)`);
    for (const c of chargeRows) insC.run({ ...c, voucher_id: id });
    const insB = this.db.prepare(`INSERT INTO bills (voucher_id, ledger_id, ref, kind, amount, date, due_date) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    for (const b of bills) insB.run(id, b.ledgerId, b.ref, b.kind, b.amount, input.date, b.due);
    // The total after this change is kept with it: the log must say what this edit did, not what a later one did.
    this.audit('voucher', id, existing ? 'update' : 'create', existing ? { before: existing, after: input, after_total: header.total } : input);
    return this.voucher(id);
  }

  /** A batch chosen on screen must belong to the item. */
  private ownBatch(itemId: number, batchId: unknown): number {
    const id = num(batchId, 'batch');
    const b = this.db.prepare(`SELECT item_id FROM batches WHERE id=?`).get(id) as { item_id: number } | undefined;
    if (!b || b.item_id !== itemId) fail('That batch belongs to a different item.');
    return id;
  }

  /**
   * Splits an outward quantity over batches, soonest expiry first, skipping expired ones (FEFO).
   * Free quantity is taken after the paid quantity.
   */
  private allocateBatches(item: Item, qty: number, free: number, date: string, excludeVoucher: number, godownId = 1, includeExpired = false) {
    const list = this.batches(item.id, date, excludeVoucher, godownId).filter((b) => b.qty > 0 && (includeExpired || !(b.expiry_date && b.expiry_date < date)));
    let paidLeft = qty;
    let freeLeft = free;
    const parts: { qty: number; free: number; batchId: number }[] = [];
    for (const b of list) {
      if (paidLeft <= 0 && freeLeft <= 0) break;
      let room = b.qty;
      const p = Math.min(room, paidLeft); room -= p; paidLeft -= p;
      const f = Math.min(room, freeLeft); freeLeft -= f;
      if (p > 0 || f > 0) parts.push({ qty: p, free: f, batchId: b.id });
    }
    if (paidLeft > 1e-9 || freeLeft > 1e-9) {
      const anyExpired = this.batches(item.id, date, excludeVoucher, godownId).some((b) => b.qty > 0 && b.expiry_date && b.expiry_date < date);
      fail(`Not enough unexpired stock of ${item.name} in its batches${anyExpired ? ' (some stock has expired; pick that batch by hand only if you really mean to)' : ''}.`);
    }
    // A part with only free goods needs a paid quantity for the GST line; fold it into the previous part.
    const merged: typeof parts = [];
    for (const p of parts) {
      if (p.qty === 0 && merged.length) merged.push({ qty: 0, free: p.free, batchId: p.batchId });
      else merged.push(p);
    }
    return merged.map((p) => ({ qty: p.qty, free: p.free, batchId: p.batchId }));
  }

  voucher(id: number) {
    const v = this.db.prepare(`
      SELECT v.*, p.name AS party_name, a.name AS account_name FROM vouchers v
      LEFT JOIN ledgers p ON p.id=v.party_id LEFT JOIN ledgers a ON a.id=v.account_id WHERE v.id=?`).get(id) as
      (Record<string, unknown> & { id: number; type: string; number: string; seq: number; date: string; cancelled: number; optional: number; total: number; party_id: number | null;
        account_id: number | null; bounced_by: number | null; bounce_of: number | null; cheque_no: string; bank_name: string }) | undefined;
    if (!v) fail(`Voucher ${id} not found.`);
    const entries = this.db.prepare(`SELECT e.ledger_id, l.name AS ledger_name, e.amount FROM entries e JOIN ledgers l ON l.id=e.ledger_id WHERE voucher_id=? ORDER BY e.id`).all(id);
    const lines = this.db.prepare(`
      SELECT iv.*, i.name AS item_name, u.symbol AS unit, au.symbol AS alt_unit, i.alt_conv, b.batch_no, b.expiry_date,
        COALESCE(iv.mrp, NULLIF(b.mrp,0), i.mrp) AS mrp, COALESCE(iv.hsn, i.hsn) AS hsn, COALESCE(iv.uqc, u.uqc) AS uqc, g.name AS godown
      FROM inventory iv JOIN items i ON i.id=iv.item_id JOIN units u ON u.id=i.unit_id LEFT JOIN units au ON au.id=i.alt_unit_id
      LEFT JOIN batches b ON b.id=iv.batch_id LEFT JOIN godowns g ON g.id=iv.godown_id
      WHERE voucher_id=? ORDER BY line_no`).all(id);
    const bills = this.db.prepare(`SELECT ledger_id, ref, kind, amount, due_date FROM bills WHERE voucher_id=?`).all(id);
    const taxLines = this.db.prepare(`SELECT t.*, l.name AS ledger_name FROM tax_lines t JOIN ledgers l ON l.id=t.ledger_id WHERE voucher_id=? ORDER BY line_no`).all(id);
    const charges = this.db.prepare(`SELECT c.*, l.name AS ledger_name FROM voucher_charges c JOIN ledgers l ON l.id=c.ledger_id WHERE voucher_id=? ORDER BY line_no`).all(id);
    const against = v!.against_id ? this.db.prepare(`SELECT id, type, number, date FROM vouchers WHERE id=?`).get(v!.against_id) : null;
    const followers = this.db.prepare(`SELECT id, type, number, date FROM vouchers WHERE against_id=? AND cancelled=0`).all(id);
    // Goes up with every change to this voucher; the screen sends it back on save (see updateVoucher).
    const rev = (this.db.prepare(`SELECT COALESCE(MAX(id),0) r FROM audit WHERE entity='voucher' AND entity_id=?`).get(id) as { r: number }).r;
    return { ...v!, entries, lines, bills, taxLines, charges, against, followers, rev };
  }

  vouchers(opts: { from?: string; to?: string; type?: string; ledgerId?: number; salesman?: string } = {}) {
    const where = ['1=1'];
    const args: unknown[] = [];
    if (opts.from) { where.push('v.date>=?'); args.push(opts.from); }
    if (opts.to) { where.push('v.date<=?'); args.push(opts.to); }
    if (opts.type) { where.push('v.type=?'); args.push(opts.type); }
    if (opts.ledgerId) { where.push('v.id IN (SELECT voucher_id FROM entries WHERE ledger_id=?)'); args.push(opts.ledgerId); }
    if (opts.salesman) { where.push('v.salesman=? COLLATE NOCASE'); args.push(opts.salesman); }
    return this.db.prepare(`
      SELECT v.id, v.type, v.number, v.date, v.total, v.cancelled, v.optional, v.pdc, v.bank_date, v.bounced_by, v.bounce_of, v.cheque_no, v.mode, v.narration, v.ewb_no, v.party_id, v.salesman,
        COALESCE(p.name, a.name, (SELECT l.name FROM entries e JOIN ledgers l ON l.id=e.ledger_id WHERE e.voucher_id=v.id ORDER BY e.id LIMIT 1)) AS particulars
      FROM vouchers v LEFT JOIN ledgers p ON p.id=v.party_id LEFT JOIN ledgers a ON a.id=v.account_id
      WHERE ${where.join(' AND ')} ORDER BY v.date, v.id`).all(...args);
  }

  // ---------- outstandings ----------
  /** Pending bills of one party (or all), signed +Dr. */
  pendingBills(opts: { ledgerId?: number; asOf?: string } = {}) {
    const asOf = opts.asOf ?? todayISO();
    const args: unknown[] = [asOf];
    let filter = '';
    if (opts.ledgerId) { filter = 'AND b.ledger_id=?'; args.push(opts.ledgerId); }
    // As of a date on or after every bill (today, nearly always): read only the bills still open, not every bill
    // ever settled. Each open bill is read by its party and name.
    const latest = (this.db.prepare(`SELECT MAX(date) AS d FROM vouchers`).get() as { d: string | null }).d ?? '';
    const fast = asOf >= latest && asOf >= addDays(this.company().books_from, -1);
    let from = 'bills b';
    if (fast) {
      const open = openBills(this.db, opts.ledgerId);
      if (!open.length) return [];
      from = `(SELECT b2.* FROM json_each(?) AS o JOIN bills b2 ON b2.ledger_id=json_extract(o.value,'$[0]') AND b2.ref=json_extract(o.value,'$[1]')) b`;
      args.unshift(JSON.stringify(open.map((o) => [o.ledger_id, o.ref])));
    }
    const rows = this.db.prepare(`
      SELECT b.ledger_id, l.name AS ledger_name, l.phone, l.beat, l.credit_days, l.msme_buyer, l.msme_supplier,
        -- the salesman of the bill itself, else the party's own
        COALESCE(NULLIF(MAX(CASE WHEN b.kind='new' THEN (SELECT bv.salesman FROM vouchers bv WHERE bv.id=b.voucher_id) END),''), l.salesman, '') AS salesman,
        b.ref, SUM(b.amount) AS pending,
        MIN(CASE WHEN b.kind='new' THEN b.date END) AS bill_date,
        MIN(CASE WHEN b.kind='new' THEN b.due_date END) AS due_date,
        MAX(CASE WHEN b.kind='new' THEN b.amount END) AS bill_amount, MIN(b.date) AS first_date
      FROM ${from} JOIN ledgers l ON l.id=b.ledger_id
      WHERE b.date<=? ${filter}
      GROUP BY b.ledger_id, b.ref HAVING SUM(b.amount)<>0
      ORDER BY l.name, COALESCE(MIN(CASE WHEN b.kind='new' THEN b.date END), MIN(b.date)), MIN(b.id)`).all(...args) as {
        ledger_id: number; ledger_name: string; phone: string; beat: string; salesman: string; credit_days: number;
        msme_buyer: number; msme_supplier: number; ref: string; pending: number; bill_date: string | null; due_date: string | null; bill_amount: number | null; first_date: string;
      }[];
    return rows.map((r) => {
      // Money on account has no bill of its own: it is dated the day it was received or paid.
      const billDate = r.bill_date ?? r.first_date ?? asOf;
      const due = r.due_date ?? billDate;
      return { ...r, bill_date: billDate, due_date: due, age_days: daysBetween(billDate, asOf), overdue_days: Math.max(0, daysBetween(due, asOf)) };
    });
  }

  // ---------- helpers ----------
  /** Notes a payment reminder sent to a party (the WhatsApp button), with what was due then. */
  noteReminder(ledgerId: number, due: number, how = 'whatsapp') {
    this.ledger(ledgerId);
    this.db.prepare(`INSERT INTO reminders (ledger_id, at, user_name, due, how) VALUES (?, ?, ?, ?, ?)`)
      .run(ledgerId, new Date().toISOString(), currentUser.getStore()?.name ?? null, Math.round(Number(due) || 0), how);
  }

  /** The last reminder of each party (or of one party), newest first. */
  lastReminders(ledgerId?: number) {
    return this.db.prepare(`
      SELECT r.ledger_id, l.name AS party, r.at, r.user_name, r.due, r.how, c.n AS times
      FROM reminders r JOIN ledgers l ON l.id=r.ledger_id
      JOIN (SELECT ledger_id, MAX(id) AS last, COUNT(*) AS n FROM reminders GROUP BY ledger_id) c ON c.last=r.id
      WHERE (? IS NULL OR r.ledger_id=?) ORDER BY r.at DESC`).all(ledgerId ?? null, ledgerId ?? null) as
      { ledger_id: number; party: string; at: string; user_name: string | null; due: number; how: string; times: number }[];
  }

  audit(entity: string, id: number | null, action: string, data: unknown) {
    this.db.prepare(`INSERT INTO audit (entity, entity_id, action, data, user_name) VALUES (?, ?, ?, ?, ?)`)
      .run(entity, id, action, JSON.stringify(data), currentUser.getStore()?.name ?? null);
  }

  /** The edit log, newest first, with each row naming what was changed (voucher number, ledger name) and how. */
  auditLog(opts: { limit?: number; from?: string; to?: string } = {}) {
    const limit = Math.min(Math.max(Number(opts.limit) || 500, 1), 5000);
    // `at` is stored in UTC; the period is in local days, so take a day either side and let the screen trim.
    const rows = this.db.prepare(`SELECT * FROM audit WHERE date(at) BETWEEN date(?, '-1 day') AND date(?, '+1 day') ORDER BY id DESC LIMIT ?`)
      .all(opts.from || '0001-01-02', opts.to || '9998-12-30', limit) as { id: number; entity: string; entity_id: number | null; action: string; data: string | null; at: string; user_name: string | null }[];
    const vq = this.db.prepare(`SELECT number, type, date FROM vouchers WHERE id=?`);
    const TABLE: Record<string, [string, string]> = { ledger: ['ledgers', 'name'], item: ['items', 'name'], group: ['groups', 'name'], 'stock group': ['stock_groups', 'name'], unit: ['units', 'symbol'], godown: ['godowns', 'name'], salesman: ['salesmen', 'name'], user: ['users', 'name'], login: ['users', 'name'] };
    return rows.map((r) => {
      let d: Record<string, any> = {};
      try { d = JSON.parse(r.data ?? '{}') ?? {}; } catch { /* an old row with no details */ }
      let what = r.entity === 'company' ? 'Company settings' : `${r.entity} #${r.entity_id}`;
      let voucher: { id: number; type: string } | null = null;
      let detail = '';
      if (r.entity === 'voucher') {
        const v = vq.get(r.entity_id) as { number: string; type: VoucherType; date: string } | undefined;
        const old = d.before ?? d;
        const type = (v?.type ?? old.type ?? d.after?.type) as VoucherType | undefined;
        const number = v?.number ?? old.number ?? d.after?.number ?? `#${r.entity_id}`;
        what = `${type ? VOUCHER_TYPES[type]?.label ?? type : 'Voucher'} ${number}`;
        if (v) voucher = { id: r.entity_id as number, type: v.type };
        if (r.action === 'update' && d.before && d.after) {
          const bits: string[] = [];
          if (d.before.date !== d.after.date && d.after.date) bits.push(`date ${d.before.date} to ${d.after.date}`);
          // Older log rows have no total of their own: those show the voucher's total as it is now.
          const after = typeof d.after_total === 'number' ? d.after_total : v ? (this.db.prepare(`SELECT total FROM vouchers WHERE id=?`).get(r.entity_id) as { total: number }).total : null;
          if (typeof d.before.total === 'number') bits.push(`was ₹${(d.before.total / 100).toFixed(2)}${after !== null ? `, now ₹${(after / 100).toFixed(2)}` : ''}`);
          detail = bits.join('; ');
        } else if (typeof old.total === 'number') detail = `₹${(old.total / 100).toFixed(2)}`;
      } else if (TABLE[r.entity]) {
        const [table, col] = TABLE[r.entity];
        const cur = this.db.prepare(`SELECT ${col} AS n FROM ${table} WHERE id=?`).get(r.entity_id) as { n: string } | undefined;
        const name = cur?.n ?? d.name ?? d.symbol ?? `#${r.entity_id}`;
        what = `${r.entity[0].toUpperCase()}${r.entity.slice(1)} ${name}`;
        if (typeof d.before === 'string' && d.before !== name) detail = `was "${d.before}"`;
        if (r.entity === 'user') {
          const bits: string[] = [];
          if (d.role) bits.push(`role ${d.role === 'operator' ? 'Billing operator' : d.role === 'manager' ? 'Manager' : 'Owner'}`);
          if (d.active === false || d.active === 0) bits.push('switched off');
          if (d.passwordChanged) bits.push('new password');
          if (d.company) bits.push(`from ${d.company}${d.by ? ` by ${d.by}` : ''}`);
          detail = bits.join('; ');
        }
      }
      return { id: r.id, at: r.at, user_name: r.user_name, entity: r.entity, entity_id: r.entity_id, action: r.action, what, detail, voucher };
    });
  }
}

function stateMismatch(gstin: string, fromGstin: string, chosen: string): string {
  return `GSTIN ${gstin} belongs to ${STATES[fromGstin] ?? fromGstin} (${fromGstin}), but the State is set to ${STATES[chosen] ?? chosen} (${chosen}). Correct the State or the GSTIN.`;
}
