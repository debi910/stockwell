// Payment emails: each retailer's statement, who is reminded when, the firm's morning summary, and every way the
// sending can go wrong (wrong app password, a refused address, Gmail's daily limit), against a stand-in for Gmail.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedDistributor, setup } from './helpers';
import { addDays, todayISO } from '../../src/core/dates';
import { startFakeSmtp, nodeConnect, type FakeSmtp } from '../fakes/smtpServer';
import { emailSettings, partyStatement, reminderCandidates } from '../../src/server/mail/alerts';
import { emailLog, runDailyEmails, sendPartyReminder, MailSetupError, type MailDeps } from '../../src/server/mail/run';
import { buildMessage, encodeHeader, isEmail, parseAddresses } from '../../src/server/mail/mime';
import { dotStuff, explainSmtp, SmtpError } from '../../src/server/mail/smtp';
import type { Books } from '../../src/server/books';

let fake: FakeSmtp;
beforeAll(async () => { fake = await startFakeSmtp(); });
afterAll(async () => { await fake.close(); });
beforeEach(() => { fake.mails.length = 0; fake.refuse.clear(); fake.limit = Infinity; fake.wantAppPassword = false; fake.connections = 0; });

const deps = (o: Partial<MailDeps> = {}): MailDeps => ({
  connect: nodeConnect(fake.port), account: { user: fake.user, pass: fake.pass }, server: { host: 'fake', port: fake.port, tls: false }, ...o,
});
const today = todayISO();

/** The distributor with: Ramesh 30 days late, Kalpana due in 2 days, Kolkata (no email) late, a tiny due, a supplier. */
async function world() {
  const ctx = await setup();
  const m = await seedDistributor(ctx.call);
  await ctx.call('PUT', '/api/company', { email: 'accounts@samal.in' });
  await ctx.call('PUT', `/api/ledgers/${m.ramesh.id}`, { email: 'Ramesh.Stores@Gmail.com' });
  await ctx.call('PUT', `/api/ledgers/${m.kalpana.id}`, { email: 'kalpana@yahoo.in, owner.kalpana@gmail.com' });
  const tiny = await ctx.call('POST', '/api/ledgers', { name: 'Tiny <Shop> & Co', group_id: m.g('Sundry Debtors'), email: 'tiny@shop.in', credit_days: 1 });
  await ctx.call('POST', '/api/vouchers', { type: 'purchase', date: addDays(today, -60), partyId: m.supplier.id, refNo: 'P/1', lines: [{ itemId: m.ghee.id, qty: 100, rate: 55000 }] });
  const r1 = await ctx.call('POST', '/api/vouchers', { type: 'sales', date: addDays(today, -45), partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 10, rate: 60000 }] });
  const r2 = await ctx.call('POST', '/api/vouchers', { type: 'sales', date: addDays(today, -3), partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 2, rate: 60000 }] });
  // Ramesh paid ₹1,000 on account (not against a bill): it comes off what is asked.
  await ctx.call('POST', '/api/vouchers', { type: 'receipt', date: addDays(today, -1), accountId: m.bank.id, entries: [{ ledgerId: m.ramesh.id, amount: 100000 }] });
  const k1 = await ctx.call('POST', '/api/vouchers', { type: 'sales', date: addDays(today, -5), partyId: m.kalpana.id, lines: [{ itemId: m.ghee.id, qty: 1, rate: 60000 }] });
  await ctx.call('POST', '/api/vouchers', { type: 'sales', date: addDays(today, -40), partyId: m.kolkata.id, lines: [{ itemId: m.ghee.id, qty: 3, rate: 60000 }] });
  // ₹50 owed, 10 days late: below the ₹100 smallest amount.
  await ctx.call('POST', '/api/vouchers', { type: 'journal', date: addDays(today, -10), entries: [{ ledgerId: tiny.id, amount: 5000 }, { ledgerId: m.capital.id, amount: -5000 }] });
  return { ...ctx, m, tiny, r1, r2, k1 };
}

