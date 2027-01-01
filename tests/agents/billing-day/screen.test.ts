// A Billing operator billing on the real screens (keyboard only) on Stockwell Cloud while other staff save through
// the API at the same moment. Run: npm run build:ui && npx vitest run --mode cloud tests/agents/billing-day
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from '../../e2e/server';
import { todayISO } from '../../../src/core/dates';

let srv: TestServer;
let browser: Browser;
let page: Page;
const C = '100000';
type Who = { name: string; cookie: string };
let owner: Who, sonu: Who;
const today = todayISO();
let party: any, item: any;

async function call(who: Who, method: string, path: string, body?: unknown) {
  const res = await fetch(srv.base + path, {
    method,
    headers: { 'content-type': 'application/json', cookie: who.cookie, origin: srv.base, 'x-stockwell-company': C },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, body: data };
}
async function login(name: string, password: string): Promise<Who> {
  const r = await fetch(srv.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-stockwell-company': C }, body: JSON.stringify({ name, password }) });
  if (!r.ok) throw new Error(`login ${name}: ${r.status} ${await r.text()}`);
  return { name, cookie: r.headers.getSetCookie()[0].split(';')[0] };
}
const field = (name: string) => page.locator(`[aria-label="${name}"]`).filter({ visible: true }).first();
async function pick(name: string, text: string) {
  await field(name).fill(text);
  await page.locator('.picker .opt.sel').filter({ hasText: new RegExp(text, 'i') }).first().waitFor();
  await page.keyboard.press('Enter');
}

describe.runIf(onCloud)('Billing operator on screen while others bill through the API', () => {
  beforeAll(async () => {
    srv = await startServer({ name: 'agent-billing-screen', company: 'Utkal Distributors' });
    owner = await login(CLOUD_OWNER.name, CLOUD_OWNER.password);
    for (const [name, role] of [['Mina', 'manager'], ['Ravi', 'operator'], ['Sonu', 'operator']]) {
      expect((await call(owner, 'POST', '/api/users', { name, role, password: `${name}-pass-1` })).status).toBe(200);
    }
    sonu = await login('Sonu', 'Sonu-pass-1');
    const groups = (await call(owner, 'GET', '/api/groups')).body as any[];
    const g = (n: string) => groups.find((x) => x.name === n).id;
    const pcs = ((await call(owner, 'GET', '/api/units')).body as any[]).find((u) => u.symbol === 'Pcs').id;
    party = (await call(owner, 'POST', '/api/ledgers', { name: 'Ramesh General Store', group_id: g('Sundry Debtors') })).body;
    const supplier = (await call(owner, 'POST', '/api/ledgers', { name: 'Prabhat Dairy', group_id: g('Sundry Creditors') })).body;
    item = (await call(owner, 'POST', '/api/items', { name: 'Patanjali Cow Ghee 1L', unit_id: pcs, hsn: '0405', gst_rate: 12, sale_rate: 60000, purchase_rate: 55000 })).body;
    expect((await call(owner, 'POST', '/api/vouchers', { type: 'purchase', date: today, partyId: supplier.id, refNo: 'P-1', lines: [{ itemId: item.id, qty: 100, rate: 55000 }] })).status).toBe(200);
    browser = await chromium.launch();
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => console.error('PAGE ERROR', e.message));
  }, 120_000);
  afterAll(async () => { await browser?.close(); await srv?.close(); });

  it('saves a keyboard-entered sale with its own number while another operator saves 20 bills through the API', async () => {
    await page.goto(srv.base);
    await field('Name of user').fill('Ravi');
    await field('Password').fill('Ravi-pass-1');
    await page.keyboard.press('Enter');
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();

    // Sonu bills through the API all the while Ravi types.
    let stop = false;
    const apiBills: any[] = [];
    const background = (async () => {
      while (!stop || apiBills.length < 20) {
        const r = await call(sonu, 'POST', '/api/vouchers', { type: 'sales', date: today, partyId: party.id, lines: [{ itemId: item.id, qty: 1, rate: 60000, freeQty: 0 }] });
        expect(r.status, JSON.stringify(r.body)).toBe(200);
        apiBills.push(r.body);
        if (apiBills.length >= 40) break;
      }
    })();

    await page.keyboard.press('F8');
    await pick('Party', 'Ramesh');
    const acct = field('Account');
    if (await acct.count()) await pick('Account', 'Sales');
    await pick('Item 1', 'Ghee');
    await field('Quantity 1').fill('5');
    await field('Quantity 1').press('Enter');
    await page.keyboard.press('Control+a');
    const toast = page.getByText(/Sales S\/\S+ saved/).first();
    await toast.waitFor();
    const msg = await toast.innerText();
    stop = true;
    await background;
    const screenNo = /Sales (S\/\S+) saved/.exec(msg)![1];

    const book = (await call(owner, 'GET', `/api/reports/day-book?from=${today}&to=${today}`)).body as any[];
    const sales = book.filter((v) => v.type === 'sales');
    expect(sales.length).toBe(apiBills.length + 1);
    const nums = sales.map((v) => v.number);
    expect(new Set(nums).size).toBe(nums.length);
    expect(nums).toContain(screenNo);
    const seqs = nums.map((n) => Number(n.split('/').pop())).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
    const mine = sales.find((v) => v.number === screenNo);
    const full = (await call(owner, 'GET', `/api/vouchers/${mine.id}`)).body;
    expect(full.inventory?.[0]?.qty ?? full.lines?.[0]?.qty).toBe(5);
    const stock = ((await call(owner, 'GET', '/api/items')).body as any[]).find((x) => x.id === item.id).stock;
    expect(stock).toBe(100 - 5 - apiBills.length);
    await page.keyboard.press('Escape');
  }, 90_000);

  it('refuses the operator\'s screen save of a bill the Owner altered meanwhile, and keeps the Owner\'s change', async () => {
    const bill = (await call(owner, 'POST', '/api/vouchers', { type: 'sales', date: today, partyId: party.id, narration: 'original', lines: [{ itemId: item.id, qty: 1, rate: 60000, freeQty: 0 }] })).body;
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor().catch(async () => { await page.keyboard.press('Escape'); });
    await page.goto(`${srv.base}/#/voucher/${bill.id}`).catch(() => {});
    // Open from the Day Book, as staff do: the newest bill is at the bottom or top; find it by number.
    await page.goto(srv.base);
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
    await page.keyboard.press('k');
    const row = page.locator('table.r tbody tr').filter({ hasText: bill.number }).first();
    await row.waitFor();
    await row.click();
    await page.keyboard.press('Enter');
    await field('Quantity 1').waitFor();
    // Meanwhile the Owner changes the same bill.
    const rev = (await call(owner, 'GET', `/api/vouchers/${bill.id}`)).body.rev;
    const o = await call(owner, 'PUT', `/api/vouchers/${bill.id}`, { type: 'sales', date: today, partyId: party.id, rev, narration: 'owner fixed', lines: [{ itemId: item.id, qty: 2, rate: 60000, freeQty: 0 }] });
    expect(o.status).toBe(200);
    await field('Quantity 1').fill('3');
    await field('Quantity 1').press('Enter');
    await page.keyboard.press('Control+a');
    await page.getByText(/changed by someone else/).first().waitFor();
    const now = (await call(owner, 'GET', `/api/vouchers/${bill.id}`)).body;
    expect(now.narration).toBe('owner fixed');
    expect((now.inventory ?? now.lines)[0].qty).toBe(2);
  }, 60_000);
});
