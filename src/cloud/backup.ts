// Stockwell Cloud's backups: every company's books, locked with the backup key, sent each night to the firm's
// Google Drive and to a private GitHub repository (as release files, so the repository itself does not grow).
// Each copy is fetched back and opened before it counts as done. Kept: the last 30 days, and the 1st of every
// month for good.
/** The server's backup settings (Cloudflare secrets; see CloudEnv). */
export interface BackupSettings {
  /** Locks every backup (made with newBackupKey, kept by the owner on paper). Without it no backup leaves Cloudflare. */
  BACKUP_KEY?: string;
  /** A fine-grained GitHub token with Contents read/write on one private repository, and that repository (owner/name). */
  GITHUB_BACKUP_TOKEN?: string;
  GITHUB_BACKUP_REPO?: string;
  /** Google Drive: an OAuth client (drive.file access) and the refresh token from the firm's Google account. */
  GDRIVE_CLIENT_ID?: string;
  GDRIVE_CLIENT_SECRET?: string;
  GDRIVE_REFRESH_TOKEN?: string;
  GDRIVE_FOLDER_NAME?: string;
  /** Other addresses for the services above (tests use a stand-in on this computer). */
  GITHUB_API?: string;
  GITHUB_UPLOADS?: string;
  GOOGLE_TOKEN_URL?: string;
  GOOGLE_AUTH_URL?: string;
  GOOGLE_REVOKE_URL?: string;
  GDRIVE_API?: string;
}
type CloudEnv = BackupSettings;

export interface StoredFile { id: string; name: string; size?: number }
export interface Place {
  /** Shown to the Owner: "Google Drive", "GitHub". */
  label: string;
  put(name: string, bytes: Uint8Array): Promise<StoredFile>;
  list(prefix: string): Promise<StoredFile[]>;
  get(file: StoredFile): Promise<Uint8Array>;
  remove(file: StoredFile): Promise<void>;
}

export const KEEP_DAYS = 30;
export const fileName = (companyId: string, date: string) => `stockwell-${companyId}-${date}.swbk`;
export const filePrefix = (companyId: string) => `stockwell-${companyId}-`;

