// "Ask Stockwell": a helper that answers questions about the books in plain words, on Cloudflare's free AI.
//
// The AI only works out what is being asked (which report, which party, which days). The figures always come from the
// books themselves, read through the same rules as the screens, so a Billing operator is never told what their login
// cannot see, and no figure is ever made up by the AI. It only reads: it never saves, changes or deletes anything.
// Nothing is kept on the server except a count of today's questions (the chat itself stays in the browser).
import { formatINR } from '../core/money';
import { addDays, daysBetween, financialYear, monthRange, shortDate } from '../core/dates';

export type Role = 'owner' | 'manager' | 'operator';
export interface AskMessage { role: 'system' | 'user' | 'assistant'; content: string }
export interface AskDeps {
  /** A read of the books, as the person asking (their login's rules apply). */
  get(path: string): Promise<{ status: number; body: any }>;
  /** Asks the AI; returns its text. Throws AskLimitError when the day's free allowance is used up. */
  model(messages: AskMessage[]): Promise<string>;
  role: Role;
  today: string;
  company: string;
}
export interface AskOpen { label: string; screen: string; props?: Record<string, unknown> }
export interface AskReply {
  text: string;
  table?: { head: string[]; rows: string[][]; right?: number[] };
  open?: AskOpen[];
  /** Questions to try next, shown as buttons. */
  chips?: string[];
}
export class AskLimitError extends Error {}

const rupees = (paise: number) => formatINR(Math.round(paise), { symbol: true }).replace(/\.00$/, '');
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---------- screens the helper may open ----------
const SCREENS: Record<string, AskOpen & { owner?: boolean }> = {
  sales: { label: 'New Sales bill (F8)', screen: 'voucher', props: { type: 'sales' } },
  purchase: { label: 'New Purchase (F9)', screen: 'voucher', props: { type: 'purchase' } },
  receipt: { label: 'New Receipt (F6)', screen: 'voucher', props: { type: 'receipt' } },
  payment: { label: 'New Payment (F5)', screen: 'voucher', props: { type: 'payment' } },
  contra: { label: 'New Contra (F4)', screen: 'voucher', props: { type: 'contra' } },
  journal: { label: 'New Journal (F7)', screen: 'voucher', props: { type: 'journal' } },
  credit_note: { label: 'New Credit Note (sales return)', screen: 'voucher', props: { type: 'credit_note' } },
  debit_note: { label: 'New Debit Note (purchase return)', screen: 'voucher', props: { type: 'debit_note' } },
  sales_order: { label: 'New Sales Order', screen: 'voucher', props: { type: 'sales_order' } },
  new_party: { label: 'Create a party (Ledger)', screen: 'ledger-form' },
  new_item: { label: 'Create a Stock Item', screen: 'item-form' },
  parties: { label: 'Alter a party (Ledger)', screen: 'master-list', props: { kind: 'ledger', mode: 'alter' } },
  items: { label: 'Alter a Stock Item', screen: 'master-list', props: { kind: 'item', mode: 'alter' } },
  day_book: { label: 'Day Book', screen: 'day-book' },
  receivables: { label: 'Receivables (Outstandings)', screen: 'outstanding', props: { kind: 'receivable' } },
  payables: { label: 'Payables (Outstandings)', screen: 'outstanding', props: { kind: 'payable' } },
  stock_summary: { label: 'Stock Summary', screen: 'stock-summary' },
  sales_analysis: { label: 'Sales Analysis', screen: 'sales-analysis' },
  sales_register: { label: 'Sales Register', screen: 'register', props: { type: 'sales' } },
  purchase_register: { label: 'Purchase Register', screen: 'register', props: { type: 'purchase' } },
  alerts: { label: 'Alerts & Reminders', screen: 'alerts' },
  gst: { label: 'GST Returns & e-Way Bills', screen: 'gst' },
  gstr2b: { label: 'GSTR-2B Reconciliation', screen: 'gstr2b' },
  bank_reco: { label: 'Bank Reconciliation', screen: 'bank-reco' },
  pdc: { label: 'Post-dated Cheques', screen: 'pdc' },
  pending_orders: { label: 'Orders Pending', screen: 'pending-orders', props: { kind: 'sales' } },
  scheme_claims: { label: 'Scheme Claims', screen: 'scheme-claims' },
  tds: { label: 'TDS Register', screen: 'tds' },
  overview: { label: 'Sales Overview', screen: 'dashboard', owner: true },
  profit_loss: { label: 'Profit & Loss A/c', screen: 'profit-loss', owner: true },
  balance_sheet: { label: 'Balance Sheet', screen: 'balance-sheet', owner: true },
  trial_balance: { label: 'Trial Balance', screen: 'trial-balance', owner: true },
  edit_log: { label: 'Edit Log', screen: 'audit', owner: true },
  users: { label: 'Users and Passwords', screen: 'users', owner: true },
  company: { label: 'Company Settings', screen: 'company', owner: true },
  backup: { label: 'Backup', screen: 'backup', owner: true },
  gst_rate: { label: 'Change GST rate of many items', screen: 'gst-rate', owner: true },
};
const screenFor = (id: string | undefined, role: Role): AskOpen | null => {
  const s = id ? SCREENS[id] : undefined;
  if (!s || (s.owner && role === 'operator')) return null;
  return { label: s.label, screen: s.screen, ...(s.props ? { props: s.props } : {}) };
};

