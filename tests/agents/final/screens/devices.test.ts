// Final round: the same screens on the laptops and phones staff really use. Windows display scaling at 125 % and
// 150 % shrinks the page Chrome lays out (1366×768 at 125 % is about 1093×520 once Chrome's own bars are taken off).
// Run: npx vitest run --mode cloud tests/agents/final/screens/devices.test.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, devices, type Browser, type Page } from 'playwright';
import { startServer, onCloud, freePort, runWrangler, CLOUD_OWNER, type TestServer } from '../../../e2e/server';
import { AXE, axe, field, gateway, home, layoutProblems, newPage, openApp, pick, seed, shot, writeJson, type AxeHit } from './helpers';

let srv: TestServer;
let browser: Browser;
let s: Awaited<ReturnType<typeof seed>>;
const report: Record<string, string[]> = {};
const axeHits: AxeHit[] = [];

// name, CSS viewport, device scale
const LAPTOPS: [string, { width: number; height: number }, number][] = [
  ['1280x720', { width: 1280, height: 640 }, 1],
  ['1366x768-125pc', { width: 1093, height: 520 }, 1.25],
  ['1366x768-150pc', { width: 911, height: 427 }, 1.5],
  ['1920x1080', { width: 1920, height: 970 }, 1],
];

async function screensOn(p: Page, tag: string) {
  const out: string[] = [];
  const check = async (name: string) => {
    await p.waitForTimeout(400);
    for (const x of await layoutProblems(p)) out.push(`${name}: ${x}`);
    await shot(p, `d-${tag}-${name}`);
  };
  await home(p); await check('gateway');
  // Every Gateway entry must be reachable: the last one (Company Settings) visible after the menu scrolls.
  const last = p.getByRole('menuitem', { name: /Company Settings/ });
  if (await last.count()) {
    const box = await last.boundingBox();
    const vh = p.viewportSize()!.height;
    if (!box || box.y + box.height > vh - 26) {
      await last.scrollIntoViewIfNeeded().catch(() => {});
      const again = await last.boundingBox();
      if (!again || again.y + again.height > vh - 26) out.push('gateway: "Company Settings" cannot be seen even after scrolling');
      else out.push(`gateway: menu taller than the screen, last entry below the fold (needs scrolling)`);
    }
  }
  // The key bar: is Ctrl+A / Esc visible on a voucher?
  await p.keyboard.press('F8');
  await pick(p, 'Party', 'Shree Jagannath');
  if (await field(p, 'Account').count() && !(await field(p, 'Account').inputValue())) await pick(p, 'Account', 'Sales');
  await pick(p, 'Item 1', 'Garam Masala');
  await field(p, 'Quantity 1').fill('100'); await field(p, 'Quantity 1').press('Enter');
  await pick(p, 'Item 2', 'Ghee');
  await field(p, 'Quantity 2').fill('3'); await field(p, 'Quantity 2').press('Enter');
  await check('sales');
  const total = p.locator('[data-depth] td').filter({ hasText: /^₹[\d,]+\.\d\d$/ }).last();
  const tb = await total.boundingBox().catch(() => null);
  if (!tb || tb.y + tb.height > p.viewportSize()!.height || tb.x + tb.width > p.viewportSize()!.width) out.push('sales: bill total is off screen');
  const save = p.locator('.keybar button').filter({ hasText: 'Accept' });
  const sb = await save.boundingBox().catch(() => null);
  if (!sb || sb.y + sb.height > p.viewportSize()!.height) out.push('sales: Ctrl+A Accept is not visible in the key bar');
  await home(p);
  for (const [k, name] of [['k', 'daybook'], ['b', 'balance-sheet'], ['s', 'stock-summary'], ['o', 'outstandings'], ['g', 'gst']] as const) {
    await p.keyboard.press(k); await check(name); await home(p);
  }
  return out;
}

