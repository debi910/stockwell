// Stockwell Lite in a real browser: the Windows app's setup page without Stockwell Cloud, and the books' screens on
// the main PC with the Lite label, the basic Ask Stockwell (no AI, no internet) and no cloud parts in Settings and Backup.
// Needs the built screens: `npm run build:ui` (npm run test:e2e does it).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import os from 'node:os';
import { onCloud, startServer, type TestServer } from './server';
import { buildApp } from '../../src/server/app';
import { todayISO } from '../../src/core/dates';

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch(); });
afterAll(async () => { await browser?.close(); });

describe('Stockwell Lite setup page', () => {
  it('offers only the main PC and the second PC, never Stockwell Cloud', async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 760 } });
    page.setDefaultTimeout(5000);
    page.on('pageerror', (e) => { throw e; });
    await page.addInitScript(() => {
      const w = window as any;
      w.calls = [];
      w.stockwellSetup = {
        lan: async () => ['192.168.1.10'],
        test: async (a: string) => a === '192.168.1.10',
        choose: async (...x: unknown[]) => { w.calls.push(['choose', ...x]); },
        cloud: async () => { throw new Error('not in Lite'); },
      };
    });
    await page.goto(`${pathToFileURL(path.resolve('electron/setup.html'))}?lite=1&cloud=https://x.workers.dev`);
    await page.getByRole('heading', { name: 'Set up Stockwell Lite on this PC' }).waitFor();
    await page.getByText(/Stockwell Lite works on two PCs/).waitFor();
    expect(await page.getByRole('button', { name: /Use Stockwell Cloud/ }).count()).toBe(0);
    expect(await page.getByText(/Stockwell Cloud/).filter({ visible: true }).count()).toBe(0);
    await page.getByRole('button', { name: /Connect to the main PC/ }).click();
    await page.getByPlaceholder('e.g. 192.168.1.10').fill('192.168.1.10');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => (window as any).calls.length === 1);
    expect(await page.evaluate(() => (window as any).calls)).toEqual([['choose', 'client', '192.168.1.10']]);
    await page.close();
  });
});

describe.skipIf(onCloud)('Stockwell Lite on the main PC', () => {
  let srv: TestServer;
  let page: Page;
  const field = (name: string) => page.locator(`[aria-label="${name}"]`).filter({ visible: true }).first();
  const gateway = () => page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
  const goTo = async (what: string) => { await page.keyboard.press('Alt+g'); await field('Go To').fill(what); await page.keyboard.press('Enter'); };

  beforeAll(async () => {
    srv = await startServer({ name: 'lite', company: 'Utkal Traders', edition: 'lite', backups: true });
    const groups = await srv.call('/api/groups');
    const units = await srv.call('/api/units');
    const party = await srv.call('/api/ledgers', { name: 'Maa Tarini Stores', group_id: groups.find((g: any) => g.name === 'Sundry Debtors').id });
    const item = await srv.call('/api/items', { name: 'Sunrise Garam Masala 100g', unit_id: units.find((u: any) => u.symbol === 'Pcs').id, hsn: '0910', gst_rate: 5, sale_rate: 6800, opening_qty: 50, opening_value: 300000 });
    const sale = await srv.call('/api/vouchers', { type: 'sales', date: todayISO(), partyId: party.id, lines: [{ itemId: item.id, qty: 10, rate: 6800 }] });
    expect(sale.error).toBeUndefined();
    page = await srv.newPage(browser);
    page.setDefaultTimeout(5000);
    page.on('pageerror', (e) => { throw e; });
    await page.goto(srv.base);
    await gateway();
  }, 30_000);
  afterAll(async () => { await srv?.close(); });

  it('shows it is Lite', async () => {
    await page.locator('.topbar .brand .edition').getByText('Lite').waitFor();
  });

  it('answers with the basic Ask Stockwell, from the books, without AI', async () => {
    await page.keyboard.press('Control+k');
    const panel = page.getByRole('dialog', { name: 'Ask Stockwell' });
    await panel.waitFor();
    await panel.getByText('Basic helper: works on this PC, no internet needed').waitFor();
    await panel.getByLabel('Your question').fill('How much does Maa Tarini owe?');
    await page.keyboard.press('Enter');
    await panel.getByText(/^Maa Tarini Stores owes you ₹714\./).waitFor();
    await panel.getByLabel('Your question').fill('masala stock');
    await page.keyboard.press('Enter');
    await panel.getByText('Sunrise Garam Masala 100g: 40 Pcs in stock today.').waitFor();
    await panel.getByLabel('Your question').fill('how do I connect the second pc');
    await page.keyboard.press('Enter');
    await panel.getByText(/^Connect the second PC:/).waitFor();
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'detached' });
    await gateway();
  });

  it('has no cloud parts in Company settings and Backup', async () => {
    await goTo('backup');
    await page.locator('.titlebar').getByText('Backup').first().waitFor();
    await page.getByRole('button', { name: /Back up now/ }).first().waitFor();
    for (const t of [/Copy from Stockwell Cloud/, /Stockwell Cloud/, /Cloud folder/, /Google Drive/]) expect(await page.getByText(t).filter({ visible: true }).count(), String(t)).toBe(0);
    await page.keyboard.press('Escape');
    await gateway();
    await goTo('company settings');
    await field('Backup folder').waitFor();
    expect(await page.getByText('Cloud backup folder').count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Find Google Drive' }).count()).toBe(0);
    await page.getByText(/The books are kept on the main PC only/).waitFor();
    await page.keyboard.press('Escape');
  });
});

/** This machine's own address on the network: requests to it do not come from 127.0.0.1, so it counts as another PC. */
const lanIp = Object.values(os.networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address;

describe.skipIf(onCloud || !lanIp)('Stockwell Lite and a third PC', () => {
  it('tells the third PC plainly why it cannot open the books', async () => {
    const { app } = await buildApp({ dbPath: ':memory:', uiDir: path.resolve('dist/ui'), edition: 'lite' });
    const url = await app.listen({ port: 0, host: '0.0.0.0' });
    try {
      // The second PC is working…
      expect((await app.inject({ url: '/api/session', remoteAddress: '10.9.9.9' })).statusCode).toBe(200);
      // …so this one, a third, is told so.
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await page.goto(`http://${lanIp}:${new URL(url).port}/`);
      await page.getByText(/Stockwell Lite works on 2 PCs: the main PC and one more\. Another PC \(10\.9\.9\.9\) is using it now/).waitFor({ timeout: 5000 });
      expect(await page.getByText(/Cannot reach the Stockwell server/).count()).toBe(0);
      await page.close();
    } finally { await app.close(); }
  });
});
