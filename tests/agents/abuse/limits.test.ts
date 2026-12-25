// Abuse probes (Dec 25): the heavy jobs of a large company against Cloudflare's free plan.
// Run: npx vitest run --mode cloud tests/agents/abuse/limits.test.ts      (ABUSE_BILLS=… to change the size)
// Each job runs as one request to a company object in workerd (Miniflare), as on Cloudflare. Wall time of a request
// that does no I/O is CPU time; it is measured warm (best of 3). Results are scaled to 20,000 vouchers where they
// grow with the books. Free plan figures: 10 ms CPU a request, 50 subrequests, 100,000 requests a day, and for a
// SQLite Durable Object 5,000,000 rows read and 100,000 rows written a day.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import path from 'node:path';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

const BILLS = Number(process.env.ABUSE_BILLS ?? 15000);
const DAYS = 300;
const TARGET_VOUCHERS = 20_000;
const CPU_MS = 10;
let mf: Miniflare;
const results: { job: string; ms: number; rowsRead: number; scaledMs: number; scaledRows: number; note?: string }[] = [];
let vouchers = 0;

async function call(route: string, init?: { method: string; body: unknown }, company = 'big'): Promise<any> {
  const t = performance.now();
  const res = await mf.dispatchFetch(`http://b${route}${route.includes('?') ? '&' : '?'}company=${company}`, init as never);
  const ms = performance.now() - t;
  if (route.startsWith('/snapshot')) return { ms, bytes: new Uint8Array(await res.arrayBuffer()), rowsRead: Number(res.headers.get('x-rows-read')) };
  const j = (await res.json()) as any;
  if (res.status !== 200) throw new Error(`${route}: ${j.crashed}\n${j.stack}`);
  return { ms, ...j };
}
async function measure(job: string, route: string, scales = true, note?: string) {
  let best: any = null;
  for (let i = 0; i < 3; i++) { const r = await call(route); if (!best || r.ms < best.ms) best = r; }
  const f = scales ? TARGET_VOUCHERS / vouchers : 1;
  const row = { job, ms: +best.ms.toFixed(1), rowsRead: best.rowsRead, scaledMs: +(best.ms * f).toFixed(0), scaledRows: Math.round(best.rowsRead * f), note };
  results.push(row);
  return { ...best, row };
}

