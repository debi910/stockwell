// Stockwell Console's page. Everything a copy reports is written as text (textContent), never as HTML.
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v);
  }
  for (const k of kids) if (k !== null && k !== undefined) e.append(k);
  return e;
};
const call = async (path, body, method) => {
  const r = await fetch(path, { method: method ?? (body === undefined ? 'GET' : 'POST'), headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && j.code === 'login') { show(false); throw new Error(''); }
  if (!r.ok) throw new Error(j.error || `The console answered ${r.status}.`);
  return j;
};
const when = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  const mins = Math.round((Date.now() - d) / 60000);
  const rel = mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : mins < 48 * 60 ? `${Math.round(mins / 60)} h ago` : `${Math.round(mins / 1440)} days ago`;
  return rel;
};
const full = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '');
const LABEL = { good: 'All well', warn: 'Needs a look', bad: 'Problem' };

let open = null;
let last = null;

function show(logged) {
  $('login').hidden = logged;
  $('app').hidden = !logged;
  if (!logged) setTimeout(() => $('pw').focus(), 0);
}

function summary(copies) {
  const box = $('summary');
  box.replaceChildren();
  const n = (s) => copies.filter((c) => c.status === s).length;
  const companies = copies.reduce((a, c) => a + (c.report && !c.report.moved_to ? c.report.companies.length : 0), 0);
  for (const [label, value, cls] of [['Copies', copies.length, ''], ['All well', n('good'), 'good'], ['Need a look', n('warn'), 'warn'], ['Problems', n('bad'), 'bad'], ['Companies', companies, '']]) {
    box.append(el('div', { class: 'card' }, el('div', { class: `big ${cls}`, text: String(value) }), el('div', { class: 'muted', text: label })));
  }
}

function detail(c) {
  const r = c.report;
  const kids = [];
  if (c.problems.length) kids.push(el('ul', { class: 'p' }, ...c.problems.map((p) => el('li', { class: p.level, text: p.text }))));
  else kids.push(el('p', { class: 'good', text: 'Nothing needs doing.' }));
  kids.push(el('p', {}, 'Address: ', el('a', { href: c.url, target: '_blank', rel: 'noopener noreferrer', text: c.url })));
  kids.push(el('p', { class: 'muted small', text: `Last check: ${c.ping.at ? `${full(c.ping.at)}, ${c.ping.ok ? `answered in ${c.ping.ms} ms` : c.ping.error}` : 'not yet'}. Last report: ${c.report_at ? full(c.report_at) : 'none yet'}.${r?.deploy?.id ? ` Deploy ${r.deploy.id.slice(0, 8)}${r.deploy.at ? ` (${full(r.deploy.at)})` : ''}.` : ''}` }));
  if (r) {
    kids.push(el('table', {},
      el('thead', {}, el('tr', {}, ...['Company', 'Customer', 'Storage', 'Requests today', 'Last 30 days', 'Logins', 'Last backup', 'Last good backup'].map((h) => el('th', { text: h })))),
      el('tbody', {}, ...r.companies.map((co) => el('tr', {},
        el('td', { text: co.id }), el('td', { text: co.customer }), el('td', { class: 'n', text: `${(co.bytes / 1024 / 1024).toFixed(1)} MB` }),
        el('td', { class: 'n', text: co.requests_today.toLocaleString('en-IN') }), el('td', { class: 'n', text: co.requests_30d.toLocaleString('en-IN') }),
        el('td', { class: 'n', text: String(co.logins) }),
        el('td', { class: co.last_backup ? (co.last_backup.ok ? 'good' : 'bad') : 'muted', text: co.last_backup ? `${co.last_backup.ok ? 'OK' : 'Failed'} ${when(co.last_backup.at)} (${co.last_backup.places.map((p) => `${p.place} ${p.ok ? '✓' : '✗'}`).join(', ')})` : 'none yet' }),
        el('td', { text: co.last_good_backup ? full(co.last_good_backup) : '—' }),
      )))));
    kids.push(el('p', { class: 'muted small', text: `Backups go to: ${r.backup_places.join(', ') || 'nowhere yet'}. Plans: ${r.customers.map((cu) => `${cu.id} ${cu.plan}${cu.status !== 'active' ? ` (${cu.status})` : ''}${cu.valid_until ? ` until ${cu.valid_until}` : ''}`).join('; ')}.` }));
  }
  const note = el('div', { class: 'err', role: 'alert' });
  const act = async (fn) => { note.textContent = ''; try { await fn(); } catch (e) { note.textContent = e.message; } };
  kids.push(el('div', { class: 'row' },
    el('button', { class: 'btn', type: 'button', text: 'Check now', onclick: () => act(async () => { await call(`/api/copies/${c.id}/check`, {}); await load(); }) }),
    el('button', { class: 'btn', type: 'button', text: 'Make a new report key', onclick: () => act(async () => {
      if (!confirm(`Make a new report key for ${c.name}? The old one stops working until the new one is set on its Cloudflare.`)) return;
      keyShown(c.name, await call(`/api/copies/${c.id}/key`, {}));
    }) }),
    el('button', { class: 'btn danger', type: 'button', text: 'Remove from the list', onclick: () => act(async () => {
      if (!confirm(`Remove ${c.name} from the console? Its Stockwell keeps running; it is only no longer watched here.`)) return;
      await call(`/api/copies/${c.id}`, undefined, 'DELETE'); open = null; await load();
    }) }),
  ), note);
  return el('tr', { class: 'detail' }, el('td', { colspan: '8' }, ...kids));
}

