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
/** Logins fetched live from a copy (Refresh now), by copy id; otherwise the hourly report's are shown. */
const live = {};
/** A new password made for a login: shown once, under that firm. */
const madePw = {};

const ROLE = { owner: 'Owner', manager: 'Manager', operator: 'Billing operator' };
const RANK = { owner: 0, manager: 1, operator: 2 };
/** One row per person: the same name in several companies of a firm is one person with one login. */
function persons(p) {
  const by = new Map();
  for (const co of p.companies) for (const u of co.users) {
    const k = u.name.toLowerCase();
    const x = by.get(k) ?? { name: u.name, role: u.role, companies: [], active: false, open: 0, last_login_at: '', last_seen: '', two_step: true, has_email: false };
    x.companies.push(co.name);
    if (RANK[u.role] < RANK[x.role]) x.role = u.role;
    x.active ||= u.active;
    x.open += u.open || 0;
    if ((u.last_login_at || '') > x.last_login_at) x.last_login_at = u.last_login_at;
    if ((u.last_seen || '') > x.last_seen) x.last_seen = u.last_seen;
    x.two_step &&= !!u.two_step;
    x.has_email ||= !!u.has_email;
    by.set(k, x);
  }
  return [...by.values()].sort((a, b) => RANK[a.role] - RANK[b.role] || (b.last_login_at || '').localeCompare(a.last_login_at || ''));
}
const loggedInNow = (p) => (p ? persons(p).filter((x) => x.open > 0).length : 0);

