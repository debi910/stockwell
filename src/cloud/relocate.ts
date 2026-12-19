// Moving a whole Stockwell Cloud to another Cloudflare account (a firm's copy leaving the account it was first put
// on): every company's books, the firm's logins and settings, its plan, its office PC links and backup setup.
//
// Both copies run this same code. The old one is first marked "moved" (from then on it only shows the books and
// sends people to the new address; nothing can be saved there), then hands over everything, the new one takes it
// in, and both are asked for a fingerprint of every table, which must match before anyone uses the new address.
//
// Every step needs the move key (the RELOCATE_KEY secret, set on both copies only for the move and taken off
// afterwards), sent as "Authorization: Bearer <key>". Without that secret the whole route answers "not found".
import crypto from 'node:crypto';
import { securityHeaders } from '../server/http/router';
import { companyOf, directoryOf, type CloudEnv } from './env';

export const RELOCATE_FORMAT = 'stockwell-relocate';

export interface RelocateBundle {
  format: typeof RELOCATE_FORMAT;
  version: 1;
  made_at: string;
  from: string;
  directory: Record<string, { columns: string[]; rows: unknown[][] }>;
  /** Each company's books as snapshot text (see snapshot.ts). */
  companies: { id: string; name: string; snapshot: string }[];
}

const json = (status: number, body: unknown) => {
  const h = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  securityHeaders(h);
  return new Response(JSON.stringify(body), { status, headers: h });
};

const sameSecret = (a: string, b: string) =>
  crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());

/** Only an https address (or a local one in tests), without a path. */
function cleanAddress(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' && !/^(127\.0\.0\.1|localhost)$/.test(u.hostname)) return null;
    return u.origin;
  } catch { return null; }
}

/** The secrets the new copy needs set the same, so old backups still open and the same setup key works. */
const CARRIED_SECRETS = ['SETUP_KEY', 'BACKUP_KEY', 'GITHUB_BACKUP_TOKEN', 'GITHUB_BACKUP_REPO', 'GDRIVE_CLIENT_ID', 'GDRIVE_CLIENT_SECRET'] as const;

export async function relocate(req: Request, url: URL, env: CloudEnv): Promise<Response> {
  const key = env.RELOCATE_KEY;
  if (!key || key.length < 32) return json(404, { error: 'Not found' });
  const auth = req.headers.get('authorization') ?? '';
  if (!auth.startsWith('Bearer ') || !sameSecret(auth.slice(7), key)) return json(403, { error: 'Wrong move key.' });
  const dir = directoryOf(env);
  const step = url.pathname.slice('/api/admin/relocate/'.length);
  try {
    if (step === 'state' && req.method === 'GET') {
      return json(200, { moved_to: await dir.movedTo(), companies: await dir.list() });
    }
    if (step === 'secrets' && req.method === 'GET') {
      const out: Record<string, string> = {};
      for (const k of CARRIED_SECRETS) { const v = (env as unknown as Record<string, string | undefined>)[k]; if (v) out[k] = v; }
      return json(200, out);
    }
    // Marks this copy as moved (read-only from now on), or, with "to": null, makes it the live one again.
    if (step === 'freeze' && req.method === 'POST') {
      const b = (await req.json().catch(() => ({}))) as { to?: unknown };
      const to = b.to === null ? null : cleanAddress(b.to);
      if (b.to !== null && !to) return json(400, { error: 'Give the new address, like https://stockwell.example.workers.dev' });
      if (to === url.origin) return json(400, { error: 'That is this copy\'s own address.' });
      await dir.setMovedTo(to);
      // Each company trusts its licence for a minute: make the change count at once.
      await Promise.all((await dir.list()).map((c) => companyOf(env, c.id).forgetLicence()));
      return json(200, { moved_to: to });
    }
    if (step === 'export' && req.method === 'GET') {
      if (!(await dir.movedTo())) return json(409, { error: 'Mark this copy as moved first, so nothing changes while it is copied.' });
      const all = await dir.customers();
      const companies = all.flatMap((c) => c.companies);
      const directory = (await dir.relocateExport()) as unknown as RelocateBundle['directory'];
      const states = directory.companies.rows.map((r) => r[directory.companies.columns.indexOf('state')]);
      if (states.some((s) => s !== 'ready')) return json(409, { error: 'A company is still being made or moved up in parts. Wait until it is done.' });
      const bundle: RelocateBundle = {
        format: RELOCATE_FORMAT, version: 1, made_at: new Date().toISOString(), from: url.origin, directory,
        companies: await Promise.all(companies.map(async (c) => ({ id: c.id, name: c.name, snapshot: await companyOf(env, c.id).relocateOut(c.id) }))),
      };
      return json(200, bundle);
    }
    if (step === 'import' && req.method === 'POST') {
      if (await dir.movedTo()) return json(409, { error: 'This copy is marked as moved; it cannot take books in.' });
      const b = (await req.json().catch(() => null)) as RelocateBundle | null;
      if (!b || b.format !== RELOCATE_FORMAT || b.version !== 1 || !b.directory || !Array.isArray(b.companies)) return json(400, { error: 'This is not a Stockwell move.' });
      const listed = new Set((b.directory.companies?.rows ?? []).map((r) => String(r[b.directory.companies.columns.indexOf('id')])));
      if (listed.size !== b.companies.length || b.companies.some((c) => !listed.has(c.id))) return json(400, { error: 'The move is not whole: the company list and the books sent do not match.' });
      await dir.relocateImport(b.directory);
      const done: Record<string, { moving: boolean }> = {};
      for (const c of b.companies) {
        const r = await companyOf(env, c.id).relocateIn(c.id, c.snapshot);
        if (!r.moving) await dir.ready(c.id, c.name);
        done[c.id] = r;
      }
      return json(200, { companies: done });
    }
    if (step === 'check' && req.method === 'GET') {
      const companies: Record<string, unknown> = {};
      for (const c of (await dir.customers()).flatMap((x) => x.companies)) companies[c.id] = await companyOf(env, c.id).relocateCheck(c.id);
      return json(200, { moved_to: await dir.movedTo(), directory: await dir.relocateCheck(), companies });
    }
    return json(404, { error: 'Not found' });
  } catch (e) {
    console.error('[relocate]', (e as Error)?.stack ?? e);
    return json(400, { error: (e as Error).message });
  }
}