/** The files to delete: older than 30 days, except each month's 1st. Today's name is never deleted. */
export function toDelete(files: StoredFile[], companyId: string, today: string): StoredFile[] {
  const cutoff = new Date(Date.parse(`${today}T00:00:00Z`) - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
  const re = new RegExp(`^stockwell-${companyId}-(\\d{4}-\\d{2}-(\\d{2}))\\.swbk$`);
  return files.filter((f) => {
    const m = re.exec(f.name);
    if (!m) return false; // not ours: leave it alone
    return m[1] < cutoff && m[2] !== '01';
  });
}

class PlaceError extends Error {}

/** How long one request to a backup place may take: a place that hangs must not stop the copy to the other one. */
export const PLACE_TIMEOUT_MS = 60_000;

async function call(label: string, what: string, res: Promise<Response>): Promise<Response> {
  let r: Response;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${PLACE_TIMEOUT_MS / 1000} seconds`)), PLACE_TIMEOUT_MS); });
  try { r = await Promise.race([res, late]); } catch (e) { throw new PlaceError(`${label}: could not reach it to ${what} (${(e as Error).message}).`); } finally { clearTimeout(timer); }
  if (!r.ok) {
    const text = (await r.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
    const signIn = r.status === 400 && /invalid_grant/.test(text);
    const hint = signIn ? ' Google no longer accepts Stockwell\'s sign-in (it was removed or ran out). Open Backup and press Connect Google Drive again.'
      : r.status === 401 || r.status === 403 ? ' Its access may have expired or been taken back.' : r.status === 404 ? ' Check the repository or folder name.' : '';
    if (signIn) throw new PlaceError(`${label}: ${what} failed.${hint}`);
    throw new PlaceError(`${label}: ${what} failed (${r.status}).${hint} ${text}`.trim());
  }
  return r;
}

// ----- GitHub: files of one draft release named "Stockwell backups" in a private repository -----

export function githubPlace(env: CloudEnv): Place | null {
  const token = env.GITHUB_BACKUP_TOKEN, repo = env.GITHUB_BACKUP_REPO;
  if (!token || !repo) return null;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new PlaceError('GitHub: GITHUB_BACKUP_REPO must look like owner/name.');
  const api = (env.GITHUB_API ?? 'https://api.github.com').replace(/\/$/, '');
  const uploads = (env.GITHUB_UPLOADS ?? 'https://uploads.github.com').replace(/\/$/, '');
  const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'stockwell-cloud' };
  const L = 'GitHub';
  let releaseId: number | null = null;
  const release = async () => {
    if (releaseId) return releaseId;
    // A draft release needs no commit or tag, and only the repository's people can see it.
    for (let page = 1; page <= 10; page++) {
      const list = (await (await call(L, 'find the backups release', fetch(`${api}/repos/${repo}/releases?per_page=100&page=${page}`, { headers }))).json()) as { id: number; name: string }[];
      const found = list.find((r) => r.name === 'Stockwell backups');
      if (found) return (releaseId = found.id);
      if (list.length < 100) break;
    }
    const made = (await (await call(L, 'make the backups release', fetch(`${api}/repos/${repo}/releases`, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ tag_name: 'stockwell-backups', name: 'Stockwell backups', draft: true, body: 'Nightly backups of Stockwell Cloud, locked with the backup key. Made and pruned automatically.' }),
    }))).json()) as { id: number };
    return (releaseId = made.id);
  };
  const list = async (prefix: string) => {
    const id = await release();
    const out: StoredFile[] = [];
    for (let page = 1; page <= 20; page++) {
      const got = (await (await call(L, 'list backups', fetch(`${api}/repos/${repo}/releases/${id}/assets?per_page=100&page=${page}`, { headers }))).json()) as { id: number; name: string; size: number }[];
      for (const a of got) if (a.name.startsWith(prefix)) out.push({ id: String(a.id), name: a.name, size: a.size });
      if (got.length < 100) break;
    }
    return out;
  };
  return {
    label: L,
    list,
    async put(name, bytes) {
      const id = await release();
      // A second backup the same day replaces the first, but only once the new one is safely there: it goes up under
      // a passing name, then the earlier one is removed and the new one takes the day's name.
      const olds = (await list(name)).filter((f) => f.name === name);
      const upName = olds.length ? `${name}.new-${Date.now()}` : name;
      for (const stale of (await list(`${name}.new-`))) await this.remove(stale).catch(() => {});
      const r = await call(L, 'upload the backup', fetch(`${uploads}/repos/${repo}/releases/${id}/assets?name=${encodeURIComponent(upName)}`, {
        method: 'POST', headers: { ...headers, 'content-type': 'application/octet-stream' }, body: bytes as BodyInit,
      }));
      let a = (await r.json()) as { id: number; name: string; size: number };
      if (olds.length) {
        for (const old of olds) await this.remove(old);
        a = (await (await call(L, 'name the backup', fetch(`${api}/repos/${repo}/releases/assets/${a.id}`, {
          method: 'PATCH', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ name }),
        }))).json()) as typeof a;
      }
      return { id: String(a.id), name: a.name, size: a.size };
    },
    async get(file) {
      const r = await call(L, 'fetch the backup back', fetch(`${api}/repos/${repo}/releases/assets/${file.id}`, { headers: { ...headers, accept: 'application/octet-stream' } }));
      return new Uint8Array(await r.arrayBuffer());
    },
    async remove(file) {
      await call(L, 'delete an old backup', fetch(`${api}/repos/${repo}/releases/assets/${file.id}`, { method: 'DELETE', headers }));
    },
  };
}

// ----- Google Drive: a "Stockwell backups" folder that Stockwell made (drive.file access: it sees nothing else) -----

export function drivePlace(env: CloudEnv): Place | null {
  const id = env.GDRIVE_CLIENT_ID, secret = env.GDRIVE_CLIENT_SECRET, refresh = env.GDRIVE_REFRESH_TOKEN;
  if (!id || !secret || !refresh) return null;
  const tokenUrl = env.GOOGLE_TOKEN_URL ?? 'https://oauth2.googleapis.com/token';
  const api = (env.GDRIVE_API ?? 'https://www.googleapis.com').replace(/\/$/, '');
  const folderName = env.GDRIVE_FOLDER_NAME || 'Stockwell backups';
  const L = 'Google Drive';
  let access: string | null = null;
  let folder: string | null = null;
  const auth = async () => {
    if (access) return { authorization: `Bearer ${access}` };
    const r = await call(L, 'sign in', fetch(tokenUrl, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: id, client_secret: secret, refresh_token: refresh, grant_type: 'refresh_token' }).toString(),
    }));
    access = ((await r.json()) as { access_token: string }).access_token;
    return { authorization: `Bearer ${access}` };
  };
  const q = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const findFolder = async () => {
    if (folder) return folder;
    const h = await auth();
    const query = `name='${q(folderName)}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
    const got = (await (await call(L, 'find the backups folder', fetch(`${api}/drive/v3/files?q=${encodeURIComponent(query)}&fields=files(id,name)&spaces=drive`, { headers: h }))).json()) as { files: { id: string }[] };
    if (got.files?.length) return (folder = got.files[0].id);
    const made = (await (await call(L, 'make the backups folder', fetch(`${api}/drive/v3/files?fields=id`, {
      method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ name: folderName, mimeType: 'application/vnd.google-apps.folder' }),
    }))).json()) as { id: string };
    return (folder = made.id);
  };
  const list = async (prefix: string) => {
    const h = await auth();
    const f = await findFolder();
    const out: StoredFile[] = [];
    let pageToken = '';
    for (let i = 0; i < 20; i++) {
      const query = `'${q(f)}' in parents and trashed=false and name contains '${q(prefix)}'`;
      const got = (await (await call(L, 'list backups', fetch(`${api}/drive/v3/files?q=${encodeURIComponent(query)}&fields=nextPageToken,files(id,name,size)&pageSize=1000${pageToken ? `&pageToken=${pageToken}` : ''}`, { headers: h }))).json()) as { files: { id: string; name: string; size?: string }[]; nextPageToken?: string };
      for (const x of got.files ?? []) if (x.name.startsWith(prefix)) out.push({ id: x.id, name: x.name, size: x.size ? Number(x.size) : undefined });
      if (!got.nextPageToken) break;
      pageToken = encodeURIComponent(got.nextPageToken);
    }
    return out;
  };
  return {
    label: L,
    list,
    async put(name, bytes) {
      const h = await auth();
      const f = await findFolder();
      // The day's earlier copy is removed only after the new one is up (Drive allows two files of one name).
      const olds = (await list(name)).filter((x) => x.name === name);
      // A resumable upload (a session, then the bytes in one request): Drive's simple upload is documented for files
      // up to 5 MB only, and a busy firm's year of books is past that. One more request, whatever the size.
      const start = await call(L, 'upload the backup', fetch(`${api}/upload/drive/v3/files?uploadType=resumable&fields=id,name,size`, {
        method: 'POST',
        headers: { ...h, 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': 'application/octet-stream', 'x-upload-content-length': String(bytes.length) },
        body: JSON.stringify({ name, parents: [f] }),
      }));
      const session = start.headers.get('location');
      if (!session) throw new PlaceError(`${L}: could not start the upload (Google Drive gave no upload address).`);
      const r = await call(L, 'upload the backup', fetch(session, {
        method: 'PUT', headers: { ...h, 'content-type': 'application/octet-stream' }, body: bytes as BodyInit,
      }));
      const x = (await r.json()) as { id: string; name: string; size?: string };
      for (const old of olds) if (old.id !== x.id) await this.remove(old);
      return { id: x.id, name: x.name, size: x.size ? Number(x.size) : undefined };
    },
    async get(file) {
      const r = await call(L, 'fetch the backup back', fetch(`${api}/drive/v3/files/${encodeURIComponent(file.id)}?alt=media`, { headers: await auth() }));
      return new Uint8Array(await r.arrayBuffer());
    },
    async remove(file) {
      await call(L, 'delete an old backup', fetch(`${api}/drive/v3/files/${encodeURIComponent(file.id)}`, { method: 'DELETE', headers: await auth() }));
    },
  };
}

