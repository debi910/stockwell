// The Windows-app server runs all day on the main PC (and on the office PC without internet): its memory must stay
// flat however many bills are saved. better-sqlite3 holds native memory for each statement prepared, which is not
// given back, so the PC driver prepares each statement once (src/server/sql/node.ts).
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../../src/server/app';
import { seedDistributor } from './helpers';

describe('the PC server over a long day', () => {
  it('stays flat in memory over 2,000 bills (under 100 MB more; it grew about 1 MB a bill before)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-soak-'));
    const a = await buildApp({ dbPath: path.join(dir, 'soak.db') });
    try {
      const call = async (method: string, url: string, payload?: unknown) => {
        const r = await a.app.inject({ method: method as never, url, payload: payload as never });
        if (r.statusCode >= 400) throw new Error(`${method} ${url}: ${r.statusCode} ${r.body}`);
        return JSON.parse(r.body);
      };
      const m = await seedDistributor(call as never);
      await call('POST', '/api/vouchers', { type: 'purchase', date: '2026-10-01', partyId: m.supplier.id, lines: [{ itemId: m.ghee.id, qty: 100000, rate: 55000 }, { itemId: m.curd.id, qty: 100000, rate: 4000, batchNo: 'B1', expiryDate: '2027-12-31' }] });
      const bill = (i: number) => call('POST', '/api/vouchers', { type: 'sales', date: '2026-10-05', partyId: [m.ramesh.id, m.kalpana.id, m.kolkata.id][i % 3], lines: [{ itemId: m.ghee.id, qty: 1, rate: 60000 }, { itemId: m.curd.id, qty: 2, rate: 4500, batchNo: 'B1' }] });
      for (let i = 0; i < 200; i++) await bill(i);
      (globalThis as { gc?: () => void }).gc?.();
      const start = process.memoryUsage().rss;
      for (let i = 0; i < 2000; i++) {
        await bill(i);
        if (i % 250 === 0) await call('GET', '/api/reports/day-book?from=2026-10-01&to=2026-10-31');
      }
      (globalThis as { gc?: () => void }).gc?.();
      const grew = (process.memoryUsage().rss - start) / 1048576;
      expect(grew, `the server grew ${Math.round(grew)} MB over 2,000 bills`).toBeLessThan(100);
    } finally { await a.app.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  }, 300_000);
});
