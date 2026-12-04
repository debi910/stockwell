// What Cloudflare hands Stockwell Cloud (see wrangler.jsonc).
import type { CompanyBooks } from './company';
import type { Directory } from './directory';
import type { BackupSettings } from './backup';

export interface CloudEnv extends BackupSettings {
  COMPANY: DurableObjectNamespace<CompanyBooks>;
  DIRECTORY: DurableObjectNamespace<Directory>;
  ASSETS: Fetcher;
  /** Set once with `wrangler secret put SETUP_KEY`: needed to make the first company and its Owner. */
  SETUP_KEY?: string;
}

/** The single directory object. */
export const directoryOf = (env: CloudEnv) => env.DIRECTORY.get(env.DIRECTORY.idFromName('directory'));
/** A company's own object; the name is its six-digit number, as on the PC. */
export const companyOf = (env: CloudEnv, id: string) => env.COMPANY.get(env.COMPANY.idFromName(`company-${id}`));
export const COMPANY_ID = /^\d{6}$/;
/** A scratch object where a backup is brought back for the weekly restore drill, then emptied. */
export const drillOf = (env: CloudEnv, id: string) => env.COMPANY.get(env.COMPANY.idFromName(`drill-${id}`));
