// Payment emails: a statement to each retailer that owes money (bills overdue, or falling due in a few days), and
// one morning summary for the firm. Plain functions of the books, the same on any host; sending is in run.ts.
import type { Books, Company } from '../books';
import { alerts, dashboard, groupsUnder } from '../reports';
import { addDays, daysBetween, ddmmyyyy, shortDate, todayISO } from '../../core/dates';
import { formatINR } from '../../core/money';
import { escHtml as esc, parseAddresses } from './mime';

export interface EmailSettings {
  /** Retailers get their statement by email. */
  reminders: boolean;
  /** At most once in this many days to the same party. */
  every: number;
  /** Also tell a party this many days before a bill falls due (0: only once it is overdue). */
  dueSoon: number;
  /** Below this (paise) nobody is reminded. */
  minDue: number;
  /** The morning summary for the firm. */
  summary: boolean;
  /** Where the summary goes; blank means the sending Gmail itself. */
  summaryTo: string[];
}

export const EMAIL_DEFAULTS = { every: 7, dueSoon: 3, minDue: 10_000 };

export function emailSettings(c: Company): EmailSettings {
  return {
    reminders: !!c.email_reminders,
    every: Math.max(1, Number(c.email_remind_every) || EMAIL_DEFAULTS.every),
    dueSoon: Math.max(0, Number(c.email_due_soon ?? EMAIL_DEFAULTS.dueSoon)),
    minDue: Math.max(0, Number(c.email_min_due ?? EMAIL_DEFAULTS.minDue)),
    summary: c.email_summary === undefined ? true : !!c.email_summary,
    summaryTo: parseAddresses(c.email_summary_to).list,
  };
}

const rs = (paise: number) => `₹${formatINR(paise)}`;
const rsHtml = (paise: number) => `&#8377;${formatINR(paise)}`;

export interface Statement {
  ledger_id: number;
  party: string;
  to: string[];
  /** What the party owes now, after its advances and credit notes. */
  total: number;
  overdue: number;
  overdueBills: number;
  /** The most days any of its bills is overdue. */
  maxDays: number;
  /** The earliest due date of a bill not yet overdue (for "due soon"). */
  nextDue: string | null;
  subject: string;
  text: string;
  html: string;
}

