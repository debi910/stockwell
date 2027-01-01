// Final round: real-life mishaps at the counter — slow 3G, the internet dropping mid-save, a reply lost on the
// way back, the login running out mid-bill, two tabs on one bill, refresh / Back / close with a bill half typed.
// Run: npx vitest run --mode cloud tests/agents/final/screens/mishaps.test.ts
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page, type CDPSession } from 'playwright';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from '../../../e2e/server';
import { SHOTS, api, collectErrors, field, focusState, gateway, home, newPage, openApp, pick, seed, shot, today, writeJson } from './helpers';

let srv: TestServer;
let browser: Browser;
let page: Page;
let cdp: CDPSession;
let s: Awaited<ReturnType<typeof seed>>;
const errors: string[] = [];
const timings: Record<string, number> = {};
const sales = async () => ((await api(srv, s.owner, 'GET', `/api/reports/day-book?from=${today}&to=${today}`)).body as any[]).filter((v) => v.type === 'sales' && !v.cancelled);
const lastToast = async () => (await page.locator('[data-sonner-toast]').last().innerText().catch(() => '')).trim();
const SLOW_3G = { offline: false, latency: 400, downloadThroughput: (500 * 1024) / 8, uploadThroughput: (500 * 1024) / 8 };
const FAST = { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 };

async function typeBill(qty = '1') {
  await home(page);
  await page.keyboard.press('F8');
  await pick(page, 'Party', 'Ramesh');
  if (await field(page, 'Account').count() && !(await field(page, 'Account').inputValue())) await pick(page, 'Account', 'Sales');
  await pick(page, 'Item 1', 'Ghee');
  await field(page, 'Quantity 1').fill(qty);
  await field(page, 'Quantity 1').press('Enter');
}