describe('addresses', () => {
  it('checks and tidies what is typed', () => {
    expect(isEmail('a.b+c@gmail.com')).toBe(true);
    for (const bad of ['a@b', 'a@@b.com', '.a@b.com', 'a.@b.com', 'a..b@c.com', 'a b@c.com', 'a@-b.com', '']) expect(isEmail(bad)).toBe(false);
    expect(parseAddresses(' A@B.com; c@d.in ,a@b.com ')).toEqual({ list: ['a@b.com', 'c@d.in'], bad: [] });
    expect(parseAddresses('x@y.com nope').bad).toEqual(['nope']);
    expect(parseAddresses('a@b.co,b@b.co,c@b.co,d@b.co', 3).bad).toHaveLength(1);
  });

  it('keeps up to three on a ledger, and refuses a wrong one with a plain message', async () => {
    const { call, m } = await world();
    expect((await call('GET', `/api/ledgers/${m.kalpana.id}`)).email).toBe('kalpana@yahoo.in, owner.kalpana@gmail.com');
    expect((await call('GET', `/api/ledgers/${m.ramesh.id}`)).email).toBe('ramesh.stores@gmail.com');
    await expect(call('PUT', `/api/ledgers/${m.ramesh.id}`, { email: 'ramesh at gmail' })).rejects.toThrow(/does not look right/);
    await expect(call('PUT', `/api/ledgers/${m.ramesh.id}`, { email: 'a@b.in,c@d.in,e@f.in,g@h.in' })).rejects.toThrow(/does not look right/);
    await call('PUT', `/api/ledgers/${m.ramesh.id}`, { email: '' });
    expect((await call('GET', `/api/ledgers/${m.ramesh.id}`)).email).toBe('');
  });

  it('checks the email settings', async () => {
    const { call } = await setup();
    await expect(call('PUT', '/api/company', { email_remind_every: 0 })).rejects.toThrow(/1 to 60 days/);
    await expect(call('PUT', '/api/company', { email_due_soon: 31 })).rejects.toThrow(/0 to 30 days/);
    await expect(call('PUT', '/api/company', { email_min_due: -1 })).rejects.toThrow(/zero or more/);
    await expect(call('PUT', '/api/company', { email_summary_to: 'me@x.in, wrong' })).rejects.toThrow(/does not look right/);
    await expect(call('PUT', '/api/company', { email_error: 'typed' })).resolves.toMatchObject({ email_error: '' });
    const c = await call('PUT', '/api/company', { email_reminders: true, email_remind_every: 5, email_summary_to: 'Dad@Gmail.com;me@x.in' });
    expect(c).toMatchObject({ email_reminders: 1, email_remind_every: 5, email_summary_to: 'dad@gmail.com, me@x.in' });
  });
});

describe('a retailer\'s statement', () => {
  it('lists the pending bills, takes off money on account, and says what is overdue', async () => {
    const { books, m, r1, r2 } = await world();
    const st = partyStatement(books, m.ramesh.id);
    expect(st.to).toEqual(['ramesh.stores@gmail.com']);
    expect(st.total).toBe(r1.total + r2.total - 100000);
    expect(st.overdue).toBe(r1.total);
    expect(st.overdueBills).toBe(1);
    expect(st.maxDays).toBe(30);
    expect(st.subject).toMatch(/^Payment reminder from Samal Distributors: ₹[\d,]+\.\d\d due \(₹[\d,]+\.\d\d overdue\)$/);
    expect(st.text).toContain(`Bill ${r1.number}`);
    expect(st.text).toContain('30 days overdue');
    expect(st.text).toContain('Less ');
    expect(st.text).toContain('UPI: samal@upi');
    expect(st.html).toContain('<b style="color:#b42318">30 days overdue</b>');
  });

  it('says "falling due" when nothing is late yet, and escapes names in the HTML', async () => {
    const { books, m, tiny, call } = await world();
    expect(partyStatement(books, m.kalpana.id).subject).toMatch(/^Bills falling due: ₹672\.00 to Samal Distributors by /);
    await call('PUT', `/api/ledgers/${tiny.id}`, { email: 'tiny@shop.in' });
    const t = partyStatement(books, tiny.id);
    expect(t.html).toContain('Tiny &lt;Shop&gt; &amp; Co');
    expect(t.html).not.toContain('<Shop>');
  });
});

