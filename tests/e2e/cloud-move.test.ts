// Moving big books up to Stockwell Cloud in parts (`npm run test:cloud`): a company too big for one day's free
// allowance of rows written goes in a few parts a "night" (the limits are made tiny here, and a night is a second),
// is not in the company list until the last part is in, then gives the same books as the PC. A move can be stopped.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from './server';
import { seedDistributor, setup } from '../api/helpers';
import { chromium } from 'playwright';

let srv: TestServer;
async function raw(path: string, init: { method?: string; body?: unknown; cookie?: string; company?: string } = {}) {
  return fetch(srv.base + path, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers: {
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }), ...(init.cookie ? { cookie: init.cookie } : {}),
      ...(init.company ? { 'x-stockwell-company': init.company } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}
const asJson = async (r: Response) => ({ status: r.status, body: await r.json() });

/** The firm's companies as the Owner, logged in, sees them (without a login the list names none). */
async function firmIds(): Promise<string[]> {
  const r = await fetch(srv.base + '/api/cloud/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(CLOUD_OWNER) });
  const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  return (await (await fetch(srv.base + '/api/companies/list', { headers: { cookie } })).json()).companies.map((c: any) => c.id);
}
async function cookieFor(name: string, password: string, company?: string) {
  const r = await raw('/api/login', { body: { name, password }, company });
  expect(r.status, `login ${name}`).toBe(200);
  return r.headers.getSetCookie()[0].split(';')[0];
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A company on the PC with a few weeks of business, as a backup file (base64); `got` receives a way to read the PC's reports. */
async function pcBackup(got?: (get: (url: string) => Promise<unknown>) => void): Promise<string> {
  const pc = await setup();
  const m = await seedDistributor(pc.call);
  await pc.call('POST', '/api/vouchers', { type: 'purchase', date: '2026-09-01', partyId: m.supplier.id, refNo: 'P/1', lines: [{ itemId: m.ghee.id, qty: 500, rate: 55000 }] });
  for (let i = 0; i < 40; i++) {
    const d = `2026-${i < 20 ? '09' : '10'}-${String(2 + (i % 20)).padStart(2, '0')}`;
    const s = await pc.call('POST', '/api/vouchers', { type: 'sales', date: d, partyId: i % 2 ? m.ramesh.id : m.kalpana.id, lines: [{ itemId: m.ghee.id, qty: 1 + (i % 4), rate: 60000 }] });
    if (i % 3 === 0) await pc.call('POST', '/api/vouchers', { type: 'receipt', date: d, accountId: m.bank.id, entries: [{ ledgerId: s.party_id, amount: s.total, bills: [{ ref: s.number, amount: s.total }] }] });
  }
  await pc.call('POST', '/api/users', { name: 'Papa', role: 'owner', password: 'secret1' });
  const tok = (await pc.call('POST', '/api/login', { name: 'Papa', password: 'secret1' })).token;
  got?.(async (url: string) => JSON.parse((await pc.app.inject({ method: 'GET', url, headers: { 'x-stockwell-token': tok } })).body));
  return (await pc.app.inject({ method: 'GET', url: '/api/backup/download', headers: { 'x-stockwell-token': tok } })).rawPayload.toString('base64');
}

describe.runIf(onCloud)('moving big books up in parts', () => {
  let owner: string;
  let file: string;
  let pcGet: (url: string) => Promise<unknown>;
  beforeAll(async () => {
    srv = await startServer({ name: 'cloud-move', company: 'Samal Distributors', vars: { MOVE_INLINE_ROWS: '50', MOVE_PIECE_ROWS: '60', MOVE_DAY_WRITES: '300', MOVE_RESUME_MS: '1200' } });
    owner = await cookieFor(CLOUD_OWNER.name, CLOUD_OWNER.password);
    await raw('/api/users', { body: { name: 'Billing', role: 'operator', password: 'bill-pass-1' }, cookie: owner });
    file = await pcBackup((get) => { pcGet = get; });
  }, 180_000);
  afterAll(async () => { await srv?.close(); });

  it('goes in over several nights, joins the list when done, and gives the same books as the PC', async () => {
    const r = await asJson(await raw('/api/companies/from-backup', { body: { data: file, name: 'Samal Moved' }, cookie: owner }));
    expect(r.status).toBe(200);
    expect(r.body.moving).toMatchObject({ id: '100001', name: 'Samal Moved', state: 'moving' });
    expect(r.body.moving.nights_left).toBeGreaterThan(0);
    const list = async () => (await firmIds());
    expect(await list()).toEqual(['100000']);
    const op = await cookieFor('Billing', 'bill-pass-1');
    expect((await raw('/api/companies/moving', { cookie: op })).status).toBe(403);

    const seen: any[] = [];
    for (let i = 0; i < 120; i++) {
      const moving = (await asJson(await raw('/api/companies/moving', { cookie: owner }))).body;
      if (!moving.length) break;
      seen.push(moving[0]);
      expect(moving[0].state).not.toBe('failed');
      await wait(500);
    }
    // It waited for a new allowance at least once, and moved forward each time.
    expect(seen.length).toBeGreaterThan(2);
    const done = seen.map((s) => s.rows_done);
    expect(done).toEqual([...done].sort((a, b) => a - b));
    expect(new Set(done).size).toBeGreaterThan(2);
    expect(await list()).toEqual(['100000', '100001']);

    // The cloud Owner was added (the backup had no login of that name); the PC's Owner keeps their password.
    const moved = await cookieFor('Papa', 'secret1', '100001');
    const inMoved = async (url: string) => (await raw(url, { cookie: moved, company: '100001' })).json();
    for (const url of ['/api/reports/trial-balance?asOf=2026-10-31', '/api/reports/balance-sheet?asOf=2026-10-31', '/api/reports/stock-summary?asOf=2026-10-31',
      '/api/reports/outstanding?side=receivable&asOf=2026-10-31', '/api/gst/gstr1?period=2026-10', '/api/gst/gstr3b?period=2026-09']) {
      expect(await inMoved(url), url).toEqual(await pcGet(url));
    }
    expect((await inMoved('/api/company')).name).toBe('Samal Moved');
    // The next bill follows on from the last one moved up.
    const next = await inMoved('/api/vouchers/next-number?type=sales&date=2026-10-25');
    expect(next).toEqual(await pcGet('/api/vouchers/next-number?type=sales&date=2026-10-25'));
  }, 120_000);

});

describe.runIf(onCloud)('stopping a move', () => {
  // Here a night never ends, so the company waits half-way for its next part.
  let owner: string;
  let file: string;
  beforeAll(async () => {
    srv = await startServer({ name: 'cloud-move-stop', company: 'Samal Distributors', vars: { MOVE_INLINE_ROWS: '50', MOVE_PIECE_ROWS: '60', MOVE_DAY_WRITES: '300', MOVE_RESUME_MS: '3600000' } });
    owner = await cookieFor(CLOUD_OWNER.name, CLOUD_OWNER.password);
    file = await pcBackup();
  }, 180_000);
  afterAll(async () => { await srv?.close(); });

  it('can be stopped, leaving nothing behind', async () => {
    const r = await asJson(await raw('/api/companies/from-backup', { body: { data: file, name: 'Not wanted' }, cookie: owner }));
    expect(r.body.moving.id).toBe('100001');
    // The Owner sees it on the Select Company screen, with how far it has got, and stops it there.
    const browser = await chromium.launch();
    try {
      const page = await srv.newPage(browser);
      page.setDefaultTimeout(8000);
      page.on('pageerror', (e) => { throw e; });
      await page.goto(srv.base);
      await page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
      await page.keyboard.press('Alt+F3');
      const panel = page.locator('[data-moving]');
      await panel.getByText('Not wanted (100001)').waitFor();
      expect(await panel.innerText()).toMatch(/\d+%\s+About \d+ more nights? to go/);
      await panel.getByRole('button', { name: 'Stop' }).click();
      await page.getByRole('button', { name: 'Stop it' }).click();
      await panel.waitFor({ state: 'detached' });
    } finally { await browser.close(); }
    expect((await asJson(await raw('/api/companies/moving', { cookie: owner }))).body).toEqual([]);
    expect((await firmIds())).toEqual(['100000']);
    expect((await raw('/api/companies/moving/100001', { method: 'DELETE', cookie: owner })).status).toBe(400);
    await wait(2500); // a part booked before the stop must not bring it back
    expect((await firmIds())).toEqual(['100000']);
  }, 60_000);
});
