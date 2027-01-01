// "Set up backups first": shown to the Owner after logging in to Stockwell Cloud until the books leave Cloudflare in
// two places: the firm's Google Drive every night, and the office PC every hour. The Owner can do it, or hand the job
// to the Managers (then it is asked of them instead). Esc leaves it for now; it is asked again at the next login.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { WINDOWS_APP_URL } from '../../core/downloads';
import { todayISO } from '../format';

/** Puts the question off on this computer until tomorrow. */
const putOff = () => { try { localStorage.setItem('stockwell-backup-setup-later', todayISO()); } catch { /* storage blocked */ } };
import { confirmBox } from '../components/Dialog';
import { isRealOwner, useNav, useTitle } from '../nav';
import { Skeleton } from '../components/Skeleton';

interface SetupState {
  drive: { available: boolean; connected: boolean; email: string };
  pc: { keys: number; copied: boolean; last: string; label: string };
  handed: 'manager' | null; handed_by: string; done: boolean; ask: boolean; can_keys: boolean;
}

export function BackupSetup({ active }: { active: boolean }) {
  const nav = useNav();
  useTitle('Set up backups');
  const owner = isRealOwner(nav);
  const [st, setSt] = useState<SetupState | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const load = useCallback(() => api.get<SetupState>('/api/backup/setup').then((x) => { setSt(x); setErr(''); }).catch((e) => setErr(e.message)), []);
  useEffect(() => { if (active) load(); }, [active, load]);

  const connectDrive = async () => {
    setBusy('drive');
    try { const r = await api.post('/api/drive/start'); window.location.href = r.url; } catch (e: any) { nav.toast(e.message, true); setBusy(''); }
  };
  const hand = async (to: 'manager' | null) => {
    if (to && !(await confirmBox('Hand the backup setup to the Managers? They are asked to do it when they log in, and may link the office PC. You can take it back here at any time.', { yes: 'Hand it over' }))) return;
    try {
      await api.post('/api/backup/setup', { hand: to });
      nav.toast(to ? 'Handed to the Managers. They are asked when they log in.' : 'You are doing the backup setup again.');
      if (to) nav.pop(); else load();
    } catch (e: any) { nav.toast(e.message, true); }
  };

  if (err) return <div className="empty-state" role="alert">{err}</div>;
  if (!st) return <Skeleton kind="form" />;
  const steps = (st.drive.connected ? 1 : 0) + (st.pc.copied ? 1 : 0);
  return (
    <div className="setup-wizard">
      <div className="setup-head">
        <h2>{st.done ? 'Backups are set up' : 'Set up backups first'}</h2>
        <p className="hint">
          The books live on Cloudflare. A copy also goes every night to the firm's Google Drive, and every hour to the office PC,
          so they are safe even if one place fails. This takes about five minutes, once.
        </p>
        <div className="setup-progress" role="progressbar" aria-valuemin={0} aria-valuemax={2} aria-valuenow={steps} aria-label={`${steps} of 2 done`}><span style={{ width: `${steps * 50}%` }} /></div>
      </div>

      <section className={`setup-step ${st.drive.connected ? 'is-done' : ''}`} aria-label="Step 1: Google Drive">
        <div className="setup-num">{st.drive.connected ? '✓' : '1'}</div>
        <div className="setup-body">
          <h3>Google Drive <span className="subtle">· every night at 2 am</span></h3>
          {st.drive.connected ? (
            <p>Connected to <b>{st.drive.email || 'the firm\'s Google account'}</b>. Copies go into its "Stockwell backups" folder.</p>
          ) : st.drive.available ? (
            <>
              <p>Sign in with the firm's Google account. Stockwell can only see the files it puts there, nothing else in the Drive.</p>
              <button className="btn primary" disabled={!!busy} onClick={connectDrive}>{busy === 'drive' ? 'Opening Google…' : 'Connect Google Drive'}</button>
            </>
          ) : (
            <p className="hint">Optional, and not switched on for this Stockwell yet. Skip it: the office PC's copy in step 2 keeps the books safe.</p>
          )}
        </div>
      </section>

      <section className={`setup-step ${st.pc.copied ? 'is-done' : ''}`} aria-label="Step 2: Office PC">
        <div className="setup-num">{st.pc.copied ? '✓' : '2'}</div>
        <div className="setup-body">
          <h3>Office PC <span className="subtle">· every hour, works without internet</span></h3>
          {st.pc.copied ? (
            <p><b>{st.pc.label}</b> has a copy, last fetched {new Date(st.pc.last).toLocaleString('en-IN')}.</p>
          ) : !st.can_keys ? (
            <p className="hint">The Owner links the office PC, or hands this setup to the Managers.</p>
          ) : (
            <>
              <LinkOfficePc onCheck={load} primary={st.drive.connected || !st.drive.available} />
            </>
          )}
        </div>
      </section>

      <div className="setup-foot">
        {owner && !st.done && (st.handed === 'manager'
          ? <span className="hint">Handed to the Managers by {st.handed_by || 'an Owner'}. <button className="btn small" onClick={() => hand(null)}>Take it back</button></span>
          : <button className="btn" onClick={() => hand('manager')}>Hand this to a Manager</button>)}
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={() => { if (!st.done) putOff(); nav.pop(); }}>{st.done ? 'Done' : 'Remind me tomorrow'}</button>
      </div>
    </div>
  );
}

/**
 * Linking an office PC: an 8-digit code, good for 15 minutes and for one PC, to type in the office PC's Stockwell with
 * this web address. The PC gets its own copy key by itself; nobody copies a key. Checks every few seconds for the PC.
 */
export function LinkOfficePc({ onCheck, primary = true }: { onCheck: () => void; primary?: boolean }) {
  const nav = useNav();
  const [code, setCode] = useState<{ code: string; until: string } | null>(null);
  const make = async () => {
    try { setCode(await api.post('/api/copy-link')); } catch (e: any) { nav.toast(e.message, true); }
  };
  useEffect(() => {
    if (!code) return;
    const t = setInterval(onCheck, 4000);
    const end = setTimeout(() => setCode(null), Date.parse(code.until) - Date.now());
    return () => { clearInterval(t); clearTimeout(end); };
  }, [code, onCheck]);
  if (!code) return <button className={`btn ${primary ? 'primary' : ''}`} onClick={make}>Link an office PC</button>;
  return (
    <div className="panel link-code" role="status" ref={(el) => el?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })}>
      <ol className="steps">
        <li>On the office PC, install the Stockwell Windows app (<a className="link" href={WINDOWS_APP_URL} target="_blank" rel="noopener">download Stockwell-Setup.exe</a>) and open it.</li>
        <li>Choose <b>Use Stockwell Cloud</b> → <b>I have an 8-digit code instead</b>. Type this web address and the code, then press <b>Link this PC</b>.</li>
        <li className="hint">Stockwell already on that PC? Open <b>Backup</b> → <b>Copy from Stockwell Cloud</b> and press <b>Link</b>.</li>
      </ol>
      <div className="link-pair">
        <div><div className="hint">Web address</div><div className="link-addr" aria-label="Web address">{location.origin}</div></div>
        <div><div className="hint">Code</div><div className="link-digits" aria-label="Link code">{code.code.slice(0, 4)} {code.code.slice(4)}</div></div>
      </div>
      <div className="hint">Good for 15 minutes and one PC. Waiting for the office PC… this ticks by itself.</div>
    </div>
  );
}
