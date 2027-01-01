// Small helpers shared by the "new firm, first month" tests (tests/agents/final/newfirm).
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';

// Screenshots: CI's SHOTS_DIR (uploaded as an artifact), else a temporary folder.
export const SHOTS = process.env.SHOTS_DIR ? path.resolve(process.env.SHOTS_DIR, 'final') : path.join(os.tmpdir(), 'final-screens', 'shots');
export const C = '100000';

/** A firm's API, called with a cookie (or none), as a browser on the firm's own page would. */
export function api(base: string) {
  return async function req(path: string, o: { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string> } = {}) {
    const r = await fetch(base + path, {
      method: o.method ?? (o.body === undefined ? 'GET' : 'POST'),
      headers: { 'content-type': 'application/json', origin: base, 'x-stockwell-company': C, ...(o.cookie ? { cookie: o.cookie } : {}), ...(o.headers ?? {}) },
      body: o.body === undefined ? undefined : typeof o.body === 'string' ? o.body : JSON.stringify(o.body),
    });
    const text = await r.text();
    let body: any = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    return { status: r.status, body, headers: r.headers };
  };
}

export async function loginCookie(base: string, name: string, password: string): Promise<string | null> {
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: base, 'x-stockwell-company': C }, body: JSON.stringify({ name, password }) });
  if (r.status !== 200) return null;
  return r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}

export const until = async <T>(fn: () => Promise<T> | T, ok: (v: T) => boolean, ms = 15_000): Promise<T> => {
  const t0 = Date.now();
  for (;;) { const v = await fn(); if (ok(v) || Date.now() - t0 > ms) return v; await new Promise((r) => setTimeout(r, 250)); }
};

export async function shot(page: Page, name: string) {
  try { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: `${SHOTS}/newfirm-${name}.png`, fullPage: true }); } catch { /* pictures are a help, not the test */ }
}

/** Width of the page's content beyond the screen (0 when nothing has to be scrolled sideways). */
export const sideways = (page: Page) => page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));

/** Words a non-technical shopkeeper should never see on a screen or in an email. */
export const TECH_WORDS = /\b(undefined|null|NaN|\[object Object\]|SQLITE|TypeError|ReferenceError|stack|Durable Object|Worker(?!s\.dev)|JSON|HTTP \d{3}|500 Internal|wrangler|SETUP_KEY|env\.|binding)\b/;

/**
 * A slow wire in front of a mail server: every answer from the server is held for `ms`. Makes the morning run take
 * as long as it would against Gmail over the internet, so two runs at once really overlap.
 */
export async function slowProxy(targetPort: number, ms: number): Promise<{ port: number; close(): Promise<void> }> {
  const server = net.createServer((client) => {
    const up = net.connect(targetPort, '127.0.0.1');
    up.on('data', (d) => setTimeout(() => { if (!client.destroyed) client.write(d); }, ms));
    client.on('data', (d) => { if (!up.destroyed) up.write(d); });
    const end = () => { client.destroy(); up.destroy(); };
    up.on('close', () => setTimeout(end, ms + 10)); client.on('close', end);
    up.on('error', end); client.on('error', end);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { port: (server.address() as net.AddressInfo).port, close: () => new Promise((r) => server.close(() => r())) };
}

/** A valid GSTIN for a state and PAN (works out the check letter). */
export function gstin(state: string, pan: string, entity = '1'): string {
  const CH = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const g = `${state}${pan}${entity}Z`;
  let sum = 0;
  for (let i = 0; i < 14; i++) { const p = CH.indexOf(g[i]) * (i % 2 === 0 ? 1 : 2); sum += Math.floor(p / 36) + (p % 36); }
  return g + CH[(36 - (sum % 36)) % 36];
}