describe('who is reminded', () => {
  it('chases overdue and due-soon customers with an address, lists the rest, and leaves suppliers and tiny dues alone', async () => {
    const { books, m } = await world();
    const s = { ...emailSettings(books.company()), reminders: true };
    const c = reminderCandidates(books, s);
    expect(c.send.map((x) => x.party)).toEqual(['Ramesh Stores', 'Kalpana Kirana']); // most overdue first
    expect(c.noEmail.map((x) => x.party)).toEqual(['Kolkata Traders']);
    // Kalpana's bill is due in 2 days: with "due soon" at 1 day she waits.
    expect(reminderCandidates(books, { ...s, dueSoon: 1 }).send.map((x) => x.party)).toEqual(['Ramesh Stores']);
    expect(reminderCandidates(books, { ...s, dueSoon: 0 }).send.map((x) => x.party)).toEqual(['Ramesh Stores']);
    // The smallest amount: ₹0 brings the tiny shop in.
    expect(reminderCandidates(books, { ...s, minDue: 0 }).send.map((x) => x.party)).toContain('Tiny <Shop> & Co');
    expect(c.send.find((x) => x.ledger_id === m.supplier.id)).toBeUndefined();
  });
});

const count = (books: Books, sql: string, ...a: unknown[]) => (books.db.prepare(sql).get(...a) as { n: number }).n;

