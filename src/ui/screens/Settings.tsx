import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api, isCloud, desktop, downloadFile, openExternal, saveTextFile, setToken, getToken, getCompany } from '../api';
import { Row, Select, Text } from '../components/Field';
import { confirmBox, promptBox } from '../components/Dialog';
import { LinkOfficePc } from './BackupSetup';
import { isRealOwner, ROLE_LABEL, useBooksVersion, useKeyBar, useNav, useScreenKeys, useTitle, type Nav } from '../nav';
import { formatINR, rupeesText, shortDate, paiseOf, rebaseForm } from '../format';

function useSave(save: () => void | Promise<void>) {
  useScreenKeys((e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { save(); return true; }
    return false;
  });
  useKeyBar([{ key: 'Ctrl+A', label: 'Accept', run: save }], [save]);
}

// ---------------- Company settings (F3) ----------------
export function CompanySettings() {
  const nav = useNav();
  const shown = (x: any) => ({ ...x, ewb_rupees: rupeesText(x.ewb_threshold) });
  // What the screen opened with: only the fields changed from it are sent, with their old values, so two people
  // changing different settings both keep their change, and a change made meanwhile is never silently undone.
  const [base, setBase] = useState<any>(() => shown(nav.company));
  const [c, setC] = useState<any>(() => shown(nav.company));
  const opened = useRef<any>(base);
  useEffect(() => {
    api.get('/api/company').then((got) => {
      const fresh = shown(got);
      // Fields not changed yet take the fresh value; what was typed meanwhile stays (see rebaseForm).
      setC((cur: any) => rebaseForm(cur, opened.current, fresh));
      opened.current = fresh;
      setBase(fresh);
    }).catch(() => {});
  }, []);
  const cloud = nav.meta?.host === 'cloud';
  // Stockwell Lite keeps everything on the main PC: no cloud folder, backups go to a pen drive or another folder.
  const lite = nav.meta?.edition === 'lite';
  useTitle('Company Alteration');
  const set = (k: string) => (v: any) => setC((x: any) => ({ ...x, [k]: v }));
  const save = useCallback(async () => {
    const out = (x: any) => {
      const { fy, ewb_rupees, ...rest } = x;
      return {
        ...rest,
        ewb_threshold: paiseOf(Number(ewb_rupees) || 0),
        msme_interest_rate: Number(x.msme_interest_rate) || 0,
        expiry_alert_days: Number(x.expiry_alert_days) || 0,
        backup_every_hours: Number(x.backup_every_hours) || 0,
      };
    };
    const now = out(c);
    const was = out(base);
    const patch: Record<string, unknown> = {};
    const before: Record<string, unknown> = {};
    for (const k of Object.keys(now)) if (String(now[k] ?? '') !== String(was[k] ?? '')) { patch[k] = now[k]; before[k] = was[k]; }
    try {
      if (Object.keys(patch).length) await api.put('/api/company', { ...patch, _before: before });
      await nav.refreshCompany();
      nav.toast(Object.keys(patch).length ? 'Company details saved' : 'Nothing was changed');
      nav.pop();
    } catch (e: any) { nav.toast(e.message, true); }
  }, [c, base, nav]);
  useSave(save);
  // Backups are made by the main PC, so folders are picked there (a folder on this PC means nothing to the main PC).
  const [mode, setMode] = useState<'main' | 'client' | 'cloud' | ''>('');
  useEffect(() => { desktop?.connection().then((x) => setMode(x.mode)).catch(() => {}); }, []);
  const onMain = !desktop || mode === 'main';
  const pickFolder = (k: string) => async () => { const d = await desktop?.chooseFolder(); if (d) set(k)(d); };
  const [clouds, setClouds] = useState<{ name: string; path: string }[] | null>(null);
  const findCloud = async () => {
    const found = await api.get('/api/backup/cloud-folders');
    setClouds(found);
    if (found.length === 1) { set('cloud_backup_dir')(found[0].path); nav.toast(`${found[0].name} found. Press Ctrl+A to keep it.`); }
    else if (!found.length) nav.toast('No Google Drive folder on the main PC. Install "Google Drive for desktop", sign in with the firm\'s Gmail, then try again.', true);
  };
  const changePc = async () => {
    if (!(await confirmBox('Change how this PC works (main PC, or connected to the main PC)?\nStockwell will restart and show the choice. The books on this PC are not deleted.'))) return;
    try { await desktop!.resetConnection(getToken()); } catch (e: any) { nav.toast(String(e.message ?? e).replace(/^Error invoking remote method '\w+': (Error: )?/, ''), true); }
  };
  return (
    <div className="form" data-form>
      <h2>Company details</h2>
      <div className="grid">
        <Row label="Name" wide><Text name="Company name" value={c.name} onChange={set('name')} autoFocus /></Row>
        <Row label="Address" wide><Text name="Address" value={c.address} onChange={set('address')} /></Row>
        <Row label="City"><Text name="City" value={c.city} onChange={set('city')} /></Row>
        <Row label="PIN code"><Text name="PIN code" value={c.pincode} onChange={set('pincode')} /></Row>
        <Row label="Phone"><Text name="Phone" value={c.phone} onChange={set('phone')} /></Row>
        <Row label="E-mail"><Text name="E-mail" value={c.email} onChange={set('email')} /></Row>
        <div className="section-title">GST and MSME</div>
        <Row label="GSTIN"><Text name="GSTIN" value={c.gstin} onChange={set('gstin')} upper /></Row>
        <Row label="State">
          <Select name="State" value={c.state_code} onChange={set('state_code')} options={Object.entries(nav.meta.states as Record<string, string>).sort(([a], [b]) => a.localeCompare(b)).map(([code, n]) => ({ value: code, label: `${code} ${n}` }))} />
        </Row>
        <Row label="Udyam number"><Text name="Udyam number" value={c.udyam_no} onChange={set('udyam_no')} upper /></Row>
        <Row label="MSME interest % a year"><Text name="MSME interest" num value={c.msme_interest_rate} onChange={set('msme_interest_rate')} /></Row>
        <Row label="e-Way Bill above ₹"><Text name="e-Way Bill limit" num value={c.ewb_rupees} onChange={set('ewb_rupees')} /></Row>
        <Row label="Expiry alert (days)"><Text name="Expiry alert days" num value={c.expiry_alert_days} onChange={set('expiry_alert_days')} /></Row>
        <div className="section-title">On the bill</div>
        <Row label="UPI ID (for QR)"><Text name="UPI ID" value={c.upi_id} onChange={set('upi_id')} placeholder="name@bank" /></Row>
        <Row label="Bank details"><Text name="Bank details" value={c.bank_details} onChange={set('bank_details')} /></Row>
        <Row label="Terms" wide><Text name="Terms" value={c.invoice_terms} onChange={set('invoice_terms')} /></Row>
        <Row label="Bill paper">
          <Select name="Bill paper" value={c.bill_paper || 'a4'} onChange={set('bill_paper')}
            options={[['a4', 'A4 sheet'], ['a5', 'A5 half sheet'], ['80mm', 'Thermal roll 80 mm'], ['58mm', 'Thermal roll 58 mm']].map(([value, label]) => ({ value, label }))} />
        </Row>
        <div className="section-title">{cloud ? 'Books' : 'Books and backup'}</div>
        <Row label="Books begin from"><Text name="Books from" value={c.books_from} onChange={set('books_from')} placeholder="YYYY-MM-DD" /></Row>
        <Row label="Lock books up to (GST filed)">
          <Text name="Lock books up to" value={/^\d{4}-\d{2}-\d{2}$/.test(c.lock_upto ?? '') ? shortDate(c.lock_upto) : c.lock_upto ?? ''} onChange={set('lock_upto')} placeholder="e.g. 30-11-26, blank = not locked" />
        </Row>
        <p className="hint" style={{ gridColumn: '1 / 3', marginTop: 0 }}>After filing a month's GSTR-1 and GSTR-3B, lock the books up to its last day: nobody can then add, change, cancel or delete a voucher of that period by mistake.</p>
        {!cloud && <>
        <Row label="Backup folder">
          <div style={{ display: 'flex', gap: 6 }}>
            <Text name="Backup folder" value={c.backup_dir} onChange={set('backup_dir')} placeholder={c.default_backup_dir || 'e.g. D:\\Stockwell Backup'} />
            {desktop && onMain && <button className="btn small" onClick={pickFolder('backup_dir')}>Choose…</button>}
          </div>
        </Row>
        {!lite && <Row label="Cloud backup folder">
          <div style={{ display: 'flex', gap: 6 }}>
            <Text name="Cloud backup folder" value={c.cloud_backup_dir} onChange={set('cloud_backup_dir')} placeholder={"e.g. G:\\My Drive\\Stockwell Backups"} />
            <button className="btn small" onClick={findCloud}>Find Google Drive</button>
            {desktop && onMain && <button className="btn small" onClick={pickFolder('cloud_backup_dir')}>Choose…</button>}
          </div>
        </Row>}
        {!lite && clouds && clouds.length > 1 && (
          <Row label="Found">
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {clouds.map((f) => <button key={f.path} className="btn small" onClick={() => set('cloud_backup_dir')(f.path)}>{f.name}: {f.path}</button>)}
            </div>
          </Row>
        )}
        <Row label="Back up every">
          <Select name="Back up every" value={String(c.backup_every_hours ?? 4)} onChange={set('backup_every_hours')}
            options={[['1', '1 hour'], ['2', '2 hours'], ['4', '4 hours'], ['8', '8 hours'], ['12', '12 hours'], ['0', 'Once a day']].map(([value, label]) => ({ value, label }))} />
        </Row>
        </>}
        {desktop && (
          <Row label="This PC">
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <b>{mode === 'main' ? 'Main PC (keeps the books)' : mode === 'client' ? 'Connected to the main PC' : mode === 'cloud' ? 'Copy of Stockwell Cloud, for working without internet' : ''}</b>
              <button className="btn small" onClick={changePc}>Change…</button>
            </div>
          </Row>
        )}
      </div>
      {cloud ? (
        <p className="hint">The books are kept on Cloudflare. Every save is stored at once, and a company can be rewound to any moment of the last 30 days.</p>
      ) : lite ? (
      <p className="hint">
        The books are kept on the main PC only. Backups are made there, also when Stockwell Lite closes, and each copy is checked.
        Choose a pen drive or a second disk as the backup folder, and take the pen drive home once a week.
        {!onMain && ' The folders are on the main PC; change them there.'}
      </p>
      ) : (
      <p className="hint">
        Backups are made on the main PC, also when Stockwell closes, and each copy is checked. For a free cloud copy, install
        Google Drive for desktop on the main PC and sign in with the firm's Gmail: Stockwell puts a copy in its folder and Google Drive uploads it.
        {!onMain && ' The folders are on the main PC; change them there.'}
      </p>
      )}
      <p className="hint">
        The interest rate is three times the RBI bank rate under the MSMED Act; Stockwell uses it to show interest on late MSME bills.
        Odisha needs an e-Way Bill above ₹50,000 for movement inside the state, so keep that limit unless the rule changes.
      </p>
      <div className="actions">
        <button className="btn" onClick={() => nav.push({ name: 'users' })}>Users and passwords</button>
        <button className="btn primary go" onClick={save}>Accept (Ctrl+A)</button>
      </div>
    </div>
  );
}