function peopleBox(c, note) {
  const p = live[c.id]?.data ?? c.report?.people;
  const act = async (fn) => { note.textContent = ''; try { await fn(); } catch (e) { note.textContent = e.message; } };
  const refresh = async () => { live[c.id] = { data: await call(`/api/copies/${c.id}/people`), at: new Date().toISOString() }; render(last); };
  const userAct = (name, action, ask) => act(async () => {
    if (ask && !confirm(ask)) return;
    const r = await call(`/api/copies/${c.id}/user`, { name, action });
    if (r.password) madePw[c.id] = { name, password: r.password };
    await refresh();
  });
  const box = el('div', { class: 'people' });
  const head = el('div', { class: 'row' }, el('h3', { text: 'Logins' }),
    el('span', { class: 'muted small', text: live[c.id] ? `Live, ${when(live[c.id].at)}` : c.report_at ? `From the hourly report, ${when(c.report_at)}` : '' }),
    el('button', { class: 'btn', type: 'button', text: 'Refresh now', onclick: () => act(refresh) }));
  box.append(head);
  if (!p) { box.append(el('p', { class: 'muted', text: 'No logins reported yet. This copy may run an older version of Stockwell: update it, then press Refresh now.' })); return box; }
  if (!p.support.on) {
    box.append(el('p', { class: 'muted', text: `The firm's Owner has switched off support's access to logins${p.support.by ? ` (${p.support.by}, ${full(p.support.at)})` : ''}. Ask them to switch it on in Users and Passwords if they need help.` }));
  } else {
    if (madePw[c.id]) {
      box.append(el('div', { class: 'key' },
        el('b', { text: `New password for ${madePw[c.id].name}: ` }), el('span', { class: 'mono', text: madePw[c.id].password }),
        el('p', { class: 'small', text: 'Shown only once. Tell them by phone, not in a group chat. They can change it after logging in. Their open logins have ended.' }),
        el('button', { class: 'btn', type: 'button', text: 'Done', onclick: () => { delete madePw[c.id]; render(last); } })));
    }
    for (const h of p.help) {
      box.append(el('div', { class: 'help' }, el('b', { text: h.name }), ` asked for a new password ${when(h.at)}. `,
        el('button', { class: 'btn', type: 'button', text: 'Give a new password', onclick: () => userAct(h.name, 'password', `Give ${h.name} a new password? Their old one stops working.`) })));
    }
    const rows = persons(p);
    box.append(el('table', {},
      el('thead', {}, el('tr', {}, ...['Name', 'Role', 'Companies', 'Status', 'Last login', 'Now', 'Two-step', ''].map((h) => el('th', { text: h })))),
      el('tbody', {}, ...rows.map((u) => el('tr', {},
        el('td', {}, el('b', { text: u.name }), u.has_email ? el('div', { class: 'muted small', text: 'Can get a reset code by email' }) : null),
        el('td', { text: ROLE[u.role] ?? u.role }),
        el('td', { class: 'small', text: u.companies.join(', ') }),
        el('td', {}, el('span', { class: `tag ${u.active ? 'good' : 'bad'}`, text: u.active ? 'Active' : 'Switched off' })),
        el('td', { title: full(u.last_login_at), text: u.last_login_at ? when(u.last_login_at) : 'Never' }),
        el('td', {}, u.open ? el('span', { class: 'tag good', text: `Logged in${u.open > 1 ? ` (${u.open})` : ''}` }) : el('span', { class: 'muted', text: '—' })),
        el('td', { text: u.two_step ? 'On' : 'Off' }),
        el('td', {},
          el('button', { class: 'btn', type: 'button', text: 'New password', onclick: () => userAct(u.name, 'password', `Give ${u.name} a new password? Their old one stops working and they are logged out.`) }),
          u.open ? el('button', { class: 'btn', type: 'button', text: 'Log out everywhere', onclick: () => userAct(u.name, 'signout', `Log ${u.name} out on every computer and phone?`) }) : null,
          el('button', { class: `btn${u.active ? ' danger' : ''}`, type: 'button', text: u.active ? 'Switch off' : 'Switch on', onclick: () => userAct(u.name, u.active ? 'disable' : 'enable', u.active ? `Switch off ${u.name}'s login? They are logged out and cannot log in until it is switched on again.` : null) }),
        ),
      ))),
    ));
    const recent = p.companies.flatMap((co) => (co.recent ?? []).map((r) => ({ ...r, company: co.name }))).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 15);
    if (recent.length) {
      box.append(el('h3', { text: 'Latest logins' }), el('table', {}, el('tbody', {}, ...recent.map((r) => el('tr', {},
        el('td', { class: 'small muted', text: full(r.at) }), el('td', { text: r.name || '(unknown name)' }), el('td', { class: 'small', text: r.company }),
        el('td', { class: r.ok ? 'good' : 'bad', text: r.ok ? 'Logged in' : 'Wrong password or code' }),
      )))));
    }
  }
  const paused = p.status === 'paused';
  box.append(el('div', { class: 'row' },
    el('span', {}, 'Account: ', el('span', { class: `tag ${paused ? 'bad' : 'good'}`, text: paused ? 'Paused' : 'Active' })),
    el('button', { class: `btn${paused ? '' : ' danger'}`, type: 'button', text: paused ? 'Switch the account back on' : 'Pause the account', onclick: () => act(async () => {
      if (!confirm(paused ? `Switch ${c.name}'s Stockwell back on?` : `Pause ${c.name}'s Stockwell? Nobody can open the books until you switch it back on. Nothing is deleted.`)) return;
      await call(`/api/copies/${c.id}/firm`, { status: paused ? 'active' : 'paused' });
      await refresh();
    }) })));
  return box;
}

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
  const now = copies.reduce((a, c) => a + (c.report?.people?.support?.on ? loggedInNow(live[c.id]?.data ?? c.report.people) : 0), 0);
  for (const [label, value, cls] of [['Copies', copies.length, ''], ['All well', n('good'), 'good'], ['Need a look', n('warn'), 'warn'], ['Problems', n('bad'), 'bad'], ['Companies', companies, ''], ['Logged in now', now, '']]) {
    box.append(el('div', { class: 'card' }, el('div', { class: `big ${cls}`, text: String(value) }), el('div', { class: 'muted', text: label })));
  }
}

function detail(c) {
  const r = c.report;
  const kids = [];
  if (c.problems.length) kids.push(el('ul', { class: 'p' }, ...c.problems.map((p) => el('li', { class: p.level, text: p.text }))));
  else kids.push(el('p', { class: 'good', text: 'Nothing needs doing.' }));
  kids.push(el('p', {}, 'Address: ', el('a', { href: c.url, target: '_blank', rel: 'noopener noreferrer', text: c.url }), ` · Company code: `, el('b', { text: c.id })));
  if (c.registered) kids.push(el('p', { class: 'small', text: `Registered ${full(c.registered.at)} by ${c.registered.owner}, ${c.registered.phone}${c.registered.email ? `, ${c.registered.email}` : ''}${c.registered.city ? `, ${c.registered.city}` : ''}.` }));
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
  kids.push(peopleBox(c, note));
  return el('tr', { class: 'detail' }, el('td', { colspan: '9' }, ...kids));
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
      el('td', { class: 'n', text: r?.people?.support?.on ? String(loggedInNow(live[c.id]?.data ?? r.people)) : '—' }),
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
