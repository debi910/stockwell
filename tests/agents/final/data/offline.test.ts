// Final data-safety round, part 4: the office PC working without internet, on what earlier rounds did not cover:
// the new per-login signature (offlineKey.ts) in everyday situations (a login whose key has not reached the PC's
// copy yet, the Windows app restarted, an operator who only works on the PC), and masters renamed online meanwhile.
//   npx vitest run --mode cloud tests/agents/final/data/offline.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from '../../../e2e/server';
import { buildApp } from '../../../../src/server/app';
import { todayISO } from '../../../../src/core/dates';
import { Client } from './cloud';
import { unpackSnapshot } from '../../../../src/server/snapshot';

const C = '100000';
const today = todayISO();
let srv: TestServer;
let dir = '';
let pc: Awaited<ReturnType<typeof buildApp>>;
const ids: Record<string, number> = {};
const RAVI = { name: 'Ravi', password: 'ravi-pass-123' };
const SITA = { name: 'Sita', password: 'sita-pass-123' };

async function local(method: string, url: string, token?: string, payload?: unknown) {
  const r = await pc.app.inject({ method: method as never, url, payload: payload as never, headers: { 'x-stockwell-company': C, ...(token ? { 'x-stockwell-token': token } : {}) } });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
}
const pcLogin = async (u: { name: string; password: string }) => {
  const r = await local('POST', '/api/login', undefined, u);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.token as string;
};
const bill = (token: string, party = ids.ramesh, qty = 1) => local('POST', '/api/vouchers', token, { type: 'sales', date: today, partyId: party, lines: [{ itemId: ids.ghee, qty, rate: 60000 }] });
const stateOf = (number: string) => pc.sync!.status().recent.find((r) => r.kind === 'voucher' && r.number === number);

