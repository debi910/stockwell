// The Windows app's first-run page (electron/setup.html): linking this PC to Stockwell Cloud with the Owner's name and
// password (and a two-step code when asked), or with an 8-digit code. The app's functions are stood in for here.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

let browser: Browser;
const page0 = pathToFileURL(path.resolve('electron/setup.html')).toString();

async function open(query = '?cloud=https://stockwell.example.workers.dev', answers: unknown[] = []): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1000, height: 760 } });
  page.setDefaultTimeout(5000);
  page.on('pageerror', (e) => { throw e; });
  await page.addInitScript((a) => {
    const w = window as any;
    w.calls = [];
    w.stockwellSetup = {
      lan: async () => ['192.168.1.10'],
      test: async () => false,
      choose: async (...x: unknown[]) => { w.calls.push(['choose', ...x]); },
      cloud: async (o: unknown) => { w.calls.push(['cloud', o]); return a.shift() ?? { ok: true }; },
    };
  }, answers);
  await page.goto(page0 + query);
  return page;
}

describe('Windows app setup page', () => {
  beforeAll(async () => { browser = await chromium.launch(); });
  afterAll(async () => { await browser?.close(); });

  it('links to Stockwell Cloud with the Owner\'s name and password, asking for the two-step code when needed', async () => {
    const page = await open(undefined, [{ twoStep: true }, { error: 'Wrong user name or password.' }, { ok: true }]);
    await page.getByRole('button', { name: /Use Stockwell Cloud/ }).click();
    expect(await page.getByLabel('Web address').inputValue()).toBe('https://stockwell.example.workers.dev');
    await page.getByLabel("Owner's name").fill('Papa');
    await page.getByLabel('Password').fill('secret');
    await page.keyboard.press('Enter');
    await page.getByLabel('Two-step code').waitFor();
    await page.getByLabel('Two-step code').fill('123456');
    await page.getByRole('button', { name: 'Link this PC' }).click();
    await page.getByText('Wrong user name or password.').waitFor();
    await page.getByRole('button', { name: 'Link this PC' }).click();
    await page.getByText('Linked. Stockwell is starting…').waitFor();
    const calls = await page.evaluate(() => (window as any).calls);
    expect(calls[0]).toEqual(['cloud', { url: 'https://stockwell.example.workers.dev', name: 'Papa', password: 'secret' }]);
    expect(calls[2]).toEqual(['cloud', { url: 'https://stockwell.example.workers.dev', name: 'Papa', password: 'secret', twoStep: '123456' }]);
    await page.close();
  });

  it('links with an 8-digit code instead', async () => {
    const page = await open();
    await page.getByRole('button', { name: /Use Stockwell Cloud/ }).click();
    await page.getByRole('button', { name: 'I have an 8-digit code instead' }).click();
    await page.getByLabel('Link code').fill('1234 5678');
    await page.keyboard.press('Enter');
    await page.getByText('Linked. Stockwell is starting…').waitFor();
    expect((await page.evaluate(() => (window as any).calls))[0]).toEqual(['cloud', { url: 'https://stockwell.example.workers.dev', code: '1234 5678' }]);
    await page.close();
  });

  it('still offers the main PC and the second PC, and shows the current choice when opened again', async () => {
    const page = await open('?current=cloud&cloud=https://x.workers.dev');
    await page.getByRole('heading', { name: 'Change how this PC works' }).waitFor();
    expect(await page.getByRole('button', { name: /Use Stockwell Cloud.*\(now\)/ }).count()).toBe(1);
    await page.getByRole('button', { name: 'Keep as it is' }).click();
    await page.getByRole('button', { name: /This is the main PC/ }).click();
    expect(await page.evaluate(() => (window as any).calls)).toEqual([['choose', 'cloud', undefined], ['choose', 'main']]);
    await page.close();
  });
});
