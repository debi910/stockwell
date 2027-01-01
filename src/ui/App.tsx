import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Toaster, toast } from 'sonner';
import { isAmountText } from '../core/money';
import { financialYear } from '../core/dates';
import { api, downloadText, saveTextFile, desktop, getToken, setToken, whenLoggedOut, getCompany, setCompany, whenNoCompany, companyToken, isCloud, setCloud, unreachable } from './api';
import { CompanyPicker, type CompanyRow } from './screens/Companies';
import { AskPanel } from './components/Ask';
import { OfflineNote } from './components/Offline';
import { DepthContext, KeyAction, Nav, NavContext, Screen, keyName, reportList, unsavedWork } from './nav';
import { VOUCHER_LABEL, parseDate, shortDate, todayISO } from './format';
import { TYPE_KEYS } from './screens/Voucher';
import { SCREENS, screenTitle } from './screens';
import { LoginScreen } from './screens/Settings';
import { ErrorBoundary } from './components/ErrorBoundary';
import { DialogHost, confirmBox } from './components/Dialog';

/** Office version: picks the company (each is its own folder on the main PC), checks whether logins are on and,
 *  if so, asks for one before opening the books.
 *  Stockwell Cloud: the login comes first, for the whole firm; then the last company used (of those this login
 *  can open) opens straight away. Nobody sees a company list before logging in. */
export function App() {
  // undefined: still asking; then whether this is Stockwell Cloud, and whether its first company exists yet.
  const [where, setWhere] = useState<{ cloud: boolean; ready: boolean; moved?: string; firm?: string } | undefined>(undefined);
  useEffect(() => {
    fetch('/api/cloud/hello', { signal: AbortSignal.timeout(15000) })
      .then(async (r) => {
        const d = r.ok ? await r.json().catch(() => null) : null;
        const cloud = d?.cloud === true;
        setCloud(cloud);
        const moved = cloud && typeof d.moved_to === 'string' && /^https?:\/\//.test(d.moved_to) ? d.moved_to as string : undefined;
        setWhere({ cloud, ready: cloud ? !!d.ready : true, moved, firm: cloud && typeof d.firm === 'string' ? d.firm : '' });
      })
      // The office PC version may be older and not know the question: it is the office version either way.
      .catch(() => { setCloud(false); setWhere({ cloud: false, ready: true }); });
  }, []);
  if (!where) return <div className="empty-state">Opening Stockwell…</div>;
  if (where.moved) return <Moved to={where.moved} onLook={() => setWhere({ ...where, moved: undefined })} />;
  if (where.cloud && !where.ready) return <FirstSetup firm={where.firm ?? ''} onDone={() => setWhere({ cloud: true, ready: true })} />;
  return <Main />;
}

/** This address is the old copy of a Stockwell Cloud that moved: everyone is sent to the new address. The old books
 *  can still be looked at (nothing can be saved there), to compare while the move is being checked. */
function Moved({ to, onLook }: { to: string; onLook: () => void }) {
  const host = (() => { try { return new URL(to).host; } catch { return to; } })();
  return (
    <div className="login">
      <div className="login-card">
        <div className="brand-big"><img src="./logo.svg" alt="" />Stockwell</div>
        <p className="login-title">Stockwell has moved</p>
        <p className="hint">Your books are now at a new address. Please use it from now on, and save it as a bookmark.</p>
        <a className="btn primary" href={to} autoFocus>Go to {host}</a>
        <p className="hint">This old address is kept only for looking. Nothing can be saved here.</p>
        <button className="btn" type="button" onClick={onLook}>Look at the old copy</button>
      </div>
    </div>
  );
}

/** A new Stockwell Cloud, before its first company: the firm's name and its Owner's login, with the setup key that
 *  was made when Stockwell was put on Cloudflare. Works only once; after that the address opens on the login. */
