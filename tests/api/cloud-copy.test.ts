// The office PC's hourly copy of Stockwell Cloud: which copies are kept, the settings, and the PC's routes.
// The copy fetched from a real (local) Stockwell Cloud is in tests/e2e/cloud-backup.test.ts.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../../src/server/app';
import { checkCopySettings, copiesToDelete } from '../../src/server/cloudCopy';

const KEY = `swc_${'ab'.repeat(24)}`;

describe('which copies are kept', () => {
  it('keeps the newest 48 hourly copies and one a day for 60 days', () => {
    const now = new Date(2026, 11, 4, 15, 5);
    const names: string[] = [];
    // Every hour for 100 days back.
    for (let h = 0; h < 100 * 24; h++) {
      const d = new Date(now.getTime() - h * 3600_000);
      const p = (n: number) => String(n).padStart(2, '0');
      names.push(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-05.swbk`);
    }
    names.push('notes.txt', '2026-12-04 15-05.swbk.part');
    const gone = new Set(copiesToDelete(names, now));
    const kept = names.filter((n) => n.endsWith('.swbk') && !gone.has(n)).sort();
    expect(gone.has('notes.txt')).toBe(false);
    expect(gone.has('2026-12-04 15-05.swbk.part')).toBe(false);
    // 48 hourly (Dec 2 16:05 to Dec 4 15:05), plus the newest of each older day back to Oct 5.
    expect(kept.slice(-48)[0]).toBe('2026-12-02 16-05.swbk');
    const days = new Set(kept.map((n) => n.slice(0, 10)));
    expect([...days][0]).toBe('2026-10-05');
    expect(days.size).toBe(61);
    expect(kept).toContain('2026-10-05 23-05.swbk');
    expect(kept).not.toContain('2026-10-05 22-05.swbk');
    expect(kept.length).toBe(48 + 58);
  });
});

describe('the copy settings', () => {
  it('accepts only an https address of Stockwell Cloud and a whole key', () => {
    expect(checkCopySettings({ url: 'https://stockwell.samal.workers.dev/', key: KEY })).toEqual({ on: true, url: 'https://stockwell.samal.workers.dev', key: KEY, dir: '' });
    expect(checkCopySettings({ url: 'http://localhost:8787', key: KEY }).url).toBe('http://localhost:8787');
    expect(checkCopySettings({ on: false })).toEqual({ on: false, url: '', key: '', dir: '' });
    // Typed without https://, or copied from the browser with a page after it: only the address is kept.
    expect(checkCopySettings({ url: 'stockwell.samal.workers.dev', key: KEY }).url).toBe('https://stockwell.samal.workers.dev');
    expect(checkCopySettings({ url: 'https://x.workers.dev/#/gateway', key: KEY }).url).toBe('https://x.workers.dev');
    expect(checkCopySettings({ url: 'https://x.workers.dev/api/ledgers?a=1', key: KEY }).url).toBe('https://x.workers.dev');
    expect(checkCopySettings({ url: 'localhost:8787', key: KEY }).url).toBe('http://localhost:8787');
    for (const [s, why] of [
      [{ url: 'http://stockwell.samal.workers.dev', key: KEY }, /https/],
      [{ url: 'not an address', key: KEY }, /address/],
      [{ url: 'https://user:pw@x.workers.dev', key: KEY }, /only the address/],
      [{ url: 'https://x.workers.dev', key: 'swc_123' }, /whole PC copy key/],
      [{ url: 'https://x.workers.dev', key: KEY, dir: 'relative\\folder' }, /Browse/],
    ] as const) expect(() => checkCopySettings(s as never)).toThrow(why);
  });
});

describe('the PC routes', () => {
  let dir: string;
  let built: Awaited<ReturnType<typeof buildApp>>;
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockwell-copy-'));
    built = await buildApp({ dataDir: dir });
  });
  afterEach(async () => { await built.app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const call = async (method: string, url: string, payload?: unknown, remoteAddress?: string) => {
    const r = await built.app.inject({ method: method as never, url, payload: payload as never, remoteAddress });
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
  };

  it('keeps the settings without ever showing the key, and notes a copy that could not be made', async () => {
    expect((await call('GET', '/api/cloud-copy')).body).toMatchObject({ on: false, url: '', hasKey: false, folder: path.join(dir, 'Cloud copies'), last: null });
    expect((await call('PUT', '/api/cloud-copy', { url: 'http://example.com', key: KEY })).body.error).toMatch(/https/);
    const saved = (await call('PUT', '/api/cloud-copy', { url: 'http://127.0.0.1:9', key: KEY })).body;
    expect(saved).toMatchObject({ on: true, url: 'http://127.0.0.1:9', hasKey: true });
    expect(JSON.stringify(saved)).not.toContain(KEY);
    // Saving again without a key keeps the saved one.
    expect((await call('PUT', '/api/cloud-copy', { url: 'http://127.0.0.1:9' })).body.hasKey).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'cloud-copy.json'), 'utf8')).key).toBe(KEY);
    // Nothing is listening there: the run says so and keeps nothing.
    const run = (await call('POST', '/api/cloud-copy/now')).body;
    expect(run.ok).toBe(false);
    expect(run.error).toMatch(/Cannot reach Stockwell Cloud/);
    expect((await call('GET', '/api/cloud-copy')).body.last.error).toMatch(/Cannot reach/);
    // The folder can be chosen only at the main PC itself.
    expect((await call('PUT', '/api/cloud-copy', { url: 'http://127.0.0.1:9', dir: path.join(dir, 'x') }, '192.168.1.20')).body.error).toMatch(/only on the main PC/);
  });
});
