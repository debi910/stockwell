// The Windows app linked to Stockwell Cloud, working without internet (`npm run test:cloud`): linked from the app
// with the Owner's login, a copy of the books kept on the PC, bills and a new party made offline in the same number
// series as the cloud, sent up as the person who made them when the internet is back (a number used online meanwhile
// moves the bill to the next free number), and the copy refreshed so both books agree.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from './server';
import { buildApp } from '../../src/server/app';
import { chromium } from 'playwright';
import { financialYear, todayISO } from '../../src/core/dates';

let srv: TestServer;
let pc: Awaited<ReturnType<typeof buildApp>>;
const C = '100000';
const today = todayISO();
const fy = financialYear(today).label;

/** A request to the Windows app's own server (the books on the PC). */
async function local(method: string, url: string, token?: string, payload?: unknown) {
  const r = await pc.app.inject({ method, url, payload, headers: { 'x-stockwell-company': C, ...(token ? { 'x-stockwell-token': token } : {}) } });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
}

describe.runIf(onCloud)('Windows app without internet', () => {
  let ids: { ramesh: number; ghee: number; sales: number; bank: number };
  let ravi = '';
  beforeAll(async () => {
    srv = await startServer({ name: 'cloud-offline', company: 'Samal Distributors' });
    const groups = await srv.call('/api/groups', undefined, 'GET');
    const g = (n: string) => groups.find((x: any) => x.name === n).id;
    const units = await srv.call('/api/units', undefined, 'GET');
    const ramesh = await srv.call('/api/ledgers', { name: 'Ramesh Stores', group_id: g('Sundry Debtors') });
    const supplier = await srv.call('/api/ledgers', { name: 'Parag Milk Foods Ltd', group_id: g('Sundry Creditors') });
    const bank = await srv.call('/api/ledgers', { name: 'SBI Current A/c', group_id: g('Bank Accounts') });
    const ghee = await srv.call('/api/items', { name: 'Patanjali Cow Ghee 1L', unit_id: units.find((u: any) => u.symbol === 'Pcs').id, hsn: '0405', gst_rate: 12, sale_rate: 60000 });
    await srv.call('/api/vouchers', { type: 'purchase', date: today, partyId: supplier.id, lines: [{ itemId: ghee.id, qty: 20, rate: 55000 }] });
    const s1 = await srv.call('/api/vouchers', { type: 'sales', date: today, partyId: ramesh.id, lines: [{ itemId: ghee.id, qty: 1, rate: 60000 }] });
    expect(s1.number).toBe(`S/${fy}/1`);
    await srv.call('/api/users', { name: 'Ravi', role: 'operator', password: 'ravi-pass-1' });
    ids = { ramesh: ramesh.id, ghee: ghee.id, sales: s1.id, bank: bank.id };
    pc = await buildApp({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sw-offline-')), offline: true, uiDir: path.resolve('dist/ui') });
  }, 120_000);
  afterAll(async () => { await pc?.app.close(); await srv?.close(); });

  it('links from the Windows app with the Owner\'s name and password, and keeps a working copy of the books', async () => {
    // A Billing operator cannot link a PC.
    await expect(pc.cloudCopy!.linkWithLogin({ url: srv.base, name: 'Ravi', password: 'ravi-pass-1' })).rejects.toThrow(/Ravi cannot link an office PC/);
    await expect(pc.cloudCopy!.linkWithLogin({ url: srv.base, name: CLOUD_OWNER.name, password: 'wrong-pass' })).rejects.toThrow(/Wrong user name or password/);
    // An address copied from the browser with a page after it still reaches Stockwell Cloud.
    await expect(pc.cloudCopy!.linkWithLogin({ url: srv.base + '/#/gateway', name: CLOUD_OWNER.name, password: 'wrong-pass' })).rejects.toThrow(/Wrong user name or password/);
    const v = await pc.cloudCopy!.linkWithLogin({ url: srv.base, name: CLOUD_OWNER.name, password: CLOUD_OWNER.password, label: 'Office PC' });
    expect(v).toMatchObject({ hasKey: true, last: { ok: true } });
    expect((await srv.call('/api/cloud-copy-keys', undefined, 'GET'))[0]).toMatchObject({ label: 'Office PC', made_by: CLOUD_OWNER.name });
    // The same books, logins and passwords here.
    const login = await local('POST', '/api/login', undefined, { name: 'Ravi', password: 'ravi-pass-1' });
    expect(login.status).toBe(200);
    ravi = login.body.token;
    expect((await local('GET', `/api/vouchers/${ids.sales}`, ravi)).body.number).toBe(`S/${fy}/1`);
    expect(pc.store.list().map((c) => c.name)).toEqual(['Samal Distributors']);
  });

  let first = 0, second = 0, refused = 0;
  it('makes bills, a receipt and a new party offline, carrying on the cloud\'s number series', async () => {
    const s = await local('POST', '/api/vouchers', ravi, { type: 'sales', date: today, partyId: ids.ramesh, lines: [{ itemId: ids.ghee, qty: 2, rate: 60000 }] });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(s.body.number).toBe(`S/${fy}/2`);
    first = s.body.id;
    // Corrected before it went up: the correction is what goes.
    const fix = await local('PUT', `/api/vouchers/${first}`, ravi, { type: 'sales', date: today, partyId: ids.ramesh, lines: [{ itemId: ids.ghee, qty: 3, rate: 60000 }] });
    expect(fix.status, JSON.stringify(fix.body)).toBe(200);
    const groups = (await local('GET', '/api/groups', ravi)).body;
    const mart = await local('POST', '/api/ledgers', ravi, { name: 'Offline Mart', group_id: groups.find((x: any) => x.name === 'Sundry Debtors').id });
    expect(mart.status).toBe(200);
    const s2 = await local('POST', '/api/vouchers', ravi, { type: 'sales', date: today, partyId: mart.body.id, lines: [{ itemId: ids.ghee, qty: 1, rate: 60000 }] });
    expect(s2.body.number).toBe(`S/${fy}/3`);
    second = s2.body.id;
    // Paid against the bill just made here, by its number as printed.
    const rc = await local('POST', '/api/vouchers', ravi, { type: 'receipt', date: today, accountId: ids.bank, entries: [{ ledgerId: mart.body.id, amount: 30000, bills: [{ ref: `S/${fy}/3`, amount: 30000, kind: 'agst' }] }] });
    expect(rc.status, JSON.stringify(rc.body)).toBe(200);
    expect(rc.body.number).toBe(`R/${fy}/1`);
    // A bill that the cloud will refuse: online, the rest of the stock is sold meanwhile.
    const big = await local('POST', '/api/vouchers', ravi, { type: 'sales', date: today, partyId: ids.ramesh, lines: [{ itemId: ids.ghee, qty: 12, rate: 60000 }] });
    expect(big.status, JSON.stringify(big.body)).toBe(200);
    refused = big.body.id;
    // Changing older entries and settings waits for the internet.
    expect((await local('POST', `/api/vouchers/${ids.sales}/cancel`, ravi)).body.error).toMatch(/already in Stockwell Cloud|without internet/);
    expect((await local('PUT', `/api/ledgers/${ids.ramesh}`, ravi, { phone: '1' })).body.code).toBe('offline');
    expect((await local('GET', '/api/offline/status', ravi)).body.waiting).toBe(5);
  });

  it('on the screens: says the PC is working without internet, lists what waits, and offers the cloud when it is back', async () => {
    const pcBase = await pc.app.listen({ port: 0, host: '127.0.0.1' });
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
      page.setDefaultTimeout(8000);
      page.on('pageerror', (e) => { throw e; });
      // What the Windows app's window gives the screens in this mode.
      await page.addInitScript(() => {
        (window as any).stockwell = { connection: async () => ({ mode: 'cloud', address: 'https://cloud', lanAddresses: [] }), backToCloud: async () => { (window as any).backed = true; } };
      });
      await page.goto(pcBase);
      await page.getByLabel('Name of user').fill('Ravi');
      await page.getByLabel('Password').fill('ravi-pass-1');
      await page.keyboard.press('Enter');
      const pill = page.getByRole('button', { name: /No internet: working on this PC/ });
      await pill.waitFor();
      expect(await pill.innerText()).toMatch(/5 to send/);
      await pill.click();
      const box = page.getByRole('dialog', { name: 'Working without internet' });
      await box.getByText(`S/${fy}/2`).waitFor();
      await box.getByText('Offline Mart').first().waitFor();
      await page.waitForTimeout(400);
      await page.screenshot({ path: '/mnt/project-files/screens-dec5/offline-pc.png' }).catch(() => {});
      await page.keyboard.press('Escape');
      // The internet comes back: the note says so and offers the cloud.
      pc.sync!.online = true;
      await page.getByRole('button', { name: /Internet is back/ }).waitFor({ timeout: 15_000 });
      await page.getByRole('button', { name: /Internet is back/ }).click();
      await page.getByRole('button', { name: 'Continue on Stockwell Cloud' }).click();
      await page.waitForFunction(() => (window as any).backed === true);
      pc.sync!.online = false;
    } finally { await browser.close(); }
  }, 60_000);

  it('sends everything up when the internet is back, as the person who made it, and refreshes the copy', async () => {
    // Meanwhile, online (say, from a phone): a regular bill, which takes S/2, the number already printed on the PC.
    const online = await srv.call('/api/vouchers', { type: 'sales', date: today, partyId: ids.ramesh, lines: [{ itemId: ids.ghee, qty: 6, rate: 60000 }] });
    expect(online.number).toBe(`S/${fy}/2`);
    // The first send is cut off after the cloud saved it: sent again, it is not saved twice.
    const real = globalThis.fetch;
    let cut = false;
    globalThis.fetch = (async (u: any, init?: any) => {
      const r = await real(u, init);
      if (!cut && String(u).endsWith('/offline')) { cut = true; throw new Error('connection reset'); }
      return r;
    }) as typeof fetch;
    try {
      pc.sync!.online = true;
      expect(await pc.sync!.push()).toEqual({ sent: 0, failed: 0 });
    } finally { globalThis.fetch = real; }
    await pc.sync!.sync();
    // The books here were swapped for the cloud's fresh copy, so Ravi logs in again (same password).
    ravi = (await local('POST', '/api/login', undefined, { name: 'Ravi', password: 'ravi-pass-1' })).body.token;
    const st = (await local('GET', '/api/offline/status', ravi)).body;
    expect(st.waiting).toBe(0);
    const by = (n: string) => st.recent.find((r: any) => r.number === n);
    // S/2 and S/3 were used online meanwhile, so the bills printed with them moved up one: the PC asks for reprints.
    expect(by(`S/${fy}/2`)).toMatchObject({ state: 'sent', user: 'Ravi', cloudNumber: `S/${fy}/3` });
    expect(by(`S/${fy}/3`)).toMatchObject({ state: 'sent', cloudNumber: `S/${fy}/4` });
    expect(by(`R/${fy}/1`)).toMatchObject({ state: 'sent', cloudNumber: `R/${fy}/1` });
    const kept = by(`S/${fy}/4`);
    expect(kept).toMatchObject({ state: 'kept' });
    expect(kept.error).toMatch(/stock/i);

    // In the cloud: each once, in one series with no clash or gap, the new party, and the corrected quantity.
    const book = await srv.call(`/api/reports/day-book?from=${today}&asOf=${today}`, undefined, 'GET');
    const nums = book.map((v: any) => v.number).sort();
    for (const n of [`S/${fy}/1`, `S/${fy}/2`, `S/${fy}/3`, `S/${fy}/4`, `R/${fy}/1`]) expect(nums.filter((x: string) => x === n), n).toHaveLength(1);
    expect(book.find((v: any) => v.number === `S/${fy}/2`).total).toBe(403200);
    expect(book.find((v: any) => v.number === `S/${fy}/3`).total).toBe(201600);
    expect(book.find((v: any) => v.number === `S/${fy}/4`).particulars).toBe('Offline Mart');
    // The receipt made against S/3 as printed follows that bill to its number in the cloud, S/4.
    const rcpt = await srv.call(`/api/vouchers/${book.find((v: any) => v.number === `R/${fy}/1`).id}`, undefined, 'GET');
    expect(rcpt.bills).toEqual(expect.arrayContaining([expect.objectContaining({ ref: `S/${fy}/4`, kind: 'agst' })]));
    const opt = book.find((v: any) => v.optional && /office PC without internet by Ravi, numbered S\//.test(v.narration));
    expect(opt).toBeTruthy();
    // The regular series has no gap: the next online bill is S/…/5.
    const next = await srv.call('/api/vouchers', { type: 'sales', date: today, partyId: ids.ramesh, lines: [{ itemId: ids.ghee, qty: 1, rate: 60000 }] });
    expect(next.number).toBe(`S/${fy}/5`);
    // Saved as Ravi, so the edit log says who made it, and that the bill moved from S/2 to S/3.
    const audit = JSON.stringify(await srv.call('/api/audit', undefined, 'GET'));
    expect(audit).toContain('Ravi');
    expect(audit).toContain('offline-renumbered');

    // The copy on the PC is the cloud's books again (the bill made online is there now). A copy reads the whole company
    // in the cloud, so with nothing waiting it is fetched at most hourly: within the hour, nothing is fetched.
    await pc.sync!.sync();
    const soon = (await local('POST', '/api/login', undefined, { name: 'Ravi', password: 'ravi-pass-1' })).body.token;
    const stale = (await local('GET', `/api/reports/day-book?from=${today}&asOf=${today}`, soon)).body;
    expect(stale.map((v: any) => v.number)).not.toContain(next.number);
    expect(pc.cloudCopy!.state().last?.companies.every((c) => c.unchanged)).toBe(true);
    // Asked for on screen (Back up now), or an hour later: fetched.
    await pc.cloudCopy!.run(true);
    const again = await local('POST', '/api/login', undefined, { name: 'Ravi', password: 'ravi-pass-1' });
    const pcBook = (await local('GET', `/api/reports/day-book?from=${today}&asOf=${today}`, again.body.token)).body;
    expect(pcBook.map((v: any) => v.number).sort()).toEqual(book.map((v: any) => v.number).concat(next.number).sort());
    void first; void second; void refused;
  });

  it('with nobody billing online meanwhile, the number printed offline is the bill\'s number in the cloud', async () => {
    // A bill made online after the copy here was taken: the PC hears the cloud's next numbers every minute.
    const online = await srv.call('/api/vouchers', { type: 'sales', date: today, partyId: ids.ramesh, lines: [{ itemId: ids.ghee, qty: 1, rate: 60000 }] });
    expect(online.number).toBe(`S/${fy}/6`);
    expect(await pc.sync!.refreshNumbers()).toBe(true);
    pc.sync!.online = false;
    const token = (await local('POST', '/api/login', undefined, { name: 'Ravi', password: 'ravi-pass-1' })).body.token;
    const s = await local('POST', '/api/vouchers', token, { type: 'sales', date: today, partyId: ids.ramesh, lines: [{ itemId: ids.ghee, qty: 1, rate: 60000 }] });
    expect(s.body.number).toBe(`S/${fy}/7`);
    // One the cloud will refuse (the last of the stock went in the bill made online): it keeps its printed number while it waits as optional.
    const big = await local('POST', '/api/vouchers', token, { type: 'sales', date: today, partyId: ids.ramesh, lines: [{ itemId: ids.ghee, qty: 7, rate: 60000 }] });
    expect(big.body.number).toBe(`S/${fy}/8`);
    // Until they are sent, the cloud's numbers are not asked for (they would be behind the ones printed here).
    expect(await pc.sync!.refreshNumbers()).toBe(false);
    pc.sync!.online = true;
    expect(await pc.sync!.push()).toEqual({ sent: 1, failed: 1 });
    const st = (await local('GET', '/api/offline/status', token)).body;
    expect(st.recent.find((r: any) => r.number === `S/${fy}/7`)).toMatchObject({ state: 'sent', cloudNumber: `S/${fy}/7` });
    expect(st.recent.find((r: any) => r.number === `S/${fy}/8`)).toMatchObject({ state: 'kept', cloudNumber: `S/${fy}/8` });
    const book = await srv.call(`/api/reports/day-book?from=${today}&asOf=${today}`, undefined, 'GET');
    expect(book.filter((v: any) => v.number === `S/${fy}/7`)).toHaveLength(1);
    expect(book.find((v: any) => v.number === `S/${fy}/8`)).toMatchObject({ optional: 1 });
    // Nobody else is given S/8 while it waits to be checked.
    const next = await srv.call('/api/vouchers', { type: 'sales', date: today, partyId: ids.ramesh, lines: [{ itemId: ids.ghee, qty: 1, rate: 60000 }] });
    expect(next.number).toBe(`S/${fy}/9`);
  });

  it('on the screens: a bill that moved to another number is shown to reprint', async () => {
    const pcBase = `http://127.0.0.1:${(pc.app.server.address() as any).port}`;
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
      page.setDefaultTimeout(8000);
      page.on('pageerror', (e) => { throw e; });
      await page.addInitScript(() => { (window as any).stockwell = { connection: async () => ({ mode: 'cloud', address: 'https://cloud', lanAddresses: [] }) }; });
      await page.goto(pcBase);
      await page.getByLabel('Name of user').fill('Ravi');
      await page.getByLabel('Password').fill('ravi-pass-1');
      await page.keyboard.press('Enter');
      const pill = page.getByRole('button', { name: /Internet is back/ });
      await pill.waitFor();
      expect(await pill.innerText()).toMatch(/to check/);
      await pill.click();
      const box = page.getByRole('dialog', { name: /internet/i });
      await box.getByText(`In Stockwell Cloud as S/${fy}/3, as S/${fy}/2 was given to another bill meanwhile: reprint the bill`, { exact: false }).waitFor();
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(os.tmpdir(), 'offline-reprint.png') }).catch(() => {});
    } finally { await browser.close(); }
  }, 60_000);
});
