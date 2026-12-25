// Stand-ins for GitHub's release API and Google Drive, on this computer, for testing Stockwell Cloud's backups
// without real accounts. They follow the real APIs' shapes (only the parts Stockwell uses) and can be told to fail.
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeFile { id: string; name: string; bytes: Buffer; parent?: string; folder?: boolean }

export interface FakeServices {
  base: string;
  /** The --var settings that point Stockwell Cloud here. */
  vars: Record<string, string>;
  github: { releases: { id: number; name: string; draft: boolean }[]; assets: Map<string, FakeFile & { release: number }> };
  drive: { files: Map<string, FakeFile>; sessions: Map<string, { name: string; parent?: string; length: number }>; tokensIssued: number; revoked: number; lastAuth?: Record<string, string> };
  /** Every request seen, as "METHOD path". */
  log: string[];
  /** A stand-in for Cloudflare's AI (AI_TEST_URL = `${base}/ai`): answers with the first matching reply. */
  ai: { calls: { model: string; question: string; system: string }[]; replies: [RegExp, string][]; paidOnly: Set<string>; usedUp: boolean };
  /** Make the next matching requests fail: e.g. fail('drive-token', 401), fail('github-upload', 500), fail('drive-corrupt'). */
  fail(what: 'drive-token' | 'drive-upload' | 'github-upload' | 'github-corrupt' | 'drive-corrupt', status?: number, times?: number): void;
  close(): Promise<void>;
}

const GH_TOKEN = 'ghp_fake_token_for_tests';
const G_CLIENT = 'fake-client.apps.googleusercontent.com';
const G_SECRET = 'fake-secret';
const G_REFRESH = 'fake-refresh-token';
const G_ACCESS = 'ya29.fake-access';

const readBody = (req: http.IncomingMessage) => new Promise<Buffer>((resolve) => { const parts: Buffer[] = []; req.on('data', (d) => parts.push(d)); req.on('end', () => resolve(Buffer.concat(parts))); });