function FirstSetup({ firm, onDone }: { firm: string; onDone: () => void }) {
  // Opened from the setup wizard: the setup key comes in the part of the link after #, which never leaves the browser.
  const [fromLink] = useState(() => {
    const m = /(?:^#|&)setup=([A-Za-z0-9_-]{16,100})/.exec(location.hash);
    if (m) history.replaceState(null, '', location.pathname + location.search);
    return m ? m[1] : '';
  });
  // The firm's name as typed in Register (Stockwell's front page), when it came from there.
  const [f, setF] = useState({ key: fromLink, firm, from: '', owner: '', password: '', again: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const submit = async () => {
    setErr('');
    if (!f.key.trim()) return setErr('Type the setup key.');
    const from = f.from.trim() ? parseDate(f.from.trim()) : undefined;
    if (!f.firm.trim()) return setErr('Type the name of the firm.');
    if (f.from.trim() && !from) return setErr(`"${f.from}" is not a date. Type it like 1-4-26.`);
    if (!f.owner.trim()) return setErr("Type the Owner's name for logging in.");
    if (f.password.length < 8) return setErr('The password needs at least 8 characters.');
    if (f.password !== f.again) return setErr('The two passwords are not the same.');
    setBusy(true);
    try {
      await api.post('/api/setup', { key: f.key.trim(), company: { name: f.firm.trim(), ...(from ? { books_from: from } : {}) }, owner: { name: f.owner.trim(), password: f.password } });
      // Log the Owner in straight away: they have just typed the name and password.
      const loggedIn = await api.post('/api/cloud/login', { name: f.owner.trim(), password: f.password }).then(() => true, () => false);
      if (!loggedIn) toast.success('Stockwell is ready. Log in with the Owner name and password.');
      onDone();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="login">
      <Toaster position="top-center" toastOptions={{ className: 'sw-toast' }} />
      <form className="login-card" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="brand-big"><img src="./logo.svg" alt="" />Stockwell</div>
        <p className="login-title">Set up Stockwell for your firm</p>
        {fromLink
          ? <p className="hint">Installed. Now the firm's name and the Owner's login.</p>
          : <label>Setup key<input className="f" autoFocus value={f.key} onChange={set('key')} aria-label="Setup key" autoComplete="off" /></label>}
        <label>Name of the firm<input className="f" autoFocus={!!fromLink} value={f.firm} onChange={set('firm')} aria-label="Name of the firm" /></label>
        <label>Books begin from (optional; starting mid-year? the day you start)<input className="f" value={f.from} onChange={set('from')} aria-label="Books begin from" placeholder="1-4-26" /></label>
        <label>Owner's name for logging in<input className="f" value={f.owner} onChange={set('owner')} aria-label="Owner name" autoComplete="username" /></label>
        <label>Owner's password<input className="f" type="password" value={f.password} onChange={set('password')} aria-label="Owner password" autoComplete="new-password" /></label>
        <label>Password again<input className="f" type="password" value={f.again} onChange={set('again')} aria-label="Password again" autoComplete="new-password" /></label>
        <div className="err" role="alert">{err}</div>
        <button className="btn primary" type="submit" disabled={busy}>{busy ? 'Setting up…' : 'Set up'}</button>
        {!fromLink && <p className="hint">The setup key was shown by the setup wizard when Stockwell was installed. This page shows only once, before the first company exists.</p>}
      </form>
    </div>
  );
}

function Main() {
  // Back from Google's sign-in (Backup → Connect Google Drive): say how it went, and tidy the address.
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const d = q.get('drive');
    if (!d) return;
    // Only fixed words come back in the address; the text is Stockwell's own (a made-up link cannot show its words).
    const WHY: Record<string, string> = {
      late: 'The Google sign-in took too long or was already used. Press "Connect Google Drive" again.',
      denied: 'Google Drive was not allowed. Nothing changed.',
      off: 'Google Drive is not switched on for this Stockwell.',
      google: 'Google Drive was not connected. The Backup screen says why.',
    };
    if (d === 'connected') toast.success("Google Drive connected. Tonight's backup goes there.", { duration: 8000 });
    else toast.error(WHY[q.get('why') ?? ''] ?? 'Google Drive was not connected.', { duration: 10000 });
    history.replaceState(null, '', location.pathname);
  }, []);
  const [session, setSession] = useState<{ usersEnabled: boolean; user: any; needsOwnerSetup?: boolean } | null>(null);
  const [failed, setFailed] = useState('');
  // undefined: still asking the main PC; null: this PC must pick a company first.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  const [companies, setCompanies] = useState<CompanyRow[]>([]);
  // The login ended in the middle of work (12 hours idle, or the Owner changed this user): ask for it again on top
  // of the open screens, so a half-typed voucher is still there afterwards.
  const [relogin, setRelogin] = useState(false);
  const [userKey, setUserKey] = useState(0);
  const sessionRef = useRef<typeof session>(null);
  const check = useCallback(() => api.get('/api/session').then(setSession).catch((e) => setFailed(e.message)), []);
  const loadCompanies = useCallback(async () => {
    try {
      const l = await api.get<{ companies: CompanyRow[] }>('/api/companies/list');
      // In the cloud, only the companies this browser is logged in to (the list gives their details only then).
      const usable = isCloud() ? l.companies.filter((c) => c.vouchers !== null && !c.error) : l.companies;
      setCompanies(usable);
      const ids = usable.filter((c) => !c.error).map((c) => c.id);
      const mine = getCompany();
      const pick = mine && ids.includes(mine) ? mine : ids.length === 1 || (isCloud() && ids.length) ? ids[0] : null;
      setCompany(pick);
      setChosen(pick);
    } catch (e: any) {
      // A main PC on an older Stockwell has one company and no list.
      if (e?.status === 404) { setCompany(null); setChosen(''); } else setFailed(e.message);
    }
  }, []);
  const openCompany = useCallback((id: string | null) => {
    // A login belongs to one company: opening another asks for its own.
    if (id !== getCompany()) setToken(id ? companyToken(id) : null);
    setCompany(id);
    setSession(null);
    setRelogin(false);
    setChosen(id);
  }, []);
  // Number boxes: anything that is not a number ("12o", "1..2") turns the box red at once, and Ctrl+A will not save
  // while one is red. A half-typed amount is never quietly read as nothing.
  useEffect(() => {
    const check = (el: EventTarget | null) => {
      if (!(el instanceof HTMLInputElement) || !el.matches('input.f.num')) return;
      const qty = /^(Quantity|Free)/i.test(el.getAttribute('aria-label') ?? '');
      const ok = qty ? /^\s*-?[\d,]*\.?\d*\s*[^\d\s]*\s*$/.test(el.value) : isAmountText(el.value);
      if (ok) el.removeAttribute('aria-invalid'); else el.setAttribute('aria-invalid', 'true');
    };
    const onInput = (e: Event) => check(e.target);
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'a') return;
      const wrong = [...document.querySelectorAll<HTMLInputElement>('input[aria-invalid="true"]')].find((x) => x.offsetParent !== null);
      if (!wrong) return;
      e.preventDefault(); e.stopPropagation();
      toast.error(`"${wrong.value}" in ${wrong.getAttribute('aria-label') ?? 'a box'} is not a number. Correct it.`, { id: 'sw-error', duration: 6000 });
      wrong.focus(); wrong.select();
    };
    document.addEventListener('input', onInput, true);
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('input', onInput, true); document.removeEventListener('keydown', onKey, true); };
  }, []);
  useEffect(() => {
    loadCompanies();
    whenLoggedOut(() => { setToken(null); if (sessionRef.current?.user) setRelogin(true); else if (!isCloud()) check(); });
    whenNoCompany(() => { setCompany(null); setSession(null); loadCompanies(); });
  }, [check, loadCompanies]);
  useEffect(() => {
    if (chosen === undefined || chosen === null) return;
    check();
    // A company made in this session must be on offer too ("Open another company").
    api.get<{ companies: CompanyRow[] }>('/api/companies/list').then((l) => setCompanies(isCloud() ? l.companies.filter((c) => c.vouchers !== null && !c.error) : l.companies)).catch(() => {});
  }, [chosen, check]);
  useEffect(() => {
    // A failed request that a screen forgot to handle still shows a message instead of failing silently.
    const onRejection = (e: PromiseRejectionEvent) => {
      const msg = e.reason?.message ?? String(e.reason);
      toast.error(/fetch|network/i.test(msg) ? unreachable() : msg);
    };
    window.addEventListener('unhandledrejection', onRejection);
    return () => window.removeEventListener('unhandledrejection', onRejection);
  }, []);
  const toaster = <><DialogHost /><Toaster position="top-center" duration={3000} visibleToasts={3} gap={8} offset={{ top: 38 }} toastOptions={{ className: 'sw-toast' }} /></>;
  sessionRef.current = session;
  if (failed) return <div className="empty-state">{isCloud() ? `Stockwell could not open: ${failed}` : /^Stockwell Lite works on/.test(failed) ? failed : `Cannot reach the Stockwell server: ${failed}. If this is the second PC, check the main PC is on.`}</div>;
  if (chosen === undefined) return <div className="empty-state">Opening Stockwell…</div>;
  // Stockwell Cloud, not logged in yet (or the login has ended everywhere): one login for the firm.
  const firmLogin = (
    <>{toaster}<LoginScreen endpoint="/api/cloud/login" title="Log in to your firm's books"
      onLogin={(_user, r) => {
        const ids: string[] = (r?.companies ?? []).map((c: any) => c.id);
        const mine = getCompany();
        setCompany(mine && ids.includes(mine) ? mine : ids[0] ?? null);
        setSession(null);
        setChosen(undefined);
        loadCompanies();
      }} /></>
  );
  if (chosen === null && isCloud()) return firmLogin;
  if (chosen === null) return <>{toaster}<CompanyPicker companies={companies} current={getCompany()} onOpen={(id) => openCompany(id)} /></>;
  if (!session) return <div className="empty-state">Opening Stockwell…</div>;
  const others = companies.length > 1 && !isCloud() ? <div style={{ textAlign: 'center', marginTop: 12 }}><button className="btn" onClick={() => openCompany(null)}>Open another company</button></div> : null;
  if (session.needsOwnerSetup) {
    return (
      <div className="empty-state">
        The books are locked to other PCs until the Owner's login is set up. On the main PC, open Stockwell and go to
        Settings &gt; Users, create the Owner login, then come back here and press F5.
        <div style={{ marginTop: 12 }}><button className="btn" onClick={check}>Try again</button></div>
        {others}
      </div>
    );
  }
  if (session.usersEnabled && !session.user && isCloud()) return firmLogin;
  if (session.usersEnabled && !session.user) {
    return <>{toaster}<LoginScreen onLogin={(user) => setSession({ usersEnabled: true, user })} />{others}</>;
  }
  const logout = async () => {
    if (isCloud()) {
      // Out of every company of the firm, back to the login.
      await api.post('/api/cloud/logout').catch(() => {});
      setRelogin(false); setSession(null); setCompanies([]); setChosen(null);
      return;
    }
    await api.post('/api/logout').catch(() => {}); setToken(null); setRelogin(false); check();
  };
  const again = (user: any) => {
    setRelogin(false);
    // Someone else logged in: they start from the Gateway with their own rights.
    if (user?.name !== session.user?.name || user?.role !== session.user?.role) { setSession({ usersEnabled: true, user }); setUserKey((k) => k + 1); }
  };
  return (
    <>
      {toaster}
      <Books key={`${chosen}:${userKey}`} user={session.user} locked={relogin} onLogout={session.usersEnabled ? logout : undefined} openCompany={openCompany} />
      {relogin && <div className="relogin"><LoginScreen onLogin={again} note="Your login has ended. Log in again to carry on. What you typed is still there." /></div>}
    </>
  );
}

