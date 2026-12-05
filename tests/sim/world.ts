// The month test's own books: an independent record of what the staff entered, kept with plain arithmetic and
// GST rules written from the law, not from Stockwell's code. The month test compares Stockwell's reports with it.
import type { Dataset, ItemSpec } from '../fixtures/odisha-fmcg/generate';

export const halfUp = (x: number) => Math.sign(x) * Math.round(Math.abs(x) + 1e-9);

export interface Line { item: ItemSpec; qty: number; free: number; rate: number; disc: number; gst: number }
export interface Bill {
  taxable: number; cgst: number; sgst: number; igst: number; total: number; roundOff: number;
  lines: (Line & { taxable: number; cgst: number; sgst: number; igst: number })[];
}

/**
 * GST on a tax invoice (Rule 46): tax per line on its taxable value (qty × rate less discount), CGST and SGST each
 * half the rate for a supply inside Odisha, IGST for one outside; total rounded to the rupee.
 * `extra` is an assessable charge (freight on the supplier's bill) shared over the lines by value.
 */
export function bill(lines: Line[], intra: boolean, extra = 0): Bill {
  const gross = lines.map((l) => halfUp(l.qty * l.rate));
  const base = lines.map((l, i) => gross[i] - halfUp((gross[i] * l.disc) / 100));
  const sum = base.reduce((a, b) => a + b, 0);
  // Freight shared by value, the paise left over going to the largest shares.
  const share = base.map((b) => (sum ? Math.floor((extra * b) / sum) : 0));
  let left = extra - share.reduce((a, b) => a + b, 0);
  const order = base.map((b, i) => ({ i, f: sum ? (extra * b) / sum - share[i] : 0 })).sort((a, b) => b.f - a.f);
  for (let k = 0; left > 0; k++, left--) share[order[k % order.length].i] += 1;
  const out = lines.map((l, i) => {
    const taxable = base[i] + share[i];
    const half = intra ? halfUp((taxable * l.gst) / 200) : 0;
    const igst = intra ? 0 : halfUp((taxable * l.gst) / 100);
    return { ...l, taxable, cgst: half, sgst: half, igst };
  });
  const t = (k: 'taxable' | 'cgst' | 'sgst' | 'igst') => out.reduce((a, l) => a + l[k], 0);
  const before = t('taxable') + t('cgst') + t('sgst') + t('igst');
  const total = halfUp(before / 100) * 100;
  return { taxable: t('taxable'), cgst: t('cgst'), sgst: t('sgst'), igst: t('igst'), total, roundOff: total - before, lines: out };
}

/** Free goods on a "buy X get Y free" scheme. */
export const schemeFree = (item: ItemSpec, qty: number) => (item.scheme && qty >= item.scheme[0] ? Math.floor(qty / item.scheme[0]) * item.scheme[1] : 0);

export interface OpenBill { ref: string; date: string; due: string; amount: number }
export interface Doc {
  kind: 'sales' | 'credit_note' | 'purchase' | 'debit_note';
  id: number; number: string; date: string; party: string; registered: boolean; intra: boolean; state: string;
  bill: Bill; cancelled?: boolean;
}

/** Everything the staff entered, as a plain ledger: Dr is +, Cr is −. */
export class World {
  bal = new Map<string, number>();
  stock = new Map<string, number>();
  /** Opening stock and purchases at cost, for the average rate (Tally's default). */
  cost = new Map<string, { qty: number; value: number }>();
  open = new Map<string, OpenBill[]>();
  docs: Doc[] = [];
  /** Things the staff could not do, with the reason (for the report). */
  refused: { date: string; who: string; what: string; why: string }[] = [];
  shortages: { date: string; item: string; wanted: number; got: number }[] = [];

  constructor(public ds: Dataset) {}

  post(ledger: string, amount: number) { this.bal.set(ledger, (this.bal.get(ledger) ?? 0) + amount); }
  balance(ledger: string) { return this.bal.get(ledger) ?? 0; }
  move(item: string, qty: number) { this.stock.set(item, (this.stock.get(item) ?? 0) + qty); }
  qty(item: string) { return this.stock.get(item) ?? 0; }

  /** Pending bills of a party, oldest first; amounts + for what they owe us, − for what we owe them. */
  bills(party: string) { return this.open.get(party) ?? []; }
  raise(party: string, b: OpenBill) { this.open.set(party, [...this.bills(party), b]); }
  /** Settles bills oldest first (or the named ones) by `amount`, the change to the party's balance (a receipt is −). */
  settle(party: string, amount: number, refs?: string[]) {
    const list = this.bills(party).slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const used: { ref: string; amount: number }[] = [];
    let left = amount;
    for (const b of list) {
      if (!left) break;
      if (refs && !refs.includes(b.ref)) continue;
      // A payment (−) settles what is owed to us (+), and the other way round.
      if (Math.sign(b.amount) !== -Math.sign(left)) continue;
      const take = Math.sign(left) * Math.min(Math.abs(left), Math.abs(b.amount));
      b.amount += take;
      left -= take;
      used.push({ ref: b.ref, amount: take });
    }
    this.open.set(party, list.filter((b) => b.amount !== 0));
    return { used, onAccount: left };
  }
}
