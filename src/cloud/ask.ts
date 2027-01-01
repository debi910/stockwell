// "Ask Stockwell": a helper that answers questions about the books in plain words, on Cloudflare's free AI.
//
// The AI only works out what is being asked (which report, which party, which days). The figures always come from the
// books themselves, read through the same rules as the screens, so a Billing operator is never told what their login
// cannot see, and no figure is ever made up by the AI. It only reads: it never saves, changes or deletes anything.
// Nothing is kept on the server except a count of today's questions (the chat itself stays in the browser).
import { formatINR } from '../core/money';
import { addDays, daysBetween, financialYear, monthRange, shortDate } from '../core/dates';
import { findGuide, GUIDE_MENU, guideById, type Guide } from './askGuides';
import { brief, capped, compare, itemProfile, lapsed, margin, partyProfile, slowStock } from './askInsight';

export type Role = 'owner' | 'manager' | 'operator';
export interface AskMessage { role: 'system' | 'user' | 'assistant'; content: string }
export interface AskDeps {
  /** A read of the books, as the person asking (their login's rules apply). */
  get(path: string): Promise<{ status: number; body: any }>;
  /** Asks the AI; returns its text. Throws AskLimitError when the day's free allowance is used up.
   *  "route" works out the question (a line of JSON); "explain" writes a few sentences about figures. */
  model(messages: AskMessage[], purpose?: 'route' | 'explain'): Promise<string>;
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
  /** "What this means": a few sentences by the AI about the figures above, each of its numbers checked against them. */
  insight?: string;
  /** Further answers under this one (a question that asked several things, or a second list). */
  more?: AskReply[];
}
export class AskLimitError extends Error {}