describe('abuse: free-plan limits for a large company', () => {
  beforeAll(async () => {
    const out = await build({ entryPoints: [path.resolve('tests/agents/abuse/limitsWorker.ts')], bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', write: false, external: ['node:*'], mainFields: ['module', 'main'], logLevel: 'silent' });
    mf = new Miniflare({ modules: true, script: out.outputFiles[0].text, compatibilityDate: '2025-09-01', compatibilityFlags: ['nodejs_compat'], durableObjects: { BOOKS: { className: 'CompanyBooks', useSQLite: true } } });
    await mf.ready;
    await call('/masters?parties=2000&items=500');
    const t = performance.now();
    for (let from = 0; from < BILLS; from += 250) await call(`/bills?from=${from}&n=${Math.min(250, BILLS - from)}&total=${BILLS}&days=${DAYS}`);
    const c = (await call('/count')).out;
    vouchers = c.v;
    console.log(`seeded ${JSON.stringify(c)} in ${((performance.now() - t) / 1000).toFixed(0)} s`);
  }, 900_000);
  afterAll(async () => {
    console.log(`\nJob | ms now (${vouchers} vouchers) | rows read | ms at ${TARGET_VOUCHERS} | rows at ${TARGET_VOUCHERS}`);
    for (const r of results) console.log(`${r.job} | ${r.ms} | ${r.rowsRead} | ${r.scaledMs} | ${r.scaledRows}${r.note ? ` | ${r.note}` : ''}`);
    await mf?.dispose();
  });

  it('saving one 8-line bill fits in 10 ms of CPU', async () => {
    const r = await measure('save a sales bill (8 lines)', '/sale', false);
    expect(r.ms).toBeLessThanOrEqual(CPU_MS);
  });
  it('logging in fits in 10 ms of CPU (the password check runs on every login)', async () => {
    const r = await measure('login (scrypt)', '/login', false);
    expect(r.ms).toBeLessThanOrEqual(CPU_MS);
  });
  it('the office PC\'s once-a-minute "next numbers" fits in 10 ms', async () => {
    const r = await measure('series next (PC, every minute)', '/series-next', false);
    expect(r.ms).toBeLessThanOrEqual(CPU_MS);
  });
  for (const [job, route, scales] of [
    ['ledger list (2,000 parties)', '/ledgers', false], ['item list (500 items)', '/items', false],
    ['Day Book, one day', '/day-book-day', false], ['Dashboard / Sales Overview', '/dashboard', true],
    ['Day Book, whole year', '/day-book-year', true], ['voucher list, whole year', '/vouchers-year', true],
    ['Stock Summary', '/stock-summary', true], ['Trial Balance', '/trial-balance', true], ['Outstandings (all bills)', '/outstanding', true],
    ['GSTR-1, one month', '/gstr1-month', true], ['GSTR-1, whole year', '/gstr1-year', true], ['GSTR-3B, whole year', '/gstr3b-year', true],
    ['Tally export (masters + Day Book)', '/tally-export', true], ['fingerprint (backup check)', '/fingerprint', true],
  ] as const) {
    it(`${job}: at ${TARGET_VOUCHERS} vouchers fits in 10 ms of CPU`, async () => {
      const r = await measure(job, route, scales);
      expect(scales ? r.row.scaledMs : r.ms).toBeLessThanOrEqual(CPU_MS);
    }, 300_000);
  }

  let snapBytes: Uint8Array | null = null;
  it('the backup file (snapshot, packed and locked): fits in 10 ms, and its size fits a Drive multipart upload (5 MB)', async () => {
    const r = await measure('backup / PC copy file (snapshot + pack)', '/snapshot', true);
    snapBytes = r.bytes;
    const bytesAt = Math.round(r.bytes.length * TARGET_VOUCHERS / vouchers);
    results[results.length - 1].note = `file ${r.bytes.length} B now, ~${(bytesAt / 1e6).toFixed(1)} MB at ${TARGET_VOUCHERS}`;
    expect.soft(bytesAt, 'Drive uploadType=multipart takes files up to 5 MB').toBeLessThanOrEqual(5 * 1024 * 1024);
    expect(r.row.scaledMs).toBeLessThanOrEqual(CPU_MS);
  }, 300_000);

  it('the office PC copying every 10 minutes stays within the 5,000,000 rows read a day (one PC, one company)', async () => {
    const snap = results.find((x) => x.job.startsWith('backup / PC copy'))!;
    const perDay = snap.scaledRows * 6 * 24;
    results.push({ job: 'PC copy every 10 min, rows read a day', ms: 0, rowsRead: snap.rowsRead * 144, scaledMs: 0, scaledRows: perDay, note: '144 copies a day (OfflineSync.start default)' });
    expect(perDay).toBeLessThanOrEqual(5_000_000);
  });

  it('a restore of that file fits in 10 ms (or is cut in parts)', async () => {
    expect(snapBytes).toBeTruthy();
    let best = Infinity;
    for (let i = 0; i < 2; i++) { const r = await call('/restore', { method: 'POST', body: snapBytes }, `restore-${i}`); best = Math.min(best, r.ms); }
    results.push({ job: 'restore whole file in one request', ms: +best.toFixed(0), rowsRead: 0, scaledMs: Math.round(best * TARGET_VOUCHERS / vouchers), scaledRows: 0, note: 'the cloud cuts big restores in parts by rows written' });
    expect(best * TARGET_VOUCHERS / vouchers).toBeLessThanOrEqual(CPU_MS);
  }, 300_000);
});
