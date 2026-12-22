// Email alerts in Stockwell Cloud, inside Cloudflare's runtime on this computer (`npm run test:cloud`), sending to a
// stand-in for Gmail over Cloudflare's own TCP sockets: connecting the firm's Gmail (a wrong password is caught at
// once), the morning run from the hourly timer, batches carried on by the company's alarm, the Email reminder
// button for every role, and that nobody but an Owner or Manager can see or change the settings.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from './server';
import { startFakeSmtp, type FakeSmtp } from '../fakes/smtpServer';
import { addDays, todayISO } from '../../src/core/dates';

let srv: TestServer;
let fake: FakeSmtp;
let browser: Browser;
const C = '100000';
const today = todayISO();

async function req(path: string, o: { method?: string; body?: unknown; cookie?: string } = {}) {
  const r = await fetch(srv.base + path, {
    method: o.method ?? (o.body === undefined ? 'GET' : 'POST'),
    headers: { 'content-type': 'application/json', origin: srv.base, 'x-stockwell-company': C, ...(o.cookie ? { cookie: o.cookie } : {}) },
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
  });
  const text = await r.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: r.status, body };
}
async function cookieFor(name: string, password: string) {
  const r = await fetch(srv.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-stockwell-company': C }, body: JSON.stringify({ name, password }) });
  return r.headers.getSetCookie()[0].split(';')[0];
}
const until = async (check: () => boolean | Promise<boolean>, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!(await check())) { if (Date.now() > end) throw new Error('timed out waiting'); await new Promise((r) => setTimeout(r, 200)); }
};

