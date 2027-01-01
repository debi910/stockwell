// A full business day of an FMCG distributor in Bhubaneswar (GST state 21) with a team on Stockwell Cloud, on the
// real screens: Owner, Manager (accountant), two Billing operators at the counter. Morning masters and purchase,
// 20 counter bills typed at the same time on two PCs, receipts bill-wise, a payment, a sales return, same-day
// corrections, a cancel, the Owner's evening checks (every figure reconciled with what the team typed), and the
// next days (back-dated entries and the operator's window). Print and WhatsApp for every role.
// Run: npx vitest run --mode cloud tests/agents/multiuser/day.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from '../../e2e/server';
import { addDays, todayISO } from '../../../src/core/dates';
import { formatINR } from '../../../src/core/money';

const SHOTS = '/tmp/mu-reports/shots';
const C = '100000';
let srv: TestServer;
let browser: Browser;
const today = todayISO();

// ---------------------------------------------------------------- people
type Who = { name: string; cookie: string };
interface Person { name: string; password: string; ctx: BrowserContext; page: Page; errors: string[]; refused: string[] }
const people: Person[] = [];
let owner: Person, meera: Person, ravi: Person, sonu: Person;
let ownerApi: Who;

async function api(who: Who, method: string, path: string, body?: unknown) {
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
const get = async (path: string) => (await api(ownerApi, 'GET', path)).body;
async function loginApi(name: string, password: string): Promise<Who> {
  const r = await fetch(srv.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-stockwell-company': C }, body: JSON.stringify({ name, password }) });
  if (!r.ok) throw new Error(`login ${name}: ${r.status} ${await r.text()}`);
  return { name, cookie: r.headers.getSetCookie()[0].split(';')[0] };
}

async function newPerson(name: string, password: string): Promise<Person> {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, timezoneId: 'Asia/Kolkata', locale: 'en-IN' });
  // The backup setup asked of an Owner on opening has its own test (cloud-backup-setup).
  await ctx.addInitScript(() => { try { localStorage.setItem('stockwell-backup-setup-later', '9999-12-31'); } catch { /* */ } });
  // WhatsApp opens wa.me in a new window: answer it here, the test has no internet.
  await ctx.route(/https:\/\/(wa\.me|api\.whatsapp\.com|web\.whatsapp\.com)\/.*/, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>whatsapp stand-in</body></html>' }));
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  // STOCKWELL_SLOW_CPU=4 runs the screens 4 times slower, as on a busy CI machine, to find timing-sensitive steps.
  if (process.env.STOCKWELL_SLOW_CPU) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.STOCKWELL_SLOW_CPU) });
  const p: Person = { name, password, ctx, page, errors: [], refused: [] };
  page.on('pageerror', (e) => p.errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    // A refusal the test asked for shows as a failed request; kept apart from real errors.
    if (/Failed to load resource: the server responded with a status of 4\d\d/.test(t)) p.refused.push(t);
    else p.errors.push(`console: ${t}`);
  });
  people.push(p);
  return p;
}

const field = (page: Page, name: string) => page.locator(`[aria-label="${name}"]`).filter({ visible: true }).first();
const gateway = (page: Page) => page.getByRole('menu', { name: 'Gateway of Stockwell' }).waitFor();
const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName ?? '');
async function pick(page: Page, name: string, text: string) {
  await field(page, name).fill(text);
  await page.locator('.picker .opt.sel').filter({ hasText: new RegExp(text.replace(/[()]/g, '\\$&'), 'i') }).first().waitFor();
  await page.keyboard.press('Enter');
  // The screen moves the cursor to the next field a moment after Enter (as for a person). Wait for that, so the
  // next step's typing cannot land in a field the cursor is just leaving or arriving at (a slow machine).
  await page.waitForFunction((n) => document.activeElement?.getAttribute('aria-label') !== n, name, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(50);
}
async function shot(page: Page, name: string) { try { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: `${SHOTS}/day-${name}.png` }); } catch { /* */ } }
/** The red message of the screen (a refusal), or '' when none shows within the time. */
async function errorToast(page: Page, ms = 6000) {
  const t = page.locator('[data-sonner-toast][data-type="error"]').first();
  try { await t.waitFor({ timeout: ms }); return (await t.innerText()).trim(); } catch { return ''; }
}
/** Waits for an earlier red message to go away by itself (never touches the page's own nodes: React owns them). */
async function dismissToasts(page: Page) { await page.locator('[data-sonner-toast][data-type="error"]').first().waitFor({ state: 'detached', timeout: 9000 }).catch(() => {}); }

async function logIn(p: Person) {
  await p.page.goto(srv.base);
  await field(p.page, 'Name of user').fill(p.name);
  await field(p.page, 'Password').fill(p.password);
  await p.page.keyboard.press('Enter');
}
/** Back to the Gateway from wherever the person is (answering a "Quit?" with Quit). */
async function toGateway(page: Page) {
  for (let i = 0; i < 8; i++) {
    if (await page.getByRole('menu', { name: 'Gateway of Stockwell' }).isVisible().catch(() => false)) return;
    const quit = page.getByRole('button', { name: /^Yes/ });
    if (await quit.isVisible().catch(() => false)) { await quit.click(); await page.waitForTimeout(200); continue; }
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
  }
  await gateway(page);
}

// ---------------------------------------------------------------- the books as the team typed them (expected)
const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
function gstin(state: string, pan: string) {
  const g = `${state}${pan}1Z`;
  let sum = 0;
  for (let i = 0; i < 14; i++) { const p = GSTIN_CHARS.indexOf(g[i]) * (i % 2 === 0 ? 1 : 2); sum += Math.floor(p / 36) + (p % 36); }
  return g + GSTIN_CHARS[(36 - (sum % 36)) % 36];
}
const half = (x: number) => Math.sign(x) * Math.floor(Math.abs(x) + 0.5);
interface ItemM { id: number; name: string; gst: number; sale: number; opening: number; batch?: boolean; schemeBuy?: number; schemeFree?: number }
interface PartyM { id: number; name: string; state: string; gstin: string; cash?: boolean }
interface LineM { item: string; qty: number; free?: number; disc?: number; rate?: number }
interface Vch { id: number; number: string; type: string; date: string; party: string; lines: LineM[]; salesman?: string; by: string; cancelled?: boolean;
  total: number; taxable: number; cgst: number; sgst: number; igst: number; amount?: number; billRef?: string }
const items: Record<string, ItemM> = {};
const parties: Record<string, PartyM> = {};
const vouchers: Vch[] = [];
const salesmanNotSelected: string[] = [];
const COMPANY_STATE = '21';

function freeOf(it: ItemM, qty: number) { return it.schemeBuy && it.schemeFree && qty >= it.schemeBuy ? Math.floor(qty / it.schemeBuy) * it.schemeFree : 0; }
/** A bill's figures worked out by hand: line by line, GST at the item's rate, CGST+SGST in Odisha, IGST outside, rounded to the rupee. */
function figure(partyName: string, lines: LineM[]) {
  const party = parties[partyName];
  const intra = !party.state || party.state === COMPANY_STATE;
  let taxable = 0, cgst = 0, sgst = 0, igst = 0;
  for (const l of lines) {
    const it = items[l.item];
    const gross = half(l.qty * (l.rate ?? it.sale));
    const t = gross - half((gross * (l.disc ?? 0)) / 100);
    taxable += t;
    if (intra) { const c = half((t * it.gst) / 200); cgst += c; sgst += c; } else igst += half((t * it.gst) / 100);
  }
  const before = taxable + cgst + sgst + igst;
  return { taxable, cgst, sgst, igst, total: half(before / 100) * 100 };
}
const live = (t: string) => vouchers.filter((v) => v.type === t && !v.cancelled && v.date === today);
// The Sales card: sales net of returns (decided Jan 1 2027), with the returns named when there are any.
const salesCard = (sales: any[], returns: any[]) => {
  const ret = returns.reduce((t, v) => t + v.total, 0);
  const net = sales.reduce((t, v) => t + v.total, 0) - ret;
  return `Sales ₹${formatINR(net)} ${sales.length} bill${sales.length === 1 ? '' : 's'}${ret ? ` · after returns of ₹${formatINR(ret)}` : ''}`;
};
const sum = (vs: Vch[], k: keyof Vch) => vs.reduce((a, v) => a + Number(v[k] ?? 0), 0);

