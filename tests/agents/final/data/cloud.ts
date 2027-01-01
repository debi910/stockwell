// Final data-safety round: helpers to run Stockwell Cloud (old or new code) on this computer through Wrangler, on a
// persist folder that survives between runs (as a Cloudflare deploy keeps the Durable Objects between versions), and
// a logged-in client that keeps one cookie per company like a browser.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { freePort } from '../../../e2e/server';

export const SETUP_KEY = 'final-data-setup-key-0123456789';
export const OLD_ROOT = '/tmp/old-stockwell';
export const NEW_ROOT = path.resolve('.');

/** Runs `wrangler dev` from a checkout (root) on a persist folder. */
export async function wrangler(root: string, persist: string, vars: Record<string, string> = {}, port?: number) {
  port ??= await freePort();
  const log: string[] = [];
  const config = path.join(root, '.wrangler-test.jsonc.final-data.jsonc');
  fs.writeFileSync(config, fs.readFileSync(path.join(root, 'wrangler.jsonc'), 'utf8').replace(/^\s*"ai":.*$/m, ''));
  const child: ChildProcess = spawn(process.execPath, [path.join(root, 'node_modules/wrangler/bin/wrangler.js'), 'dev', '--config', config, '--port', String(port), '--ip', '127.0.0.1',
    '--persist-to', persist, '--var', `SETUP_KEY:${SETUP_KEY}`, ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`]),
    '--test-scheduled', '--show-interactive-dev-session=false', '--inspector-port', String(await freePort())], {
    cwd: root,
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_API_TOKEN: '', CLOUDFLARE_ACCOUNT_ID: '', WRANGLER_LOG: 'warn' },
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
  const base = `http://localhost:${port}`;
  const started = Date.now();
  for (;;) {
    if (child.exitCode !== null) throw new Error(`Wrangler stopped:\n${log.join('')}`);
    try { if ((await fetch(`${base}/api/companies/list`)).ok) break; } catch { /* not up yet */ }
    if (Date.now() - started > 90_000) { await stop(); throw new Error(`Wrangler did not start:\n${log.join('')}`); }
    await new Promise((r) => setTimeout(r, 300));
  }
  return { base, port, stop, log };
}

export interface Res { status: number; body: any; headers: Headers }

/** One person's browser: a cookie per company. */
export class Client {
  jar = new Map<string, string>();
  constructor(public base: string, public company = '') {}
  private keep(res: Response) {
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      if (!value || attrs.some((a) => /max-age=0/i.test(a.trim()))) this.jar.delete(name); else this.jar.set(name, value);
    }
  }
  cookie() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(url: string, o: { body?: unknown; method?: string; company?: string; raw?: boolean } = {}): Promise<Res> {
    const res = await fetch(this.base + url, {
      method: o.method ?? (o.body === undefined ? 'GET' : 'POST'),
      headers: { 'content-type': 'application/json', origin: this.base, cookie: this.cookie(), ...((o.company ?? this.company) ? { 'x-stockwell-company': o.company ?? this.company } : {}) },
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
    });
    this.keep(res);
    if (o.raw) return { status: res.status, body: new Uint8Array(await res.arrayBuffer()), headers: res.headers };
    const t = await res.text();
    let body: any = t;
    try { body = t ? JSON.parse(t) : null; } catch { /* not JSON */ }
    return { status: res.status, body, headers: res.headers };
  }
  get(url: string, company?: string) { return this.req(url, { company }); }
  post(url: string, body: unknown = {}, company?: string) { return this.req(url, { body, company }); }
  put(url: string, body: unknown, company?: string) { return this.req(url, { body, method: 'PUT', company }); }
  /** Logs in to every company of the firm where this name and password are right. */
  async login(name: string, password: string) {
    const r = await this.post('/api/cloud/login', { name, password });
    if (r.status !== 200) throw new Error(`login ${name}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  }
  /** Logs in to one company only. */
  async loginIn(company: string, name: string, password: string) { return this.post('/api/login', { name, password }, company); }
}

/** The SQLite files of the Durable Objects in a persist folder. */
export function doFiles(persist: string, cls: 'CompanyBooks' | 'Directory'): string[] {
  const out: string[] = [];
  const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.sqlite') && e.name !== 'metadata.sqlite' && p.includes(cls)) out.push(p); } };
  if (fs.existsSync(persist)) walk(persist);
  return out;
}
