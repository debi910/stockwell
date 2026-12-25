// Abuse probes (Dec 25): races between the office PCs' uploads, online billing, linking, restores and restarts.
// Run: npx vitest run --mode cloud tests/agents/abuse/races.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from '../../e2e/server';
import { buildApp } from '../../../src/server/app';
import { addDays, todayISO } from '../../../src/core/dates';
import { offlineSigned, signOffline, unlockOfflineKey } from '../../../src/server/offlineKey';

const C = '100000';
const today = todayISO();
let srv: TestServer;
type Pc = Awaited<ReturnType<typeof buildApp>>;
const pcs: Pc[] = [];
const ids: Record<string, number> = {};

async function local(pc: Pc, method: string, url: string, token?: string, payload?: unknown) {
  const r = await pc.app.inject({ method, url, payload, headers: { 'x-stockwell-company': C, ...(token ? { 'x-stockwell-token': token } : {}) } });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
}
async function linkPc(label: string): Promise<Pc> {
  const pc = await buildApp({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'abuse-race-pc-')), offline: true, uiDir: path.resolve('dist/ui') });
  const { code } = await srv.call('/api/copy-link', {});
  await pc.cloudCopy!.link({ url: srv.base, code, label });
  pcs.push(pc);
  return pc;
}
async function raw(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(srv.base + url, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  let b: any = null; try { b = t ? JSON.parse(t) : null; } catch { b = t; }
  return { status: r.status, body: b };
}
const keyOf = (pc: Pc) => pc.cloudCopy!.state().key;
const offlinePost = (pc: Pc, body: unknown) => raw('POST', `/api/copy/companies/${C}/offline`, body, { authorization: `Bearer ${keyOf(pc)}` });
/** Signs an entry as the PC does for Ravi (with the secret Ravi's password unlocks in the PC's copy). */
function signed(b: { user: string; kind: string; input: Record<string, unknown> }) {
  const books = pcs[0].store.get(C).books;
  const uid = (books.db.prepare(`SELECT id FROM users WHERE name=?`).get(b.user) as { id: number }).id;
  const secret = unlockOfflineKey(books.db, uid, 'ravi-pass-1')!;
  const key = b.kind === 'voucher' ? String(b.input.clientKey) : String(b.input.name);
  return { ...b, sig: signOffline(secret, offlineSigned(C, b.kind, b.user, key)) };
}
const dayBook = (): Promise<any[]> => srv.call(`/api/reports/day-book?from=${addDays(today, -5)}&asOf=${today}`, undefined, 'GET');
const bill = (qty: number, o: Record<string, unknown> = {}) => ({ type: 'sales', date: today, partyId: ids.ramesh, lines: [{ itemId: ids.ghee, qty, rate: 1000 }], ...o });

describe.runIf(onCloud)('abuse: races', () => {
  beforeAll(async () => {
    srv = await startServer({ name: 'abuse-races', company: 'Abuse Race Traders' });
    const groups = await srv.call('/api/groups', undefined, 'GET');
    ids.debtors = groups.find((x: any) => x.name === 'Sundry Debtors').id;
    const units = await srv.call('/api/units', undefined, 'GET');
    ids.ramesh = (await srv.call('/api/ledgers', { name: 'Ramesh Stores', group_id: ids.debtors })).id;
    ids.ghee = (await srv.call('/api/items', { name: 'Ghee', unit_id: units.find((u: any) => u.symbol === 'Pcs').id, gst_rate: 0, sale_rate: 1000, opening_qty: 100000, opening_value: 50000000 })).id;
    expect((await srv.call('/api/users', { name: 'Ravi', role: 'operator', password: 'ravi-pass-1' })).id).toBeTruthy();
    // Ravi logs in to Stockwell Cloud once, so the PCs' copies can sign Ravi's entries (offlineKey.ts).
    expect((await raw('POST', '/api/cloud/login', { name: 'Ravi', password: 'ravi-pass-1' }, { origin: srv.base })).status).toBe(200);
    await linkPc('Race PC 1');
    await linkPc('Race PC 2');
  }, 180_000);
  afterAll(async () => { for (const p of pcs) await p.app.close(); await srv?.close(); });

  it('an upload from the office PC racing online bills is not refused as "number already used" and pushed out of the books', async () => {
    const outcomes: string[] = [];
    for (let round = 0; round < 8; round++) {
      const next = (await srv.call(`/api/vouchers/next-number?type=sales&date=${today}`, undefined, 'GET')).number;
      // The PC printed `next` offline; it goes up while the counter staff keep billing online.
      const [up] = await Promise.all([
        offlinePost(pcs[0], signed({ user: 'Ravi', kind: 'voucher', input: { ...bill(1, { narration: `race up ${round}` }), number: next, clientKey: `race-${round}-${Date.now()}` } })),
        ...Array.from({ length: 4 }, (_, i) => srv.call('/api/vouchers', bill(1, { narration: `online ${round}-${i}` }))),
      ]);
      outcomes.push(up.body?.kept ? `kept: ${up.body.error}` : up.status === 200 ? 'ok' : `${up.status} ${up.body?.error}`);
    }
    const regular = (await dayBook()).filter((v) => v.type === 'sales' && !v.optional).map((v) => v.number);
    expect(new Set(regular).size).toBe(regular.length);
    expect(outcomes.filter((o) => o !== 'ok'), outcomes.join('\n')).toEqual([]);
  }, 120_000);

  it('two PCs that each made the same new party offline both get their bills in when they upload at the same moment', async () => {
    const results: any[] = [];
    for (let round = 0; round < 4; round++) {
      const name = `Naya Kirana ${round}`;
      const r = await Promise.all(pcs.map((pc) => offlinePost(pc, { user: 'Ravi', kind: 'ledger', input: { name, group_id: ids.debtors } })));
      results.push(r.map((x) => [x.status, x.body?.id ?? x.body?.error]));
    }
    // Both answers should name the one party, so both PCs can send the bills that use it.
    for (const r of results) expect(r.every((x: any) => x[0] === 200 && typeof x[1] === 'number'), JSON.stringify(results)).toBe(true);
  }, 60_000);

  it('a PC link code used by two PCs at the same moment gives one key, not two', async () => {
    const { code } = await srv.call('/api/copy-link', {});
    const r = await Promise.all([0, 1, 2].map((i) => raw('POST', '/api/copy/link', { code, label: `Twin ${i}` })));
    expect(r.filter((x) => x.status === 200).length, JSON.stringify(r)).toBe(1);
  }, 60_000);

  it('the same new company asked for five times at once (double clicks) makes distinct names and no stray numbers', async () => {
    const r = await Promise.all(Array.from({ length: 5 }, () => srv.call('/api/companies', { name: 'Twin Agencies' })));
    const made = r.filter((x) => x?.id);
    const names = made.map((x) => x.name);
    expect(new Set(names).size, JSON.stringify(r)).toBe(names.length);
  }, 120_000);

  it('Cloudflare restarts the company in the middle of an upload burst: each bill once, numbers unique', async () => {
    const t = await local(pcs[1], 'POST', '/api/login', undefined, { name: CLOUD_OWNER.name, password: CLOUD_OWNER.password });
    expect(t.status).toBe(200);
    // Refresh this PC's numbers, then 15 bills offline.
    pcs[1].sync!.online = true; await pcs[1].sync!.sync(); pcs[1].sync!.online = false;
    const tok = (await local(pcs[1], 'POST', '/api/login', undefined, { name: CLOUD_OWNER.name, password: CLOUD_OWNER.password })).body.token;
    for (let i = 0; i < 15; i++) expect((await local(pcs[1], 'POST', '/api/vouchers', tok, bill(1, { narration: `restart burst ${i}` }))).status).toBe(200);
    pcs[1].sync!.online = true;
    const pushing = pcs[1].sync!.push().catch((e) => ({ error: String(e) }));
    await new Promise((r) => setTimeout(r, 150));
    await srv.restart!();
    await pushing;
    await srv.call('/api/login', CLOUD_OWNER);
    for (let i = 0; i < 3 && pcs[1].sync!.status().waiting; i++) await pcs[1].sync!.push();
    const st = pcs[1].sync!.status();
    const book = (await dayBook()).filter((v) => /^restart burst /.test(v.narration ?? ''));
    const regular = (await dayBook()).filter((v) => v.type === 'sales' && !v.optional).map((v) => v.number);
    expect(st.waiting).toBe(0);
    expect(book.length).toBe(15);
    expect(new Set(book.map((v) => v.narration)).size).toBe(15);
    expect(new Set(regular).size).toBe(regular.length);
  }, 180_000);

  it('the office PC\'s copy taken while ten bills are being saved: the copy opens and passes its restore test', async () => {
    const [copy, ...bills] = await Promise.all([
      pcs[0].cloudCopy!.run(),
      ...Array.from({ length: 10 }, (_, i) => srv.call('/api/vouchers', bill(1, { narration: `during copy ${i}` }))),
    ]);
    expect(copy.ok, JSON.stringify(copy)).toBe(true);
    expect(bills.every((b: any) => b?.id)).toBe(true);
  }, 120_000);

  it('a 30 MB junk "backup" is refused in plain words, and leaves no half-made company behind', async () => {
    const before = await srv.call('/api/companies/moving', undefined, 'GET');
    const junk = Buffer.alloc(30 * 1024 * 1024, 7).toString('base64');
    const res = await srv.call('/api/companies/from-backup', { data: junk }).catch((e: Error) => ({ error: `threw ${e.message}` }));
    const after = await srv.call('/api/companies/moving', undefined, 'GET');
    expect(typeof res?.error, JSON.stringify(res).slice(0, 300)).toBe('string');
    expect(res.error).not.toMatch(/threw|internal|exception|undefined/i);
    expect(after.length).toBe(before.length);
  }, 180_000);
});
