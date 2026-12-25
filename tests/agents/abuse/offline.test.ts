// Abuse probes (Dec 25): the office PC working without internet, against Stockwell Cloud on this computer.
// Run: npx vitest run --mode cloud tests/agents/abuse/offline.test.ts
// Each it() asserts what SHOULD hold; a failing assertion is a finding (see the review report).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, onCloud, CLOUD_OWNER, type TestServer } from '../../e2e/server';
import { buildApp } from '../../../src/server/app';
import { Outbox } from '../../../src/server/offline';
import { offlineSigned, signOffline, unlockOfflineKey } from '../../../src/server/offlineKey';
import { addDays, financialYear, todayISO } from '../../../src/core/dates';

const C = '100000';
const today = todayISO();
const fy = financialYear(today).label;
let srv: TestServer;
type Pc = Awaited<ReturnType<typeof buildApp>>;
let pc1: Pc, pc2: Pc;
const ids: Record<string, number> = {};

async function local(pc: Pc, method: string, url: string, token?: string, payload?: unknown) {
  const r = await pc.app.inject({ method, url, payload, headers: { 'x-stockwell-company': C, ...(token ? { 'x-stockwell-token': token } : {}) } });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
}
const pcLogin = async (pc: Pc, name: string, password: string) => {
  const r = await local(pc, 'POST', '/api/login', undefined, { name, password });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.token as string;
};
async function linkPc(label: string): Promise<Pc> {
  const pc = await buildApp({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'abuse-pc-')), offline: true, uiDir: path.resolve('dist/ui') });
  const { code } = await srv.call('/api/copy-link', {});
  const v = await pc.cloudCopy!.link({ url: srv.base, code, label });
  expect(v).toMatchObject({ hasKey: true, last: { ok: true } });
  return pc;
}
/** Straight to the cloud's offline door with a PC's key, as the PC's push does. */
async function offlinePost(pc: Pc, body: unknown) {
  const r = await fetch(`${srv.base}/api/copy/companies/${C}/offline`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${pc.cloudCopy!.state().key}` }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) as any };
}
const dayBook = (from = addDays(today, -30), to = today) => srv.call(`/api/reports/day-book?from=${from}&asOf=${to}`, undefined, 'GET') as Promise<any[]>;
const stockOf = async (itemId: number) => (await srv.call('/api/items', undefined, 'GET')).find((x: any) => x.id === itemId).stock as number;
const bill = (qty: number, o: Record<string, unknown> = {}) => ({ type: 'sales', date: today, partyId: ids.ramesh, lines: [{ itemId: ids.ghee, qty, rate: 60000 }], ...o });
const recent = (pc: Pc, number: string) => pc.sync!.status().recent.find((r) => r.number === number);

/** Cuts the PC's next send off after the cloud has answered (the connection drops on the way back). */
async function withCutAfterSave<T>(fn: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  let cut = false;
  globalThis.fetch = (async (u: any, init?: any) => {
    const r = await real(u, init);
    if (!cut && String(u).endsWith('/offline')) { cut = true; throw new Error('connection reset'); }
    return r;
  }) as typeof fetch;
  try { return await fn(); } finally { globalThis.fetch = real; }
}

describe.runIf(onCloud)('abuse: office PC offline vs the cloud', () => {
  beforeAll(async () => {
    srv = await startServer({ name: 'abuse-offline', company: 'Abuse Offline Traders' });
    const groups = await srv.call('/api/groups', undefined, 'GET');
    const g = (n: string) => groups.find((x: any) => x.name === n).id;
    ids.debtors = g('Sundry Debtors');
    ids.creditors = g('Sundry Creditors');
    const units = await srv.call('/api/units', undefined, 'GET');
    ids.pcs = units.find((u: any) => u.symbol === 'Pcs').id;
    ids.ramesh = (await srv.call('/api/ledgers', { name: 'Ramesh Stores', group_id: ids.debtors })).id;
    ids.supplier = (await srv.call('/api/ledgers', { name: 'Parag Milk Foods Ltd', group_id: ids.creditors })).id;
    ids.ghee = (await srv.call('/api/items', { name: 'Cow Ghee 1L', unit_id: ids.pcs, hsn: '0405', gst_rate: 12, sale_rate: 60000 })).id;
    const p = await srv.call('/api/vouchers', { type: 'purchase', date: addDays(today, -10), partyId: ids.supplier, lines: [{ itemId: ids.ghee, qty: 500, rate: 55000 }] });
    expect(p.id, JSON.stringify(p)).toBeTruthy();
    expect((await srv.call('/api/users', { name: 'Ravi', role: 'operator', password: 'ravi-pass-1' })).id).toBeTruthy();
    // Ravi has logged in to Stockwell Cloud once (as staff do before working offline): that gives the office PC what
    // it needs to sign Ravi's entries (offlineKey.ts).
    const li = await fetch(`${srv.base}/api/cloud/login`, { method: 'POST', headers: { 'content-type': 'application/json', origin: srv.base }, body: JSON.stringify({ name: 'Ravi', password: 'ravi-pass-1' }) });
    expect(li.status).toBe(200);
    pc1 = await linkPc('Counter 1');
    pc2 = await linkPc('Counter 2');
  }, 180_000);
  afterAll(async () => { await pc1?.app.close(); await pc2?.app.close(); await srv?.close(); });

  it('two PCs push their outboxes at the same moment: every bill once, numbers unique and without a gap', async () => {
    const t1 = await pcLogin(pc1, 'Ravi', 'ravi-pass-1');
    const t2 = await pcLogin(pc2, CLOUD_OWNER.name, CLOUD_OWNER.password);
    const made: string[] = [];
    for (let i = 0; i < 4; i++) {
      const a = await local(pc1, 'POST', '/api/vouchers', t1, bill(1, { narration: `pc1-${i}` }));
      const b = await local(pc2, 'POST', '/api/vouchers', t2, bill(1, { narration: `pc2-${i}` }));
      expect([a.status, b.status]).toEqual([200, 200]);
      made.push(a.body.number, b.body.number);
    }
    // Both continued from the same next number, so they printed the same numbers.
    expect(new Set(made).size).toBe(4);
    pc1.sync!.online = true; pc2.sync!.online = true;
    const [r1, r2] = await Promise.all([pc1.sync!.push(), pc2.sync!.push()]);
    expect(r1.sent + r2.sent, JSON.stringify({ r1, r2, e: [...pc1.sync!.status().recent, ...pc2.sync!.status().recent].filter((x) => x.state !== "sent") })).toBe(8);
    const sales = (await dayBook(today, today)).filter((v) => v.type === 'sales' && !v.optional);
    const nums = sales.map((v) => Number(v.number.split('/')[2])).sort((a, b) => a - b);
    expect(new Set(nums).size).toBe(nums.length);
    expect(nums).toEqual(Array.from({ length: nums.length }, (_, i) => i + 1));
    expect(sales.filter((v) => /^pc[12]-/.test(v.narration ?? '')).length).toBe(8);
    await pc1.sync!.sync(); await pc2.sync!.sync();
  }, 120_000);

  it('a party deleted online while the PC is offline: the offline bill must not land on another party that took its id', async () => {
    // A new party online; the PC's copy is refreshed so it knows it.
    const temp = await srv.call('/api/ledgers', { name: 'Temp Kirana', group_id: ids.debtors });
    pc1.sync!.online = true;
    await pc1.sync!.sync();
    // (A copy is fetched at most hourly unless asked for: asked for, so the PC has Temp Kirana.)
    await pc1.cloudCopy!.run(true);
    pc1.sync!.online = false;
    const t = await pcLogin(pc1, 'Ravi', 'ravi-pass-1');
    // Offline: a bill to Temp Kirana.
    const s = await local(pc1, 'POST', '/api/vouchers', t, bill(1, { partyId: temp.id, narration: 'for temp kirana' }));
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    // Online meanwhile: Temp Kirana was a mistake and is deleted (it had no entries), and a new party is made.
    const del = await srv.call(`/api/ledgers/${temp.id}`, {}, 'DELETE');
    expect(del?.error ?? 'ok').toBe('ok');
    const other = await srv.call('/api/ledgers', { name: 'Sharma Medical Hall', group_id: ids.debtors });
    // Precondition of the clash: the id was given again (ledgers.id is INTEGER PRIMARY KEY without AUTOINCREMENT).
    expect(other.id).toBe(temp.id);
    pc1.sync!.online = true;
    await pc1.sync!.push();
    const row = (await dayBook(today, today)).find((v) => (v.narration ?? '').includes('for temp kirana'));
    // What should hold: the bill is not booked to Sharma Medical Hall, who never bought anything.
    expect(row?.particulars, `offline bill for Temp Kirana booked to: ${JSON.stringify(row)}`).not.toBe('Sharma Medical Hall');
    await pc1.sync!.sync();
  }, 90_000);

  it('a bill refused for stock whose answer was lost: sent again, the PC must not mark it "sent" (it is only an optional voucher)', async () => {
    pc1.sync!.online = false;
    const t = await pcLogin(pc1, 'Ravi', 'ravi-pass-1');
    const s = await local(pc1, 'POST', '/api/vouchers', t, bill(100, { narration: 'big offline' }));
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    // Online meanwhile: almost all the stock goes.
    const left = await stockOf(ids.ghee);
    expect((await srv.call('/api/vouchers', bill(left - 5))).id).toBeTruthy();
    pc1.sync!.online = true;
    await withCutAfterSave(() => pc1.sync!.push());
    await pc1.sync!.push();
    const mine = recent(pc1, s.body.number);
    const inCloud = (await dayBook(today, today)).filter((v) => (v.narration ?? '').includes('big offline'));
    expect(inCloud).toHaveLength(1);
    expect(inCloud[0].optional).toBeTruthy();
    // The PC must tell the counter it was NOT billed (kept for checking), not that it went up as a bill.
    expect({ state: mine?.state }, JSON.stringify(mine)).toEqual({ state: 'kept' });
    ids.kept = inCloud[0].id;
  }, 90_000);

  it('a kept bill made regular by the Owner keeps the number already printed and handed to the customer', async () => {
    // The outbox entry of a bill printed offline with the series' next number, refused for stock when it goes up.
    const printed = (await srv.call(`/api/vouchers/next-number?type=sales&date=${today}`, undefined, 'GET')).number;
    const r = await offlinePost(pc1, { user: 'Ravi', kind: 'voucher', input: { ...bill(100000, { narration: 'kept then regular' }), number: printed, clientKey: `pc-kept-${Date.now()}` } });
    expect(r.body?.kept?.number, JSON.stringify(r.body)).toBe(printed);
    const kept = await srv.call(`/api/vouchers/${r.body.kept.id}`, undefined, 'GET');
    // The Owner checks the kept bill, corrects the quantity and makes it regular (Ctrl+L).
    const put = await srv.call(`/api/vouchers/${kept.id}`, { type: 'sales', date: kept.date, partyId: kept.party_id, number: printed, optional: false, rev: kept.rev, narration: 'kept then regular', lines: [{ itemId: ids.ghee, qty: 1, rate: 60000 }] }, 'PUT');
    expect(put.number, JSON.stringify(put).slice(0, 300)).toBe(printed);
  }, 60_000);

  it('a bill saved in the cloud whose answer was lost, then the period gets locked: sent again, it must not be reported as failed', async () => {
    pc1.sync!.online = false;
    const t = await pcLogin(pc1, CLOUD_OWNER.name, CLOUD_OWNER.password);
    const yesterday = addDays(today, -1);
    const s = await local(pc1, 'POST', '/api/vouchers', t, bill(1, { date: yesterday, narration: 'locked later' }));
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    pc1.sync!.online = true;
    // Saved in the cloud, the answer lost on the way back.
    await withCutAfterSave(() => pc1.sync!.push());
    // The Owner files GSTR-1 and locks the books up to yesterday.
    const lock = await srv.call('/api/company', { lock_upto: yesterday }, 'PUT');
    expect(lock?.error ?? 'ok').toBe('ok');
    await pc1.sync!.push();
    const mine = recent(pc1, s.body.number);
    const inCloud = (await dayBook(yesterday, yesterday)).filter((v) => (v.narration ?? '').includes('locked later'));
    await srv.call('/api/company', { lock_upto: '' }, 'PUT');
    expect(inCloud.filter((v) => !v.optional)).toHaveLength(1);
    // The bill IS in the books; the PC should show it as sent, else the counter re-enters it (a duplicate).
    expect(mine?.state, JSON.stringify(mine)).toBe('sent');
  }, 90_000);

  it('a 4-day outage: the operator\'s bills from the first day still go into the books when the internet is back', async () => {
    // The outbox item the PC holds for a bill Ravi made 4 days ago (the day the internet went), sent today.
    const date = addDays(today, -4);
    const nextNo = (await srv.call(`/api/vouchers/next-number?type=sales&date=${date}`, undefined, 'GET')).number;
    // Signed as the PC signs Ravi's entries (with the secret Ravi's password unlocks there; see offlineKey.ts), and sent
    // with the time it was made (4 days ago).
    const clientKey = `pc-outage-${Date.now()}`;
    const books = pc1.store.get(C).books;
    const uid = (books.db.prepare(`SELECT id FROM users WHERE name='Ravi'`).get() as { id: number }).id;
    const secret = unlockOfflineKey(books.db, uid, 'ravi-pass-1');
    expect(secret).toBeTruthy();
    const r = await offlinePost(pc1, { user: 'Ravi', kind: 'voucher', sig: signOffline(secret!, offlineSigned(C, 'voucher', 'Ravi', clientKey)), at: `${date}T10:00:00.000Z`, input: { ...bill(1, { date, narration: 'outage day 1' }), number: nextNo, clientKey } });
    // Ravi was allowed to bill that date on the PC that day. In the cloud it should become a regular bill, not an optional one.
    expect({ status: r.status, kept: !!r.body?.kept }, JSON.stringify(r.body)).toEqual({ status: 200, kept: false });
  }, 60_000);

  it('a PC whose clock is a year ahead: its bill must not open next year\'s series as a regular bill', async () => {
    pc1.sync!.online = false;
    const t = await pcLogin(pc1, CLOUD_OWNER.name, CLOUD_OWNER.password);
    const future = addDays(today, 400);
    const s = await local(pc1, 'POST', '/api/vouchers', t, bill(1, { date: future, narration: 'clock ahead' }));
    pc1.sync!.online = true;
    await pc1.sync!.push();
    const row = (await dayBook(future, future)).find((v) => (v.narration ?? '').includes('clock ahead'));
    // An offline bill dated a year ahead should be held for checking (optional), like one dated too far back.
    expect({ pcStatus: s.status, regularInCloud: !!row && !row.optional }, JSON.stringify(row)).not.toEqual({ pcStatus: 200, regularInCloud: true });
  }, 60_000);

  it('a PC key alone (no login) cannot put a party with an opening balance into the books', async () => {
    const before = await srv.call(`/api/reports/trial-balance?asOf=${today}`, undefined, 'GET');
    const r = await offlinePost(pc1, { user: 'ghost-no-such-login', kind: 'ledger', input: { name: 'Ghost Debtor', group_id: ids.debtors, opening: 987654321 } });
    const ledgers = await srv.call('/api/ledgers', undefined, 'GET');
    const ghost = ledgers.find((l: any) => l.name === 'Ghost Debtor');
    const after = await srv.call(`/api/reports/trial-balance?asOf=${today}`, undefined, 'GET');
    expect({ status: r.status, made: !!ghost, opening: ghost?.opening ?? 0 }, `tb before ${JSON.stringify(before).slice(0, 120)} after ${JSON.stringify(after).slice(0, 120)}`).toEqual({ status: 403, made: false, opening: 0 });
  }, 60_000);

  it('a Billing operator (who may not enter opening stock) cannot do so through the offline door once disabled', async () => {
    const users = await srv.call('/api/users', undefined, 'GET');
    const ravi = users.find((u: any) => u.name === 'Ravi');
    await srv.call(`/api/users/${ravi.id}`, { active: false }, 'PUT');
    const r = await offlinePost(pc1, { user: 'Ravi', kind: 'item', input: { name: 'Phantom Stock', unit_id: ids.pcs, opening_qty: 100000, opening_value: 9000000000 } });
    await srv.call(`/api/users/${ravi.id}`, { active: true }, 'PUT');
    const item = (await srv.call('/api/items', undefined, 'GET')).find((x: any) => x.name === 'Phantom Stock');
    // Decided Dec 25: a disabled maker's offline party or item is still made (their offline bills, kept aside for the
    // Owner, need it), but never with an opening balance or opening stock on the key's word.
    expect({ value: item?.opening_value ?? 0, qty: item?.opening_qty ?? 0 }, JSON.stringify(r)).toEqual({ value: 0, qty: 0 });
  }, 60_000);

  it('an offline party with the name of an existing supplier is not silently merged into the supplier', async () => {
    pc1.sync!.online = true; await pc1.sync!.sync(); pc1.sync!.online = false;
    const t = await pcLogin(pc1, 'Ravi', 'ravi-pass-1');
    // Online meanwhile: a supplier "Ganesh Traders" is made. Offline: a customer "Ganesh Traders" with a bill.
    await srv.call('/api/ledgers', { name: 'Ganesh Traders', group_id: ids.creditors });
    const p = await local(pc1, 'POST', '/api/ledgers', t, { name: 'Ganesh Traders', group_id: ids.debtors });
    expect(p.status).toBe(200);
    const s = await local(pc1, 'POST', '/api/vouchers', t, bill(1, { partyId: p.body.id, narration: 'ganesh customer' }));
    expect(s.status).toBe(200);
    pc1.sync!.online = true;
    await pc1.sync!.push();
    const ledgers = await srv.call('/api/ledgers', undefined, 'GET');
    const g = ledgers.filter((l: any) => /^ganesh traders/i.test(l.name));
    const row = (await dayBook(today, today)).find((v) => (v.narration ?? '').includes('ganesh customer'));
    const sales = row ? await srv.call(`/api/vouchers/${row.id}`, undefined, 'GET') : null;
    const party = ledgers.find((l: any) => l.id === sales?.party_id);
    // A sales bill should not be posted to a Sundry Creditor without anyone being told.
    expect({ group: party?.group_id, kept: !!row?.optional }, JSON.stringify({ g, row })).not.toEqual({ group: ids.creditors, kept: false });
  }, 90_000);

  it('a stale PC whose link was removed: its waiting bills stay waiting (not lost), and it says it is unlinked', async () => {
    pc2.sync!.online = false;
    const t = await pcLogin(pc2, CLOUD_OWNER.name, CLOUD_OWNER.password);
    const s = await local(pc2, 'POST', '/api/vouchers', t, bill(1, { narration: 'stale pc' }));
    expect(s.status).toBe(200);
    const keys = await srv.call('/api/cloud-copy-keys', undefined, 'GET');
    const k = keys.find((x: any) => x.label === 'Counter 2');
    await srv.call(`/api/cloud-copy-keys/${k.id}`, {}, 'DELETE');
    pc2.sync!.online = true;
    await pc2.sync!.push();
    await pc2.sync!.push();
    const st = pc2.sync!.status();
    expect(st.waiting).toBe(1);
    expect(st.lastError).toMatch(/no longer linked/);
    expect((await dayBook(today, today)).some((v) => (v.narration ?? '').includes('stale pc'))).toBe(false);
    // Linked again: what waited goes up once.
    const { code } = await srv.call('/api/copy-link', {});
    await pc2.cloudCopy!.link({ url: srv.base, code, label: 'Counter 2 again' });
    await pc2.sync!.push();
    expect((await dayBook(today, today)).filter((v) => (v.narration ?? '').includes('stale pc'))).toHaveLength(1);
  }, 90_000);

  it('the same outbox entry replayed 5 times in parallel (two PCs restored from one disk image) saves one bill', async () => {
    const nextNo = (await srv.call(`/api/vouchers/next-number?type=sales&date=${today}`, undefined, 'GET')).number;
    const body = { user: 'Ravi', kind: 'voucher', input: { ...bill(100000, { narration: 'replayed x5' }), number: nextNo, clientKey: `pc-replay-${Date.now()}` } };
    const rs = await Promise.all(Array.from({ length: 5 }, () => offlinePost(pc1, body)));
    const rows = (await dayBook(today, today)).filter((v) => (v.narration ?? '').includes('replayed x5'));
    expect(rows.length, JSON.stringify(rs.map((r) => [r.status, r.body?.number]))).toBe(1);
    // Every answer to the same entry should say the same thing (here: kept as optional), never 'saved' for some.
    const said = rs.map((r) => (r.body?.kept ? `kept ${r.body.kept.id}` : r.status === 200 ? `saved ${r.body?.id} optional=${r.body?.optional}` : `${r.status}`));
    expect(new Set(said).size, said.join(' | ')).toBe(1);
  }, 60_000);
});

describe('abuse: the outbox file on the PC', () => {
  it('a damaged outbox file is not silently replaced by an empty one (the unsent bills would be lost)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abuse-outbox-'));
    const file = path.join(dir, 'outbox.json');
    const ob = new Outbox(file);
    ob.add({ company: C, kind: 'voucher', localId: 7, number: `S/${fy}/7`, input: { type: 'sales' }, user: 'Ravi' });
    const good = fs.readFileSync(file, 'utf8');
    // A disk error or antivirus leaves the file cut short.
    fs.writeFileSync(file, good.slice(0, Math.floor(good.length / 2)));
    let reopened: Outbox | null = null;
    let threw = false;
    try { reopened = new Outbox(file); } catch { threw = true; }
    if (reopened) reopened.add({ company: C, kind: 'voucher', localId: 8, number: `S/${fy}/8`, input: { type: 'sales' }, user: 'Ravi' });
    const kept = fs.readdirSync(dir).filter((n) => n !== 'outbox.json' && n !== 'outbox.json.tmp');
    // Either it refuses to start, or the damaged file is kept aside for recovery: never overwritten in silence.
    expect(threw || kept.length > 0, `files: ${fs.readdirSync(dir).join(', ')}; waiting after reopen: ${reopened?.waiting().length}`).toBe(true);
  });
});
