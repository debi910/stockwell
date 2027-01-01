// The website's public address. The console Worker keeps answering on its old workers.dev address (firms' copies
// may still send their hourly reports there), but a person who opens a page there is sent to PUBLIC_URL, so the
// address in the browser is always the professional one. APIs are never redirected: a copy's report must not
// bounce, and a form's POST would lose its body.

/** Where a page request on an old address should go, or null to serve it here. */
export function publicAddress(req: Request, publicUrl: string | undefined): string | null {
  if (!publicUrl || (req.method !== 'GET' && req.method !== 'HEAD')) return null;
  let pub: URL;
  try { pub = new URL(publicUrl); } catch { return null; }
  if (pub.protocol !== 'https:') return null;
  const url = new URL(req.url);
  // Only the Worker's own workers.dev name moves; local test servers and the public address itself stay put.
  if (url.host === pub.host || !url.hostname.endsWith('.workers.dev')) return null;
  if (url.pathname.startsWith('/api/')) return null;
  return pub.origin + url.pathname + url.search;
}
