// A forgotten password, on the login page (no login needed):
//   1. POST /api/cloud/forgot {name}: if the login has its own email and the firm's Gmail is connected, a 6-digit
//      code is emailed to it (15 minutes). Otherwise the request is noted for the firm's Owner (Users and Passwords)
//      and for Stockwell support's console, who set a new password.
//   2. POST /api/cloud/forgot/reset {name, code, password}: the right code sets the new password, in every company of
//      the firm that has that login (one login opens them all), and logs that person out everywhere.
// The answer to step 1 is the same whether or not the name exists, except that an emailed code names the masked
// address it went to. Codes are kept only as hashes, five tries each, at most five a name an hour.
import { companyOf, directoryOf, type CloudEnv } from './env';
import { MAIN_CUSTOMER } from './directory';
import { sendReport } from './report';
import { explainSmtp } from '../server/mail/smtp';

export class AccountError extends Error {
  constructor(message: string, readonly status = 400, readonly code?: string) { super(message); }
}
const fail = (m: string, status = 400, code?: string): never => { throw new AccountError(m, status, code); };

/** r***@gmail.com: enough for the person to know which inbox to open. */
export const maskEmail = (e: string) => e.replace(/^(.)[^@]*(@.*)$/, (_m, a: string, d: string) => `${a}***${d}`);

/**
 * What to do when no code can be emailed. The same words for every name (whether it exists, or is an Owner's, is not
 * told), so they cover the firm's own Owner too. Stockwell support is named only while the Owner lets it help.
 */
async function asked(env: CloudEnv): Promise<string> {
  const support = (await directoryOf(env).support()).on;
  return support
    ? 'Your request is noted. Your Owner or Manager can set a new password for you in Users and Passwords, and Stockwell support can too. If you are the Owner, Stockwell support will help you.'
    : 'Your request is noted. Your Owner or Manager can set a new password for you in Users and Passwords. If you are the only Owner, nobody else can set it while outside help is switched off: call the person who set up Stockwell for your firm.';
}

async function loginsOf(env: CloudEnv, name: string) {
  const list = await directoryOf(env).list(MAIN_CUSTOMER);
  const has = await Promise.all(list.map((c) => companyOf(env, c.id).hasLogin(c.id, name).catch(() => false)));
  return list.filter((_, i) => has[i]);
}

export async function forgot(body: { name?: unknown }, env: CloudEnv, ctx?: { waitUntil(p: Promise<unknown>): void }) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 60) fail('Type your user name.');
  const dir = directoryOf(env);
  const companies = await loginsOf(env, name);
  if (!companies.length) return { sent: 'asked', message: await asked(env) };
  let email = '';
  let from = companies[0];
  for (const c of companies) {
    email = await companyOf(env, c.id).loginEmail(c.id, name);
    if (email) { from = c; break; }
  }
  if (email && (await dir.mailAccount())) {
    const got = await dir.newResetCode(name);
    if ('wait' in got) fail(`A code was sent a moment ago. Check your email (and its Spam folder), or wait ${got.wait < 120 ? `${got.wait} seconds` : `${Math.ceil(got.wait / 60)} minutes`} to ask again.`, 429);
    try {
      await companyOf(env, from.id).sendResetCode(from.id, email, name, (got as { code: string }).code);
      return { sent: 'email', to: maskEmail(email), message: `We emailed a 6-digit code to ${maskEmail(email)}. It works for 15 minutes.` };
    } catch (e) {
      console.error('[forgot] email', (e as Error)?.message ?? e);
      // Email failed: fall through to asking the Owner, and say so.
      await dir.askPasswordHelp(name);
      ctx?.waitUntil(sendReport(env));
      return { sent: 'asked', message: `The email could not be sent (${explainSmtp(e)}). ${await asked(env)}` };
    }
  }
  await dir.askPasswordHelp(name);
  ctx?.waitUntil(sendReport(env));
  return { sent: 'asked', message: await asked(env) };
}

export async function forgotReset(body: { name?: unknown; code?: unknown; password?: unknown }, env: CloudEnv) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!name || !/^\d{6}$/.test(code.replace(/\s/g, ''))) fail('Type the 6-digit code from the email.');
  if (password.length < 6) fail('The new password must be at least 6 characters.');
  if (password.length > 200) fail('The new password is too long.');
  const dir = directoryOf(env);
  const r = await dir.useResetCode(name, code);
  if (r === 'wrong') fail('That code is not right. Check the latest email from Stockwell.', 400, 'wrong-code');
  if (r === 'expired') fail('That code has ended (codes work for 15 minutes and 5 tries). Ask for a new one.', 400, 'expired');
  let done = 0;
  for (const c of await loginsOf(env, name)) if (await companyOf(env, c.id).resetPassword(c.id, name, password)) done++;
  if (!done) fail('That login was not found or is switched off. Ask your Owner.');
  await dir.passwordHelped(name);
  return { ok: true };
}
