// A trial of the setup wizard's installer (src/cloud/install.ts) against Cloudflare itself: installs Stockwell under
// a throwaway Worker name on the account of CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID, checks what Cloudflare now
// holds, and deletes it again (KEEP=1 keeps it). Never uses the name "stockwell". Run: npx tsx tests/live/install-trial.ts
import fs from 'node:fs';
import path from 'node:path';
import { check, start, upload, finish, ready } from '../../src/cloud/install';

const token = process.env.CLOUDFLARE_API_TOKEN ?? '';
const account = process.env.CLOUDFLARE_ACCOUNT_ID ?? '';
const script = process.env.TRIAL_SCRIPT ?? 'stockwell-install-trial';
if (!token || !account || script === 'stockwell') throw new Error('Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (and never TRIAL_SCRIPT=stockwell).');
const ui = path.resolve('dist/ui');
const ctx = {
  script,
  fetch: (u: string, init?: RequestInit) => fetch(u, init),
  readFile: async (p: string) => {
    const f = path.join(ui, p);
    return fs.existsSync(f) ? new Response(fs.readFileSync(f)) : new Response('', { status: 404 });
  },
};
const api = async (p: string, init: RequestInit = {}) => {
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}${p}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers ?? {}) } });
  return { status: r.status, body: await r.json().catch(() => null) as any };
};

const t0 = Date.now();
const c = await check(ctx, { token, account, firm: 'Trial Traders' });
console.log('check', JSON.stringify({ ...c, account: (c as any).account?.id }));
if ((c as any).installed) throw new Error(`${script} is already on this account; delete it first.`);
const s = await start(ctx, { token, account, name: (c as any).suggested });
console.log('start', s.subdomain, 'buckets', s.buckets.map((b) => b.length));
let jwt = s.jwt;
for (const hashes of s.buckets) { const u = await upload(ctx, { account, jwt: s.jwt, hashes }); if (u.jwt) jwt = u.jwt; }
const f = await finish(ctx, { token, account, jwt, subdomain: s.subdomain });
console.log('finish', f.url, f.version, `${((Date.now() - t0) / 1000).toFixed(1)} s`);
const settings = await api(`/workers/scripts/${script}/settings`);
console.log('settings', settings.status, JSON.stringify(settings.body?.result?.bindings?.map((b: any) => `${b.type}:${b.name}`)));
console.log('subdomain', JSON.stringify((await api(`/workers/scripts/${script}/subdomain`)).body?.result));
console.log('schedules', JSON.stringify((await api(`/workers/scripts/${script}/schedules`)).body?.result));
for (let i = 0; i < 6; i++) {
  const r = await ready({ ...ctx }, { url: f.url }, /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/);
  console.log('ready?', r.ready);
  if (r.ready) break;
  await new Promise((res) => setTimeout(res, 10_000));
}
if (process.env.KEEP !== '1') {
  const d = await api(`/workers/scripts/${script}?force=true`, { method: 'DELETE' });
  console.log('deleted', d.status, d.body?.success);
}
