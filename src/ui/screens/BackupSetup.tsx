// "Set up backups first": shown to the Owner after logging in to Stockwell Cloud until the books leave Cloudflare in
// two places: the firm's Google Drive every night, and the office PC every hour. The Owner can do it, or hand the job
// to the Managers (then it is asked of them instead). Esc leaves it for now; it is asked again at the next login.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { todayISO } from '../format';

/** Puts the question off on this computer until tomorrow. */
const putOff = () => { try { localStorage.setItem('stockwell-backup-setup-later', todayISO()); } catch { /* storage blocked */ } };
import { confirmBox, promptBox } from '../components/Dialog';
import { isRealOwner, useNav, useTitle } from '../nav';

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
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const load = useCallback(() => api.get<SetupState>('/api/backup/setup').then((x) => { setSt(x); setErr(''); }).catch((e) => setErr(e.message)), []);
  useEffect(() => { if (active) load(); }, [active, load]);

  const connectDrive = async () => {
    setBusy('drive');
    try { const r = await api.post('/api/drive/start'); window.location.href = r.url; } catch (e: any) { nav.toast(e.message, true); setBusy(''); }
  };
  const makeKey = async () => {
    const label = await promptBox('Which PC is this key for?', { value: 'Office main PC' });
    if (label === null) return;
    try { const r = await api.post('/api/cloud-copy-keys', { label }); setKey(r.key); load(); } catch (e: any) { nav.toast(e.message, true); }
  };
  const hand = async (to: 'manager' | null) => {
    if (to && !(await confirmBox('Hand the backup setup to the Managers? They are asked to do it when they log in, and may make the office PC\'s copy key. You can take it back here at any time.', { yes: 'Hand it over' }))) return;
    try {
      await api.post('/api/backup/setup', { hand: to });
      nav.toast(to ? 'Handed to the Managers. They are asked when they log in.' : 'You are doing the backup setup again.');
      if (to) nav.pop(); else load();
    } catch (e: any) { nav.toast(e.message, true); }
  };

  if (err) return <div className="empty-state" role="alert">{err}</div>;
  if (!st) return <div className="empty-state">Loading…</div>;
  const steps = (st.drive.connected ? 1 : 0) + (st.pc.copied ? 1 : 0);
  return (
    <div className="setup-wizard">
      <div className="setup-head">
        <h2>{st.done ? 'Backups are set up' : 'Set up backups first'}</h2>
        <p className="hint">
          The books live on Cloudflare. A copy also goes every night to the firm's Google Drive, and every hour to the office PC,
          so they are safe even if one place fails. This takes about five minutes, once.
        </p>
        <div className="setup-progress" aria-label={`${steps} of 2 done`}><span style={{ width: `${steps * 50}%` }} /></div>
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
            <p className="tag warn" style={{ display: 'block', padding: 8 }}>Waiting for Google's sign-in keys to be added to this Stockwell (a one-time step by whoever set it up). Until then, step 2 keeps the books safe.</p>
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
            <p className="hint">The Owner makes the office PC's key, or hands this setup to the Managers.</p>
          ) : (
            <>
              <ol className="steps">
                <li>Install Stockwell on the office PC (the same installer as before).</li>
                <li>Make a key here, then in the office PC's Stockwell open <b>Backup → Copy from Stockwell Cloud</b>.</li>
                <li>Type this web address and paste the key there, then press <b>Copy now</b>.</li>
              </ol>
              {key ? (
                <div className="panel setup-key" role="status">
                  <div className="hint">The key, shown only now:</div>
                  <code aria-label="PC copy key">{key}</code>
                  <div className="hint">Web address: <code>{location.origin}</code></div>
                  <button className="btn small" onClick={() => navigator.clipboard?.writeText(key).then(() => nav.toast('Key copied'))}>Copy the key</button>{' '}
                  <button className="btn small" onClick={load}>The PC has copied: check again</button>
                </div>
              ) : (
                <button className={`btn ${st.drive.connected || !st.drive.available ? 'primary' : ''}`} onClick={makeKey}>{st.pc.keys ? 'Make another key' : 'Make the office PC\'s key'}</button>
              )}
              {st.pc.keys > 0 && !key && <p className="hint">A key is made; waiting for the office PC's first copy. <button className="btn small" onClick={load}>Check again</button></p>}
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
