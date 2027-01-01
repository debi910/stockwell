// The live probe, run once Stockwell Cloud is deployed: what Cloudflare's free plan really allows, measured.
//   STOCKWELL_URL=https://stockwell.<name>.workers.dev STOCKWELL_SETUP_KEY=... STOCKWELL_OWNER=name:password npx tsx tests/live/probe.ts
// 1. A CPU ladder inside a company object: rounds of hashing until Cloudflare stops one ("exceeded CPU").
// 2. Every heavy screen once, with an Owner's login: answer, time, and any refusal.
// Nothing in the books is changed. Prints a table; exits 1 if a screen fails.
const base = (process.env.STOCKWELL_URL ?? '').replace(/\/+$/, '');
const key = process.env.STOCKWELL_SETUP_KEY ?? '';
const [ownerName, ownerPass] = (process.env.STOCKWELL_OWNER ?? '').split(':');
if (!base || !key) { console.error('Set STOCKWELL_URL and STOCKWELL_SETUP_KEY (and STOCKWELL_OWNER=name:password for the screens).'); process.exit(2); }

async function main() {
  const companies = (await (await fetch(`${base}/api/admin/customers`, { headers: { authorization: `Bearer ${key}` } })).json()) as { companies: { id: string; name: string }[] }[];
  const company = companies.flatMap((c) => c.companies)[0];
  if (!company) throw new Error('No company yet.');
  console.log(`Company ${company.id} ${company.name}\n\nCPU ladder (rounds of sha256 in the company object):`);
  for (const n of [1_000, 5_000, 20_000, 50_000, 100_000, 300_000, 1_000_000]) {
    const t = Date.now();
    const r = await fetch(`${base}/api/admin/probe`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ company: company.id, n }) });
    const text = await r.text();
    console.log(`  ${String(n).padStart(9)} rounds  ${r.status}  ${String(Date.now() - t).padStart(6)} ms  ${r.ok ? 'ok' : text.slice(0, 120)}`);
    if (!r.ok) break;
  }
  if (!ownerName) return;
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-stockwell-company': company.id }, body: JSON.stringify({ name: ownerName, password: ownerPass }) });
  if (!login.ok) throw new Error(`Login: ${login.status} ${await login.text()}`);
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const month = today.slice(0, 7);
  let failed = 0;
  console.log('\nScreens:');
  for (const url of ['/api/session', '/api/dashboard', `/api/reports/trial-balance?asOf=${today}`, `/api/reports/balance-sheet?asOf=${today}`,
    `/api/reports/profit-loss?from=${month.slice(0, 4)}-04-01&to=${today}`, `/api/reports/stock-summary?asOf=${today}`, `/api/reports/alerts?asOf=${today}`,
    `/api/reports/outstanding?side=receivable&asOf=${today}`, `/api/gst/gstr1?period=${month}`, `/api/gst/gstr3b?period=${month}`, '/api/usage']) {
    const t = Date.now();
    const r = await fetch(base + url, { headers: { cookie, 'x-stockwell-company': company.id } });
    await r.arrayBuffer();
    if (!r.ok) failed++;
    console.log(`  ${r.status}  ${String(Date.now() - t).padStart(6)} ms  ${url}`);
  }
  if (failed) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
