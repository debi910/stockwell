// Stockwell Cloud's front door (a Cloudflare Worker). The screens are static files; every /api/ request is
// passed to the company it names (one Durable Object per company). The company list and the first setup
// are answered here.
import crypto from 'node:crypto';
import { securityHeaders } from '../server/http/router';
import { companyOf, directoryOf, COMPANY_ID, type CloudEnv } from './env';
import type { CompanyInfo } from './company';

export { CompanyBooks } from './company';
export { Directory } from './directory';

const json = (status: number, body: unknown) => {
  const h = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  securityHeaders(h);
  return new Response(JSON.stringify(body), { status, headers: h });
};

const sameSecret = (a: string, b: string) => {
  const x = crypto.createHash('sha256').update(a).digest();
  const y = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(x, y);
};

/** The very first company and its Owner. Needs the setup key, and works only while no company exists. */
async function setup(req: Request, env: CloudEnv): Promise<Response> {
  if (!env.SETUP_KEY || env.SETUP_KEY.length < 16) return json(403, { error: 'Setup is switched off on this server.' });
  let b: { key?: unknown; company?: { name?: unknown; books_from?: unknown }; owner?: { name?: unknown; password?: unknown } };
  try { b = await req.json(); } catch { return json(400, { error: 'The request was not understood. Please try again.' }); }
  if (typeof b.key !== 'string' || !sameSecret(b.key, env.SETUP_KEY)) return json(403, { error: 'Wrong setup key.' });
  const dir = directoryOf(env);
  if ((await dir.list()).length) return json(409, { error: 'Stockwell is already set up. Make more companies from inside Stockwell (Alt+F3).' });
  const name = typeof b.company?.name === 'string' ? b.company.name.trim() : '';
  const owner = { name: typeof b.owner?.name === 'string' ? b.owner.name : '', password: typeof b.owner?.password === 'string' ? b.owner.password : '' };
  if (!name) return json(400, { error: 'Give the company a name.' });
  let id: string;
  try { id = await dir.reserve(name); } catch (e) { return json(400, { error: (e as Error).message }); }
  try {
    const made = await companyOf(env, id).init({ id, name, books_from: typeof b.company?.books_from === 'string' ? b.company.books_from : undefined, owner });
    await dir.ready(id, made.name);
    return json(200, { ...made, token: null });
  } catch (e) {
    await dir.release(id);
    return json(400, { error: (e as Error).message });
  }
}

async function companyList(env: CloudEnv, asked: string | null): Promise<Response> {
  const listed = await directoryOf(env).list();
  const infos = await Promise.all(listed.map(async (c) => (await companyOf(env, c.id).info(c.id)) as CompanyInfo | null));
  const companies = infos.map((x, i) => x ?? { id: listed[i].id, name: listed[i].name, books_from: '', gstin: '', city: '', folder: '', vouchers: 0, last_entry: null, error: 'Could not be opened.' });
  const current = asked && companies.some((c) => c.id === asked) ? asked : companies[0]?.id ?? null;
  return json(200, { multi: true, current, companies });
}

export default {
  async fetch(request: Request, env: CloudEnv): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      if (url.pathname === '/api/setup' && request.method === 'POST') return await setup(request, env);
      // A customer's bill link names its company in the path.
      const billLink = /^\/api\/bill\/(\d{6})\//.exec(url.pathname);
      const asked = billLink ? billLink[1] : request.headers.get('x-stockwell-company') || url.searchParams.get('company');
      if (url.pathname === '/api/companies/list' && request.method === 'GET') return await companyList(env, asked);
      let id = asked;
      if (!id) {
        // Not chosen yet (a first visit): the first company, as the PC opens its first company folder.
        id = (await directoryOf(env).list())[0]?.id ?? null;
        if (!id) return json(404, { error: 'No company is set up yet.', code: 'no-company' });
      }
      if (!COMPANY_ID.test(id)) return json(404, { error: 'That company was not found.', code: 'no-company' });
      const forward = new Request(request);
      forward.headers.set('x-stockwell-company', id);
      return await companyOf(env, id).fetch(forward);
    } catch (e) {
      console.error('[worker]', (e as Error)?.stack ?? e);
      return json(500, { error: `Something went wrong and nothing was saved. (${(e as Error)?.message || 'unknown error'})` });
    }
  },
} satisfies ExportedHandler<CloudEnv>;