describe.runIf(onCloud)('Email alerts in Stockwell Cloud', () => {
  let owner: string, manager: string, op: string;
  const ids: Record<string, number> = {};
  beforeAll(async () => {
    fake = await startFakeSmtp();
    srv = await startServer({ name: 'cloud-email', company: 'Samal Distributors', vars: { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(fake.port), SMTP_TLS: 'off', EMAIL_BATCH: '1', EMAIL_NEXT_MS: '300' } });
    owner = await cookieFor(CLOUD_OWNER.name, CLOUD_OWNER.password);
    await req('/api/users', { body: { name: 'Mina', role: 'manager', password: 'mina-pass-1' }, cookie: owner });
    await req('/api/users', { body: { name: 'Ravi', role: 'operator', password: 'ravi-pass-1' }, cookie: owner });
    manager = await cookieFor('Mina', 'mina-pass-1');
    op = await cookieFor('Ravi', 'ravi-pass-1');
    // Three retailers with overdue bills: two with an address, one without.
    const groups = (await req('/api/groups', { cookie: owner })).body;
    const g = (n: string) => groups.find((x: any) => x.name === n).id;
    const units = (await req('/api/units', { cookie: owner })).body;
    const item = (await req('/api/items', { body: { name: 'Patanjali Cow Ghee 1L', unit_id: units.find((u: any) => u.symbol === 'Pcs').id, hsn: '0405', gst_rate: 12, sale_rate: 60000 }, cookie: owner })).body;
    const supplier = (await req('/api/ledgers', { body: { name: 'Patanjali Ayurved Ltd', group_id: g('Sundry Creditors') }, cookie: owner })).body;
    expect((await req('/api/vouchers', { body: { type: 'purchase', date: addDays(today, -30), partyId: supplier.id, refNo: 'P/1', lines: [{ itemId: item.id, qty: 20, rate: 55000 }] }, cookie: owner })).status).toBe(200);
    for (const [name, email] of [['Ramesh Stores', 'ramesh@gmail.com'], ['Kalpana Kirana', 'kalpana@yahoo.in'], ['Kolkata Traders', '']]) {
      ids[name] = (await req('/api/ledgers', { body: { name, group_id: g('Sundry Debtors'), credit_days: 7, email }, cookie: owner })).body.id;
      const v = await req('/api/vouchers', { body: { type: 'sales', date: addDays(today, -20), partyId: ids[name], lines: [{ itemId: item.id, qty: 1, rate: 60000 }] }, cookie: owner });
      expect(v.body.error ?? v.status).toBe(200);
    }
    await req('/api/company', { method: 'PUT', body: { upi_id: 'samal@upi', email_reminders: 1 }, cookie: owner });
    browser = await chromium.launch();
  }, 120_000);
  afterAll(async () => { await browser?.close(); await srv?.close(); await fake?.close(); });

  it('starts with no Gmail, and the morning timer sends nothing', async () => {
    expect((await req('/api/email/status', { cookie: owner })).body).toMatchObject({ available: true, connected: false, address: '' });
    await fetch(`${srv.base}/cdn-cgi/handler/scheduled?cron=${encodeURIComponent('5 * * * *')}&time=${Date.parse(`${today}T02:05:00Z`)}`);
    await new Promise((r) => setTimeout(r, 1000));
    expect(fake.mails).toHaveLength(0);
  });

  it('keeps a Billing operator away from the settings', async () => {
    expect((await req('/api/email/account', { body: { address: fake.user, password: fake.pass }, cookie: op })).status).toBe(403);
    expect((await req('/api/email/log', { cookie: op })).status).toBe(403);
    expect((await req('/api/email/preview', { cookie: op })).status).toBe(403);
    expect((await req('/api/email/run', { body: {}, cookie: op })).status).toBe(403);
    expect((await req('/api/company', { method: 'PUT', body: { email_reminders: 0 }, cookie: op })).status).toBe(403);
  });

  it('refuses a wrong app password at once, in plain words, and keeps nothing', async () => {
    const bad = await req('/api/email/account', { body: { address: fake.user, password: 'zzzz zzzz zzzz zzzz' }, cookie: owner });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/Google did not accept the Gmail address and app password/);
    expect((await req('/api/email/account', { body: { address: 'not-an-address', password: fake.pass }, cookie: owner })).body.error).toMatch(/full Gmail address/);
    expect((await req('/api/email/account', { body: { address: fake.user, password: 'short' }, cookie: owner })).body.error).toMatch(/16 letters/);
    expect((await req('/api/email/status', { cookie: owner })).body.connected).toBe(false);
  });

  it('connects with the 16 letters as Google shows them, and sends a test email', async () => {
    const shown = fake.pass.replace(/(.{4})/g, '$1 ').trim(); // "abcd efgh ijkl mnop"
    const r = await req('/api/email/account', { body: { address: fake.user.toUpperCase(), password: shown }, cookie: manager });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, address: fake.user, test_to: [fake.user] });
    expect(fake.mails.at(-1)!.subject).toBe('Stockwell can send email for Samal Distributors');
    const st = (await req('/api/email/status', { cookie: op })).body;
    expect(st).toMatchObject({ connected: true, address: fake.user, by: 'Mina' });
    expect(JSON.stringify(st)).not.toContain(fake.pass);
  });

  it('shows who would get a reminder, and who has no address', async () => {
    const p = (await req('/api/email/preview', { cookie: owner })).body;
    expect(p.send.map((x: any) => x.party).sort()).toEqual(['Kalpana Kirana', 'Ramesh Stores']);
    expect(p.no_email.map((x: any) => x.party)).toEqual(['Kolkata Traders']);
    expect(p.sample.html).toContain('Total due');
  });

  it('sends the morning emails from the 07:35 timer, one batch now and the rest by the company\'s alarm, then the summary', async () => {
    fake.mails.length = 0;
    fake.connections = 0;
    // Another hour's timer: only the report, no emails.
    await fetch(`${srv.base}/cdn-cgi/handler/scheduled?cron=${encodeURIComponent('5 * * * *')}&time=${Date.parse(`${today}T05:05:00Z`)}`);
    await new Promise((r) => setTimeout(r, 1000));
    expect(fake.mails).toHaveLength(0);
    await fetch(`${srv.base}/cdn-cgi/handler/scheduled?cron=${encodeURIComponent('5 * * * *')}&time=${Date.parse(`${today}T02:05:00Z`)}`);
    await until(() => fake.mails.length >= 3);
    expect(fake.mails.map((m) => m.to[0])).toEqual([expect.stringMatching(/ramesh|kalpana/), expect.stringMatching(/ramesh|kalpana/), fake.user]);
    expect(fake.mails[0].subject).toMatch(/^Payment reminder from Samal Distributors: ₹672\.00 due/);
    expect(fake.mails[0].text).toContain('UPI: samal@upi');
    const summary = fake.mails[2];
    expect(summary.subject).toMatch(/overdue from 3 parties, 2 reminders emailed$/);
    expect(summary.text).toContain('1 overdue party has no email address in their ledger: Kolkata Traders');
    const log = (await req('/api/email/log', { cookie: owner })).body;
    expect(log.map((e: any) => e.kind)).toEqual(['summary', 'reminder', 'reminder', 'test', 'test']);
    // Once a day: the timer again sends nothing more.
    await fetch(`${srv.base}/cdn-cgi/handler/scheduled?cron=${encodeURIComponent('5 * * * *')}&time=${Date.parse(`${today}T02:05:00Z`)}`);
    await new Promise((r) => setTimeout(r, 1500));
    expect(fake.mails).toHaveLength(3);
    expect((await req('/api/email/status', { cookie: owner })).body.sent_today).toBe(4);
  });

  it('lets anyone press Email reminder for one party, and says plainly when it cannot', async () => {
    fake.mails.length = 0;
    const r = await req(`/api/email/remind/${ids['Ramesh Stores']}`, { body: {}, cookie: op });
    expect(r.status).toBe(200);
    expect(r.body.to).toEqual(['ramesh@gmail.com']);
    expect(fake.mails).toHaveLength(1);
    const none = await req(`/api/email/remind/${ids['Kolkata Traders']}`, { body: {}, cookie: op });
    expect(none.status).toBe(400);
    expect(none.body.error).toMatch(/has no email address/);
    const reminders = (await req(`/api/reports/reminders?ledgerId=${ids['Ramesh Stores']}`, { cookie: owner })).body;
    expect(reminders[0]).toMatchObject({ how: 'email', user_name: 'Ravi' });
  });

  it('shows the Gmail problem when the app password stops working (removed on Google\'s page)', async () => {
    const real = fake.pass;
    fake.pass = 'removedremovedxx';
    try {
      const t = await req('/api/email/test', { body: {}, cookie: owner });
      expect(t.status).toBe(400);
      expect((await req('/api/email/status', { cookie: owner })).body.error).toMatch(/did not accept/);
    } finally { fake.pass = real; }
    expect((await req('/api/email/test', { body: {}, cookie: owner })).status).toBe(200);
    expect((await req('/api/email/status', { cookie: owner })).body.error).toBe('');
  });

  it('is set up from the screen in three steps, and the Alerts screen gets an Email reminder button', async () => {
    await req('/api/email/disconnect', { body: {}, cookie: owner });
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    await ctx.addInitScript(() => { try { localStorage.setItem('stockwell-owner-start', 'gateway'); localStorage.setItem('stockwell-backup-setup-later', '9999-12-31'); } catch { /* */ } });
    await ctx.addCookies([{ name: owner.split('=')[0], value: owner.split('=')[1], url: srv.base, httpOnly: true, secure: true, sameSite: 'Strict' }]);
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    const errors: Error[] = [];
    page.on('pageerror', (e) => errors.push(e));
    await page.goto(srv.base);
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
    await page.getByRole('button', { name: /Overdue/ }).first().click();
    await page.getByRole('button', { name: 'Set up email alerts' }).click();
    await page.getByRole('heading', { name: "Connect the firm's Gmail" }).waitFor();
    await page.getByRole('button', { name: "Open Google's app password page" }).waitFor();
    const shots = process.env.EMAIL_SHOTS; // a folder for pictures of the screens, when asked for
    if (shots) await page.screenshot({ path: `${shots}/email-setup.png`, fullPage: true });
    await page.getByLabel('Gmail address').fill(fake.user);
    await page.getByRole('textbox', { name: 'App password' }).fill('abcd');
    await page.getByText('4 of 16 letters').waitFor();
    expect(await page.getByRole('button', { name: 'Connect and send a test email' }).isDisabled()).toBe(true);
    await page.getByRole('textbox', { name: 'App password' }).fill(fake.pass.replace(/(.{4})/g, '$1 ').trim());
    await page.getByRole('button', { name: 'Connect and send a test email' }).click();
    await page.getByText(/Gmail connected\. A test email went to/).waitFor();
    await page.getByRole('heading', { name: 'Email alerts' }).waitFor();
    await page.getByRole('table', { name: 'Emails sent' }).waitFor();
    if (shots) await page.screenshot({ path: `${shots}/email-settings.png`, fullPage: true });
    // Change a setting from the screen.
    await page.getByLabel('Remind every').fill('5');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await page.getByText('Email settings saved').waitFor();
    expect((await req('/api/email/status', { cookie: owner })).body.settings.every).toBe(5);
    // Back to Alerts: the Email reminder button sends one.
    await page.keyboard.press('Escape');
    fake.mails.length = 0;
    await page.getByRole('button', { name: 'Email reminder' }).first().click();
    await page.getByText(/Reminder emailed to/).waitFor();
    expect(fake.mails).toHaveLength(1);
    // The ledger has an Email field.
    expect(errors).toEqual([]);
    await ctx.close();
  });
});