describe.runIf(onCloud)('office PC: signatures and renamed masters', () => {
  beforeAll(async () => {
    srv = await startServer({ name: 'final-data-offline', company: 'Samal Distributors' });
    const groups = await srv.call('/api/groups', undefined, 'GET');
    const g = (n: string) => groups.find((x: any) => x.name === n).id;
    const units = await srv.call('/api/units', undefined, 'GET');
    ids.ramesh = (await srv.call('/api/ledgers', { name: 'Ramesh Stores', group_id: g('Sundry Debtors') })).id;
    ids.kalpana = (await srv.call('/api/ledgers', { name: 'Kalpna Kirana', group_id: g('Sundry Debtors') })).id;
    const supplier = (await srv.call('/api/ledgers', { name: 'Parag Milk Foods Ltd', group_id: g('Sundry Creditors') })).id;
    ids.ghee = (await srv.call('/api/items', { name: 'Gowardhan Ghee 1L', unit_id: units.find((u: any) => u.symbol === 'Pcs').id, hsn: '0405', gst_rate: 12, sale_rate: 60000 })).id;
    await srv.call('/api/vouchers', { type: 'purchase', date: today, partyId: supplier, lines: [{ itemId: ids.ghee, qty: 200, rate: 55000 }] });
    await srv.call('/api/users', { name: RAVI.name, role: 'operator', password: RAVI.password });
    await srv.call('/api/users', { name: SITA.name, role: 'operator', password: SITA.password });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-final-offline-'));
    pc = await buildApp({ dataDir: dir, offline: true, uiDir: path.resolve('dist/ui') });
    const v = await pc.cloudCopy!.linkWithLogin({ url: srv.base, name: CLOUD_OWNER.name, password: CLOUD_OWNER.password, label: 'Office PC' });
    expect(v.last?.ok).toBe(true);
  }, 120_000);
  afterAll(async () => { await pc?.app.close(); await srv?.close(); });

  it('a Billing operator who logged in to the cloud less than an hour before the internet went: their PC bills go into the books', async () => {
    // 10:00 Sita logs in to Stockwell Cloud for the first time since the update (this makes her offline key).
    const sita = new Client(srv.base, C);
    expect((await sita.loginIn(C, SITA.name, SITA.password)).status).toBe(200);
    // 10:05 the PC's regular copy run: the last copy is less than an hour old, so it is not fetched again.
    pc.sync!.online = true;
    await pc.sync!.sync();
    // 10:20 the internet goes. Sita logs in on the PC (same password) and bills.
    pc.sync!.online = false;
    const tok = await pcLogin(SITA);
    const s = await bill(tok);
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    pc.sync!.online = true;
    await pc.sync!.push();
    const st = stateOf(s.body.number)!;
    expect(st.state, `${st.state}: ${st.error}`).toBe('sent');
  });

  it('the Windows app restarted while someone stays logged in: bills made after the restart still go into the books', async () => {
    // The Owner's key is in the PC's copy (the Owner logged in to the cloud before the PC was linked).
    pc.sync!.online = false;
    let tok = await pcLogin({ name: CLOUD_OWNER.name, password: CLOUD_OWNER.password });
    const first = await bill(tok);
    expect(first.status).toBe(200);
    // Windows update / power cut: the app starts again. The screen still holds the login.
    await pc.app.close();
    pc = await buildApp({ dataDir: dir, offline: true, uiDir: path.resolve('dist/ui') });
    pc.sync!.online = false;
    const s = await bill(tok);
    if (s.status === 401) {
      // Asked to log in again: fine, as long as it is asked (then the key is unlocked again).
      tok = await pcLogin({ name: CLOUD_OWNER.name, password: CLOUD_OWNER.password });
      const again = await bill(tok);
      expect(again.status).toBe(200);
      pc.sync!.online = true; await pc.sync!.push();
      expect(stateOf(again.body.number)?.state).toBe('sent');
      return;
    }
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    pc.sync!.online = true;
    await pc.sync!.push();
    expect(stateOf(first.body.number)?.state, stateOf(first.body.number)?.error).toBe('sent');
    const st = stateOf(s.body.number)!;
    expect(st.state, `the bill made after the restart: ${st.state}: ${st.error}`).toBe('sent');
  });

  it('a Billing operator who works only on the office PC (never opened the cloud): their bills go into the books, or the PC refuses at login', async () => {
    pc.sync!.online = true;
    await pc.cloudCopy!.run(true);
    pc.sync!.online = false;
    const login = await local('POST', '/api/login', undefined, RAVI);
    if (login.status !== 200) { expect(login.body.error).toMatch(/cloud/i); return; }
    const s = await bill(login.body.token);
    expect(s.status).toBe(200);
    pc.sync!.online = true;
    await pc.sync!.push();
    const st = stateOf(s.body.number)!;
    expect(st.state, `${st.state}: ${st.error}`).toBe('sent');
  });

  it('a party only renamed online meanwhile (spelling fixed): the PC bill still goes into the books, or is kept for checking, never thrown back', async () => {
    pc.sync!.online = true;
    await pc.cloudCopy!.run(true);
    pc.sync!.online = false;
    const tok = await pcLogin({ name: CLOUD_OWNER.name, password: CLOUD_OWNER.password });
    const s = await bill(tok, ids.kalpana);
    expect(s.status).toBe(200);
    // Online meanwhile, the Owner fixes the spelling: Kalpna -> Kalpana.
    expect((await srv.call(`/api/ledgers/${ids.kalpana}`, { name: 'Kalpana Kirana' }, 'PUT')).name).toBe('Kalpana Kirana');
    pc.sync!.online = true;
    await pc.sync!.push();
    const st = stateOf(s.body.number)!;
    expect(['sent', 'kept'], `${st.state}: ${st.error}`).toContain(st.state);
  });

  it('an item only renamed online meanwhile: the PC bill still goes into the books, or is kept for checking, never thrown back', async () => {
    pc.sync!.online = true;
    await pc.cloudCopy!.run(true);
    pc.sync!.online = false;
    const tok = await pcLogin({ name: CLOUD_OWNER.name, password: CLOUD_OWNER.password });
    const s = await bill(tok);
    expect(s.status).toBe(200);
    expect((await srv.call(`/api/items/${ids.ghee}`, { name: 'Gowardhan Cow Ghee 1L' }, 'PUT')).name).toBe('Gowardhan Cow Ghee 1L');
    pc.sync!.online = true;
    await pc.sync!.push();
    const st = stateOf(s.body.number)!;
    expect(['sent', 'kept'], `${st.state}: ${st.error}`).toContain(st.state);
    // Whatever happened, the bill is not lost: it is in the cloud's books (regular or optional), or still on the PC.
    const book = await srv.call(`/api/reports/day-book?from=${today}&to=${today}`, undefined, 'GET');
    expect(book.some((v: any) => v.number === s.body.number || v.number === st.cloudNumber), 'the bill is nowhere in the cloud').toBe(true);
  });

  it('after a bill was refused and the copy refreshed, the next bill made offline is still queued to go up (not lost) and gets a number of its own', async () => {
    // A bill refused by the cloud (here: its party was deleted online meanwhile; a rename no longer refuses it, see
    // finding 8) is "failed"; the copy is refreshed.
    pc.sync!.online = true;
    await pc.cloudCopy!.run(true);
    pc.sync!.online = false;
    let tok = await pcLogin({ name: CLOUD_OWNER.name, password: CLOUD_OWNER.password });
    const groups = (await local('GET', '/api/groups', tok)).body;
    const temp = (await srv.call('/api/ledgers', { name: 'Lakshmi Store', group_id: groups.find((x: any) => x.name === 'Sundry Debtors').id })).id;
    pc.sync!.online = true; await pc.cloudCopy!.run(true); pc.sync!.online = false;
    tok = await pcLogin({ name: CLOUD_OWNER.name, password: CLOUD_OWNER.password });
    const a = await bill(tok, temp);
    expect(a.status).toBe(200);
    expect((await srv.call(`/api/ledgers/${temp}`, {}, 'DELETE')).ok).toBe(true);
    pc.sync!.online = true;
    await pc.sync!.sync();
    expect(stateOf(a.body.number)?.state).toBe('failed');
    // Next morning the internet is down again: a new bill on the PC.
    pc.sync!.online = false;
    tok = await pcLogin({ name: CLOUD_OWNER.name, password: CLOUD_OWNER.password });
    const waitingBefore = pc.sync!.status().waiting;
    const b = await bill(tok, ids.ramesh);
    expect(b.status).toBe(200);
    expect.soft(b.body.number, 'the same number as the refused bill is printed again').not.toBe(a.body.number);
    expect.soft(pc.sync!.status().waiting, 'the new bill is not in the list of entries waiting to go up').toBe(waitingBefore + 1);
    pc.sync!.online = true;
    await pc.sync!.push();
    const book = await srv.call(`/api/reports/day-book?from=${today}&to=${today}`, undefined, 'GET');
    expect(book.some((v: any) => v.total === b.body.total && v.particulars === 'Ramesh Stores' && v.number === (stateOf(b.body.number)?.cloudNumber ?? '-')), 'the new bill never reached the cloud').toBe(true);
  });

  // Added by the fixer (findings 3 and 7).
  it('a login\'s offline key made since the last copy reaches the PC with the minute-by-minute check; a login without one is warned at PC login', async () => {
    pc.sync!.online = true;
    await pc.cloudCopy!.run(true);
    const db = pc.store.get(C).books.db;
    const sita = (db.prepare(`SELECT id FROM users WHERE name='Sita'`).get() as { id: number }).id;
    db.prepare(`DELETE FROM offline_wraps WHERE user_id=?`).run(sita);
    pc.sync!.online = false;
    const warned = await local('POST', '/api/login', undefined, SITA);
    expect(warned.status).toBe(200);
    expect(warned.body.warning).toMatch(/log in once on Stockwell Cloud/);
    pc.sync!.online = true;
    await pc.sync!.refreshNumbers();
    expect(db.prepare(`SELECT 1 FROM offline_wraps WHERE user_id=?`).get(sita)).toBeTruthy();
    pc.sync!.online = false;
    expect((await local('POST', '/api/login', undefined, SITA)).body.warning).toBeUndefined();
  });

  it('an office PC on an older Windows app gets copies without the offline keys (it would refuse the table); the new app gets them', async () => {
    const key = pc.cloudCopy!.state().key;
    const tables = async (headers: Record<string, string>) => Object.keys((await unpackSnapshot(new Uint8Array(await (await fetch(`${srv.base}/api/copy/companies/${C}`, { headers: { authorization: `Bearer ${key}`, ...headers } })).arrayBuffer()))).tables);
    expect(await tables({})).not.toContain('offline_wraps');
    expect(await tables({ 'x-stockwell-pc': '2' })).toContain('offline_wraps');
  });
});