export const rupees = (paise: number) => formatINR(Math.round(paise), { symbol: true }).replace(/\.00$/, '');
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** To the rupee, for summaries (profit, expenses) where paise only get in the way. */
export const roughly = (paise: number) => rupees(Math.round(paise / 100) * 100);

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
export const screenFor = (id: string | undefined, role: Role): AskOpen | null => {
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
Read the question (it may be in English, Hindi or Odia, in any script, with spelling mistakes) and reply with ONE line of JSON only, no other words. Pick one "do":
{"do":"balance","party":"<name>"}  how much a party owes, or a ledger's balance (cash, bank)
{"do":"bills","party":"<name>"}  a party's pending bills
{"do":"outstanding","kind":"receivable"|"payable"}  who owes us (receivable) / whom we owe (payable), totals
{"do":"overdue"}  overdue bills, late payers
{"do":"sales","period":"<period>","by":"total"|"party"|"item"|"brand"|"salesman"|"beat"|"month","party":"<name or empty>","item":"<name or empty>","salesman":"<name or empty>","area":"<name or empty>"}  sales figures, how much a party bought, top customers, top items, sales by salesman or area, sales of one salesman or one area
{"do":"purchases","period":"<period>","by":"total"|"party"|"month","party":"<supplier or empty>"}  purchases, how much was bought from a supplier
{"do":"collections","period":"<period>","by":"total"|"party"|"salesman"|"beat","party":"<name or empty>","salesman":"<name or empty>","area":"<name or empty>"}  money received from parties, collections of a salesman or area
{"do":"profit","period":"<period>"}  profit, gross profit, how the business is doing
{"do":"expenses","period":"<period>"}  expenses: rent, salary, freight, electricity and other costs
{"do":"cash_bank"}  cash in hand and bank balances
{"do":"gst","period":"<period>"}  GST to pay, input tax credit, GSTR-3B figures
{"do":"reminder","party":"<name or empty>"}  when a party was last sent a payment reminder (WhatsApp follow-up); empty party = who was reminded, and late payers not reminded
{"do":"stock","item":"<name or empty>"}  stock of an item, or all stock
{"do":"low_stock"}  items to reorder
{"do":"vouchers","period":"<period>","type":"sales"|"purchase"|"receipt"|"payment"|"any"}  bills or entries made, how many, list of bills
{"do":"brief"}  how the business is doing overall, a summary of the day or month, what needs attention, what to focus on
{"do":"compare","metric":"sales"|"purchases"|"collections"|"profit"|"expenses","period":"<period>","against":"previous"|"last_year"|"<period>","by":"party"|"item"|"brand"|"salesman"|"beat"}  compare with an earlier period, growth or fall, WHY sales or profit went up or down, which parties, items or expenses changed most
{"do":"party","party":"<name>"}  everything about one party: how they are doing, their buying trend, payments, what they buy, whether to give more credit
{"do":"item","item":"<name>"}  everything about one item: how it is selling, how many days the stock lasts, its margin, who buys it
{"do":"lapsed","days":<number, default 30>}  customers who stopped buying, lost or inactive customers, who buys less than before
{"do":"slow_stock","days":<number, default 60>}  stock that is not selling, dead or slow stock, money stuck in stock, total stock value
{"do":"margin","period":"<period>","by":"item"|"brand"}  which items or brands (companies like Patanjali, Parag) earn the most over cost, low-margin items
{"do":"open","screen":"<screen>"}  only to open or go to a screen
{"do":"setup","guide":"<guide id>"}  how to set up or do one of these, step by step (pick the closest): ${GUIDE_MENU}
{"do":"help","answer":"<2-4 short sentences>","screen":"<screen or empty>"}  how to do something else in Stockwell, using ONLY the guide below
{"do":"unknown","answer":"<one short sentence>"}  anything else (not about these books or Stockwell)
When one question asks for two or three different things, reply {"asks":[{...},{...}]} with one object for each.
<period> is one of: today, yesterday, this_week, last_7_days, this_month, last_month, last_30_days, this_year, last_year, or a month like 2026-10, or dates like 2026-10-01..2026-10-15.
<screen> is one of: ${Object.keys(SCREENS).join(', ')}.
Guide to Stockwell:
${HOW_TO}
Examples:
Q: how much does ramesh owe -> {"do":"balance","party":"ramesh"}
Q: sales this month -> {"do":"sales","period":"this_month","by":"total","party":"","item":""}
Q: top 5 customers last month -> {"do":"sales","period":"last_month","by":"party","party":"","item":""}
Q: how many bills today -> {"do":"vouchers","period":"today","type":"sales"}
Q: area wise sales this month -> {"do":"sales","period":"this_month","by":"beat","party":"","item":"","salesman":"","area":""}
Q: how much did ravi sell last month -> {"do":"sales","period":"last_month","by":"total","party":"","item":"","salesman":"ravi","area":""}
Q: how much billing has sharma stores done this year -> {"do":"sales","period":"this_year","by":"total","party":"sharma stores","item":"","salesman":"","area":""}
Q: collection by salesman this week -> {"do":"collections","period":"this_week","by":"salesman","party":"","salesman":"","area":""}
Q: when did we last remind sharma stores -> {"do":"reminder","party":"sharma stores"}
Q: profit this month -> {"do":"profit","period":"this_month"}
Q: how much GST to pay this month -> {"do":"gst","period":"this_month"}
Q: ghee stock -> {"do":"stock","item":"ghee"}
Q: how is my business doing -> {"do":"brief"}
Q: aaj ka hisab batao -> {"do":"brief"}
Q: why are sales down this month -> {"do":"compare","metric":"sales","period":"this_month","against":"previous","by":"party"}
Q: compare item sales with last year -> {"do":"compare","metric":"sales","period":"this_month","against":"last_year","by":"item"}
Q: did profit go up in november compared to october -> {"do":"compare","metric":"profit","period":"2026-11","against":"2026-10"}
Q: tell me about sharma stores -> {"do":"party","party":"sharma stores"}
Q: should I give more credit to maa tarini -> {"do":"party","party":"maa tarini"}
Q: how is cow ghee selling -> {"do":"item","item":"cow ghee"}
Q: which shops stopped ordering -> {"do":"lapsed","days":30}
Q: dead stock -> {"do":"slow_stock","days":60}
Q: which brand gives best margin this year -> {"do":"margin","period":"this_year","by":"brand"}
Q: ramesh ka kitna baki hai -> {"do":"balance","party":"ramesh"}
Q: sales today and who owes the most -> {"asks":[{"do":"sales","period":"today","by":"total","party":"","item":""},{"do":"outstanding","kind":"receivable"}]}
Q: how do i connect the office computer -> {"do":"setup","guide":"office_pc"}
Q: password bhul gaya -> {"do":"setup","guide":"login"}
Q: how to file gstr1 -> {"do":"setup","guide":"gst"}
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
export const norm = (s: string) => s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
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
  salesman?: string; area?: string; metric?: string; against?: string; days?: number; guide?: string;
  /** When one question asks several things. */
  asks?: Intent[];
}
function toIntent(o: any): Intent {
  const s = (v: unknown) => (typeof v === 'string' ? v.slice(0, 400) : undefined);
  const n = Number(o.days);
  return {
    do: String(o.do).slice(0, 40), party: s(o.party), item: s(o.item), kind: s(o.kind), period: s(o.period), by: s(o.by), type: s(o.type), screen: s(o.screen),
    answer: s(o.answer), salesman: s(o.salesman), area: s(o.area), metric: s(o.metric), against: s(o.against), guide: s(o.guide), ...(Number.isFinite(n) && n > 0 ? { days: n } : {}),
  };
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
          return toIntent(o);
        }
        // Several questions at once: {"asks":[{...},{...}]}, the first stands for all of them here.
        if (o && Array.isArray(o.asks) && o.asks.length && typeof o.asks[0]?.do === 'string') {
          return { ...toIntent(o.asks[0]), asks: o.asks.filter((x: any) => x && typeof x.do === 'string').slice(0, 3).map(toIntent) };
        }
      } catch { /* not JSON */ }
      return null;
    }
  }
  return null;
}