describe('the morning run', () => {
  it('emails each retailer once, then the firm\'s summary, over one connection; a second run sends nothing', async () => {
    const { books, call, m } = await world();
    await call('PUT', '/api/company', { email_reminders: 1, email_summary_to: 'dad@gmail.com' });
    const r = await runDailyEmails(books, deps());
    expect(r).toMatchObject({ sent: 2, failed: 0, more: false, summary: 'sent' });
    expect(fake.connections).toBe(1);
    expect(fake.mails.map((x) => x.to)).toEqual([['ramesh.stores@gmail.com'], ['kalpana@yahoo.in', 'owner.kalpana@gmail.com'], ['dad@gmail.com']]);
    const ramesh = fake.mails[0];
    expect(ramesh.from).toBe(fake.user);
    expect(ramesh.data).toMatch(/^From: "Samal Distributors" <knopff\.firm@gmail\.com>\r\n/m);
    expect(ramesh.data).toContain('Reply-To: accounts@samal.in');
    expect(ramesh.subject).toContain('Payment reminder from Samal Distributors');
    expect(ramesh.text).toContain('Namaste Ramesh Stores,');
    const summary = fake.mails[2];
    expect(summary.subject).toMatch(/^Samal Distributors – .*overdue from 3 parties, 2 reminders emailed$/);
    expect(summary.text).toContain('Ramesh Stores (ramesh.stores@gmail.com)');
    expect(summary.text).toContain('1 overdue party has no email address in their ledger: Kolkata Traders');
    expect(summary.text).toContain('Pay MSME supplier Parag Milk Foods Ltd');
    expect(summary.html).toContain('Money owed to you');
    // Noted as reminders, so the ledger and Ask Stockwell know.
    expect(count(books, `SELECT COUNT(*) n FROM reminders WHERE how='email'`)).toBe(2);
    expect(books.lastReminders(m.ramesh.id)[0]).toMatchObject({ how: 'email', user_name: 'Stockwell' });
    expect(emailLog(books).map((e) => e.kind)).toEqual(['summary', 'reminder', 'reminder']);

    fake.mails.length = 0;
    expect(await runDailyEmails(books, deps())).toMatchObject({ sent: 0, summary: 'not-due' });
    expect(fake.mails).toHaveLength(0);
    expect(fake.connections).toBe(1); // nothing to send: no connection at all
  });

  it('waits the set number of days before reminding the same party again', async () => {
    const { books, call } = await world();
    await call('PUT', '/api/company', { email_reminders: 1, email_remind_every: 7 });
    await runDailyEmails(books, deps());
    const back = (days: number) => {
      books.db.prepare(`UPDATE reminders SET at=? WHERE how='email'`).run(new Date(Date.now() - days * 86_400_000).toISOString());
      books.db.prepare(`UPDATE email_log SET day=?`).run(addDays(today, -days));
      books.db.prepare(`DELETE FROM meta WHERE key='email_summary_day'`).run();
    };
    back(6);
    fake.mails.length = 0;
    expect((await runDailyEmails(books, deps())).sent).toBe(0);
    back(7);
    fake.mails.length = 0;
    expect((await runDailyEmails(books, deps())).sent).toBe(2);
  });

  it('goes in batches when there are many, and the summary waits for the last', async () => {
    const { books, call } = await world();
    await call('PUT', '/api/company', { email_reminders: 1 });
    const one = await runDailyEmails(books, deps({ batch: 1 }));
    expect(one).toMatchObject({ sent: 1, more: true, summary: 'waiting' });
    const two = await runDailyEmails(books, deps({ batch: 1 }));
    expect(two).toMatchObject({ sent: 1, more: false, summary: 'sent' });
    expect(fake.mails.map((x) => x.subject.split(':')[0])).toEqual(['Payment reminder from Samal Distributors', 'Bills falling due', expect.stringContaining('Samal Distributors – ')]);
    expect(fake.mails[2].text).toContain('2 reminders emailed this morning.');
  });

  it('stops at the day\'s limit and says how many wait for tomorrow', async () => {
    const { books, call } = await world();
    await call('PUT', '/api/company', { email_reminders: 1 });
    const r = await runDailyEmails(books, deps({ dailyCap: 2 }));
    expect(r).toMatchObject({ sent: 1, more: false, summary: 'sent' });
    expect(fake.mails.at(-1)!.text).toContain('1 more wait for tomorrow');
    await expect(sendPartyReminder(books, deps({ dailyCap: 2 }), (await call('GET', '/api/ledgers')).find((l: any) => l.name === 'Kalpana Kirana').id)).rejects.toThrow(/limit is reached/);
  });

  it('carries on past a refused address, and lists it in the summary', async () => {
    const { books, call } = await world();
    await call('PUT', '/api/company', { email_reminders: 1 });
    fake.refuse.add('ramesh.stores@gmail.com');
    const r = await runDailyEmails(books, deps());
    expect(r).toMatchObject({ sent: 1, failed: 1, summary: 'sent' });
    expect(fake.mails.at(-1)!.text).toMatch(/Not sent to Ramesh Stores: The address was refused \(550\)/);
    // Not tried again the same day.
    books.db.prepare(`DELETE FROM meta WHERE key='email_summary_day'`).run();
    fake.mails.length = 0;
    expect((await runDailyEmails(books, deps())).sent).toBe(0);
  });

  it('says plainly when the app password is wrong, sends nothing, and shows it in Stockwell', async () => {
    const { books, call } = await world();
    await call('PUT', '/api/company', { email_reminders: 1 });
    const r = await runDailyEmails(books, deps({ account: { user: fake.user, pass: 'wrongwrongwrong1' } }));
    expect(r).toMatchObject({ sent: 0, summary: 'failed' });
    expect(r.error).toMatch(/did not accept the Gmail address and app password/);
    expect(books.company().email_error).toMatch(/did not accept/);
    expect(count(books, `SELECT COUNT(*) n FROM reminders`)).toBe(0);
    expect(fake.mails).toHaveLength(0);
    // Fixed: the next morning works and clears the problem.
    books.db.prepare(`DELETE FROM meta WHERE key='email_summary_day'`).run();
    books.db.prepare(`DELETE FROM email_log`).run();
    expect(await runDailyEmails(books, deps())).toMatchObject({ sent: 2, summary: 'sent' });
    expect(books.company().email_error).toBe('');
  });

  it('only sends the summary while reminders are off, and nothing without an account', async () => {
    const { books } = await world();
    expect(await runDailyEmails(books, deps())).toMatchObject({ sent: 0, summary: 'sent' });
    expect(fake.mails).toHaveLength(1);
    expect(fake.mails[0].to).toEqual([fake.user]);
    expect(fake.mails[0].text).toContain('Email reminders to retailers are switched off');
    expect(await runDailyEmails(books, deps({ account: null }))).toMatchObject({ summary: 'off', skipped: expect.any(String) });
  });
});