// ---------------- Stockwell support and password requests (cloud) ----------------
/**
 * Who asked for a new password from the login page (no email to send a code to), and the Owner's switch for Stockwell
 * support: when on, support's console sees the logins' names and login times (never the books) and can switch a
 * login off, log it out or give it a new password when the firm asks.
 */
function SupportPanel({ owner, users }: { owner: boolean; users: any[] }) {
  const nav = useNav();
  const [s, setS] = useState<any>(null);
  const load = useCallback(() => api.get('/api/users-support').then(setS).catch(() => setS(null)), []);
  useEffect(() => { load(); }, [load, users]);
  if (!s || !s.own) return null;
  // A firm registered on Stockwell's front page: its company code is the name in its address (stockwell.NAME.workers.dev).
  const code = s.linked ? /^stockwell\.([a-z0-9-]+)\.workers\.dev$/.exec(location.hostname)?.[1] ?? '' : '';
  const toggle = async () => {
    const on = !s.on;
    if (!on && !(await confirmBox('Switch off Stockwell support\'s access to logins? Support will no longer see who logs in, and cannot give anyone a new password. You can switch it on again at any time.', { yes: 'Switch off', danger: true }))) return;
    try { await api.put('/api/users-support', { on }); nav.toast(on ? 'Stockwell support can help with logins' : 'Stockwell support\'s access to logins is off'); load(); } catch (e: any) { nav.toast(e.message, true); }
  };
  const done = async (name: string) => { try { await api.del(`/api/users-help/${encodeURIComponent(name)}`); load(); } catch (e: any) { nav.toast(e.message, true); } };
  return (
    <div className="panel" style={{ padding: 14, marginBottom: 14 }}>
      {s.help.map((h: any) => (
        <div key={h.name} className="hint" role="status" style={{ marginBottom: 8 }}>
          <b>{h.name}</b> asked for a new password on {new Date(h.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}. Use <b>Change password</b> below and tell them the new one.{' '}
          <button className="btn small" onClick={() => done(h.name)}>Done</button>
        </div>
      ))}
      <b>Stockwell support: {s.on ? 'can help with logins' : 'off'}</b>{' '}
      <span className="subtle">
        {s.on
          ? 'Support sees each login\'s name, role and login times (never the books), and can switch a login off, log it out or give it a new password when you ask.'
          : `Support cannot see or change your logins${s.by ? ` (switched off by ${s.by})` : ''}.`}
        {!s.mail && ' Forgotten passwords: connect the firm\'s Gmail in Alerts and add each person\'s email below, and they can reset it themselves with an emailed code.'}
      </span>{' '}
      {owner && <button className="btn small" onClick={toggle}>{s.on ? 'Switch off' : 'Switch on'}</button>}
      {code && <p className="subtle" style={{ margin: '8px 0 0' }}>Company code: <b>{code}</b>. Staff type it in "Log in to your company" on Stockwell's front page.</p>}
    </div>
  );
}

/** A new password, typed twice so a typo cannot lock the person out. null when they cancel. */
async function newPasswordTwice(label: string, toast: (m: string, bad?: boolean) => void): Promise<string | null> {
  for (;;) {
    const p = await promptBox(label, { secret: true });
    if (!p) return null;
    if (p.length < 6) { toast('A password must be at least 6 characters.', true); continue; }
    const again = await promptBox('Type the new password again', { secret: true });
    if (again === null) return null;
    if (again === p) return p;
    toast('The two passwords were not the same. Type them again.', true);
  }
}

/** Anyone logged in (a Billing operator too) changes their own password, with the current one. Stays logged in here. */
export async function changeMyPassword(nav: Nav): Promise<boolean> {
  const current = await promptBox('Your current password', { secret: true });
  if (!current) return false;
  const p = await newPasswordTwice('Your new password (at least 6 characters)', nav.toast);
  if (!p) return false;
  try {
    await api.put('/api/me/password', { current, password: p });
    nav.toast(isCloud() ? 'Password changed, in every company you log in to. Your other open logins have ended.' : 'Password changed. Your other open logins have ended.');
    return true;
  } catch (e: any) { nav.toast(e.message, true); return false; }
}

// ---------------- Users and passwords ----------------
export function UsersScreen({ active }: { active: boolean }) {
  const nav = useNav();
  const [users, setUsers] = useState<any[]>([]);
  const [n, setN] = useState({ name: '', role: 'operator', password: '' });
  useTitle('Users and Passwords');
  const load = useCallback(() => api.get('/api/users').then(setUsers).catch((e) => nav.toast(e.message, true)), []);
  useEffect(() => { if (active) load(); }, [active, load]);
  const first = users.length === 0;
  const create = useCallback(async () => {
    try {
      await api.post('/api/users', { ...n, role: first ? 'owner' : n.role });
      nav.toast(first ? `${n.name} is the Owner. Log in with this name from now on.` : `User ${n.name} added`);
      setN({ name: '', role: 'operator', password: '' });
      if (first) { setToken(null); location.reload(); } else load();
    } catch (e: any) { nav.toast(e.message, true); }
  }, [n, first, load]);
  useSave(create);
  const update = async (id: number, patch: any) => {
    try { await api.put(`/api/users/${id}`, patch); load(); nav.toast('Saved'); } catch (e: any) { nav.toast(e.message, true); }
  };
  const resetPassword = async (u: any) => {
    if (u.id === nav.user?.id) { if (await changeMyPassword(nav)) load(); return; }
    const p = await newPasswordTwice(`New password for ${u.name}${isCloud() ? ' (in every company they log in to)' : ''}`, nav.toast);
    if (p) update(u.id, { password: p });
  };
  const toggleActive = async (u: any) => {
    const every = isCloud() ? ' in every company of the firm where you look after their login' : '';
    if (u.active && !(await confirmBox(`Switch off ${u.name}'s login${every}? They are logged out now and cannot log in until it is switched on again.`, { yes: 'Switch off', danger: true }))) return;
    update(u.id, { active: !u.active });
  };
  const setEmail = async (u: any) => {
    const e = await promptBox(`Email for ${u.name}: a code is sent there if the password is forgotten (needs the firm's Gmail connected in Alerts). Leave it empty for none.`, { value: u.email ?? '' });
    if (e !== null) update(u.id, { email: e.trim() });
  };
  const switchOffTwoStep = async (u: any) => {
    if (await confirmBox(`Switch off two-step login for ${u.name}? Do this when the phone with the app is lost. ${u.name} logs in with the password alone until they turn it on again, and is logged out now.`, { yes: 'Switch off', danger: true })) {
      update(u.id, { twoStep: false });
    }
  };
  return (
    <div className="report">
      {!first && <TwoStepPanel onChange={load} />}
      {!first && isCloud() && <SupportPanel owner={isRealOwner(nav)} users={users} />}
      {first && (
        <div className="panel" style={{ padding: 14, marginBottom: 14 }}>
          <b>Logins are off.</b> <span className="subtle">Anyone who opens Stockwell can do everything. Make the Owner's login first; after that, Stockwell asks for a name and password when it opens.</span>
        </div>
      )}
      {!first && (
        <table className="r" style={{ marginBottom: 16 }}>
          <thead><tr><th>Name</th><th>Role</th><th>Status</th><th>Two-step login</th><th>Last login</th>{isCloud() && <th>Email for a forgotten password</th>}<th /></tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>{u.name}</td>
                <td>{ROLE_LABEL[u.role] ?? u.role}</td>
                <td>{u.active ? <span className="tag good">Active</span> : <span className="tag bad">Disabled</span>}</td>
                <td>{u.two_step ? <span className="tag good">On</span> : <span className="subtle">Off</span>}</td>
                <td title={u.last_login_at ? new Date(u.last_login_at).toLocaleString('en-IN') : ''}>{u.last_login_at ? new Date(u.last_login_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : <span className="subtle">Never</span>}</td>
                {isCloud() && <td>{u.email || <span className="subtle">None</span>}</td>}
                <td className="num">
                  {/* A Manager looks after Billing operators (and their own password); Owners' and other Managers' logins are the Owner's. */}
                  {(isRealOwner(nav) || u.role === 'operator' || u.id === nav.user?.id) && <>
                  <button className="btn small" onClick={() => resetPassword(u)}>Change password</button>{' '}
                  {isCloud() && <><button className="btn small" onClick={() => setEmail(u)}>{u.email ? 'Change email' : 'Add email'}</button>{' '}</>}
                  {!!u.two_step && <><button className="btn small" onClick={() => switchOffTwoStep(u)}>Switch off two-step</button>{' '}</>}
                  {u.id !== nav.user?.id && <button className="btn small" onClick={() => toggleActive(u)}>{u.active ? 'Disable' : 'Enable'}</button>}
                  {isRealOwner(nav) && u.id !== nav.user?.id && (
                    <select className="f small" aria-label={`Role of ${u.name}`} value={u.role} style={{ marginLeft: 6, width: 'auto' }}
                      onChange={async (e) => { const role = e.target.value; if (await confirmBox(`Make ${u.name} ${ROLE_LABEL[role]}? They are logged out and log in again with the new role.`)) update(u.id, { role }); }}>
                      {Object.entries(ROLE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                  )}
                  </>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="form" data-form style={{ margin: 0, maxWidth: 560 }}>
        <h2>{first ? 'Create the Owner login' : 'Add a user'}</h2>
        <Row label="Name"><Text name="User name" value={n.name} onChange={(v) => setN({ ...n, name: v })} autoFocus /></Row>
        {!first && (
          <Row label="Role">
            <Select name="Role" value={n.role} onChange={(v) => setN({ ...n, role: v })}
              options={isRealOwner(nav) ? [{ value: 'operator', label: 'Billing operator' }, { value: 'manager', label: 'Manager' }, { value: 'owner', label: 'Owner' }] : [{ value: 'operator', label: 'Billing operator' }]} />
          </Row>
        )}
        <Row label="Password"><PasswordField value={n.password} onChange={(v) => setN({ ...n, password: v })} /></Row>
        <ul className="steps">
          <li><b>Owner</b> can do everything, including making Owners and Managers.</li>
          <li><b>Manager</b> sees and manages everything in the books (every voucher, report, setting, import and backup) and adds Billing operators, but cannot change an Owner's or another Manager's login.</li>
          <li><b>Billing operator</b> does the day's work: sales, purchases, receipts, payments, notes and orders (today and the 3 days before), creates and alters parties and items, sets rates, marks cheques, and sees stock, outstandings, GST and sales reports. Cannot delete or cancel, enter older dates, change opening balances, or see profit, balance sheet, trial balance and the edit log.</li>
        </ul>
        <div className="actions"><button className="btn primary go" onClick={create}>Accept (Ctrl+A)</button></div>
      </div>
    </div>
  );
}

// ---------------- Two-step login (for the user who is logged in) ----------------
function TwoStepPanel({ onChange }: { onChange: () => void }) {
  const nav = useNav();
  const [state, setState] = useState<{ on: boolean; recoveryLeft: number } | null>(null);
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const load = useCallback(() => { onChange(); return api.get('/api/two-step').then(setState).catch(() => setState(null)); }, [onChange]);
  useEffect(() => { load(); }, [load]);
  if (!state && !codes) return null; // the main PC without a login: nothing to protect with a phone
  const start = async () => {
    try { setSetup(await api.post('/api/two-step/start')); setCode(''); } catch (e: any) { nav.toast(e.message, true); }
  };
  const confirm = async () => {
    try {
      const r = await api.post('/api/two-step/confirm', { code });
      setCodes(r.recoveryCodes); setSetup(null); load();
      nav.toast('Two-step login is on');
    } catch (e: any) { nav.toast(e.message, true); }
  };
  const off = async () => {
    const p = await promptBox('Your password, to switch off two-step login', { secret: true });
    if (!p) return;
    try { await api.post('/api/two-step/off', { password: p }); load(); nav.toast('Two-step login is off'); } catch (e: any) { nav.toast(e.message, true); }
  };
  const saveCodes = async () => {
    const where = await saveTextFile('Stockwell recovery codes.txt', `Stockwell recovery codes\nEach code logs you in once, in place of the phone app's code.\n\n${codes!.join('\n')}\n`);
    if (where) nav.toast(`Saved: ${where}`);
  };
  return (
    <div className="panel" style={{ padding: 14, marginBottom: 14, maxWidth: 720 }} data-two-step>
      <b>Your two-step login</b>{' '}
      {codes ? (
        <div>
          <p>Two-step login is on. Keep these <b>recovery codes</b> somewhere safe, away from the phone (print them or save them). Each one logs you in once if the phone is lost. They are shown only now.</p>
          <ol className="codes" aria-label="Recovery codes">{codes.map((c) => <li key={c}><code>{c}</code></li>)}</ol>
          <div className="actions"><button className="btn" onClick={saveCodes}>Save the codes</button><button className="btn primary" onClick={() => setCodes(null)}>I have kept them</button></div>
        </div>
      ) : setup ? (
        <div>
          <p>1. On your phone, open <b>Google Authenticator</b> or <b>Microsoft Authenticator</b> (free), tap <b>+</b> and scan this code.</p>
          <img src={setup.qr} alt="QR code for the phone app" width={180} height={180} style={{ background: '#fff', padding: 6 }} />
          <p className="hint">Cannot scan? Type this key in the app instead: <code aria-label="Setup key">{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</code></p>
          <p>2. Type the 6 digits the app now shows for Stockwell.</p>
          <div className="form" data-form style={{ margin: 0 }}>
            <Row label="Code"><Text name="Two-step code" value={code} onChange={setCode} autoFocus /></Row>
            <div className="actions"><button className="btn" onClick={() => setSetup(null)}>Cancel</button><button className="btn primary go" onClick={confirm}>Turn on</button></div>
          </div>
        </div>
      ) : state!.on ? (
        <span>
          <span className="tag good">On</span> <span className="subtle">Logging in asks for the code from your phone. {state!.recoveryLeft} recovery {state!.recoveryLeft === 1 ? 'code' : 'codes'} left.</span>{' '}
          <button className="btn small" onClick={off}>Switch off</button>
        </span>
      ) : (
        <span>
          <span className="subtle">Off. With it on, a stolen password alone cannot open the books: logging in also asks for a code from your phone.</span>{' '}
          <button className="btn small primary" onClick={start}>Turn on two-step login</button>
        </span>
      )}
    </div>
  );
}

function PasswordField({ value, onChange, name = 'Password' }: { value: string; onChange: (v: string) => void; name?: string }) {
  return (
    <input className="f" type="password" name={name} aria-label={name} value={value} autoComplete="off" onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (e.currentTarget.closest('[data-form]')?.querySelector('button.go') as HTMLElement)?.focus(); } }} />
  );
}

// ---------------- Login ----------------
export function LoginScreen({ onLogin, note, endpoint = '/api/login', title }: { onLogin: (user: any, reply: any) => void; note?: string; endpoint?: string; title?: string }) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  // Two-step login: after the right password, the code from the phone app.
  const [needCode, setNeedCode] = useState(false);
  const [err, setErr] = useState('');
  const submit = async () => {
    try {
      const r = await api.post(endpoint, { name, password, ...(needCode ? { code } : {}) });
      setToken(r.token ?? null);
      onLogin(r.user, r);
      // The office PC: this login cannot sign bills made without internet yet (src/server/offline.ts OFFLINE_NO_KEY).
      if (r.warning) toast.warning(r.warning, { duration: 20000 });
    } catch (e: any) {
      if (e.code === 'two-step') {
        // The first time this only means "now the code"; after that the code was wrong.
        setErr(needCode ? e.message : '');
        setNeedCode(true);
        setCode('');
        (document.querySelector('input[name="Code"]') as HTMLInputElement | null)?.focus();
      } else {
        setErr(e.message);
        setPassword('');
        setNeedCode(false);
        setCode('');
      }
    }
  };
  // Stockwell Cloud: a forgotten password (src/cloud/account.ts). An emailed code, or a request to the Owner.
  const cloudLogin = endpoint === '/api/cloud/login';
  const [forgot, setForgot] = useState<null | { step: 'name' | 'code' | 'asked'; message: string }>(null);
  const [fcode, setFcode] = useState('');
  const [p1, setP1] = useState('');
  const [p2, setP2] = useState('');
  const askCode = async () => {
    setErr('');
    if (!name.trim()) { setErr('Type your user name first.'); return; }
    try {
      const r = await api.post('/api/cloud/forgot', { name: name.trim() });
      setForgot({ step: r.sent === 'email' ? 'code' : 'asked', message: r.message });
      setFcode(''); setP1(''); setP2('');
    } catch (e: any) { setErr(e.message); }
  };
  const resetWithCode = async () => {
    setErr('');
    if (p1.length < 6) { setErr('The new password must be at least 6 characters.'); return; }
    if (p1 !== p2) { setErr('The two new passwords are not the same.'); return; }
    try {
      await api.post('/api/cloud/forgot/reset', { name: name.trim(), code: fcode.replace(/\s/g, ''), password: p1 });
      const r = await api.post(endpoint, { name: name.trim(), password: p1 });
      setToken(r.token ?? null);
      onLogin(r.user, r);
    } catch (e: any) {
      if (e.code === 'two-step') { setForgot(null); setPassword(p1); setNeedCode(true); setErr('Your new password is set. Now type the code from the phone app.'); return; }
      setErr(e.message);
    }
  };
  if (forgot) {
    return (
      <div className="login">
        <form className="login-card" onSubmit={(e) => { e.preventDefault(); if (forgot.step === 'name') askCode(); else if (forgot.step === 'code') resetWithCode(); else setForgot(null); }}>
          <div className="brand-big"><img src="./logo.svg" alt="" />Stockwell</div>
          <p className="login-title">Forgot your password?</p>
          {forgot.step === 'name' && <>
            <label>Name of user<input className="f" autoFocus value={name} onChange={(e) => setName(e.target.value)} aria-label="Name of user" autoComplete="username" /></label>
            <div className="err" role="alert">{err}</div>
            <button className="btn primary" type="submit">Get a new password</button>
            <p className="hint">If your login has an email address, a code is sent there. If not, your Owner is asked to give you a new password.</p>
          </>}
          {forgot.step === 'code' && <>
            <p className="hint" role="status">{forgot.message}</p>
            <label>Code from the email<input className="f" autoFocus value={fcode} onChange={(e) => setFcode(e.target.value)} aria-label="Code from the email" inputMode="numeric" autoComplete="one-time-code" maxLength={7} /></label>
            <label>New password<input className="f" type="password" value={p1} onChange={(e) => setP1(e.target.value)} aria-label="New password" autoComplete="new-password" /></label>
            <label>New password again<input className="f" type="password" value={p2} onChange={(e) => setP2(e.target.value)} aria-label="New password again" autoComplete="new-password" /></label>
            <div className="err" role="alert">{err}</div>
            <button className="btn primary" type="submit">Set the new password and log in</button>
            <p className="hint">No email? Look in Spam, or <button type="button" className="linkish" onClick={askCode}>send the code again</button>.</p>
          </>}
          {forgot.step === 'asked' && <>
            <p className="hint" role="status">{forgot.message}</p>
            <button className="btn primary" type="submit" autoFocus>Back to the login</button>
          </>}
          {forgot.step !== 'asked' && <p className="hint"><button type="button" className="linkish" onClick={() => { setForgot(null); setErr(''); }}>Back to the login</button></p>}
        </form>
      </div>
    );
  }
  return (
    <div className="login">
      <form className="login-card" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="brand-big"><img src="./logo.svg" alt="" />Stockwell</div>
        {title && <p className="login-title">{title}</p>}
        {note && <p className="hint" role="status">{note}</p>}
        <label>Name of user<input className="f" autoFocus value={name} onChange={(e) => { setName(e.target.value); setNeedCode(false); }} aria-label="Name of user" autoComplete="username" /></label>
        <label>Password<input className="f" type="password" value={password} onChange={(e) => { setPassword(e.target.value); setNeedCode(false); }} aria-label="Password" autoComplete="current-password" /></label>
        {needCode && (
          <label>Code from the phone app
            <input className="f" name="Code" autoFocus value={code} onChange={(e) => setCode(e.target.value)} aria-label="Code from the phone app"
              inputMode="text" autoComplete="one-time-code" maxLength={12} placeholder="6 digits, or a recovery code" />
          </label>
        )}
        <div className="err" role="alert">{err}</div>
        <button className="btn primary" type="submit">Log in</button>
        <p className="hint">{needCode
          ? 'Open Google Authenticator (or the app you set up) and type the 6 digits shown for Stockwell. Lost the phone? Type one of your recovery codes, or ask another Owner to switch off your two-step login.'
          : cloudLogin ? null : 'Forgot your password? Ask the Owner to set a new one in Company settings → Users and passwords.'}</p>
        {cloudLogin && !needCode && <p className="hint"><button type="button" className="linkish" onClick={() => { setErr(''); setForgot({ step: 'name', message: '' }); }}>Forgot password?</button></p>}
      </form>
    </div>
  );
}

// ---------------- GST ----------------
const monthOf = (d: string) => d.slice(0, 7);
const monthLabel = (p: string) => new Date(`${p}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
const shiftMonth = (p: string, by: number) => {
  const d = new Date(`${p}-01T00:00:00`);
  d.setMonth(d.getMonth() + by);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

export function GstScreen({ active }: { active: boolean }) {
  const nav = useNav();
  // Returns are usually filed for the month that just ended.
  const [period, setPeriod] = useState(shiftMonth(monthOf(nav.workDate), -1));
  const [tab, setTab] = useState<'gstr1' | 'gstr3b' | 'ewb'>('gstr1');
  const [g1, setG1] = useState<any>(null);
  const [g3, setG3] = useState<any>(null);
  const [ewb, setEwb] = useState<any[]>([]);
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  // QRMP (quarterly filing): the last month of a quarter files GSTR-1 and GSTR-3B for the whole quarter;
  // the first two months only have the optional IFF for B2B bills.
  const quarterly = nav.company.gst_filing === 'quarterly';
  const mm = Number(period.slice(5, 7));
  const quarterEnd = [3, 6, 9, 12].includes(mm);
  const qStart = shiftMonth(period, -((mm - 1) % 3));
  const iff = quarterly && !quarterEnd;
  const range = quarterly && quarterEnd ? `period=${qStart}&toPeriod=${period}` : `period=${period}`;
  useTitle(`GST Returns · ${quarterly && quarterEnd ? `${monthLabel(qStart)} to ${monthLabel(period)}` : monthLabel(period)}${iff ? ' (IFF)' : ''}`);

  const load = useCallback(async () => {
    const from = `${period}-01`;
    const to = `${shiftMonth(period, 1)}-01`;
    const [a, b, c] = await Promise.all([
      api.get(`/api/gst/gstr1?${range}${iff ? '&iff=1' : ''}`),
      api.get(`/api/gst/gstr3b?${range}`),
      api.get(`/api/gst/eway-candidates?from=${from}&to=${to}&all=1`),
    ]);
    setG1(a); setG3(b);
    const pending = c.filter((v: any) => v.date < to);
    setEwb(pending);
    setChosen(new Set(pending.filter((v: any) => !v.ewb_no).map((v: any) => v.id)));
  }, [period, range, iff]);
  const booksVersion = useBooksVersion();
  useEffect(() => { if (active) load().catch((e) => nav.toast(e.message, true)); }, [active, load, booksVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  // GSTR-1 on screen: each table of the return, and under an opened table the bills in it.
  const [openSec, setOpenSec] = useState<string | null>(null);
  const [sel, setSel] = useState(0);
  type G1Row = { kind: 'sec'; sec: any } | { kind: 'vch'; v: any };
  const g1Rows: G1Row[] = [];
  for (const sec of g1?.sections ?? []) {
    g1Rows.push({ kind: 'sec', sec });
    if (openSec === sec.key) for (const v of sec.vouchers) g1Rows.push({ kind: 'vch', v });
  }
  if (g1?.cancelled?.length) {
    const sec = { key: 'cancelled', label: 'Cancelled bills (not in the return; counted in documents issued)', count: g1.cancelled.length, vouchers: g1.cancelled };
    g1Rows.push({ kind: 'sec', sec });
    if (openSec === 'cancelled') for (const v of sec.vouchers) g1Rows.push({ kind: 'vch', v });
  }
  const openRow = (r: G1Row | undefined) => {
    if (!r) return;
    if (r.kind === 'sec') setOpenSec((k) => (k === r.sec.key ? null : r.sec.key));
    else nav.push({ name: 'voucher', props: { type: r.v.type, id: r.v.id } });
  };
  useEffect(() => { setSel(0); setOpenSec(null); }, [period, tab]);
  useEffect(() => { document.querySelector('.main > div:not([style*="none"]) tr.sel')?.scrollIntoView?.({ block: 'nearest' }); }, [sel]);

  const saveGstr1 = async () => {
    if (g1.missingGstin) { nav.toast('Add the company GSTIN first (F3).', true); return; }
    if (!g1.sections?.length && !g1.cancelled?.length && !(await confirmBox(`There are no sales bills or credit notes in ${monthLabel(period)}. Save an empty (nil) file anyway?`, { yes: 'Save', no: 'Cancel' }))) return;
    const where = await saveTextFile(`${iff ? 'IFF' : 'GSTR1'}_${nav.company.gstin}_${period.replace('-', '')}.json`, JSON.stringify(g1.json, null, 1));
    if (where) nav.toast(`GSTR-1 file saved: ${where}`);
  };
  const saveEwb = async () => {
    if (!chosen.size) { nav.toast('Tick at least one bill.', true); return; }
    try {
      const json = await api.post('/api/gst/eway-json', { ids: [...chosen] });
      const where = await saveTextFile(`EWB_${period.replace('-', '')}_${chosen.size}bills.json`, JSON.stringify(json, null, 1));
      if (where) nav.toast(`e-Way Bill file saved: ${where}`);
    } catch (e: any) { nav.toast(e.message, true); }
  };
  const setEwbNo = async (id: number, ewbNo: string) => {
    try { await api.put(`/api/vouchers/${id}/ewb`, { ewbNo }); load(); } catch (e: any) { nav.toast(e.message, true); }
  };

  useKeyBar([
    { key: 'Alt+F2', label: 'Earlier month', run: () => setPeriod((p) => shiftMonth(p, -1)) },
    { key: 'Shift+F2', label: 'Next month', run: () => setPeriod((p) => shiftMonth(p, 1)) },
    { key: '1', label: 'GSTR-1', run: () => setTab('gstr1') },
    { key: '3', label: 'GSTR-3B', run: () => setTab('gstr3b') },
    { key: 'E', label: 'e-Way Bills', run: () => setTab('ewb') },
    { key: 'Ctrl+E', label: 'Export file', run: () => (tab === 'ewb' ? saveEwb() : saveGstr1()) },
  ], [tab, g1, chosen, period]);
  useScreenKeys((e) => {
    if (e.target instanceof HTMLInputElement) return false;
    // Plain F2 stays the working date, as everywhere else; Alt+F2 and Shift+F2 (key bar) change the month.
    if (tab === 'gstr1' && !e.ctrlKey && !e.altKey) {
      if (e.key === 'ArrowDown') { setSel((x) => Math.min(x + 1, g1Rows.length - 1)); return true; }
      if (e.key === 'ArrowUp') { setSel((x) => Math.max(x - 1, 0)); return true; }
      if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) { openRow(g1Rows[sel]); return true; }
    }
    if (e.key === '1') { setTab('gstr1'); return true; }
    if (e.key === '3') { setTab('gstr3b'); return true; }
    if (e.key.toLowerCase() === 'e' && !e.ctrlKey) { setTab('ewb'); return true; }
    if (e.ctrlKey && e.key.toLowerCase() === 'e') { tab === 'ewb' ? saveEwb() : saveGstr1(); return true; }
    return false;
  });

  const rs = (p: number) => formatINR(p);
  return (
    <div className="report">
      <div className="toolbar">
        <button className="btn small" onClick={() => setPeriod(shiftMonth(period, -1))}>‹</button>
        <b style={{ minWidth: 130, textAlign: 'center' }}>{monthLabel(period)}</b>
        <button className="btn small" onClick={() => setPeriod(shiftMonth(period, 1))}>›</button>
        <div className="tabs" role="tablist">
          {([['gstr1', 'GSTR-1 (sales)'], ['gstr3b', 'GSTR-3B (tax to pay)'], ['ewb', `e-Way Bills${ewb.filter((v) => !v.ewb_no).length ? ` · ${ewb.filter((v) => !v.ewb_no).length} due` : ''}`]] as const).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>
          ))}
        </div>
      </div>

      {quarterly && <p className="hint" style={{ margin: '6px 0' }}>{iff
        ? 'Quarterly filing (QRMP): this month has only the optional IFF for bills to registered shops. Pay this month\'s tax with PMT-06 by the 25th; GSTR-3B is filed after the quarter.'
        : `Quarterly filing (QRMP): GSTR-1 and GSTR-3B below cover ${monthLabel(qStart)} to ${monthLabel(period)}.`}</p>}
      {tab === 'gstr1' && g1 && (
        <>
          <div className="cards">
            <div className="card"><div className="subtle">Sales bills</div><div className="v">{g1.summary.invoices}</div></div>
            <div className="card"><div className="subtle">To GST-registered shops (B2B)</div><div className="v">{g1.summary.b2b}</div></div>
            <div className="card"><div className="subtle">Credit notes</div><div className="v">{g1.summary.creditNotes}</div></div>
            <div className="card"><div className="subtle">Taxable value</div><div className="v">₹{rs(g1.summary.taxable)}</div></div>
          </div>
          {g1.missingGstin && <p className="tag bad">The company GSTIN is missing. Press F3 to add it before making the file.</p>}
          {g1.problems?.length > 0 && (
            <div className="panel" style={{ padding: 12, marginTop: 10 }} role="alert">
              <b>Fix these before uploading:</b>
              <ul className="steps">{g1.problems.slice(0, 20).map((p: string) => <li key={p}>{p}</li>)}</ul>
            </div>
          )}
          <table className="r" aria-label="GSTR-1 tables">
            <thead><tr><th>Table</th><th className="num">Vouchers</th><th className="num">Taxable value</th><th className="num">IGST</th><th className="num">CGST</th><th className="num">SGST</th><th className="num">Total tax</th></tr></thead>
            <tbody>
              {g1Rows.map((r, i) => (r.kind === 'sec' ? (
                <tr key={r.sec.key} className={`click group ${i === sel ? 'sel' : ''}`} onClick={() => { setSel(i); openRow(r); }}>
                  <td>{openSec === r.sec.key ? '▾' : '▸'} {r.sec.label}</td><td className="num">{r.sec.count}</td>
                  {r.sec.key === 'cancelled' ? <td colSpan={5} /> : <><td className="num">{rs(r.sec.taxable)}</td><td className="num">{rs(r.sec.igst)}</td><td className="num">{rs(r.sec.cgst)}</td><td className="num">{rs(r.sec.sgst)}</td><td className="num">{rs(r.sec.igst + r.sec.cgst + r.sec.sgst)}</td></>}
                </tr>
              ) : (
                <tr key={`v${r.v.id}-${i}`} className={`click sub ${i === sel ? 'sel' : ''}`} onClick={() => setSel(i)} onDoubleClick={() => openRow(r)}>
                  <td style={{ paddingLeft: 26 }}>{shortDate(r.v.date)} · {r.v.number} · {r.v.party}{r.v.gstin ? ` · ${r.v.gstin}` : ''}</td><td />
                  {r.v.taxable === undefined ? <td colSpan={5} /> : <><td className="num">{rs(r.v.taxable)}</td><td className="num">{rs(r.v.igst)}</td><td className="num">{rs(r.v.cgst)}</td><td className="num">{rs(r.v.sgst)}</td><td className="num">{rs(r.v.igst + r.v.cgst + r.v.sgst)}</td></>}
                </tr>
              )))}
            </tbody>
          </table>
          {!g1Rows.length && <div className="empty-state">No sales bills or credit notes in {monthLabel(period)}.</div>}
          {g1Rows.length > 0 && <p className="hint">Enter opens a table to show its bills; Enter on a bill opens it.</p>}
          {(g1.json.hsn?.hsn_b2b || g1.json.hsn?.hsn_b2c) && (
            <table className="r" style={{ marginTop: 12 }} aria-label="HSN summary">
              <thead><tr><th>HSN summary (table 12)</th><th>Description</th><th>UQC</th><th className="num">Quantity</th><th className="num">Rate %</th><th className="num">Taxable value</th><th className="num">IGST</th><th className="num">CGST</th><th className="num">SGST</th></tr></thead>
              <tbody>
                {([['hsn_b2b', 'B2B'], ['hsn_b2c', 'B2C']] as const).flatMap(([k, label]) => (g1.json.hsn[k] ?? []).map((h: any) => (
                  <tr key={`${k}-${h.num}`}><td>{h.hsn_sc} <span className="subtle">{label}</span></td><td>{h.desc}</td><td>{h.uqc}</td><td className="num">{h.qty}</td><td className="num">{h.rt}</td>
                    <td className="num">{rs(Math.round(h.txval * 100))}</td><td className="num">{rs(Math.round(h.iamt * 100))}</td><td className="num">{rs(Math.round(h.camt * 100))}</td><td className="num">{rs(Math.round(h.samt * 100))}</td></tr>
                )))}
              </tbody>
            </table>
          )}
          {g1.json.doc_issue?.doc_det?.length > 0 && (
            <table className="r" style={{ marginTop: 12 }} aria-label="Documents issued">
              <thead><tr><th>Documents issued (table 13)</th><th>From</th><th>To</th><th className="num">Total</th><th className="num">Cancelled</th><th className="num">Net issued</th></tr></thead>
              <tbody>
                {g1.json.doc_issue.doc_det.flatMap((d: any) => d.docs.map((x: any) => (
                  <tr key={`${d.doc_num}-${x.num}`}><td>{d.doc_num === 1 ? 'Invoices for outward supply' : 'Credit notes'}</td><td>{x.from}</td><td>{x.to}</td><td className="num">{x.totnum}</td><td className="num">{x.cancel}</td><td className="num">{x.net_issue}</td></tr>
                )))}
              </tbody>
            </table>
          )}
          <div className="actions" style={{ justifyContent: 'flex-start' }}>
            <button className="btn primary" onClick={saveGstr1}>Save GSTR-1 file (Ctrl+E)</button>
          </div>
          <div className="panel" style={{ marginTop: 14, padding: '4px 14px 12px' }}>
            <h3 style={{ padding: '10px 0' }}>How to file it (free, about 5 minutes)</h3>
            <ol className="steps">
              <li>Open the GST portal and log in. <button className="btn small" onClick={() => openExternal('https://services.gst.gov.in/services/login')}>Open GST portal</button></li>
              <li>Go to Returns Dashboard, choose {monthLabel(period)}, then GSTR-1 → Prepare Offline.</li>
              <li>Under Upload, choose the file you just saved and wait for "Processed".</li>
              <li>Go back to GSTR-1 → Prepare Online, check the totals match the cards above, then Generate Summary and File with EVC or DSC.</li>
            </ol>
          </div>
        </>
      )}

      {tab === 'gstr3b' && g3 && (
        <>
          <table className="r">
            <thead><tr><th>Section</th><th className="num">Taxable value</th><th className="num">IGST</th><th className="num">CGST</th><th className="num">SGST</th></tr></thead>
            <tbody>
              <tr><td>3.1(a) Outward taxable supplies</td><td className="num">{rs(g3.outward.taxable)}</td><td className="num">{rs(g3.outward.igst)}</td><td className="num">{rs(g3.outward.cgst)}</td><td className="num">{rs(g3.outward.sgst)}</td></tr>
              <tr><td>3.1(c) Nil-rated and exempt supplies</td><td className="num">{rs(g3.nilExempt.taxable)}</td><td /><td /><td /></tr>
              {g3.nonGst.taxable !== 0 && <tr><td>3.1(e) Non-GST supplies</td><td className="num">{rs(g3.nonGst.taxable)}</td><td /><td /><td /></tr>}
              <tr><td>4(A)(5) Input tax credit (from registered suppliers, per books)</td><td className="num">{rs(g3.itc.taxable)}</td><td className="num">{rs(g3.itc.igst)}</td><td className="num">{rs(g3.itc.cgst)}</td><td className="num">{rs(g3.itc.sgst)}</td></tr>
              <tr><td>5. Exempt and nil-rated purchases (inter-state / intra-state)</td><td className="num">{rs(g3.inwardExempt.inter)} / {rs(g3.inwardExempt.intra)}</td><td /><td /><td /></tr>
              {g3.broughtForward && (g3.broughtForward.igst || g3.broughtForward.cgst || g3.broughtForward.sgst) ? <tr><td>Credit brought forward from earlier months (per books)</td><td /><td className="num">{rs(g3.broughtForward.igst)}</td><td className="num">{rs(g3.broughtForward.cgst)}</td><td className="num">{rs(g3.broughtForward.sgst)}</td></tr> : null}
              <tr className="total"><td>Cash to pay after using credit (Rule 88A order)</td><td /><td className="num">{rs(g3.payable.igst)}</td><td className="num">{rs(g3.payable.cgst)}</td><td className="num">{rs(g3.payable.sgst)}</td></tr>
              <tr><td>Credit carried forward</td><td /><td className="num">{rs(g3.carryForward.igst)}</td><td className="num">{rs(g3.carryForward.cgst)}</td><td className="num">{rs(g3.carryForward.sgst)}</td></tr>
            </tbody>
          </table>
          {g3.interStateB2C.length > 0 && (
            <table className="r" style={{ marginTop: 12 }}>
              <thead><tr><th>3.2 Inter-state supplies to unregistered persons · place of supply</th><th className="num">Taxable value</th><th className="num">IGST</th></tr></thead>
              <tbody>{g3.interStateB2C.map((x: any) => <tr key={x.pos}><td>{x.pos} {nav.meta.states[x.pos] ?? ''}</td><td className="num">{rs(x.taxable)}</td><td className="num">{rs(x.igst)}</td></tr>)}</tbody>
            </table>
          )}
          <p className="hint" style={{ marginTop: 10 }}>
            Type these figures into GSTR-3B on the portal. Before filing, match the input credit with GSTR-2B (and accept or reject invoices in IMS): only credit shown there can be claimed,
            so use the portal's figure if it is lower. Credit brought forward is read from the CGST, SGST and IGST ledgers; if the portal's electronic credit ledger shows less, pay the difference in cash. Set-off follows the legal order: IGST credit first, then CGST and SGST credit.
          </p>
        </>
      )}

      {tab === 'ewb' && (
        <>
          <p className="hint" style={{ marginTop: 0 }}>Sales bills above ₹{formatINR(nav.company.ewb_threshold)} this month. Tick the ones going out, save the file, and upload it on the e-Way Bill portal under e-Waybill → Generate Bulk.</p>
          <table className="r">
            <thead><tr><th /><th>Date</th><th>Bill no.</th><th>Party</th><th>Vehicle</th><th className="num">Value</th><th>EWB no.</th></tr></thead>
            <tbody>
              {ewb.map((v) => (
                <tr key={v.id}>
                  <td><input type="checkbox" aria-label={`Include ${v.number}`} checked={chosen.has(v.id)} onChange={(e) => { const s = new Set(chosen); e.target.checked ? s.add(v.id) : s.delete(v.id); setChosen(s); }} /></td>
                  <td>{shortDate(v.date)}</td><td>{v.number}</td><td>{v.party_name}</td>
                  <td>{v.vehicle_no || <span className="tag warn">add in bill</span>}</td>
                  <td className="num">{formatINR(v.total)}</td>
                  <td><EwbInput value={v.ewb_no} onSave={(no) => setEwbNo(v.id, no)} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          {!ewb.length && <div className="empty-state">No sales bill this month needs an e-Way Bill.</div>}
          <div className="actions" style={{ justifyContent: 'flex-start' }}>
            <button className="btn primary" onClick={saveEwb} disabled={!chosen.size}>Save e-Way Bill file ({chosen.size})</button>
            <button className="btn" onClick={() => openExternal('https://ewaybillgst.gov.in/')}>Open e-Way Bill portal</button>
          </div>
        </>
      )}
    </div>
  );
}

function EwbInput({ value, onSave }: { value: string | null; onSave: (v: string) => void }) {
  const [v, setV] = useState(value ?? '');
  useEffect(() => setV(value ?? ''), [value]);
  return (
    <input className="f" style={{ width: 130 }} aria-label="EWB number" placeholder="12 digits" value={v}
      onChange={(e) => setV(e.target.value.replace(/\D/g, '').slice(0, 12))}
      onBlur={() => v !== (value ?? '') && onSave(v)}
      onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()} />
  );
}

// ---------------- Backup ----------------
const sizeText = (b: number) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

/** Stockwell Cloud: how much of Cloudflare's allowance the firm's companies use. */
function CloudUsage() {
  const [u, setU] = useState<any>(null);
  useEffect(() => { api.get('/api/usage').then(setU).catch(() => setU(null)); }, []);
  if (!u) return null;
  const pct = (a: number, b: number) => `${Math.min(100, (a / b) * 100).toFixed(a / b < 0.01 ? 2 : 0)}%`;
  return (
    <div style={{ marginTop: 18 }} data-usage>
      <div className="section-title" style={{ gridColumn: 'auto' }}>Usage</div>
      <p className="hint">Today: <b>{u.today.toLocaleString('en-IN')}</b> requests ({pct(u.today, u.free.requestsPerDay)} of Cloudflare's free 1,00,000 a day). Books: <b>{sizeText(u.bytes)}</b> ({pct(u.bytes, u.free.bytes)} of the free 5 GB).</p>
      <table className="r" aria-label="Usage by company">
        <thead><tr><th>Company</th><th className="num">Books</th><th className="num">Requests today</th><th className="num">Last 30 days</th></tr></thead>
        <tbody>{u.companies.map((c: any) => (
          <tr key={c.id}><td>{c.name}</td><td className="num">{sizeText(c.bytes)}</td><td className="num">{c.today.toLocaleString('en-IN')}</td>
            <td className="num">{c.days.reduce((t: number, d: any) => t + d.requests, 0).toLocaleString('en-IN')}</td></tr>
        ))}</tbody>
      </table>
    </div>
  );
}

/** Stockwell Cloud: keys that let the office PC keep an hourly copy of every company. */
function PcCopyKeys() {
  const nav = useNav();
  const [keys, setKeys] = useState<any[]>([]);
  const [shown, setShown] = useState<string | null>(null);
  const load = useCallback(() => api.get('/api/cloud-copy-keys').then(setKeys).catch(() => setKeys([])), []);
  useEffect(() => { load(); }, [load]);
  const make = async () => {
    const label = await promptBox('Which PC is this key for? (for example: Office main PC)', { value: 'Office main PC' });
    if (label === null) return;
    try { const r = await api.post('/api/cloud-copy-keys', { label }); setShown(r.key); load(); } catch (e: any) { nav.toast(e.message, true); }
  };
  const remove = async (k: any) => {
    if (!(await confirmBox(`Unlink "${k.label}"? That PC stops getting copies until it is linked again.`, { yes: 'Remove', danger: true }))) return;
    try { await api.del(`/api/cloud-copy-keys/${k.id}`); load(); nav.toast('PC unlinked'); } catch (e: any) { nav.toast(e.message, true); }
  };
  return (
    <div style={{ marginTop: 18 }} data-pc-copy>
      <div className="section-title" style={{ gridColumn: 'auto' }}>Office PCs (a copy every hour)</div>
      <p className="hint">Stockwell on the office PC can keep a copy of every company, fetched every hour, so the books are there even without the internet. Press <b>Link an office PC</b> and type the code it shows in the office PC's Stockwell. Each linked PC can only read copies, and can be removed here at any time.</p>
      {shown && (
        <div className="panel" style={{ padding: 10, marginBottom: 8 }} role="status">
          <b>The new key, shown only now:</b> <code aria-label="PC copy key" style={{ userSelect: 'all', wordBreak: 'break-all' }}>{shown}</code>{' '}
          <button className="btn small" onClick={() => navigator.clipboard?.writeText(shown).then(() => nav.toast('Copied'))}>Copy</button>{' '}
          <button className="btn small" onClick={() => setShown(null)}>Done</button>
        </div>
      )}
      {keys.length > 0 && (
        <table className="r" aria-label="PC copy keys" style={{ marginBottom: 8 }}>
          <thead><tr><th>PC</th><th>Linked</th><th>Last copy</th><th /></tr></thead>
          <tbody>{keys.map((k) => (
            <tr key={k.id}><td>{k.label}</td><td>{shortDate(k.created_at.slice(0, 10))}{k.made_by ? <span className="subtle"> by {k.made_by}</span> : null}</td><td>{k.last_used ? new Date(k.last_used).toLocaleString('en-IN') : <span className="subtle">Not yet</span>}</td>
              <td className="num"><button className="btn small" onClick={() => remove(k)}>Unlink</button></td></tr>
          ))}</tbody>
        </table>
      )}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <LinkOfficePc onCheck={load} />
        <button className="btn small linkish" onClick={make}>Make a key instead</button>
      </div>
    </div>
  );
}

/** The office PC: an hourly copy of every company from Stockwell Cloud. */
function CopyFromCloud() {
  const nav = useNav();
  const [v, setV] = useState<any>(null);
  const [f, setF] = useState({ url: '', key: '', dir: '', on: true });
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  const [useKey, setUseKey] = useState(false);
  const load = useCallback(() => api.get('/api/cloud-copy').then((x) => { setV(x); setF({ url: x.url, key: '', dir: x.dir, on: x.on || !x.url }); }).catch(() => setV(null)), []);
  useEffect(() => { load(); }, [load]);
  if (!v) return null; // a second PC: the copy is kept by the main PC
  const save = async () => {
    try { await api.put('/api/cloud-copy', f); nav.toast(f.on ? 'Saved. The first copy comes within a minute, then every hour.' : 'Saved. Copies are off.'); load(); } catch (e: any) { nav.toast(e.message, true); }
  };
  const link = async () => {
    setBusy(true);
    try {
      const r = await api.slow('/api/cloud-copy/link', { url: f.url, code }, 15);
      setCode('');
      nav.toast(r.last?.ok ? 'Linked. The first copy is here; it comes every hour now.' : 'Linked. Copies come every hour.');
    } catch (e: any) { nav.toast(e.message, true); } finally { setBusy(false); load(); }
  };
  const now = async () => {
    setBusy(true);
    try {
      const r = await api.slow('/api/cloud-copy/now', {}, 15);
      if (r.ok) nav.toast(`Copied ${r.companies.length} ${r.companies.length === 1 ? 'company' : 'companies'} from Stockwell Cloud`); else nav.toast(r.error ?? r.companies.find((c: any) => c.error)?.error ?? 'The copy did not finish.', true);
    } catch (e: any) { nav.toast(e.message, true); } finally { setBusy(false); load(); }
  };
  const last = v.last;
  return (
    <div data-copy-from-cloud>
      <div className="section-title" style={{ gridColumn: 'auto', marginTop: 16 }}>Copy from Stockwell Cloud</div>
      <p className="hint">In Stockwell Cloud open Backup → <b>Link an office PC</b>; type its web address and the 8-digit code it shows here, then press Link. This PC then fetches a copy of every company each hour and keeps the last 48, plus one a day for 60 days. If the internet is down, open one with Select Company → Bring in a Stockwell backup.</p>
      <div className="form" data-form style={{ margin: 0 }}>
        <Row label="Copy every hour"><Select name="Copy every hour" value={f.on ? 'yes' : 'no'} onChange={(x) => setF({ ...f, on: x === 'yes' })} options={[{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]} /></Row>
        <Row label="Cloud address"><Text name="Cloud address" value={f.url} onChange={(x) => setF({ ...f, url: x })} /></Row>
        {v.hasKey && !useKey ? (
          <Row label="Linked"><span className="tag good">Yes</span> <button className="btn small" onClick={() => setV({ ...v, hasKey: false })}>Link again with a new code</button></Row>
        ) : !useKey ? (
          <Row label="Link code">
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <input className="f" aria-label="Link code" inputMode="numeric" placeholder="8 digits from Stockwell Cloud" value={code} style={{ width: 200, letterSpacing: '.15em' }}
                onChange={(e) => setCode(e.target.value.replace(/[^\d ]/g, '').slice(0, 9))} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); link(); } }} />
              <button className="btn primary" disabled={busy || code.replace(/\D/g, '').length !== 8 || !f.url.trim()} onClick={link}>{busy ? 'Linking…' : 'Link'}</button>
              <button className="btn small linkish" onClick={() => setUseKey(true)}>Use a key instead</button>
            </div>
          </Row>
        ) : (
          <Row label="PC copy key"><input className="f" type="password" aria-label="PC copy key" value={f.key} placeholder={v.hasKey ? 'Saved (type a new one to change it)' : 'swc_…'} autoComplete="off" onChange={(e) => setF({ ...f, key: e.target.value })} /></Row>
        )}
        <Row label="Folder"><span>{f.dir || v.folder}</span>{desktop && <> <button className="btn small" onClick={async () => { const d = await desktop?.chooseFolder(); if (d) setF({ ...f, dir: d }); }}>Choose…</button></>}</Row>
        <div className="actions" style={{ justifyContent: 'flex-start' }}>
          <button className="btn primary" onClick={save}>Save</button>
          <button className="btn" disabled={busy || !v.hasKey} onClick={now}>{busy ? 'Copying…' : 'Copy now'}</button>
        </div>
      </div>
      {last && (
        <p className={last.ok ? 'hint' : 'tag bad'} style={last.ok ? {} : { display: 'block', padding: 8 }} role="status">
          {last.ok ? `Last copy ${new Date(last.at).toLocaleString('en-IN')}: ${last.companies.map((c: any) => `${c.name} (${c.vouchers} vouchers)`).join(', ')}.`
            : `Last try ${new Date(last.at).toLocaleString('en-IN')} did not finish: ${last.error ?? last.companies.filter((c: any) => c.error).map((c: any) => `${c.name}: ${c.error}`).join(' ')}`}
          {!last.ok && v.lastGood ? ` The last good copy is from ${new Date(v.lastGood).toLocaleString('en-IN')}.` : ''}
        </p>
      )}
    </div>
  );
}

/** Stockwell Cloud: nightly locked copies to Google Drive and GitHub, back up now, a restore drill, and a download. */
function CloudBackup() {
  const nav = useNav();
  const [st, setSt] = useState<any>(null);
  const [busy, setBusy] = useState('');
  const [pc, setPc] = useState<{ copied: boolean; last: string; label: string } | null>(null);
  const load = useCallback(() => {
    api.get('/api/backup/setup').then((r) => setPc(r.pc)).catch(() => setPc(null));
    return api.get('/api/backup/status').then(setSt).catch((e) => nav.toast(e.message, true));
  }, []);
  useEffect(() => { load(); }, [load]);
  const run = async (drill: boolean) => {
    setBusy(drill ? 'drill' : 'now');
    try {
      const r = await api.slow('/api/backup', { drill }, 5);
      nav.toast(drill ? 'Backup done, and the restore drill brought the books back whole' : `Backup done (${r.places.map((p: any) => p.place).join(' and ')})`);
    } catch (e: any) { nav.toast(e.message, true); } finally { setBusy(''); load(); nav.refreshCompany(); }
  };
  const last = st?.runs?.[0];
  const placeName = (p: string) => (p === 'GitHub' ? 'an extra copy' : p);
  const connectDrive = async () => {
    setBusy('drive');
    try { const r = await api.post('/api/drive/start'); window.location.href = r.url; } catch (e: any) { nav.toast(e.message, true); setBusy(''); }
  };
  const disconnectDrive = async () => {
    if (!(await confirmBox(`Stop sending the nightly copy to Google Drive (${st.drive.email || 'the connected account'})? The copies already there stay.`, { yes: 'Disconnect', danger: true }))) return;
    try { await api.post('/api/drive/disconnect'); nav.toast('Google Drive disconnected'); load(); } catch (e: any) { nav.toast(e.message, true); }
  };
  const showKey = async () => {
    try {
      const r = await api.get('/api/backup/key');
      await confirmBox(`The backup key:\n\n${r.key}\n\nWrite it down and keep it safe, away from the computer. It is needed to open a nightly copy if the books on Cloudflare are ever lost. Anyone with it and a copy can read the books.`, { yes: 'I have written it down', no: 'Close' });
    } catch (e: any) { nav.toast(e.message, true); }
  };
  return (
    <div className="form" style={{ maxWidth: 720 }}>
      <h2>Backup</h2>
      <p className="hint">The books of {nav.company.name || 'this company'} are kept on Cloudflare, and every save is stored at once. Each night at 2 am a copy, locked with the firm's backup key, goes to {st?.places?.length ? <b>{st.places.map(placeName).join(' and ')}</b> : 'the backup places'}. Each copy is fetched back and checked; every Sunday it is also opened whole (a restore drill). The last 30 days are kept, and the 1st of every month for good.</p>
      <div className="section-title" style={{ gridColumn: 'auto' }}>Google Drive</div>
      {st?.drive?.connected ? (
        <Row label="Nightly copy goes to">
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="tag good">Connected</span><b>{st.drive.email || 'Google Drive'}</b>
            <span className="subtle">folder "Stockwell backups", since {new Date(st.drive.at).toLocaleDateString('en-IN')}</span>
            <button className="btn small" onClick={disconnectDrive}>Disconnect</button>
          </div>
        </Row>
      ) : st?.drive?.available ? (
        <>
          {st.drive.error && <p className="tag bad" style={{ display: 'block', padding: 8 }}>The last try to connect did not work: {st.drive.error}</p>}
          <p className="hint">Connect the firm's Google account once. Every night's copy then goes into a "Stockwell backups" folder in its Google Drive, where you can see it. Stockwell can only see the files it puts there, nothing else in the Drive.</p>
          <div className="actions" style={{ justifyContent: 'flex-start' }}><button className="btn primary" disabled={!!busy} onClick={connectDrive}>{busy === 'drive' ? 'Opening Google…' : 'Connect Google Drive'}</button></div>
        </>
      ) : st && (
        <p className="hint">Google Drive is optional and is not switched on for this Stockwell. The office PC's hourly copy keeps the books safe; "Download the books" below gives a copy at any time.</p>
      )}
      {st && !st.set_up && !pc?.copied && <p className="tag warn" style={{ display: 'block', padding: 8 }}>No copy of the books is kept outside Cloudflare yet. {st?.drive?.available ? 'Connect Google Drive above, or link' : 'Link'} the office PC (Backup setup steps below).</p>}
      <div><button className="btn small" onClick={() => nav.push({ name: 'backup-setup' })}>Backup setup steps (Google Drive and the office PC)</button></div>
      {(st?.problems ?? []).map((p: string) => <p key={p} className="tag bad" style={{ display: 'block', padding: 8 }}>{p}</p>)}
      <Row label="Last nightly backup">{nav.company.last_cloud_backup ? <b>{new Date(nav.company.last_cloud_backup).toLocaleString('en-IN')}</b> : <span className={`tag ${pc?.copied ? '' : 'warn'}`}>None yet</span>}</Row>
      <Row label="Office PC copy">{pc?.copied ? <span><b>{new Date(pc.last).toLocaleString('en-IN')}</b> <span className="subtle">on {pc.label}</span></span> : <span className="tag warn">Not linked yet</span>}</Row>
      {nav.company.backup_error && <p className="tag bad" style={{ display: 'block', padding: 8 }}>Last backup problem: {nav.company.backup_error}</p>}
      <div className="actions" style={{ justifyContent: 'flex-start' }}>
        <button className="btn primary go" disabled={!!busy || !st?.set_up} onClick={() => run(false)} autoFocus>{busy === 'now' ? 'Backing up…' : 'Back up now'}</button>
        <button className="btn" disabled={!!busy || !st?.set_up} onClick={() => run(true)}>{busy === 'drill' ? 'Backing up and checking…' : 'Back up and run a restore drill'}</button>
        <button className="btn" onClick={() => downloadFile('/api/backup/download', 'Stockwell books.swbk').then((n) => nav.toast(`Downloaded ${n}`)).catch((e) => nav.toast(e.message, true))}>Download the books (.swbk)</button>
        {isRealOwner(nav) && <button className="btn" onClick={showKey}>Show the backup key</button>}
      </div>
      {st && !st.set_up && <p className="hint">"Back up now" and the restore drill send a copy to Google Drive, so they work once Google Drive is connected.</p>}
      <p className="hint">The download is the whole company in one file, not locked: keep it safe. Stockwell on the office PC can open it (Companies → Bring in a Stockwell Cloud backup).</p>
      {st?.runs?.length > 0 && (
        <table className="r" style={{ marginTop: 12 }} aria-label="Recent backups">
          <thead><tr><th>When</th><th>How</th><th>Where</th><th className="num">Size</th><th>Result</th></tr></thead>
          <tbody>
            {st.runs.slice(0, 10).map((r: any) => (
              <tr key={r.at}>
                <td>{new Date(r.at).toLocaleString('en-IN')}</td>
                <td>{r.kind === 'nightly' ? 'Nightly' : 'Back up now'}{r.drill ? ' + drill' : ''}</td>
                <td>{(r.places ?? []).map((p: any) => <span key={p.place} className={`tag ${p.ok ? 'good' : 'bad'}`} title={p.error ?? ''} style={{ marginRight: 4 }}>{p.place === 'GitHub' ? 'Extra copy' : p.place}</span>)}</td>
                <td className="num">{r.bytes ? sizeText(r.bytes) : ''}</td>
                <td>{r.ok ? <span className="tag good">Checked</span> : <span className="tag bad" title={r.error ?? ''}>{r.error ?? r.places?.find((p: any) => !p.ok)?.error ?? r.drill?.error ?? 'Failed'}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {isRealOwner(nav) && <PcCopyKeys />}
      <CloudUsage />
      {last?.drill && <p className="hint">Last restore drill: {last.drill.ok ? `the copy from ${last.drill.place} came back whole (${last.drill.checked?.vouchers} vouchers, ${last.drill.checked?.ledgers} ledgers).` : last.drill.error}</p>}
    </div>
  );
}

export function BackupScreen() {
  const nav = useNav();
  const [dataDir, setDataDir] = useState<string>('');
  useEffect(() => { desktop?.connection().then((c) => setDataDir(c.dataDir ?? '')); }, []);
  const [last, setLast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useTitle('Backup');
  const run = useCallback(async () => {
    setBusy(true);
    try {
      const r = await api.post('/api/backup', {});
      setLast([r.local, r.cloud].filter(Boolean).join('  and  '));
      await nav.refreshCompany();
      if (r.errors.length) nav.toast(`Backup made, but: ${r.errors.join(' ')}`, true); else nav.toast(r.cloud ? 'Backup done, also in the cloud folder' : 'Backup done');
    } catch (e: any) { nav.toast(e.message, true); } finally { setBusy(false); }
  }, [nav]);
  const restore = useCallback(async () => {
    try {
      if (await desktop!.restore!(getToken(), getCompany())) {
        nav.toast('Backup restored');
        window.dispatchEvent(new Event('stockwell:changed'));
        await nav.refreshCompany();
      }
    } catch (e: any) { nav.toast(e.message?.replace(/^Error invoking remote method '\w+': (Error: )?/, '') ?? String(e), true); }
  }, []);
  const cloud = nav.meta?.host === 'cloud';
  const lite = nav.meta?.edition === 'lite';
  useKeyBar(cloud ? [] : [{ key: 'Ctrl+A', label: 'Back up now', run }], [run, cloud]);
  useScreenKeys((e) => { if (!cloud && e.ctrlKey && e.key.toLowerCase() === 'a') { run(); return true; } return false; });
  const dir = nav.company.backup_dir || nav.company.default_backup_dir;
  if (cloud) return <CloudBackup />;
  return (
    <div className="form" style={{ maxWidth: 640 }}>
      <h2>Backup</h2>
      <Row label="Backup folder">{dir ? <b>{dir}{nav.company.backup_subfolder ? `\\${nav.company.backup_subfolder}` : ''}</b> : <span className="tag warn">Not chosen. Set it in Company settings (F3).</span>}</Row>
      <Row label="Last backup">{nav.company.last_backup ? <b>{new Date(nav.company.last_backup).toLocaleString('en-IN')}</b> : <span className="tag warn">Never</span>}</Row>
      {!lite && <Row label="Cloud folder">{nav.company.cloud_backup_dir ? <b>{nav.company.cloud_backup_dir}</b> : <span className="tag warn">Not set. Set it in Company settings (F3).</span>}</Row>}
      {!lite && nav.company.cloud_backup_dir && <Row label="Last cloud backup">{nav.company.last_cloud_backup ? <b>{new Date(nav.company.last_cloud_backup).toLocaleString('en-IN')}</b> : <span className="tag warn">Never</span>}</Row>}
      {nav.company.backup_error && <p className="tag bad" style={{ display: 'block', padding: 8 }}>Last backup problem: {nav.company.backup_error}</p>}
      <p className="hint">Stockwell backs up by itself on the main PC {Number(nav.company.backup_every_hours) ? `every ${nav.company.backup_every_hours} hours` : 'once a day'} and when it closes. Each copy is checked after it is made. Each folder keeps the last 30 copies plus one per month for two years.
        {!nav.company.backup_dir && ` The copies are on this same hard disk now; choose a pen drive${lite ? ' or a second disk' : ' or a Google Drive folder'} in Company settings so a dead disk does not take the books with it.`}</p>
      <div className="actions" style={{ justifyContent: 'flex-start' }}>
        <button className="btn primary go" disabled={busy || !dir} onClick={run} autoFocus>{busy ? 'Backing up…' : 'Back up now (Ctrl+A)'}</button>
        {!dir && <button className="btn" onClick={() => nav.push({ name: 'company' })}>Open Company settings</button>}
      </div>
      {last && <p className="hint">Saved as <b>{last}</b></p>}
      {!lite && <>
      <CopyFromCloud />
      <div className="section-title" style={{ gridColumn: 'auto', marginTop: 16 }}>To move to Stockwell Cloud</div>
      <p className="hint">Saves this company's whole books as one file (.swbk). In Stockwell Cloud, an Owner brings it in from Select Company → Bring in a Stockwell backup. The file is not locked: keep it safe.</p>
      <div className="actions" style={{ justifyContent: 'flex-start' }}>
        <button className="btn" onClick={() => downloadFile('/api/backup/download', 'Stockwell books.swbk').then((n) => nav.toast(`Saved ${n} in Downloads`)).catch((e) => nav.toast(e.message, true))}>Save the books for Stockwell Cloud (.swbk)</button>
      </div>
      </>}
      <div className="section-title" style={{ gridColumn: 'auto', marginTop: 16 }}>To restore</div>
      {desktop?.restore ? (
        <>
          <p className="hint">Close Stockwell on the second PC first. Restoring replaces this company's books ({nav.company.name}) with the backup; other companies are not touched. The current books are kept as a safety copy in the data folder{dataDir ? <> (<b>{dataDir}</b>)</> : ''}, so nothing is lost.</p>
          <div className="actions" style={{ justifyContent: 'flex-start' }}><button className="btn danger" onClick={restore}>Restore from a backup…</button></div>
        </>
      ) : (
        <p className="hint">Restoring is done on the main PC: open this screen there.</p>
      )}
    </div>
  );
}