describe.runIf(onCloud)('Mishaps at the counter (Stockwell Cloud)', () => {
  beforeAll(async () => {
    srv = await startServer({ name: 'final-mishaps', company: 'Utkal Distributors' });
    s = await seed(srv);
    browser = await chromium.launch();
    ({ page } = await newPage(browser, srv));
    collectErrors(page, errors);
    cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    await openApp(page, srv);
  }, 180_000);
  afterAll(async () => { writeJson('mishaps-timings', timings); writeJson('mishaps-errors', errors); await browser?.close(); await srv?.close(); });

  it('on slow 3G, a save shows at once that it is working (Saving…), and lands as one bill', async () => {
    await typeBill('2');
    const before = (await sales()).length;
    await cdp.send('Network.emulateNetworkConditions', SLOW_3G);
    const t0 = Date.now();
    await page.keyboard.press('Control+a');
    await page.waitForTimeout(300);
    const busy = await page.evaluate(() => /Saving|Please wait|Sending/i.test(document.body.innerText) || !!document.querySelector('[aria-busy=true], .saving, .spinner'));
    await shot(page, 'm-slow3g-saving');
    await page.getByText(/Sales S\/\S+ saved/).last().waitFor({ timeout: 30000 });
    timings.slow3gSaveMs = Date.now() - t0;
    await cdp.send('Network.emulateNetworkConditions', FAST);
    expect((await sales()).length - before).toBe(1);
    expect(busy, 'nothing on screen said the bill was being saved').toBe(true);
  }, 90_000);

  it('on slow 3G the Gateway, F8 and the Day Book open within 5 s', async () => {
    await home(page);
    await cdp.send('Network.emulateNetworkConditions', SLOW_3G);
    try {
      let t = Date.now();
      await page.keyboard.press('F8');
      await field(page, 'Party').waitFor({ timeout: 15000 });
      await page.locator('.skeleton').first().waitFor({ state: 'detached', timeout: 15000 }).catch(() => {});
      timings.slow3gF8Ms = Date.now() - t;
      await home(page);
      t = Date.now();
      await page.keyboard.press('k');
      await page.locator('table.r tbody tr').first().waitFor({ timeout: 15000 });
      timings.slow3gDayBookMs = Date.now() - t;
      await home(page);
      t = Date.now();
      await page.reload();
      await gateway(page).waitFor({ timeout: 30000 });
      timings.slow3gReloadMs = Date.now() - t;
    } finally { await cdp.send('Network.emulateNetworkConditions', FAST); }
    expect(timings.slow3gF8Ms).toBeLessThan(5000);
    expect(timings.slow3gDayBookMs).toBeLessThan(5000);
  }, 120_000);

  it('the internet drops as Ctrl+A is pressed: a plain message, the bill stays on screen, and Ctrl+A again (online) makes exactly one bill', async () => {
    await typeBill('3');
    const before = (await sales()).length;
    await cdp.send('Network.emulateNetworkConditions', { ...FAST, offline: true });
    await page.keyboard.press('Control+a');
    await page.waitForTimeout(1200);
    const msg = await lastToast();
    await shot(page, 'm-offline-save');
    const stillThere = await field(page, 'Quantity 1').inputValue().catch(() => '');
    const f = await focusState(page);
    await cdp.send('Network.emulateNetworkConditions', FAST);
    await page.keyboard.press('Control+a');
    await page.getByText(/Sales S\/\S+ saved/).last().waitFor({ timeout: 15000 });
    expect(msg).toMatch(/internet|connection|reach|offline/i);
    expect(msg).not.toMatch(/Failed to fetch|TypeError|NetworkError/);
    expect(stillThere).toBe('3');
    expect(f.where).not.toBe('body');
    expect((await sales()).length - before).toBe(1);
  }, 60_000);

  it('the bill reaches the cloud but the reply is lost: Ctrl+A again does not make a second bill', async () => {
    await typeBill('4');
    const before = (await sales()).length;
    let cut = true;
    await page.route('**/api/vouchers', async (r) => {
      if (cut && r.request().method() === 'POST') { cut = false; await r.fetch(); await r.abort('connectionreset'); return; }
      await r.continue();
    });
    await page.keyboard.press('Control+a');
    await page.waitForTimeout(1500);
    const msg = await lastToast();
    await page.keyboard.press('Control+a');
    await page.getByText(/Sales S\/\S+ saved/).last().waitFor({ timeout: 15000 });
    await page.unroute('**/api/vouchers');
    expect((await sales()).length - before, `first message: "${msg}"`).toBe(1);
  }, 60_000);

  it('the login runs out mid-bill: Ctrl+A asks to log in again, the typed bill is kept, and it saves once after logging in', async () => {
    await typeBill('5');
    const before = (await sales()).length;
    await page.context().clearCookies();
    await page.keyboard.press('Control+a');
    await page.locator('.relogin [aria-label="Password"]').waitFor({ timeout: 8000 });
    await shot(page, 'm-relogin');
    const name = page.locator('.relogin [aria-label="Name of user"]');
    if (await name.count() && !(await name.inputValue())) await name.fill(CLOUD_OWNER.name);
    await page.locator('.relogin [aria-label="Password"]').fill(CLOUD_OWNER.password);
    await page.keyboard.press('Enter');
    await page.locator('.relogin').waitFor({ state: 'detached' });
    expect(await field(page, 'Quantity 1').inputValue()).toBe('5');
    const f = await focusState(page);
    await page.keyboard.press('Control+a');
    await page.getByText(/Sales S\/\S+ saved/).last().waitFor({ timeout: 15000 });
    expect((await sales()).length - before).toBe(1);
    expect(f.where, 'after logging in again the cursor should be back in the bill').not.toBe('body');
  }, 60_000);

  it('refresh (F5 is taken by Payment; Ctrl+R / the reload button) with a bill half typed asks before throwing it away', async () => {
    await typeBill('6');
    let asked = false;
    const onDialog = async (d: any) => { if (d.type() === 'beforeunload') asked = true; await d.dismiss().catch(() => {}); };
    page.on('dialog', onDialog);
    await page.reload({ timeout: 4000 }).catch(() => {});
    page.off('dialog', onDialog);
    await page.waitForTimeout(500);
    const stillThere = await field(page, 'Quantity 1').inputValue().catch(() => '');
    await shot(page, 'm-after-reload');
    if (!stillThere) await openApp(page, srv).catch(() => {});
    expect(asked || stillThere === '6', 'the half-typed bill was thrown away by a reload with no question').toBe(true);
  }, 60_000);

  it('the browser Back button (or a mouse back button) with a bill half typed does not leave Stockwell and lose the bill', async () => {
    // Staff reached Stockwell from the front page, then logged in.
    await page.goto(`${srv.base}/`);
    await gateway(page).waitFor().catch(async () => openApp(page, srv));
    await typeBill('7');
    let asked = false;
    const onDialog = async (d: any) => { if (d.type() === 'beforeunload') asked = true; await d.dismiss().catch(() => {}); };
    page.on('dialog', onDialog);
    await page.goBack({ timeout: 4000 }).catch(() => {});
    page.off('dialog', onDialog);
    await page.waitForTimeout(500);
    const url = page.url();
    const stillThere = await field(page, 'Quantity 1').inputValue().catch(() => '');
    await shot(page, 'm-after-back');
    if (!stillThere) await openApp(page, srv).catch(() => {});
    expect(asked || stillThere === '7', `Back went to ${url} and the bill was lost`).toBe(true);
  }, 60_000);

  it('two tabs on the same bill: the second save is refused in plain words and the first change is kept', async () => {
    const bill = s.bill;
    const tabA = page;
    const { page: tabB } = await newPage(browser, srv);
    await openApp(tabB, srv);
    const open = async (p: Page) => {
      await home(p);
      await p.keyboard.press('k');
      const row = p.locator('table.r tbody tr').filter({ hasText: bill.number }).first();
      await row.waitFor(); await row.click(); await p.keyboard.press('Enter');
      await field(p, 'Quantity 1').waitFor();
    };
    await open(tabA); await open(tabB);
    await field(tabA, 'Quantity 1').fill('8'); await tabA.keyboard.press('Control+a');
    await tabA.waitForTimeout(800);
    await field(tabB, 'Quantity 1').fill('9'); await tabB.keyboard.press('Control+a');
    await tabB.waitForTimeout(800);
    const msg = (await tabB.locator('[data-sonner-toast]').last().innerText().catch(() => '')).trim();
    await tabB.screenshot({ path: path.join(SHOTS, 'screens-m-two-tabs.png') });
    await tabB.context().close();
    const v = (await api(srv, s.owner, 'GET', `/api/vouchers/${bill.id}`)).body;
    expect((v.inventory ?? v.lines)[0].qty).toBe(8);
    expect(msg).toMatch(/changed|someone|another/i);
    await home(tabA);
  }, 90_000);

  it('no page errors during the mishaps (console network errors from going offline aside)', () => {
    expect(errors.filter((e) => !/ERR_INTERNET_DISCONNECTED|ERR_CONNECTION|net::|Failed to fetch|401|Unauthorized/.test(e))).toEqual([]);
  });
});