// ---------------------------------------------------------------- driving a bill on the screen
interface BillPlan { party: string; lines: LineM[]; salesman?: string; expectFree?: number[] }
/** The number and amount the screen shows under "Last saved", which changes when a bill is saved. */
async function lastSaved(page: Page) {
  const b = page.locator('.subtle:has-text("Last saved") b').filter({ visible: true }).first();
  return (await b.count()) ? (await b.innerText()).trim() : '';
}
async function saveAndRead(page: Page): Promise<{ number: string; error: string }> {
  const before = await lastSaved(page);
  await dismissToasts(page);
  await page.keyboard.press('Control+a');
  const started = Date.now();
  while (Date.now() - started < 15_000) {
    const now = await lastSaved(page);
    if (now && now !== before) return { number: now, error: '' };
    const err = await page.locator('[data-sonner-toast][data-type="error"]').first().innerText().catch(() => '');
    if (err) return { number: '', error: err.trim() };
    await page.waitForTimeout(100);
  }
  await shot(page, `nothing-${Date.now()}`);
  const seen = await page.locator('.modal, [data-sonner-toast]').allInnerTexts().catch(() => []);
  return { number: '', error: `nothing happened within 15 s of Ctrl+A; on screen: ${seen.join(' | ')}` };
}
/** Types a sales bill (F8 screen already open and blank) the way the counter does, and saves it with Ctrl+A. */
async function typeSale(p: Person, plan: BillPlan): Promise<{ number: string; error: string; screenFree: string[] }> {
  const page = p.page;
  await expect.poll(() => focused(page), { message: `${p.name}: a new bill starts on Party` }).toBe('Party');
  // Keyboard only, as at the counter: type into the box the cursor is on, Enter moves on.
  const typeIn = async (box: string, text: string) => {
    await expect.poll(() => focused(page), { message: `${p.name}: cursor should be on ${box}` }).toBe(box);
    await page.keyboard.type(text);
    await page.locator('.picker .opt.sel').filter({ hasText: new RegExp(text.replace(/[()]/g, '\\$&'), 'i') }).first().waitFor();
    await page.keyboard.press('Enter');
  };
  await typeIn('Party', plan.party);
  // Salesman (the party's own comes in; Enter keeps it, or type another), then the Sales ledger (Enter keeps it).
  await expect.poll(() => focused(page)).toBe('Salesman');
  if (plan.salesman) {
    // The party's own salesman fills in after the cursor is already in the box: is it highlighted, so typing replaces it (as in Tally)?
    await page.waitForTimeout(300);
    const st = await page.evaluate(() => { const el = document.activeElement as HTMLInputElement; return { value: el.value, start: el.selectionStart, end: el.selectionEnd }; });
    if (st.value && !(st.start === 0 && st.end === st.value.length) && !salesmanNotSelected.length) await shot(page, 'salesman-not-highlighted');
    if (st.value && !(st.start === 0 && st.end === st.value.length)) salesmanNotSelected.push(`${p.name} → ${plan.party}: box showed "${st.value}" with the cursor at ${st.start}-${st.end} (not highlighted)`);
    // Clear it as a person would after seeing the typing go wrong, then type the salesman.
    await field(page, 'Salesman').fill('');
    await typeIn('Salesman', plan.salesman);
  } else await page.keyboard.press('Enter');
  await expect.poll(() => focused(page)).toBe('Account');
  await page.keyboard.press('Enter');
  const screenFree: string[] = [];
  for (const [i, l] of plan.lines.entries()) {
    const n = i + 1;
    await typeIn(`Item ${n}`, l.item);
    // After the item the cursor goes on: to the batch (Auto FEFO, Enter takes it) or straight to the quantity.
    if (items[l.item].batch) {
      await expect.poll(() => focused(page)).toBe(`Batch ${n}`);
      await page.keyboard.press('Enter');
    }
    await expect.poll(() => focused(page)).toBe(`Quantity ${n}`);
    await page.keyboard.type(String(l.qty));
    await page.keyboard.press('Enter');
    screenFree.push(await field(page, `Free ${n}`).inputValue());
    if (l.free !== undefined && String(l.free) !== screenFree[i]) await field(page, `Free ${n}`).fill(String(l.free));
    if (l.rate !== undefined) await field(page, `Rate ${n}`).fill(String(l.rate / 100));
    if (l.disc) await field(page, `Discount ${n}`).fill(String(l.disc));
    // On to the next line's item box.
    await field(page, `Discount ${n}`).focus();
    await page.keyboard.press('Enter');
  }
  const r = await saveAndRead(page);
  return { ...r, screenFree };
}
function record(p: Person, plan: BillPlan, number: string, type = 'sales', date = today) {
  const lines = plan.lines.map((l) => ({ ...l, free: l.free ?? freeOf(items[l.item], l.qty) }));
  const salesman = plan.salesman;
  const f = figure(plan.party, lines);
  const v: Vch = { id: 0, number, type, date, party: plan.party, lines, salesman, by: p.name, ...f };
  vouchers.push(v);
  return v;
}
/** The Day Book row of a voucher number (the whole cell, so S/1 never matches S/14). */
const dayBookRow = (page: Page, number: string) => page.locator('table.r tbody tr').filter({ has: page.locator('td', { hasText: new RegExp(`^${number.replace(/[/]/g, '\\/')}$`) }) }).first();
/** Opens a voucher from the Day Book (on the person's current date) as staff do: select the row, Enter. */
async function openFromDayBook(page: Page, number: string) {
  await toGateway(page);
  await page.keyboard.press('k');
  const row = dayBookRow(page, number);
  await row.waitFor();
  await row.click();
  await page.keyboard.press('Enter');
}
async function setWorkDate(page: Page, iso: string) {
  await page.keyboard.press('F2');
  const box = page.locator('.modal:has-text("Change current date") input');
  await box.waitFor();
  const [y, m, d] = iso.split('-');
  await box.fill(`${Number(d)}-${Number(m)}-${y.slice(2)}`);
  await box.press('Enter');
  await page.locator('.modal:has-text("Change current date")').waitFor({ state: 'detached' });
}
const ddmmyy = (iso: string) => { const [y, m, d] = iso.split('-'); return `${Number(d)}-${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(m) - 1]}-${y.slice(2)}`; };