/** One party's statement of pending bills, as an email. */
export function partyStatement(books: Books, ledgerId: number, asOf = todayISO()): Statement {
  const c = books.company();
  const party = books.ledger(ledgerId);
  const all = books.pendingBills({ ledgerId, asOf });
  const bills = all.filter((b) => b.pending > 0);
  // Advances and credit notes not yet set against a bill are the party's money with us: they come off what is asked.
  const credits = all.filter((b) => b.pending < 0);
  const due = bills.reduce((a, b) => a + b.pending, 0);
  const credit = -credits.reduce((a, b) => a + b.pending, 0);
  const total = Math.max(0, due - credit);
  const over = bills.filter((b) => b.overdue_days > 0);
  const overdue = Math.min(total, over.reduce((a, b) => a + b.pending, 0));
  const maxDays = over.reduce((m, b) => Math.max(m, b.overdue_days), 0);
  const upcoming = bills.filter((b) => b.overdue_days <= 0).map((b) => b.due_date).sort();
  const nextDue = upcoming[0] ?? null;

  const subject = overdue > 0
    ? `Payment reminder from ${c.name}: ${rs(total)} due (${rs(overdue)} overdue)`
    : `Bills falling due: ${rs(total)} to ${c.name}${nextDue ? ` by ${shortDate(nextDue)}` : ''}`;
  const opening = overdue > 0
    ? `This is a gentle reminder that ${rs(total)} is due from you to ${c.name} as on ${ddmmyyyy(asOf)}, of which ${rs(overdue)} (${over.length} bill${over.length > 1 ? 's' : ''}) is past its due date.`
    : `This is a friendly note that ${rs(total)} is due from you to ${c.name}${nextDue ? `, with the first bill falling due on ${ddmmyyyy(nextDue)}` : ''}.`;
  const payBy = [
    c.upi_id ? `UPI: ${c.upi_id}` : '',
    c.bank_details ? `Bank: ${c.bank_details.replace(/\s*\n\s*/g, ', ')}` : '',
  ].filter(Boolean);
  const contact = [c.phone ? `Phone ${c.phone}` : '', c.email ? c.email : ''].filter(Boolean).join(' · ');
  const status = (b: typeof bills[number]) => (b.overdue_days > 0 ? `${b.overdue_days} days overdue` : b.due_date === asOf ? 'due today' : `due ${shortDate(b.due_date)}`);

  const text = [
    `Namaste ${party.name},`,
    '',
    opening,
    '',
    ...bills.map((b) => `• Bill ${b.ref} of ${ddmmyyyy(b.bill_date)}: ${rs(b.pending)} (${status(b)})`),
    ...credits.map((b) => `• Less ${b.ref} of ${ddmmyyyy(b.bill_date)} (paid in advance / returned): −${rs(-b.pending)}`),
    `Total due: ${rs(total)}`,
    '',
    payBy.length ? `Please pay by ${payBy.join(' or ')}.` : 'Please arrange the payment.',
    'If you have already paid, thank you, and please ignore this email. For any question, just reply to it.',
    '',
    'Thank you,',
    c.name,
    ...(contact ? [contact] : []),
  ].join('\n');

  const row = (cells: string[], style = '') => `<tr${style ? ` style="${style}"` : ''}>${cells.map((x, i) => `<td style="padding:6px 8px;border-bottom:1px solid #e5e5e5;${i >= 2 ? 'text-align:right;white-space:nowrap;' : ''}">${x}</td>`).join('')}</tr>`;
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f6f6f4">
<div style="max-width:620px;margin:0 auto;padding:20px;font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#1d1d1b;background:#fff">
<p style="margin:0 0 12px">Namaste ${esc(party.name)},</p>
<p style="margin:0 0 16px">${esc(opening).replace(/₹/g, '&#8377;')}</p>
<table style="border-collapse:collapse;width:100%;font-size:13px">
<tr style="background:#f0efe9;font-weight:600">${['Bill', 'Date', 'Pending', 'Status'].map((h, i) => `<td style="padding:6px 8px;${i >= 2 ? 'text-align:right;' : ''}">${h}</td>`).join('')}</tr>
${bills.map((b) => row([esc(b.ref), esc(ddmmyyyy(b.bill_date)), rsHtml(b.pending), b.overdue_days > 0 ? `<b style="color:#b42318">${esc(status(b))}</b>` : esc(status(b))])).join('\n')}
${credits.map((b) => row([`Less ${esc(b.ref)}`, esc(ddmmyyyy(b.bill_date)), `&minus;${rsHtml(-b.pending)}`, 'advance / return'])).join('\n')}
<tr style="font-weight:700"><td style="padding:8px" colspan="2">Total due</td><td style="padding:8px;text-align:right;white-space:nowrap">${rsHtml(total)}</td><td></td></tr>
</table>
<p style="margin:16px 0 4px">${payBy.length ? `Please pay by ${payBy.map((p) => `<b>${esc(p)}</b>`).join(' or ')}.` : 'Please arrange the payment.'}</p>
<p style="margin:0 0 16px;color:#555">If you have already paid, thank you, and please ignore this email. For any question, just reply to it.</p>
<p style="margin:0">Thank you,<br><b>${esc(c.name)}</b>${c.address ? `<br>${esc(c.address).replace(/\n/g, ', ')}${c.city ? `, ${esc(c.city)}` : ''}` : ''}${contact ? `<br>${esc(contact)}` : ''}${c.gstin ? `<br>GSTIN ${esc(c.gstin)}` : ''}</p>
</div></body></html>`;
  return { ledger_id: ledgerId, party: party.name, to: parseAddresses(party.email).list, total, overdue, overdueBills: over.length, maxDays, nextDue, subject, text, html };
}

export interface Candidate { ledger_id: number; party: string; to: string[]; total: number; overdue: number; maxDays: number }

/**
 * Who gets a reminder today: customers (Sundry Debtors) owing at least the smallest amount, with a bill overdue or
 * due within the "due soon" days, not emailed in the last `every` days and not already tried today.
 * Those who would get one but have no email address are listed apart, for the summary.
 */
export function reminderCandidates(books: Books, s: EmailSettings, asOf = todayISO()) {
  const debtors = groupsUnder(books, ['Sundry Debtors']);
  const pending = books.pendingBills({ asOf });
  const byParty = new Map<number, typeof pending>();
  for (const b of pending) (byParty.get(b.ledger_id) ?? byParty.set(b.ledger_id, []).get(b.ledger_id)!).push(b);
  const ledgers = new Map((books.db.prepare(`SELECT id, name, group_id, email FROM ledgers WHERE id IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify([...byParty.keys()])) as { id: number; name: string; group_id: number; email: string }[]).map((l) => [l.id, l]));
  // Emailed within the last `every` days (by the morning run or the button), or tried today and refused.
  const since = new Date(Date.parse(`${addDays(asOf, -(s.every - 1))}T00:00:00+05:30`)).toISOString();
  const recent = new Set((books.db.prepare(`SELECT DISTINCT ledger_id FROM reminders WHERE how='email' AND at>=?`).all(since) as { ledger_id: number }[]).map((r) => r.ledger_id));
  const triedToday = new Set((books.db.prepare(`SELECT DISTINCT ledger_id FROM email_log WHERE day=? AND kind IN ('reminder','manual') AND ledger_id IS NOT NULL`).all(asOf) as { ledger_id: number }[]).map((r) => r.ledger_id));
  const send: Candidate[] = [];
  const noEmail: Candidate[] = [];
  let recentCount = 0;
  for (const [id, bills] of byParty) {
    const l = ledgers.get(id);
    if (!l || !debtors.has(l.group_id)) continue;
    const total = Math.max(0, bills.reduce((a, b) => a + b.pending, 0));
    if (total <= 0 || total < s.minDue) continue;
    const open = bills.filter((b) => b.pending > 0);
    const overdueBills = open.filter((b) => b.overdue_days > 0);
    const soon = open.some((b) => b.overdue_days <= 0 && daysBetween(asOf, b.due_date) <= s.dueSoon && s.dueSoon > 0);
    if (!overdueBills.length && !soon) continue;
    const c: Candidate = {
      ledger_id: id, party: l.name, to: parseAddresses(l.email).list, total,
      overdue: Math.min(total, overdueBills.reduce((a, b) => a + b.pending, 0)), maxDays: overdueBills.reduce((m, b) => Math.max(m, b.overdue_days), 0),
    };
    if (!c.to.length) { if (c.overdue > 0) noEmail.push(c); continue; }
    if (recent.has(id) || triedToday.has(id)) { recentCount++; continue; }
    send.push(c);
  }
  // The most overdue first, so a short day (Gmail's limit) reaches them first.
  send.sort((a, b) => b.maxDays - a.maxDays || b.overdue - a.overdue || a.party.localeCompare(b.party));
  noEmail.sort((a, b) => b.overdue - a.overdue);
  return { send, noEmail, recent: recentCount };
}