/** How things are done in Stockwell, for "how do I…" questions. Kept short: every question sends it to the AI. */
const HOW_TO = `
- Sales bill: F8 (or Gateway > Vouchers). Pick party, add items with qty, Ctrl+A saves. After saving, the bill can be printed (Ctrl+P) or sent on WhatsApp.
- Purchase: F9. Receipt (money received from a party): F6. Payment (money paid): F5. Contra (cash to bank, bank to cash): F4. Journal: F7. F10 lists every voucher type (Credit Note = sales return, Debit Note = purchase return, Sales Order, Delivery Note, Stock Journal, Physical Stock).
- Find any screen: Alt+G (Go To) and type its name.
- Change the working date: F2. Change a report's period: F2 on the report.
- New party: Gateway > Create > Ledger (group Sundry Debtors for customers, Sundry Creditors for suppliers). New item: Create > Stock Item. Change one: Gateway > Alter.
- Change or cancel a saved bill: open Day Book, pick the bill, press Enter to alter. Cancelling or deleting is for an Owner or Manager.
- What a party owes: Outstandings (Gateway > O) or Ledger Vouchers (Display More Reports > Ledger).
- Payment reminders on WhatsApp: Outstandings or Alerts & Reminders, then the WhatsApp button for the party.
- GST: GST Returns & e-Way Bills makes GSTR-1 and GSTR-3B files to upload on the GST portal, and e-Way Bill files.
- Stock: Stock Summary. Low stock and expiring batches: Alerts & Reminders.
- Sales by salesman, area, item or month: Display More Reports > Sales Analysis.
- Print or export any report: Ctrl+P prints, Ctrl+E saves it as a spreadsheet.
- Calculator: Ctrl+N. Leave a screen: Esc. Log out: Ctrl+Q on the Gateway.
- Users and passwords, company settings, backups: Owner or Manager only.
`.trim();

