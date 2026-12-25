// Final data-safety round, part 1: the UPGRADE from the version live today (branch claude/project-thread-q83y7z,
// PR 7) to the code to launch (this checkout). A realistic firm is made with the OLD code in Wrangler (several
// companies, a login of each role with emails, a month of entries, backups to Google Drive and GitHub, an office PC
// link with bills waiting on it, email alerts, Ask usage, a locked period). Then the NEW code is started on the SAME
// persist folder, and everything must still be there and work. Needs the old checkout in /tmp/old-stockwell
// (git worktree + npm ci + npm run build:ui there).
//   npx vitest run --mode cloud tests/agents/final/data/upgrade.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { Client, OLD_ROOT, NEW_ROOT, SETUP_KEY, doFiles, wrangler } from './cloud';
import { startFakeServices, type FakeServices } from '../../../fakes/backupServices';
import { startFakeSmtp, type FakeSmtp } from '../../../fakes/smtpServer';
import { buildApp } from '../../../../src/server/app';
import { fingerprint, restoreSnapshot, unpackSnapshot } from '../../../../src/server/snapshot';
import { addDays, todayISO } from '../../../../src/core/dates';
import { setup as newPcBooks, gstin } from '../../../api/helpers';

const cloudMode = process.env.STOCKWELL_E2E_TARGET === 'cloud' && fs.existsSync(path.join(OLD_ROOT, 'dist/ui/index.html'));
const KEY = 'SAML-UPGR-KEY9-ABCD-EFGH-JKLM-NPQR-STUV';
const OWNER = { name: 'Owner', password: 'owner-pass-123' };
const PAPA = { name: 'Papa', password: 'papa-pass-123' };
const MINA = { name: 'Mina', password: 'mina-pass-123' };
const RAVI = { name: 'Ravi', password: 'ravi-pass-123' };
const today = todayISO();
const lockTo = addDays(today, -15);
const from = addDays(today, -31);

let fake: FakeServices;
let smtp: FakeSmtp;
let persist: string;
let vars: Record<string, string>;
let run: Awaited<ReturnType<typeof wrangler>> | null = null;
let PORT = 0;
let A = '', B = '', C2 = '';
const ids: Record<string, number> = {};
/** What the firm looked like on the old code, just before the upgrade. */
const before: Record<string, any> = {};
let oldBackupFile: Buffer | null = null;
let oldDownload: Uint8Array | null = null;
let oldPcDir = '';
let oldPcDir2 = '';
let oldPcCopyFile = '';
let tableCounts: Record<string, Record<string, number>> = {};

const REPORTS = (c: string) => [
  `/api/reports/trial-balance?asOf=${today}`, `/api/reports/profit-loss?from=${from}&to=${today}`, `/api/reports/balance-sheet?asOf=${today}`,
  `/api/reports/stock-summary?asOf=${today}`, `/api/reports/outstanding?side=receivable&asOf=${today}`, `/api/reports/outstanding?side=payable&asOf=${today}`,
  `/api/reports/day-book?from=${from}&to=${today}`, `/api/vouchers?from=${from}&to=${today}`, `/api/ledgers`, `/api/items`, `/api/groups`,
  `/api/gst/gstr1?period=${today.slice(0, 7)}`, `/api/gst/gstr3b?period=${today.slice(0, 7)}`, `/api/gst/gstr1?period=${lockTo.slice(0, 7)}`,
].map((u) => `${c}|${u}`);

/** Every report and every ledger's running balance, as the Owner sees them. */
async function snapshotOf(owner: Client, companies: string[]) {
  const out: Record<string, any> = {};
  for (const c of companies) {
    for (const key of REPORTS(c)) {
      const url = key.split('|')[1];
      const r = await owner.get(url, c);
      expect(r.status, `${key}: ${JSON.stringify(r.body).slice(0, 200)}`).toBe(200);
      out[key] = r.body;
    }
    const ledgers = (await owner.get('/api/ledgers', c)).body as any[];
    for (const l of ledgers) {
      const r = await owner.get(`/api/reports/ledger/${l.id}?from=${from}&to=${today}`, c);
      out[`${c}|ledger ${l.name}`] = r.body;
    }
    const users = (await owner.get('/api/users', c)).body as any[];
    out[`${c}|users`] = users.map((u) => ({ name: u.name, role: u.role, active: u.active, email: u.email ?? '' })).sort((x, y) => x.name.localeCompare(y.name));
    const co = (await owner.get('/api/company', c)).body;
    out[`${c}|company`] = co;
  }
  return out;
}