export const NOT_ALLOWED: AskReply = { text: 'Your login cannot see this. An Owner or Manager can.' };
export const failed = (status: number, body: any): AskReply =>
  status === 403 ? NOT_ALLOWED : { text: `Stockwell could not read that just now${body?.error ? `: ${body.error}` : ''}. Please try again.` };

// ---------- the answers, read from the books ----------
export async function partyNamed(d: AskDeps, wanted: string | undefined, ask: (name: string) => string): Promise<{ party?: any; reply?: AskReply }> {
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
  const by = ['party', 'item', 'brand', 'salesman', 'beat', 'month'].includes(i.by ?? '') ? i.by! : 'total';
  // Every item's lines over a long period is a heavy read: item by item, 3 months at most (see ITEM_DAYS).
  const { p, note } = by === 'item' || by === 'brand' ? capped(periodOf(i.period, d.today)) : { p: periodOf(i.period, d.today), note: '' };
  const q = new URLSearchParams({ by: by === 'total' ? 'month' : by === 'brand' ? 'stock_group' : by, from: p.from, asOf: p.to });
  let about = '';
  if (i.party?.trim()) {
    const { party, reply } = await partyNamed(d, i.party, (n) => `Sales to ${n} ${p.label}`);
    if (!party) return reply!;
    q.set('partyId', String(party.id)); about = ` to ${party.name}`;
  }
  const who = await salesmanOrArea(d, i);
  if (who.reply) return who.reply;
  if (who.salesman) { q.set('salesman', who.salesman); about += ` by ${who.salesman}`; }
  if (who.area) { q.set('beat', who.area); about += ` in ${who.area}`; }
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
  let head = `Sales${about} ${p.label}: ${rupees(amount)}${itemLevel ? ' before GST' : ''}${totals.bills ? ` from ${plural(totals.bills, 'bill')}` : ''}.`;
  if (by === 'total') return { text: head, open, chips: [`Top customers ${p.label.replace(/^in /, '')}`, `Top items ${p.label.replace(/^in /, '')}`] };
  if (note) head += note;
  const name = { party: 'Party', item: 'Item', brand: 'Brand', salesman: 'Salesman', beat: 'Area', month: 'Month' }[by]!;
  const list = by === 'month' ? rows : rows.filter((x) => (itemLevel ? x.value : x.total) > 0).slice(0, 10);
  // By salesman or area: what they collected and what is still due from their parties, as Sales Analysis shows.
  const money = !itemLevel && (by === 'salesman' || by === 'beat');
  return {
    text: head + (by !== 'month' && rows.length > list.length ? ` The top ${list.length}:` : ''),
    table: {
      head: [name, itemLevel ? 'Value (before GST)' : 'Sales', ...(itemLevel ? ['Qty'] : ['Bills']), ...(money ? ['Collected', 'Due now'] : [])],
      rows: list.map((x) => [by === 'month' ? monthName(x.name) : String(x.name), rupees(itemLevel ? x.value : x.total), String(itemLevel ? x.qty ?? '' : x.bills ?? ''),
        ...(money ? [rupees(x.collected || 0), rupees(x.outstanding || 0)] : [])]),
      right: money ? [1, 2, 3, 4] : [1, 2],
    },
    open,
  };
}

export const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });

/** A salesman or area named loosely ("ravi", "old town"), matched to the names used on bills and parties. */
async function salesmanOrArea(d: AskDeps, i: Intent): Promise<{ salesman?: string; area?: string; reply?: AskReply }> {
  const out: { salesman?: string; area?: string; reply?: AskReply } = {};
  if (!i.salesman?.trim() && !i.area?.trim()) return out;
  const r = await d.get(`/api/ledgers?asOf=${d.today}`);
  if (r.status !== 200) return { reply: failed(r.status, r.body) };
  const ledgers = r.body as { salesman?: string; beat?: string }[];
  const names = (k: 'salesman' | 'beat') => [...new Set(ledgers.map((l) => (l[k] ?? '').trim()).filter(Boolean))].map((name) => ({ name }));
  if (i.salesman?.trim()) {
    const sm = await d.get('/api/salesmen');
    const list = sm.status === 200 ? (sm.body as { name: string }[]).map((x) => ({ name: x.name })) : names('salesman');
    const { best, close } = matchNames(list, i.salesman);
    if (!best) return { reply: close.length ? { text: 'Which salesman?', chips: close.map((c) => `Sales by ${c.name} this month`) } : { text: `No salesman is called "${i.salesman}".` } };
    out.salesman = best.name;
  }
  if (i.area?.trim()) {
    const { best, close } = matchNames(names('beat'), i.area);
    if (!best) return { reply: close.length ? { text: 'Which area?', chips: close.map((c) => `Sales in ${c.name} this month`) } : { text: `No party has the area "${i.area}".` } };
    out.area = best.name;
  }
  return out;
}

async function purchases(d: AskDeps, i: Intent): Promise<AskReply> {
  const p = periodOf(i.period, d.today);
  const r = await d.get(`/api/reports/register?type=purchase&from=${p.from}&asOf=${p.to}`);
  if (r.status !== 200) return failed(r.status, r.body);
  let rows = (r.body.rows as { party: string; date: string; total: number; cancelled: number }[]).filter((x) => !x.cancelled);
  let about = '';
  if (i.party?.trim()) {
    const { best, close } = matchNames([...new Set(rows.map((x) => x.party ?? ''))].filter(Boolean).map((name) => ({ name })), i.party);
    if (!best) return close.length ? { text: 'Which supplier?', chips: close.map((c) => `Purchases from ${c.name} ${p.label}`) } : { text: `No purchases from "${i.party}" ${p.label}.` };
    rows = rows.filter((x) => x.party === best.name); about = ` from ${best.name}`;
  }
  const open = [screenFor('purchase_register', d.role)!];
  if (!rows.length) return { text: `No purchases${about} ${p.label}.`, open };
  const total = rows.reduce((a, x) => a + x.total, 0);
  const head = `Purchases${about} ${p.label}: ${rupees(total)} from ${plural(rows.length, 'bill')}.`;
  const by = i.by === 'party' || i.by === 'month' ? i.by : 'total';
  if (by === 'total') return { text: head, open, chips: [`Purchases by supplier ${p.label.replace(/^in /, '')}`] };
  const groups = new Map<string, { total: number; n: number }>();
  for (const x of rows) { const k = by === 'month' ? x.date.slice(0, 7) : x.party || '(no party)'; const e = groups.get(k) ?? { total: 0, n: 0 }; e.total += x.total; e.n++; groups.set(k, e); }
  const list = [...groups.entries()].sort((a, b) => (by === 'month' ? a[0].localeCompare(b[0]) : b[1].total - a[1].total)).slice(0, 12);
  return { text: head, table: { head: [by === 'month' ? 'Month' : 'Supplier', 'Purchases', 'Bills'], rows: list.map(([k, e]) => [by === 'month' ? monthName(k) : k, rupees(e.total), String(e.n)]), right: [1, 2] }, open };
}

async function collections(d: AskDeps, i: Intent): Promise<AskReply> {
  const p = periodOf(i.period, d.today);
  const by = i.by === 'salesman' || i.by === 'beat' || i.by === 'party' ? i.by : 'party';
  const q = new URLSearchParams({ by, from: p.from, asOf: p.to });
  let about = '';
  if (i.party?.trim()) {
    const { party, reply } = await partyNamed(d, i.party, (n) => `Money received from ${n} ${p.label}`);
    if (!party) return reply!;
    q.set('partyId', String(party.id)); about = ` from ${party.name}`;
  }
  const who = await salesmanOrArea(d, i);
  if (who.reply) return who.reply;
  if (who.salesman) { q.set('salesman', who.salesman); about += ` by ${who.salesman}`; }
  if (who.area) { q.set('beat', who.area); about += ` in ${who.area}`; }
  const r = await d.get(`/api/reports/sales-by?${q}`);
  if (r.status !== 200) return failed(r.status, r.body);
  const rows = (r.body.rows as { name: string; collected: number; outstanding: number }[]).filter((x) => x.collected > 0).sort((a, b) => b.collected - a.collected);
  const open = [screenFor('sales_analysis', d.role)!, screenFor('receivables', d.role)!];
  if (!rows.length) return { text: `No money was received${about} ${p.label}.`, open };
  const total = rows.reduce((a, x) => a + x.collected, 0);
  const head = `Received${about} ${p.label}: ${rupees(total)}.`;
  if (i.by === 'total' || (i.party?.trim() && by === 'party')) return { text: head, open, chips: [`Collections by salesman ${p.label.replace(/^in /, '')}`] };
  const name = { party: 'Party', salesman: 'Salesman', beat: 'Area' }[by];
  const list = rows.slice(0, 10);
  return {
    text: head + (rows.length > list.length ? ` The top ${list.length}:` : ''),
    table: { head: [name, 'Received', 'Still due'], rows: list.map((x) => [x.name, rupees(x.collected), rupees(x.outstanding || 0)]), right: [1, 2] },
    open,
  };
}

