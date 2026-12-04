// A short business day on the deployed Stockwell Cloud, in the self-test company (never a real firm's books):
//   NODE_USE_ENV_PROXY=1 STOCKWELL_URL=https://... STOCKWELL_SETUP_KEY=... STOCKWELL_OWNER=name:password STOCKWELL_COMPANY=100000 npx tsx tests/live/flow.ts
// Makes a party, a supplier and an item (names carry the run's time), buys, sells, takes a payment, then checks
// stock, the Trial Balance, GSTR-1 and the outstanding list, and finally backs up and test-restores the company.
// Exits 1 on the first thing that is wrong.
export {};
const base = (process.env.STOCKWELL_URL ?? '').replace(/\/+$/, '');
const key = process.env.STOCKWELL_SETUP_KEY ?? '';
const company = process.env.STOCKWELL_COMPANY ?? '';
const [ownerName, ownerPass] = (process.env.STOCKWELL_OWNER ?? '').split(':');
if (!base || !key || !company || !ownerName) { console.error('Set STOCKWELL_URL, STOCKWELL_SETUP_KEY, STOCKWELL_COMPANY and STOCKWELL_OWNER=name:password.'); process.exit(2); }

let cookie = '';
async function call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', origin: base, 'x-stockwell-company': company, ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text.slice(0, 300)}`);
  if (!cookie && r.headers.getSetCookie().length) cookie = r.headers.getSetCookie()[0].split(';')[0];
  return text ? JSON.parse(text) : (null as T);
}
function check(ok: boolean, what: string) {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${what}`);
  if (!ok) { process.exitCode = 1; throw new Error(what); }
}

async function main() {
  await call('POST', '/api/login', { name: ownerName, password: ownerPass });
  const run = new Date().toISOString().slice(5, 16).replace(/[-:T]/g, '');
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const groups = await call<any[]>('GET', '/api/groups');
  const g = (n: string) => groups.find((x) => x.name === n).id;
  const pcs = (await call<any[]>('GET', '/api/units')).find((u) => u.symbol === 'Pcs').id;
  const party = await call('POST', '/api/ledgers', { name: `Live Party ${run}`, group_id: g('Sundry Debtors'), credit_days: 15 });
  const supplier = await call('POST', '/api/ledgers', { name: `Live Supplier ${run}`, group_id: g('Sundry Creditors'), credit_days: 30 });
  const cash = (await call<any[]>('GET', '/api/ledgers')).find((l) => l.name === 'Cash');
  const item = await call('POST', '/api/items', { name: `Live Ghee ${run}`, unit_id: pcs, hsn: '0405', gst_rate: 12, sale_rate: 60000, purchase_rate: 55000 });
  console.log(`Run ${run} in company ${company}`);

  await call('POST', '/api/vouchers', { type: 'purchase', date: today, partyId: supplier.id, refNo: `LIVE-${run}`, lines: [{ itemId: item.id, qty: 20, rate: 55000 }] });
  const sale = await call('POST', '/api/vouchers', { type: 'sales', date: today, partyId: party.id, lines: [{ itemId: item.id, qty: 5, rate: 60000, freeQty: 0 }] });
  check(/^S\//.test(sale.number), `sales bill saved as ${sale.number}`);
  await call('POST', '/api/vouchers', { type: 'receipt', date: today, accountId: cash.id, entries: [{ ledgerId: party.id, amount: 100000 }] });

  const stock = await call<any>('GET', `/api/reports/stock-summary?asOf=${today}`);
  const row = JSON.stringify(stock).includes(item.name);
  check(row, 'item shows in the Stock Summary');
  const items = await call<any[]>('GET', '/api/items');
  const mine = items.find((i) => i.id === item.id);
  check(mine?.stock === 15, `stock left is 15 (got ${mine?.stock})`);

  const tb = await call<any>('GET', `/api/reports/trial-balance?asOf=${today}`);
  const dr = Number(tb.totalDr), cr = Number(tb.totalCr);
  check(Number.isFinite(dr) && dr === cr, `Trial Balance agrees (${dr} = ${cr})`);

  const g1 = await call<any>('GET', `/api/gst/gstr1?period=${today.slice(0, 7)}`);
  check(JSON.stringify(g1).includes(sale.number), 'the bill is in GSTR-1');

  const out = await call<any>('GET', `/api/reports/outstanding?side=receivable&asOf=${today}`);
  check(JSON.stringify(out).includes(party.name), 'the party shows in Outstanding');

  const b = await fetch(`${base}/api/admin/backup`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ company, drill: true }) });
  const res = ((await b.json()) as any)[company];
  check(res?.ok && res.places.every((p: any) => p.ok), `backup saved (${res?.places?.map((p: any) => `${p.place} ${p.bytes} bytes`).join(', ')})`);
  check(res?.drill?.ok, `backup restores (${JSON.stringify(res?.drill?.checked)})`);
}
main().catch((e) => { console.error(String(e)); process.exit(1); });
