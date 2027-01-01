// Final round: every screen opened by keyboard only, as Tally staff do, with a screenshot, axe-core and a
// focus check on each. Run: npx vitest run --mode cloud tests/agents/final/screens/walk.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { startServer, type TestServer } from '../../../e2e/server';
import { axe, collectErrors, field, focusState, gateway, home, newPage, openApp, rawText, seed, shot, title, writeJson, type AxeHit } from './helpers';

let srv: TestServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];
const axeHits: AxeHit[] = [];
type Visit = { name: string; keys: string[]; title: string; focus: string; focusVisible: boolean; raw: string[]; crashed: boolean; errors: string[] };
const visits: Visit[] = [];

// [file name, keys from the Gateway, title expected]
const WALK: [string, string[], RegExp][] = [
  ['gateway', [], /Gateway of Stockwell/],
  ['create', ['c'], /^Create$/], ['create-ledger', ['c', 'l'], /Ledger/], ['create-group', ['c', 'g'], /Group/], ['create-item', ['c', 'i'], /Stock Item/],
  ['create-stockgroup', ['c', 's'], /Stock Group/], ['create-unit', ['c', 'u'], /Unit/], ['create-godown', ['c', 'd'], /Godown/], ['create-salesman', ['c', 'm'], /Salesman/],
  ['alter', ['a'], /^Alter$/], ['alter-group', ['a', 'g'], /Masters|Group/], ['alter-ledger', ['a', 'l'], /Masters|Ledger/], ['alter-stockgroup', ['a', 's'], /Masters|Stock Group/],
  ['alter-item', ['a', 'i'], /Masters|Item/], ['alter-unit', ['a', 'u'], /Masters|Unit/], ['alter-gstrate', ['a', 't'], /GST/], ['alter-godowns', ['a', 'd'], /Godown/], ['alter-salesmen', ['a', 'm'], /Salesm/],
  ['chart-of-accounts', ['h'], /Masters|Chart/], ['vouchers', ['v'], /Sales/], ['day-book', ['k'], /Day Book/], ['select-company', ['t'], /Select Company/],
  ['import-tally', ['i'], /Import/], ['export-tally', ['x'], /Export/], ['backup', ['u'], /Backup/], ['sales-overview', ['w'], /Sales Overview/],
  ['balance-sheet', ['b'], /Balance Sheet/], ['profit-loss', ['p'], /Profit/], ['stock-summary', ['s'], /Stock Summary/], ['outstandings', ['o'], /Outstanding|Bills Receivable/],
  ['alerts', ['l'], /Alerts/], ['gst', ['g'], /GST/], ['more-reports', ['d'], /Display More Reports/], ['company-settings', ['y'], /Company/],
  ['dmr-trial-balance', ['d', 't'], /Trial Balance/], ['dmr-day-book', ['d', 'd'], /Day Book/], ['dmr-ledger', ['d', 'l'], /Masters|Ledger/], ['dmr-cash-bank', ['d', 'h'], /Masters|Cash|Bank/],
  ['dmr-receivables', ['d', 'r'], /Outstanding|Bills Receivable/], ['dmr-payables', ['d', 'p'], /Outstanding|Bills Payable/], ['dmr-sales-register', ['d', 'i'], /Register/], ['dmr-purchase-register', ['d', 'u'], /Register/],
  ['dmr-sales-analysis', ['d', 'y'], /Sales Analysis|Sales by/], ['dmr-pdc', ['d', 'q'], /Post-dated|PDC|Cheque/], ['dmr-bank-reco', ['d', 'k'], /Bank Reco/], ['dmr-stock-summary', ['d', 's'], /Stock Summary/],
  ['dmr-godown-summary', ['d', 'w'], /Godown/], ['dmr-expiry', ['d', 'e'], /Alerts/], ['dmr-scheme-claims', ['d', 'c'], /Scheme/], ['dmr-pending-orders', ['d', 'o'], /Pending|Orders/],
  ['dmr-gst', ['d', 'g'], /GST/], ['dmr-gstr2b', ['d', '2'], /2B/], ['dmr-tds', ['d', 'x'], /TDS|Tax Deducted/], ['dmr-edit-log', ['d', 'a'], /Edit Log/],
  ['key-f3-company', ['F3'], /Company/], ['key-f4-contra', ['F4'], /Contra/], ['key-f5-payment', ['F5'], /Payment/], ['key-f6-receipt', ['F6'], /Receipt/],
  ['key-f7-journal', ['F7'], /Journal/], ['key-f8-sales', ['F8'], /Sales/], ['key-f9-purchase', ['F9'], /Purchase/], ['key-f10-other', ['F10'], /Voucher Type/],
  ['key-f11-features', ['F11'], /Feature/], ['key-altf6-credit-note', ['Alt+F6'], /Credit Note/], ['key-altf5-debit-note', ['Alt+F5'], /Debit Note/],
  ['key-altf7-stock-journal', ['Alt+F7'], /Stock Journal/], ['key-ctrlf7-physical', ['Control+F7'], /Physical Stock/], ['key-altf8-delivery-note', ['Alt+F8'], /Delivery Note/],
  ['key-altf9-receipt-note', ['Alt+F9'], /Receipt Note/], ['key-ctrlf8-sales-order', ['Control+F8'], /Sales Order/], ['key-ctrlf9-purchase-order', ['Control+F9'], /Purchase Order/],
  ['key-ctrlf6-rejection-in', ['Control+F6'], /Rejection In/], ['key-ctrlf5-rejection-out', ['Control+F5'], /Rejection Out/],
  ['key-altg-goto', ['Alt+g'], /Go To/], ['key-altf3-companies', ['Alt+F3'], /Select Company/],
];

