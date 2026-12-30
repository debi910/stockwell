// Starts Stockwell for a screen test: the Windows app's server (the default), or Stockwell Cloud on this
// computer through Wrangler (STOCKWELL_E2E_TARGET=cloud), with the same screens either way.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Browser, Page } from 'playwright';
import { buildApp } from '../../src/server/app';

export const target: 'pc' | 'cloud' = process.env.STOCKWELL_E2E_TARGET === 'cloud' ? 'cloud' : 'pc';
export const onCloud = target === 'cloud';
/** The Owner every cloud test company starts with (the cloud has no "main PC" that opens without a login). */
export const CLOUD_OWNER = { name: 'Owner', password: 'owner-pass-123' };
const SETUP_KEY = 'e2e-setup-key-0123456789';

export interface TestServer {
  base: string;
  /** A temporary folder for this test's files (backups, exports, Tally files). */
  dir: string;
  /** Calls the server as the Owner (cloud) or as the main PC (PC). Returns the parsed answer. */
  call(url: string, body?: unknown, method?: string, company?: string): Promise<any>;
  /** A browser page logged in as the Owner (cloud). ownerStart: open as a fresh Owner does (on the Sales Overview). */
  newPage(browser: Browser, opts?: { ownerStart?: boolean }): Promise<Page>;
  close(): Promise<void>;
  /** Cloud only. */
  restart?(): Promise<void>;
  setupKey?: string;
}

export const freePort = () => new Promise<number>((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); });
});