type PlNode = { name: string; balance: number; groups: PlNode[]; ledgers: { name: string; balance: number }[] };
async function profitAndLoss(d: AskDeps, i: Intent) {
  const p = periodOf(i.period ?? 'this_year', d.today);
  const r = await d.get(`/api/reports/profit-loss?from=${p.from}&asOf=${p.to}`);
  return { p, r };
}
const sumNodes = (list: PlNode[]) => list.reduce((a, n) => a + n.balance, 0);

async function profit(d: AskDeps, i: Intent): Promise<AskReply> {
  const { p, r } = await profitAndLoss(d, i);
  if (r.status !== 200) return failed(r.status, r.body);
  const pl = r.body as { grossProfit: number; netProfit: number; tradingCr: PlNode[]; indirectDr: PlNode[]; indirectCr: PlNode[] };
  const sales = -sumNodes(pl.tradingCr);
  const expenses = sumNodes(pl.indirectDr);
  const word = (x: number) => (x >= 0 ? `profit of ${roughly(x)}` : `loss of ${roughly(-x)}`);
  return {
    text: `${p.label[0].toUpperCase()}${p.label.slice(1)}: a net ${word(pl.netProfit)}. Gross profit ${roughly(pl.grossProfit)}${sales ? ` (${(pl.grossProfit / sales * 100).toFixed(1)}% of sales of ${roughly(sales)} before GST)` : ''}, less running expenses of ${roughly(expenses)}${sumNodes(pl.indirectCr) ? `, plus other income of ${roughly(-sumNodes(pl.indirectCr))}` : ''}. Closing stock is counted at cost.`,
    open: [screenFor('profit_loss', d.role)!],
    chips: [`Expenses ${p.label.replace(/^in /, '')}`],
  };
}

async function expenses(d: AskDeps, i: Intent): Promise<AskReply> {
  const { p, r } = await profitAndLoss(d, i);
  if (r.status !== 200) return failed(r.status, r.body);
  const pl = r.body as { tradingDr: PlNode[]; indirectDr: PlNode[] };
  // Direct expenses other than purchases (freight inward, wages) and every indirect expense, by ledger.
  const flat: { name: string; balance: number }[] = [];
  const walk = (n: PlNode) => { for (const l of n.ledgers) if (l.balance) flat.push(l); n.groups.forEach(walk); };
  pl.indirectDr.forEach(walk);
  const running = flat.reduce((a, x) => a + x.balance, 0);
  pl.tradingDr.filter((n) => n.name !== 'Purchase Accounts').forEach(walk);
  const open = [screenFor('profit_loss', d.role)!];
  if (!flat.length) return { text: `No expenses were booked ${p.label}.`, open };
  flat.sort((a, b) => b.balance - a.balance);
  const total = flat.reduce((a, x) => a + x.balance, 0);
  return {
    text: `Expenses ${p.label}: ${roughly(total)}${total !== running ? ` (${roughly(total - running)} of it, like freight inward, is part of the cost of the goods; the rest, ${roughly(running)}, is running expenses)` : ''}${flat.length > 10 ? '. The largest 10:' : '.'}`,
    table: { head: ['Expense', 'Amount'], rows: flat.slice(0, 10).map((x) => [x.name, roughly(x.balance)]), right: [1] },
    open,
  };
}

async function cashBank(d: AskDeps): Promise<AskReply> {
  const r = await d.get(`/api/dashboard?asOf=${d.today}`);
  if (r.status !== 200) return failed(r.status, r.body);
  const m = r.body.money as { total: number; accounts: { name: string; balance: number }[] };
  return {
    text: `Cash and bank today: ${rupees(m.total)} in all.`,
    ...(m.accounts.length ? { table: { head: ['Account', 'Balance'], rows: m.accounts.map((a) => [a.name, `${rupees(Math.abs(a.balance))}${a.balance < 0 ? ' Cr (overdrawn)' : ''}`]), right: [1] } } : {}),
    open: [screenFor('day_book', d.role)!],
  };
}

