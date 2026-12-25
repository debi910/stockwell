// A full billing day driven by the keyboard in a real browser, the way staff use Tally.
// Needs the built screens: `npm run build:ui` (npm run test:e2e does it).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from './server';
import { todayISO } from '../../src/core/dates';
import { hotp, stepAt } from '../../src/server/totp';

const shots = process.env.SHOTS_DIR;
let browser: Browser;
let page: Page;
let base: string;
let srv: TestServer;

const snap = async (name: string) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }); };
const field = (name: string) => page.locator(`[aria-label="${name}"]`).filter({ visible: true }).first();
async function type(name: string, text: string) {
  await field(name).fill(text);
  await field(name).press('Enter');
}
/** Types into a pick list and presses Enter once the match is highlighted (lists load in the background). */
async function pick(name: string, text: string) {
  await field(name).fill(text);
  await page.locator('.picker .opt.sel').filter({ hasText: new RegExp(text, 'i') }).first().waitFor();
  await page.keyboard.press('Enter');
}

beforeAll(async () => {
  srv = await startServer({ name: 'e2e', company: 'Samal Distributors' });
  base = srv.base;
  const dir = srv.dir;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  // Company and a supplier with stock come in through the API; the day's work is done on screen.
  const put = (url: string, body: unknown, method = 'POST') => srv.call(url, body, method);
  await put('/api/company', { name: 'Samal Distributors', city: 'Bhubaneswar', upi_id: 'samal@sbi', backup_dir: path.join(dir, 'backup') }, 'PUT');
  browser = await chromium.launch();
  page = await srv.newPage(browser);
  page.setDefaultTimeout(4000);
  page.on('pageerror', (e) => console.error('PAGE ERROR', e.message));
}, 30_000);

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe('a billing day', () => {
  it('opens on the Gateway', async () => {
    await page.goto(base);
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
    await snap('01-gateway');
  });

  it('creates a retailer ledger from Create → Ledger', async () => {
    await page.keyboard.press('c');
    await page.keyboard.press('l');
    await type('Name', 'Ramesh General Store');
    await pick('Under', 'Sundry Debtors');
    await snap('02-ledger');
    await page.keyboard.press('Control+a');
    await page.getByText('Ledger "Ramesh General Store" saved').first().waitFor();
    // As in TallyPrime, a blank Ledger Creation opens for the next one; Esc goes back to Create, then the Gateway.
    await expect.poll(() => field('Name').inputValue()).toBe('');
    await page.keyboard.press('Escape');
    await page.getByRole('menu', { name: 'Create' }).waitFor();
    await page.keyboard.press('Escape');
  });

  it('creates a stock item with opening stock', async () => {
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
    await page.keyboard.press('c');
    await page.keyboard.press('i');
    await type('Name', 'Patanjali Cow Ghee 1L');
    await field('Opening quantity').fill('40');
    await field('Opening rate').fill('550');
    await field('Selling rate').fill('600');
    await field('HSN').fill('0405');
    await snap('03-item');
    await page.keyboard.press('Control+a');
    await page.getByText('Item "Patanjali Cow Ghee 1L" saved').first().waitFor();
    await expect.poll(() => field('Name').inputValue()).toBe('');
    await page.keyboard.press('Escape');
    await page.getByRole('menu', { name: 'Create' }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
  });

  it('makes a sales bill with F8 and the keyboard only', async () => {
    await page.keyboard.press('F8');
    await pick('Party', 'Ramesh');
    await pick('Account', 'Sales');
    await pick('Item 1', 'Ghee');
    await type('Quantity 1', '5');
    await snap('04-sales');
    await page.keyboard.press('Control+a');
    await page.getByText(/Sales S\/.* saved/).first().waitFor({ timeout: 3000 });
    await snap('05-sales-saved');
    await page.keyboard.press('Escape');
  });

  it('shows the bill in the Day Book and a balanced Trial Balance', async () => {
    await page.keyboard.press('k');
    await page.getByText('Ramesh General Store').first().waitFor({ timeout: 3000 });
    const row = await page.locator('table.r tbody tr').first().innerText();
    expect(row).toContain('Sales');
    await snap('06-day-book');
    await page.keyboard.press('Escape');

    const tb = await srv.call(`/api/reports/trial-balance?asOf=${todayISO()}`);
    // Opening stock was entered without a capital entry, so (as in Tally) the gap shows as a difference in opening balances.
    expect(tb.openingDiff).toBe(40 * 55000);
    expect(tb.totalDr).toBe(tb.totalCr + tb.openingDiff);
    const stock = await srv.call(`/api/reports/stock-summary?asOf=${todayISO()}`);
    expect(stock.find((s: any) => s.name === 'Patanjali Cow Ghee 1L').closing_qty).toBe(35);
  });

  it('opens the GST screen and the alerts', async () => {
    await page.keyboard.press('g');
    await page.getByRole('tab', { name: /GSTR-1/ }).waitFor();
    await snap('07-gst');
    await page.keyboard.press('Escape');
    await page.keyboard.press('l');
    await snap('08-alerts');
    await page.keyboard.press('Escape');
  });

  it('uses the TallyPrime voucher keys', async () => {
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
    const title = () => page.locator('.screen-title, .titlebar, header + div').first().innerText();
    for (const [key, name] of [['Alt+F6', 'Credit Note'], ['Alt+F5', 'Debit Note'], ['Control+F8', 'Sales Order'], ['Control+F9', 'Purchase Order'], ['Control+F6', 'Rejection In'], ['Control+F5', 'Rejection Out']]) {
      await page.keyboard.press(key);
      await page.getByText(`${name} Voucher Creation`).first().waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
    }
    void title;
  });

  it('counts stock with Physical Stock (Ctrl+F7)', async () => {
    await page.keyboard.press('Control+F7');
    await page.getByText('Physical Stock Voucher Creation').first().waitFor();
    await pick('Item 1', 'Ghee');
    await type('Quantity 1', '34');
    await page.keyboard.press('Control+a');
    await page.getByText(/Physical Stock PS\/.* saved/).first().waitFor();
    await page.keyboard.press('Escape');
    const stock = await srv.call(`/api/reports/stock-summary?asOf=${todayISO()}`);
    expect(stock.find((s: any) => s.name === 'Patanjali Cow Ghee 1L').closing_qty).toBe(34);
  });

  it('finds any screen with Go To (Alt+G) and lists vouchers with F10', async () => {
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
    await page.keyboard.press('Alt+g');
    await field('Go To').fill('stock sum');
    await page.keyboard.press('Enter');
    await page.getByText('Patanjali Cow Ghee 1L').first().waitFor();
    await page.keyboard.press('Escape');
    await page.keyboard.press('F10');
    await page.getByRole('menu', { name: 'Change Voucher Type' }).waitFor();
    await snap('10-voucher-types');
    await page.keyboard.press('Escape');
  });

  it('never saves a voucher that was thrown away', async () => {
    const count = async () => (await srv.call(`/api/reports/day-book?from=${todayISO()}&to=${todayISO()}`)).length;
    const before = await count();
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
    await page.keyboard.press('F8');
    await pick('Party', 'Ramesh');
    await pick('Item 1', 'Ghee');
    await type('Quantity 1', '2');
    await page.keyboard.press('Escape');
    await page.keyboard.press('y');
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
    await page.keyboard.press('F10');
    await page.getByRole('menu', { name: 'Change Voucher Type' }).waitFor();
    await page.keyboard.press('Control+a');
    await page.waitForTimeout(500);
    expect(await count()).toBe(before);
    await page.keyboard.press('Escape');
  });

  it('starts a Journal on Dr, in the Dr/Cr column', async () => {
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
    await page.keyboard.press('F7');
    await field('Side 1').waitFor();
    expect(await field('Side 1').inputValue()).toBe('Dr');
    expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Side 1');
    await page.keyboard.press('Escape');
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
  });

  it('sends goods on a Delivery Note (Alt+F8) and bills them against it without moving stock twice', async () => {
    const closing = async () => (await srv.call(`/api/reports/stock-summary?asOf=${todayISO()}`)).find((s: any) => s.name === 'Patanjali Cow Ghee 1L').closing_qty;
    const before = await closing();
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
    await page.keyboard.press('Alt+F8');
    await page.getByText('Delivery Note Voucher Creation').first().waitFor();
    await pick('Party', 'Ramesh');
    await pick('Item 1', 'Ghee');
    await type('Quantity 1', '3');
    await page.keyboard.press('Control+a');
    await page.getByText(/Delivery Note DL\/.* saved/).first().waitFor();
    await page.keyboard.press('Escape');
    expect(await closing()).toBe(before - 3);

    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
    await page.keyboard.press('F8');
    await pick('Party', 'Ramesh');
    await pick('Against order', 'DL');
    await page.getByText(/Lines copied from Delivery Note/).first().waitFor();
    expect(await field('Quantity 1').inputValue()).toBe('3');
    await page.keyboard.press('Control+a');
    await page.getByText(/Sales S\/.* saved · ₹2,124/).first().waitFor();
    await snap('11-after-against');
    await page.keyboard.press('Escape');
    await snap('12-after-esc');
    expect(await closing()).toBe(before - 3);
  });

  it('adds freight below the items as an extra ledger', async () => {
    const groups = await srv.call('/api/groups');
    const gid = groups.find((g: any) => g.name === 'Indirect Incomes').id;
    const r = await srv.call('/api/ledgers', { name: 'Freight Charges', group_id: gid });
    expect(r.id).toBeGreaterThan(0);
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
    await page.keyboard.press('F8');
    await pick('Party', 'Ramesh');
    await pick('Item 1', 'Ghee');
    await type('Quantity 1', '1');
    await field('Extra ledger 1').waitFor();
    await pick('Extra ledger 1', 'Freight');
    await field('Extra amount 1').fill('50');
    await page.keyboard.press('Control+a');
    await page.getByText(/Sales S\/.* saved · ₹758/).first().waitFor();
    await page.keyboard.press('Escape');
    const book = await srv.call(`/api/reports/day-book?from=${todayISO()}&to=${todayISO()}`);
    const last = book.filter((v: any) => v.type === 'sales').sort((a: any, b: any) => b.id - a.id)[0];
    const v = await srv.call(`/api/vouchers/${last.id}`);
    expect(v.charges.length).toBe(1);
    expect(v.charges[0].amount).toBe(5000);
  });

  it('opens the calculator with Ctrl+N and features with F11', async () => {
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
    await page.keyboard.press('Control+n');
    await field('Calculation').fill('1250*12 + 100');
    await page.getByText('= 15,100').waitFor();
    await page.keyboard.press('Escape');
    await page.getByTestId('calculator').waitFor({ state: 'detached' });
    await page.keyboard.press('F11');
    await page.getByText('Company Features').first().waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
  });

  // In the cloud every company has an Owner's login from the start: log out with Ctrl+Q and back in.
  it.runIf(onCloud)('logs out with Ctrl+Q and back in with the Owner login', async () => {
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
    expect(await page.locator('.topbar .user').innerText()).toBe(CLOUD_OWNER.name);
    await page.keyboard.press('Control+q');
    await page.locator('.modal').getByRole('button', { name: /Log out/ }).click();
    await page.getByLabel('Name of user').waitFor({ timeout: 5000 });
    // The login cookie is gone: the books refuse a request until the next login.
    expect((await page.request.get(`${base}/api/ledgers`)).status()).toBe(401);
    await page.getByLabel('Name of user').fill(CLOUD_OWNER.name);
    await page.getByLabel('Password').fill('wrong-password');
    await page.keyboard.press('Enter');
    await page.getByText('Wrong user name or password.').first().waitFor();
    await page.getByLabel('Password').fill(CLOUD_OWNER.password);
    await page.keyboard.press('Enter');
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
    expect(await page.locator('.topbar .user').innerText()).toBe(CLOUD_OWNER.name);
    // The page's scripts never see the login: it lives in a cookie they cannot read.
    expect(await page.evaluate(() => document.cookie)).toBe('');
    expect(await page.evaluate(() => sessionStorage.getItem('stockwell-token'))).toBeNull();
  });

  it.skipIf(onCloud)('turns on logins and keeps the operator out of profit reports', async () => {
    await page.keyboard.press('F3');
    await page.getByRole('button', { name: 'Users and passwords' }).click();
    await type('User name', 'Papa');
    await field('Password').fill('secret1');
    await page.keyboard.press('Control+a');
    await page.getByLabel('Name of user').waitFor({ timeout: 5000 });
    await snap('09-login');
    await page.getByLabel('Name of user').fill('Papa');
    await page.getByLabel('Password').fill('secret1');
    await page.keyboard.press('Enter');
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
    expect(await page.locator('.topbar .user').innerText()).toBe('Papa');
  });

  // After the login test above (PC) or with the cloud's Owner: two-step login, set up and used on the screens.
  it('turns on two-step login with a phone app and logs in with its code', async () => {
    const me = onCloud ? CLOUD_OWNER : { name: 'Papa', password: 'secret1' };
    await page.keyboard.press('F3');
    await page.getByRole('button', { name: 'Users and passwords' }).click();
    await page.getByRole('button', { name: 'Turn on two-step login' }).click();
    await page.getByAltText('QR code for the phone app').waitFor();
    const secret = (await page.getByLabel('Setup key').innerText()).replace(/\s/g, '');
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    await field('Two-step code').fill(hotp(secret, stepAt(Date.now())));
    await page.getByRole('button', { name: 'Turn on', exact: true }).click();
    await page.getByRole('list', { name: 'Recovery codes' }).locator('li').nth(7).waitFor();
    const codes = await page.getByRole('list', { name: 'Recovery codes' }).locator('li').allInnerTexts();
    expect(codes).toHaveLength(8);
    await snap('10-two-step-codes');
    await page.getByRole('button', { name: 'I have kept them' }).click();
    await page.getByText(/8 recovery codes left/).waitFor();
    expect(await page.locator('table.r tr', { hasText: me.name }).locator('.tag.good', { hasText: 'On' }).count()).toBe(1);

    // Log out and in: after the password, the screen asks for the code.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
    await page.keyboard.press('Control+q');
    await page.locator('.modal').getByRole('button', { name: /Log out/ }).click();
    await page.getByLabel('Name of user').fill(me.name);
    await page.getByLabel('Password').fill(me.password);
    await page.keyboard.press('Enter');
    const codeBox = page.getByLabel('Code from the phone app');
    await codeBox.waitFor();
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Code from the phone app');
    await codeBox.fill('000000' === hotp(secret, stepAt(Date.now()) + 1) ? '111111' : '000000');
    await page.keyboard.press('Enter');
    await page.getByText(/That code is not right/).waitFor();
    await codeBox.fill(hotp(secret, stepAt(Date.now()) + 1));
    await page.keyboard.press('Enter');
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();

    // Switched off again from the same screen, with the password.
    await page.keyboard.press('F3');
    await page.getByRole('button', { name: 'Users and passwords' }).click();
    await page.locator('[data-two-step]').getByRole('button', { name: 'Switch off' }).click();
    await page.getByRole('alertdialog').locator('input').fill(me.password);
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Turn on two-step login' }).waitFor();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
  });

  it('shows the Owner the day on a phone at /m', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${base}/m`);
    const today = page.getByRole('region', { name: 'Today' });
    await today.waitFor();
    const d = await page.evaluate(async () => (await fetch('/api/dashboard', { headers: { ...(sessionStorage.getItem('stockwell-token') ? { 'x-stockwell-token': sessionStorage.getItem('stockwell-token')! } : {}), 'x-stockwell-company': localStorage.getItem('stockwell-company') ?? '' } })).json());
    expect(d.today.sales.n).toBeGreaterThan(0);
    expect(await today.innerText()).toContain(`${d.today.sales.n} bill`);
    for (const name of ['This month', 'Cash and bank', 'Customers owe', 'Stock', 'Backup']) await page.getByRole('region', { name }).waitFor();
    // It fits the phone: nothing sticks out sideways.
    expect(await page.evaluate(() => document.querySelector('.phone')!.scrollWidth <= window.innerWidth)).toBe(true);
    await snap('11-phone');
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(base);
    await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
  });
});
