// The setup wizard (/install): puts a ready-built Stockwell Cloud on a new firm's own free Cloudflare account, with
// nothing but a Cloudflare "API token" pasted once. No terminal, no GitHub. Each step is its own short request,
// driven by the page, so no request runs long on Cloudflare's free plan. The firm's token is only passed through to
// Cloudflare's API for the step that needs it; it is never kept here or written down anywhere.
//
// What is installed comes from this site's own files: `npm run build:install` puts the bundled Worker and a list of
// the screens' files (with the hashes Cloudflare asks for) under /_install/, which only this code may read.
import crypto from 'node:crypto';

export const SCRIPT_NAME = 'stockwell';
const API = 'https://api.cloudflare.com/client/v4';

export class InstallError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
const fail = (m: string, status = 400): never => { throw new InstallError(m, status); };

/** What `npm run build:install` writes to /_install/manifest.json. */
export interface InstallPackage {
  version: string;
  compatibility_date: string;
  compatibility_flags: string[];
  migrations: { new_tag: string; steps: unknown[] };
  bindings: unknown[];
  assets_config: Record<string, unknown>;
  crons: string[];
  /** Every screen file, by its path ("/index.html"), with the hash Cloudflare uses to tell files apart. */
  files: Record<string, { hash: string; size: number }>;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface InstallCtx {
  /** Reads this site's own files (env.ASSETS.fetch). */
  readFile: (path: string) => Promise<Response>;
  fetch: Fetch;
  /** Tests only: a stand-in for Cloudflare's API. */
  apiBase?: string;
  /** Tests only: another Worker name, so a trial install never touches a real "stockwell". */
  script?: string;
  /** More settings for the new copy, given at the last step (the console's address and the copy's report key). */
  extraBindings?: (url: string) => Promise<{ type: 'plain_text' | 'secret_text'; name: string; text: string }[]>;
}
const scriptOf = (ctx: InstallCtx) => ctx.script || SCRIPT_NAME;

async function cf<T>(ctx: InstallCtx, token: string, path: string, init: RequestInit = {}): Promise<T> {
  let r: Response;
  try {
    r = await ctx.fetch((ctx.apiBase || API) + path, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers ?? {}) } });
  } catch (e) { return fail(`Cloudflare could not be reached (${(e as Error).message}). Try again in a minute.`, 502); }
  const body = await r.json().catch(() => null) as { success?: boolean; result?: T; errors?: { code: number; message: string }[] } | null;
  if (r.ok && body?.success !== false) return body?.result as T;
  return fail(plainError(r.status, body?.errors ?? []), r.status === 401 || r.status === 403 ? 403 : 400);
}

/** Cloudflare's errors, in words a firm owner can act on. */
export function plainError(status: number, errors: { code: number; message: string }[]): string {
  const text = errors.map((e) => e.message).join(' ');
  const codes = errors.map((e) => e.code);
  if (status === 401 || codes.some((c) => [10000, 9109, 6003, 6111].includes(c)) || /authenticat|authoriz|invalid api token|unauthori/i.test(text)) {
    return 'Cloudflare did not accept this code, or it cannot change Workers. Make a new one with the "Edit Cloudflare Workers" template (step 2) and paste it again.';
  }
  if (/email.*verif|verif.*email/i.test(text)) return 'Cloudflare wants the e-mail address of the account checked first. Open the e-mail Cloudflare sent, press its link, then try again.';
  if (/subdomain/i.test(text) && /(taken|already|unavailable|in use)/i.test(text)) return 'That web address name is already taken. Choose another one.';
  return `Cloudflare said: ${text || `error ${status}`}`;
}

/** Reads the install package that this site carries. */
export async function loadPackage(ctx: InstallCtx): Promise<InstallPackage> {
  const r = await ctx.readFile('/_install/manifest.json');
  if (!r.ok) fail('This Stockwell cannot install new copies. Use the setup page of the site that gave you the link.', 404);
  return r.json() as Promise<InstallPackage>;
}

const token = (b: { token?: unknown }) => {
  const t = typeof b.token === 'string' ? b.token.trim() : '';
  if (!/^[A-Za-z0-9_\-.]{30,200}$/.test(t)) fail('Paste the whole code Cloudflare showed (it is about 40 letters and digits).');
  return t;
};
const accountId = (b: { account?: unknown }) => {
  const a = typeof b.account === 'string' ? b.account.trim() : '';
  if (!/^[0-9a-f]{32}$/.test(a)) fail('Choose the Cloudflare account.');
  return a;
};

/** A web address name from the firm's name: "Mahapatra Traders" → "mahapatra-traders". */
export function suggestName(firm: string): string {
  const s = firm.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return s.length >= 3 ? s : `firm-${crypto.randomBytes(3).toString('hex')}`;
}
export const checkName = (n: unknown) => {
  const s = typeof n === 'string' ? n.trim().toLowerCase() : '';
  if (!/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/.test(s)) fail('The web address name may have only small letters, digits and hyphens (3 to 63), not starting or ending with a hyphen.');
  return s;
};

