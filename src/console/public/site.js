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
  if (!$('findForm')) return; // a page without the company login (Stockwell Lite's page)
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

// ----- motion: things appear as they scroll into view, and the picture in the hero shows a bill being made -----
document.documentElement.classList.add('js-on');
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const rupees = (n) => '₹' + Math.round(n).toLocaleString('en-IN');

/** Counts a number up, easing out, in about `ms`. */
function countUp(el, to, ms, fmt = (n) => String(Math.round(n))) {
  if (still) { el.textContent = fmt(to); return Promise.resolve(); }
  return new Promise((done) => {
    const t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / ms);
      el.textContent = fmt(to * (1 - Math.pow(1 - k, 3)));
      if (k < 1) requestAnimationFrame(step); else done();
    };
    requestAnimationFrame(step);
  });
}

function reveals() {
  // Siblings come in one after another.
  for (const el of document.querySelectorAll('.reveal')) {
    const sibs = [...el.parentElement.children].filter((c) => c.classList.contains('reveal'));
    el.style.setProperty('--d', `${Math.min(sibs.indexOf(el), 6) * 70}ms`);
  }
  const show = (el) => {
    el.classList.add('in');
    for (const n of el.querySelectorAll('.num')) countUp(n, Number(n.dataset.to), 900);
  };
  const targets = document.querySelectorAll('.reveal, .steps-line');
  if (still || !('IntersectionObserver' in window)) { targets.forEach(show); return; }
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { show(e.target); io.unobserve(e.target); }
  }, { threshold: 0.15, rootMargin: '0px 0px -40px 0px' });
  targets.forEach((t) => io.observe(t));
}

async function scene() {
  const stage = document.querySelector('.stage');
  if (!stage) return;
  const typed = stage.querySelector('.typed');
  const rows = [...stage.querySelectorAll('.ln')];
  const counts = [...stage.querySelectorAll('.count')];
  const saved = stage.querySelector('.saved');
  const floats = ['.f-gst', '.f-chart', '.f-wa', '.f-login'].map((s) => stage.querySelector(s));
  if (still) {
    typed.textContent = typed.dataset.text; typed.classList.add('done');
    rows.forEach((r) => r.classList.add('in'));
    counts.forEach((c) => { c.textContent = rupees(Number(c.dataset.to)); });
    saved.classList.add('in'); floats.forEach((f) => f.classList.add('in'));
    return;
  }
  let first = true;
  for (;;) {
    // A fresh bill.
    typed.textContent = ''; typed.classList.remove('done');
    rows.forEach((r) => r.classList.remove('in', 'flash'));
    counts.forEach((c) => { c.textContent = '₹0'; });
    saved.classList.remove('in');
    await wait(first ? 500 : 700);
    for (const ch of typed.dataset.text) { typed.textContent += ch; await wait(38 + Math.random() * 40); }
    typed.classList.add('done');
    if (first) floats[0].classList.add('in');
    for (const r of rows) {
      await wait(420);
      r.classList.add('in', 'flash');
      setTimeout(() => r.classList.remove('flash'), 650);
    }
    if (first) floats[1].classList.add('in');
    await wait(300);
    await Promise.all(counts.map((c) => countUp(c, Number(c.dataset.to), 800, rupees)));
    await wait(250);
    saved.classList.add('in');
    if (first) { await wait(500); floats[2].classList.add('in'); await wait(500); floats[3].classList.add('in'); }
    first = false;
    // Pause while the page is in the background, then make the next bill.
    await wait(4200);
    while (document.hidden) await wait(1000);
  }
}

document.addEventListener('DOMContentLoaded', () => { reveals(); scene(); });
