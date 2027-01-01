// "Connect Google Drive": the Owner signs in with the firm's Google account once, from the Backup screen, and
// every night's backup goes to a "Stockwell backups" folder in that Drive. Stockwell asks only for drive.file
// access, so it sees nothing in the Drive except the files it made itself.
// Needs a Google OAuth client (GDRIVE_CLIENT_ID and GDRIVE_CLIENT_SECRET, made once by whoever runs Stockwell).
import type { BackupSettings } from './backup';

type Env = BackupSettings & { GOOGLE_AUTH_URL?: string; GOOGLE_REVOKE_URL?: string };

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const driveAvailable = (env: Env) => !!(env.GDRIVE_CLIENT_ID && env.GDRIVE_CLIENT_SECRET);
export const callbackUrl = (origin: string) => `${origin.replace(/\/$/, '')}/api/drive/callback`;

/** Google's sign-in page, which comes back to /api/drive/callback with a code and the state. */
export function driveSignInUrl(env: Env, origin: string, state: string): string {
  const q = new URLSearchParams({
    client_id: env.GDRIVE_CLIENT_ID ?? '',
    redirect_uri: callbackUrl(origin),
    response_type: 'code',
    scope: `${DRIVE_SCOPE} openid email`,
    // offline + consent: Google gives a refresh token, so the nightly backup can sign in by itself.
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'false',
    state,
  });
  return `${env.GOOGLE_AUTH_URL ?? 'https://accounts.google.com/o/oauth2/v2/auth'}?${q}`;
}

/** Trades the code from the sign-in for a refresh token, and reads which Google account it is. */
export async function driveFinishSignIn(env: Env, origin: string, code: string): Promise<{ refresh: string; email: string }> {
  const r = await fetch(env.GOOGLE_TOKEN_URL ?? 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code, client_id: env.GDRIVE_CLIENT_ID ?? '', client_secret: env.GDRIVE_CLIENT_SECRET ?? '',
      redirect_uri: callbackUrl(origin), grant_type: 'authorization_code',
    }).toString(),
  });
  const data = (await r.json().catch(() => ({}))) as { refresh_token?: string; id_token?: string; scope?: string; error?: string; error_description?: string };
  if (!r.ok) throw new Error(`Google did not accept the sign-in (${data.error_description || data.error || r.status}).`);
  if (!data.refresh_token) throw new Error('Google did not give lasting access. Remove Stockwell from the Google account (myaccount.google.com → Security → Third-party access) and connect again.');
  if (data.scope && !data.scope.split(' ').includes(DRIVE_SCOPE)) throw new Error('Drive access was not ticked on Google\'s page. Connect again and allow Stockwell to see the files it makes.');
  let email = '';
  try {
    // The ID token came straight from Google over HTTPS in this same reply: read for the address only.
    const part = (data.id_token ?? '').split('.')[1] ?? '';
    email = String(JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))).email ?? '');
  } catch { /* the address is only shown to the Owner */ }
  return { refresh: data.refresh_token, email };
}

/** Takes Stockwell's access back on Google's side too (best effort: the token is forgotten here either way). */
export async function driveRevoke(env: Env, refresh: string): Promise<void> {
  try {
    await fetch(`${env.GOOGLE_REVOKE_URL ?? 'https://oauth2.googleapis.com/revoke'}?token=${encodeURIComponent(refresh)}`, { method: 'POST' });
  } catch { /* forgotten here anyway */ }
}