export const copyUrl = (subdomain: string, script = SCRIPT_NAME) => `https://${script}.${subdomain}.workers.dev`;

/**
 * Step 1: is the code good, which account, and is Stockwell already there? Also gives the account's workers.dev name
 * if it has one (every address on it ends with that name), or a suggestion to make one.
 */
export async function check(ctx: InstallCtx, b: { token?: unknown; account?: unknown; firm?: unknown }) {
  const t = token(b);
  await loadPackage(ctx);
  const accounts = await cf<{ id: string; name: string }[]>(ctx, t, '/accounts');
  if (!accounts?.length) fail('This code cannot see a Cloudflare account. When making it, choose your account under "Account Resources".');
  const chosen = typeof b.account === 'string' && b.account ? accounts.find((a) => a.id === b.account) : accounts.length === 1 ? accounts[0] : undefined;
  if (!chosen) return { accounts: accounts.map((a) => ({ id: a.id, name: a.name })), choose: true };
  const sub = await cf<{ subdomain?: string }>(ctx, t, `/accounts/${chosen.id}/workers/subdomain`).catch(() => null);
  const subdomain = sub?.subdomain || '';
  // Already installed? Then say where, rather than overwrite a firm's books' program.
  const existing = await ctx.fetch(`${ctx.apiBase || API}/accounts/${chosen.id}/workers/scripts/${scriptOf(ctx)}/settings`, { headers: { authorization: `Bearer ${t}` } });
  const account = { id: chosen.id, name: chosen.name };
  if (existing.ok) {
    // A page closed before the Owner's login was made: a new setup key can be put on it (rekey, below).
    return { account, subdomain, installed: true, url: subdomain ? copyUrl(subdomain, scriptOf(ctx)) : '', canRekey: !!subdomain };
  }
  return { account, subdomain, installed: false, suggested: subdomain ? '' : suggestName(String(b.firm ?? '')) };
}

/** Step 2: make the account's workers.dev name if it has none, then tell Cloudflare which screen files are coming. */
export async function start(ctx: InstallCtx, b: { token?: unknown; account?: unknown; name?: unknown }) {
  const t = token(b);
  const acc = accountId(b);
  const pkg = await loadPackage(ctx);
  let sub = (await cf<{ subdomain?: string }>(ctx, t, `/accounts/${acc}/workers/subdomain`).catch(() => null))?.subdomain || '';
  if (!sub) {
    const name = checkName(b.name);
    sub = (await cf<{ subdomain: string }>(ctx, t, `/accounts/${acc}/workers/subdomain`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ subdomain: name }),
    }))?.subdomain || name;
  }
  const session = await cf<{ jwt: string; buckets: string[][] }>(ctx, t, `/accounts/${acc}/workers/scripts/${scriptOf(ctx)}/assets-upload-session`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ manifest: pkg.files }),
  });
  if (!session?.jwt) fail('Cloudflare did not start the upload. Try again.');
  return { subdomain: sub, jwt: session.jwt, buckets: session.buckets ?? [], version: pkg.version };
}

const TYPES: Record<string, string> = {
  html: 'text/html', js: 'application/javascript', css: 'text/css', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg',
  ico: 'image/x-icon', json: 'application/json', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', txt: 'text/plain', webmanifest: 'application/manifest+json',
};

/** Step 3 (once per bucket Cloudflare asked for): send those screen files. Uses the upload's own pass, not the firm's code. */
export async function upload(ctx: InstallCtx, b: { account?: unknown; jwt?: unknown; hashes?: unknown }) {
  const acc = accountId(b);
  const jwt = typeof b.jwt === 'string' ? b.jwt : fail('The upload pass is missing. Start again.');
  const hashes = Array.isArray(b.hashes) ? b.hashes.map(String) : [];
  if (!hashes.length || hashes.length > 100) fail('Nothing to upload.');
  const pkg = await loadPackage(ctx);
  const byHash = new Map(Object.entries(pkg.files).map(([p, f]) => [f.hash, p]));
  const form = new FormData();
  for (const h of hashes) {
    const p = byHash.get(h) ?? fail('Cloudflare asked for a file this Stockwell does not have. Start again.');
    const r = await ctx.readFile(p);
    if (!r.ok) fail(`The file ${p} could not be read. Start again.`);
    const b64 = Buffer.from(await r.arrayBuffer()).toString('base64');
    form.append(h, new File([b64], h, { type: TYPES[p.split('.').pop() ?? ''] ?? 'application/null' }), h);
  }
  const done = await cf<{ jwt?: string } | null>(ctx, jwt, `/accounts/${acc}/workers/assets/upload?base64=true`, { method: 'POST', body: form });
  return { jwt: done?.jwt ?? '' };
}

/**
 * Step 4: the program itself, with a fresh setup key of its own, then its workers.dev address switched on and the
 * nightly backup's timer set. Answers the address and the setup key, which the page hands to the new copy's own
 * first-setup page (in the part of the link after #, which browsers never send anywhere).
 */