async function gst(d: AskDeps, i: Intent): Promise<AskReply> {
  const p = periodOf(i.period ?? 'this_month', d.today);
  const month = p.from.slice(0, 7);
  const toMonth = p.to.slice(0, 7);
  const r = await d.get(`/api/gst/gstr3b?period=${month}${toMonth !== month ? `&toPeriod=${toMonth}` : ''}`);
  if (r.status !== 200) return failed(r.status, r.body);
  const g = r.body as { outward: { taxable: number; igst: number; cgst: number; sgst: number }; itc: { igst: number; cgst: number; sgst: number }; payable: { igst: number; cgst: number; sgst: number }; carryForward?: { igst: number; cgst: number; sgst: number } };
  const t = (x: { igst: number; cgst: number; sgst: number }) => x.igst + x.cgst + x.sgst;
  const label = month === toMonth ? monthName(month) : `${monthName(month)} to ${monthName(toMonth)}`;
  return {
    text: `GST for ${label}: tax on sales ${rupees(t(g.outward))} (on ${rupees(g.outward.taxable)} of taxable sales), input credit on purchases ${rupees(t(g.itc))}, so ${rupees(t(g.payable))} to pay in cash${g.carryForward && t(g.carryForward) > 0 ? `, and ${rupees(t(g.carryForward))} of credit carried to next month` : ''}. Check the input credit against GSTR-2B before filing.`,
    table: { head: ['', 'IGST', 'CGST', 'SGST'], rows: [['Tax on sales', rupees(g.outward.igst), rupees(g.outward.cgst), rupees(g.outward.sgst)], ['Input credit', rupees(g.itc.igst), rupees(g.itc.cgst), rupees(g.itc.sgst)], ['To pay', rupees(g.payable.igst), rupees(g.payable.cgst), rupees(g.payable.sgst)]], right: [1, 2, 3] },
    open: [screenFor('gst', d.role)!],
  };
}

