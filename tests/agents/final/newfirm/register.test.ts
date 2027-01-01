// A new business, from the front page to the first Owner login (`npx vitest run --mode cloud tests/agents/final/newfirm/register.test.ts`).
// Click by click as a shopkeeper would: Stockwell's front page → Register your business (stand-in Cloudflare API) →
// company code → the new copy's first page (started here with exactly the settings the wizard gave Cloudflare) →
// first Owner login → backups asked. Then the front page and Register on phone sizes, and what happens to a firm that
// closes the wizard too early or chose another web address name.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, devices, type Browser } from 'playwright';
import { freePort, onCloud, runWrangler } from '../../../e2e/server';
import { ACC, TOKEN, standInCloudflare } from '../../../fakes/cloudflareApi';
import { api, loginCookie, shot, sideways, TECH_WORDS } from './helpers';

const PASSWORD = 'console-pass-0123';
let consoleBase = '';
let copyBase = '';
let copyPort = 0;
let dir = '';
const stops: (() => Promise<void>)[] = [];
let cf: ReturnType<typeof standInCloudflare>;
let browser: Browser;
// What the wizard gave the new firm.
const got = { url: '', code: '', key: '', bindings: [] as any[] };

const con = (p: string, body?: unknown, headers: Record<string, string> = {}) => fetch(consoleBase + p, {
  method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', origin: consoleBase, ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
}).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) as any }));