const ownerStart = () => { try { return localStorage.getItem('stockwell-owner-start'); } catch { return null; } };

/** Each opened screen gets its own id, so a replaced screen always starts fresh. */
let screenSeq = 0;

function Books({ user, locked, onLogout, openCompany }: { user: any; locked?: boolean; onLogout?: () => void; openCompany: (id: string | null) => void }) {
  // In Stockwell Cloud an Owner starts on the Sales Overview (Esc: the Gateway); everyone else on the Gateway.
  // (A computer can be set to open on the Gateway instead: localStorage "stockwell-owner-start" = "gateway".)
  const [stack, setStack] = useState<Screen[]>(() => (isCloud() && (user?.role === 'owner' || user?.role === 'manager') && ownerStart() !== 'gateway' ? [{ name: 'gateway' }, { name: 'dashboard', uid: ++screenSeq }] : [{ name: 'gateway' }]));
  const stackRef = useRef(stack);
  stackRef.current = stack;
  // Stockwell Cloud: until the books also leave Cloudflare (Google Drive and the office PC), the backup setup is asked
  // first, of the Owner or of the Managers the Owner handed it to. Esc leaves it until the next login.
  useEffect(() => {
    if (!isCloud() || !user || user.role === 'operator') return;
    // "Later" puts it off on this computer until tomorrow.
    let later = '';
    try { later = localStorage.getItem('stockwell-backup-setup-later') ?? ''; } catch { /* storage blocked */ }
    if (later >= todayISO()) return;
    api.get<{ ask: boolean }>('/api/backup/setup').then((s) => {
      if (s.ask) setStack((x) => (x.some((y) => y.name === 'backup-setup') ? x : [...x, { name: 'backup-setup', uid: ++screenSeq }]));
    }).catch(() => { /* not asked: the Backup screen still says it */ });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [company, setCompany] = useState<any>(null);
  const [meta, setMeta] = useState<any>(null);
  const [workDate, setWorkDate] = useState(todayISO());
  const [titles, setTitles] = useState<Record<number, string>>({});
  const [screenKeys, setScreenKeysState] = useState<Record<number, KeyAction[]>>({});
  const [askDate, setAskDate] = useState(false);
  const [calc, setCalc] = useState(false);
  // Ask Stockwell: Stockwell Cloud's uses Cloudflare's AI; Stockwell Lite has a basic one that works on the PC.
  const [asking, setAsking] = useState(false);
  const lite = meta?.edition === 'lite';
  const canAsk = isCloud() || lite;
  const [conn, setConn] = useState<string>('');
  const [pcs, setPcs] = useState(0);
  const handlers = useRef<Record<number, ((e: KeyboardEvent) => boolean | void) | null>>({});

  const refreshCompany = useCallback(async () => setCompany(await api.get('/api/company')), []);
  useEffect(() => {
    refreshCompany();
    api.get('/api/meta').then(setMeta);
    window.stockwell?.connection().then((c) => setConn(c.mode === 'main' ? `Main PC · others connect to ${c.lanAddresses[0] ?? 'this PC'}:7400` : c.mode === 'cloud' ? 'Copy of Stockwell Cloud on this PC' : `Connected to ${c.address}`));
  }, [refreshCompany]);

  // A screen's keys and title belong to that screen only: forget them the moment it closes or is
  // replaced, so the next screen never inherits (say) the closed voucher's Ctrl+A.
  const forgetFrom = (depth: number) => {
    const drop = <T,>(o: Record<number, T>) => Object.fromEntries(Object.entries(o).filter(([d]) => Number(d) < depth)) as Record<number, T>;
    setScreenKeysState(drop);
    setTitles(drop);
    for (const d of Object.keys(handlers.current)) if (Number(d) >= depth) handlers.current[Number(d)] = null;
    for (const d of Object.keys(keySlots.current)) if (Number(d) >= depth) delete keySlots.current[Number(d)];
    for (const d of Object.keys(handlerSlots.current)) if (Number(d) >= depth) delete handlerSlots.current[Number(d)];
  };
  // A screen may set its keys from more than one place (Accept from one hook, Delete from another): each place keeps
  // its own share, and the screen's keys are all of them together, so one never wipes out the other.
  const keySlots = useRef<Record<number, Map<string, KeyAction[]>>>({});
  const handlerSlots = useRef<Record<number, Map<string, (e: KeyboardEvent) => boolean | void>>>({});
  const setKeysIn = (d: number, k: KeyAction[], slot = '') => {
    const m = (keySlots.current[d] ??= new Map());
    m.set(slot, k);
    // The same key from two places: the one set last (the screen around a part) wins, as before.
    const byKey = new Map<string, KeyAction>();
    for (const a of [...m.values()].flat()) { byKey.delete(a.key); byKey.set(a.key, a); }
    const all = [...byKey.values()];
    setScreenKeysState((s) => ({ ...s, [d]: all }));
  };
  const registerIn = (d: number, h: ((e: KeyboardEvent) => boolean | void) | null, slot = '') => {
    const m = (handlerSlots.current[d] ??= new Map());
    if (h) m.set(slot, h); else m.delete(slot);
    const list = [...m.values()];
    handlers.current[d] = list.length ? (e) => { for (const f of list) if (f(e)) return true; return false; } : null;
  };
  const nav: Nav = useMemo(() => ({
    stack,
    push: (s) => { forgetFrom(stackRef.current.length); setStack((st) => [...st, { ...s, uid: ++screenSeq }]); },
    pop: () => { if (stackRef.current.length > 1) forgetFrom(stackRef.current.length - 1); setStack((st) => (st.length > 1 ? st.slice(0, -1) : st)); },
    replace: (s) => { forgetFrom(stackRef.current.length - 1); setStack((st) => [...st.slice(0, -1), { ...s, uid: ++screenSeq }]); },
    home: () => { forgetFrom(1); setStack((st) => st.slice(0, 1)); },
    // One error at a time: a new refusal replaces the last one instead of piling up over the next bill.
    toast: (text, error) => (error ? toast.error(text, { id: 'sw-error', duration: 6000 }) : (toast.dismiss('sw-error'), toast.success(text))),
    user,
    company, meta, refreshCompany, workDate, setWorkDate,
    openCompany: (id: string) => {
      // Another company closes every open screen: a half-filled voucher would be lost without a word.
      const lost = [...new Set(unsavedWork.values())];
      if (!lost.length || id === getCompany()) { openCompany(id); return; }
      confirmBox(`Open another company? The ${lost.join(' and ')} you are typing is not saved and will be lost.`, { yes: 'Open it', no: 'Keep typing' })
        .then((y) => { if (y) { unsavedWork.clear(); openCompany(id); } });
    },
    setScreenKeys: (d, k, slot) => setKeysIn(d, k, slot),
    setTitle: (d, t) => setTitles((s) => (s[d] === t ? s : { ...s, [d]: t })),
    registerHandler: (d, h, slot) => registerIn(d, h, slot),
    depth: 0,
  }), [stack, company, meta, refreshCompany, workDate, user, openCompany]);

  const navRef = useRef(nav);
  navRef.current = nav;

  // The Owner or a Manager opening Stockwell on a phone goes to the phone page (/m): the desktop screens do not fit
  // 400 px. The phone page's "Full Stockwell" link (?full) keeps this tab on the full screens.
  useEffect(() => {
    if (desktop || (user && user.role === 'operator')) return;
    if (/[?&]full\b/.test(location.search)) { sessionStorage.setItem('stockwell-full', '1'); return; }
    if (sessionStorage.getItem('stockwell-full')) return;
    if (window.matchMedia('(max-width: 600px), (max-height: 500px) and (pointer: coarse)').matches) location.replace('/m');
  }, [user]);

  // The browser's Refresh, Back or closing the tab would throw away a half-typed voucher without a word: let the
  // browser ask first ("Leave site?"), as Esc asks "Quit?". Not in the Windows app, where it would only stop the window closing.
  useEffect(() => {
    if (desktop) return;
    const ask = (e: BeforeUnloadEvent) => { if (unsavedWork.size) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, []);

  const openVoucher = (type: string) => navRef.current.push({ name: 'voucher', props: { type } });
  // Go To pressed while Go To is open goes back to its search box instead of opening a second one.
  const openGoTo = () => {
    const st = stackRef.current;
    if (st[st.length - 1]?.name === 'goto') (document.querySelector('[data-depth] [aria-label="Go To"]') as HTMLInputElement | null)?.select();
    else navRef.current.push({ name: 'goto' });
  };

  // Keep the cursor in the screen: after a line is removed, a pop-up closes or a screen comes back to the top,
  // the cursor returns to where it was (or the nearest field), so the keyboard flow never stalls.
  const lastFocus = useRef<Record<number, HTMLElement>>({});
  useEffect(() => {
    const remember = (e: FocusEvent) => {
      const el = e.target as HTMLElement;
      const host = el.closest?.('[data-depth]');
      if (host && !el.closest('.modal') && el.matches('input, select, textarea, button, [tabindex]')) lastFocus.current[Number(host.getAttribute('data-depth'))] = el;
    };
    // A click on a report's row puts the cursor on the list, so Enter then opens that row (not the period box).
    const onRow = (e: MouseEvent) => {
      const el = e.target as HTMLElement;
      if (!el.closest?.('.report table.r tbody tr') || el.closest('input, select, textarea, button')) return;
      const host = el.closest('[data-depth]');
      const list = host ? reportList(host) : null;
      if (list) setTimeout(() => list.focus(), 0);
    };
    document.addEventListener('focusin', remember);
    document.addEventListener('mousedown', onRow);
    return () => { document.removeEventListener('focusin', remember); document.removeEventListener('mousedown', onRow); };
  }, []);
  const restoreFocus = useCallback(() => {
    const a = document.activeElement;
    if (a && a !== document.body && (a as HTMLElement).offsetParent !== null) return;
    if (document.querySelector('.modal-back, .relogin, [role=dialog], [role=alertdialog]')) return;
    const depth = stackRef.current.length - 1;
    const host = document.querySelector(`[data-depth="${depth}"]`);
    if (!host) return;
    const usable = (el: Element | null | undefined): el is HTMLElement => !!el && host.contains(el) && (el as HTMLElement).offsetParent !== null && !(el as HTMLInputElement).disabled;
    let target: HTMLElement | null = null;
    const last = lastFocus.current[depth];
    if (usable(last)) target = last;
    else if (last) {
      // The field went away (Ctrl+D removed its line): take the same field on the line above, e.g. "Item 3" → "Item 2".
      const label = (last as HTMLElement).getAttribute('aria-label') ?? '';
      const m = /^(.*?)(\d+)$/.exec(label);
      for (let n = m ? Number(m[2]) : 0; m && n >= 1 && !target; n--) {
        const el = host.querySelector(`[aria-label="${m[1]}${n}"]`);
        if (usable(el)) target = el;
      }
    }
    // A report opens on its list, as in Tally (Alt+F2 or a click reaches the period), so Enter opens the selected row.
    if (!target) target = reportList(host);
    if (!target) target = Array.from(host.querySelectorAll<HTMLElement>('input.f, select.f, textarea.f, [role=menu], [tabindex="0"]')).find((el) => usable(el)) ?? null;
    // A screen of buttons only (Import, Export, Backup, Sales Overview): the cursor starts on the first one, not nowhere.
    if (!target) target = Array.from(host.querySelectorAll<HTMLElement>('button.btn, a.btn')).find((el) => usable(el)) ?? null;
    target?.focus();
  }, []);
  useEffect(() => {
    const later = () => setTimeout(restoreFocus, 30);
    document.addEventListener('focusout', later);
    const t = setInterval(restoreFocus, 400); // a field removed while focused does not always send focusout
    return () => { document.removeEventListener('focusout', later); clearInterval(t); };
  }, [restoreFocus]);
  useEffect(() => { const t = setTimeout(restoreFocus, 60); return () => clearTimeout(t); }, [stack.length, restoreFocus]);
  // Logged in again over a half-typed bill: the login box took the cursor with it, so put it back in the bill at once.
  useEffect(() => { if (locked) return; const t = setTimeout(restoreFocus, 0); return () => clearTimeout(t); }, [locked, restoreFocus]);

  // Another PC (or this one) changed the books: tell open reports and vouchers so they show current figures.
  const cloud = meta?.host === 'cloud';
  useEffect(() => {
    let seen = -1;
    let seenCompany: number | undefined;
    let busy = false;
    const poll = async () => {
      // In the cloud every request counts against the free daily allowance: a hidden window does not ask.
      if (busy || (cloud && document.visibilityState === 'hidden')) return;
      busy = true;
      try {
        const { v, pcs, c } = await api.get('/api/changes');
        setPcs(pcs ?? 0);
        if (seen >= 0 && v !== seen) window.dispatchEvent(new Event('stockwell:changed'));
        // Company settings changed (here or by someone else): every screen uses the current GSTIN, state and limits.
        if (seenCompany !== undefined && c !== seenCompany) refreshCompany().catch(() => {});
        seen = v;
        seenCompany = c;
      } catch { /* the server is busy or restarting; try again next time */ } finally { busy = false; }
    };
    poll(); // know where the books stand from the start, so the first change is not missed
    // On the office network every 4 seconds; in the cloud every 20, and at once when the window is shown or clicked into.
    const t = setInterval(poll, cloud ? 20_000 : 4000);
    const back = () => { if (document.visibilityState === 'visible') poll(); };
    if (cloud) { document.addEventListener('visibilitychange', back); window.addEventListener('focus', back); }
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', back); window.removeEventListener('focus', back); };
  }, [cloud, refreshCompany]);

  const globalKeys: KeyAction[] = [
    { key: 'F2', label: 'Date', run: () => setAskDate(true) },
    { key: 'F3', label: 'Company', hidden: !!user && user.role === 'operator', run: () => (user && user.role === 'operator' ? toast.error('Only an Owner or Manager can change company settings.', { id: 'owner-only-f3' }) : navRef.current.push({ name: 'company' })) },
    { key: 'F4', label: 'Contra', run: () => openVoucher('contra') },
    { key: 'F5', label: 'Payment', run: () => openVoucher('payment') },
    { key: 'F6', label: 'Receipt', run: () => openVoucher('receipt') },
    { key: 'F7', label: 'Journal', run: () => openVoucher('journal') },
    { key: 'F8', label: 'Sales', run: () => openVoucher('sales') },
    { key: 'F9', label: 'Purchase', run: () => openVoucher('purchase') },
    { key: 'F10', label: 'Other Vouchers', run: () => navRef.current.push({ name: 'voucher-types' }) },
    // TallyPrime's other voucher keys work everywhere but are not listed, as in Tally's button bar.
    ...Object.entries(TYPE_KEYS).filter(([k]) => !/^F\d$/.test(k)).map(([key, type]) => ({ key, label: VOUCHER_LABEL[type], run: () => openVoucher(type), hidden: true })),
    { key: 'F11', label: 'Features', hidden: !!user && user.role === 'operator', run: () => (user && user.role === 'operator' ? toast.error('Only an Owner or Manager can change company features.', { id: 'owner-only-f11' }) : navRef.current.push({ name: 'features' })) },
    { key: 'Ctrl+E', label: 'Export', hidden: true, run: () => exportVisibleTable(titles[stack.length - 1] ?? screenTitle(stack[stack.length - 1])) },
    { key: 'Ctrl+N', label: 'Calculator', hidden: true, run: () => setCalc(true) },
    // A browser keeps Ctrl+N for a new window, so there Alt+N opens the calculator too, and is shown.
    { key: 'Alt+N', label: 'Calculator', hidden: !!desktop, run: () => setCalc(true) },
    { key: 'Ctrl+K', label: 'Ask Stockwell', hidden: true, run: () => { if (canAsk) setAsking(true); } },
    { key: 'Alt+F3', label: 'Select Company', hidden: true, run: () => navRef.current.push({ name: 'companies' }) },
    { key: 'Alt+G', label: 'Go To', run: () => openGoTo() },
    { key: 'Ctrl+G', label: 'Go To', hidden: true, run: () => openGoTo() },
    { key: 'F12', label: 'Configure', hidden: true, run: () => toast.info('F12 configures voucher entry. Open a voucher (F4 to F9) and press F12 there.') },
    // Ctrl+Q leaves a screen, and on the Gateway quits (logs out), as in TallyPrime.
    { key: 'Ctrl+Q', label: onLogout ? 'Quit / Log out' : 'Quit screen', run: () => {
      if (stackRef.current.length > 1) navRef.current.pop();
      else if (onLogout) confirmBox('Log out of Stockwell?', { yes: 'Log out', no: 'Stay' }).then((y) => { if (y) onLogout(); });
    } },
  ];
  const top = stack.length - 1;
  const localKeys = screenKeys[top] ?? [];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (askDate || calc || locked || asking) return;
      const name = keyName(e);
      const h = handlers.current[stack.length - 1];
      if (h && h(e)) { e.preventDefault(); return; }
      const local = (screenKeys[stack.length - 1] ?? []).find((k) => k.key === name && !k.disabled);
      if (local?.run) { e.preventDefault(); local.run(); return; }
      if (name === 'Esc') { e.preventDefault(); navRef.current.pop(); return; }
      // Keys every report shares, as in Tally: F2 / Alt+F2 the report's date or period, Alt+F5 detailed, Ctrl+P / Alt+P print.
      const host = document.querySelector(`[data-depth="${stack.length - 1}"]`);
      if (host?.querySelector('.report')) {
        const period = host.querySelector<HTMLInputElement>('.toolbar [aria-label="From date"], .toolbar [aria-label="To date"]');
        if ((name === 'F2' || name === 'Alt+F2') && period) { e.preventDefault(); period.focus(); return; }
        if (name === 'Alt+F5') {
          e.preventDefault();
          const detail = (screenKeys[stack.length - 1] ?? []).find((k) => k.key === 'Alt+F1' && !k.disabled);
          if (detail?.run) detail.run(); else toast.info('This report has no detailed view.', { id: 'no-detail' });
          return;
        }
        if ((name === 'Ctrl+P' || name === 'Alt+P') && host.querySelector('table.r')) { e.preventDefault(); window.print(); return; }
      }
      const g = globalKeys.find((k) => k.key === name);
      if (g?.run) { e.preventDefault(); g.run(); return; }
      if (/^F\d+$/.test(e.key) || name === 'Ctrl+R') e.preventDefault(); // keep the browser from reloading on F5
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!company || !meta) return <div className="empty-state">Opening Stockwell…</div>;

  return (
    <NavContext.Provider value={nav}>
      <div className="shell">
        <header className="topbar">
          <div className="brand"><img src="./logo.svg" alt="" />Stockwell{lite && <span className="edition">Lite</span>}</div>
          <button className="company linkish" title="Select another company (Alt+F3)" onClick={() => navRef.current.push({ name: 'companies' })}>{company.name || 'Company'}</button>
          <div className="date">Date: {shortDate(workDate)} · FY {financialYear(workDate).label}</div>
          {canAsk && <button className="ask-open-btn" onClick={() => setAsking(true)} title="Ask about sales, dues, bills or stock (Ctrl+K)"><span aria-hidden="true">✦</span> Ask Stockwell</button>}
          {user && <div className="user" title={user.role === 'owner' ? 'Owner' : user.role === 'manager' ? 'Manager' : 'Billing operator'}>{user.name}</div>}
        </header>
        {/* On paper only: who and what, as a letterhead over the report. */}
        <div className="print-head" aria-hidden="true">
          {/* Text from attributes (::before), so the paper's copy of the title is not a second title on the screen. */}
          <div><div className="ph-firm" data-text={company.name} />
            <div className="ph-sub" data-text={[[company.address, company.city, company.pincode].filter(Boolean).join(', ').replace(/\n/g, ', '), company.gstin ? `GSTIN ${company.gstin}` : ''].filter(Boolean).join(' · ')} /></div>
          <div className="ph-title"><div data-text={titles[top] ?? screenTitle(stack[top])} /><div className="ph-sub" data-text={`Printed ${shortDate(todayISO())}`} /></div>
        </div>
        <div className="titlebar">
          <span>{titles[top] ?? screenTitle(stack[top])}</span>
          <span className="crumbs">{stack.slice(0, -1).map((s, i) => titles[i] ?? screenTitle(s)).join('  ›  ')}</span>
          {conn.startsWith('Copy of Stockwell Cloud') && <OfflineNote />}
        </div>
        <main className="main">
          {stack.map((s, i) => {
            const C = SCREENS[s.name];
            return (
              <DepthContext.Provider key={`${i}-${s.name}-${s.uid ?? 0}`} value={i}>
                <div data-depth={i} style={{ display: i === top ? 'block' : 'none', height: '100%' }}>
                  <ErrorBoundary onBack={() => nav.pop()} onError={() => { handlers.current[i] = null; delete handlerSlots.current[i]; delete keySlots.current[i]; setScreenKeysState((k) => ({ ...k, [i]: [] })); }}>
                    {C ? <C {...(s.props ?? {})} active={i === top} /> : <div className="empty-state">Unknown screen {s.name}</div>}
                  </ErrorBoundary>
                </div>
              </DepthContext.Provider>
            );
          })}
        </main>
        <aside className="keybar" aria-label="Keys">
          {globalKeys.filter((k) => !k.hidden).map((k) => (
            <button key={k.key} onClick={k.run}><span className="k">{k.key}</span>{k.label}</button>
          ))}
          {localKeys.length > 0 && <div className="sep" />}
          {localKeys.filter((k) => !k.hidden).map((k) => (
            <button key={k.key + k.label} onClick={k.run} disabled={k.disabled}><span className="k">{k.key}</span>{k.label}</button>
          ))}
          <div className="sep" />
          <button onClick={() => nav.pop()} disabled={stack.length < 2}><span className="k">Esc</span>Back</button>
        </aside>
        <footer className="statusbar">
          {conn ? (
            <button className="linkish" title="Change which PC keeps the books"
              onClick={async () => { if (await confirmBox('Change this PC\'s setup (main PC, or connect to another PC)?\nStockwell will restart.')) window.stockwell?.resetConnection(getToken()).catch((e) => nav.toast(String(e.message ?? e).replace(/^Error invoking remote method '\w+': (Error: )?/, ''), true)); }}>{conn}{pcs > 1 ? ` · ${pcs} PCs working` : ''}</button>
          ) : <span>Stockwell {meta.version ?? '0.2'}</span>}
          {meta.licence?.state === 'paused' ? <span className="licence-note" role="alert">This Stockwell account is paused. The books are kept safe; ask the person who looks after Stockwell to switch it back on.</span>
            : meta.licence?.state === 'read-only' ? <span className="licence-note" role="status">The plan ended on {shortDate(meta.licence.valid_until)}: everything can be seen, printed and taken out, but nothing new saved until it is renewed.</span>
            : <span className="keys" aria-label="Enter: next field, Ctrl+A: save, Alt+C: create, Esc: back"><span><kbd>Enter</kbd>next field</span><span><kbd>Ctrl+A</kbd>save</span><span><kbd>Alt+C</kbd>create</span><span><kbd>Esc</kbd>back</span></span>}
        </footer>
      </div>
      {calc && <Calculator onClose={() => setCalc(false)} />}
      {asking && <AskPanel nav={nav} onClose={() => { setAsking(false); setTimeout(restoreFocus, 0); }} />}
      {askDate && <DatePrompt current={workDate} booksFrom={company?.books_from} onDone={(d) => { if (d) setWorkDate(d); setAskDate(false); }} />}
    </NavContext.Provider>
  );
}

function DatePrompt({ current, booksFrom, onDone }: { current: string; booksFrom?: string; onDone: (d: string | null) => void }) {
  const [text, setText] = useState(shortDate(current));
  const [err, setErr] = useState('');
  return (
    <div className="modal-back" onMouseDown={(e) => { if (!(e.target as HTMLElement).closest('input')) e.preventDefault(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Change current date">
        <h3>Change current date</h3>
        <input
          className="f" autoFocus aria-label="Current date" value={text} onChange={(e) => setText(e.target.value)} onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            // This box owns these keys: Enter must not also open whatever is selected behind it.
            if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); }
            if (e.key === 'Escape') onDone(null);
            if (e.key === 'Enter') {
              const d = parseDate(text, current);
              if (!d) setErr('Type a date like 2-11-26');
              else if (booksFrom && d < booksFrom) setErr(`The books begin on ${shortDate(booksFrom)}. Type that date or a later one.`);
              else onDone(d);
            }
          }}
        />
        <div className="hint">{err || 'New vouchers will use this date. Type 5 for the 5th of this month.'}</div>
      </div>
    </div>
  );
}

/** Ctrl+E: saves the table on the open screen as a CSV file that opens in Excel. */
function exportVisibleTable(title: string) {
  // Every table on the open screen: a Balance Sheet or P&L has two sides, and both must be in the file.
  const tables = Array.from(document.querySelectorAll<HTMLTableElement>('.main table')).filter((t) => t.offsetParent !== null);
  if (!tables.length) { toast.info('There is no table on this screen to export.'); return; }
  const cell = (c: Element) => {
    const input = c.querySelector('input, select') as HTMLInputElement | null;
    const v = (input ? input.value : (c as HTMLElement).innerText).replace(/\s+/g, ' ').trim();
    // A number goes out as a plain number (no commas, so Excel adds it up); text that starts like a formula is made safe.
    if (/^-?[\d,]+(\.\d+)?$/.test(v)) return v.replace(/,/g, '');
    const safe = /^[=+\-@]/.test(v) ? `'${v}` : v;
    return /[",\n']/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const rows = tables.flatMap((table, n) => [...(n ? [''] : []), ...Array.from(table.rows).map((r) => Array.from(r.cells).map(cell).join(','))]);
  const name = `${title.replace(/[^\w\- ]+/g, '').trim() || 'Stockwell'} ${todayISO()}.csv`;
  const text = rows.join('\r\n');
  if (desktop) saveTextFile(name, '\ufeff' + text).then((p) => { if (p) toast.success(`Saved ${p}`); }).catch((e) => toast.error(e.message));
  else { downloadText(name, text); toast.success(`Exported ${name}`); }
}

/** Evaluates + - * / % and brackets on plain numbers, without eval. Returns null for anything else. */
export function calculate(expr: string): number | null {
  const src = expr.replace(/,/g, '').replace(/\s+/g, '').replace(/x/gi, '*');
  if (!src || !/^[\d.+\-*/%()]+$/.test(src)) return null;
  let i = 0;
  const peek = () => src[i];
  const num = (): number | null => {
    if (peek() === '(') { i++; const v = sum(); if (peek() !== ')') return null; i++; return v; }
    if (peek() === '-') { i++; const v = num(); return v === null ? null : -v; }
    if (peek() === '+') { i++; return num(); }
    const m = /^\d*\.?\d+|^\d+\.?/.exec(src.slice(i));
    if (!m) return null;
    i += m[0].length;
    let v = Number(m[0]);
    if (peek() === '%') { i++; v = v / 100; }
    return v;
  };
  const product = (): number | null => {
    let v = num();
    while (v !== null && (peek() === '*' || peek() === '/')) {
      const op = src[i++]; const r = num();
      if (r === null) return null;
      if (op === '/' && r === 0) return null;
      v = op === '*' ? v * r : v / r;
    }
    return v;
  };
  const sum = (): number | null => {
    let v = product();
    while (v !== null && (peek() === '+' || peek() === '-')) {
      const op = src[i++]; const start = i; const r = product();
      if (r === null) return null;
      // "100 + 18%" adds 18% of the 100, as a desk calculator and Tally do.
      const add = /^\d*\.?\d+%$/.test(src.slice(start, i)) ? v * r : r;
      v = op === '+' ? v + add : v - add;
    }
    return v;
  };
  const v = sum();
  return v !== null && i === src.length && Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : null;
}

function Calculator({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState('');
  const [tape, setTape] = useState<string[]>([]);
  const value = calculate(text);
  return (
    <div className="modal-back" onMouseDown={(e) => { if (!(e.target as HTMLElement).closest('input')) e.preventDefault(); }}>
      <div className="modal" data-testid="calculator" role="dialog" aria-modal="true" aria-label="Calculator">
        <h3>Calculator</h3>
        <div className="hint" style={{ minHeight: 18 }}>{tape.slice(-5).map((t, k) => <div key={k}>{t}</div>)}</div>
        <input
          className="f" autoFocus value={text} aria-label="Calculation" onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); }
            if (e.key === 'Escape') onClose();
            if (e.key === 'Enter' && value !== null) {
              setTape((t) => [...t, `${text} = ${value.toLocaleString('en-IN')}`]);
              setText(String(value));
              navigator.clipboard?.writeText(String(value)).catch(() => {});
            }
          }}
        />
        <div className="hint">{text ? (value === null ? 'Type a sum like 1250*12 + 18%' : `= ${value.toLocaleString('en-IN')}`) : 'Type a sum and press Enter. The answer is copied. Esc closes.'}</div>
      </div>
    </div>
  );
}