const SYSTEM = (today: string, company: string, role: Role) => `You are the router of "Ask Stockwell", a helper inside Stockwell, an accounting app like TallyPrime used by ${company}, a distributor in India. Today is ${today}. The person is ${role === 'operator' ? 'a Billing operator' : role === 'manager' ? 'a Manager' : 'the Owner'}.
Read the question and reply with ONE line of JSON only, no other words. Pick one "do":
{"do":"balance","party":"<name>"}  how much a party owes, or a ledger's balance (cash, bank)
{"do":"bills","party":"<name>"}  a party's pending bills
{"do":"outstanding","kind":"receivable"|"payable"}  who owes us (receivable) / whom we owe (payable), totals
{"do":"overdue"}  overdue bills, late payers
{"do":"sales","period":"<period>","by":"total"|"party"|"item"|"salesman"|"beat"|"month","party":"<name or empty>","item":"<name or empty>"}  sales figures, top customers, top items, sales of a salesman or area
{"do":"stock","item":"<name or empty>"}  stock of an item, or all stock
{"do":"low_stock"}  items to reorder
{"do":"vouchers","period":"<period>","type":"sales"|"purchase"|"receipt"|"payment"|"any"}  bills or entries made, how many, list of bills
{"do":"open","screen":"<screen>"}  only to open or go to a screen
{"do":"help","answer":"<2-4 short sentences>","screen":"<screen or empty>"}  how to do something in Stockwell, using ONLY the guide below
{"do":"unknown","answer":"<one short sentence>"}  anything else (not about these books or Stockwell)
<period> is one of: today, yesterday, this_week, last_7_days, this_month, last_month, last_30_days, this_year, last_year, or a month like 2026-10, or dates like 2026-10-01..2026-10-15.
<screen> is one of: ${Object.keys(SCREENS).join(', ')}.
Guide to Stockwell:
${HOW_TO}
Examples:
Q: how much does ramesh owe -> {"do":"balance","party":"ramesh"}
Q: sales this month -> {"do":"sales","period":"this_month","by":"total","party":"","item":""}
Q: top 5 customers last month -> {"do":"sales","period":"last_month","by":"party","party":"","item":""}
Q: how many bills today -> {"do":"vouchers","period":"today","type":"sales"}
Q: ghee stock -> {"do":"stock","item":"ghee"}
Q: how do I make a sales return -> {"do":"help","answer":"Open a Credit Note from F10 (Other Vouchers), pick the party and the items coming back, and save with Ctrl+A.","screen":"credit_note"}`;