export async function startServer(o: { name: string; company: string; multi?: boolean; backups?: boolean; exports?: boolean; /** Cloud only: more settings (secrets) for the Worker. */ vars?: Record<string, string>; /** Cloud only: no first company yet (the setup page). */ bare?: boolean; /** PC only: Stockwell Lite. */ edition?: 'lite' }): Promise<TestServer> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `stockwell-${o.name}-`));
  if (onCloud) return startCloud(dir, o.company, o.vars ?? {}, !!o.bare);
  const { app } = await buildApp({
    ...(o.multi ? { dataDir: path.join(dir, 'data') } : { dbPath: path.join(dir, `${o.name}.db`) }),
    uiDir: path.resolve('dist/ui'),
    ...(o.backups ? { defaultBackupDir: path.join(dir, 'Backups') } : {}),
    ...(o.exports ? { exportDir: path.join(dir, 'Exports') } : {}),
    ...(o.edition ? { edition: o.edition } : {}),
  });
  const base = await app.listen({ port: 0, host: '127.0.0.1' });
  const call = (url: string, body?: unknown, method = 'POST', company?: string) =>
    fetch(base + url, {
      method: body === undefined && method === 'POST' ? 'GET' : method,
      headers: { 'Content-Type': 'application/json', ...(company ? { 'x-stockwell-company': company } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then((r) => r.json());
  await call('/api/company', { name: o.company }, 'PUT', o.multi ? '100000' : undefined);
  return {
    base, dir, call,
    newPage: (browser) => browser.newPage({ viewport: { width: 1366, height: 768 } }),
    close: () => app.close(),
  };
}

/** Runs `wrangler dev` (Stockwell Cloud on this computer) and waits until it answers. */
export async function runWrangler(dir: string, port: number, vars: Record<string, string> = {}, o: { config?: string; ready?: string } = {}) {
  const log: string[] = [];
  // Cloudflare's AI only runs on Cloudflare (wrangler dev would need a login for it): tests use the stand-in at
  // AI_TEST_URL, so the "ai" binding is left out of the copy of the settings they run with.
  const config = o.config ? path.resolve(o.config) : path.resolve('.wrangler-test.jsonc');
  const settings = fs.readFileSync(path.resolve('wrangler.jsonc'), 'utf8').replace(/^\s*"ai":.*$/m, '');
  if (!o.config && (!fs.existsSync(config) || fs.readFileSync(config, 'utf8') !== settings)) { const t = `${config}.${process.pid}`; fs.writeFileSync(t, settings); fs.renameSync(t, config); }
  const child: ChildProcess = spawn(process.execPath, [path.resolve('node_modules/wrangler/bin/wrangler.js'), 'dev', '--config', config, '--port', String(port), '--ip', '127.0.0.1',
    '--persist-to', path.join(dir, 'cloud'), '--var', `SETUP_KEY:${SETUP_KEY}`, ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`]),
    // --test-scheduled: the nightly timer can be fired with /__scheduled.
    '--test-scheduled', '--show-interactive-dev-session=false', '--inspector-port', String(await freePort())], {
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_API_TOKEN: '', WRANGLER_LOG: 'warn' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout!.on('data', (d) => log.push(String(d)));
  child.stderr!.on('data', (d) => log.push(String(d)));
  const stop = () => new Promise<void>((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once('exit', () => resolve());
    child.kill('SIGTERM');
    setTimeout(() => child.kill('SIGKILL'), 5000);
  });
  const started = Date.now();
  for (;;) {
    if (child.exitCode !== null) throw new Error(`Wrangler stopped:\n${log.join('')}`);
    try { if ((await fetch(`http://localhost:${port}${o.ready ?? '/api/companies/list'}`)).ok) break; } catch { /* not up yet */ }
    if (Date.now() - started > 60_000) { await stop(); throw new Error(`Wrangler did not start:\n${log.join('')}`); }
    await new Promise((r) => setTimeout(r, 250));
  }
  return { stop, log };
}

async function startCloud(dir: string, company: string, vars: Record<string, string>, bare = false): Promise<TestServer> {
  const port = await freePort();
  const base = `http://localhost:${port}`;
  let running = await runWrangler(dir, port, vars);
  const log = running.log;
  const stop = () => running.stop();

  // The logins of the Owner, one cookie per company, kept like a browser keeps them.
  const jar = new Map<string, string>();
  const keep = (res: Response) => {
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      if (!value || attrs.some((a) => /max-age=0/i.test(a.trim()))) jar.delete(name); else jar.set(name, value);
    }
    return res;
  };
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const call = async (url: string, body?: unknown, method = 'POST', company?: string) => {
    const res = keep(await fetch(base + url, {
      method: body === undefined && method === 'POST' ? 'GET' : method,
      headers: { 'Content-Type': 'application/json', cookie: cookie(), ...(company ? { 'x-stockwell-company': company } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  };
  if (!bare) {
    const made = await call('/api/setup', { key: SETUP_KEY, company: { name: company }, owner: CLOUD_OWNER });
    if (!made?.id) { await stop(); throw new Error(`Setup failed: ${JSON.stringify(made)}\n${log.join('')}`); }
    const login = await call('/api/login', CLOUD_OWNER);
    if (!login?.user) { await stop(); throw new Error(`Login failed: ${JSON.stringify(login)}`); }
  }
  return {
    base, dir, call,
    async newPage(browser, opts) {
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
      // These tests start from the Gateway; the Owner's Sales Overview on opening has its own test.
      // The backup setup asked on opening has its own test (cloud-backup-setup).
      if (opts?.ownerStart) await ctx.addInitScript(() => { try { localStorage.setItem('stockwell-backup-setup-later', '9999-12-31'); } catch { /* */ } });
      if (!opts?.ownerStart) await ctx.addInitScript(() => { try { localStorage.setItem('stockwell-owner-start', 'gateway'); localStorage.setItem('stockwell-backup-setup-later', '9999-12-31'); } catch { /* */ } });
      await ctx.addCookies([...jar].map(([name, value]) => ({ name, value, url: base, httpOnly: true, secure: true, sameSite: 'Strict' as const })));
      return ctx.newPage();
    },
    close: stop,
    /** Stops Cloudflare on this computer and starts it again on the same data, as Cloudflare does with idle companies. */
    async restart() { await running.stop(); running = await runWrangler(dir, port, vars); },
    setupKey: SETUP_KEY,
  };
}
