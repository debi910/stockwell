// Email alerts (Stockwell Cloud): payment reminders to each retailer and one morning summary for the firm, sent from
// the firm's own Gmail with an app password. Free (Gmail allows about 500 emails a day). Setting up is three steps on
// this screen: switch on Google's 2-Step Verification, make an app password, paste it. Stockwell checks it at once by
// sending a test email.
import { useCallback, useEffect, useState } from 'react';
import { api, openExternal } from '../api';
import { Row, Text, YesNo } from '../components/Field';
import { confirmBox } from '../components/Dialog';
import { isOwner, useNav, useTitle } from '../nav';
import { formatINR, paiseOf, rupeesText } from '../format';
import { Skeleton } from '../components/Skeleton';

const TWO_STEP_URL = 'https://myaccount.google.com/signinoptions/twosv';
const APP_PASSWORD_URL = 'https://myaccount.google.com/apppasswords';

interface Status {
  available: boolean; connected: boolean; address: string; at: string; by: string; error: string; sent_today: number; daily_cap: number;
  settings: { reminders: boolean; every: number; dueSoon: number; minDue: number; summary: boolean; summaryTo: string[] };
}

/** The Gmail connection: three short steps, then a test email. */
function ConnectGmail({ onDone }: { onDone: () => void }) {
  const nav = useNav();
  const [address, setAddress] = useState(nav.company.email && /@gmail\.com$/i.test(nav.company.email) ? nav.company.email : '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const letters = password.replace(/\s+/g, '').length;
  const connect = async () => {
    setBusy(true); setErr('');
    try {
      const r = await api.post('/api/email/account', { address, password });
      nav.toast(`Gmail connected. A test email went to ${r.test_to.join(', ')}.`);
      onDone();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="setup-wizard" style={{ margin: 0 }}>
      <div className="setup-head">
        <h2>Connect the firm's Gmail</h2>
        <p className="hint">Reminders go from the firm's own Gmail, so retailers see a name they know and can reply. It is free. Do this once, on a computer or phone signed in to that Gmail; it takes about three minutes.</p>
      </div>
      <section className="setup-step" aria-label="Step 1: 2-Step Verification">
        <div className="setup-num">1</div>
        <div className="setup-body">
          <h3>Switch on 2-Step Verification <span className="subtle">· skip if it is already on</span></h3>
          <p>Google asks for this before it gives an app password. Open the page, press <b>Turn on</b> and follow Google's steps (a code comes to the firm's phone).</p>
          <button className="btn" onClick={() => openExternal(TWO_STEP_URL)}>Open Google's 2-Step page</button>
        </div>
      </section>
      <section className="setup-step" aria-label="Step 2: App password">
        <div className="setup-num">2</div>
        <div className="setup-body">
          <h3>Make an app password</h3>
          <p>Open the page, type <b>Stockwell</b> as the name and press <b>Create</b>. Google shows 16 letters in four groups. Copy them.</p>
          <button className="btn" onClick={() => openExternal(APP_PASSWORD_URL)}>Open Google's app password page</button>
          <p className="hint">If the page says "not available", step 1 is not finished yet.</p>
        </div>
      </section>
      <section className="setup-step" aria-label="Step 3: Paste it here">
        <div className="setup-num">3</div>
        <div className="setup-body">
          <h3>Paste it here</h3>
          <div className="grid" style={{ gridTemplateColumns: '1fr' }}>
            <Row label="Gmail address"><Text name="Gmail address" value={address} onChange={setAddress} placeholder="knopff.accounts@gmail.com" autoFocus /></Row>
            <Row label="App password">
              <input className="f" name="App password" aria-label="App password" value={password} placeholder="abcd efgh ijkl mnop" autoComplete="off" spellCheck={false}
                onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') connect(); }} />
              <div className="hint">{letters ? `${letters} of 16 letters` : 'Spaces do not matter.'}</div>
            </Row>
          </div>
          {err && <p className="tag bad" role="alert" style={{ display: 'block', padding: 8 }}>{err}</p>}
          <button className="btn primary" disabled={busy || !address || letters < 16} onClick={connect}>{busy ? 'Checking with Google…' : 'Connect and send a test email'}</button>
          <p className="hint">Stockwell keeps the app password locked away and never shows it again. It can only send email; it cannot read the inbox. To stop it at any time, remove the app password on Google's page or press Disconnect here.</p>
        </div>
      </section>
    </div>
  );
}

export function EmailAlerts({ active }: { active: boolean }) {
  const nav = useNav();
  useTitle('Email alerts');
  const [st, setSt] = useState<Status | null>(null);
  const [err, setErr] = useState('');
  const [preview, setPreview] = useState<any>(null);
  const [log, setLog] = useState<any[]>([]);
  const [busy, setBusy] = useState('');
  const [f, setF] = useState<any>(null);
  const manage = isOwner(nav);
  const load = useCallback(async () => {
    try {
      const s = await api.get<Status>('/api/email/status');
      setSt(s); setErr('');
      setF({ reminders: s.settings.reminders, every: String(s.settings.every), dueSoon: String(s.settings.dueSoon), min: rupeesText(s.settings.minDue), summary: s.settings.summary, to: s.settings.summaryTo.join(', ') });
      if (s.connected && manage) {
        api.get('/api/email/preview').then(setPreview).catch(() => setPreview(null));
        api.get('/api/email/log?limit=50').then(setLog).catch(() => setLog([]));
      }
    } catch (e: any) { setErr(e.message); }
  }, [manage]);
  useEffect(() => { if (active) load(); }, [active, load]);

  if (err) return <div className="empty-state" role="alert">{err}</div>;
  if (!st || !f) return <Skeleton kind="form" />;
  if (!st.available) return <div className="empty-state">Email alerts are for the firm's own companies.</div>;
  if (!manage) return <div className="empty-state">{st.connected ? `Payment reminders go from ${st.address}. An Owner or Manager changes the email settings.` : 'An Owner or Manager connects the firm\'s Gmail here.'}</div>;
  if (!st.connected) return <div className="form" style={{ maxWidth: 760 }}><ConnectGmail onDone={load} /></div>;

  const save = async () => {
    setBusy('save');
    try {
      await api.put('/api/company', {
        email_reminders: f.reminders ? 1 : 0, email_remind_every: Number(f.every), email_due_soon: Number(f.dueSoon),
        email_min_due: paiseOf(Number(String(f.min).replace(/,/g, '')) || 0), email_summary: f.summary ? 1 : 0, email_summary_to: f.to,
      });
      await nav.refreshCompany();
      nav.toast('Email settings saved');
      load();
    } catch (e: any) { nav.toast(e.message, true); } finally { setBusy(''); }
  };
  const test = async () => {
    setBusy('test');
    try { const r = await api.post('/api/email/test'); nav.toast(`Test email sent to ${r.to.join(', ')}`); } catch (e: any) { nav.toast(e.message, true); } finally { setBusy(''); load(); }
  };
  const runNow = async () => {
    const n = preview?.send?.length ?? 0;
    if (!(await confirmBox(`Send today's emails now${f.reminders && n ? `: reminders to ${n} part${n === 1 ? 'y' : 'ies'}` : ''}${f.summary ? ', and the summary' : ''}? Anyone already emailed today is not emailed again.`, { yes: 'Send now' }))) return;
    setBusy('run');
    try {
      const r = await api.slow('/api/email/run', { summary: true }, 3);
      nav.toast(r.error ? r.error : `${r.sent} reminder${r.sent === 1 ? '' : 's'} sent${r.more ? '; the rest go in a minute' : ''}${r.summary === 'sent' ? ', and the summary' : ''}.`, !!r.error);
    } catch (e: any) { nav.toast(e.message, true); } finally { setBusy(''); load(); }
  };
  const disconnect = async () => {
    if (!(await confirmBox(`Stop sending email from ${st.address}? No reminders or summaries go until a Gmail is connected again. Also remove the app password on Google's page if it will not be used again.`, { yes: 'Disconnect', danger: true }))) return;
    try { await api.post('/api/email/disconnect'); nav.toast('Gmail disconnected'); load(); } catch (e: any) { nav.toast(e.message, true); }
  };
  const set = (k: string) => (v: any) => setF((x: any) => ({ ...x, [k]: v }));
  const KIND: Record<string, string> = { reminder: 'Morning reminder', manual: 'Reminder (button)', summary: 'Summary', test: 'Test' };

  return (
    <div className="form" style={{ maxWidth: 820 }}>
      <h2>Email alerts</h2>
      <Row label="Sending from">
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="tag good">Connected</span><b>{st.address}</b>
          <span className="subtle">{st.sent_today} sent today (up to {st.daily_cap} a day)</span>
          <button className="btn small" disabled={!!busy} onClick={test}>{busy === 'test' ? 'Sending…' : 'Send a test email'}</button>
          <button className="btn small" onClick={disconnect}>Disconnect</button>
        </div>
      </Row>
      {st.error && <p className="tag bad" role="alert" style={{ display: 'block', padding: 8 }}>Last problem: {st.error} If the app password was removed or changed, press Disconnect and connect again with a new one.</p>}

      <div className="section-title" style={{ gridColumn: 'auto' }}>Reminders to retailers <span className="subtle">· every morning about 7:30</span></div>
      <div className="grid">
        <Row label="Email reminders to retailers"><YesNo name="Email reminders" value={!!f.reminders} onChange={set('reminders')} /></Row>
        <Row label="Remind the same party every (days)"><Text name="Remind every" num value={f.every} onChange={set('every')} /></Row>
        <Row label="Also tell them before a bill falls due (days, 0 = no)"><Text name="Days before due" num value={f.dueSoon} onChange={set('dueSoon')} /></Row>
        <Row label="Only when they owe at least (₹)"><Text name="Smallest amount" num value={f.min} onChange={set('min')} /></Row>
      </div>
      <p className="hint">Each customer (Sundry Debtors) with an email address in their ledger gets one email listing their pending bills, what is overdue and how to pay (UPI and bank details from Company settings). Add addresses in Alter → Ledger → Email.</p>

      <div className="section-title" style={{ gridColumn: 'auto' }}>Morning summary for the firm</div>
      <div className="grid">
        <Row label="Send the summary"><YesNo name="Send the summary" value={!!f.summary} onChange={set('summary')} /></Row>
        <Row label="Send it to" wide><Text name="Summary to" value={f.to} onChange={set('to')} placeholder={`${st.address} (blank = the firm's Gmail)`} /></Row>
      </div>
      <p className="hint">One email: yesterday's sales and collections, what customers owe and who is late, which reminders went, parties with no email address, MSME suppliers to pay, low stock and backup problems.</p>
      <div className="actions" style={{ justifyContent: 'flex-start' }}>
        <button className="btn primary go" disabled={!!busy} onClick={save}>{busy === 'save' ? 'Saving…' : 'Save settings'}</button>
        <button className="btn" disabled={!!busy} onClick={runNow}>{busy === 'run' ? 'Sending…' : 'Send today\'s emails now'}</button>
      </div>

      {preview && (
        <>
          <div className="section-title" style={{ gridColumn: 'auto' }}>Who would get a reminder now</div>
          {preview.send.length ? (
            <table className="r" aria-label="Reminders due">
              <thead><tr><th>Party</th><th>Email</th><th className="num">Due</th><th className="num">Overdue</th><th className="num">Days late</th></tr></thead>
              <tbody>{preview.send.map((p: any) => <tr key={p.ledger_id}><td>{p.party}</td><td>{p.to.join(', ')}</td><td className="num">{formatINR(p.total)}</td><td className="num">{formatINR(p.overdue)}</td><td className="num">{p.maxDays || ''}</td></tr>)}</tbody>
            </table>
          ) : <p className="hint">Nobody at the moment{preview.recent ? ` (${preview.recent} reminded in the last ${st.settings.every} days)` : ''}.</p>}
          {preview.no_email.length > 0 && <p className="tag warn" style={{ display: 'block', padding: 8 }}>{preview.no_email.length} overdue part{preview.no_email.length === 1 ? 'y has' : 'ies have'} no email address: {preview.no_email.slice(0, 12).map((p: any) => p.party).join(', ')}{preview.no_email.length > 12 ? ', …' : ''}.</p>}
          {preview.sample && (
            <details>
              <summary>See the email {preview.sample.party} would get</summary>
              <p className="hint">Subject: <b>{preview.sample.subject}</b></p>
              <iframe title="Sample email" sandbox="" srcDoc={preview.sample.html} style={{ width: '100%', height: 420, border: '1px solid var(--line)', borderRadius: 8, background: '#fff' }} />
            </details>
          )}
        </>
      )}

      {log.length > 0 && (
        <>
          <div className="section-title" style={{ gridColumn: 'auto' }}>Emails sent</div>
          <table className="r" aria-label="Emails sent">
            <thead><tr><th>When</th><th>What</th><th>To</th><th>Result</th></tr></thead>
            <tbody>{log.map((e) => (
              <tr key={e.id}>
                <td>{new Date(e.at).toLocaleString('en-IN')}</td>
                <td>{KIND[e.kind] ?? e.kind}{e.party ? `: ${e.party}` : ''}</td>
                <td>{e.to_addr}</td>
                <td>{e.ok ? <span className="tag good">Sent</span> : <span className="tag bad" title={e.error}>{e.error || 'Failed'}</span>}</td>
              </tr>
            ))}</tbody>
          </table>
          <p className="hint">A wrong address can come back later as a "delivery failed" email in {st.address}'s inbox.</p>
        </>
      )}
    </div>
  );
}