// =====================================================================================================
describe.runIf(onCloud)('A business day of an FMCG distributor in Bhubaneswar with a team', { timeout: 120_000 }, () => {
  beforeAll(async () => {
    srv = await startServer({ name: 'mu-day', company: 'Kalinga FMCG Distributors' });
    ownerApi = await loginApi(CLOUD_OWNER.name, CLOUD_OWNER.password);
    // What the Owner set up before this day (company, staff logins, salesmen, the regular parties and items).
    const co = await api(ownerApi, 'PUT', '/api/company', { name: 'Kalinga FMCG Distributors', gstin: gstin('21', 'AAKFK1234B'), state_code: '21', address: 'Plot 12, Rasulgarh Industrial Estate', city: 'Bhubaneswar', pincode: '751010' });
    expect(co.status, JSON.stringify(co.body)).toBe(200);
    for (const [name, role] of [['Meera', 'manager'], ['Ravi', 'operator'], ['Sonu', 'operator']]) {
      const r = await api(ownerApi, 'POST', '/api/users', { name, role, password: `${name}-pass-123` });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    for (const s of [{ name: 'Bikash Nayak', area: 'Saheed Nagar' }, { name: 'Pinky Sahoo', area: 'Patia' }]) expect((await api(ownerApi, 'POST', '/api/salesmen', s)).status).toBe(200);
    const groups = await get('/api/groups');
    const g = (n: string) => groups.find((x: any) => x.name === n).id;
    const pcs = (await get('/api/units')).find((u: any) => u.symbol === 'Pcs').id;
    const ledger = async (o: any) => { const r = await api(ownerApi, 'POST', '/api/ledgers', o); expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body; };
    await ledger({ name: 'Kalinga Dairy Suppliers', group_id: g('Sundry Creditors'), gstin: gstin('21', 'AABCK5678C'), state_code: '21', phone: '9437000001' });
    await ledger({ name: 'Staff Welfare', group_id: g('Indirect Expenses') });
    for (const [name, st, gst, sm, phone] of [
      ['Maa Tarini Stores', '21', gstin('21', 'BBMPT4321D'), 'Bikash Nayak', '9437100001'],
      ['Jagannath Kirana', '21', '', 'Pinky Sahoo', '9437100002'],
      ['Lingaraj Traders', '21', gstin('21', 'CCLPT9876E'), 'Bikash Nayak', '9437100003'],
    ]) {
      const l = await ledger({ name, group_id: g('Sundry Debtors'), state_code: st, gstin: gst, salesman: sm, phone, city: 'Bhubaneswar', bill_wise: 1, credit_days: 15 });
      parties[name] = { id: l.id, name, state: st, gstin: gst };
    }
    const cash = (await get('/api/ledgers')).find((l: any) => l.name === 'Cash');
    parties.Cash = { id: cash.id, name: 'Cash', state: '', gstin: '', cash: true };
    for (const it of [
      { name: 'Parle-G Biscuit 100g', hsn: '1905', gst_rate: 18, sale_rate: 850, purchase_rate: 760, opening_qty: 2000, opening_value: 2000 * 760 },
      { name: 'Tata Tea Premium 250g', hsn: '0902', gst_rate: 5, sale_rate: 13500, purchase_rate: 12000, opening_qty: 300, opening_value: 300 * 12000 },
      { name: 'Amul Butter 100g', hsn: '0405', gst_rate: 12, sale_rate: 5200, purchase_rate: 4800 },
      { name: 'Dettol Soap 75g', hsn: '3401', gst_rate: 18, sale_rate: 3400, purchase_rate: 2900, opening_qty: 500, opening_value: 500 * 2900, scheme_buy: 12, scheme_free: 1 },
    ]) {
      const r = await api(ownerApi, 'POST', '/api/items', { unit_id: pcs, ...it });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      items[it.name] = { id: r.body.id, name: it.name, gst: it.gst_rate, sale: it.sale_rate, opening: it.opening_qty ?? 0, schemeBuy: it.scheme_buy, schemeFree: it.scheme_free };
    }
    browser = await chromium.launch();
    owner = await newPerson(CLOUD_OWNER.name, CLOUD_OWNER.password);
    meera = await newPerson('Meera', 'Meera-pass-123');
    ravi = await newPerson('Ravi', 'Ravi-pass-123');
    sonu = await newPerson('Sonu', 'Sonu-pass-123');
  }, 180_000);

  afterAll(async () => {
    try { fs.writeFileSync('/tmp/mu-reports/day-errors.json', JSON.stringify(people.map((p) => ({ name: p.name, errors: p.errors, refused: p.refused })), null, 1)); } catch { /* */ }
    await browser?.close();
    await srv?.close();
  });

  // ------------------------------------------------------------------ morning
  it('Owner logs in and lands on the Sales Overview with an empty day', async () => {
    await logIn(owner);
    await owner.page.getByRole('heading', { name: /Good (morning|afternoon|evening), Owner/ }).waitFor();
    const todayCard = owner.page.locator('.dashboard .cards').first().locator('.card').first();
    expect(await todayCard.innerText()).toMatch(/Sales\s*₹0\.00\s*0 bills/);
    await shot(owner.page, 'owner-overview-morning');
    await owner.page.keyboard.press('Escape');
    await gateway(owner.page);
  });

  it('Manager logs in, creates an out-of-state party (IGST) and a local party on the ledger screen', async () => {
    const page = meera.page;
    await logIn(meera);
    // A Manager lands on the Sales Overview too; Esc goes to the Gateway.
    await page.getByRole('heading', { name: /Meera/ }).waitFor();
    await page.keyboard.press('Escape');
    await gateway(page);
    const make = async (name: string, gst: string, city: string, phone: string, salesman?: string) => {
      await page.keyboard.press('c');
      await page.getByRole('menu', { name: 'Create' }).waitFor();
      await page.keyboard.press('l');
      await field(page, 'Name').fill(name);
      await field(page, 'Name').press('Enter');
      await pick(page, 'Under', 'Sundry Debtors');
      await field(page, 'GSTIN').fill(gst);
      await field(page, 'City').fill(city);
      await field(page, 'Mobile').fill(phone);
      if (salesman) await pick(page, 'Salesman', salesman);
      await page.keyboard.press('Control+a');
      await page.getByText(`Ledger "${name}" saved`).waitFor();
      await toGateway(page);
    };
    await make('Ranchi Wholesale Mart', gstin('20', 'DDRPW1111F'), 'Ranchi', '9431200001');
    await make('Bhubaneswar Super Bazaar', gstin('21', 'EEBPS2222G'), 'Bhubaneswar', '9437200002', 'Pinky Sahoo');
    const all = await get('/api/ledgers');
    const ranchi = all.find((l: any) => l.name === 'Ranchi Wholesale Mart');
    const bazaar = all.find((l: any) => l.name === 'Bhubaneswar Super Bazaar');
    expect(ranchi, 'Ranchi party saved').toBeTruthy();
    expect(ranchi.state_code, 'state taken from the GSTIN (20 Jharkhand)').toBe('20');
    expect(bazaar.state_code).toBe('21');
    expect(bazaar.salesman).toBe('Pinky Sahoo');
    expect(ranchi.bill_wise, 'a new debtor keeps bills bill-wise (receipts against bills)').toBeTruthy();
    parties['Ranchi Wholesale Mart'] = { id: ranchi.id, name: ranchi.name, state: '20', gstin: ranchi.gstin };
    parties['Bhubaneswar Super Bazaar'] = { id: bazaar.id, name: bazaar.name, state: '21', gstin: bazaar.gstin };
  });

  it('Manager creates a batch item with expiry and a 10+1 scheme on the stock item screen', async () => {
    const page = meera.page;
    await page.keyboard.press('c');
    await page.getByRole('menu', { name: 'Create' }).waitFor();
    await page.keyboard.press('i');
    await field(page, 'Name').fill('Kalinga Pure Ghee 1L');
    await field(page, 'HSN').fill('0405');
    await field(page, 'GST rate').selectOption('12');
    await field(page, 'MRP').fill('650');
    await field(page, 'Selling rate').fill('520');
    await field(page, 'Purchase rate').fill('480');
    await field(page, 'Track batches').selectOption('Yes');
    await field(page, 'Scheme buy').fill('10');
    await field(page, 'Scheme free').fill('1');
    await page.keyboard.press('Control+a');
    await page.getByText('Item "Kalinga Pure Ghee 1L" saved').waitFor();
    await toGateway(page);
    const it = (await get('/api/items')).find((x: any) => x.name === 'Kalinga Pure Ghee 1L');
    expect(it).toMatchObject({ gst_rate: 12, sale_rate: 52000, purchase_rate: 48000, track_batch: 1, scheme_buy: 10, scheme_free: 1, hsn: '0405' });
    items[it.name] = { id: it.id, name: it.name, gst: 12, sale: 52000, opening: 0, batch: true, schemeBuy: 10, schemeFree: 1 };
  });

  it('Manager enters the supplier\'s purchase bill (F9) with a batch, expiry and MRP, and stock comes in', async () => {
    const page = meera.page;
    await page.keyboard.press('F9');
    await expect.poll(() => focused(page)).toBe('Party');
    const typeIn = async (box: string, text: string) => {
      await expect.poll(() => focused(page), { message: `cursor should be on ${box}` }).toBe(box);
      await page.keyboard.type(text);
      await page.locator('.picker .opt.sel').filter({ hasText: text }).first().waitFor();
      await page.keyboard.press('Enter');
    };
    await typeIn('Party', 'Kalinga Dairy');
    await expect.poll(() => focused(page)).toBe('Account');
    await page.keyboard.press('Enter');
    await expect.poll(() => focused(page)).toBe('Supplier invoice');
    await page.keyboard.type('KDS/2627/0881');
    await page.keyboard.press('Enter');
    await typeIn('Item 1', 'Kalinga Pure Ghee');
    await expect.poll(() => focused(page), { message: 'cursor goes to the batch of a batch item' }).toBe('Batch 1');
    await page.keyboard.type('KG2412');
    await page.keyboard.press('Enter');
    await page.keyboard.type('30-6-27');
    await page.keyboard.press('Enter');
    await page.keyboard.type('650');
    await page.keyboard.press('Enter');
    await expect.poll(() => focused(page)).toBe('Quantity 1');
    await page.keyboard.type('120');
    await page.keyboard.press('Enter');
    expect(await field(page, 'Rate 1').inputValue()).toBe('480');
    await field(page, 'Discount 1').focus();
    await page.keyboard.press('Enter');
    await typeIn('Item 2', 'Amul Butter');
    await expect.poll(() => focused(page)).toBe('Quantity 2');
    await page.keyboard.type('100');
    await page.keyboard.press('Enter');
    const r = await saveAndRead(page);
    expect(r.error).toBe('');
    // Purchases are worked out like sales: 120 × 480 at 12 % and 100 × 48 at 12 %, in Odisha.
    const taxable = 120 * 48000 + 100 * 4800;
    const tax = half(taxable * 12 / 200);
    const total = half((taxable + 2 * tax) / 100) * 100;
    const book = await get(`/api/reports/day-book?from=${today}&to=${today}`);
    const pur = book.find((v: any) => v.type === 'purchase');
    const full = await get(`/api/vouchers/${pur.id}`);
    expect(full).toMatchObject({ taxable, cgst: tax, sgst: tax, igst: 0, total, ref_no: 'KDS/2627/0881' });
    vouchers.push({ id: pur.id, number: pur.number, type: 'purchase', date: today, party: 'Kalinga Dairy Suppliers', lines: [{ item: 'Kalinga Pure Ghee 1L', qty: 120 }, { item: 'Amul Butter 100g', qty: 100 }], by: 'Meera', taxable, cgst: tax, sgst: tax, igst: 0, total });
    const batches = await get(`/api/items/${items['Kalinga Pure Ghee 1L'].id}/batches`);
    expect(batches.map((b: any) => [b.batch_no, b.qty, b.expiry_date, b.mrp])).toEqual([['KG2412', 120, '2027-06-30', 65000]]);
    await toGateway(page);
  });

  // ------------------------------------------------------------------ counter
  const raviBills: BillPlan[] = [
    { party: 'Maa Tarini Stores', lines: [{ item: 'Parle-G', qty: 240, disc: 2 }, { item: 'Tata Tea', qty: 12 }] },
    { party: 'Maa Tarini Stores', lines: [{ item: 'Kalinga Pure Ghee', qty: 10 }] }, // scheme: 1 free
    { party: 'Jagannath Kirana', lines: [{ item: 'Parle-G', qty: 50 }, { item: 'Dettol', qty: 12 }] }, // will be corrected (typo)
    { party: 'Cash', salesman: 'Bikash Nayak', lines: [{ item: 'Amul Butter', qty: 6 }] },
    { party: 'Ranchi Wholesale Mart', lines: [{ item: 'Kalinga Pure Ghee', qty: 20 }, { item: 'Tata Tea', qty: 30 }] }, // IGST
    { party: 'Lingaraj Traders', lines: [{ item: 'Dettol', qty: 24 }, { item: 'Parle-G', qty: 120, disc: 1.5 }] },
    { party: 'Bhubaneswar Super Bazaar', lines: [{ item: 'Amul Butter', qty: 10 }] }, // the Owner cancels it
    { party: 'Cash', lines: [{ item: 'Parle-G', qty: 24 }, { item: 'Tata Tea', qty: 2 }] },
    { party: 'Maa Tarini Stores', salesman: 'Pinky Sahoo', lines: [{ item: 'Dettol', qty: 36, free: 2 }] }, // operator gives 2 free, not 3
    { party: 'Jagannath Kirana', lines: [{ item: 'Kalinga Pure Ghee', qty: 4 }] },
  ];
  const sonuBills: BillPlan[] = [
    { party: 'Lingaraj Traders', lines: [{ item: 'Tata Tea', qty: 24 }, { item: 'Amul Butter', qty: 12 }] },
    { party: 'Jagannath Kirana', lines: [{ item: 'Parle-G', qty: 100 }] }, // goods come back (credit note)
    { party: 'Cash', lines: [{ item: 'Dettol', qty: 6 }] },
    { party: 'Bhubaneswar Super Bazaar', lines: [{ item: 'Kalinga Pure Ghee', qty: 15 }, { item: 'Parle-G', qty: 200, disc: 3 }] }, // Manager alters it
    { party: 'Ranchi Wholesale Mart', lines: [{ item: 'Dettol', qty: 48 }] }, // IGST
    { party: 'Maa Tarini Stores', lines: [{ item: 'Amul Butter', qty: 20 }, { item: 'Tata Tea', qty: 6 }] },
    { party: 'Cash', salesman: 'Pinky Sahoo', lines: [{ item: 'Kalinga Pure Ghee', qty: 2 }] },
    { party: 'Lingaraj Traders', lines: [{ item: 'Parle-G', qty: 300, disc: 2.5 }] },
    { party: 'Jagannath Kirana', lines: [{ item: 'Tata Tea', qty: 3 }, { item: 'Dettol', qty: 12 }] },
    { party: 'Bhubaneswar Super Bazaar', lines: [{ item: 'Amul Butter', qty: 8 }, { item: 'Tata Tea', qty: 10 }] },
  ];
  const fullName = (short: string) => Object.keys(items).find((n) => n.toLowerCase().startsWith(short.toLowerCase()))!;
  const saved: Record<string, Vch[]> = { Ravi: [], Sonu: [] };

  it('two Billing operators each type 10 sales bills at the same time on two PCs (keyboard flow)', async () => {
    for (const list of [raviBills, sonuBills]) for (const b of list) for (const l of b.lines) l.item = fullName(l.item);
    await Promise.all([logIn(ravi), logIn(sonu)]);
    await Promise.all([gateway(ravi.page), gateway(sonu.page)]);
    const problems: string[] = [];
    const run = async (p: Person, plans: BillPlan[]) => {
      await p.page.keyboard.press('F8');
      for (const [i, plan] of plans.entries()) {
        let r: Awaited<ReturnType<typeof typeSale>>;
        try { r = await typeSale(p, plan); } catch (e: any) {
          await shot(p.page, `${p.name}-bill-${i + 1}-stuck`);
          const seen = await p.page.evaluate(() => ({ focus: document.activeElement?.getAttribute('aria-label'), picker: document.querySelector('.picker')?.textContent?.slice(0, 300) }));
          throw new Error(`${p.name} bill ${i + 1} (${plan.party}): ${e.message.split('\n')[0]} · ${JSON.stringify(seen)}`);
        }
        if (r.error || !r.number) { problems.push(`${p.name} bill ${i + 1} (${plan.party}): ${r.error}`); await shot(p.page, `${p.name}-bill-${i + 1}-failed`); await toGateway(p.page); await p.page.keyboard.press('F8'); continue; }
        // The scheme fills the free quantity as soon as the quantity is typed.
        for (const [j, l] of plan.lines.entries()) {
          const auto = freeOf(items[l.item], l.qty);
          if (String(auto || '') !== r.screenFree[j]) problems.push(`${p.name} bill ${i + 1} line ${j + 1}: free qty shown "${r.screenFree[j]}", scheme gives ${auto}`);
        }
        saved[p.name].push(record(p, plan, r.number));
      }
    };
    await Promise.all([run(ravi, raviBills), run(sonu, sonuBills)]);
    expect(problems).toEqual([]);
    // Each bill as saved, against the hand-worked figures.
    const book = await get(`/api/reports/day-book?from=${today}&to=${today}`);
    const mismatches: string[] = [];
    for (const v of [...saved.Ravi, ...saved.Sonu]) {
      const row = book.find((b: any) => b.type === 'sales' && b.number === v.number);
      if (!row) { mismatches.push(`${v.number} not in the Day Book`); continue; }
      v.id = row.id;
      const full = await get(`/api/vouchers/${row.id}`);
      for (const k of ['taxable', 'cgst', 'sgst', 'igst', 'total'] as const) if (full[k] !== v[k]) mismatches.push(`${v.number} (${v.party}) ${k}: saved ${full[k]}, expected ${v[k]}`);
      if (full.party_id !== parties[v.party].id) mismatches.push(`${v.number}: wrong party`);
      const want = v.salesman ?? (parties[v.party].cash ? '' : undefined);
      if (v.salesman && full.salesman !== want) mismatches.push(`${v.number}: salesman ${full.salesman}, picked ${want}`);
      for (const [j, l] of v.lines.entries()) {
        const sl = full.lines[j];
        if (sl?.item_id !== items[l.item].id || sl?.qty !== l.qty || (sl?.free_qty ?? 0) !== (l.free ?? 0) || (sl?.discount_pct ?? 0) !== (l.disc ?? 0)) mismatches.push(`${v.number} line ${j + 1}: saved ${JSON.stringify({ item: sl?.item_id, qty: sl?.qty, free: sl?.free_qty, disc: sl?.discount_pct })}`);
      }
    }
    expect(mismatches).toEqual([]);
    // 20 bills, 20 different numbers, no gap.
    const nums = book.filter((b: any) => b.type === 'sales').map((b: any) => b.number);
    expect(nums.length).toBe(20);
    expect(new Set(nums).size).toBe(20);
    const seqs = nums.map((n: string) => Number(/(\d+)$/.exec(n)![1])).sort((a: number, b: number) => a - b);
    expect(seqs).toEqual(Array.from({ length: 20 }, (_, i) => seqs[0] + i));
  }, 600_000);

  it('the bill to the Jharkhand party carries IGST only and Odisha bills CGST + SGST', async () => {
    const igstBills = vouchers.filter((v) => v.type === 'sales' && v.party === 'Ranchi Wholesale Mart');
    expect(igstBills.length).toBe(2);
    for (const v of igstBills) {
      const full = await get(`/api/vouchers/${v.id}`);
      expect(full.cgst + full.sgst, `${v.number} has no CGST/SGST`).toBe(0);
      expect(full.igst).toBeGreaterThan(0);
      expect(full.place_of_supply ?? '20').toBe('20');
    }
    const local = vouchers.find((v) => v.type === 'sales' && v.party === 'Maa Tarini Stores')!;
    const full = await get(`/api/vouchers/${local.id}`);
    expect(full.igst).toBe(0);
    expect(full.cgst).toBe(full.sgst);
  });

  it('typing a different salesman over the party\'s salesman replaces it (the filled-in name is highlighted)', () => {
    expect(salesmanNotSelected).toEqual([]);
  });

  it('Ravi takes a receipt from Maa Tarini against a chosen bill (not the oldest) on the receipt screen (F6)', async () => {
    const page = ravi.page;
    await toGateway(page);
    const [first, second] = saved.Ravi.filter((v) => v.party === 'Maa Tarini Stores');
    await page.keyboard.press('F6');
    await expect.poll(() => focused(page), { message: 'receipt starts on the cash/bank account' }).toBe('Account');
    await expect.poll(() => field(page, 'Account').inputValue()).toBe('Cash');
    await page.keyboard.press('Enter');
    await pick(page, 'Particulars 1', 'Maa Tarini');
    await field(page, 'Amount 1').fill((second.total / 100).toFixed(2));
    await field(page, 'Amount 1').press('Enter');
    // Bill-wise details: settle the second bill in full, nothing on the first.
    const settleFirst = page.locator(`[aria-label="Settle ${first.number}"]`);
    const settleSecond = page.locator(`[aria-label="Settle ${second.number}"]`);
    await settleSecond.waitFor();
    await settleFirst.fill('');
    await settleSecond.fill((second.total / 100).toFixed(2));
    await page.keyboard.press('Control+a');
    await page.locator('.modal:has-text("Bill-wise details")').waitFor({ state: 'detached' });
    const r = await saveAndRead(page);
    expect(r.error).toBe('');
    const rc: Vch = { id: 0, number: r.number, type: 'receipt', date: today, party: 'Maa Tarini Stores', lines: [], by: 'Ravi', taxable: 0, cgst: 0, sgst: 0, igst: 0, total: second.total, amount: second.total, billRef: second.number };
    vouchers.push(rc);
    const pend = await get(`/api/reports/pending-bills/${parties['Maa Tarini Stores'].id}`);
    expect(pend.find((b: any) => b.ref === second.number), 'the chosen bill is settled').toBeUndefined();
    expect(pend.find((b: any) => b.ref === first.number)?.pending, 'the older bill is still fully due').toBe(first.total);
    await toGateway(page);
  });

  it('Sonu takes a part payment from Lingaraj against one bill, pays staff tea in cash (F5), and makes a sales return (Alt+F6)', async () => {
    const page = sonu.page;
    await toGateway(page);
    const lingBill = saved.Sonu.find((v) => v.party === 'Lingaraj Traders')!;
    await page.keyboard.press('F6');
    await expect.poll(() => focused(page)).toBe('Account');
    await page.keyboard.press('Enter');
    await pick(page, 'Particulars 1', 'Lingaraj');
    await field(page, 'Amount 1').fill('1000');
    await field(page, 'Amount 1').press('Enter');
    const settle = page.locator(`[aria-label="Settle ${lingBill.number}"]`);
    await settle.waitFor();
    for (const other of await page.locator('[aria-label^="Settle "]').all()) await other.fill('');
    await settle.fill('1000');
    await page.keyboard.press('Control+a');
    await page.locator('.modal:has-text("Bill-wise details")').waitFor({ state: 'detached' });
    let r = await saveAndRead(page);
    expect(r.error).toBe('');
    vouchers.push({ id: 0, number: r.number, type: 'receipt', date: today, party: 'Lingaraj Traders', lines: [], by: 'Sonu', taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 100000, amount: 100000, billRef: lingBill.number });
    const pend = await get(`/api/reports/pending-bills/${parties['Lingaraj Traders'].id}`);
    expect(pend.find((b: any) => b.ref === lingBill.number)?.pending).toBe(lingBill.total - 100000);

    // Payment: tea and snacks for the staff, ₹250 cash.
    await page.keyboard.press('F5');
    await expect.poll(() => field(page, 'Account').inputValue()).toBe('Cash');
    await pick(page, 'Particulars 1', 'Staff Welfare');
    await field(page, 'Amount 1').fill('250');
    await field(page, 'Narration').fill('Tea and snacks for the counter staff');
    r = await saveAndRead(page);
    expect(r.error).toBe('');
    vouchers.push({ id: 0, number: r.number, type: 'payment', date: today, party: 'Staff Welfare', lines: [], by: 'Sonu', taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 25000, amount: 25000 });

    // Sales return: Jagannath Kirana sends back 20 packs of Parle-G from his bill.
    const kirana = saved.Sonu.find((v) => v.party === 'Jagannath Kirana' && v.lines[0].item.startsWith('Parle'))!;
    await page.keyboard.press('Alt+F6');
    await page.getByText('Credit Note Voucher Creation').first().waitFor().catch(() => {});
    await expect.poll(() => focused(page)).toBe('Party');
    // Keyboard: party, Enter through salesman and sales ledger, type the bill, Enter.
    await page.keyboard.type('Jagannath');
    await page.locator('.picker .opt.sel').filter({ hasText: 'Jagannath Kirana' }).waitFor();
    await page.keyboard.press('Enter');
    await expect.poll(() => focused(page)).toBe('Salesman');
    await page.keyboard.press('Enter');
    await expect.poll(() => focused(page)).toBe('Account');
    await page.keyboard.press('Enter');
    await expect.poll(() => focused(page)).toBe('Against bill');
    await page.locator('.picker .opt').filter({ hasText: kirana.number }).first().waitFor();
    await page.keyboard.type(kirana.number);
    await page.locator('.picker .opt.sel').filter({ hasText: kirana.number }).first().waitFor();
    await page.keyboard.press('Enter');
    await expect.poll(() => focused(page)).toBe('Item 1');
    await page.waitForTimeout(300);
    expect(await field(page, 'Against bill').inputValue(), 'the bill typed is the bill taken').toBe(kirana.number);
    await page.keyboard.type('Parle-G');
    await page.locator('.picker .opt.sel').filter({ hasText: 'Parle-G' }).waitFor();
    await page.keyboard.press('Enter');
    await expect.poll(() => focused(page)).toBe('Quantity 1');
    await page.keyboard.type('20');
    await page.keyboard.press('Enter');
    expect(await field(page, 'Against bill').inputValue(), 'the bill is still chosen after the items').toBe(kirana.number);
    r = await saveAndRead(page);
    expect(r.error, 'credit note saved').toBe('');
    const cn = record(sonu, { party: 'Jagannath Kirana', lines: [{ item: 'Parle-G Biscuit 100g', qty: 20 }] }, r.number, 'credit_note');
    cn.billRef = kirana.number;
    const cnRow = (await get(`/api/reports/day-book?from=${today}&to=${today}`)).find((v: any) => v.type === 'credit_note');
    const cnFull = await get(`/api/vouchers/${cnRow.id}`);
    cn.id = cnRow.id;
    expect({ taxable: cnFull.taxable, cgst: cnFull.cgst, total: cnFull.total }).toEqual({ taxable: cn.taxable, cgst: cn.cgst, total: cn.total });
    const kpend = await get(`/api/reports/pending-bills/${parties['Jagannath Kirana'].id}`);
    expect(kpend.find((b: any) => b.ref === kirana.number)?.pending, `the return reduces that very bill · CN bills ${JSON.stringify(cnFull.bills)} · pending ${JSON.stringify(kpend.map((b: any) => [b.ref, b.pending, b.bill_amount]))}`).toBe(kirana.total - cn.total);
    await toGateway(page);
  });

  // ------------------------------------------------------------------ afternoon
  it('Ravi corrects his own bill the same day (typo 50 → 40 Parle-G) from the Day Book', async () => {
    const page = ravi.page;
    const bill = saved.Ravi[2];
    await openFromDayBook(page, bill.number);
    await expect.poll(() => field(page, 'Quantity 1').inputValue()).toBe('50');
    await field(page, 'Quantity 1').fill('40');
    await dismissToasts(page);
    await page.keyboard.press('Control+a');
    await page.getByText(new RegExp(`Sales ${bill.number.replace(/\//g, '\\/')} saved`)).first().waitFor();
    bill.lines[0].qty = 40;
    Object.assign(bill, figure(bill.party, bill.lines));
    const full = await get(`/api/vouchers/${bill.id}`);
    expect(full.lines[0].qty).toBe(40);
    expect(full.total).toBe(bill.total);
    await toGateway(page);
  });

  it('a Billing operator cannot cancel from the Day Book and is told so in plain words', async () => {
    const page = ravi.page;
    await page.keyboard.press('k');
    await page.locator('table.r tbody tr').first().click();
    await dismissToasts(page);
    await page.keyboard.press('Alt+x');
    const msg = await errorToast(page);
    await shot(page, 'operator-alt-x-message');
    expect(msg).toMatch(/Owner/);
    // A Manager can cancel too (rules.ts: "Only an Owner or Manager can cancel a voucher.").
    expect(msg, 'the message should say who can cancel: the Owner or the Manager').toMatch(/Manager/);
    await toGateway(page);
  });

  it('the Manager alters an operator\'s bill (adds 2 % more discount on Parle-G) and the edit log names her', async () => {
    const page = meera.page;
    const bill = saved.Sonu[3];
    await openFromDayBook(page, bill.number);
    await expect.poll(() => field(page, 'Discount 2').inputValue()).toBe('3');
    await field(page, 'Discount 2').fill('5');
    await dismissToasts(page);
    await page.keyboard.press('Control+a');
    await page.getByText(new RegExp(`Sales ${bill.number.replace(/\//g, '\\/')} saved`)).first().waitFor();
    bill.lines[1].disc = 5;
    Object.assign(bill, figure(bill.party, bill.lines));
    const full = await get(`/api/vouchers/${bill.id}`);
    expect(full.total).toBe(bill.total);
    // The Ghee line keeps its batch and free quantity after the alteration.
    expect(full.lines[0].free_qty).toBe(1);
    expect(full.lines[0].batch_id).toBeTruthy();
    const log = await get(`/api/audit?entity=voucher&limit=500`);
    const alt = log.filter((a: any) => (a.entity_id === bill.id || a.voucher?.id === bill.id) && a.action === 'update');
    expect(alt.map((a: any) => a.user_name)).toContain('Meera');
    await toGateway(page);
  });

  it('the Owner cancels a bill from the Day Book (Alt+X); its stock goes back and it leaves the totals', async () => {
    const page = owner.page;
    const bill = saved.Ravi[6];
    const butterBefore = (await get('/api/items')).find((x: any) => x.id === items['Amul Butter 100g'].id).stock;
    await toGateway(page);
    await page.keyboard.press('k');
    const row = dayBookRow(page, bill.number);
    await row.click();
    await page.waitForTimeout(300); // a person's pace between the click and the key
    await page.keyboard.press('Alt+x');
    await expect.poll(() => page.locator('.modal').first().innerText()).toContain(`Cancel Sales ${bill.number}?`);
    await page.getByRole('button', { name: /^(Yes|Cancel voucher|OK)$/ }).first().click().catch(async () => { await page.keyboard.press('Enter'); });
    await page.getByText(`${bill.number} cancelled`).first().waitFor();
    bill.cancelled = true;
    await expect.poll(async () => (await row.innerText())).toMatch(/cancelled/);
    const full = await get(`/api/vouchers/${bill.id}`);
    expect(full.cancelled).toBeTruthy();
    const butterAfter = (await get('/api/items')).find((x: any) => x.id === items['Amul Butter 100g'].id).stock;
    expect(butterAfter - butterBefore).toBe(10);
    await toGateway(page);
  });

  // ------------------------------------------------------------------ evening
  it('evening: the Sales Overview shows exactly what the team billed, received, bought and paid today', async () => {
    const page = owner.page;
    await toGateway(page);
    await page.keyboard.press('w');
    await page.getByRole('heading', { name: /Owner/ }).waitFor();
    const cards = page.locator('.dashboard .cards').first().locator('.card');
    const sales = live('sales');
    const receipts = live('receipt');
    const purchases = live('purchase');
    const payments = live('payment');
    await expect.poll(async () => (await cards.nth(0).innerText()).replace(/\s+/g, ' ')).toBe(salesCard(sales, live('credit_note')));
    expect((await cards.nth(1).innerText()).replace(/\s+/g, ' ')).toBe(`Received ₹${formatINR(sum(receipts, 'total'))} ${receipts.length} receipt${receipts.length === 1 ? '' : 's'}`);
    expect((await cards.nth(2).innerText()).replace(/\s+/g, ' ')).toBe(`Purchases ₹${formatINR(sum(purchases, 'total'))} ${purchases.length} bill${purchases.length === 1 ? '' : 's'}`);
    expect((await cards.nth(3).innerText()).replace(/\s+/g, ' ')).toBe(`Paid out ₹${formatINR(sum(payments, 'total'))} ${payments.length} payment${payments.length === 1 ? '' : 's'}`);
    // Cash in hand = cash sales + cash receipts − cash paid.
    const cash = sum(sales.filter((v) => v.party === 'Cash'), 'total') + sum(receipts, 'total') - sum(payments, 'total');
    const cashRow = page.locator('.dashboard table.r tr').filter({ has: page.locator('td', { hasText: /^Cash$/ }) }).first();
    expect((await cashRow.innerText()).replace(/\s+/g, ' ')).toBe(`Cash ${formatINR(cash)}`);
    // Customers owe: credit bills − receipts − returns.
    const owed = sum(sales.filter((v) => v.party !== 'Cash'), 'total') - sum(receipts, 'total') - sum(live('credit_note'), 'total');
    expect(await page.getByRole('heading', { name: /Customers owe/ }).innerText()).toContain(`₹${formatINR(owed)}`);
    await shot(page, 'owner-overview-evening');
    await toGateway(page);
  });

  it('evening: the Day Book lists every voucher of the day with the right total, the cancelled one marked', async () => {
    const page = owner.page;
    await toGateway(page);
    await page.keyboard.press('k');
    const all = vouchers.filter((v) => v.date === today);
    await expect.poll(async () => page.locator('.toolbar .subtle').filter({ hasText: /vouchers/ }).first().innerText()).toBe(`${all.length} vouchers`);
    const total = sum(all.filter((v) => !v.cancelled), 'total');
    expect((await page.locator('table.r tr.total').innerText()).replace(/\s+/g, ' ')).toBe(`Total ${formatINR(total)}`);
    const cancelled = all.find((v) => v.cancelled)!;
    expect(await dayBookRow(page, cancelled.number).innerText()).toMatch(/\(cancelled\)/);
    await toGateway(page);
  });

  it('evening: Outstandings party-wise match each party\'s bills less receipts and returns', async () => {
    const page = owner.page;
    await toGateway(page);
    await page.keyboard.press('o');
    await page.locator('table[aria-label="Ageing"]').waitFor();
    await page.keyboard.press('Alt+F1');
    await page.locator('th', { hasText: 'Bills' }).first().waitFor();
    const expected: Record<string, number> = {};
    for (const v of vouchers.filter((x) => !x.cancelled && !parties[x.party]?.cash && parties[x.party])) {
      const sign = v.type === 'sales' ? 1 : -1;
      expected[v.party] = (expected[v.party] ?? 0) + sign * v.total;
    }
    const wrong: string[] = [];
    for (const [name, amt] of Object.entries(expected)) {
      const row = page.locator('table.r tbody tr').filter({ has: page.locator('td', { hasText: new RegExp(`^${name}$`) }) }).first();
      const text = (await row.locator('td').last().innerText().catch(() => 'missing')).trim();
      if (text !== formatINR(amt)) wrong.push(`${name}: screen ${text}, expected ${formatINR(amt)}`);
      const bal = (await get('/api/ledgers')).find((l: any) => l.id === parties[name].id).balance;
      if (bal !== amt) wrong.push(`${name}: ledger balance ${bal}, expected ${amt}`);
    }
    expect(wrong).toEqual([]);
    await toGateway(page);
  });

  it('evening: Stock Summary shows what is left of each item (opening + purchased − sold − free + returned)', async () => {
    const page = owner.page;
    await toGateway(page);
    await page.keyboard.press('s');
    await page.locator('table.r tr.total').waitFor();
    const wrong: string[] = [];
    for (const it of Object.values(items)) {
      let q = it.opening;
      for (const v of vouchers.filter((x) => !x.cancelled)) for (const l of v.lines) if (l.item === it.name) {
        const moved = l.qty + (l.free ?? 0);
        q += v.type === 'purchase' || v.type === 'credit_note' ? moved : v.type === 'sales' ? -moved : 0;
      }
      const row = page.locator('table.r tbody tr').filter({ has: page.locator('td', { hasText: it.name }) }).first();
      const shown = (await row.locator('td').nth(1).innerText().catch(() => 'missing')).trim();
      if (shown !== `${q} Pcs`) wrong.push(`${it.name}: screen ${shown}, expected ${q} Pcs`);
    }
    expect(wrong).toEqual([]);
    await toGateway(page);
  });

  it('evening: the Edit Log names who altered and who cancelled', async () => {
    const page = owner.page;
    await toGateway(page);
    await page.keyboard.press('Alt+g');
    await field(page, 'Go To').fill('Edit Log');
    await page.keyboard.press('Enter');
    await page.locator('table.r thead th', { hasText: 'User' }).waitFor();
    const rows = page.locator('table.r tbody tr');
    await expect.poll(() => rows.count()).toBeGreaterThan(20);
    const texts = (await rows.allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
    const has = (re: RegExp) => texts.some((t) => re.test(t));
    const esc = (s: string) => s.replace(/\//g, '\\/');
    const fails: string[] = [];
    if (!has(new RegExp(`Ravi.*${esc(saved.Ravi[2].number)}`))) fails.push(`no row with Ravi and ${saved.Ravi[2].number} (his correction)`);
    if (!has(new RegExp(`Meera.*${esc(saved.Sonu[3].number)}`))) fails.push(`no row with Meera and ${saved.Sonu[3].number} (her alteration)`);
    if (!has(new RegExp(`Owner.*${esc(saved.Ravi[6].number)}.*[Cc]ancel`))) fails.push(`no row with Owner cancelling ${saved.Ravi[6].number}`);
    if (!has(/Meera.*Kalinga Pure Ghee/)) fails.push('no row with Meera creating the Ghee item');
    if (fails.length) await shot(page, 'edit-log');
    expect(fails, texts.slice(0, 12).join('\n')).toEqual([]);
    // Nothing raw: no JSON, no "undefined" on the log.
    expect(texts.filter((t) => /undefined|\{"|\[object/.test(t))).toEqual([]);
    await toGateway(page);
  });

  it('evening: salesman-wise sales match the bills (party\'s salesman unless one was picked on the bill), net of returns', async () => {
    const page = owner.page;
    await toGateway(page);
    const expected: Record<string, number> = {};
    for (const v of vouchers.filter((x) => !x.cancelled && (x.type === 'sales' || x.type === 'credit_note'))) {
      const ledgerSm = (await get('/api/ledgers')).find((l: any) => l.id === parties[v.party].id).salesman || '';
      const sm = v.salesman || ledgerSm || '(no salesman)';
      expected[sm] = (expected[sm] ?? 0) + (v.type === 'sales' ? v.taxable : -v.taxable);
    }
    const r = await get(`/api/reports/sales-by?by=salesman&from=${today}&to=${today}`);
    const rows = (Array.isArray(r) ? r : r.rows) as any[];
    const got = Object.fromEntries(rows.map((x) => [x.name, x.value]));
    expect(got).toEqual(expected);
    await page.keyboard.press('Alt+g');
    await field(page, 'Go To').fill('Salesman-wise');
    await page.keyboard.press('Enter');
    await page.getByRole('cell', { name: 'Bikash Nayak' }).waitFor();
    for (const [name, value] of Object.entries(expected)) {
      const row = page.locator('table.r tbody tr').filter({ has: page.getByRole('cell', { name, exact: true }) }).first();
      expect(await row.innerText(), name).toContain(formatINR(value));
    }
    await toGateway(page);
  });

  it('evening: GSTR-1 for this month counts today\'s bills: B2B, B2C, IGST, the credit note and the cancelled bill', async () => {
    const page = owner.page;
    await toGateway(page);
    const sales = live('sales');
    const b2b = sales.filter((v) => parties[v.party].gstin);
    const b2c = sales.filter((v) => !parties[v.party].gstin);
    const g1 = await get(`/api/gst/gstr1?period=${today.slice(0, 7)}`);
    const sec = (key: string) => (g1.sections as any[]).find((s) => s.key === key);
    expect(sec('b2b')?.count, 'B2B invoices').toBe(b2b.length);
    const b2bTax = (g1.sections as any[]).find((s) => s.key === 'b2b');
    const igstWant = sum(b2b, 'igst');
    const cgstWant = sum(b2b, 'cgst');
    if (b2bTax.igst !== undefined) { expect(b2bTax.igst).toBe(igstWant); expect(b2bTax.cgst).toBe(cgstWant); }
    // B2C small bills go in one summary by rate; every one of today's B2C bills is in it.
    const b2cs = sec('b2cs');
    const inB2cs = new Set((b2cs?.vouchers ?? []).map((v: any) => v.number));
    expect(b2c.filter((v) => !inB2cs.has(v.number)).map((v) => v.number), 'B2C bills missing from B2C small').toEqual([]);
    expect(g1.cancelled.map((v: any) => v.number)).toEqual([saved.Ravi[6].number]);
    // The credit note is to an unregistered small buyer: in the B2C summary as a minus, or CDNUR; it must be somewhere.
    const cnNo = live('credit_note')[0].number;
    expect(JSON.stringify(g1.sections), 'the credit note is in GSTR-1').toContain(cnNo);
    // The screen: the GST screen opens on last month; Shift+F2 goes to this month.
    await page.keyboard.press('g');
    const monthName = new Date(`${today}T00:00:00`).toLocaleDateString('en-IN', { month: 'long' });
    const lastMonth = new Date(`${today.slice(0, 7)}-01T00:00:00`);
    lastMonth.setDate(0);
    const lastName = lastMonth.toLocaleDateString('en-IN', { month: 'long' });
    // Shift+F2 is "next month": pressed only once the screen is up on last month and its keys are ready (on a slow
    // machine a key pressed earlier reaches the screen before and is lost).
    await expect.poll(async () => page.locator('.titlebar').innerText()).toMatch(new RegExp(`GST Returns[\\s\\S]*${lastName}`));
    await page.getByText('Next month').filter({ visible: true }).first().waitFor();
    await page.keyboard.press('Shift+F2');
    await expect.poll(async () => page.locator('.titlebar').innerText()).toMatch(new RegExp(monthName));
    const b2bRow = page.locator('tr').filter({ hasText: /B2B/ }).first();
    await b2bRow.waitFor();
    expect(await b2bRow.innerText()).toContain(String(b2b.length));
    await shot(page, 'gstr1-today');
    await toGateway(page);
  });

  // ------------------------------------------------------------------ the next days
  it('an operator may bill 2 days back (F2) and the bill keeps that date', async () => {
    const page = ravi.page;
    await toGateway(page);
    const d = addDays(today, -2);
    await setWorkDate(page, d);
    await page.keyboard.press('F8');
    expect(await field(page, 'Date').inputValue()).toBe(ddmmyy(d));
    const r = await typeSale(ravi, { party: 'Jagannath Kirana', lines: [{ item: 'Parle-G Biscuit 100g', qty: 10 }] });
    expect(r.error).toBe('');
    record(ravi, { party: 'Jagannath Kirana', lines: [{ item: 'Parle-G Biscuit 100g', qty: 10 }] }, r.number, 'sales', d);
    const row = (await get(`/api/reports/day-book?from=${d}&to=${d}`)).find((v: any) => v.number === r.number);
    expect(row?.date).toBe(d);
    await toGateway(page);
  });

  it('an operator is stopped at 5 days back with a plain message, and nothing is saved', async () => {
    const page = ravi.page;
    const d = addDays(today, -5);
    await setWorkDate(page, d);
    await page.keyboard.press('F8');
    const before = (await get(`/api/reports/day-book?from=${d}&to=${d}`)).length;
    const r = await typeSale(ravi, { party: 'Lingaraj Traders', lines: [{ item: 'Tata Tea Premium 250g', qty: 2 }] });
    expect(r.number).toBe('');
    expect(r.error).toMatch(/last 3 days/);
    expect(r.error).not.toMatch(/undefined|\{|Error:/);
    expect((await get(`/api/reports/day-book?from=${d}&to=${d}`)).length).toBe(before);
    await shot(page, 'operator-5-days-back');
    await toGateway(page);
    await setWorkDate(page, today);
  });

  let oldBill: Vch;
  it('the Owner enters a late bill 5 days back; the operator cannot alter it, the Manager can', async () => {
    const d = addDays(today, -5);
    await toGateway(owner.page);
    await setWorkDate(owner.page, d);
    await owner.page.keyboard.press('F8');
    const plan = { party: 'Lingaraj Traders', lines: [{ item: 'Tata Tea Premium 250g', qty: 5 }] };
    const r = await typeSale(owner, plan);
    expect(r.error).toBe('');
    oldBill = record(owner, plan, r.number, 'sales', d);
    oldBill.id = (await get(`/api/reports/day-book?from=${d}&to=${d}`)).find((v: any) => v.number === r.number).id;
    await toGateway(owner.page);
    await setWorkDate(owner.page, today);

    // Ravi opens it (Day Book on that date) and tries to change the quantity.
    await setWorkDate(ravi.page, d);
    await openFromDayBook(ravi.page, oldBill.number);
    await expect.poll(() => field(ravi.page, 'Quantity 1').inputValue()).toBe('5');
    await field(ravi.page, 'Quantity 1').fill('6');
    await dismissToasts(ravi.page);
    await ravi.page.keyboard.press('Control+a');
    const msg = await errorToast(ravi.page);
    expect(msg).toMatch(/last 3 days/);
    expect((await get(`/api/vouchers/${oldBill.id}`)).lines[0].qty).toBe(5);
    await toGateway(ravi.page);
    await setWorkDate(ravi.page, today);

    // Meera fixes it.
    await setWorkDate(meera.page, d);
    await openFromDayBook(meera.page, oldBill.number);
    await expect.poll(() => field(meera.page, 'Quantity 1').inputValue()).toBe('5');
    await field(meera.page, 'Quantity 1').fill('6');
    await dismissToasts(meera.page);
    await meera.page.keyboard.press('Control+a');
    await meera.page.getByText(new RegExp(`Sales ${oldBill.number.replace(/\//g, '\\/')} saved`)).first().waitFor();
    expect((await get(`/api/vouchers/${oldBill.id}`)).lines[0].qty).toBe(6);
    oldBill.lines[0].qty = 6;
    Object.assign(oldBill, figure(oldBill.party, oldBill.lines));
    await toGateway(meera.page);
    await setWorkDate(meera.page, today);
  });

  it('an operator cannot move a today bill to an old date by typing the Date on the alteration', async () => {
    const page = sonu.page;
    const bill = saved.Sonu[9];
    await openFromDayBook(page, bill.number);
    await expect.poll(() => field(page, 'Date').inputValue()).toBe(ddmmyy(today));
    await field(page, 'Date').fill(ddmmyy(addDays(today, -6)));
    await dismissToasts(page);
    await page.keyboard.press('Control+a');
    expect(await errorToast(page)).toMatch(/last 3 days/);
    expect((await get(`/api/vouchers/${bill.id}`)).date).toBe(today);
    await toGateway(page);
  });

  for (const who of ['Owner', 'Meera', 'Ravi'] as const) {
    it(`${who}: Print (Ctrl+P) opens the bill and WhatsApp (Ctrl+Alt+W) opens the chat, without errors`, async () => {
      const p = who === 'Owner' ? owner : who === 'Meera' ? meera : ravi;
      const page = p.page;
      const bill = saved.Ravi[0];
      await openFromDayBook(page, bill.number);
      await expect.poll(() => field(page, 'Quantity 1').inputValue()).toBe('240');
      const errsBefore = p.errors.length;
      const [printWin] = await Promise.all([p.ctx.waitForEvent('page'), page.keyboard.press('Control+p')]);
      await printWin.waitForURL(/\/api\/vouchers\/\d+\/print/);
      await printWin.waitForLoadState();
      const text = await printWin.locator('body').innerText();
      expect(text).toContain(bill.number);
      expect(text).toContain('Maa Tarini Stores');
      expect(text).toContain(formatINR(bill.total));
      expect(text).not.toMatch(/undefined|NaN|\[object/);
      await printWin.close();
      const [waWin] = await Promise.all([p.ctx.waitForEvent('page'), page.keyboard.press('Control+Alt+w')]);
      await waWin.waitForURL(/whatsapp|wa\.me/, { timeout: 10_000 });
      const url = decodeURIComponent(waWin.url());
      expect(url).toContain('9437100001');
      expect(url).toContain(bill.number);
      await waWin.close();
      expect(await errorToast(page, 1000)).toBe('');
      expect(p.errors.slice(errsBefore)).toEqual([]);
      await toGateway(page);
    });
  }

  it('the Owner\'s open Sales Overview updates by itself when a counter bill is saved on another PC; this month includes the late bills', async () => {
    const page = owner.page;
    await toGateway(page);
    await page.keyboard.press('w');
    const cards = page.locator('.dashboard .cards').first().locator('.card');
    await expect.poll(async () => (await cards.nth(0).innerText()).replace(/\s+/g, ' ')).toBe(salesCard(live('sales'), live('credit_note')));
    // Sonu bills a walk-in customer on his PC while the Owner just watches the screen.
    await toGateway(sonu.page);
    await sonu.page.keyboard.press('F8');
    const plan = { party: 'Cash', lines: [{ item: 'Dettol Soap 75g', qty: 3 }] };
    const r = await typeSale(sonu, plan);
    expect(r.error).toBe('');
    record(sonu, plan, r.number);
    await toGateway(sonu.page);
    await expect.poll(async () => (await cards.nth(0).innerText()).replace(/\s+/g, ' '), { timeout: 20_000, message: 'the Owner sees the new bill without reopening the screen' })
      .toBe(salesCard(live('sales'), live('credit_note')));
    const month = today.slice(0, 7);
    const monthSales = vouchers.filter((v) => v.type === 'sales' && !v.cancelled && v.date.startsWith(month));
    const monthCard = page.locator('.dashboard .cards').nth(1).locator('.card').first();
    const monthReturns = vouchers.filter((v) => v.type === 'credit_note' && !v.cancelled && v.date.startsWith(month));
    expect((await monthCard.innerText()).replace(/\s+/g, ' ')).toBe(salesCard(monthSales, monthReturns));
    await toGateway(page);
  });

  it('a Billing operator cannot reach the Edit Log (Go To) or read it through the server', async () => {
    const page = ravi.page;
    await toGateway(page);
    await page.keyboard.press('Alt+g');
    await field(page, 'Go To').fill('Edit Log');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(500);
    expect(await page.locator('table.r thead th', { hasText: 'User' }).count(), 'no Edit Log for an operator').toBe(0);
    const raviApi = await loginApi('Ravi', 'Ravi-pass-123');
    expect((await api(raviApi, 'GET', '/api/audit')).status).toBe(403);
    expect((await api(raviApi, 'POST', `/api/vouchers/${saved.Ravi[0].id}/cancel`)).status).toBe(403);
    await toGateway(page);
  });

  it('the Day Book cancels the row the person just clicked, even when Alt+X follows the click at once', async () => {
    const page = owner.page;
    await toGateway(page);
    await page.keyboard.press('k');
    const target = saved.Sonu[5].number;
    const row = dayBookRow(page, target);
    await row.click();
    await page.keyboard.press('Alt+x');
    const text = await page.locator('.modal').first().innerText();
    await shot(page, 'daybook-alt-x-wrong-row');
    await page.getByRole('button', { name: /^No/ }).click();
    expect(text.split('\n')[0], 'the confirmation names the highlighted bill').toBe(`Cancel Sales ${target}?`);
    await toGateway(page);
  });

  it('the books still reconcile after the next days: each party\'s ledger balance and the stock', async () => {
    const wrong: string[] = [];
    const ledgers = await get('/api/ledgers');
    const exp: Record<string, number> = {};
    for (const v of vouchers.filter((x) => !x.cancelled && parties[x.party] && !parties[x.party].cash)) exp[v.party] = (exp[v.party] ?? 0) + (v.type === 'sales' ? v.total : -v.total);
    for (const [n, a] of Object.entries(exp)) { const b = ledgers.find((l: any) => l.id === parties[n].id).balance; if (b !== a) wrong.push(`${n}: ${b} vs ${a}`); }
    const its = await get('/api/items');
    for (const it of Object.values(items)) {
      let q = it.opening;
      for (const v of vouchers.filter((x) => !x.cancelled)) for (const l of v.lines) if (l.item === it.name) q += (v.type === 'sales' ? -1 : 1) * (l.qty + (l.free ?? 0));
      const s = its.find((x: any) => x.id === it.id).stock;
      if (s !== q) wrong.push(`${it.name}: stock ${s} vs ${q}`);
    }
    expect(wrong).toEqual([]);
  });

  it('no page crashed or logged an error for anyone during the day', async () => {
    const all = people.flatMap((p) => p.errors.map((e) => `${p.name}: ${e}`));
    expect(all).toEqual([]);
    // Nothing on screen said "main PC", "Desktop" or showed a raw error.
    for (const p of people) {
      const body = await p.page.locator('body').innerText();
      expect(body, p.name).not.toMatch(/main PC|Stockwell Desktop|undefined|\[object Object\]/);
    }
  });
});
