// Stockwell support's actions on this copy, asked from the vendor console (src/console): who can log in and when
// each last did, and, when the firm's Owner allows it (Users and Passwords → Stockwell support), switching a login
// off or on, logging it out everywhere, or giving it a new password. The console can also pause the firm's account
// (the books are kept, nothing can be done) and switch it back on.
//
// Every request is signed by the console with its own private key (Ed25519). This copy checks the signature with the
// console's public key, fetched from CONSOLE_URL (set on Cloudflare when the copy was joined to the console), and
// accepts it only if it names this copy's own address and was signed in the last five minutes. Nothing else is
// needed: a copy without CONSOLE_URL refuses every request here.
import { companyOf, directoryOf, type CloudEnv } from './env';
import { MAIN_CUSTOMER } from './directory';
import type { PersonRow } from './company';
import { sendReport } from './report';

const WINDOW_MS = 5 * 60_000;
/** The console's public key, kept for ten minutes by each running copy of this Worker. */
let keyCache: { url: string; key: CryptoKey; at: number } | null = null;

export class VendorError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
const fail = (m: string, status = 400): never => { throw new VendorError(m, status); };

const b64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function consoleKey(env: CloudEnv, fetcher: typeof fetch, fresh = false): Promise<CryptoKey> {
  const url = env.CONSOLE_URL ?? '';
  if (!url || !env.CONSOLE_KEY) fail('This copy is not joined to a Stockwell console.', 404);
  if (!fresh && keyCache && keyCache.url === url && Date.now() - keyCache.at < 10 * 60_000) return keyCache.key;
  let raw: string;
  try {
    const r = await fetcher(new URL('/api/console-key', url).toString(), { signal: AbortSignal.timeout(8000) });
    raw = String(((await r.json()) as { key?: unknown }).key ?? '');
  } catch { return fail('The console could not be reached to check this request.', 502); }
  const bytes = b64(raw);
  if (bytes.length !== 32) fail('The console did not give a key.', 502);
  const key = await crypto.subtle.importKey('raw', bytes, { name: 'Ed25519' }, false, ['verify']);
  keyCache = { url, key, at: Date.now() };
  return key;
}

/** Checks the console's signature over the exact body, then that the request is for this copy and recent. */
export async function verifyConsole(env: CloudEnv, origin: string, body: string, signature: string, fetcher: typeof fetch = fetch): Promise<Record<string, unknown>> {
  let sig: Uint8Array;
  try { sig = b64(signature); } catch { return fail('Not signed by the console.', 403); }
  if (sig.length !== 64) fail('Not signed by the console.', 403);
  const data = new TextEncoder().encode(body);
  let ok = await crypto.subtle.verify({ name: 'Ed25519' }, await consoleKey(env, fetcher), sig, data);
  // The console may have made a new key since this copy last fetched it.
  if (!ok && keyCache && Date.now() - keyCache.at > 60_000) ok = await crypto.subtle.verify({ name: 'Ed25519' }, await consoleKey(env, fetcher, true), sig, data);
  if (!ok) fail('Not signed by the console.', 403);
  let b: Record<string, unknown>;
  try { b = JSON.parse(body) as Record<string, unknown>; } catch { return fail('The request was not understood.'); }
  if (b.to !== origin) fail('This request was for another copy.', 403);
  const at = Number(b.at);
  if (!Number.isFinite(at) || Math.abs(Date.now() - at) > WINDOW_MS) fail('This request is too old. Check the computer\'s clock and try again.', 403);
  return b;
}

export interface People {
  support: { on: boolean; by: string; at: string };
  status: string;
  companies: { id: string; name: string; users: PersonRow[]; recent: { at: string; name: string; ok: boolean }[] }[];
  help: { name: string; at: string }[];
}

/** The firm's logins, for the console. With support switched off by the Owner: only that, no names. */
export async function people(env: CloudEnv): Promise<People> {
  const dir = directoryOf(env);
  const [support, list, customers, help] = await Promise.all([dir.support(), dir.list(MAIN_CUSTOMER), dir.customers(), dir.passwordHelp()]);
  const status = customers.find((c) => c.id === MAIN_CUSTOMER)?.status ?? 'active';
  // Who switched support off stays in the firm's own edit log; the console is told only that it is off.
  if (!support.on) return { support: { on: false, by: '', at: support.at }, status, companies: [], help: [] };
  const companies = [];
  for (const c of list) {
    const p = await companyOf(env, c.id).people(c.id);
    if (p) companies.push({ id: c.id, name: c.name, ...p });
  }
  return { support, status, companies, help };
}

const NAME = /^[^\u0000-\u001f]{1,60}$/;

/** POST /api/vendor: one signed command from the console. */
export async function vendor(req: Request, url: URL, env: CloudEnv, ctx?: { waitUntil(p: Promise<unknown>): void }): Promise<unknown> {
  const body = await req.text();
  if (body.length > 8 * 1024) fail('Too big.');
  const b = await verifyConsole(env, url.origin, body, req.headers.get('x-stockwell-signature') ?? '');
  const dir = directoryOf(env);
  const after = () => ctx?.waitUntil(sendReport(env));
  switch (b.cmd) {
    case 'people': return people(env);
    case 'user': {
      const name = typeof b.name === 'string' ? b.name.trim() : '';
      const action = b.action;
      if (!NAME.test(name)) fail('Name the login.');
      if (!['enable', 'disable', 'signout', 'password'].includes(String(action))) fail('Unknown action.');
      if (!(await dir.support()).on) fail('The firm\'s Owner has switched off Stockwell support\'s access to logins.', 403);
      // The same person has a login of the same name in each company: the action applies to all of them, with the
      // same new password, so one login still opens every company.
      const A = 'abcdefghjkmnpqrstuvwxyz23456789';
      const password = action === 'password' ? Array.from(crypto.getRandomValues(new Uint8Array(12)), (x) => A[x % A.length]).join('').replace(/(.{4})(?=.)/g, '$1-') : undefined;
      const results: { company: string; done: boolean; error?: string }[] = [];
      for (const c of await dir.list(MAIN_CUSTOMER)) {
        const r = await companyOf(env, c.id).supportUser(c.id, name, action as 'enable', password);
        if (r.done || r.error) results.push({ company: c.name, ...r });
      }
      if (!results.length) fail('No company of this firm has a login of that name.');
      if (!results.some((r) => r.done)) fail(results.map((r) => `${r.company}: ${r.error}`).join(' '));
      if (action === 'password') await dir.passwordHelped(name);
      after();
      return { results, ...(password ? { password } : {}) };
    }
    case 'firm': {
      if (b.status !== 'active' && b.status !== 'paused') fail('Status is active or paused.');
      await dir.setTerms(MAIN_CUSTOMER, { status: b.status as 'active' | 'paused' });
      await Promise.all((await dir.list(MAIN_CUSTOMER)).map((c) => companyOf(env, c.id).forgetLicence()));
      after();
      return { status: b.status };
    }
    default: return fail('Unknown command.');
  }
}