export async function startFakeServices(): Promise<FakeServices> {
  let nextId = 1000;
  const github: FakeServices['github'] = { releases: [], assets: new Map() };
  const drive: FakeServices['drive'] = { files: new Map(), sessions: new Map(), tokensIssued: 0, revoked: 0 };
  const log: string[] = [];
  const ai: FakeServices['ai'] = { calls: [], replies: [], paidOnly: new Set(), usedUp: false };
  const faults = new Map<string, { status: number; times: number }>();
  const fault = (what: string) => {
    const f = faults.get(what);
    if (!f) return null;
    if (--f.times <= 0) faults.delete(what);
    return f.status;
  };
  const send = (res: http.ServerResponse, status: number, body?: unknown) => {
    if (body instanceof Buffer) { res.writeHead(status, { 'content-type': 'application/octet-stream' }); res.end(body); return; }
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(body === undefined ? '' : JSON.stringify(body));
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://x');
    const p = url.pathname;
    log.push(`${req.method} ${p}`);
    const body = await readBody(req);
    try {
      // ----- GitHub -----
      if (p.startsWith('/gh/') || p.startsWith('/ghup/')) {
        if (req.headers.authorization !== `Bearer ${GH_TOKEN}`) return send(res, 401, { message: 'Bad credentials' });
        let m: RegExpExecArray | null;
        if ((m = /^\/gh\/repos\/samal\/books-backup\/releases$/.exec(p))) {
          if (req.method === 'GET') return send(res, 200, github.releases.slice(0, 100));
          const b = JSON.parse(body.toString());
          const r = { id: nextId++, name: b.name, draft: !!b.draft };
          github.releases.push(r);
          return send(res, 201, r);
        }
        if ((m = /^\/gh\/repos\/samal\/books-backup\/releases\/(\d+)\/assets$/.exec(p)) && req.method === 'GET') {
          const all = [...github.assets.values()].filter((a) => a.release === Number(m![1])).map((a) => ({ id: Number(a.id), name: a.name, size: a.bytes.length }));
          const page = Number(url.searchParams.get('page') ?? 1), per = Number(url.searchParams.get('per_page') ?? 30);
          return send(res, 200, all.slice((page - 1) * per, page * per));
        }
        if ((m = /^\/ghup\/repos\/samal\/books-backup\/releases\/(\d+)\/assets$/.exec(p)) && req.method === 'POST') {
          const st = fault('github-upload');
          if (st) return send(res, st, { message: 'Server Error' });
          const name = url.searchParams.get('name')!;
          if ([...github.assets.values()].some((a) => a.release === Number(m![1]) && a.name === name)) return send(res, 422, { message: 'Validation Failed', errors: [{ code: 'already_exists' }] });
          if (req.headers['content-type'] !== 'application/octet-stream') return send(res, 400, { message: 'content-type' });
          const id = String(nextId++);
          github.assets.set(id, { id, name, bytes: body, release: Number(m[1]) });
          return send(res, 201, { id: Number(id), name, size: body.length });
        }
        if ((m = /^\/gh\/repos\/samal\/books-backup\/releases\/assets\/(\d+)$/.exec(p))) {
          const a = github.assets.get(m[1]);
          if (!a) return send(res, 404, { message: 'Not Found' });
          if (req.method === 'DELETE') { github.assets.delete(m[1]); return send(res, 204); }
          if (req.method === 'PATCH') {
            const name = String(JSON.parse(body.toString()).name);
            if ([...github.assets.values()].some((x) => x.release === a.release && x.name === name && x.id !== a.id)) return send(res, 422, { message: 'Validation Failed' });
            a.name = name;
            return send(res, 200, { id: Number(a.id), name: a.name, size: a.bytes.length });
          }
          if (req.headers.accept !== 'application/octet-stream') return send(res, 200, { id: Number(a.id), name: a.name });
          const bytes = Buffer.from(a.bytes);
          if (fault('github-corrupt')) bytes[bytes.length - 1] ^= 1;
          return send(res, 200, bytes);
        }
        return send(res, 404, { message: 'Not Found' });
      }
      // ----- Cloudflare's AI -----
      if (p === '/ai' && req.method === 'POST') {
        const b = JSON.parse(body.toString()) as { model: string; messages: { role: string; content: string }[] };
        const question = b.messages[b.messages.length - 1].content;
        ai.calls.push({ model: b.model, question, system: b.messages[0].content });
        if (ai.usedUp) return send(res, 429, { error: '4006: you have used up your daily free allocation of 10,000 neurons' });
        if (ai.paidOnly.has(b.model)) return send(res, 400, { error: '5018: This model is only available on the Workers Paid plan' });
        const hit = ai.replies.find(([re]) => re.test(question));
        return send(res, 200, { response: hit ? hit[1] : '{"do":"unknown","answer":"I am not sure."}' });
      }
      // ----- Google -----
      // Google's sign-in page, as if the person signed in and pressed Allow: straight back with a code.
      if (p === '/google/auth' && req.method === 'GET') {
        const q = new URL(req.url ?? '', base).searchParams;
        if (q.get('client_id') !== G_CLIENT || !q.get('scope')?.includes('auth/drive.file') || q.get('access_type') !== 'offline') return send(res, 400, { error: 'invalid_request' });
        drive.lastAuth = Object.fromEntries(q);
        const back = new URL(q.get('redirect_uri') ?? '');
        back.searchParams.set(q.get('deny') ? 'error' : 'code', q.get('deny') ? 'access_denied' : 'fake-code');
        back.searchParams.set('state', q.get('state') ?? '');
        res.writeHead(302, { location: back.toString() }); return res.end();
      }
      if (p === '/google/revoke' && req.method === 'POST') { drive.revoked++; return send(res, 200, {}); }
      if (p === '/google/token' && req.method === 'POST') {
        const st = fault('drive-token');
        if (st) return send(res, st, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
        const f = new URLSearchParams(body.toString());
        if (f.get('grant_type') === 'authorization_code') {
          if (f.get('code') !== 'fake-code' || f.get('client_id') !== G_CLIENT || f.get('client_secret') !== G_SECRET || !f.get('redirect_uri')?.endsWith('/api/drive/callback')) return send(res, 400, { error: 'invalid_grant' });
          const idToken = ['e30', Buffer.from(JSON.stringify({ email: 'samal.distributors@gmail.com' })).toString('base64url'), 'sig'].join('.');
          return send(res, 200, { access_token: G_ACCESS, refresh_token: G_REFRESH, id_token: idToken, scope: 'https://www.googleapis.com/auth/drive.file openid https://www.googleapis.com/auth/userinfo.email', token_type: 'Bearer' });
        }
        if (f.get('client_id') !== G_CLIENT || f.get('client_secret') !== G_SECRET || f.get('refresh_token') !== G_REFRESH || f.get('grant_type') !== 'refresh_token') return send(res, 400, { error: 'invalid_grant' });
        drive.tokensIssued++;
        return send(res, 200, { access_token: G_ACCESS, expires_in: 3599, token_type: 'Bearer' });
      }
      if (p.startsWith('/google/')) {
        if (req.headers.authorization !== `Bearer ${G_ACCESS}`) return send(res, 401, { error: { code: 401, message: 'Invalid Credentials' } });
        let m: RegExpExecArray | null;
        if (p === '/google/drive/v3/files' && req.method === 'GET') {
          const q = url.searchParams.get('q') ?? '';
          let list = [...drive.files.values()];
          const name = /name='((?:[^'\\]|\\.)*)'/.exec(q);
          if (name) list = list.filter((f) => f.name === name[1].replace(/\\(.)/g, '$1'));
          if (q.includes("mimeType='application/vnd.google-apps.folder'")) list = list.filter((f) => f.folder);
          const parent = /'((?:[^'\\]|\\.)*)' in parents/.exec(q);
          if (parent) list = list.filter((f) => f.parent === parent[1]);
          const contains = /name contains '((?:[^'\\]|\\.)*)'/.exec(q);
          if (contains) list = list.filter((f) => f.name.includes(contains[1].replace(/\\(.)/g, '$1')));
          return send(res, 200, { files: list.map((f) => ({ id: f.id, name: f.name, size: String(f.bytes.length) })) });
        }
        if (p === '/google/drive/v3/files' && req.method === 'POST') {
          const b = JSON.parse(body.toString());
          const id = `folder${nextId++}`;
          drive.files.set(id, { id, name: b.name, bytes: Buffer.alloc(0), folder: b.mimeType === 'application/vnd.google-apps.folder' });
          return send(res, 200, { id });
        }
        if (p === '/google/upload/drive/v3/files' && req.method === 'POST' && url.searchParams.get('uploadType') === 'multipart') {
          const st = fault('drive-upload');
          if (st) return send(res, st, { error: { code: st, message: 'Backend Error' } });
          const boundary = /boundary=(\S+)/.exec(String(req.headers['content-type']))?.[1];
          if (!boundary) return send(res, 400, { error: 'no boundary' });
          const text = body.toString('latin1');
          const parts = text.split(`--${boundary}`).slice(1, -1);
          const meta = JSON.parse(parts[0].split('\r\n\r\n')[1].trim());
          const raw = parts[1].slice(parts[1].indexOf('\r\n\r\n') + 4, -2);
          const id = `file${nextId++}`;
          drive.files.set(id, { id, name: meta.name, parent: meta.parents?.[0], bytes: Buffer.from(raw, 'latin1') });
          return send(res, 200, { id, name: meta.name, size: String(raw.length) });
        }
        // A resumable upload, as Drive does it: a session first (metadata), then the bytes in one PUT to its address.
        if (p === '/google/upload/drive/v3/files' && req.method === 'POST' && url.searchParams.get('uploadType') === 'resumable') {
          const st = fault('drive-upload');
          if (st) return send(res, st, { error: { code: st, message: 'Backend Error' } });
          const meta = JSON.parse(body.toString());
          const length = Number(req.headers['x-upload-content-length']);
          if (!meta?.name || !Number.isFinite(length)) return send(res, 400, { error: { code: 400, message: 'Bad session' } });
          const sid = `up${nextId++}`;
          drive.sessions.set(sid, { name: meta.name, parent: meta.parents?.[0], length });
          res.writeHead(200, { location: `${base}/google/upload/drive/v3/files?uploadType=resumable&upload_id=${sid}`, 'content-length': '0' }); return res.end();
        }
        if (p === '/google/upload/drive/v3/files' && req.method === 'PUT' && url.searchParams.get('upload_id')) {
          const up = drive.sessions.get(url.searchParams.get('upload_id')!);
          if (!up) return send(res, 404, { error: { code: 404, message: 'Upload session not found' } });
          if (body.length !== up.length) return send(res, 400, { error: { code: 400, message: 'Wrong length' } });
          drive.sessions.delete(url.searchParams.get('upload_id')!);
          const id = `file${nextId++}`;
          drive.files.set(id, { id, name: up.name, parent: up.parent, bytes: Buffer.from(body) });
          return send(res, 200, { id, name: up.name, size: String(body.length) });
        }
        if ((m = /^\/google\/drive\/v3\/files\/([\w-]+)$/.exec(p))) {
          const f = drive.files.get(m[1]);
          if (!f) return send(res, 404, { error: { code: 404, message: 'File not found' } });
          if (req.method === 'DELETE') { drive.files.delete(m[1]); return send(res, 204); }
          if (url.searchParams.get('alt') === 'media') {
            const bytes = Buffer.from(f.bytes);
            if (fault('drive-corrupt')) bytes[10] ^= 1;
            return send(res, 200, bytes);
          }
          return send(res, 200, { id: f.id, name: f.name });
        }
        return send(res, 404, { error: { code: 404 } });
      }
      return send(res, 404, {});
    } catch (e) {
      return send(res, 500, { message: String(e) });
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base, github, drive, log, ai,
    vars: {
      GITHUB_BACKUP_TOKEN: GH_TOKEN, GITHUB_BACKUP_REPO: 'samal/books-backup', GITHUB_API: `${base}/gh`, GITHUB_UPLOADS: `${base}/ghup`,
      GDRIVE_CLIENT_ID: G_CLIENT, GDRIVE_CLIENT_SECRET: G_SECRET, GDRIVE_REFRESH_TOKEN: G_REFRESH, GOOGLE_TOKEN_URL: `${base}/google/token`, GDRIVE_API: `${base}/google`, GOOGLE_AUTH_URL: `${base}/google/auth`, GOOGLE_REVOKE_URL: `${base}/google/revoke`,
    },
    fail(what, status = 500, times = 1) { faults.set(what, { status, times }); },
    close: () => new Promise((r) => server.close(() => r())),
  };
}