describe('one party\'s reminder from the button', () => {
  it('sends it now, and refuses plainly without an address or a due', async () => {
    const { books, call, m } = await world();
    const r = await sendPartyReminder(books, deps(), m.ramesh.id);
    expect(r.to).toEqual(['ramesh.stores@gmail.com']);
    expect(books.lastReminders(m.ramesh.id)[0].how).toBe('email');
    await expect(sendPartyReminder(books, deps(), m.kolkata.id)).rejects.toThrow(/has no email address/);
    await call('PUT', `/api/ledgers/${m.supplier.id}`, { email: 'parag@parag.in' });
    await expect(sendPartyReminder(books, deps(), m.supplier.id)).rejects.toBeInstanceOf(MailSetupError);
    await expect(sendPartyReminder(books, deps({ account: null }), m.ramesh.id)).rejects.toThrow(/Connect the firm's Gmail/);
  });
});

describe('the message itself', () => {
  it('encodes non-English subjects and names, and keeps a line starting with a dot', () => {
    const h = encodeHeader('ଓଡ଼ିଆ ବିକ୍ରେତା – ₹1,200 due for a very long subject line that must be folded');
    expect(h).toMatch(/^=\?UTF-8\?B\?/);
    for (const line of h.split('\r\n')) expect(line.length).toBeLessThanOrEqual(76);
    const msg = buildMessage({ fromName: 'ସମଲ Distributors', from: 'a@gmail.com', to: ['b@c.in'], subject: 'Hi', text: '.starts with a dot\nok', html: '<p>x</p>' });
    expect(msg).toMatch(/^From: =\?UTF-8\?B\?.*\?= <a@gmail\.com>\r\n/m);
    expect(dotStuff('a\r\n.b\n..c')).toBe('a\r\n..b\r\n...c');
    expect(dotStuff('.x')).toBe('..x');
  });

  it('explains Gmail\'s answers in plain words', () => {
    expect(explainSmtp(new SmtpError(534, '5.7.9 Application-specific password required.', 'login'))).toMatch(/app password here, not the normal Gmail password/);
    expect(explainSmtp(new SmtpError(550, '5.4.5 Daily user sending limit exceeded.', 'data'))).toMatch(/daily sending limit/);
    expect(explainSmtp(new Error('Connecting to the mail server timed out'))).toMatch(/did not answer in time/);
  });
});

describe('Gmail\'s daily limit', () => {
  it('stops for the day at Gmail\'s "limit exceeded" instead of trying every party', async () => {
    const { books, call } = await world();
    await call('PUT', '/api/company', { email_reminders: 1 });
    fake.limit = 1;
    const r = await runDailyEmails(books, deps());
    expect(r.sent).toBe(1);
    expect(r.failed).toBe(0);
    expect(r.error).toMatch(/daily sending limit/);
    expect(books.company().email_error).toMatch(/daily sending limit/);
  });
});