export async function finish(ctx: InstallCtx, b: { token?: unknown; account?: unknown; jwt?: unknown; subdomain?: unknown }) {
  const t = token(b);
  const acc = accountId(b);
  const jwt = typeof b.jwt === 'string' && b.jwt ? b.jwt : fail('The screens were not uploaded. Start again.');
  const sub = checkName(b.subdomain);
  const pkg = await loadPackage(ctx);
  const code = await ctx.readFile('/_install/worker.js');
  if (!code.ok) fail('This Stockwell cannot install new copies.', 404);
  const setupKey = crypto.randomBytes(18).toString('base64url');
  const extra = ctx.extraBindings ? await ctx.extraBindings(copyUrl(sub, scriptOf(ctx))) : [];
  const metadata = {
    main_module: 'worker.js',
    bindings: [...pkg.bindings, { type: 'secret_text', name: 'SETUP_KEY', text: setupKey }, ...extra],
    compatibility_date: pkg.compatibility_date,
    compatibility_flags: pkg.compatibility_flags,
    migrations: pkg.migrations,
    assets: { jwt, config: pkg.assets_config },
    observability: { enabled: true },
  };
  const form = new FormData();
  form.append('metadata', JSON.stringify(metadata));
  form.append('worker.js', new File([await code.arrayBuffer()], 'worker.js', { type: 'application/javascript+module' }), 'worker.js');
  await cf(ctx, t, `/accounts/${acc}/workers/scripts/${scriptOf(ctx)}`, { method: 'PUT', body: form });
  await cf(ctx, t, `/accounts/${acc}/workers/scripts/${scriptOf(ctx)}/subdomain`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true, previews_enabled: false }),
  });
  if (pkg.crons.length) {
    await cf(ctx, t, `/accounts/${acc}/workers/scripts/${scriptOf(ctx)}/schedules`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(pkg.crons.map((cron) => ({ cron }))),
    });
  }
  return { url: copyUrl(sub, scriptOf(ctx)), setupKey, version: pkg.version };
}

/**
 * For a firm that closed the wizard (or lost the setup key) before making the Owner's login: a fresh setup key is put
 * on the Stockwell already on its account, with the same install code. Whoever has that code could put a whole new
 * Stockwell there anyway, so it proves enough. Refused once the copy has its firm and Owner (the setup page is closed
 * for good then, and a lost password has Forgot password? on the login page).
 */
export async function rekey(ctx: InstallCtx, b: { token?: unknown; account?: unknown }) {
  const t = token(b);
  const acc = accountId(b);
  const sub = (await cf<{ subdomain?: string }>(ctx, t, `/accounts/${acc}/workers/subdomain`).catch(() => null))?.subdomain || '';
  const existing = await ctx.fetch(`${ctx.apiBase || API}/accounts/${acc}/workers/scripts/${scriptOf(ctx)}/settings`, { headers: { authorization: `Bearer ${t}` } });
  if (!existing.ok || !sub) fail('Stockwell is not on this Cloudflare account yet. Press Check the code again to install it.');
  const url = copyUrl(sub, scriptOf(ctx));
  const hello = await ctx.fetch(`${url}/api/cloud/hello`, { signal: AbortSignal.timeout(8000) }).then((r) => r.json() as Promise<{ ready?: boolean }>).catch(() => null);
  if (hello?.ready) fail(`Stockwell at ${url} is already set up with its firm and Owner. Open it and log in; if the password is lost, press Forgot password? there.`);
  const setupKey = crypto.randomBytes(18).toString('base64url');
  await cf(ctx, t, `/accounts/${acc}/workers/scripts/${scriptOf(ctx)}/secrets`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'SETUP_KEY', text: setupKey, type: 'secret_text' }),
  });
  return { url, setupKey };
}

/** Step 5, asked every few seconds: is the new copy answering yet? (A brand-new address can take a few minutes.) */
export async function ready(ctx: InstallCtx, b: { url?: unknown }, allowed: RegExp = /^https:\/\/stockwell\.[a-z0-9-]{3,63}\.workers\.dev$/) {
  const url = typeof b.url === 'string' ? b.url : '';
  if (!allowed.test(url)) fail('That is not the address of a new Stockwell.');
  try {
    const r = await ctx.fetch(`${url}/api/cloud/hello`, { signal: AbortSignal.timeout(8000) });
    const d = await r.json().catch(() => null) as { cloud?: boolean } | null;
    return { ready: r.ok && d?.cloud === true };
  } catch { return { ready: false }; }
}

/** The wizard's routes: POST /api/install/{check,start,upload,finish,ready,rekey}. */
export async function handleInstall(step: string, body: Record<string, unknown>, ctx: InstallCtx, readyUrl?: RegExp) {
  switch (step) {
    case 'check': return check(ctx, body);
    case 'start': return start(ctx, body);
    case 'upload': return upload(ctx, body);
    case 'finish': return finish(ctx, body);
    case 'ready': return ready(ctx, body, readyUrl);
    case 'rekey': return rekey(ctx, body);
    default: return fail('Not found.', 404);
  }
}
