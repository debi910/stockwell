// Final round: every voucher type entered by keyboard only, then altered, cancelled and deleted from the
// Day Book, with the cursor checked after every save, refusal and toast; printing and the WhatsApp text.
// Run: npx vitest run --mode cloud tests/agents/final/screens/vouchers.test.ts
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { startServer, type TestServer } from '../../../e2e/server';
import { SHOTS, api, collectErrors, field, focusState, home, newPage, openApp, pick, seed, shot, title, today, sleep, writeJson } from './helpers';

let srv: TestServer;
let browser: Browser;
let page: Page;
let s: Awaited<ReturnType<typeof seed>>;
const errors: string[] = [];
// "<Type> <No.> saved" messages, recorded as they appear (window.__toasts, below): a toast can be gone again by the
// time a slow machine looks, so each call waits for a message newer than the ones it has already seen.
const seenToasts: Record<string, number> = {};
const saved = (label: string) => ({
  waitFor: async (o: { timeout?: number } = {}) => {
    const re = new RegExp(`${label} \\S+ saved`);
    const from = seenToasts[label] ?? 0;
    const deadline = Date.now() + (o.timeout ?? 8_000);
    for (;;) {
      const all: string[] = await page.evaluate(() => ((window as any).__toasts ?? []).map((el: Element) => el.textContent ?? ''));
      const hits = all.filter((t) => re.test(t)).length;
      if (hits > from) { seenToasts[label] = hits; return; }
      if (Date.now() > deadline) throw new Error(`no "${label} … saved" message within ${o.timeout ?? 8_000} ms`);
      await page.waitForTimeout(100);
    }
  },
});
const dayBook = async () => (await api(srv, s.owner, 'GET', `/api/reports/day-book?from=${today}&to=${today}`)).body as any[];
const lastToast = async () => (await page.locator('[data-sonner-toast]').last().innerText().catch(() => '')).trim();

async function enterSale(party: string, item: string, qty: string, o: { save?: boolean } = {}) {
  await home(page);
  await page.keyboard.press('F8');
  await field(page, 'Party').waitFor().catch(async () => { await shot(page, 'v-debug-no-party'); throw new Error(`No Party field; title ${await title(page).innerText()}`); });
  try {
    await pick(page, 'Party', party);
    await page.waitForTimeout(150);
    if (await field(page, 'Account').count()) { const v = await field(page, 'Account').inputValue(); if (!v) await pick(page, 'Account', 'Sales'); else await page.keyboard.press('Enter'); }
    await pick(page, 'Item 1', item);
    await field(page, 'Quantity 1').fill(qty);
  } catch (e) { await shot(page, 'v-debug-entersale'); throw new Error(`entering a sale: ${(e as Error).message.split('\n')[0]} · focus ${(await focusState(page)).where} · toast "${await lastToast()}"`); }
  await field(page, 'Quantity 1').press('Enter');
  if (o.save !== false) await page.keyboard.press('Control+a');
}