// ---------- periods ----------
export function periodOf(p: string | undefined, today: string): { from: string; to: string; label: string } {
  const t = (p ?? '').trim().toLowerCase();
  const range = t.match(/^(\d{4}-\d{2}-\d{2})\s*\.\.\s*(\d{4}-\d{2}-\d{2})$/);
  if (range && range[1] <= range[2]) return { from: range[1], to: range[2] > today ? today : range[2], label: `${shortDate(range[1])} to ${shortDate(range[2])}` };
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return { from: t, to: t, label: `on ${shortDate(t)}` };
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(t)) {
    const r = monthRange(t);
    return { ...r, to: r.to > today ? today : r.to, label: `in ${new Date(`${t}-01T00:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })}` };
  }
  const month = today.slice(0, 7);
  const fy = financialYear(today);
  switch (t) {
    case 'today': return { from: today, to: today, label: 'today' };
    case 'yesterday': { const y = addDays(today, -1); return { from: y, to: y, label: 'yesterday' }; }
    case 'this_week': {
      const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday first
      return { from: addDays(today, -dow), to: today, label: 'this week' };
    }
    case 'last_7_days': return { from: addDays(today, -6), to: today, label: 'in the last 7 days' };
    case 'last_30_days': return { from: addDays(today, -29), to: today, label: 'in the last 30 days' };
    case 'last_month': { const r = monthRange(addDays(`${month}-01`, -1).slice(0, 7)); return { ...r, label: 'last month' }; }
    case 'this_year': return { from: fy.start, to: today, label: `this year (${fy.label})` };
    case 'last_year': { const ly = financialYear(addDays(fy.start, -1)); return { from: ly.start, to: ly.end, label: `last year (${ly.label})` }; }
    case 'this_month': default: return { from: `${month}-01`, to: today, label: 'this month' };
  }
}

// ---------- finding a party or item by a loosely typed name ----------
const norm = (s: string) => s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const STOP = new Set(['m', 's', 'ms', 'the', 'and', 'shop', 'store', 'stores', 'traders', 'trader', 'enterprises', 'agency', 'agencies']);
export function matchNames<T extends { name: string }>(rows: T[], wanted: string): { best: T | null; close: T[] } {
  const w = norm(wanted);
  if (!w) return { best: null, close: [] };
  const words = w.split(' ').filter((x) => x && !STOP.has(x));
  const scored = rows.map((r) => {
    const n = norm(r.name);
    let s = 0;
    if (n === w) s = 100;
    else if (n.startsWith(w)) s = 85;
    else if (n.includes(w)) s = 70;
    else if (words.length) {
      const nw = n.split(' ');
      const hit = words.filter((x) => nw.some((y) => y.startsWith(x) || (x.length >= 4 && y.includes(x)))).length;
      s = (hit / words.length) * 60;
    }
    return { r, s };
  }).filter((x) => x.s >= 40).sort((a, b) => b.s - a.s);
  if (!scored.length) return { best: null, close: [] };
  const top = scored[0];
  const near = scored.filter((x) => x.s >= top.s - 5);
  if (top.s === 100 || near.length === 1) return { best: top.r, close: [] };
  return { best: null, close: near.slice(0, 5).map((x) => x.r) };
}

// ---------- reading the AI's reply ----------
export interface Intent {
  do: string; party?: string; item?: string; kind?: string; period?: string; by?: string; type?: string; screen?: string; answer?: string;
}
export function readIntent(text: string): Intent | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  // The first complete {...}: small models sometimes add words after it.
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try {
        const o = JSON.parse(text.slice(start, i + 1));
        if (o && typeof o === 'object' && typeof o.do === 'string') {
          const s = (v: unknown) => (typeof v === 'string' ? v.slice(0, 400) : undefined);
          return { do: o.do, party: s(o.party), item: s(o.item), kind: s(o.kind), period: s(o.period), by: s(o.by), type: s(o.type), screen: s(o.screen), answer: s(o.answer) };
        }
      } catch { /* not JSON */ }
      return null;
    }
  }
  return null;
}

const NOT_ALLOWED: AskReply = { text: 'Your login cannot see this. An Owner or Manager can.' };
const failed = (status: number, body: any): AskReply =>
  status === 403 ? NOT_ALLOWED : { text: `Stockwell could not read that just now${body?.error ? `: ${body.error}` : ''}. Please try again.` };

// ---------- the answers, read from the books ----------
async function partyNamed(d: AskDeps, wanted: string | undefined, ask: (name: string) => string): Promise<{ party?: any; reply?: AskReply }> {
  if (!wanted?.trim()) return { reply: { text: 'Which party? Type its name, for example "How much does Ramesh Stores owe?"' } };
  const r = await d.get(`/api/ledgers?asOf=${d.today}`);
  if (r.status !== 200) return { reply: failed(r.status, r.body) };
  const { best, close } = matchNames(r.body as { name: string }[], wanted);
  if (best) return { party: best };
  if (close.length) return { reply: { text: `There are a few parties like "${wanted}". Which one?`, chips: close.map((c) => ask(c.name)) } };
  return { reply: { text: `No party or ledger is called "${wanted}". Check the spelling, or look in the list of parties.`, open: [screenFor('parties', d.role)!] } };
}

async function balance(d: AskDeps, i: Intent): Promise<AskReply> {
  const { party, reply } = await partyNamed(d, i.party, (n) => `How much does ${n} owe?`);
  if (!party) return reply!;
  const b = Number(party.balance) || 0;
  const isParty = /Sundry (Debtors|Creditors)/.test(party.group_name ?? '') || party.bill_wise;
  let text: string;
  if (!isParty) text = `${party.name} (${party.group_name}): ${rupees(Math.abs(b))} ${b >= 0 ? 'Dr' : 'Cr'} today.`;
  else if (b > 0) text = `${party.name} owes you ${rupees(b)}.`;
  else if (b < 0) text = `You owe ${party.name} ${rupees(-b)}.`;
  else text = `Nothing is due between you and ${party.name}. The account is settled.`;
  const out: AskReply = { text, open: [{ label: `Ledger of ${party.name}`, screen: 'ledger-report', props: { id: party.id } }] };
  if (isParty && b !== 0) {
    const bills = await d.get(`/api/reports/pending-bills/${party.id}`);
    if (bills.status === 200) {
      const open = (bills.body as any[]).filter((x) => x.pending !== 0);
      const late = open.filter((x) => x.overdue_days > 0);
      if (open.length) {
        const oldest = Math.max(...open.map((x) => x.age_days || 0));
        out.text += ` ${plural(open.length, 'bill')} pending, ${oldest > 0 ? `the oldest ${plural(oldest, 'day')} old` : 'made today'}${late.length ? `; ${late.length} past the due date (${rupees(Math.abs(late.reduce((a, x) => a + x.pending, 0)))})` : ''}.`;
        out.chips = [`Pending bills of ${party.name}`];
      }
    }
  }
  return out;
}

async function bills(d: AskDeps, i: Intent): Promise<AskReply> {
  const { party, reply } = await partyNamed(d, i.party, (n) => `Pending bills of ${n}`);
  if (!party) return reply!;
  const r = await d.get(`/api/reports/pending-bills/${party.id}`);
  if (r.status !== 200) return failed(r.status, r.body);
  const open = (r.body as any[]).filter((x) => x.pending !== 0).sort((a, b) => (a.bill_date ?? '').localeCompare(b.bill_date ?? ''));
  const link = { label: `Ledger of ${party.name}`, screen: 'ledger-report', props: { id: party.id } };
  if (!open.length) return { text: `${party.name} has no pending bills.`, open: [link] };
  const total = open.reduce((a, x) => a + x.pending, 0);
  const shown = open.slice(0, 10);
  return {
    text: `${party.name}: ${plural(open.length, 'pending bill')}, ${rupees(Math.abs(total))} in all${open.length > shown.length ? ` (the oldest ${shown.length} shown)` : ''}.`,
    table: {
      head: ['Bill', 'Date', 'Pending', 'Overdue'],
      rows: shown.map((x) => [x.ref || '—', x.bill_date ? shortDate(x.bill_date) : '', rupees(Math.abs(x.pending)), x.overdue_days > 0 ? plural(x.overdue_days, 'day') : '']),
      right: [2, 3],
    },
    open: [link, screenFor(total > 0 ? 'receivables' : 'payables', d.role)!],
  };
}

async function outstanding(d: AskDeps, i: Intent, onlyLate = false): Promise<AskReply> {
  const kind = i.kind === 'payable' ? 'payable' : 'receivable';
  const r = await d.get(`/api/reports/outstanding?kind=${kind}&asOf=${d.today}`);
  if (r.status !== 200) return failed(r.status, r.body);
  const sign = kind === 'payable' ? -1 : 1;
  const by = new Map<string, { amount: number; late: number; days: number }>();
  for (const b of r.body as any[]) {
    const e = by.get(b.ledger_name) ?? { amount: 0, late: 0, days: 0 };
    e.amount += sign * b.pending;
    // An advance or on-account amount lowers what is owed, but is never "late".
    if (b.overdue_days > 0 && sign * b.pending > 0) { e.late += sign * b.pending; e.days = Math.max(e.days, b.overdue_days); }
    by.set(b.ledger_name, e);
  }
  const rows = [...by.entries()].filter(([, e]) => (onlyLate ? e.late > 0 : e.amount > 0)).sort((a, b) => (onlyLate ? b[1].late - a[1].late : b[1].amount - a[1].amount));
  const total = rows.reduce((a, [, e]) => a + (onlyLate ? e.late : e.amount), 0);
  const late = rows.reduce((a, [, e]) => a + e.late, 0);
  const screen = screenFor(kind === 'payable' ? 'payables' : 'receivables', d.role)!;
  if (!rows.length) return { text: onlyLate ? 'No bills are past their due date. Every party is paying on time.' : kind === 'payable' ? 'You owe nothing to any supplier.' : 'No party owes you anything.', open: [screen] };
  const top = rows.slice(0, 8);
  const text = onlyLate
    ? `${plural(rows.length, 'party', 'parties')} ${rows.length === 1 ? 'is' : 'are'} late, ${rupees(total)} past the due date.`
    : kind === 'payable'
      ? `You owe ${rupees(total)} to ${plural(rows.length, 'supplier')}${late ? `, ${rupees(late)} of it past the due date` : ''}.`
      : `${plural(rows.length, 'party', 'parties')} ${rows.length === 1 ? 'owes' : 'owe'} you ${rupees(total)}${late ? `, ${rupees(late)} of it past the due date` : ''}.`;
  return {
    text: text + (rows.length > top.length ? ` The ${top.length} largest:` : ''),
    table: onlyLate
      ? { head: ['Party', 'Overdue', 'Most late'], rows: top.map(([n, e]) => [n, rupees(e.late), plural(e.days, 'day')]), right: [1, 2] }
      : { head: ['Party', 'Amount', 'Overdue'], rows: top.map(([n, e]) => [n, rupees(e.amount), e.late ? rupees(e.late) : '']), right: [1, 2] },
    open: [screen, ...(kind === 'receivable' ? [screenFor('alerts', d.role)!] : [])],
    chips: top.slice(0, 2).map(([n]) => `Pending bills of ${n}`),
  };
}

async function sales(d: AskDeps, i: Intent): Promise<AskReply> {
  const p = periodOf(i.period, d.today);
  const by = ['party', 'item', 'salesman', 'beat', 'month'].includes(i.by ?? '') ? i.by! : 'total';
  const q = new URLSearchParams({ by: by === 'total' ? 'month' : by, from: p.from, asOf: p.to });
  let about = '';
  if (i.party?.trim()) {
    const { party, reply } = await partyNamed(d, i.party, (n) => `Sales to ${n} ${p.label}`);
    if (!party) return reply!;
    q.set('partyId', String(party.id)); about = ` to ${party.name}`;
  }
  if (i.item?.trim()) {
    const r = await d.get('/api/items');
    if (r.status !== 200) return failed(r.status, r.body);
    const { best, close } = matchNames(r.body as { name: string }[], i.item);
    if (!best) return close.length ? { text: `Which item?`, chips: close.map((c) => `Sales of ${c.name} ${p.label}`) } : { text: `No item is called "${i.item}".` };
    q.set('itemId', String((best as any).id)); about += ` of ${best.name}`;
  }
  const r = await d.get(`/api/reports/sales-by?${q}`);
  if (r.status !== 200) return failed(r.status, r.body);
  const { rows, totals, itemLevel } = r.body as { rows: any[]; totals: any; itemLevel: boolean };
  const amount = itemLevel ? totals.value : totals.total;
  const open = [screenFor('sales_analysis', d.role)!, screenFor('sales_register', d.role)!];
  if (!rows.length || !amount) return { text: `No sales${about} ${p.label}.`, open };
  const head = `Sales${about} ${p.label}: ${rupees(amount)}${itemLevel ? ' before GST' : ''}${totals.bills ? ` from ${plural(totals.bills, 'bill')}` : ''}.`;
  if (by === 'total') return { text: head, open, chips: [`Top customers ${p.label.replace(/^in /, '')}`, `Top items ${p.label.replace(/^in /, '')}`] };
  const name = { party: 'Party', item: 'Item', salesman: 'Salesman', beat: 'Area', month: 'Month' }[by]!;
  const list = by === 'month' ? rows : rows.filter((x) => (itemLevel ? x.value : x.total) > 0).slice(0, 10);
  return {
    text: head + (by !== 'month' && rows.length > list.length ? ` The top ${list.length}:` : ''),
    table: {
      head: [name, itemLevel ? 'Value (before GST)' : 'Sales', ...(itemLevel ? ['Qty'] : ['Bills'])],
      rows: list.map((x) => [by === 'month' ? new Date(`${x.name}-01T00:00:00Z`).toLocaleString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : String(x.name), rupees(itemLevel ? x.value : x.total), String(itemLevel ? x.qty ?? '' : x.bills ?? '')]),
      right: [1, 2],
    },
    open,
  };
}

async function stock(d: AskDeps, i: Intent, onlyLow = false): Promise<AskReply> {
  const r = await d.get('/api/items');
  if (r.status !== 200) return failed(r.status, r.body);
  const items = r.body as { id: number; name: string; stock: number; unit: string; reorder_level: number; stock_group: string }[];
  const open = [screenFor('stock_summary', d.role)!];
  const qty = (x: { stock: number; unit: string }) => `${Math.round(x.stock * 1000) / 1000} ${x.unit ?? ''}`.trim();
  if (onlyLow) {
    const low = items.filter((x) => x.reorder_level > 0 && x.stock <= x.reorder_level).sort((a, b) => a.stock - b.stock);
    if (!low.length) return { text: 'No item is at or below its reorder level.', open };
    return {
      text: `${plural(low.length, 'item')} ${low.length === 1 ? 'is' : 'are'} at or below the reorder level.`,
      table: { head: ['Item', 'In stock', 'Reorder at'], rows: low.slice(0, 15).map((x) => [x.name, qty(x), String(x.reorder_level)]), right: [1, 2] },
      open: [...open, screenFor('alerts', d.role)!],
    };
  }
  if (i.item?.trim()) {
    const { best, close } = matchNames(items, i.item);
    // A word like "ghee" may fit several items: show them all.
    const hits = best ? [best] : close;
    if (!hits.length) {
      const byGroup = items.filter((x) => norm(x.stock_group ?? '').includes(norm(i.item!)));
      if (!byGroup.length) return { text: `No item is called "${i.item}".`, open };
      hits.push(...byGroup);
    }
    if (hits.length === 1) return { text: `${hits[0].name}: ${qty(hits[0])} in stock today.`, open };
    return { text: `Stock today of the items like "${i.item}":`, table: { head: ['Item', 'In stock'], rows: hits.slice(0, 15).map((x) => [x.name, qty(x)]), right: [1] }, open };
  }
  const inStock = items.filter((x) => x.stock > 0).length;
  return { text: `${plural(items.length, 'item')} in all, ${inStock} in stock today. Ask about one item by name, or open the Stock Summary for the value.`, open, chips: ['Which items are low on stock?'] };
}

const TYPE_LABEL: Record<string, string> = {
  sales: 'Sales', purchase: 'Purchase', receipt: 'Receipt', payment: 'Payment', contra: 'Contra', journal: 'Journal', credit_note: 'Credit Note', debit_note: 'Debit Note',
  sales_order: 'Sales Order', purchase_order: 'Purchase Order', delivery_note: 'Delivery Note', receipt_note: 'Receipt Note', stock_journal: 'Stock Journal', physical_stock: 'Physical Stock',
  rejection_in: 'Rejection In', rejection_out: 'Rejection Out', memorandum: 'Memorandum', reversing_journal: 'Reversing Journal',
};
async function vouchers(d: AskDeps, i: Intent): Promise<AskReply> {
  const p = periodOf(i.period, d.today);
  if (daysBetween(p.from, p.to) > 92) p.from = addDays(p.to, -92);
  const r = await d.get(`/api/reports/day-book?from=${p.from}&asOf=${p.to}`);
  if (r.status !== 200) return failed(r.status, r.body);
  const list = (r.body as any[]).filter((v) => !v.cancelled && !v.optional);
  const type = i.type && TYPE_LABEL[i.type] ? i.type : '';
  const open = [screenFor('day_book', d.role)!];
  if (type) {
    const of = list.filter((v) => v.type === type);
    if (!of.length) return { text: `No ${TYPE_LABEL[type]} entries ${p.label}.`, open };
    const shown = of.slice(-10).reverse();
    return {
      text: `${plural(of.length, `${TYPE_LABEL[type]} entry`, `${TYPE_LABEL[type]} entries`)} ${p.label}, ${rupees(of.reduce((a, v) => a + (v.total || 0), 0))} in all${of.length > shown.length ? `. The latest ${shown.length}:` : '.'}`,
      table: { head: ['No.', 'Date', 'Party', 'Amount'], rows: shown.map((v) => [String(v.number ?? ''), shortDate(v.date), v.particulars ?? '', rupees(v.total || 0)]), right: [3] },
      open,
    };
  }
  if (!list.length) return { text: `Nothing was entered ${p.label}.`, open };
  const by = new Map<string, { n: number; total: number }>();
  for (const v of list) { const e = by.get(v.type) ?? { n: 0, total: 0 }; e.n++; e.total += v.total || 0; by.set(v.type, e); }
  return {
    text: `${plural(list.length, 'entry', 'entries')} ${p.label}:`,
    table: { head: ['Type', 'Count', 'Amount'], rows: [...by.entries()].sort((a, b) => b[1].n - a[1].n).map(([t, e]) => [TYPE_LABEL[t] ?? t, String(e.n), rupees(e.total)]), right: [1, 2] },
    open,
  };
}

/** Without the AI (allowance used up, or it failed): the guide's lines that share the most words with the question. */
export function offline(question: string, role: Role): AskReply {
  const words = norm(question).split(' ').filter((w) => w.length > 2 && !['how', 'the', 'what', 'can', 'does', 'make', 'where', 'show', 'with'].includes(w));
  const lines = HOW_TO.split('\n').map((l) => l.replace(/^- /, ''));
  const best = lines.map((l) => ({ l, s: words.filter((w) => norm(l).includes(w)).length })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 2);
  const open = Object.entries(SCREENS).filter(([id, s]) => words.some((w) => norm(`${id} ${s.label}`).includes(w))).map(([id]) => screenFor(id, role)).filter((x): x is AskOpen => !!x).slice(0, 3);
  return best.length || open.length
    ? { text: best.map((x) => x.l).join('\n') || 'These screens may help:', open }
    : { text: 'Press Alt+G (Go To) and type the name of what you are looking for, for example "receipt" or "stock".' };
}

/** Answers one question. */
export async function answer(question: string, earlier: string[], d: AskDeps): Promise<AskReply> {
  const q = question.trim().slice(0, 500);
  if (!q) return { text: 'Type a question, for example "How much does Ramesh Stores owe?"' };
  const messages: AskMessage[] = [{ role: 'system', content: SYSTEM(d.today, d.company, d.role) }];
  // The last few questions, so "and last month?" can follow on.
  for (const e of earlier.slice(-3)) messages.push({ role: 'user', content: `Earlier question (for context only): ${String(e).slice(0, 300)}` });
  messages.push({ role: 'user', content: q });
  let intent: Intent | null = null;
  const said = await d.model(messages);
  intent = readIntent(said);
  if (!intent) return said.trim() && !said.includes('{') ? { text: said.trim().slice(0, 600) } : offline(q, d.role);
  switch (intent.do) {
    case 'balance': return balance(d, intent);
    case 'bills': return bills(d, intent);
    case 'outstanding': return outstanding(d, intent);
    case 'overdue': return outstanding(d, { do: 'outstanding', kind: 'receivable' }, true);
    case 'sales': return sales(d, intent);
    case 'stock': return stock(d, intent);
    case 'low_stock': return stock(d, intent, true);
    case 'vouchers': return vouchers(d, intent);
    case 'open': {
      const s = screenFor(intent.screen, d.role);
      return s ? { text: `Here is ${s.label}.`, open: [s] } : intent.screen && SCREENS[intent.screen] ? NOT_ALLOWED : offline(q, d.role);
    }
    case 'help': {
      const s = screenFor(intent.screen, d.role);
      return { text: (intent.answer || offline(q, d.role).text).slice(0, 700), ...(s ? { open: [s] } : {}) };
    }
    default:
      return { text: intent.answer?.trim() ? `${intent.answer.slice(0, 300)}\nI can tell you about this firm's sales, dues, bills and stock, and how to do things in Stockwell.` : 'I can tell you about this firm\'s sales, dues, bills and stock, and how to do things in Stockwell.' };
  }
}