/** The places set up on this server, and the reasons any set-up one cannot be used. */
export function backupPlaces(env: CloudEnv): { places: Place[]; problems: string[] } {
  const places: Place[] = [];
  const problems: string[] = [];
  for (const make of [drivePlace, githubPlace]) {
    try { const p = make(env); if (p) places.push(p); } catch (e) { problems.push((e as Error).message); }
  }
  return { places, problems };
}

export interface PlaceResult { place: string; ok: boolean; file?: string; bytes?: number; removed?: number; error?: string; /** Where the copy is, for the restore drill. */ stored?: StoredFile }

/**
 * Sends one company's locked backup to every place, fetches each copy back and checks it is the same bytes,
 * then prunes old copies. One place failing does not stop the others.
 */
export async function sendEverywhere(places: Place[], companyId: string, today: string, bytes: Uint8Array): Promise<PlaceResult[]> {
  const name = fileName(companyId, today);
  const digest = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', b as BufferSource));
  const want = await digest(bytes);
  const out: PlaceResult[] = [];
  for (const p of places) {
    try {
      const f = await p.put(name, bytes);
      const back = await p.get(f);
      const got = await digest(back);
      if (back.length !== bytes.length || got.some((x, i) => x !== want[i])) throw new PlaceError(`${p.label}: the copy fetched back is not the same as the one sent.`);
      const old = toDelete(await p.list(filePrefix(companyId)), companyId, today);
      for (const o of old) await p.remove(o);
      out.push({ place: p.label, ok: true, file: name, bytes: bytes.length, removed: old.length, stored: f });
    } catch (e) {
      out.push({ place: p.label, ok: false, error: (e as Error).message.slice(0, 400) });
    }
  }
  return out;
}
