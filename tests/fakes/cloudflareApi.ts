// A stand-in for Cloudflare's API, answering as the real one did in tests/live/install-trial.ts. Keeps every request,
// so a test can check what would reach Cloudflare.
import http from 'node:http';

export const TOKEN = 'cf_test_token_0123456789abcdefghijklmnopqrstuv';
export const ACC = '0123456789abcdef0123456789abcdef';
export interface Seen { method: string; url: string; auth: string; body: Buffer; type: string }

export function standInCloudflare() {
  const seen: Seen[] = [];
  let subdomain = '';
  let script = false;
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const url = (req.url ?? '').replace(/^\/client\/v4/, '');
    seen.push({ method: req.method!, url, auth: String(req.headers.authorization ?? ''), body, type: String(req.headers['content-type'] ?? '') });
    const send = (status: number, result: unknown, errors: unknown[] = []) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: status < 400, errors, messages: [], result }));
    };
    const auth = String(req.headers.authorization ?? '');
    if (url.includes('/workers/assets/upload')) {
      // Uploads use the session's pass, not the firm's code; the last one answers the pass for the program.
      if (auth !== 'Bearer session-jwt') return send(401, null, [{ code: 10000, message: 'Authentication error' }]);
      return send(201, { jwt: 'completion-jwt' });
    }
    if (auth !== `Bearer ${TOKEN}`) return send(400, null, [{ code: 6003, message: 'Invalid request headers' }, { code: 6111, message: 'Invalid format for Authorization header' }]);
    if (url === '/accounts') return send(200, [{ id: ACC, name: "Mahapatra Traders's Account" }]);
    if (url === `/accounts/${ACC}/workers/subdomain` && req.method === 'GET') return subdomain ? send(200, { subdomain }) : send(404, null, [{ code: 10007, message: 'workers.api.error.subdomain_not_found' }]);
    if (url === `/accounts/${ACC}/workers/subdomain` && req.method === 'PUT') {
      const want = JSON.parse(body.toString()).subdomain;
      if (want === 'taken-name') return send(409, null, [{ code: 10032, message: 'Subdomain is already taken' }]);
      subdomain = want;
      return send(200, { subdomain });
    }
    if (url === `/accounts/${ACC}/workers/scripts/stockwell/settings`) return script ? send(200, { bindings: [] }) : send(404, null, [{ code: 10007, message: 'workers.api.error.script_not_found' }]);
    if (url === `/accounts/${ACC}/workers/scripts/stockwell/assets-upload-session`) {
      const files = Object.values(JSON.parse(body.toString()).manifest) as { hash: string }[];
      const hashes = files.map((f) => f.hash);
      return send(200, { jwt: 'session-jwt', buckets: [hashes.slice(0, 20), hashes.slice(20, 40), hashes.slice(40)].filter((x) => x.length) });
    }
    if (url === `/accounts/${ACC}/workers/scripts/stockwell` && req.method === 'PUT') { script = true; return send(200, { id: 'stockwell' }); }
    if (url === `/accounts/${ACC}/workers/scripts/stockwell/subdomain`) return send(200, { enabled: true, previews_enabled: false });
    if (url === `/accounts/${ACC}/workers/scripts/stockwell/secrets` && req.method === 'PUT') return script ? send(200, { name: JSON.parse(body.toString()).name, type: 'secret_text' }) : send(404, null, [{ code: 10007, message: 'workers.api.error.script_not_found' }]);
    if (url === `/accounts/${ACC}/workers/scripts/stockwell/schedules`) return send(200, { schedules: JSON.parse(body.toString()) });
    return send(404, null, [{ code: 7003, message: 'No route for that URI' }]);
  });
  return { server, seen };
}

