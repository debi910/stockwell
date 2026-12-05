// The office PC's copy of Stockwell Cloud: every hour, the main PC fetches each company's books from the cloud
// (with a PC copy key an Owner made there), checks that each file opens, and keeps them in a folder. If the
// internet or Cloudflare is ever down, or the cloud account is lost, the books are here and open with
// "Bring in a Stockwell backup". Kept: the last 48 hourly copies, and one a day for 60 days.
import fs from 'node:fs';
import path from 'node:path';
import { BooksError } from './books';
import { fingerprint, restoreSnapshot, snapshotFingerprint, unpackSnapshot } from './snapshot';
import { openDb } from './db';

export interface CloudCopySettings {
  on: boolean;
  /** Stockwell Cloud's address, e.g. https://stockwell.example.workers.dev */
  url: string;
  key: string;
  /** Where the copies go; empty = <data folder>\Cloud copies */
  dir: string;
}
export interface CloudCopyRun { at: string; ok: boolean; companies: { id: string; name: string; file?: string; bytes?: number; vouchers?: number; restoreTested?: boolean; error?: string }[]; error?: string }
export interface CloudCopyState extends CloudCopySettings { last?: CloudCopyRun; lastGood?: string }

const SETTINGS_FILE = 'cloud-copy.json';
export const KEEP_HOURLY = 48;
export const KEEP_DAYS = 60;
const fail = (m: string): never => { throw new BooksError(m); };

export function checkCopySettings(s: Partial<CloudCopySettings>): CloudCopySettings {
  const url = String(s.url ?? '').trim().replace(/\/+$/, '');
  const key = String(s.key ?? '').trim();
  const dir = String(s.dir ?? '').trim();
  const on = s.on !== false;
  if (on || url || key) {
    let u: URL;
    try { u = new URL(url); } catch { return fail('Type Stockwell Cloud\'s address, like https://stockwell.yourname.workers.dev'); }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) fail('Stockwell Cloud\'s address must start with https://');
    if (u.pathname !== '/' || u.search || u.username) fail('Type only the address, like https://stockwell.yourname.workers.dev');
    if (!/^swc_[0-9a-f]{48}$/.test(key)) fail('Paste the whole PC copy key (it starts with swc_), as shown in Stockwell Cloud.');
  }
  if (dir && !path.isAbsolute(dir)) fail('Choose the folder with the Browse button.');
  return { on, url, key, dir };
}

