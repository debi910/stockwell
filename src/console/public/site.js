// Stockwell's front page: "Log in to your company" finds the firm's own Stockwell by its company code and opens its
// login page there. Firms used on this computer are remembered (in this browser only) for one-click login.
const $ = (id) => document.getElementById(id);
const KEY = 'stockwell-firms';
const known = () => { try { const v = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const save = (list) => { try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, 8))); } catch { /* private window */ } };
// Only a Stockwell address over https (or this computer, for testing) is ever opened.
const safe = (u) => { try { const x = new URL(u); return x.protocol === 'https:' || /^(localhost|127\.0\.0\.1)$/.test(x.hostname) ? x.origin : ''; } catch { return ''; } };

function showKnown() {
  const list = known().filter((f) => safe(f.url));
  $('known').hidden = !list.length;
  const ul = $('knownList');
  ul.replaceChildren();
  for (const f of list) {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.href = safe(f.url) + '/';
    a.textContent = f.name;
    const sub = document.createElement('span');
    sub.textContent = `Company code: ${f.code}`;
    a.append(sub);
    const x = document.createElement('button');
    x.type = 'button';
    x.textContent = '✕';
    x.title = `Forget ${f.name} on this computer`;
    x.setAttribute('aria-label', `Forget ${f.name} on this computer`);
    x.addEventListener('click', () => { save(known().filter((k) => safe(k.url) !== safe(f.url))); showKnown(); });
    li.append(a, x);
    ul.append(li);
  }
}

document.addEventListener('DOMContentLoaded', () => {
  showKnown();
  $('findForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('findErr').textContent = '';
    const code = $('code').value.trim();
    if (!code) { $('findErr').textContent = 'Type your company code.'; $('code').focus(); return; }
    const btn = e.submitter || $('findForm').querySelector('button');
    btn.disabled = true;
    try {
      const r = await fetch('/api/find', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
      const d = await r.json().catch(() => ({}));
      const url = safe(d.url || '');
      if (!r.ok || !url) throw new Error(d.error || 'Something went wrong. Try again.');
      if ($('remember').checked) save([{ code: d.code, name: d.name, url }, ...known().filter((k) => safe(k.url) !== url)]);
      location.href = url + '/';
    } catch (err) {
      $('findErr').textContent = err.message;
      btn.disabled = false;
    }
  });
});