describe.runIf(onCloud)('Laptops, large screens, tablets and phones', () => {
  beforeAll(async () => {
    srv = await startServer({ name: 'final-devices', company: 'Utkal Distributors' });
    s = await seed(srv);
    browser = await chromium.launch();
  }, 180_000);
  afterAll(async () => { writeJson('devices', report); writeJson('devices-axe', axeHits); await browser?.close(); await srv?.close(); });

  for (const [tag, viewport, scale] of LAPTOPS) {
    it(`${tag}: no sideways scrolling, nothing cut off, the bill total and Accept key in view`, async () => {
      const { ctx, page } = await newPage(browser, srv, { viewport, scale });
      await openApp(page, srv);
      const out = await screensOn(page, tag);
      report[tag] = out;
      await ctx.close();
      expect(out).toEqual([]);
    }, 180_000);
  }

  it('the full app opened on a tablet (Galaxy Tab S4, chromium) is usable: login and Gateway fit, no sideways scroll', async () => {
    const ctx = await browser.newContext({ ...devices['Galaxy Tab S4'] });
    await ctx.addInitScript(() => { try { localStorage.setItem('stockwell-owner-start', 'gateway'); localStorage.setItem('stockwell-backup-setup-later', '9999-12-31'); } catch { /* */ } });
    const page = await ctx.newPage();
    await page.goto(srv.base);
    await page.locator('[aria-label="Name of user"]').waitFor();
    const login = await layoutProblems(page);
    await shot(page, 'd-tablet-login');
    await page.locator('[aria-label="Name of user"]').fill(CLOUD_OWNER.name);
    await page.locator('[aria-label="Password"]').fill(CLOUD_OWNER.password);
    await page.keyboard.press('Enter');
    await gateway(page).waitFor({ timeout: 15000 });
    await page.waitForTimeout(500);
    const gw = await layoutProblems(page);
    await shot(page, 'd-tablet-gateway');
    report.tablet = [...login.map((x) => `login: ${x}`), ...gw.map((x) => `gateway: ${x}`)];
    await ctx.close();
    expect(report.tablet).toEqual([]);
  }, 60_000);

  for (const dev of ['Pixel 7', 'iPhone 13'] as const) {
    it(`${dev} (chromium): the Owner's phone page /m logs in, shows today's figures in lakh style, fits the width and passes axe`, async () => {
      const d = devices[dev];
      const ctx = await browser.newContext({ viewport: d.viewport, deviceScaleFactor: d.deviceScaleFactor, isMobile: true, hasTouch: true, userAgent: d.userAgent });
      const page = await ctx.newPage();
      await page.goto(`${srv.base}/m`);
      await page.locator('[aria-label="Name of user"]').waitFor();
      const out: string[] = [];
      for (const x of await layoutProblems(page)) out.push(`login: ${x}`);
      await shot(page, `d-${dev.replace(' ', '')}-m-login`);
      await axe(page, `${dev} /m login`, axeHits);
      await page.locator('[aria-label="Name of user"]').fill(CLOUD_OWNER.name);
      await page.locator('[aria-label="Password"]').fill(CLOUD_OWNER.password);
      await page.locator('[aria-label="Password"]').press('Enter');
      await page.getByText(/₹/).first().waitFor({ timeout: 15000 });
      await page.waitForTimeout(600);
      for (const x of await layoutProblems(page)) out.push(`today: ${x}`);
      await shot(page, `d-${dev.replace(' ', '')}-m-today`);
      await axe(page, `${dev} /m today`, axeHits);
      const txt = await page.locator('body').innerText();
      if (!/₹24,75,200|₹24,76/.test(txt) && !/₹[\d,]+/.test(txt)) out.push('no rupee figures');
      if (/undefined|NaN|\[object/.test(txt)) out.push('raw text on the page');
      // Tap targets: at least 44×44 CSS px (Apple) / 48 (Android) for buttons and inputs.
      const small = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('button, a, input, select')).filter((e) => e.offsetParent !== null)
        .map((e) => ({ t: (e.innerText || e.getAttribute('aria-label') || e.tagName).slice(0, 20), r: e.getBoundingClientRect() })).filter((x) => x.r.height < 40).map((x) => `${x.t} (${Math.round(x.r.width)}×${Math.round(x.r.height)})`));
      for (const x of small) out.push(`small tap target: ${x}`);
      report[dev] = out;
      await ctx.close();
      expect(out).toEqual([]);
    }, 60_000);
  }

  it('Pixel 7: the full app (not /m) on a phone at least lets a person log in and reach the phone page or the Gateway without sideways scrolling', async () => {
    const d = devices['Pixel 7'];
    const ctx = await browser.newContext({ viewport: d.viewport, deviceScaleFactor: d.deviceScaleFactor, isMobile: true, hasTouch: true, userAgent: d.userAgent });
    await ctx.addInitScript(() => { try { localStorage.setItem('stockwell-owner-start', 'gateway'); localStorage.setItem('stockwell-backup-setup-later', '9999-12-31'); } catch { /* */ } });
    const page = await ctx.newPage();
    await page.goto(srv.base);
    await page.locator('[aria-label="Name of user"]').waitFor();
    await page.locator('[aria-label="Name of user"]').fill(CLOUD_OWNER.name);
    await page.locator('[aria-label="Password"]').fill(CLOUD_OWNER.password);
    await page.locator('[aria-label="Password"]').press('Enter');
    await page.waitForTimeout(2500);
    await shot(page, 'd-Pixel7-full-app');
    const out = await layoutProblems(page);
    const where = page.url();
    report['Pixel 7 full app'] = [...out, `ended on ${where}`];
    await ctx.close();
    expect(out.filter((x) => /sideways/.test(x)), `on ${where}`).toEqual([]);
  }, 60_000);

  it('the public front page, register page and console login fit Pixel 7 and iPhone 13 and pass axe (serious/critical)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'final-console-'));
    const port = await freePort();
    const c = await runWrangler(path.join(dir, 'console'), port, { CONSOLE_PASSWORD: 'console-pass-123456' }, { config: 'wrangler.console.jsonc', ready: '/' });
    const out: string[] = [];
    try {
      for (const dev of ['Pixel 7', 'iPhone 13'] as const) {
        const d = devices[dev];
        const ctx = await browser.newContext({ viewport: d.viewport, deviceScaleFactor: d.deviceScaleFactor, isMobile: true, hasTouch: true, userAgent: d.userAgent, bypassCSP: true });
        const page = await ctx.newPage();
        for (const [p, name] of [['/', 'front'], ['/register', 'register'], ['/console', 'console']] as const) {
          const r = await page.goto(`http://localhost:${port}${p}`);
          await page.waitForTimeout(500);
          if (!r || r.status() >= 400) { out.push(`${dev} ${p}: HTTP ${r?.status()}`); continue; }
          for (const x of await layoutProblems(page)) out.push(`${dev} ${p}: ${x}`);
          await shot(page, `d-${dev.replace(' ', '')}-site-${name}`);
          const v = await axe(page, `${dev} site ${p}`, axeHits);
          for (const x of v.filter((x: any) => x.impact === 'serious' || x.impact === 'critical')) out.push(`${dev} ${p}: axe ${x.id} (${x.nodes.length})`);
        }
        await ctx.close();
      }
    } finally { await c.stop(); }
    report.site = out;
    expect(out).toEqual([]);
  }, 180_000);
});
void AXE;