const when = (iso: string) => {
  const local = new Date(new Date(iso).getTime() + 330 * 60_000).toISOString();
  return `${shortDate(local.slice(0, 10))}, ${local.slice(11, 16)}`;
};
async function reminder(d: AskDeps, i: Intent): Promise<AskReply> {
  const open = [screenFor('receivables', d.role)!, screenFor('alerts', d.role)!];
  if (i.party?.trim()) {
    const { party, reply } = await partyNamed(d, i.party, (n) => `When was ${n} last reminded?`);
    if (!party) return reply!;
    const r = await d.get(`/api/reports/reminders?ledgerId=${party.id}`);
    if (r.status !== 200) return failed(r.status, r.body);
    const last = (r.body as { at: string; user_name: string | null; due: number; times: number }[])[0];
    if (!last) return { text: `No payment reminder has been sent to ${party.name} from Stockwell yet.`, open, chips: [`Pending bills of ${party.name}`] };
    const days = daysBetween(new Date(new Date(last.at).getTime() + 330 * 60_000).toISOString().slice(0, 10), d.today);
    return {
      text: `${party.name} was last reminded on WhatsApp ${days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`} (${when(last.at)})${last.user_name ? ` by ${last.user_name}` : ''}, when ${rupees(last.due)} was due. ${plural(last.times, 'reminder')} sent in all.`,
      open, chips: [`How much does ${party.name} owe?`],
    };
  }
  const [rem, out] = await Promise.all([d.get('/api/reports/reminders'), d.get(`/api/reports/outstanding?kind=receivable&asOf=${d.today}`)]);
  if (rem.status !== 200) return failed(rem.status, rem.body);
  if (out.status !== 200) return failed(out.status, out.body);
  const last = new Map((rem.body as { party: string; at: string }[]).map((x) => [x.party, x.at]));
  // Late payers who were never reminded, or not in the last 7 days.
  const late = new Map<string, number>();
  for (const b of out.body as { ledger_name: string; pending: number; overdue_days: number }[]) if (b.overdue_days > 0 && b.pending > 0) late.set(b.ledger_name, (late.get(b.ledger_name) ?? 0) + b.pending);
  const cutoff = addDays(d.today, -7);
  const due = [...late.entries()].filter(([n]) => !last.has(n) || last.get(n)!.slice(0, 10) < cutoff).sort((a, b) => b[1] - a[1]);
  const recent = (rem.body as { party: string; at: string; user_name: string | null }[]).slice(0, 8);
  if (!recent.length && !due.length) return { text: 'No reminders have been sent from Stockwell yet, and no party is late.', open };
  return {
    text: (due.length ? `${plural(due.length, 'late party', 'late parties')} had no reminder in the last 7 days (${rupees(due.reduce((a, [, v]) => a + v, 0))} overdue).` : 'Every late party was reminded in the last 7 days.') + (recent.length ? ' Latest reminders:' : ''),
    table: recent.length
      ? { head: ['Party', 'Last reminded', 'By'], rows: recent.map((x) => [x.party, when(x.at), x.user_name ?? '']) }
      : { head: ['Late party, not reminded', 'Overdue'], rows: due.slice(0, 10).map(([n, v]) => [n, rupees(v)]), right: [1] },
    open,
    chips: due.slice(0, 2).map(([n]) => `Pending bills of ${n}`),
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

/** A setup guide, step by step, as written in askGuides.ts (never by the AI). */
export function guideReply(g: Guide, role: Role): AskReply {
  const s = screenFor(g.screen, role);
  return {
    text: `${g.title}:\n${g.steps.map((x, k) => `${k + 1}. ${x}`).join('\n')}${g.tip ? `\n\nTip: ${g.tip}` : ''}${g.owner && role === 'operator' ? '\n\nThis is done by an Owner or Manager: ask one of them.' : ''}`,
    ...(s ? { open: [s] } : {}),
  };
}

/** Without the AI (allowance used up, or it failed): a setup guide that fits, else the guide's lines that share the most words with the question. */
export function offline(question: string, role: Role, guides?: Guide[]): AskReply {
  const g = findGuide(question, guides);
  if (g) return guideReply(g, role);
  const words = norm(question).split(' ').filter((w) => w.length > 2 && !['how', 'the', 'what', 'can', 'does', 'make', 'where', 'show', 'with'].includes(w));
  const lines = HOW_TO.split('\n').map((l) => l.replace(/^- /, ''));
  const best = lines.map((l) => ({ l, s: words.filter((w) => norm(l).includes(w)).length })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 2);
  const open = Object.entries(SCREENS).filter(([id, s]) => words.some((w) => norm(`${id} ${s.label}`).includes(w))).map(([id]) => screenFor(id, role)).filter((x): x is AskOpen => !!x).slice(0, 3);
  return best.length || open.length
    ? { text: best.map((x) => x.l).join('\n') || 'These screens may help:', open }
    : { text: 'Press Alt+G (Go To) and type the name of what you are looking for, for example "receipt" or "stock".' };
}

const CAN_DO = 'I can tell you how the business is doing, compare periods and say what changed, and tell you about any party or item, customers who stopped buying, slow stock, margins, sales, purchases, collections, dues, reminders, profit, expenses, cash and bank, GST and stock, and how to do things in Stockwell.';

/** Answers one question. */
export async function answer(question: string, earlier: string[], d: AskDeps): Promise<AskReply> {
  const q = question.trim().slice(0, 500);
  if (!q) return { text: 'Type a question, for example "How much does Ramesh Stores owe?"' };
  const messages: AskMessage[] = [{ role: 'system', content: SYSTEM(d.today, d.company, d.role) }];
  // The last few questions, so "and last month?" can follow on.
  for (const e of earlier.slice(-3)) messages.push({ role: 'user', content: `Earlier question (for context only): ${String(e).slice(0, 300)}` });
  messages.push({ role: 'user', content: q });
  const said = await d.model(messages, 'route');
  const intent = readIntent(said);
  if (!intent) return said.trim() && !said.includes('{') ? { text: said.trim().slice(0, 600) } : offline(q, d.role);
  if (intent.asks && intent.asks.length > 1) {
    // One after another, not all at once: each is a read of the books, and this keeps the load on them small.
    const parts: AskReply[] = [];
    for (const one of intent.asks) parts.push(await answerOne(one, q, d));
    const [first, ...rest] = parts;
    return { ...first, more: [...(first.more ?? []), ...rest], chips: undefined, open: dedupe(parts.flatMap((x) => x.open ?? [])).slice(0, 4) };
  }
  return answerOne(intent, q, d);
}

const dedupe = (list: AskOpen[]) => list.filter((x, k) => list.findIndex((y) => y.label === x.label) === k);

async function answerOne(intent: Intent, q: string, d: AskDeps): Promise<AskReply> {
  switch (intent.do) {
    case 'setup': {
      const g = guideById(intent.guide) ?? findGuide(q);
      return g ? guideReply(g, d.role) : offline(q, d.role);
    }
    case 'brief': return brief(d, q);
    case 'compare': return compare(d, intent, q);
    case 'party': return partyProfile(d, intent, q);
    case 'item': return itemProfile(d, intent, q);
    case 'lapsed': return lapsed(d, intent, q);
    case 'slow_stock': return slowStock(d, intent, q);
    case 'margin': return margin(d, intent, q);
    case 'balance': return balance(d, intent);
    case 'bills': return bills(d, intent);
    case 'outstanding': return outstanding(d, intent);
    case 'overdue': return outstanding(d, { do: 'outstanding', kind: 'receivable' }, true);
    case 'sales': return sales(d, intent);
    case 'stock': return stock(d, intent);
    case 'low_stock': return stock(d, intent, true);
    case 'vouchers': return vouchers(d, intent);
    case 'purchases': return purchases(d, intent);
    case 'collections': return collections(d, intent);
    case 'profit': return profit(d, intent);
    case 'expenses': return expenses(d, intent);
    case 'cash_bank': return cashBank(d);
    case 'gst': return gst(d, intent);
    case 'reminder': return reminder(d, intent);
    case 'open': {
      const s = screenFor(intent.screen, d.role);
      return s ? { text: `Here is ${s.label}.`, open: [s] } : intent.screen && SCREENS[intent.screen] ? NOT_ALLOWED : offline(q, d.role);
    }
    case 'help': {
      const s = screenFor(intent.screen, d.role);
      return { text: (intent.answer || offline(q, d.role).text).slice(0, 700), ...(s ? { open: [s] } : {}) };
    }
    default:
      return { text: `${intent.answer?.trim() ? `${intent.answer.slice(0, 300)}\n` : ''}${CAN_DO}` };
  }
}

// ---------- Cloudflare's AI ----------
/**
 * The models tried, best value first. Cloudflare gives every account 10,000 free "neurons" a day (renewed at 5:30 am
 * in India). Qwen3 30B-A3B is a much stronger model than Llama 3.1 8B at a fraction of the price: a question here takes
 * one call to work out what is asked (about 20 neurons) and, for the questions about how the business is doing, one
 * more to write "What this means" (about 10), so even 150 questions a day stay under half the free allowance.
 * A model that is not on the free plan, is retired or answers nothing is skipped and the next one tried.
 */
export const DEFAULT_MODELS = ['@cf/qwen/qwen3-30b-a3b-fp8', '@cf/google/gemma-4-26b-a4b-it', '@cf/meta/llama-3.1-8b-instruct-fast', '@cf/meta/llama-3.1-8b-instruct-fp8', '@cf/meta/llama-3.2-3b-instruct'];

const isLimit = (msg: string) => /4006|daily free allocation|neurons? (limit|allocation)|exceeded.*(neuron|allocation)|capacity.*free/i.test(msg);

/** The text of a model's answer, in either of the shapes Workers AI gives, without any thinking it shows. */
export function modelText(out: unknown): string {
  const o = out as { response?: unknown; choices?: { message?: { content?: unknown } }[] } | string | null;
  let t = '';
  if (typeof o === 'string') t = o;
  else if (typeof o?.response === 'string') t = o.response;
  else if (o?.response && typeof o.response === 'object') t = JSON.stringify(o.response);
  else if (typeof o?.choices?.[0]?.message?.content === 'string') t = o.choices[0].message.content as string;
  return t.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '').trim();
}

/** Qwen3 thinks aloud before answering unless told not to: that costs neurons and time, and is not needed here. */
export function forModel(model: string, messages: AskMessage[]): AskMessage[] {
  if (!/qwen3/i.test(model) || !messages.length) return messages;
  const last = messages[messages.length - 1];
  return [...messages.slice(0, -1), { ...last, content: `${last.content} /no_think` }];
}

/**
 * Tries the models in order. The one that worked is remembered with the list it came from, and tried first next time;
 * when the list changes (a better model added), the remembered one no longer counts and the list's order wins again.
 */
export async function runModels(opts: {
  models: string[]; first?: string; messages: AskMessage[];
  call(model: string, messages: AskMessage[]): Promise<unknown>;
  worked(remember: string): void;
}): Promise<string> {
  const sig = opts.models.join(',');
  const [list, m0] = (opts.first ?? '').includes('::') ? (opts.first as string).split('::') : ['', ''];
  const first = list === sig && opts.models.includes(m0) ? m0 : undefined;
  const order = first ? [first, ...opts.models.filter((m) => m !== first)] : opts.models;
  let last = '';
  for (const m of order) {
    try {
      const text = modelText(await opts.call(m, forModel(m, opts.messages)));
      if (!text) { last = 'empty answer'; continue; }
      if (m !== first) opts.worked(`${sig}::${m}`);
      return text;
    } catch (e) {
      last = String((e as Error)?.message ?? e);
      if (isLimit(last)) throw new AskLimitError(last);
    }
  }
  throw new Error(last || 'no model answered');
}
