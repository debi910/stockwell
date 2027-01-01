// The first month's emails (`npx vitest run --mode cloud tests/agents/final/newfirm/mail.test.ts`): payment reminders
// to retailers and the Owner's morning summary, with the amounts a real first month produces (part payments, a sales
// return, money paid on account, a party with no email), the timer firing twice at once, the Owner pressing "Send
// now" while the timer runs, common Gmail set-up mistakes, and forgotten passwords by email and without.
// The stand-in Gmail sits behind a slow wire (as Gmail over the internet is), so runs that overlap really overlap.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, devices } from 'playwright';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from '../../../e2e/server';
import { startFakeSmtp, type FakeSmtp } from '../../../fakes/smtpServer';
import { addDays, todayISO } from '../../../../src/core/dates';
import { formatINR } from '../../../../src/core/money';
import { api, loginCookie, shot, slowProxy, TECH_WORDS, until } from './helpers';

let srv: TestServer;
let fake: FakeSmtp;
let wire: Awaited<ReturnType<typeof slowProxy>>;
let req: ReturnType<typeof api>;
let owner = '';
const today = todayISO();
const ids: Record<string, number> = {};
const bills: Record<string, any> = {};
const morning = () => fetch(`${srv.base}/cdn-cgi/handler/scheduled?cron=${encodeURIComponent('5 * * * *')}&time=${Date.parse(`${today}T02:05:00Z`)}`);
const O = (path: string, body?: unknown, method?: string) => req(path, { body, method, cookie: owner });
const ok = async (p: Promise<{ status: number; body: any }>) => { const r = await p; if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const rs = (p: number) => `₹${formatINR(p)}`;
const toOf = (who: string) => fake.mails.filter((m) => m.to.includes(who));

describe.runIf(onCloud)('a new firm\'s emails in its first month', () => {
  beforeAll(async () => {
    fake = await startFakeSmtp();
    wire = await slowProxy(fake.port, 120);
    srv = await startServer({ name: 'newfirm-mail', company: 'Mahapatra Traders', vars: { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(wire.port), SMTP_TLS: 'off' } });
    req = api(srv.base);
    owner = (await loginCookie(srv.base, CLOUD_OWNER.name, CLOUD_OWNER.password))!;
    await ok(O('/api/users', { name: 'Mina', role: 'manager', password: 'mina-pass-1' }));
    await ok(O('/api/users', { name: 'Ravi', role: 'operator', password: 'ravi-pass-1' }));
    const groups = await ok(O('/api/groups'));
    const g = (n: string) => groups.find((x: any) => x.name === n).id;
    const units = await ok(O('/api/units'));
    const item = await ok(O('/api/items', { name: 'Patanjali Cow Ghee 1L', unit_id: units.find((u: any) => u.symbol === 'Pcs').id, hsn: '0405', gst_rate: 5, sale_rate: 62000 }));
    ids.item = item.id;
    const sup = await ok(O('/api/ledgers', { name: 'Patanjali Ayurved Ltd', group_id: g('Sundry Creditors') }));
    await ok(O('/api/vouchers', { type: 'purchase', date: addDays(today, -40), partyId: sup.id, lines: [{ itemId: item.id, qty: 100, rate: 58000 }] }));
    ids.cash = (await ok(O('/api/ledgers'))).find((l: any) => l.name === 'Cash').id;
    const parties: [string, string][] = [
      ['Ramesh Stores', 'ramesh@example.com'], // part-paid
      ['Kalpana Kirana', 'kalpana@example.com'], // returned some goods
      ['Biju Traders', 'biju@example.com'], // paid in full, but "on account"
      ['Sahoo General Store', 'sahoo@example.com'], // bill not due yet
      ['Kolkata Traders', ''], // no email
    ];
    for (const [name, email] of parties) ids[name] = (await ok(O('/api/ledgers', { name, group_id: g('Sundry Debtors'), credit_days: 7, email }))).id;
    const sale = (name: string, date: string, qty: number) => ok(O('/api/vouchers', { type: 'sales', date, partyId: ids[name], lines: [{ itemId: item.id, qty, rate: 62000 }] }));
    for (const n of ['Ramesh Stores', 'Kalpana Kirana', 'Biju Traders', 'Kolkata Traders']) bills[n] = await sale(n, addDays(today, -20), 2);
    bills['Sahoo General Store'] = await sale('Sahoo General Store', addDays(today, -1), 2);
    await ok(O('/api/vouchers', { type: 'receipt', date: addDays(today, -5), accountId: ids.cash, entries: [{ ledgerId: ids['Ramesh Stores'], amount: 50000, bills: [{ ref: bills['Ramesh Stores'].number, amount: 50000 }] }] }));
    await ok(O('/api/vouchers', { type: 'credit_note', date: addDays(today, -4), partyId: ids['Kalpana Kirana'], againstRef: bills['Kalpana Kirana'].number, lines: [{ itemId: item.id, qty: 1, rate: 62000 }] }));
    await ok(O('/api/vouchers', { type: 'receipt', date: addDays(today, -3), accountId: ids.cash, entries: [{ ledgerId: ids['Biju Traders'], amount: bills['Biju Traders'].total }] }));
    await ok(O('/api/company', { upi_id: 'mahapatra@sbi', email_reminders: 1, email_due_soon: 0 }, 'PUT'));
  }, 120_000);
  afterAll(async () => { await srv?.close(); await wire?.close(); await fake?.close(); });

  it('Gmail set-up mistakes are explained in plain words: the normal Gmail password, a non-Gmail address, Google asking for an app password', async () => {
    const normal = await O('/api/email/account', { address: fake.user, password: 'Mahapatra@1990' });
    expect(normal.status).toBe(400);
    expect(normal.body.error).toMatch(/16 letters/);
    fake.wantAppPassword = true;
    const want = await O('/api/email/account', { address: fake.user, password: 'abcdabcdabcdabcd' });
    fake.wantAppPassword = false;
    expect(want.body.error).toMatch(/app password/);
    // Many Odisha shops use Yahoo or Rediffmail: say it must be a Gmail address, before Google refuses it.
    const yahoo = await O('/api/email/account', { address: 'mahapatra.traders@yahoo.co.in', password: fake.pass });
    expect(yahoo.status).toBe(400);
    expect(yahoo.body.error, yahoo.body.error).toMatch(/Gmail/);
    expect(yahoo.body.error).not.toMatch(/\(\d{3}\)/);
    for (const e of [normal, want, yahoo]) expect(e.body.error).not.toMatch(TECH_WORDS);
    const r = await O('/api/email/account', { address: ` ${fake.user.toUpperCase()} `, password: fake.pass.replace(/(.{4})/g, '$1\u00a0').trim() });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  });

  it('the reminder preview: only parties that owe money and are late, each with what they really owe', async () => {
    const p = await ok(O('/api/email/preview'));
    const names = p.send.map((x: any) => x.party).sort();
    expect(names).toEqual(['Kalpana Kirana', 'Ramesh Stores']);
    expect(p.no_email.map((x: any) => x.party)).toEqual(['Kolkata Traders']);
  });

  it('the morning timer firing twice at the same moment sends each retailer one reminder and the Owner one summary', async () => {
    fake.mails.length = 0;
    await Promise.all([morning(), morning()]);
    await until(() => fake.mails.length, (n) => n >= 3, 20_000);
    await new Promise((r) => setTimeout(r, 4000));
    const subjects = fake.mails.map((m) => `${m.to.join(',')}: ${m.subject}`);
    expect(toOf('ramesh@example.com').length, subjects.join('\n')).toBe(1);
    expect(toOf('kalpana@example.com').length, subjects.join('\n')).toBe(1);
    expect(fake.mails.filter((m) => /daily summary|overdue from/.test(m.subject) || m.to.includes(fake.user)).length, subjects.join('\n')).toBe(1);
  }, 60_000);

  it('the reminder amounts are what each retailer owes after part payments and returns', async () => {
    const ramesh = toOf('ramesh@example.com')[0];
    const kalpana = toOf('kalpana@example.com')[0];
    const rameshDue = bills['Ramesh Stores'].total - 50000;
    expect(ramesh.subject).toContain(`${rs(rameshDue)} due`);
    expect(ramesh.text).toContain(`Total due: ${rs(rameshDue)}`);
    const kOwes = (await ok(O('/api/ledgers'))).find((l: any) => l.id === ids['Kalpana Kirana']).balance;
    expect(kalpana.text).toContain(`Total due: ${rs(kOwes)}`);
    for (const m of [ramesh, kalpana]) {
      expect(m.text).toContain('UPI: mahapatra@sbi');
      expect(m.text).not.toMatch(TECH_WORDS);
    }
    // Nothing went to Biju (paid), Sahoo (not due) or the party with no email.
    expect(toOf('biju@example.com')).toHaveLength(0);
    expect(toOf('sahoo@example.com')).toHaveLength(0);
  });

  it('the Owner\'s summary gives the same "owed" and "overdue" as the books, and does not call a party that paid "late"', async () => {
    const summary = fake.mails.find((m) => m.to.includes(fake.user) && !/Payment reminder/.test(m.subject));
    expect(summary, 'summary email').toBeTruthy();
    const d = await ok(O(`/api/dashboard?asOf=${today}`));
    expect(summary!.text).toContain(`Customers owe ${rs(d.receivable.total)}`);
    // Biju paid the whole bill (on account): the summary should not list him among late payers.
    expect(summary!.text, summary!.text).not.toMatch(/Biju Traders: ₹/);
    // Overdue cannot be more than what customers owe in all.
    const m = /Customers owe ₹([\d,]+\.\d\d); ₹([\d,]+\.\d\d) of it is overdue/.exec(summary!.text);
    expect(m).toBeTruthy();
    const n = (s: string) => Number(s.replace(/,/g, ''));
    expect(n(m![2]), summary!.text).toBeLessThanOrEqual(n(m![1]));
    expect(summary!.text).toContain('Kolkata Traders');
    expect(summary!.text).not.toMatch(TECH_WORDS);
  });

  it('"Send now" pressed by the Owner while the timer\'s run is still going sends nothing twice', async () => {
    // A new retailer falls due; the next morning's run and the Owner's button race.
    const groups = await ok(O('/api/groups'));
    const id = (await ok(O('/api/ledgers', { name: 'Lingaraj Stores', group_id: groups.find((x: any) => x.name === 'Sundry Debtors').id, credit_days: 7, email: 'lingaraj@example.com' }))).id;
    await ok(O('/api/vouchers', { type: 'sales', date: addDays(today, -15), partyId: id, lines: [{ itemId: ids.item, qty: 1, rate: 62000 }] }));
    fake.mails.length = 0;
    await Promise.all([O('/api/email/run', {}), O('/api/email/run', {}), morning()]);
    await new Promise((r) => setTimeout(r, 4000));
    expect(toOf('lingaraj@example.com').length, fake.mails.map((x) => x.to.join(',')).join(' | ')).toBe(1);
  }, 60_000);

  it('a forgotten password with an email: the code comes, the new password works, old logins end, and a lockout does not stop the new password', async () => {
    const users = await ok(O('/api/users'));
    const ravi = users.find((u: any) => u.name === 'Ravi');
    await ok(O(`/api/users/${ravi.id}`, { email: 'ravi.billing@example.com' }, 'PUT'));
    const old = (await loginCookie(srv.base, 'Ravi', 'ravi-pass-1'))!;
    // Ravi tries his password wrongly until locked out, then asks for a code.
    for (let i = 0; i < 6; i++) await req('/api/login', { body: { name: 'Ravi', password: `guess-${i}` } });
    const before = fake.mails.length;
    const f = await req('/api/cloud/forgot', { body: { name: 'Ravi' } });
    expect(f.body).toMatchObject({ sent: 'email' });
    await until(() => fake.mails.length, (n) => n > before);
    const code = /(\d{6}) is your Stockwell code/.exec(fake.mails.at(-1)!.subject)![1];
    expect((await req('/api/cloud/forgot/reset', { body: { name: 'Ravi', code, password: 'ravi-new-pass' } })).body).toEqual({ ok: true });
    expect((await req('/api/ledgers', { cookie: old })).status, 'old login after a reset').toBe(401);
    const fresh = await req('/api/login', { body: { name: 'Ravi', password: 'ravi-new-pass' } });
    expect(fresh.status, `new password right after a lockout: ${JSON.stringify(fresh.body)}`).toBe(200);
  }, 30_000);

  it('on a phone (iPhone 13): a Manager who locked herself out uses Forgot password, types the emailed code, and is logged in', async () => {
    const users = await ok(O('/api/users'));
    await ok(O(`/api/users/${users.find((u: any) => u.name === 'Mina').id}`, { email: 'mina.manager@example.com' }, 'PUT'));
    for (let i = 0; i < 6; i++) await req('/api/login', { body: { name: 'Mina', password: `guess-${i}` } });
    const browser = await chromium.launch();
    try {
      const { defaultBrowserType: _b, ...dev } = devices['iPhone 13'] as any;
      const ctx = await browser.newContext(dev);
      await ctx.addInitScript(() => { try { localStorage.setItem('stockwell-backup-setup-later', '9999-12-31'); } catch { /* */ } });
      const page = await ctx.newPage();
      page.setDefaultTimeout(10_000);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(srv.base + '/');
      await page.locator('[aria-label="Name of user"]').fill('Mina');
      await page.getByRole('button', { name: 'Forgot password?' }).click();
      await page.getByRole('button', { name: 'Get a new password' }).click();
      await page.locator('[aria-label="Code from the email"]').waitFor();
      const mail = await until(() => fake.mails.filter((m) => m.to.includes('mina.manager@example.com')).at(-1), (m) => !!m);
      const code = /(\d{6}) is your Stockwell code/.exec(mail!.subject)![1];
      expect(mail!.text).not.toMatch(TECH_WORDS);
      await page.locator('[aria-label="Code from the email"]').fill(`${code.slice(0, 3)} ${code.slice(3)}`);
      await page.locator('[aria-label="New password"]').fill('mina-new-pass');
      await page.locator('[aria-label="New password again"]').fill('mina-new-pass');
      await page.getByRole('button', { name: 'Set the new password and log in' }).click();
      await page.waitForTimeout(1500);
      await shot(page, 'phone-forgot-after-lockout');
      const said = await page.locator('.err').first().innerText().catch(() => '');
      expect(said, `after setting the new password the screen says: "${said}"`).toBe('');
      await page.locator('.topbar .company').or(page.getByRole('heading', { name: 'Today' })).first().waitFor({ timeout: 5000 });
      expect(errors).toEqual([]);
      await ctx.close();
    } finally { await browser.close(); }
  }, 60_000);

  it('a forgotten password with no email, when the Owner has switched support off, does not promise that support will help', async () => {
    await ok(O('/api/users', { name: 'Sonu', role: 'operator', password: 'sonu-pass-1' }));
    await ok(O('/api/users-support', { on: false }, 'PUT'));
    try {
      const f = await req('/api/cloud/forgot', { body: { name: 'Sonu' } });
      expect(f.body.sent).toBe('asked');
      expect(f.body.message, f.body.message).not.toMatch(/Stockwell support/);
    } finally { await O('/api/users-support', { on: true }, 'PUT'); }
  });

  it('the firm\'s only Owner, with no email, who forgets the password is told a way that works (not "your request has gone to your Owner")', async () => {
    const f = await req('/api/cloud/forgot', { body: { name: CLOUD_OWNER.name } });
    expect(f.body.sent).toBe('asked');
    expect(f.body.message, f.body.message).not.toMatch(/gone to your Owner/);
  });
});
