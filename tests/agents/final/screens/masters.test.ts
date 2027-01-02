// Final round: masters and settings by keyboard — create, Alt+C from inside a bill, alter, F3, F11, users.
// Run: npx vitest run --mode cloud tests/agents/final/screens/masters.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { startServer, onCloud, type TestServer } from '../../../e2e/server';
import { api, collectErrors, field, focusState, home, newPage, openApp, pick, seed, shot, title } from './helpers';

let srv: TestServer;
let browser: Browser;
let page: Page;
let s: Awaited<ReturnType<typeof seed>>;
const errors: string[] = [];
const lastToast = async () => (await page.locator('[data-sonner-toast]').last().innerText().catch(() => '')).trim();

describe('Masters and settings by keyboard', () => {
  beforeAll(async () => {
    srv = await startServer({ name: 'final-masters', company: 'Utkal Distributors' });
    s = await seed(srv);
    browser = await chromium.launch();
    ({ page } = await newPage(browser, srv));
    collectErrors(page, errors);
    await openApp(page, srv);
  }, 180_000);
  afterAll(async () => { await browser?.close(); await srv?.close(); });

  it('C → L: a ledger is created with Enter through the fields and Ctrl+A, then (as in TallyPrime) a fresh Ledger Creation opens for the next one', async () => {
    await home(page);
    await page.keyboard.press('c'); await page.keyboard.press('l');
    await field(page, 'Name').fill('Biswal Kirana Saheed Nagar');
    await field(page, 'Name').press('Enter');
    await pick(page, 'Under', 'Sundry Debtors');
    await page.keyboard.press('Control+a');
    await page.waitForTimeout(600);
    const t = (await title(page).innerText()).trim();
    const f = await focusState(page);
    await shot(page, 'ms-after-ledger-create');
    const made = ((await api(srv, s.owner, 'GET', '/api/ledgers')).body as any[]).some((l) => l.name === 'Biswal Kirana Saheed Nagar');
    expect(made).toBe(true);
    expect(t, 'after Ctrl+A TallyPrime shows a blank Ledger Creation for the next ledger').toMatch(/Ledger Creation/);
    expect(f.where).not.toBe('body');
  }, 60_000);

  it('Alt+C on the Party field of a bill creates the party and comes back to the bill with it chosen and the cursor moving on', async () => {
    await home(page);
    await page.keyboard.press('F8');
    await field(page, 'Party').fill('Mohanty Traders Patia');
    await page.keyboard.press('Alt+c');
    await field(page, 'Name').waitFor();
    expect(await field(page, 'Name').inputValue()).toBe('Mohanty Traders Patia');
    await field(page, 'Name').press('Enter');
    await pick(page, 'Under', 'Sundry Debtors');
    await page.keyboard.press('Control+a');
    await page.waitForTimeout(700);
    expect((await title(page).innerText()).trim()).toMatch(/Sales Voucher/);
    expect(await field(page, 'Party').inputValue()).toBe('Mohanty Traders Patia');
    const f = await focusState(page);
    await shot(page, 'ms-altc-back-in-bill');
    expect(f.where).not.toBe('body');
    expect(f.label).not.toBe('Party');
    await home(page);
  }, 60_000);

  it('Alt+C on an item line creates a stock item (GST 18 %) and returns to the line', async () => {
    await home(page);
    await page.keyboard.press('F8');
    await pick(page, 'Party', 'Ramesh');
    if (await field(page, 'Account').count()) {
      // After the party the cursor moves to Account a moment later (as in TallyPrime). A person waits for it and
      // presses Enter on the default; filling Item 1 before it lands lets the move steal Alt+C (seen on loaded CI).
      await page.waitForFunction(() => (document.activeElement as HTMLInputElement | null)?.name === 'Account', null, { timeout: 5_000 });
      if (!(await field(page, 'Account').inputValue())) await pick(page, 'Account', 'Sales');
      else await page.keyboard.press('Enter');
      await page.waitForFunction(() => (document.activeElement as HTMLInputElement | null)?.name === 'Item 1', null, { timeout: 5_000 });
    }
    await field(page, 'Item 1').fill('Parag Pride Ghee 500ml');
    await page.keyboard.press('Alt+c');
    await field(page, 'Name').waitFor();
    const gst = field(page, 'GST rate');
    if (await gst.count()) { if ((await gst.evaluate((e) => e.tagName)) === 'SELECT') await gst.selectOption({ label: '18%' }).catch(() => gst.selectOption('18')); else await gst.fill('18'); }
    await field(page, 'Selling rate').fill('350');
    await page.keyboard.press('Control+a');
    await page.waitForTimeout(700);
    expect(await field(page, 'Item 1').inputValue()).toBe('Parag Pride Ghee 500ml');
    expect(await field(page, 'Rate 1').inputValue()).toMatch(/350/);
    await home(page);
  }, 60_000);

  it('A → L: alter a ledger from the list (type to search, Enter), change the phone, Ctrl+A; back on the list with the cursor', async () => {
    await home(page);
    await page.keyboard.press('a'); await page.keyboard.press('l');
    await field(page, 'Search').fill('Ramesh');
    // The list comes from the server; on the cloud it can still be loading when Search is filled. A person
    // presses Enter on the highlighted row they can see.
    await page.locator('tr.sel').filter({ hasText: /Ramesh/ }).first().waitFor({ timeout: 8_000 });
    await page.keyboard.press('Enter');
    await field(page, 'Mobile').waitFor().catch(async (e) => { await shot(page, 'ms-debug-alter'); throw new Error(`no Mobile box; title "${await title(page).innerText()}"`); });
    await field(page, 'Mobile').fill('9437999999');
    await page.keyboard.press('Control+a');
    await page.waitForTimeout(700);
    const f = await focusState(page);
    const l = ((await api(srv, s.owner, 'GET', '/api/ledgers')).body as any[]).find((x) => x.id === s.party.id);
    expect(l.phone).toBe('9437999999');
    expect(f.where).not.toBe('body');
  }, 60_000);

  it('F3: company phone changed and saved with Ctrl+A; F11 features saved with Ctrl+A', async () => {
    await home(page);
    await page.keyboard.press('F3');
    const phone = page.locator('[aria-label="Phone"], [aria-label="Mobile"]').filter({ visible: true }).first();
    await phone.fill('9437555555');
    await page.keyboard.press('Control+a');
    await page.waitForTimeout(700);
    const t1 = await lastToast();
    const c = (await api(srv, s.owner, 'GET', '/api/company')).body;
    expect(c.phone, t1).toBe('9437555555');
    await home(page);
    await page.keyboard.press('F11');
    await page.waitForTimeout(400);
    await shot(page, 'ms-f11');
    await page.keyboard.press('Control+a');
    await page.waitForTimeout(600);
    expect(await lastToast()).toMatch(/saved/i);
    await home(page);
  }, 60_000);

  it.runIf(onCloud)('Users and passwords (Go To): add a Billing operator by keyboard', async () => {
    await home(page);
    await page.keyboard.press('Alt+g');
    await field(page, 'Go To').fill('users');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(600);
    await shot(page, 'ms-users');
    const name = page.locator('[aria-label="Name"], [aria-label="New user name"], [aria-label="User name"]').filter({ visible: true }).first();
    await name.fill('Ravi');
    const pw = page.locator('input[type=password]').filter({ visible: true }).first();
    await pw.fill('ravi-pass-123');
    await page.keyboard.press('Control+a');
    await page.waitForTimeout(800);
    const users = (await api(srv, s.owner, 'GET', '/api/users')).body as any[];
    expect(users.some((u) => u.name === 'Ravi'), await lastToast()).toBe(true);
  }, 60_000);

  it('no page errors', () => { expect(errors).toEqual([]); });
});
