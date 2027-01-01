// Register your business: the setup wizard's steps (src/cloud/install.ts), run by the console (src/console/worker.ts),
// which also joins the new copy to Stockwell support's console. The Cloudflare code stays in this page only.
const $ = (id) => document.getElementById(id);
const err = (m) => { $('err').textContent = m || ''; };
let account = '', subdomain = '';
const business = () => ({ firm: $('firm').value.trim(), owner: $('owner').value.trim(), phone: $('phone').value.trim(), email: $('email').value.trim(), city: $('city').value.trim() });
const post = async (step, body) => {
  const r = await fetch('/api/register/' + step, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...business(), ...body }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || ('Something went wrong (' + r.status + '). Try again.'));
  return d;
};
const token = () => $('token').value.trim();

function checkBusiness() {
  const b = business();
  if (!b.firm) return ['firm', 'Type your business\'s name.'];
  if (!b.owner) return ['owner', 'Type the Owner\'s name.'];
  if (!/^\+?\d{10,13}$/.test(b.phone.replace(/[\s-]/g, ''))) return ['phone', 'Type a mobile number (10 digits).'];
  if (b.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email)) return ['email', 'That email address does not look right.'];
  return null;
}

async function check() {
  err('');
  const bad = checkBusiness();
  if (bad) { $(bad[0]).focus(); return err(bad[1]); }
  $('s1').classList.add('done');
  if (!token()) { $('token').focus(); return err('Paste the install code from Cloudflare first.'); }
  $('check').disabled = true; $('check').textContent = 'Checking…';
  try {
    const d = await post('check', { token: token(), account: $('accrow').hidden ? undefined : $('account').value });
    if (d.choose) {
      $('account').replaceChildren(...d.accounts.map((a) => { const o = document.createElement('option'); o.value = a.id; o.textContent = a.name; return o; }));
      $('accrow').hidden = false;
      return err('This code can see more than one Cloudflare account. Choose one and press Check again.');
    }
    account = d.account.id; subdomain = d.subdomain;
    $('s3').classList.add('done');
    if (d.installed) { $('s4').classList.add('done'); return showDone(d.url, '', '', false, d.canRekey); }
    $('s4').classList.remove('off');
    $('namerow').hidden = !!subdomain;
    if (!subdomain) $('name').value = d.suggested;
    willBe();
    (subdomain ? $('install') : $('name')).focus();
  } catch (e) { err(e.message); } finally { $('check').disabled = false; $('check').textContent = 'Check the code'; }
}

function willBe() {
  const p = $('willbe');
  p.replaceChildren();
  if (!subdomain) return;
  const a = document.createElement('span');
  a.className = 'addr';
  a.textContent = 'https://stockwell.' + subdomain + '.workers.dev';
  p.append('Stockwell will be at ', a);
}

const stage = (pct, text) => { $('barfill').style.width = pct + '%'; $('stage').textContent = text; };

async function install() {
  err('');
  const bad = checkBusiness();
  if (bad) { $(bad[0]).focus(); return err(bad[1]); }
  $('install').disabled = true; $('progress').hidden = false;
  try {
    stage(5, 'Getting your Cloudflare account ready…');
    const s = await post('start', { token: token(), account, name: $('name').value.trim() });
    subdomain = s.subdomain; $('namerow').hidden = true; willBe();
    let jwt = s.jwt;
    for (let i = 0; i < s.buckets.length; i++) {
      stage(10 + Math.round(60 * i / s.buckets.length), 'Sending Stockwell’s screens (' + (i + 1) + ' of ' + s.buckets.length + ')…');
      const u = await post('upload', { account, jwt: s.jwt, hashes: s.buckets[i] });
      if (u.jwt) jwt = u.jwt;
    }
    stage(75, 'Installing the program and switching on your address…');
    const f = await post('finish', { token: token(), account, jwt, subdomain });
    $('s4').classList.add('done');
    stage(85, 'Waiting for your new address to come on (a brand-new address can take a few minutes)…');
    showDone(f.url, f.setupKey, f.code, true);
    for (let i = 0; i < 60; i++) {
      const r = await post('ready', { url: f.url }).catch(() => ({ ready: false }));
      if (r.ready) { stage(100, 'Stockwell is ready.'); $('open').textContent = 'Open Stockwell and make the Owner’s login'; return; }
      await new Promise((res) => setTimeout(res, 5000));
    }
    stage(95, 'The address is not answering yet. Wait a few minutes, then press the button below.');
  } catch (e) { err(e.message); $('install').disabled = false; }
}

// The page was closed (or the setup key lost) before the Owner's login was made: put a new setup key on it.
async function rekey(btn) {
  err('');
  btn.disabled = true; btn.textContent = 'Making a new setup key…';
  try {
    const r = await post('rekey', { token: token(), account });
    showDone(r.url, r.setupKey, r.code, false);
  } catch (e) { err(e.message); btn.disabled = false; btn.textContent = 'Get a new setup key'; }
}

function showDone(url, key, code, waiting, canRekey) {
  $('already')?.remove();
  $('s5').classList.remove('off');
  $('opened').hidden = false;
  $('url').href = url; $('url').textContent = url;
  $('keyline').hidden = !key;
  $('key').textContent = key;
  $('codeline').hidden = !code;
  $('firmcode').textContent = code;
  $('open').href = url + (key ? '/#setup=' + encodeURIComponent(key) : '');
  $('open').textContent = waiting ? 'Open Stockwell (it may need a few minutes)' : (key ? 'Open Stockwell and make the Owner’s login' : 'Open Stockwell');
  if (!key) {
    const box = document.createElement('div');
    box.id = 'already';
    const p = document.createElement('p');
    p.textContent = 'Stockwell is already installed on this Cloudflare account.';
    box.append(p);
    if (canRekey) {
      const q = document.createElement('p');
      q.textContent = 'Closed this page before making the Owner\u2019s login, and Stockwell now asks for a setup key? Get a new one here. (Once the Owner\u2019s login is made, this is not needed: use Forgot password? on the login page.)';
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn'; b.textContent = 'Get a new setup key';
      b.addEventListener('click', () => rekey(b));
      box.append(q, b);
    }
    $('url').parentElement.after(box);
  }
}

document.addEventListener('DOMContentLoaded', () => {
  $('check').addEventListener('click', check);
  $('token').addEventListener('keydown', (e) => { if (e.key === 'Enter') check(); });
  $('install').addEventListener('click', install);
  $('firm').focus();
});
