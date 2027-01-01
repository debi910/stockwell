// A tour of the main screens for a visual check (not a test):
//   STOCKWELL_E2E_TARGET=cloud npx tsx tests/e2e/ui-tour.script.ts <dir>
import { chromium, type Page } from 'playwright';
import { startServer, CLOUD_OWNER } from './server';
const out = process.argv[2] ?? '.';
const srv = await startServer({ name: 'tour', company: 'Samal Distributors' });
const shot = async (p: Page, name: string) => { await p.waitForTimeout(450); await p.screenshot({ path: `${out}/${name}.png` }); };
try {
  const put = (url: string, body: unknown, method = 'POST') => srv.call(url, body, method, '100000');
  await put('/api/users', { name: 'Ravi', role: 'operator', password: 'ravi-pass-1' });
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
  const p = await ctx.newPage();
  p.setDefaultTimeout(6000);
  const home = async () => { for (let k = 0; k < 6 && !(await p.getByRole('menu', { name: 'Gateway of Stockwell' }).isVisible()); k++) { await p.keyboard.press('Escape'); await p.waitForTimeout(250); } };
  p.on('pageerror', (e) => console.error('PAGE ERROR', e.message));
  await p.goto(srv.base);
  await p.locator('[aria-label="Name of user"]').waitFor();
  await shot(p, '01-login');
  await p.locator('[aria-label="Name of user"]').fill(CLOUD_OWNER.name);
  await p.locator('[aria-label="Password"]').fill(CLOUD_OWNER.password);
  await p.keyboard.press('Enter');
  await p.getByRole('heading', { name: 'Set up backups first' }).waitFor();
  await shot(p, '02-backup-setup');
  await p.keyboard.press('Escape');
  await p.getByRole('heading', { name: 'Today' }).waitFor();
  await shot(p, '03-overview');
  await home();
  await shot(p, '04-gateway');
  const field = (n: string) => p.locator(`[aria-label="${n}"]`).filter({ visible: true }).first();
  // a ledger and an item
  await p.keyboard.press('c'); await p.keyboard.press('l');
  await field('Name').fill('Ramesh General Store'); await field('Name').press('Enter');
  await field('Under').fill('Sundry Debtors');
  await p.locator('.picker .opt.sel').first().waitFor();
  await shot(p, '05-ledger-picker');
  await p.keyboard.press('Enter');
  await p.keyboard.press('Control+a');
  await p.getByText('Ledger "Ramesh General Store" saved').first().waitFor();
  await p.keyboard.press('Escape'); // a blank Ledger Creation opened for the next one, as in TallyPrime
  await p.getByRole('menu', { name: 'Create' }).waitFor();
  await shot(p, '06-create-menu');
  await p.keyboard.press('i');
  await field('Name').fill('Patanjali Cow Ghee 1L');
  await field('Opening quantity').fill('40'); await field('Opening rate').fill('550'); await field('Selling rate').fill('600'); await field('HSN').fill('0405');
  await shot(p, '07-item');
  await p.keyboard.press('Control+a');
  await p.getByText('Item "Patanjali Cow Ghee 1L" saved').first().waitFor();
  await p.keyboard.press('Escape');
  await p.getByRole('menu', { name: 'Create' }).waitFor();
  await p.keyboard.press('Escape');
  // a sale
  await p.keyboard.press('F8');
  const pick = async (n: string, t: string) => { await field(n).fill(t); await p.locator('.picker .opt.sel').filter({ hasText: new RegExp(t, 'i') }).first().waitFor(); };
  await pick('Party', 'Ramesh');
  await shot(p, '08-sales-party');
  await p.keyboard.press('Enter');
  await pick('Account', 'Sales'); await p.keyboard.press('Enter');
  await pick('Item 1', 'Ghee'); await p.keyboard.press('Enter');
  await field('Quantity 1').fill('5'); await field('Quantity 1').press('Enter');
  await shot(p, '09-sales');
  await p.keyboard.press('Control+a');
  await p.getByText(/Sales S\/.* saved/).first().waitFor();
  await shot(p, '09b-sales-saved');
  await home();
  await p.keyboard.press('Alt+g');
  await field('Go To').waitFor();
  await shot(p, '10-goto');
  await field('Go To').fill('stock');
  await shot(p, '11-goto-typed');
  await home();
  for (const [key, name] of [['b', '12-balance-sheet'], ['s', '13-stock-summary'], ['o', '14-outstandings'], ['g', '15-gst'], ['k', '16-day-book'], ['h', '17-chart']] as const) {
    await p.keyboard.press(key); await shot(p, name); await p.keyboard.press('Escape');
    await home();
  }
  await p.keyboard.press('d'); await shot(p, '18-more-reports'); await home();
  await p.keyboard.press('y'); await shot(p, '19-company-settings'); await home();
  await p.keyboard.press('F2'); await shot(p, '20-date-modal'); await p.keyboard.press('Escape');
  await p.keyboard.press('Control+k'); await shot(p, '21-ask'); await p.keyboard.press('Escape');
  await p.keyboard.press('F10'); await shot(p, '22-voucher-types'); await p.keyboard.press('Escape');
  const ph = await ctx.newPage(); await ph.setViewportSize({ width: 390, height: 844 });
  await ph.goto(srv.base + '/m'); await shot(ph, '23-phone');
  await b.close();
} finally { await srv.close(); }
