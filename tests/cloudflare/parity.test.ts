// Phase 1 proof: the same accounting month gives the same books on the PC (better-sqlite3), through the
// Cloudflare driver on a PC (emulated storage), and inside Cloudflare's own runtime (workerd, via Miniflare).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import path from 'node:path';
import { NodeSqlDb } from '../../src/server/sql/node';
import { DurableSqlDb } from '../../src/server/sql/durable';
import { emulateDurableStorage } from '../../src/server/sql/emulator';
import type { SqlDb } from '../../src/server/sql/types';
import { driverChecks, runScenario, runTallyImport } from './scenario';

function nodeDb(): SqlDb {
  const raw = new Database(':memory:');
  raw.pragma('foreign_keys = ON');
  return new NodeSqlDb(raw);
}
function emulatedDb(): SqlDb {
  const raw = new Database(':memory:');
  raw.pragma('foreign_keys = ON');
  return new DurableSqlDb(emulateDurableStorage(raw));
}

let mf: Miniflare;
async function inWorkerd(route: string, company: string, body?: unknown) {
  const res = await mf.dispatchFetch(`http://books${route}?company=${company}`, body === undefined ? undefined
    : { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
  const json = (await res.json()) as Record<string, unknown>;
  if (res.status !== 200) throw new Error(`workerd ${route}: ${json.crashed}\n${json.stack}`);
  return json;
}
// JSON round trip so the PC results compare like-for-like with what came back from workerd.
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x));

beforeAll(async () => {
  const out = await build({
    entryPoints: [path.join(__dirname, 'worker.ts')], bundle: true, format: 'esm', platform: 'neutral',
    target: 'es2022', write: false, external: ['node:*'], mainFields: ['module', 'main'], logLevel: 'silent',
  });
  mf = new Miniflare({
    modules: true, script: out.outputFiles[0].text, compatibilityDate: '2025-09-01', compatibilityFlags: ['nodejs_compat'],
    durableObjects: { BOOKS: { className: 'CompanyBooks', useSQLite: true } },
  });
  await mf.ready;
}, 120_000);
afterAll(async () => { await mf?.dispose(); });

describe('database driver behaves the same everywhere', () => {
  it('driver rules (binds, errors, nested transactions) match better-sqlite3', async () => {
    const node = plain(driverChecks(nodeDb()));
    expect(plain(driverChecks(emulatedDb()))).toEqual(node);
    expect(await inWorkerd('/driver', 'probe')).toEqual(node);
  });
});

describe('a month of business gives the same books everywhere', () => {
  let node: Record<string, unknown>;
  beforeAll(() => { node = plain(runScenario(nodeDb())) as Record<string, unknown>; });

  it('the scenario itself is sound on the PC', () => {
    const f = node.failures as Record<string, string>;
    expect(f.duplicateLedger).toMatch(/already exists/i);
    expect(f.overSell).toBeTruthy();
    expect(f.unbalanced).toBeTruthy();
    expect(f.deleteUsedGroup).toBeTruthy();
    expect(node.s3Igst).toBeGreaterThan(0);
    expect((node.dayBook as unknown[]).length).toBeGreaterThan(5);
  });

  it('Cloudflare driver on the PC matches to the paisa', () => {
    expect(plain(runScenario(emulatedDb()))).toEqual(node);
  });

  it('inside Cloudflare runtime matches to the paisa', async () => {
    expect(await inWorkerd('/scenario', 'samal')).toEqual(node);
  });

  it('Tally files from those books import the same in workerd as on the PC', async () => {
    const tally = node.tally as { masters: string; dayBook: string };
    const onPc = plain(runTallyImport(nodeDb(), tally.masters, tally.dayBook)) as Record<string, unknown>;
    expect(onPc.vouchers).toBeTruthy();
    expect(JSON.stringify(onPc.trialBalance)).toContain("Ramesh Stores");
    expect(await inWorkerd('/tally', 'samal-copy', tally)).toEqual(onPc);
  });

  it('each company is its own database', async () => {
    // 'samal' already has books: a second scenario run there must refuse the duplicate company masters.
    await expect(inWorkerd('/scenario', 'samal')).rejects.toThrow(/already exists|UNIQUE/i);
    expect(await inWorkerd('/scenario', 'another-firm')).toEqual(node);
  });
});
