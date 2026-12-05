// Screenshots of the cloud screens for a look (not a test): STOCKWELL_E2E_TARGET=cloud npx tsx tests/e2e/shots.script.ts <dir>
import { chromium } from 'playwright';
import { startServer, CLOUD_OWNER } from './server';
const out = process.argv[2] ?? '.';
const srv = await startServer({ name: 'shots', company: 'Samal Distributors' });
try {
  await srv.call('/api/users', { name: 'Ravi', role: 'operator', password: 'ravi-pass-1' }, 'POST', '100000');
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
  const p = await ctx.newPage();
  await p.goto(srv.base);
  await p.locator('[aria-label="Name of user"]').waitFor();
  await p.waitForTimeout(600);
  await p.screenshot({ path: `${out}/1-login.png` });
  await p.locator('[aria-label="Name of user"]').fill(CLOUD_OWNER.name);
  await p.locator('[aria-label="Password"]').fill(CLOUD_OWNER.password);
  await p.keyboard.press('Enter');
  await p.getByRole('heading', { name: 'Set up backups first' }).waitFor();
  await p.waitForTimeout(400);
  await p.screenshot({ path: `${out}/2-backup-setup.png` });
  await p.keyboard.press('Escape');
  await p.getByRole('heading', { name: 'Today' }).waitFor();
  await p.waitForTimeout(400);
  await p.screenshot({ path: `${out}/3-sales-overview.png` });
  await p.keyboard.press('Escape');
  await p.waitForTimeout(400);
  await p.screenshot({ path: `${out}/4-gateway.png` });
  await b.close();
} finally { await srv.close(); }
