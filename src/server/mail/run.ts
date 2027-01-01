// Sending the payment emails: the morning run (reminders, then the firm's summary), one party's reminder from the
// button, and a test email. Every attempt is written in email_log; a reminder that went is also a row in
// `reminders` (how='email'), so "when was this party last reminded?" counts emails as well as WhatsApp.
import type { Books } from '../books';
import { currentUser } from '../books';
import { todayISO } from '../../core/dates';
import { buildMessage } from './mime';
import { SmtpError, SmtpSession, explainSmtp, GMAIL, type Connect, type MailAccount, type MailServer } from './smtp';
import { emailSettings, ownerSummary, partyStatement, reminderCandidates, type SummaryInput } from './alerts';

export interface MailDeps {
  connect: Connect;
  account: MailAccount | null;
  server?: MailServer;
  /** Reminders sent in one go; the rest follow in the next run a minute later (Cloudflare's per-run limits). */
  batch?: number;
  /** Emails a day in all (Gmail allows about 500 a day for a free account). */
  dailyCap?: number;
}

export const DAILY_CAP = 400;
const BATCH = 20;

type Kind = 'reminder' | 'manual' | 'summary' | 'test';

function log(books: Books, o: { kind: Kind; ledgerId?: number | null; to: string[]; subject: string; ok: boolean; error?: string }) {
  books.db.prepare(`INSERT INTO email_log (at, day, kind, ledger_id, to_addr, subject, ok, error, user_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(new Date().toISOString(), todayISO(), o.kind, o.ledgerId ?? null, o.to.join(', ').slice(0, 500), o.subject.slice(0, 300), o.ok ? 1 : 0, (o.error ?? '').slice(0, 500), currentUser.getStore()?.name ?? null);
}

/** Three months of the log is enough to answer "was this party emailed?"; older lines go (once a morning). */
function trimLog(books: Books) {
  books.db.prepare(`DELETE FROM email_log WHERE day < ?`).run(new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10));
}

export function sentToday(books: Books): number {
  return (books.db.prepare(`SELECT COUNT(*) n FROM email_log WHERE day=? AND ok=1`).get(todayISO()) as { n: number }).n;
}

function setMeta(books: Books, key: string, value: string) {
  books.db.prepare(`INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(key, value);
}
function meta(books: Books, key: string): string {
  return (books.db.prepare(`SELECT value FROM meta WHERE key=?`).get(key) as { value: string } | undefined)?.value ?? '';
}

/** A lazily opened session: nothing connects until the first message is ready. */
class Sender {
  private s: SmtpSession | null = null;
  constructor(private deps: MailDeps, private account: MailAccount) {}
  async send(to: string[], subject: string, text: string, html: string, fromName: string, replyTo?: string) {
    this.s ??= await SmtpSession.open(this.deps.connect, this.deps.server ?? GMAIL, this.account);
    await this.s.send({ from: this.account.user, to, data: buildMessage({ fromName, from: this.account.user, to, replyTo, subject, text, html }) });
  }
  async close() { await this.s?.close(); this.s = null; }
}

/** One email on its own (a forgotten-password code): logs in, sends, logs out. */
export async function sendOne(deps: MailDeps, to: string[], subject: string, text: string, html: string, fromName: string): Promise<void> {
  if (!deps.account) throw new MailSetupError('No Gmail account is connected.');
  const sender = new Sender(deps, deps.account);
  try { await sender.send(to, subject, text, html, fromName); } finally { await sender.close(); }
}

const isAccountProblem = (e: unknown) => !(e instanceof SmtpError) || !e.permanentForMessage;

export interface RunResult {
  sent: number; failed: number; more: boolean; summary: 'sent' | 'failed' | 'not-due' | 'off' | 'waiting';
  error?: string; skipped?: string;
}

/**
 * One sending run at a time for a set of books. A run waits on Gmail between emails, and the timer firing twice or
 * "Send now" pressed during the morning run would otherwise pick the same parties before either had written them down.
 * The next run starts when the one before it has finished, so it sees who was already emailed today.
 */
const running = new WeakMap<object, Promise<unknown>>();
function oneAtATime<T>(books: Books, fn: () => Promise<T>): Promise<T> {
  const before = running.get(books.db) ?? Promise.resolve();
  const next = before.catch(() => {}).then(fn);
  running.set(books.db, next);
  return next;
}

/**
 * The morning run. Sends up to one batch of reminders; says `more` when others are waiting for the next batch.
 * When none are left (or the day's limit is reached) the summary goes, once a day.
 */
export function runDailyEmails(books: Books, deps: MailDeps, o: { force?: boolean } = {}): Promise<RunResult> {
  return oneAtATime(books, () => dailyRun(books, deps, o));
}

async function dailyRun(books: Books, deps: MailDeps, o: { force?: boolean }): Promise<RunResult> {
  const day = todayISO();
  if (!deps.account) return { sent: 0, failed: 0, more: false, summary: 'off', skipped: 'No Gmail account is connected.' };
  const s = emailSettings(books.company());
  const cap = deps.dailyCap ?? DAILY_CAP;
  const sender = new Sender(deps, deps.account);
  const fromName = books.company().name;
  const replyTo = books.company().email || undefined;
  let sent = 0, failed = 0, more = false;
  let accountError = '';
  trimLog(books);
  try {
    if (s.reminders) {
      const { send } = reminderCandidates(books, s, day);
      // The summary keeps one place in the day's allowance.
      const room = Math.max(0, cap - 1 - sentToday(books));
      const batch = send.slice(0, Math.min(deps.batch ?? BATCH, room));
      for (const c of batch) {
        const st = partyStatement(books, c.ledger_id, day);
        try {
          await sender.send(st.to, st.subject, st.text, st.html, fromName, replyTo);
          books.db.transaction(() => {
            log(books, { kind: 'reminder', ledgerId: c.ledger_id, to: st.to, subject: st.subject, ok: true });
            books.db.prepare(`INSERT INTO reminders (ledger_id, at, user_name, due, how) VALUES (?, ?, ?, ?, 'email')`).run(c.ledger_id, new Date().toISOString(), 'Stockwell', st.total);
          })();
          sent++;
        } catch (e) {
          if (isAccountProblem(e)) { accountError = explainSmtp(e); break; }
          log(books, { kind: 'reminder', ledgerId: c.ledger_id, to: st.to, subject: st.subject, ok: false, error: explainSmtp(e) });
          failed++;
        }
      }
      more = !accountError && send.length > batch.length && room > batch.length;
    }
    if (accountError) {
      books.db.prepare(`UPDATE company SET email_error=?`).run(accountError);
      log(books, { kind: 'reminder', to: [], subject: 'Morning reminders', ok: false, error: accountError });
    }
    if (more) return { sent, failed, more, summary: 'waiting' };
    if (!s.summary) return { sent, failed, more, summary: 'off', ...(accountError ? { error: accountError } : {}) };
    if (meta(books, 'email_summary_day') === day && !o.force) return { sent, failed, more, summary: 'not-due', ...(accountError ? { error: accountError } : {}) };
    const summary = summaryFor(books, s.reminders, accountError, cap);
    const to = s.summaryTo.length ? s.summaryTo : [deps.account.user];
    try {
      if (accountError) throw new Error(accountError);
      await sender.send(to, summary.subject, summary.text, summary.html, `${fromName} (Stockwell)`);
      setMeta(books, 'email_summary_day', day);
      log(books, { kind: 'summary', to, subject: summary.subject, ok: true });
      if (!accountError) books.db.prepare(`UPDATE company SET email_error=''`).run();
      return { sent, failed, more, summary: 'sent' };
    } catch (e) {
      const why = accountError || explainSmtp(e);
      // Tried once a day: a mail account that does not work is shown in Stockwell, not retried all day.
      setMeta(books, 'email_summary_day', day);
      log(books, { kind: 'summary', to, subject: summary.subject, ok: false, error: why });
      books.db.prepare(`UPDATE company SET email_error=?`).run(why);
      return { sent, failed, more, summary: 'failed', error: why };
    }
  } finally {
    await sender.close();
  }
}

/** The summary, with what this morning's run did (read back from the log, so every batch is counted). */
function summaryFor(books: Books, remindersOn: boolean, accountError: string, cap: number) {
  const day = todayISO();
  const s = emailSettings(books.company());
  const rows = books.db.prepare(`SELECT e.ledger_id, e.to_addr, e.ok, e.error, l.name FROM email_log e LEFT JOIN ledgers l ON l.id=e.ledger_id
    WHERE e.day=? AND e.kind='reminder' AND e.ledger_id IS NOT NULL ORDER BY e.id`).all(day) as { ledger_id: number; to_addr: string; ok: number; error: string; name: string | null }[];
  const due = new Map((books.db.prepare(`SELECT ledger_id, due FROM reminders WHERE how='email' AND at>=?`).all(new Date(Date.parse(`${day}T00:00:00+05:30`)).toISOString()) as { ledger_id: number; due: number }[]).map((r) => [r.ledger_id, r.due]));
  const c = reminderCandidates(books, s, day);
  const input: SummaryInput = {
    sent: rows.filter((r) => r.ok).map((r) => ({ party: r.name ?? `#${r.ledger_id}`, to: r.to_addr.split(', ').filter(Boolean), total: due.get(r.ledger_id) ?? 0 })),
    failed: rows.filter((r) => !r.ok).map((r) => ({ party: r.name ?? `#${r.ledger_id}`, error: r.error })),
    noEmail: c.noEmail,
    waiting: remindersOn && sentToday(books) >= cap - 1 ? c.send.length : 0,
    remindersOn,
    accountError: accountError || undefined,
  };
  return ownerSummary(books, input, day);
}

/** One party's reminder, now (the "Email reminder" button). */
export function sendPartyReminder(books: Books, deps: MailDeps, ledgerId: number): Promise<{ to: string[]; total: number }> {
  return oneAtATime(books, () => partyReminder(books, deps, ledgerId));
}

async function partyReminder(books: Books, deps: MailDeps, ledgerId: number): Promise<{ to: string[]; total: number }> {
  if (!deps.account) throw new MailSetupError('Connect the firm\'s Gmail first (Alerts & Reminders → Email settings).');
  const st = partyStatement(books, ledgerId);
  if (!st.to.length) throw new MailSetupError(`${st.party} has no email address. Add it in the ledger (Alter → Ledger → Email).`);
  if (st.total <= 0) throw new MailSetupError(`Nothing is due from ${st.party}, so no reminder was sent.`);
  if (sentToday(books) >= (deps.dailyCap ?? DAILY_CAP)) throw new MailSetupError('Today\'s email limit is reached (Gmail allows about 500 a day). Try again tomorrow.');
  const sender = new Sender(deps, deps.account);
  const c = books.company();
  try {
    await sender.send(st.to, st.subject, st.text, st.html, c.name, c.email || undefined);
  } catch (e) {
    const why = explainSmtp(e);
    log(books, { kind: 'manual', ledgerId, to: st.to, subject: st.subject, ok: false, error: why });
    throw new MailSetupError(why);
  } finally {
    await sender.close();
  }
  books.db.transaction(() => {
    log(books, { kind: 'manual', ledgerId, to: st.to, subject: st.subject, ok: true });
    books.db.prepare(`INSERT INTO reminders (ledger_id, at, user_name, due, how) VALUES (?, ?, ?, ?, 'email')`).run(ledgerId, new Date().toISOString(), currentUser.getStore()?.name ?? null, st.total);
  })();
  return { to: st.to, total: st.total };
}

/** Logs in to the mail account and, when asked, sends a short test email: used before the account is kept. */
export async function checkAccount(deps: MailDeps & { account: MailAccount }, o: { sendTo?: string[]; firm: string } ): Promise<void> {
  const sender = new Sender(deps, deps.account);
  try {
    if (o.sendTo?.length) {
      await sender.send(o.sendTo, `Stockwell can send email for ${o.firm}`,
        `This is a test from Stockwell.\n\nPayment reminders to retailers and the morning summary for ${o.firm} will be sent from ${deps.account.user}.\n\nNothing needs to be done.`,
        `<p>This is a test from Stockwell.</p><p>Payment reminders to retailers and the morning summary for <b>${o.firm.replace(/[&<>"']/g, '')}</b> will be sent from ${deps.account.user}.</p><p>Nothing needs to be done.</p>`,
        `${o.firm} (Stockwell)`);
    } else {
      // Only the login: open a session and close it.
      await SmtpSession.open(deps.connect, deps.server ?? GMAIL, deps.account).then((s) => s.close());
    }
  } finally {
    await sender.close();
  }
}

/** A test email's result. `ofSavedAccount`: the account already in use failed, so the problem shows in Stockwell. */
export function testLog(books: Books, to: string[], ok: boolean, error = '', ofSavedAccount = false) {
  log(books, { kind: 'test', to, subject: 'Test email', ok, error });
  if (ok) books.db.prepare(`UPDATE company SET email_error=''`).run();
  else if (ofSavedAccount) books.db.prepare(`UPDATE company SET email_error=?`).run(error);
}

/** A refusal said for the person at the screen (not a fault of Stockwell). */
export class MailSetupError extends Error {}

/** The last emails, newest first, for the settings screen. */
export function emailLog(books: Books, limit = 100) {
  return books.db.prepare(`SELECT e.id, e.at, e.kind, e.ledger_id, l.name AS party, e.to_addr, e.subject, e.ok, e.error, e.user_name
    FROM email_log e LEFT JOIN ledgers l ON l.id=e.ledger_id ORDER BY e.id DESC LIMIT ?`).all(Math.min(Math.max(1, limit), 500)) as {
      id: number; at: string; kind: Kind; ledger_id: number | null; party: string | null; to_addr: string; subject: string; ok: number; error: string; user_name: string | null;
    }[];
}
