// Ask Stockwell on Stockwell Cloud (`npm run test:cloud`), with a stand-in for Cloudflare's AI: the chat panel, answers
// read with the asker's own login, a model that is not free skipped, the day's limit, and the AI's allowance used up.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from './server';
import { startFakeServices, type FakeServices } from '../fakes/backupServices';
import { todayISO } from '../../src/core/dates';

let srv: TestServer;
let fake: FakeServices;
let browser: Browser;
const C = '100000';

async function ask(question: string, cookie: string) {
  const r = await fetch(srv.base + '/api/ask', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: srv.base, 'x-stockwell-company': C, cookie },
    body: JSON.stringify({ question }),
  });
  return { status: r.status, body: await r.json() as any };
}
async function cookieFor(name: string, password: string) {
  const r = await fetch(srv.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-stockwell-company': C }, body: JSON.stringify({ name, password }) });
  return r.headers.getSetCookie()[0].split(';')[0];
}
async function open(name: string, password: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  await ctx.addInitScript(() => { try { localStorage.setItem('stockwell-backup-setup-later', '9999-12-31'); } catch { /* */ } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => { throw e; });
  await page.goto(srv.base);
  await page.locator('[aria-label="Name of user"]').fill(name);
  await page.locator('[aria-label="Password"]').fill(password);
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Today' }).or(page.locator('.topbar .company')).first().waitFor();
  return page;
}

describe.runIf(onCloud)('Ask Stockwell', () => {
  let owner: string, op: string;
  beforeAll(async () => {
    fake = await startFakeServices();
    srv = await startServer({ name: 'cloud-ask', company: 'Samal Distributors', vars: { AI_TEST_URL: `${fake.base}/ai`, AI_MODELS: 'big-paid,small-free', ASK_DAILY_LIMIT: '20' } });
    fake.ai.paidOnly.add('big-paid');
    const groups = await srv.call('/api/groups', undefined, 'GET');
    const g = (n: string) => groups.find((x: any) => x.name === n).id;
    const units = await srv.call('/api/units', undefined, 'GET');
    const ramesh = await srv.call('/api/ledgers', { name: 'Ramesh Stores', group_id: g('Sundry Debtors') });
    const supplier = await srv.call('/api/ledgers', { name: 'Parag Milk Foods Ltd', group_id: g('Sundry Creditors') });
    const ghee = await srv.call('/api/items', { name: 'Patanjali Cow Ghee 1L', unit_id: units.find((u: any) => u.symbol === 'Pcs').id, hsn: '0405', gst_rate: 12, sale_rate: 60000 });
    await srv.call('/api/vouchers', { type: 'purchase', date: todayISO(), partyId: supplier.id, lines: [{ itemId: ghee.id, qty: 20, rate: 55000 }] });
    await srv.call('/api/vouchers', { type: 'sales', date: todayISO(), partyId: ramesh.id, lines: [{ itemId: ghee.id, qty: 10, rate: 60000 }] });
    owner = await cookieFor(CLOUD_OWNER.name, CLOUD_OWNER.password);
    await fetch(srv.base + '/api/users', { method: 'POST', headers: { 'content-type': 'application/json', origin: srv.base, 'x-stockwell-company': C, cookie: owner }, body: JSON.stringify({ name: 'Ravi', role: 'operator', password: 'ravi-pass-1' }) });
    op = await cookieFor('Ravi', 'ravi-pass-1');
    fake.ai.replies.push(
      [/owe/i, '{"do":"balance","party":"ramesh"}'],
      [/today'?s sales|sales today/i, '{"do":"sales","period":"today","by":"total","party":"","item":""}'],
      [/profit/i, '{"do":"open","screen":"profit_loss"}'],
      [/stock/i, '{"do":"stock","item":"ghee"}'],
    );
    browser = await chromium.launch();
  }, 120_000);
  afterAll(async () => { await browser?.close(); await srv?.close(); await fake?.close(); });

  it('answers from the books, skipping a model that is not on the free plan', async () => {
    const r = await ask('How much does Ramesh owe?', owner);
    expect(r.status).toBe(200);
    expect(r.body.text).toMatch(/^Ramesh Stores owes you ₹6,720\./);
    expect(fake.ai.calls.map((c) => c.model)).toEqual(['big-paid', 'small-free']);
    // The free one is remembered and tried first from then on.
    await ask("Today's sales?", owner);
    expect(fake.ai.calls.slice(2).map((c) => c.model)).toEqual(['small-free']);
    // The AI is told the date and the firm, never the books' figures.
    expect(fake.ai.calls[0].system).toContain(todayISO());
    expect(fake.ai.calls.some((c) => c.system.includes('6,720'))).toBe(false);
  });

  it('answers a Billing operator by their own login', async () => {
    expect((await ask('How much does Ramesh owe?', op)).body.text).toMatch(/owes you ₹6,720/);
    expect((await ask('Open profit and loss', op)).body.text).toMatch(/cannot see this/);
    expect((await ask('Open profit and loss', owner)).body.open[0].screen).toBe('profit-loss');
  });

  it('in the browser: Ctrl+K opens the panel, a suggestion asks, and an answer opens its screen', async () => {
    const page = await open(CLOUD_OWNER.name, CLOUD_OWNER.password);
    await page.getByRole('button', { name: /Ask Stockwell/ }).waitFor();
    await page.keyboard.press('Control+k');
    const panel = page.getByRole('dialog', { name: 'Ask Stockwell' });
    await panel.waitFor();
    await panel.getByLabel('Your question').fill('Ghee stock?');
    await page.keyboard.press('Enter');
    await panel.getByText('Patanjali Cow Ghee 1L: 10 Pcs in stock today.').waitFor();
    await panel.getByRole('button', { name: 'Open Stock Summary →' }).click();
    await panel.waitFor({ state: 'detached' });
    await page.locator('.titlebar').getByText('Stock Summary').waitFor();
    // The chat is still there when the panel opens again (in this tab only), and Esc closes it.
    await page.getByRole('button', { name: /Ask Stockwell/ }).click();
    await panel.getByText('Ghee stock?').waitFor();
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'detached' });
    await page.locator('.titlebar').getByText('Stock Summary').waitFor();
    await page.context().close();
  });

  it('in the browser: a business brief, with the AI\'s reading of it held to the books\' figures', async () => {
    fake.ai.replies.unshift(
      [/^Question: .*FACTS/s, 'Sales today were ₹6,720 from 1 bill. Follow up the parties that owe you this week.'],
      [/business doing/i, '{"do":"brief"}'],
      [/link the office/i, '{"do":"setup","guide":"office_pc"}'],
    );
    const page = await open(CLOUD_OWNER.name, CLOUD_OWNER.password);
    await page.keyboard.press('Control+k');
    const panel = page.getByRole('dialog', { name: 'Ask Stockwell' });
    await panel.getByRole('button', { name: 'How is the business doing?' }).click();
    await panel.getByText(/How Samal Distributors stands today/).waitFor();
    await panel.locator('.ask-table').getByText('Sales today').waitFor();
    await panel.locator('.ask-insight').getByText('Sales today were ₹6,720 from 1 bill.', { exact: false }).waitFor();
    await panel.locator('.ask-insight').getByText('What this means').waitFor();
    // The AI saw the figures only to explain them, after the route was worked out.
    const explainCall = fake.ai.calls.find((c) => /FACTS/.test(c.question))!;
    expect(explainCall.question).toContain('₹6,720');
    expect(explainCall.system).toMatch(/Every number you write must be copied exactly/);
    // Setup steps come from the written guide.
    await panel.getByLabel('Your question').fill('How do I link the office PC?');
    await page.keyboard.press('Enter');
    await panel.getByText(/Link the office PC \(Windows app\):/).waitFor();
    await panel.getByText(/I have an 8-digit code instead/).waitFor();
    if (process.env.ASK_SHOTS) await page.screenshot({ path: `${process.env.ASK_SHOTS}/ask-brief.png` });
    await page.context().close();
  });

  it('says so kindly when the day\'s questions or Cloudflare\'s free AI are used up', async () => {
    fake.ai.usedUp = true;
    const r = await ask('How do I make a receipt?', owner);
    expect(r.status).toBe(200);
    expect(r.body.note).toMatch(/free AI is used up for today.*5:30 am/);
    expect(r.body.text).toMatch(/Receipt/);
    fake.ai.usedUp = false;
    let last: any;
    for (let i = 0; i < 20; i++) last = (await ask('Today\'s sales?', owner)).body;
    expect(last.note).toMatch(/Today's 20 questions are used up/);
    expect(last.limited).toBe(true);
  });
});