function render(d) {
  last = d;
  summary(d.copies);
  const body = $('copies');
  body.replaceChildren();
  $('none').hidden = d.copies.length > 0;
  for (const c of d.copies) {
    const r = c.report && !c.report.moved_to ? c.report : null;
    const backups = r ? r.companies.map((co) => co.last_backup).filter(Boolean) : [];
    const oldest = backups.length ? backups.reduce((a, b) => (a.at < b.at ? a : b)) : null;
    const tr = el('tr', { class: `copy${open === c.id ? ' open' : ''}`, tabindex: '0', onclick: () => { open = open === c.id ? null : c.id; render(last); } },
      el('td', {}, el('b', { text: c.name }), el('div', { class: 'muted small', text: c.url.replace(/^https:\/\//, '') })),
      el('td', { class: c.status }, el('span', { class: 'dot' }), LABEL[c.status], c.problems[0] ? el('div', { class: `small ${c.problems[0].level}`, text: c.problems[0].text }) : null),
      el('td', { text: c.version || '—' }),
      el('td', { class: 'n', text: r ? String(r.companies.length) : '—' }),
      el('td', { class: 'n', text: r ? String(r.companies.reduce((a, x) => a + x.logins, 0)) : '—' }),
      el('td', { class: 'n', text: r ? r.companies.reduce((a, x) => a + x.requests_today, 0).toLocaleString('en-IN') : '—' }),
      el('td', { class: oldest ? (backups.every((b) => b.ok) ? 'good' : 'bad') : 'muted', text: oldest ? `${backups.every((b) => b.ok) ? 'OK' : 'Failed'}, ${when(oldest.at)}` : '—' }),
      el('td', { text: when(c.report_at) }),
    );
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') tr.click(); });
    body.append(tr);
    if (open === c.id) body.append(detail(c));
  }
  const ev = $('events');
  ev.replaceChildren(...(d.events.length ? d.events.map((e) => el('tr', {},
    el('td', { class: 'small muted', text: full(e.at) }), el('td', { text: d.copies.find((c) => c.id === e.copy)?.name ?? e.copy }),
    el('td', { class: e.level }, el('span', { class: `dot ${e.level === 'info' ? '' : e.level}` }), e.text),
  )) : [el('tr', {}, el('td', { class: 'muted', text: 'Nothing yet.' }))]));
  $('updated').textContent = `Updated ${new Date().toLocaleTimeString('en-IN', { timeStyle: 'short' })}`;
}

function keyShown(name, made) {
  const box = $('keyBox');
  box.hidden = false;
  box.replaceChildren(
    el('b', { text: `Report key for ${name}. It is shown only once.` }),
    el('p', { text: 'Set these two on that copy\'s Cloudflare (Workers → stockwell → Settings → Variables and Secrets, as secrets), and its hourly report starts:' }),
    el('p', {}, 'CONSOLE_URL = ', el('span', { class: 'mono', text: made.console_url })),
    el('p', {}, 'CONSOLE_KEY = ', el('span', { class: 'mono', text: made.key })),
  );
}

async function load() {
  try { render(await call('/api/copies')); show(true); } catch (e) { if (e.message) $('updated').textContent = e.message; }
}

document.addEventListener('DOMContentLoaded', () => {
  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('loginErr').textContent = '';
    try { await call('/api/login', { password: $('pw').value }); $('pw').value = ''; await load(); } catch (err) { $('loginErr').textContent = err.message; }
  });
  $('logout').addEventListener('click', async () => { await call('/api/logout', {}).catch(() => {}); show(false); });
  $('refresh').addEventListener('click', load);
  $('addForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('addErr').textContent = '';
    try {
      const name = $('addName').value;
      const made = await call('/api/copies', { name, url: $('addUrl').value });
      $('addName').value = ''; $('addUrl').value = '';
      keyShown(name.trim(), made);
      await load();
    } catch (err) { $('addErr').textContent = err.message; }
  });
  fetch('/api/copies').then(async (r) => { if (r.ok) { render(await r.json()); show(true); } else show(false); }).catch(() => show(false));
  setInterval(() => { if (!$('app').hidden) load(); }, 60_000);
});