export interface SummaryInput {
  sent: { party: string; to: string[]; total: number }[];
  failed: { party: string; error: string }[];
  noEmail: Candidate[];
  /** Reminders left for tomorrow (Gmail's daily limit). */
  waiting: number;
  remindersOn: boolean;
  /** A problem with the mail account itself (so no reminders went). */
  accountError?: string;
}

/** The firm's morning email: yesterday's business, money owed and late, what was emailed, and what needs doing. */
export function ownerSummary(books: Books, input: SummaryInput, asOf = todayISO()) {
  const c = books.company();
  const yesterday = addDays(asOf, -1);
  const d = dashboard(books, yesterday, 'cloud');
  const a = alerts(books, asOf, 'cloud');
  const overdueParties = new Map<number, { name: string; amount: number; days: number }>();
  for (const b of a.overdue) {
    const x = overdueParties.get(b.ledger_id) ?? { name: b.ledger_name, amount: 0, days: 0 };
    x.amount += b.pending; x.days = Math.max(x.days, b.overdue_days);
    overdueParties.set(b.ledger_id, x);
  }
  const top = [...overdueParties.values()].sort((x, y) => y.amount - x.amount).slice(0, 10);
  const msmeInterest = a.msmeReceivables.reduce((s, b) => s + b.interest, 0);
  const subject = `${c.name} – ${shortDate(asOf)}: ${rs(a.overdueTotal)} overdue from ${overdueParties.size} part${overdueParties.size === 1 ? 'y' : 'ies'}${input.sent.length ? `, ${input.sent.length} reminder${input.sent.length > 1 ? 's' : ''} emailed` : ''}`;

  // Sections: [title, lines of text, html body]
  const sections: { title: string; text: string[]; html: string }[] = [];
  const list = (items: string[]) => `<ul style="margin:4px 0 0;padding-left:18px">${items.map((i) => `<li style="margin:2px 0">${i}</li>`).join('')}</ul>`;
  const kv = (pairs: [string, string][]) => `<table style="border-collapse:collapse;font-size:13px">${pairs.map(([k, v]) => `<tr><td style="padding:3px 16px 3px 0;color:#555">${esc(k)}</td><td style="padding:3px 0;text-align:right;font-weight:600">${v}</td></tr>`).join('')}</table>`;

  const business: [string, number][] = [[`Sales (${d.today.sales.n} bill${d.today.sales.n === 1 ? '' : 's'})`, d.today.sales.amount], ['Money received', d.today.receipts.amount], ['Purchases', d.today.purchases.amount], ['Payments made', d.today.payments.amount]];
  const month: [string, number][] = [['Sales this month', d.month.sales.amount], ['Received this month', d.month.receipts.amount]];
  sections.push({
    title: `Yesterday (${shortDate(yesterday)})`,
    text: [...business, ...month].map(([k, v]) => `${k}: ${rs(v)}`),
    html: kv([...business, ...month].map(([k, v]) => [k, rsHtml(v)])),
  });
  sections.push({
    title: 'Money owed to you',
    text: [`Customers owe ${rs(d.receivable.total)}; ${rs(a.overdueTotal)} of it is overdue (${a.overdue.length} bills, ${overdueParties.size} parties).`,
      ...top.map((p) => `• ${p.name}: ${rs(p.amount)}, up to ${p.days} days late`)],
    html: `<p style="margin:0">Customers owe <b>${rsHtml(d.receivable.total)}</b>; <b style="color:#b42318">${rsHtml(a.overdueTotal)}</b> of it is overdue (${a.overdue.length} bills, ${overdueParties.size} parties).</p>${top.length ? list(top.map((p) => `${esc(p.name)}: <b>${rsHtml(p.amount)}</b>, up to ${p.days} days late`)) : ''}`,
  });

  const r: string[] = [];
  const rh: string[] = [];
  if (input.accountError) { r.push(`No reminders went today: ${input.accountError}`); rh.push(`<b style="color:#b42318">No reminders went today:</b> ${esc(input.accountError)}`); }
  else if (!input.remindersOn) { r.push('Email reminders to retailers are switched off (Alerts & Reminders → Email settings).'); rh.push('Email reminders to retailers are switched off (Alerts &amp; Reminders → Email settings).'); }
  else {
    r.push(`${input.sent.length} reminder${input.sent.length === 1 ? '' : 's'} emailed this morning.`);
    rh.push(`<b>${input.sent.length}</b> reminder${input.sent.length === 1 ? '' : 's'} emailed this morning.`);
    for (const s of input.sent.slice(0, 30)) { r.push(`• ${s.party} (${s.to.join(', ')}): ${rs(s.total)}`); rh.push(`&nbsp;&nbsp;• ${esc(s.party)} <span style="color:#777">(${esc(s.to.join(', '))})</span>: ${rsHtml(s.total)}`); }
    if (input.sent.length > 30) { r.push(`• and ${input.sent.length - 30} more`); rh.push(`&nbsp;&nbsp;• and ${input.sent.length - 30} more`); }
    if (input.waiting > 0) { r.push(`${input.waiting} more wait for tomorrow (Gmail's daily limit).`); rh.push(`${input.waiting} more wait for tomorrow (Gmail's daily limit).`); }
  }
  for (const f of input.failed) { r.push(`Not sent to ${f.party}: ${f.error}`); rh.push(`<span style="color:#b42318">Not sent to ${esc(f.party)}:</span> ${esc(f.error)}`); }
  if (input.noEmail.length) {
    const names = input.noEmail.slice(0, 15).map((p) => `${p.party} (${rs(p.overdue)})`);
    r.push(`${input.noEmail.length} overdue part${input.noEmail.length === 1 ? 'y has' : 'ies have'} no email address in their ledger: ${names.join(', ')}${input.noEmail.length > 15 ? ', …' : ''}. Add one (Alter → Ledger → Email) or remind them on WhatsApp.`);
    rh.push(`<span style="color:#9a6700">${input.noEmail.length} overdue part${input.noEmail.length === 1 ? 'y has' : 'ies have'} no email address</span> in their ledger: ${esc(names.join(', '))}${input.noEmail.length > 15 ? ', …' : ''}. Add one (Alter → Ledger → Email) or remind them on WhatsApp.`);
  }
  sections.push({ title: 'Reminders', text: r, html: rh.map((x) => `<div style="margin:2px 0">${x}</div>`).join('') });

  const todo: string[] = [];
  const todoH: string[] = [];
  for (const b of a.msmePayables.slice(0, 10)) {
    const t = `Pay MSME supplier ${b.ledger_name} ${rs(-b.pending)} (bill ${b.ref}) ${b.days_left < 0 ? `, ${-b.days_left} days past the 43B(h) limit` : `by ${shortDate(b.pay_by)} to keep it tax-deductible (43B(h))`}`;
    todo.push(t); todoH.push(esc(t).replace(/₹/g, '&#8377;'));
  }
  if (msmeInterest > 0) { const t = `MSME late-payment interest on buyers marked as covered: ${rs(msmeInterest)} (a guide only; see Alerts).`; todo.push(t); todoH.push(esc(t).replace(/₹/g, '&#8377;')); }
  if (a.lowStock.length) { const t = `${a.lowStock.length} item${a.lowStock.length > 1 ? 's' : ''} at or below the reorder level: ${a.lowStock.slice(0, 8).map((x) => x.name).join(', ')}${a.lowStock.length > 8 ? ', …' : ''}.`; todo.push(t); todoH.push(esc(t)); }
  if (a.expiringBatches.length) { const t = `${a.expiringBatches.length} batch${a.expiringBatches.length > 1 ? 'es' : ''} expire within ${c.expiry_alert_days} days.`; todo.push(t); todoH.push(esc(t)); }
  if (a.backup.stale || a.backup.error) { const t = a.backup.error ? `Backup problem: ${a.backup.error}` : 'No nightly backup in the last two days. Open Backup in Stockwell.'; todo.push(t); todoH.push(`<b style="color:#b42318">${esc(t)}</b>`); }
  if (todo.length) sections.push({ title: 'Needs your attention', text: todo.map((t) => `• ${t}`), html: list(todoH) });

  const text = [`${c.name}: daily summary for ${shortDate(asOf)}`, '', ...sections.flatMap((s) => [s.title.toUpperCase(), ...s.text, '']), 'Sent by Stockwell. Change these emails in Alerts & Reminders → Email settings.'].join('\n');
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f6f6f4">
<div style="max-width:640px;margin:0 auto;padding:20px;font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#1d1d1b;background:#fff">
<h2 style="margin:0 0 4px;font-size:18px">${esc(c.name)}</h2><div style="color:#777;margin-bottom:16px">Daily summary for ${esc(shortDate(asOf))}</div>
${sections.map((s) => `<h3 style="margin:18px 0 6px;font-size:15px;border-bottom:2px solid #e5e5e5;padding-bottom:4px">${esc(s.title)}</h3>${s.html}`).join('\n')}
<p style="margin:24px 0 0;color:#777;font-size:12px">Sent by Stockwell. Change these emails in Alerts &amp; Reminders → Email settings.</p>
</div></body></html>`;
  return { subject, text, html };
}