const safe = (s: string) => s.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Company';
const stamp = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}`;
};

/** The files to delete in one company's copy folder: beyond the newest 48, keep the newest of each day for 60 days. */
export function copiesToDelete(names: string[], now: Date): string[] {
  const ours = names.filter((n) => /^\d{4}-\d{2}-\d{2} \d{2}-\d{2}\.swbk$/.test(n)).sort().reverse();
  const cutoff = stamp(new Date(now.getTime() - KEEP_DAYS * 86_400_000)).slice(0, 10);
  const keep = new Set(ours.slice(0, KEEP_HOURLY));
  const days = new Set<string>();
  for (const n of ours) {
    const day = n.slice(0, 10);
    if (day >= cutoff && !days.has(day)) { days.add(day); keep.add(n); }
  }
  return ours.filter((n) => !keep.has(n));
}

export class CloudCopy {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<CloudCopyRun> | null = null;

  constructor(private dataDir: string, private fetchImpl: typeof fetch = fetch) {}

  private file() { return path.join(this.dataDir, SETTINGS_FILE); }

  state(): CloudCopyState {
    try { return JSON.parse(fs.readFileSync(this.file(), 'utf8')); } catch { return { on: false, url: '', key: '', dir: '' }; }
  }
  private save(s: CloudCopyState) {
    const tmp = `${this.file()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
    fs.renameSync(tmp, this.file());
  }
  folder(s = this.state()) { return s.dir || path.join(this.dataDir, 'Cloud copies'); }

  /** What the Owner's screen shows: everything but the key itself. */
  view() {
    const s = this.state();
    return { on: s.on, url: s.url, hasKey: !!s.key, dir: s.dir, folder: this.folder(s), last: s.last ?? null, lastGood: s.lastGood ?? null };
  }

  set(input: Partial<CloudCopySettings> & { keepKey?: boolean }) {
    const before = this.state();
    const next = checkCopySettings({ ...input, key: input.keepKey && !input.key ? before.key : input.key });
    this.save({ ...before, ...next });
    this.schedule();
    return this.view();
  }

  /**
   * Links this PC with the short code shown in Stockwell Cloud (Backup → Link an office PC): the cloud gives this PC
   * its own copy key, kept here and never shown, and the hourly copy starts at once.
   */
  async link(input: { url?: unknown; code?: unknown; label?: unknown }) {
    const url = checkCopySettings({ on: true, url: String(input.url ?? ''), key: `swc_${'0'.repeat(48)}` }).url;
    const code = String(input.code ?? '').replace(/\D/g, '');
    if (code.length !== 8) fail('Type the 8-digit code shown in Stockwell Cloud.');
    let r: Response;
    try {
      r = await this.fetchImpl(`${url}/api/copy/link`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, label: String(input.label ?? '').trim() || 'Office PC' }), signal: AbortSignal.timeout(30_000) });
    } catch (e) { return fail(`Cannot reach Stockwell Cloud at ${url} (${(e as Error).message}). Check the address and the internet on this PC.`); }
    let data: { key?: string; error?: string } = {};
    try { data = await r.json(); } catch { /* not JSON */ }
    if (!r.ok || !data.key) fail(data.error ?? `Stockwell Cloud answered ${r.status}. Check the address.`);
    const before = this.state();
    this.save({ ...before, ...checkCopySettings({ on: true, url, key: data.key, dir: before.dir }) });
    this.schedule();
    return this.run().then(() => this.view(), () => this.view());
  }

  /** Starts the hourly timer (and a first copy a minute after the app opens). */
  schedule(everyMs = 60 * 60_000) {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!this.state().on) return;
    const tick = () => { this.run().catch(() => { /* noted in the state */ }); };
    setTimeout(tick, 60_000).unref?.();
    this.timer = setInterval(tick, everyMs);
    this.timer.unref?.();
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  run(): Promise<CloudCopyRun> {
    this.running ??= this.pull().finally(() => { this.running = null; });
    return this.running;
  }

  private async pull(): Promise<CloudCopyRun> {
    const s = this.state();
    const now = new Date();
    const run: CloudCopyRun = { at: now.toISOString(), ok: false, companies: [] };
    try {
      if (!s.url || !s.key) fail('Set Stockwell Cloud\'s address and the PC copy key first.');
      const get = async (p: string) => {
        let r: Response;
        try { r = await this.fetchImpl(s.url + p, { headers: { authorization: `Bearer ${s.key}` }, signal: AbortSignal.timeout(10 * 60_000) }); } catch (e) {
          return fail(`Cannot reach Stockwell Cloud (${(e as Error).message}). Check the internet on this PC.`);
        }
        if (!r.ok) {
          let msg = `Stockwell Cloud answered ${r.status}.`;
          try { msg = (await r.json()).error ?? msg; } catch { /* not JSON */ }
          fail(msg);
        }
        return r;
      };
      const list = (await (await get('/api/copy/companies')).json()) as { companies: { id: string; name: string }[] };
      const root = this.folder(s);
      for (const c of list.companies) {
        const row: CloudCopyRun['companies'][number] = { id: c.id, name: c.name };
        run.companies.push(row);
        try {
          if (!/^\d{6}$/.test(c.id)) fail('Stockwell Cloud sent a company number that is not right.');
          const bytes = new Uint8Array(await (await get(`/api/copy/companies/${c.id}`)).arrayBuffer());
          // Each copy must open, and be the company asked for, before it is kept.
          const snap = await unpackSnapshot(bytes);
          if (snap.company.id !== c.id) fail('The copy that came was of another company.');
          const dir = path.join(root, `${c.id} ${safe(c.name)}`);
          fs.mkdirSync(dir, { recursive: true });
          const name = `${stamp(now)}.swbk`;
          // Once a day for each company (its first copy of the day), the copy is brought back whole into a scratch
          // database here on the PC and its totals compared: a full restore test that costs the cloud nothing.
          const firstToday = !fs.readdirSync(dir).some((n) => n.startsWith(name.slice(0, 10)) && n.endsWith('.swbk'));
          if (firstToday) {
            const scratch = openDb(':memory:');
            try {
              restoreSnapshot(scratch, snap);
              const want = snapshotFingerprint(snap), got = fingerprint(scratch);
              const diff = Object.keys(want).filter((k) => want[k] !== got[k]);
              if (diff.length) fail(`The copy did not come back whole in a test restore (${diff.join(', ')}).`);
            } finally { scratch.close(); }
            row.restoreTested = true;
          }
          const tmp = path.join(dir, `${name}.part`);
          fs.writeFileSync(tmp, bytes);
          fs.renameSync(tmp, path.join(dir, name));
          for (const old of copiesToDelete(fs.readdirSync(dir), now)) fs.rmSync(path.join(dir, old), { force: true });
          Object.assign(row, { file: path.join(dir, name), bytes: bytes.length, vouchers: snap.tables.vouchers?.rows.length ?? 0 });
        } catch (e) {
          row.error = (e as Error).message;
        }
      }
      run.ok = run.companies.length > 0 && run.companies.every((c) => !c.error);
      if (!run.companies.length) run.error = 'Stockwell Cloud has no companies for this key.';
    } catch (e) {
      run.error = (e as Error).message;
    }
    const latest = this.state();
    this.save({ ...latest, last: run, ...(run.ok ? { lastGood: run.at } : {}) });
    return run;
  }
}
