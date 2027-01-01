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
  /** Only while moving this copy to another Cloudflare account (relocate.ts); taken off afterwards. */
  RELOCATE_KEY?: string;
  /** The vendor console this copy reports to every hour (report.ts), and this copy's own key there. */
  CONSOLE_URL?: string;
  CONSOLE_KEY?: string;
  /** Cloudflare's note of the deployed code (wrangler.jsonc "version_metadata"). */
  CF_VERSION?: { id: string; tag?: string; timestamp?: string };
  /** Moving big books up in parts (see company.ts): tests make these small; leave them unset in real use. */
  MOVE_INLINE_ROWS?: string;
  MOVE_DAY_WRITES?: string;
  MOVE_RESUME_MS?: string;
  MOVE_PIECE_ROWS?: string;
  /** Cloudflare's AI, for Ask Stockwell (wrangler.jsonc "ai"). Free: 10,000 neurons a day per account. */
  AI?: { run(model: string, input: unknown): Promise<unknown> };
  /** Tests only: a stand-in for Cloudflare's AI, called instead of AI. */
  AI_TEST_URL?: string;
  /** The models to try, comma-separated (see DEFAULT_MODELS in ask.ts). */
  AI_MODELS?: string;
  /** Questions a day for each customer (default 150), so one firm cannot use up the account's free allowance. */
  ASK_DAILY_LIMIT?: string;
  /** Tests only: a stand-in for Gmail's mail server (see mail.ts). */
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_TLS?: string;
  /** Tests only: emails sent per run of the morning reminders (default 20). */
  EMAIL_BATCH?: string;
  /** Tests only: the morning reminders' next run, this many ms later (default a minute). */
  EMAIL_NEXT_MS?: string;
  /** Tests only: a stand-in for Cloudflare's API, for the setup wizard (install.ts). */
  CF_API_BASE?: string;
  /** Tests only: the new copy's address the wizard may ask "are you up?" (normally https://stockwell.*.workers.dev). */
  INSTALL_READY_HOST?: string;
}

/** The single directory object. */
export const directoryOf = (env: CloudEnv) => env.DIRECTORY.get(env.DIRECTORY.idFromName('directory'));
/** A company's own object; the name is its six-digit number, as on the PC. */
export const companyOf = (env: CloudEnv, id: string) => env.COMPANY.get(env.COMPANY.idFromName(`company-${id}`));
export const COMPANY_ID = /^\d{6}$/;
