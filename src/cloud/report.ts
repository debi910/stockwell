// What a firm's Stockwell Cloud tells the console of whoever looks after Stockwell (the vendor console, see
// src/console): that it is up, which version runs, how much of Cloudflare's free allowance it uses, whether last
// night's backups worked, and its plan. Never the books: no parties, bills or amounts. Staff login names, roles and
// login times are sent too (vendor.ts), unless the firm's Owner switched Stockwell support off in Users and Passwords.
//
// Sent every hour to CONSOLE_URL with the copy's own CONSOLE_KEY (both set on Cloudflare when the copy is joined to
// the console). A copy without them sends nothing.
import { companyOf, directoryOf, type CloudEnv } from './env';
import { CLOUD_VERSION } from './company';
import { people, type People } from './vendor';

export interface CopyReport {
  format: 'stockwell-report';
  at: string;
  version: string;
  /** Cloudflare's id of the deployed code, to tell two deploys of one version apart. */
  deploy: { id: string; at: string };
  moved_to: string | null;
  customers: { id: string; plan: string; status: string; valid_until: string; companies: number }[];
  companies: CompanyHealth[];
  backup_places: string[];
  /** Who can log in and when each last did; empty lists when the Owner switched support off. */
  people?: People;
}

export interface CompanyHealth {
  id: string;
  customer: string;
  bytes: number;
  requests_today: number;
  requests_30d: number;
  logins: number;
  last_backup: { at: string; ok: boolean; places: { place: string; ok: boolean }[] } | null;
  last_good_backup: string;
}

export async function makeReport(env: CloudEnv): Promise<CopyReport> {
  const dir = directoryOf(env);
  const [customers, moved] = await Promise.all([dir.customers(), dir.movedTo()]);
  const companies: CompanyHealth[] = [];
  for (const c of customers) {
    for (const co of c.companies) {
      const h = await companyOf(env, co.id).health(co.id);
      if (h) companies.push({ ...h, customer: c.id });
    }
  }
  const places = [env.GITHUB_BACKUP_TOKEN && env.GITHUB_BACKUP_REPO ? 'GitHub' : '', (await dir.drive()) ? 'Google Drive' : ''].filter(Boolean);
  return {
    format: 'stockwell-report', at: new Date().toISOString(), version: CLOUD_VERSION,
    deploy: { id: env.CF_VERSION?.id ?? '', at: env.CF_VERSION?.timestamp ?? '' },
    moved_to: moved,
    customers: customers.map((c) => ({ id: c.id, plan: c.plan, status: c.status, valid_until: c.valid_until, companies: c.companies.length })),
    companies, backup_places: places,
    people: moved ? undefined : await people(env).catch(() => undefined),
  };
}

/** The hourly report to the console. Failures are only logged: the console notices a copy that stays silent. */
export async function sendReport(env: CloudEnv): Promise<void> {
  if (!env.CONSOLE_URL || !env.CONSOLE_KEY) return;
  try {
    const r = await fetch(new URL('/api/report', env.CONSOLE_URL), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.CONSOLE_KEY}` },
      body: JSON.stringify(await makeReport(env)),
      signal: AbortSignal.timeout(20_000),
    });
    if (!r.ok) console.error(`[report] console answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
  } catch (e) {
    console.error('[report]', (e as Error)?.message ?? e);
  }
}