// ---------- Cloudflare's AI ----------
/**
 * The models tried, smallest-cost first. Cloudflare gives every account 10,000 free "neurons" a day (renewed at
 * 5:30 am in India); a question here takes one short call, about 20-60 neurons on these models. A model that is not
 * on the free plan (or retired) is skipped and the next one tried; the one that worked is tried first next time.
 */
export const DEFAULT_MODELS = ['@cf/meta/llama-3.1-8b-instruct-fast', '@cf/meta/llama-3.1-8b-instruct', '@cf/meta/llama-3.2-3b-instruct', '@cf/meta/llama-3.2-1b-instruct'];

const isLimit = (msg: string) => /4006|daily free allocation|neurons? (limit|allocation)|exceeded.*(neuron|allocation)|capacity.*free/i.test(msg);

export async function runModels(opts: {
  models: string[]; first?: string; messages: AskMessage[];
  call(model: string, messages: AskMessage[]): Promise<unknown>;
  worked(model: string): void;
}): Promise<string> {
  const order = opts.first && opts.models.includes(opts.first) ? [opts.first, ...opts.models.filter((m) => m !== opts.first)] : opts.models;
  let last = '';
  for (const m of order) {
    try {
      const out = await opts.call(m, opts.messages) as { response?: unknown } | string;
      const text = typeof out === 'string' ? out : typeof out?.response === 'string' ? out.response : out?.response ? JSON.stringify(out.response) : '';
      if (!text) { last = 'empty answer'; continue; }
      opts.worked(m);
      return text;
    } catch (e) {
      last = String((e as Error)?.message ?? e);
      if (isLimit(last)) throw new AskLimitError(last);
    }
  }
  throw new Error(last || 'no model answered');
}