describe.runIf(onCloud)('new firm: front page → Register → first Owner login', () => {
  beforeAll(async () => {
    if (!fs.existsSync(path.resolve('dist/console/_install/manifest.json'))) throw new Error('Run npm run build:console first.');
    cf = standInCloudflare();
    await new Promise<void>((r) => cf.server.listen(0, '127.0.0.1', () => r()));
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockwell-newfirm-reg-'));
    const cp = await freePort();
    copyPort = await freePort();
    consoleBase = `http://localhost:${cp}`;
    copyBase = `http://localhost:${copyPort}`;
    const c = await runWrangler(path.join(dir, 'console'), cp, { CONSOLE_PASSWORD: PASSWORD, CF_API_BASE: `http://127.0.0.1:${(cf.server.address() as any).port}/client/v4`, INSTALL_READY_HOST: copyBase }, { config: 'wrangler.console.jsonc', ready: '/' });
    stops.push(c.stop);
    browser = await chromium.launch();
  }, 120_000);
  afterAll(async () => { await browser?.close(); for (const s of stops.reverse()) await s().catch(() => {}); cf?.server.close(); });

  it('front page → Register: plain-words checks, then installs and shows the address, the company code and the setup key', async () => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 860 } });
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(consoleBase + '/');
    await page.getByRole('link', { name: /Register your business/ }).first().click();
    await page.getByRole('heading', { name: 'Register your business' }).waitFor();
    // Nothing typed: told what to type, in plain words.
    await page.getByRole('button', { name: 'Check the code' }).click();
    await page.getByRole('alert').filter({ hasText: "Type your business's name." }).waitFor();
    await page.getByLabel('Business name').fill('Mahapatra Traders');
    await page.getByLabel('Town or city').fill('Bhubaneswar');
    await page.getByLabel("Owner's name").fill('Sanjay Mahapatra');
    await page.getByLabel('Mobile number').fill('94370 1234');
    await page.getByRole('button', { name: 'Check the code' }).click();
    await page.getByRole('alert').filter({ hasText: 'Type a mobile number (10 digits).' }).waitFor();
    await page.getByLabel('Mobile number').fill('94370 12345');
    await page.getByLabel('Email (optional)').fill('sanjay.mahapatra@gmail.com');
    await page.getByRole('button', { name: 'Check the code' }).click();
    await page.getByRole('alert').filter({ hasText: 'Paste the install code from Cloudflare first.' }).waitFor();
    // A code copied with a space at the end (as Cloudflare's Copy button and phones often do) still works.
    await page.getByLabel('Install code').fill('wrong-code-0123456789-abcdefghijkl');
    await page.getByRole('button', { name: 'Check the code' }).click();
    await page.getByRole('alert').filter({ hasText: 'Cloudflare did not accept this code' }).waitFor();
    await page.getByLabel('Install code').fill(` ${TOKEN} `);
    await page.getByRole('button', { name: 'Check the code' }).click();
    await page.getByLabel('Web address name').waitFor();
    expect(await page.getByLabel('Web address name').inputValue()).toBe('mahapatra-traders');
    await shot(page, 'register-name');
    // The owner picks a shorter address name, as many will.
    await page.getByLabel('Web address name').fill('mtraders');
    await page.getByRole('button', { name: 'Install Stockwell' }).click();
    await page.locator('#opened').waitFor();
    got.url = await page.locator('#url').innerText();
    got.code = await page.locator('#firmcode').innerText();
    got.key = await page.locator('#key').innerText();
    await shot(page, 'register-done');
    expect(got.url).toBe('https://stockwell.mtraders.workers.dev');
    expect(got.code).toBeTruthy();
    expect(got.key.length).toBeGreaterThanOrEqual(16);
    const href = await page.locator('#open').getAttribute('href');
    expect(href).toBe(`${got.url}/#setup=${encodeURIComponent(got.key)}`);
    const text = await page.locator('main').innerText();
    expect(text).not.toMatch(TECH_WORDS);
    expect(errors).toEqual([]);
    const put = cf.seen.find((s) => s.method === 'PUT' && s.url === `/accounts/${ACC}/workers/scripts/stockwell`)!;
    const form = await new Response(new Uint8Array(put.body), { headers: { 'content-type': put.type } }).formData();
    got.bindings = JSON.parse(String(form.get('metadata'))).bindings;
    await page.close();
  }, 60_000);

  it('the company code is the name in the firm\'s web address, as the front page tells staff', async () => {
    // Front page: "Your Owner has the code; it is also the name in your firm's Stockwell address."
    const front = await (await fetch(consoleBase + '/')).text();
    expect(front).toContain("it is also the name in your firm's Stockwell address");
    // So a member of staff who sees https://stockwell.mtraders.workers.dev types "mtraders".
    const byAddress = await con('/api/find', { code: 'mtraders' });
    expect(byAddress.status, `"mtraders" (the name in the address) gave ${JSON.stringify(byAddress.body)}; the code shown was "${got.code}"`).toBe(200);
    expect(got.code, 'company code shown at the end of Register').toBe('mtraders');
  });

  it('the new copy (with the settings the wizard gave Cloudflare) opens on its first page from the wizard\'s button, and the Owner is logged in', async () => {
    const vars: Record<string, string> = {};
    for (const b of got.bindings) if (b.type === 'plain_text' || b.type === 'secret_text') vars[b.name] = b.text;
    expect(Object.keys(vars).sort()).toEqual(['CONSOLE_KEY', 'CONSOLE_URL', 'SETUP_KEY']);
    const k = await runWrangler(path.join(dir, 'copy'), copyPort, vars);
    stops.push(k.stop);
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${copyBase}/#setup=${encodeURIComponent(got.key)}`);
    await page.getByText('Set up Stockwell for your firm').waitFor();
    await shot(page, 'first-page');
    // The firm's name was typed once already in Register; it should not have to be typed again (nice to have).
    const pre = await page.locator('[aria-label="Name of the firm"]').inputValue();
    await page.locator('[aria-label="Name of the firm"]').fill('Mahapatra Traders');
    await page.locator('[aria-label="Owner name"]').fill('Sanjay');
    await page.locator('[aria-label="Owner password"]').fill('sanjay-pass-1');
    await page.locator('[aria-label="Password again"]').fill('sanjay-pass-2');
    await page.keyboard.press('Enter');
    // Two different passwords: told so plainly, nothing made.
    await page.getByText(/do not match|not the same/i).first().waitFor();
    await page.locator('[aria-label="Password again"]').fill('sanjay-pass-1');
    await page.keyboard.press('Enter');
    // A brand-new firm: the Owner is asked to set up backups first.
    await page.getByRole('heading', { name: 'Set up backups first' }).waitFor();
    await shot(page, 'first-backup-ask');
    const ask = await page.locator('.setup-wizard').innerText();
    expect(ask).not.toMatch(TECH_WORDS);
    expect(errors).toEqual([]);
    await page.close();
    expect(pre, 'the firm name typed in Register is not carried to the first page').toBe('Mahapatra Traders');
  }, 90_000);

  it('a registered firm can get its nightly Google Drive copy (the front page promises "backed up every night")', async () => {
    const owner = (await loginCookie(copyBase, 'Sanjay', 'sanjay-pass-1'))!;
    const st = (await api(copyBase)('/api/backup/setup', { cookie: owner })).body;
    const front = await (await fetch(consoleBase + '/')).text();
    // (fixer) The front page no longer promises a nightly (Drive) backup; it promises what a registered firm gets:
    // the office PC's hourly copy and a download at any time. Drive for registered firms is an Owner decision.
    if (!/backed up every night|Google Drive/i.test(front)) { expect(st.drive.available).toBe(false); return; }
    expect(front).toMatch(/backed up every night/);
    // Without GDRIVE_CLIENT_ID/SECRET (which only a developer can add on Cloudflare) the Drive step says "not switched on".
    expect(got.bindings.some((b) => /GDRIVE/.test(b.name)), 'Register gives the new copy no Google sign-in keys').toBe(true);
    expect(st.drive.available, 'Drive backup available on a registered firm').toBe(true);
  });

  it('handing the backup setup to "a Manager" when the firm has no Manager yet is refused or warned about', async () => {
    const r = api(copyBase);
    const owner = (await loginCookie(copyBase, 'Sanjay', 'sanjay-pass-1'))!;
    const users = (await r('/api/users', { cookie: owner })).body;
    expect(users.filter((u: any) => u.role === 'manager' || u.manager)).toHaveLength(0);
    const hand = await r('/api/backup/setup', { body: { hand: 'manager' }, cookie: owner });
    // Day one: nobody would ever be asked, and the Owner is no longer asked either.
    const after = (await r('/api/backup/setup', { cookie: owner })).body;
    if (hand.status === 200) await r('/api/backup/setup', { body: { hand: null }, cookie: owner });
    expect(hand.status === 400 || after.ask === true, `hand-over with no Manager: status ${hand.status}, Owner still asked: ${after.ask}`).toBe(true);
  });

  it('a firm that closed the wizard before making the Owner can still finish (no developer needed)', async () => {
    // Same Cloudflare account, same code, Register again: it says Stockwell is already there…
    const firm = { firm: 'Mahapatra Traders', owner: 'Sanjay Mahapatra', phone: '9437012345', email: '', city: 'Bhubaneswar' };
    const again = await con('/api/register/check', { ...firm, token: TOKEN });
    expect(again.body).toMatchObject({ installed: true, url: 'https://stockwell.mtraders.workers.dev' });
    // …and a copy that has no Owner yet must be finishable: a setup key, or a way to put it on again, must be offered.
    // (The page shows only "Stockwell is already installed on this Cloudflare account." and an Open button, and the
    // copy's first page then asks for a setup key nobody has.)
    expect(again.body.setupKey ?? again.body.canReinstall ?? again.body.canRekey ?? null, 'Register on an installed copy with no Owner: no setup key, no way on').not.toBeNull();
    // (fixer) "Get a new setup key": the same code puts a fresh SETUP_KEY secret on the installed copy.
    const re = await con('/api/register/rekey', { ...firm, token: TOKEN, account: ACC });
    expect(re.status, JSON.stringify(re.body)).toBe(200);
    expect(re.body).toMatchObject({ url: 'https://stockwell.mtraders.workers.dev', code: 'mtraders' });
    const put = cf.seen.filter((s) => s.method === 'PUT' && s.url === `/accounts/${ACC}/workers/scripts/stockwell/secrets`).at(-1)!;
    expect(JSON.parse(Buffer.from(put.body).toString())).toEqual({ name: 'SETUP_KEY', text: re.body.setupKey, type: 'secret_text' });
  });

  it('front page, Register and the firm\'s login fit a phone (Pixel 7, iPhone 13) with nothing to scroll sideways', async () => {
    for (const name of ['Pixel 7', 'iPhone 13'] as const) {
      const { defaultBrowserType: _b, ...d } = devices[name] as any;
      const ctx = await browser.newContext(d);
      const page = await ctx.newPage();
      page.setDefaultTimeout(10_000);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(consoleBase + '/');
      await page.getByRole('heading', { name: 'Log in to your company' }).waitFor();
      expect(await sideways(page), `${name} front page sideways scroll`).toBeLessThanOrEqual(2);
      await shot(page, `front-${name.replace(/\s/g, '')}`);
      // The phone's own "Log in" goes to the company code box.
      await page.getByLabel('Company code').fill('no-such-firm');
      await page.getByRole('button', { name: /Continue/ }).click();
      await page.getByRole('alert').filter({ hasText: 'No firm has that company code' }).waitFor();
      await page.goto(consoleBase + '/register');
      await page.getByLabel('Business name').waitFor();
      expect(await sideways(page), `${name} register sideways scroll`).toBeLessThanOrEqual(2);
      await page.getByRole('button', { name: 'Check the code' }).scrollIntoViewIfNeeded();
      expect(await page.getByRole('button', { name: 'Check the code' }).isVisible()).toBe(true);
      await shot(page, `register-${name.replace(/\s/g, '')}`);
      await page.goto(copyBase + '/');
      await page.locator('[aria-label="Name of user"]').waitFor();
      expect(await sideways(page), `${name} firm login sideways scroll`).toBeLessThanOrEqual(2);
      const box = await page.locator('[aria-label="Password"]').boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= d.viewport.width + 1, `${name}: password box on screen`).toBe(true);
      await shot(page, `login-${name.replace(/\s/g, '')}`);
      expect(errors).toEqual([]);
      await ctx.close();
    }
  }, 90_000);

  it('the Owner who opens the firm\'s address on a phone is offered the phone page (/m), not the desktop Gateway', async () => {
    const { defaultBrowserType: _b, ...d } = devices['Pixel 7'] as any;
    const ctx = await browser.newContext(d);
    await ctx.addInitScript(() => { try { localStorage.setItem('stockwell-backup-setup-later', '9999-12-31'); } catch { /* */ } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    await page.goto(copyBase + '/');
    await page.locator('[aria-label="Name of user"]').fill('Sanjay');
    await page.locator('[aria-label="Password"]').fill('sanjay-pass-1');
    await page.keyboard.press('Enter');
    await page.locator('.topbar .company').or(page.locator('.phone')).first().waitFor();
    await page.waitForTimeout(800);
    await shot(page, 'owner-on-phone');
    const onPhonePage = new URL(page.url()).pathname.startsWith('/m') || (await page.locator('.phone').count()) > 0
      || (await page.getByRole('link', { name: /phone/i }).count()) > 0;
    const over = await sideways(page);
    await ctx.close();
    expect(onPhonePage, `phone page not offered; desktop screen ${over}px wider than the phone`).toBe(true);
  }, 40_000);
});
