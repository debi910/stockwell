// FINAL QA (books): a copy of tests/bench/run.ts over a FULL year (365 days x 30 bills x 8 lines, receipts for two in
// three bills), with the month-end and year-end reports added. Usage: npx tsx tests/agents/final/books/bench-year.ts
// Runs the bench Worker in workerd (Miniflare) and prints the time and database rows each screen costs on
// a year of the firm's volume. Usage: npx tsx tests/bench/run.ts
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import path from 'node:path';

const OPS = (process.env.OPS ? process.env.OPS.split(',').map((x) => '/' + x) : null) ?? ['/sale', '/login', '/trial-balance', '/balance-sheet', '/profit-loss', '/stock-summary', '/day-book', '/ledger',
  '/pending-bills', '/alerts', '/dashboard', '/sales-register', '/sales-by-party', '/gstr1-month', '/gstr3b-month', '/gstr1-quarter',
  '/fingerprint', '/snapshot', '/ask-balance', '/ask-compare', '/ask-lapsed', '/ask-slow', '/ask-margin', '/ask-margin-year', '/ask-compare-year', '/ask-party', '/ask-item', '/ask-brief',
  '/ye-pl-year', '/ye-bs', '/ye-tb', '/ye-tb-next', '/ye-bs-next', '/ye-pl-next', '/ye-stock-year', '/ye-outstanding-past', '/ye-outstanding-now', '/ye-alerts-past', '/ye-gstr1-march', '/ye-gstr1-q4', '/ye-gstr1-year', '/ye-gstr3b-year', '/ye-register-year', '/ye-by-salesman', '/ye-by-beat', '/ye-by-item', '/ye-by-month', '/ye-daybook-month', '/ye-ledger-bank-year', '/ye-scheme', '/ye-godown', '/ye-eway-march', '/ye-tally-export'];

async function main() {
  const out = await build({
    entryPoints: [path.join(path.dirname(new URL(import.meta.url).pathname), 'bench-worker.ts')], bundle: true, format: 'esm', platform: 'neutral',
    target: 'es2022', write: false, external: ['node:*'], mainFields: ['module', 'main'], logLevel: 'silent',
  });
  const mf = new Miniflare({
    modules: true, script: out.outputFiles[0].text, compatibilityDate: '2025-09-01', compatibilityFlags: ['nodejs_compat'],
    durableObjects: { BOOKS: { className: 'CompanyBooks', useSQLite: true } },
  });
  await mf.ready;
  const call = async (route: string, init?: { method: string; body: unknown }, company = 'bench'): Promise<any> => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const t = performance.now();
    const res = await mf.dispatchFetch(`http://b${route}${route.includes('?') ? '&' : '?'}company=${company}`, init as never);
    const ms = performance.now() - t;
    if (route.startsWith('/snapshot-bytes')) return { ms, bytes: new Uint8Array(await res.arrayBuffer()), rowsRead: Number(res.headers.get('x-rows-read')), rowsWritten: Number(res.headers.get('x-rows-written')) };
    const j = (await res.json()) as Record<string, unknown>;
    if (res.status !== 200) throw new Error(`${route}: ${j.crashed}\n${j.stack}`);
    return { ms, ...j } as { ms: number; out: unknown; rowsRead: number; rowsWritten: number };
  };
  const fmt = (n: number) => n.toLocaleString('en-IN');
  const row = (name: string, r: { ms: number; rowsRead: number; rowsWritten: number }) =>
    console.log(name.padEnd(18), `${r.ms.toFixed(0).padStart(6)} ms`, `read ${fmt(r.rowsRead).padStart(12)}`, `written ${fmt(r.rowsWritten).padStart(10)}`);

  const seed = { ms: 0, rowsRead: 0, rowsWritten: 0 };
  const add = (r: { ms: number; rowsRead: number; rowsWritten: number }) => { seed.ms += r.ms; seed.rowsRead += r.rowsRead; seed.rowsWritten += r.rowsWritten; };
  add(await call('/masters'));
  const days = Number(process.env.DAYS ?? 365);
  let firstDay: typeof seed | null = null;
  for (let d = 0; d < days; d += 20) {
    const r = await call(`/days?from=${d}&to=${d + 20}`);
    add(r);
    firstDay ??= r;
  }
  add(await call('/user'));
  row('seed (year)', seed);
  console.log('counts', JSON.stringify((await call('/count')).out));
  if (process.env.TRACE) {
    for (const op of process.env.TRACE.split(',')) {
      const r = await call(`/${op}?trace=1`) as unknown as { top: unknown[]; rowsRead: number };
      console.log(`\n== ${op} (${r.rowsRead} rows read)`);
      for (const t of r.top) console.log(JSON.stringify(t));
    }
    await mf.dispose();
    return;
  }
  for (const op of OPS) {
    await call(op); // first run warms the object
    row(op.slice(1), await call(op));
  }
  const snap = await call('/snapshot-bytes') as unknown as { ms: number; bytes: Uint8Array; rowsRead: number; rowsWritten: number };
  console.log('backup file bytes', fmt(snap.bytes.length));
  row('restore', await call('/restore', { method: 'POST', body: snap.bytes }, 'restore-copy'));
  await mf.dispose();
}
main().catch((e) => { console.error(e); process.exit(1); });