async function press(keys: string[]) {
  for (const k of keys) { await page.keyboard.press(k); await page.waitForTimeout(220); }
}

describe('Every screen by keyboard: opens, looks right, passes axe, keeps a visible cursor', () => {
  beforeAll(async () => {
    srv = await startServer({ name: 'final-walk', company: 'Utkal Distributors' });
    await seed(srv);
    browser = await chromium.launch();
    ({ page } = await newPage(browser, srv));
    collectErrors(page, errors);
    await openApp(page, srv);
  }, 180_000);
  afterAll(async () => {
    writeJson('walk-visits', visits); writeJson('walk-axe', axeHits);
    await browser?.close(); await srv?.close();
  });

  it('walks every Gateway, Alter, Create, Display More Reports and function-key screen', async () => {
    for (const [name, keys, want] of WALK) {
      await home(page);
      const before = errors.length;
      await press(keys);
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.waitForTimeout(500);
      const t = (await title(page).innerText()).trim();
      const crashed = await page.getByText('Saved vouchers are safe. What was being typed').count() > 0;
      const f = await focusState(page);
      await shot(page, `${String(visits.length + 1).padStart(2, '0')}-${name}`);
      await axe(page, name, axeHits);
      visits.push({ name, keys, title: t, focus: f.where, focusVisible: f.visible, raw: await rawText(page), crashed, errors: errors.slice(before) });
      if (!want.test(t)) visits[visits.length - 1].title += `  (wanted ${want})`;
    }
    const wrong = visits.filter((v) => /wanted/.test(v.title) || v.crashed);
    expect(wrong.map((v) => `${v.name}: ${v.title}${v.crashed ? ' CRASHED' : ''}`)).toEqual([]);
  }, 600_000);

  it('never shows raw text (undefined, NaN, [object Object]) on any screen', () => {
    expect(visits.filter((v) => v.raw.length).map((v) => `${v.name}: ${v.raw.join(',')}`)).toEqual([]);
  });

  it('has no page errors or console errors on any screen', () => {
    expect(visits.filter((v) => v.errors.length).map((v) => `${v.name}: ${v.errors.join(' | ')}`)).toEqual([]);
  });

  it('puts the keyboard cursor somewhere visible on every screen as it opens', () => {
    expect(visits.filter((v) => !v.focusVisible).map((v) => `${v.name}: focus on ${v.focus}`)).toEqual([]);
  });

  it('gives the keyboard focus to an element on every screen (menus included), so screen readers follow the cursor', () => {
    expect(visits.filter((v) => v.focus.startsWith('body')).map((v) => `${v.name}: ${v.focus}`)).toEqual([]);
  });

  it('has no serious or critical axe-core (WCAG 2.1 AA) violations on any screen', () => {
    const bad = axeHits.filter((h) => h.impact === 'serious' || h.impact === 'critical');
    const byRule = new Map<string, string[]>();
    for (const h of bad) byRule.set(`${h.id} (${h.impact}): ${h.help}`, [...(byRule.get(`${h.id} (${h.impact}): ${h.help}`) ?? []), h.screen]);
    expect([...byRule].map(([k, v]) => `${k} — on ${v.length} screens, e.g. ${v.slice(0, 4).join(', ')}`)).toEqual([]);
  });

  it('F2 opens the date box and takes Tally-style dates (1-4, 01/04/26, 31.3, 5)', async () => {
    await home(page);
    // The working date the test found (today), put back at the end: later tests read the books as on it.
    const before = /Date: (\S+)/.exec(await page.locator('.topbar .date').innerText())![1];
    const results: string[] = [];
    // A bare day number is that day in the working date's month and year (the date box follows Tally).
    const thisMonth = before.split('-').slice(1).join('-');
    for (const [typed, want] of [['5', `5-${thisMonth}`], ['1-4', '1-Apr-26'], ['01/04/26', '1-Apr-26'], ['25.12.2026', '25-Dec-26'], ['31.3', '31-Mar-27'], ['1 apr', '1-Apr-26'], ['31-2-27', 'refused']]) {
      await page.keyboard.press('F2');
      const box = page.locator('.modal input.f').first();
      await box.waitFor();
      if (results.length === 0) { await shot(page, 'z-f2-date'); await axe(page, 'f2-date-box', axeHits); }
      await box.fill(typed);
      await box.press('Enter');
      await page.waitForTimeout(200);
      const err = await page.locator('.modal .hint').filter({ visible: true }).innerText().catch(() => '');
      if (await page.locator('.modal input.f').count()) { if (want !== 'refused') results.push(`${typed}: refused (${err})`); await page.keyboard.press('Escape'); continue; }
      if (want === 'refused') { results.push(`${typed}: accepted, wanted a refusal`); continue; }
      const shown = await page.locator('.topbar .date').innerText();
      if (!shown.includes(want)) results.push(`${typed}: shows "${shown}", wanted ${want}`);
    }
    // back to the working date it had (it was "25-12-26", right only on the day the test was written)
    await page.keyboard.press('F2'); await page.locator('.modal input.f').fill(before); await page.keyboard.press('Enter');
    await expect.poll(() => page.locator('.topbar .date').innerText()).toContain(before);
    expect(results).toEqual([]);
  }, 60_000);

  it('Ctrl+K (Ask Stockwell), Ctrl+N (calculator) and Alt+G open with the cursor in them, and Esc returns the cursor to the Gateway', async () => {
    const out: string[] = [];
    for (const [key, name] of [['Control+k', 'ask'], ['Control+n', 'calculator'], ['Alt+g', 'goto']] as const) {
      await home(page);
      await page.keyboard.press(key);
      await page.waitForTimeout(500);
      const f = await focusState(page);
      await shot(page, `z-${name}`);
      await axe(page, `${name}-panel`, axeHits);
      if (f.where === 'body' || !f.visible) out.push(`${name}: cursor on ${f.where}`);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
      if (!(await gateway(page).isVisible())) out.push(`${name}: Esc did not come back to the Gateway`);
      const g = await focusState(page);
      if (g.where === 'body') out.push(`${name}: after Esc the cursor is lost (on body)`);
    }
    expect(out).toEqual([]);
  }, 60_000);

  it('Go To finds a screen by a few typed letters, as TallyPrime\'s Alt+G does ("trial", "ledger vou", "gstr")', async () => {
    const out: string[] = [];
    for (const [q, want] of [['trial', /Trial Balance/], ['ledger vou', /Ledger|Masters/], ['day', /Day Book/], ['stock sum', /Stock Summary/], ['credit', /Credit Note/], ['users', /Users/]] as const) {
      await home(page);
      await page.keyboard.press('Alt+g');
      await field(page, 'Go To').fill(q);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(400);
      const t = (await title(page).innerText()).trim();
      if (!want.test(t)) out.push(`"${q}" opened "${t}"`);
    }
    expect(out).toEqual([]);
  }, 60_000);

  it('Ledger report: Display More Reports → Ledger → Enter on a party opens its vouchers; Esc comes back with the cursor on the list', async () => {
    await home(page);
    await press(['d', 'l']);
    await page.keyboard.type('Ramesh');
    await page.waitForTimeout(300);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(700);
    const t = (await title(page).innerText()).trim();
    await shot(page, 'z-ledger-vouchers');
    await axe(page, 'ledger-vouchers', axeHits);
    expect(t).toMatch(/Ledger Vouchers|Ramesh/);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    const f = await focusState(page);
    expect(f.where).not.toBe('body');
  }, 60_000);

  it('Trial Balance → Enter on a group drills down, Alt+F1 shows detail, and Esc steps back one level (Tally drill-down)', async () => {
    await home(page);
    await press(['d', 't']);
    await page.waitForTimeout(600);
    const before = (await title(page).innerText()).trim();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(600);
    const after = (await title(page).innerText()).trim();
    await shot(page, 'z-tb-drill');
    expect(after).not.toBe(before);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    expect((await title(page).innerText()).trim()).toBe(before);
  }, 60_000);
});