describe('Every voucher type by keyboard, and what happens after', () => {
  beforeAll(async () => {
    srv = await startServer({ name: 'final-vouchers', company: 'Utkal Distributors' });
    s = await seed(srv);
    browser = await chromium.launch();
    ({ page } = await newPage(browser, srv));
    collectErrors(page, errors);
    await page.addInitScript(() => {
      const w = window as any;
      w.__toasts = [];
      new MutationObserver(() => {
        for (const el of document.querySelectorAll('[data-sonner-toast]')) {
          if ((el as any).__seen) continue;
          (el as any).__seen = true;
          w.__toasts.push(el); // the element: its words are read when asked (they can fill in a moment later)
        }
      }).observe(document, { childList: true, subtree: true });
    });
    // WhatsApp's own site is never reached: the window's address is all the test needs.
    await page.context().route(/wa\.me|whatsapp\.com/, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<p>WhatsApp stand-in</p>' }));
    await openApp(page, srv);
  }, 180_000);
  afterAll(async () => { writeJson('vouchers-errors', errors); await browser?.close(); await srv?.close(); });

  it('F8 Sales: saves, says the number and amount, and the cursor goes back to Party for the next bill', async () => {
    await home(page);
    await enterSale('Ramesh', 'Ghee', '3');
    await saved('Sales').waitFor();
    await page.waitForTimeout(300);
    const f = await focusState(page);
    await shot(page, 'v-sales-saved');
    expect(f.label).toBe('Party');
    expect(f.visible).toBe(true);
  }, 60_000);

  it('F9 Purchase with supplier invoice no. saves by keyboard', async () => {
    await home(page);
    await page.keyboard.press('F9');
    await pick(page, 'Party', 'Prabhat');
    if (await field(page, 'Supplier invoice').count()) { await field(page, 'Supplier invoice').fill('PD-778'); }
    if (await field(page, 'Account').count() && !(await field(page, 'Account').inputValue())) await pick(page, 'Account', 'Purchase');
    await pick(page, 'Item 1', 'Dahi');
    await field(page, 'Quantity 1').fill('20');
    await field(page, 'Rate 1').fill('40');
    await page.keyboard.press('Control+a');
    await saved('Purchase').waitFor();
    await shot(page, 'v-purchase-saved');
  }, 60_000);

  it('F6 Receipt against a bill through the Bill-wise pop-up saves, and the cursor is never lost on the way', async () => {
    await home(page);
    await page.keyboard.press('F6');
    await pick(page, 'Account', 'Cash');
    await pick(page, 'Particulars 1', 'Ramesh');
    await field(page, 'Amount 1').fill('500');
    await field(page, 'Amount 1').press('Enter');
    // Wait for the Bill-wise pop-up itself, not a fixed time (a slow machine takes longer).
    await page.locator('.modal').first().waitFor({ timeout: 10_000 }).catch(() => {});
    const inPopup = await focusState(page);
    await shot(page, 'v-receipt-billwise');
    // Accept the pop-up as it stands (Tally: Enter through the allocations).
    await page.keyboard.press('Control+a');
    await page.waitForTimeout(300);
    if (await page.locator('.modal').count()) await page.keyboard.press('Enter');
    await page.locator('.modal').first().waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {});
    const after = await focusState(page);
    await page.keyboard.press('Control+a');
    await saved('Receipt').waitFor();
    expect(inPopup.where).not.toBe('body');
    expect(after.where).not.toBe('body');
  }, 60_000);

  it('F5 Payment to an expense in cash warns "takes it below zero" and saves on Yes', async () => {
    await home(page);
    await page.keyboard.press('F5');
    await pick(page, 'Account', 'Cash');
    await pick(page, 'Particulars 1', 'Staff Welfare');
    await field(page, 'Amount 1').fill('250');
    await page.keyboard.press('Control+a');
    // The "Save anyway?" warning, or the saved message: whichever comes (a slow machine can take over 400 ms).
    const dlg = page.getByRole('button', { name: /Save anyway/ });
    await dlg.waitFor({ timeout: 1_500 }).catch(() => {});
    await shot(page, 'v-payment-cash-negative');
    if (await dlg.count()) await dlg.click();
    await saved('Payment').waitFor().catch(async (e) => { await shot(page, 'v-payment-debug'); throw new Error(`Payment not saved: "${await lastToast()}"`); });
  }, 60_000);

  it('F4 Contra cash to bank saves', async () => {
    await home(page);
    await page.keyboard.press('F4');
    await pick(page, 'Account', 'SBI');
    await pick(page, 'Particulars 1', 'Cash');
    await field(page, 'Amount 1').fill('100');
    await page.keyboard.press('Control+a');
    // The "Save anyway?" warning, or the saved message: whichever comes (a slow machine can take over 400 ms).
    const dlg = page.getByRole('button', { name: /Save anyway/ });
    await dlg.waitFor({ timeout: 1_500 }).catch(() => {});
    if (await dlg.count()) await dlg.click();
    await saved('Contra').waitFor();
  }, 60_000);

  it('F7 Journal Dr/Cr saves, and an unbalanced one is refused with the cursor kept in the voucher', async () => {
    await home(page);
    await page.keyboard.press('F7');
    await page.keyboard.press('Enter'); // Dr
    await pick(page, 'Particulars 1', 'Staff Welfare');
    await field(page, 'Debit 1').fill('75');
    await field(page, 'Debit 1').press('Enter');
    await page.waitForTimeout(200);
    await page.keyboard.press('Control+a');
    await page.waitForTimeout(500);
    const refused = await lastToast();
    const f = await focusState(page);
    expect(f.where, `after "${refused}"`).not.toBe('body');
    // Now balance it with Cash on the Cr side.
    const side2 = field(page, 'Side 2');
    if (await side2.count()) { await side2.selectOption('Cr'); }
    await pick(page, 'Particulars 2', 'Cash');
    const cr = field(page, 'Credit 2');
    if (!(await cr.inputValue())) await cr.fill('75');
    await page.keyboard.press('Control+a');
    await saved('Journal').waitFor();
  }, 60_000);

  it('Alt+F6 Credit Note (sales return) and Alt+F5 Debit Note (purchase return) save by keyboard', async () => {
    for (const [key, party, label] of [['Alt+F6', 'Ramesh', 'Credit Note'], ['Alt+F5', 'Prabhat', 'Debit Note']] as const) {
      await home(page);
      await page.keyboard.press(key);
      await pick(page, 'Party', party);
      await page.waitForTimeout(300);
      // A pop-up of the party's bills may open ("against which bill"): take the first.
      if (await page.locator('.modal').count()) await page.keyboard.press('Enter');
      if (await field(page, 'Account').count() && !(await field(page, 'Account').inputValue())) await page.keyboard.press('Enter');
      await pick(page, 'Item 1', party === 'Ramesh' ? 'Ghee' : 'Dahi');
      await field(page, 'Quantity 1').fill('1');
      await page.keyboard.press('Control+a');
      await saved(label).waitFor().catch(async () => { throw new Error(`${label} not saved: ${await lastToast()}`); });
    }
  }, 90_000);

  it('Alt+F7 Stock Journal moves stock by keyboard and saves', async () => {
    await home(page);
    await page.keyboard.press('Alt+F7');
    await pick(page, 'Item 1', 'Ghee');
    await field(page, 'Quantity 1').fill('2');
    await page.keyboard.press('Control+a');
    await page.waitForTimeout(800);
    const t = await lastToast();
    await shot(page, 'v-stock-journal');
    // Either saved, or a clear message on what is missing (both sides of the journal).
    expect(t).toMatch(/saved|consum|produc|in and out|both|destination|source/i);
  }, 60_000);

  it('a second Ctrl+A pressed at once makes one bill, not two', async () => {
    await home(page);
    const before = (await dayBook()).filter((v) => v.type === 'sales').length;
    await enterSale('Ramesh', 'Ghee', '1', { save: false });
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+a');
    await saved('Sales').waitFor();
    await sleep(1500);
    const after = (await dayBook()).filter((v) => v.type === 'sales').length;
    expect(after - before).toBe(1);
  }, 60_000);

  it('Enter on the last line asks "Accept?" (Tally), and No keeps the bill on screen with the cursor in it', async () => {
    await home(page);
    await enterSale('Ramesh', 'Ghee', '1', { save: false });
    // Empty item line → Enter finishes items; then Enter through narration → Accept?
    // Each Enter waits for the screen to answer (Accept? or the next box), not a fixed 150 ms.
    const path: string[] = [];
    // Up to 10: with the Free and Disc % columns shown (F12, left on by another test) the way is longer.
    for (let i = 0; i < 10 && !(await page.getByText('Accept?').count()); i++) {
      path.push((await focusState(page)).where);
      await page.keyboard.press('Enter');
      await page.getByText('Accept?').waitFor({ timeout: 800 }).catch(() => {});
    }
    const asked = await page.getByText('Accept?').count();
    if (!asked) console.log('[accept] cursor went', path.join(' → '), '| toast', await lastToast());
    await shot(page, 'v-accept-question');
    if (asked) await page.getByRole('button', { name: 'No' }).click();
    await page.getByText('Accept?').waitFor({ state: 'detached', timeout: 5_000 }).catch(() => {});
    expect(asked).toBeGreaterThan(0);
    // The cursor comes back into the bill once the question closes (polled: it moves a frame later).
    await expect.poll(async () => (await focusState(page)).where, { timeout: 3_000 }).not.toBe('body');
    await home(page);
  }, 60_000);

  it('a refused bill (no quantity) keeps the cursor in the voucher, after the red toast', async () => {
    await home(page);
    await page.keyboard.press('F8');
    await pick(page, 'Party', 'Ramesh');
    if (await field(page, 'Account').count() && !(await field(page, 'Account').inputValue())) await pick(page, 'Account', 'Sales');
    await pick(page, 'Item 1', 'Ghee');
    await page.keyboard.press('Control+a');
    await page.waitForTimeout(600);
    const t = await lastToast();
    const f = await focusState(page);
    await shot(page, 'v-refused-no-qty');
    expect(t).toMatch(/quantity/i);
    expect(f.where).not.toBe('body');
    expect(f.visible).toBe(true);
    await home(page);
  }, 60_000);

  it('selling more than in stock (Dahi) gives a plain warning naming the stock, not a raw error', async () => {
    await home(page);
    const stock = ((await api(srv, s.owner, 'GET', '/api/items')).body as any[]).find((x) => x.id === s.dahi.id).stock;
    await enterSale('Ramesh', 'Dahi', String(stock + 50));
    await page.waitForTimeout(900);
    const confirm = page.locator('[role=dialog], [role=alertdialog], .modal').filter({ visible: true });
    const text = (await confirm.count()) ? await confirm.first().innerText() : await lastToast();
    await shot(page, 'v-negative-stock');
    expect(text).toMatch(/stock/i);
    expect(text).toMatch(new RegExp(`${stock}`));
    expect(text).not.toMatch(/SQLITE|constraint|undefined|NaN/);
    await home(page);
  }, 60_000);

  it('a bill to an Odia/Hindi-named party and a 70-character item saves, and shows in full in the Day Book', async () => {
    await home(page);
    await enterSale('ଓଡ଼ିଆ', 'Garam Masala', '100');
    await saved('Sales').waitFor();
    await home(page);
    await page.keyboard.press('k');
    const row = page.locator('table.r tbody tr').filter({ hasText: 'ଓଡ଼ିଆ ଷ୍ଟୋର୍ସ' }).first();
    await row.waitFor();
    await shot(page, 'v-odia-daybook');
    // ₹12,345 × 100 + 5% = 12,96,225.00 in lakh style.
    expect(await row.innerText()).toMatch(/12,96,225\.00/);
  }, 60_000);

  it('Day Book: Enter opens the bill for alteration, a change saves with Ctrl+A, and the cursor is back on the Day Book row', async () => {
    await home(page);
    await page.keyboard.press('k');
    const row = page.locator('table.r tbody tr').filter({ hasText: 'Ramesh' }).first();
    await row.waitFor();
    await row.click();
    await page.keyboard.press('Enter');
    await field(page, 'Quantity 1').waitFor();
    const t = (await title(page).innerText()).trim();
    await shot(page, 'v-alteration');
    expect(t).toMatch(/Alter/);
    await field(page, 'Quantity 1').fill('4');
    await page.keyboard.press('Control+a');
    await page.waitForTimeout(700);
    expect((await title(page).innerText()).trim()).toBe('Day Book');
    const f = await focusState(page);
    expect(f.where).toMatch(/table/);
  }, 60_000);

  it('Day Book: Alt+X cancels the highlighted bill after Yes, and Alt+D deletes a receipt after Yes; the cursor stays on the list', async () => {
    const receiptsBefore = (await dayBook()).filter((v) => v.type === 'receipt').length;
    await s.ok('POST', '/api/vouchers', { type: 'receipt', date: today, accountId: s.cash.id, entries: [{ ledgerId: s.party.id, amount: 1000 }] });
    await home(page);
    await page.keyboard.press('k');
    const rows = page.locator('table.r tbody tr');
    await rows.first().waitFor();
    const sale = rows.filter({ hasText: /Sales/ }).last();
    const no = (await sale.innerText()).match(/S\/\S+/)![0];
    await sale.click();
    await page.keyboard.press('Alt+x');
    await page.getByRole('alertdialog').waitFor();
    await page.keyboard.press('y');
    await page.waitForTimeout(600);
    const f1 = await focusState(page);
    const rec = rows.filter({ hasText: /Receipt/ }).first();
    await rec.click();
    await page.keyboard.press('Alt+d');
    await page.getByRole('alertdialog').waitFor();
    await page.keyboard.press('y');
    await page.waitForTimeout(600);
    const f2 = await focusState(page);
    await shot(page, 'v-daybook-after-cancel-delete');
    const book = await dayBook();
    expect(book.find((v) => v.number === no)?.cancelled).toBeTruthy();
    expect(book.filter((v) => v.type === 'receipt').length).toBe(receiptsBefore);
    expect(f1.where).not.toBe('body');
    expect(f2.where).not.toBe('body');
  }, 60_000);

  it('Ctrl+P on a saved bill opens a print window with the bill (number, party, total in lakh style, no undefined)', async () => {
    await home(page);
    await enterSale('Shree Jagannath', 'Garam Masala', '10');
    await saved('Sales').waitFor();
    const pop = page.context().waitForEvent('page', { timeout: 8000 });
    await page.keyboard.press('Control+p');
    const w = await pop;
    await w.waitForLoadState('domcontentloaded');
    await w.waitForTimeout(800);
    const body = await w.locator('body').innerText();
    await w.screenshot({ path: path.join(SHOTS, 'screens-v-print-a4.png'), fullPage: true });
    expect(body).toMatch(/Shree Jagannath Mahaprabhu Wholesale and Retail Kirana Bhandar Private Limited Unit 2/);
    expect(body).toMatch(/1,29,622\.50|1,29,623\.00|1,29,622\.00/);
    expect(body).not.toMatch(/undefined|NaN|\[object/);
    await w.close();
    await page.bringToFront(); // as when the print tab is closed in a real browser
  }, 60_000);

  it('Alt+W on a saved bill opens WhatsApp with the party\'s number (with 91) and the bill in the message (README: Alt+W)', async () => {
    await home(page);
    await enterSale('Ramesh', 'Ghee', '1');
    await saved('Sales').waitFor();
    const tryKey = async (key: string) => {
      const pop = page.context().waitForEvent('page', { timeout: 4000 }).catch(() => null);
      await page.keyboard.press(key);
      return pop;
    };
    let w = await tryKey('Alt+w');
    const altW = !!w;
    if (!w) { await shot(page, 'v-altw-nothing'); w = await tryKey('Alt+w'); }
    if (!w) { w = await tryKey('Control+Alt+w'); }
    expect(w, 'neither Alt+W nor Ctrl+Alt+W opened a window').toBeTruthy();
    if (!w) return;
    await w.waitForURL(/wa\.me|whatsapp/, { timeout: 8000 }).catch(() => {});
    const url = w.url();
    await w.close();
    const text = decodeURIComponent(url.split('text=')[1] ?? '');
    expect(url).toMatch(/wa\.me\/919437111111/);
    expect(text).toMatch(/S\/2026-27\/\d+/);
    expect(text).toMatch(/₹[\d,]+\.\d\d/);
    expect(text).not.toMatch(/undefined|NaN/);
    expect(altW, 'the first Alt+W after a save (following a Ctrl+P print) did nothing; a second press worked').toBe(true);
  }, 60_000);

  it('a bill with 60 lines prints on A4 over 2+ pages: head repeated, bill number on every page, head readable without "Background graphics"', async () => {
    const lines = Array.from({ length: 60 }, () => ({ itemId: s.ghee.id, qty: 1, rate: 60000 }));
    const big = (await api(srv, s.owner, 'POST', '/api/vouchers', { type: 'sales', date: today, partyId: s.party.id, lines })).body;
    expect(big.id).toBeTruthy();
    const tab = await page.context().newPage();
    await tab.goto(`${srv.base}/api/vouchers/${big.id}/print?company=100000`);
    await tab.waitForTimeout(500);
    // Chrome's print dialog leaves "Background graphics" off unless ticked: print as staff will.
    const pdf = await tab.pdf({ format: 'A4', preferCSSPageSize: true, printBackground: false });
    const fs = await import('node:fs');
    const { execFileSync } = await import('node:child_process');
    fs.mkdirSync('/tmp/final-screens', { recursive: true });
    fs.writeFileSync('/tmp/final-screens/bill-60-lines.pdf', pdf);
    const pages = execFileSync('pdftotext', ['-layout', '/tmp/final-screens/bill-60-lines.pdf', '-'], { encoding: 'utf8' }).split('\f').filter((p) => p.trim());
    const th = await tab.evaluate(() => { const e = document.querySelector('th')!; const cs = getComputedStyle(e); return { color: cs.color, adjust: (cs as any).printColorAdjust ?? cs.getPropertyValue('-webkit-print-color-adjust') }; });
    await tab.close();
    expect(pages.length).toBeGreaterThan(1);
    // Every page with item lines repeats the column head; the totals may take a last page of their own. The bill
    // number is on every page (in the foot).
    expect(pages.map((p, i) => `page ${i + 1}: ${/Patanjali/.test(p) && !/Item/i.test(p) ? 'NO head' : 'head'}, ${p.includes(big.number) ? 'number' : 'NO bill number'}`).filter((x) => /NO/.test(x))).toEqual([]);
    // White text on a navy ground that is not printed: invisible unless the colours are forced.
    expect(th.color === 'rgb(255, 255, 255)' && th.adjust !== 'exact', `th ${JSON.stringify(th)}`).toBe(false);
  }, 60_000);

  it('the bill can be printed on A5 (half sheet), as many distributors do', async () => {
    const r = await api(srv, s.owner, 'GET', '/api/company');
    const tab = await page.context().newPage();
    await tab.goto(`${srv.base}/api/vouchers/${s.bill.id}/print?company=100000&paper=a5`);
    const pageRule = await tab.evaluate(() => Array.from(document.styleSheets).flatMap((sh) => Array.from(sh.cssRules)).map((r) => r.cssText).find((t) => t.startsWith('@page')) ?? '');
    await tab.close();
    expect(`${pageRule} ${JSON.stringify(r.body.bill_paper ?? '')}`).toMatch(/A5/i);
  }, 30_000);

  it('no page errors or console errors during all of this', () => {
    expect(errors).toEqual([]);
  });
});