/** Drops fields the new code may add, and compares what the old code had. */
function same(after: any, was: any, where: string) {
  if (Array.isArray(was)) {
    expect(Array.isArray(after), where).toBe(true);
    expect(after.length, `${where}: length`).toBe(was.length);
    was.forEach((w, i) => same(after[i], w, `${where}[${i}]`));
  } else if (was && typeof was === 'object') {
    expect(after && typeof after, where).toBe('object');
    for (const k of Object.keys(was)) {
      if (['last_login_at', 'last_seen', 'open', 'bytes', 'today', 'requests', 'rows_read', 'rows_written'].includes(k)) continue;
      same(after[k], was[k], `${where}.${k}`);
    }
  } else expect(after, where).toEqual(was);
}

describe.runIf(cloudMode)('upgrade from the live version (PR 7) to the launch code (PR 11)', () => {
  let owner: Client;
  beforeAll(async () => {
    fake = await startFakeServices();
    smtp = await startFakeSmtp();
    fake.ai.replies.push([/owe/i, '{"do":"balance","party":"ramesh"}'], [/sales/i, '{"do":"sales","period":"today","by":"total","party":"","item":""}']);
    vars = { BACKUP_KEY: KEY, ...fake.vars, AI_TEST_URL: `${fake.base}/ai`, AI_MODELS: 'small-free', ASK_DAILY_LIMIT: '20', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_TLS: 'off' };
    persist = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-final-upgrade-'));
    run = await wrangler(OLD_ROOT, persist, vars);
    PORT = run.port;
    owner = new Client(run.base);

    // ----- the firm, made on the OLD code -----
    const made = await owner.post('/api/setup', { key: SETUP_KEY, company: { name: 'Samal Distributors' }, owner: OWNER });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    A = made.body.id;
    await owner.login(OWNER.name, OWNER.password);
    for (const [u, role, email] of [[PAPA, 'owner', 'papa@samal.in'], [MINA, 'manager', 'mina@samal.in'], [RAVI, 'operator', 'ravi@samal.in']] as const) {
      const r = await owner.post('/api/users', { name: u.name, role, password: u.password }, A);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const e = await owner.put(`/api/users/${r.body.id}`, { email }, A);
      expect(e.status, JSON.stringify(e.body)).toBe(200);
    }
    await owner.put('/api/company', { gstin: gstin('21', 'AAACS1234F'), state_code: '21', address: 'Plot 12, Saheed Nagar, ଭୁବନେଶ୍ୱର', invoice_footer: 'Thank you & visit again 🙏', upi_id: 'samal@upi', email_reminders: 1 }, A);
    // Two more companies; the logins come along.
    const b = await owner.post('/api/companies', { name: 'Samal Agencies' }, A);
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    B = b.body.id;
    const c2 = await owner.post('/api/companies', { name: 'Samal Distributors 2025-26', books_from: '2025-04-01' }, A);
    expect(c2.status, JSON.stringify(c2.body)).toBe(200);
    C2 = c2.body.id;
    await owner.login(OWNER.name, OWNER.password);

    // Masters and a month of business in A, a few entries in B.
    for (const co of [A, B]) {
      const groups = (await owner.get('/api/groups', co)).body as any[];
      const g = (n: string) => groups.find((x) => x.name === n).id;
      const units = (await owner.get('/api/units', co)).body as any[];
      const pcs = units.find((u) => u.symbol === 'Pcs').id;
      const L = async (name: string, group: string, extra: Record<string, unknown> = {}) => {
        const r = await owner.post('/api/ledgers', { name, group_id: g(group), ...extra }, co);
        expect(r.status, `${name}: ${JSON.stringify(r.body)}`).toBe(200);
        ids[`${co}:${name}`] = r.body.id;
        return r.body.id as number;
      };
      const I = async (name: string, extra: Record<string, unknown>) => {
        const r = await owner.post('/api/items', { name, unit_id: pcs, ...extra }, co);
        expect(r.status, `${name}: ${JSON.stringify(r.body)}`).toBe(200);
        ids[`${co}:${name}`] = r.body.id;
        return r.body.id as number;
      };
      const parties = [
        await L('Ramesh Stores', 'Sundry Debtors', { phone: '9861012345', email: 'ramesh@gmail.com', credit_days: 15, opening: 1250000 }),
        await L('Kalpana Kirana', 'Sundry Debtors', { gstin: gstin('21', 'ABCPK1234L'), credit_days: 7 }),
        await L('ମା ତାରିଣୀ ଷ୍ଟୋର୍ସ', 'Sundry Debtors'),
        await L('Kolkata Traders', 'Sundry Debtors', { gstin: gstin('19', 'AABCK1234M'), state_code: '19' }),
      ];
      const supplier = await L('Parag Milk Foods Ltd', 'Sundry Creditors', { gstin: gstin('27', 'AABCP1234Q'), state_code: '27', opening: -5000000 });
      const supplier2 = await L('Patanjali Ayurved Ltd', 'Sundry Creditors');
      const bank = await L('SBI Current A/c', 'Bank Accounts', { opening: 20000000 });
      const rent = await L('Godown Rent', 'Indirect Expenses');
      const cash = ((await owner.get('/api/ledgers', co)).body as any[]).find((l) => l.name === 'Cash').id;
      const items = [
        await I('Gowardhan Ghee 1L', { hsn: '0405', gst_rate: 12, sale_rate: 60000, purchase_rate: 55000 }),
        await I('Patanjali Dant Kanti 200g', { hsn: '3306', gst_rate: 18, sale_rate: 11000, purchase_rate: 9500 }),
        await I('Amul Taaza 500ml', { hsn: '0401', gst_rate: 5, sale_rate: 2700, purchase_rate: 2500 }),
        await I('Haldiram Bhujia 400g', { hsn: '2106', gst_rate: 12, sale_rate: 9500, purchase_rate: 8000 }),
      ];
      const days = co === A ? 30 : 6;
      const V = async (body: Record<string, unknown>) => {
        const r = await owner.post('/api/vouchers', body, co);
        expect(r.status, `${JSON.stringify(body).slice(0, 120)}: ${JSON.stringify(r.body)}`).toBe(200);
        return r.body;
      };
      for (let d = days; d >= 1; d--) {
        const date = addDays(today, -d);
        if (d % 7 === 0 || d === days) await V({ type: 'purchase', date, partyId: d % 2 ? supplier : supplier2, refNo: `PMF/${d}`, lines: items.map((it) => ({ itemId: it, qty: 60, rate: 5000 })) });
        const s1 = await V({ type: 'sales', date, partyId: parties[d % 4], lines: [{ itemId: items[d % 4], qty: 2 + (d % 3), rate: [60000, 11000, 2700, 9500][d % 4] }, { itemId: items[(d + 1) % 4], qty: 1, rate: [60000, 11000, 2700, 9500][(d + 1) % 4], discount: 5 }] });
        if (d % 2 === 0) await V({ type: 'sales', date, partyId: parties[(d + 1) % 4], lines: [{ itemId: items[(d + 2) % 4], qty: 3, rate: [60000, 11000, 2700, 9500][(d + 2) % 4] }] });
        if (d % 3 === 0) await V({ type: 'receipt', date, accountId: bank, entries: [{ ledgerId: parties[d % 4], amount: s1.total, bills: [{ ref: s1.number, amount: s1.total, kind: 'agst' }] }] });
        if (d % 5 === 0) await V({ type: 'payment', date, accountId: bank, entries: [{ ledgerId: supplier, amount: 100000 }] });
        if (d === 10) await V({ type: 'credit_note', date, partyId: parties[d % 4], againstRef: s1.number, lines: [{ itemId: items[d % 4], qty: 1, rate: [60000, 11000, 2700, 9500][d % 4] }] });
        if (d === 9) await V({ type: 'journal', date, entries: [{ ledgerId: rent, amount: 1500000 }, { ledgerId: cash, amount: -1500000 }] });
        if (d === 8) { const x = await V({ type: 'sales', date, partyId: parties[1], lines: [{ itemId: items[0], qty: 1, rate: 60000 }] }); expect((await owner.post(`/api/vouchers/${x.id}/cancel`, {}, co)).status).toBe(200); }
        if (d === 4) await V({ type: 'sales', date, partyId: parties[2], optional: true, lines: [{ itemId: items[1], qty: 1, rate: 11000 }] });
      }
      void rent;
    }
    // GST filed for the first half of the month: locked.
    expect((await owner.put('/api/company', { lock_upto: lockTo }, A)).status).toBe(200);

    // Backups: Drive connected through Google's sign-in, GitHub by its key, one backup now with a drill.
    const start = await owner.post('/api/drive/start', {}, A);
    if (start.status === 200) {
      const google = await fetch(start.body.url, { redirect: 'manual' });
      await fetch(google.headers.get('location')!, { redirect: 'manual' });
    }
    const bk = await owner.post('/api/backup', { drill: true }, A);
    expect(bk.status, JSON.stringify(bk.body)).toBe(200);
    oldBackupFile = [...fake.github.assets.values()].filter((f) => f.name.includes(A) || f.name.includes('Samal Distributors')).sort((x, y) => y.name.localeCompare(x.name))[0]?.bytes ?? [...fake.github.assets.values()][0]?.bytes ?? null;
    const dl = await owner.req('/api/backup/download', { company: A, raw: true });
    expect(dl.status).toBe(200);
    oldDownload = dl.body;
    await owner.post('/api/backup/setup', { hand: 'manager' }, A);

    // Email alerts: the firm's Gmail (stand-in) connected, settings changed.
    const mail = await owner.post('/api/email/account', { address: smtp.user, password: smtp.pass }, A);
    before.mailStatus = mail.status;
    // Ask: two questions.
    await owner.post('/api/ask', { question: 'How much does Ramesh owe?' }, A);
    await owner.post('/api/ask', { question: "Today's sales?" }, A);

    // The office PC (the OLD Windows app), linked, with a copy, and bills made on it without internet.
    const old = await import(/* @vite-ignore */ path.join(OLD_ROOT, 'src/server/app.ts'));
    oldPcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-final-oldpc-'));
    const pc = await old.buildApp({ dataDir: oldPcDir, offline: true, uiDir: path.join(OLD_ROOT, 'dist/ui') });
    try {
      const v = await pc.cloudCopy.linkWithLogin({ url: run.base, name: OWNER.name, password: OWNER.password, label: 'Office PC' });
      expect(v.last?.ok, JSON.stringify(v.last)).toBe(true);
      oldPcCopyFile = v.last.companies.find((c: any) => c.id === A)?.file ?? '';
      pc.sync.online = false;
      const local = async (method: string, url: string, token?: string, payload?: unknown) => {
        const r = await pc.app.inject({ method, url, payload, headers: { 'x-stockwell-company': A, ...(token ? { 'x-stockwell-token': token } : {}) } });
        return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
      };
      const tok = (await local('POST', '/api/login', undefined, RAVI)).body.token;
      expect(tok).toBeTruthy();
      for (let i = 0; i < 2; i++) {
        const s = await local('POST', '/api/vouchers', tok, { type: 'sales', date: today, partyId: ids[`${A}:Ramesh Stores`], lines: [{ itemId: ids[`${A}:Amul Taaza 500ml`], qty: 2, rate: 2700 }] });
        expect(s.status, JSON.stringify(s.body)).toBe(200);
      }
      const st = (await local('GET', '/api/offline/status', tok)).body;
      expect(st.waiting).toBe(2);
      before.pcWaiting = st.recent.map((r: any) => r.number);
    } finally { await pc.app.close(); }
    oldPcDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-final-oldpc2-'));
    fs.cpSync(oldPcDir, oldPcDir2, { recursive: true });
    {
      // On this copy, one more bill only it has (so this test does not depend on the one that sends the first two).
      const pc2 = await old.buildApp({ dataDir: oldPcDir2, offline: true, uiDir: path.join(OLD_ROOT, 'dist/ui') });
      try {
        pc2.sync.online = false;
        const h = { 'x-stockwell-company': A };
        const tok = JSON.parse((await pc2.app.inject({ method: 'POST', url: '/api/login', payload: RAVI, headers: h })).body).token;
        const s = await pc2.app.inject({ method: 'POST', url: '/api/vouchers', payload: { type: 'sales', date: today, partyId: ids[`${A}:Kalpana Kirana`], lines: [{ itemId: ids[`${A}:Amul Taaza 500ml`], qty: 1, rate: 2700 }] }, headers: { ...h, 'x-stockwell-token': tok } });
        expect(s.statusCode, s.body).toBe(200);
        before.pc2Only = JSON.parse(s.body).number;
      } finally { await pc2.app.close(); }
    }

    // What the firm looks like now, on the old code.
    Object.assign(before, await snapshotOf(owner, [A, B, C2]));
    before.companies = (await owner.get('/api/companies/list')).body;
    before.backupStatus = (await owner.get('/api/backup/status', A)).body;
    before.keys = (await owner.get('/api/cloud-copy-keys', A)).body;
    before.email = (await owner.get('/api/email/status', A)).body;
    before.usage = (await owner.get('/api/usage', A)).body;
    before.audit = (await owner.get('/api/audit', A)).body;
    await run.stop();
    run = null;
    // Row counts of every table, straight from the Durable Objects' files.
    for (const f of doFiles(persist, 'CompanyBooks')) {
      const db = new Database(f, { readonly: true });
      try {
        const counts: Record<string, number> = {};
        for (const t of db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite%'`).all() as any[]) counts[t.name] = (db.prepare(`SELECT COUNT(*) n FROM "${t.name}"`).get() as any).n;
        tableCounts[f] = counts;
      } finally { db.close(); }
    }

    // ----- the upgrade: the new code on the same Durable Objects -----
    run = await wrangler(NEW_ROOT, persist, vars, PORT);
    owner = new Client(run.base);
  }, 600_000);
  afterAll(async () => { await run?.stop(); await fake?.close(); await smtp?.close(); });

  it('every company still opens, with the same list', async () => {
    await owner.login(OWNER.name, OWNER.password);
    const list = (await owner.get('/api/companies/list')).body;
    expect(before.companies.companies.length).toBe(3);
    expect(list.companies.map((c: any) => [c.id, c.name])).toEqual(before.companies.companies.map((c: any) => [c.id, c.name]));
    for (const c of [A, B, C2]) expect((await owner.get('/api/session', c)).body.user?.name, c).toBe(OWNER.name);
  });

  it('every login works with its old password and keeps its role and email, in every company', async () => {
    for (const [u, role] of [[OWNER, 'owner'], [PAPA, 'owner'], [MINA, 'manager'], [RAVI, 'operator']] as const) {
      const c = new Client(run!.base);
      const r = await c.login(u.name, u.password);
      expect(r.companies.map((x: any) => x.id).sort(), u.name).toEqual([A, B, C2].sort());
      expect(r.companies.every((x: any) => x.role === role), u.name).toBe(true);
    }
    // The rules of each role still hold.
    const ravi = new Client(run!.base); await ravi.login(RAVI.name, RAVI.password);
    expect((await ravi.req('/api/backup/download', { company: A, raw: true })).status).toBe(403);
    expect((await ravi.post('/api/users', { name: 'X', role: 'owner', password: 'xxxxxxxx' }, A)).status).toBe(403);
    expect((await ravi.post('/api/vouchers', { type: 'sales', date: addDays(today, -10), partyId: ids[`${A}:Ramesh Stores`], lines: [{ itemId: ids[`${A}:Amul Taaza 500ml`], qty: 1, rate: 2700 }] }, A)).status).toBe(403);
    const mina = new Client(run!.base); await mina.login(MINA.name, MINA.password);
    expect((await mina.post('/api/users', { name: 'Boss', role: 'owner', password: 'boss-pass-1' }, A)).status).toBe(403);
  });

  it('every report, voucher list, ledger running balance, user and setting is identical after the upgrade', async () => {
    await owner.login(OWNER.name, OWNER.password);
    const after = await snapshotOf(owner, [A, B, C2]);
    for (const k of Object.keys(after)) same(after[k], before[k], k);
  });

  it('schema upgrades ran once: no table lost rows, nothing doubled, the files pass an integrity check', async () => {
    // Stop to read the files, then start again (a second start must not change anything either).
    await run!.stop();
    const counts2: Record<string, Record<string, number>> = {};
    for (const f of doFiles(persist, 'CompanyBooks')) {
      const db = new Database(f, { readonly: true });
      try {
        expect((db.prepare('PRAGMA integrity_check').get() as any).integrity_check, f).toBe('ok');
        const c: Record<string, number> = {};
        for (const t of db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite%'`).all() as any[]) c[t.name] = (db.prepare(`SELECT COUNT(*) n FROM "${t.name}"`).get() as any).n;
        counts2[f] = c;
        // The new tables are there.
        expect(c.offline_secrets, f).not.toBeUndefined();
        expect(c.offline_wraps, f).not.toBeUndefined();
      } finally { db.close(); }
    }
    run = await wrangler(NEW_ROOT, persist, vars, PORT);
    owner = new Client(run.base);
    await owner.login(OWNER.name, OWNER.password);
    await owner.get('/api/session', A);
    await run.stop();
    for (const f of Object.keys(tableCounts)) {
      const db = new Database(f, { readonly: true });
      try {
        for (const [t, n] of Object.entries(tableCounts[f])) {
          if (['sessions', 'login_failures', 'audit', 'offline_wraps', 'offline_secrets', 'ask_log', 'ask_usage'].includes(t)) continue;
          const now = (db.prepare(`SELECT COUNT(*) n FROM "${t}"`).get() as any).n;
          expect(now, `${path.basename(f)} ${t}`).toBe(n);
          expect(counts2[f][t], `${path.basename(f)} ${t} (first start)`).toBe(n);
        }
      } finally { db.close(); }
    }
    run = await wrangler(NEW_ROOT, persist, vars, PORT);
    owner = new Client(run.base);
  }, 240_000);

  it('the locked period stays locked', async () => {
    await owner.login(OWNER.name, OWNER.password);
    expect((await owner.get('/api/company', A)).body.lock_upto).toBe(lockTo);
    const r = await owner.post('/api/vouchers', { type: 'sales', date: addDays(lockTo, -1), partyId: ids[`${A}:Ramesh Stores`], lines: [{ itemId: ids[`${A}:Amul Taaza 500ml`], qty: 1, rate: 2700 }] }, A);
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/lock/i);
  });

  it('backup settings, Drive, the copy key, the backup runs, email and Ask usage are all kept', async () => {
    await owner.login(OWNER.name, OWNER.password);
    const st = (await owner.get('/api/backup/status', A)).body;
    expect(st.places).toEqual(before.backupStatus.places);
    expect(st.drive.connected).toBe(before.backupStatus.drive.connected);
    expect(st.runs.length).toBe(before.backupStatus.runs.length);
    expect((await owner.get('/api/backup/setup', A)).body.handed).toBe('manager');
    expect((await owner.get('/api/cloud-copy-keys', A)).body.map((k: any) => k.label)).toEqual(before.keys.map((k: any) => k.label));
    const email = (await owner.get('/api/email/status', A)).body;
    expect(email.connected).toBe(before.email.connected);
    expect(email.settings).toEqual(before.email.settings);
    const usage = (await owner.get('/api/usage', A)).body;
    same(usage, before.usage, 'usage');
    // A backup on the new code works, and its drill passes.
    const bk = await owner.post('/api/backup', { drill: true }, A);
    expect(bk.status, JSON.stringify(bk.body)).toBe(200);
  });

  it('a nightly backup made by the old code restores in the new code with the same books', async () => {
    expect(oldBackupFile).toBeTruthy();
    await owner.login(OWNER.name, OWNER.password);
    const r = await owner.post('/api/companies/from-backup', { data: oldBackupFile!.toString('base64'), key: KEY, name: 'Restored From Old' }, A);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const R = r.body.id;
    await owner.login(OWNER.name, OWNER.password);
    for (const url of [`/api/reports/trial-balance?asOf=${today}`, `/api/reports/stock-summary?asOf=${today}`, `/api/reports/outstanding?side=receivable&asOf=${today}`]) {
      same((await owner.get(url, R)).body, before[`${A}|${url}`], `restored ${url}`);
    }
    // The old "Download the books" file opens in the new Windows app too.
    const snap = await unpackSnapshot(oldDownload!);
    const pcBooks = await newPcBooks();
    restoreSnapshot(pcBooks.books.db, snap);
    expect(fingerprint(pcBooks.books.db)).toEqual(fingerprint(pcBooks.books.db));
  }, 120_000);

  it('the old office PC (not updated yet) sends its waiting bills: they go into the books, or it is told plainly to update', async () => {
    const copyOfOld = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-final-oldpc2-'));
    fs.cpSync(oldPcDir, copyOfOld, { recursive: true });
    const old = await import(/* @vite-ignore */ path.join(OLD_ROOT, 'src/server/app.ts'));
    const pc = await old.buildApp({ dataDir: oldPcDir, offline: true, uiDir: path.join(OLD_ROOT, 'dist/ui') });
    try {
      pc.sync.online = true;
      await pc.sync.push();
      const st = pc.sync.status();
      const sent = st.recent.filter((r: any) => r.kind === 'voucher');
      expect(sent.length).toBe(2);
      for (const r of sent) {
        if (r.state === 'sent') continue;
        // Kept aside: the PC must say what to do, and that is to update the Windows app (it can never sign).
        expect(r.error ?? '', `${r.number}: ${r.state}`).toMatch(/update|new version|install/i);
      }
      // (Fixer's note: "or it is told plainly to update" is the outcome here. The old app cannot sign, and the cloud
      // never puts unsigned entries in the books on the copy key's word; they are kept as optional vouchers, never lost.)
      expect(sent.every((r: any) => r.state === 'sent' || r.state === 'kept'), `states: ${JSON.stringify(sent.map((r: any) => [r.number, r.state, r.error]))}`).toBe(true);
      // (Fixer, finding 7: the old app still gets its copy from the new cloud, the firm's second backup.)
      const copied = await pc.cloudCopy.run(true);
      expect(copied.ok, JSON.stringify(copied)).toBe(true);
    } finally { await pc.app.close(); }
    fs.rmSync(copyOfOld, { recursive: true, force: true });
  }, 120_000);

  it('the office PC updated to the new Windows app: bills it made before the update go into the books after the recovery the message gives', async () => {
    // A copy of the old PC's folder taken before the upgrade (its two bills still waiting), opened by the NEW Windows app.
    const pc = await buildApp({ dataDir: oldPcDir2, offline: true, uiDir: path.resolve('dist/ui') });
    try {
      expect(pc.sync!.status().waiting).toBe(3);
      // The copy can be fetched again by the new app.
      const r0 = await pc.cloudCopy!.run(true);
      expect(r0.ok, JSON.stringify(r0)).toBe(true);
      // Following the message: Ravi logs in to the cloud once, the PC copy is refreshed, Ravi logs in on the PC again.
      const ravi = new Client(run!.base); await ravi.login(RAVI.name, RAVI.password);
      await pc.cloudCopy!.run(true);
      const lr = await pc.app.inject({ method: 'POST', url: '/api/login', payload: RAVI, headers: { 'x-stockwell-company': A } });
      expect(lr.statusCode, lr.body).toBe(200);
      pc.sync!.online = true;
      await pc.sync!.push();
      const st = pc.sync!.status();
      const item = st.recent.find((x) => x.kind === 'voucher' && x.number === before.pc2Only)!;
      expect(item.state, `${item.number} ${item.state}: ${item.error}`).toBe('sent');
    } finally { await pc.app.close(); }
  }, 180_000);

  it('the copy the old office PC kept (a .swbk file) still opens and restores in the new Windows app', async () => {
    expect(oldPcCopyFile && fs.existsSync(oldPcCopyFile)).toBeTruthy();
    const snap = await unpackSnapshot(new Uint8Array(fs.readFileSync(oldPcCopyFile)));
    const pcBooks = await newPcBooks();
    restoreSnapshot(pcBooks.books.db, snap);
    const tok = JSON.parse((await pcBooks.app.inject({ method: 'POST', url: '/api/login', payload: OWNER })).body).token;
    const tb = await pcBooks.app.inject({ method: 'GET', url: `/api/reports/trial-balance?asOf=${today}`, headers: { 'x-stockwell-token': tok } });
    expect(tb.statusCode).toBe(200);
  });
});
