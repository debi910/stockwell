// The Windows app on Stockwell Cloud, working on the copy of the books kept on this PC (no internet): a note at the
// top saying so, how many new entries wait to go up, and, once the internet is back, a button to go back to the cloud.
import { useEffect, useState } from 'react';
import { api, desktop } from '../api';
import { formatINR } from '../../core/money';

interface Status {
  online: boolean; url: string; waiting: number; lastSync: string; lastError: string;
  recent: { n: number; kind: string; number?: string; name?: string; total?: number; user: string; at: string; state: string; cloudNumber?: string; error?: string }[];
}

const STATE: Record<string, string> = { waiting: 'Waiting for internet', sending: 'Sending…', sent: 'In Stockwell Cloud', kept: 'Kept in the cloud as optional: check it', failed: 'Not sent: enter it again' };

export function OfflineNote() {
  const [st, setSt] = useState<Status | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    let alive = true;
    const load = () => api.get<Status>('/api/offline/status').then((s) => { if (alive) setSt(s); }).catch(() => {});
    load();
    const t = setInterval(load, 8000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  // Esc closes the list (and only the list: the screen behind stays).
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); setOpen(false); } };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [open]);
  if (!st) return null;
  // A bill that took another number in the cloud (its printed number was used online meanwhile) needs a reprint.
  const renumbered = (r: Status['recent'][number]) => r.kind === 'voucher' && r.state === 'sent' && !!r.cloudNumber && !!r.number && r.cloudNumber !== r.number;
  const problems = st.recent.filter((r) => r.state === 'failed' || r.state === 'kept' || renumbered(r));
  const back = async () => {
    setBusy(true); setErr('');
    try { await desktop?.backToCloud?.(); } catch (e: any) { setErr(String(e.message ?? e).replace(/^Error invoking remote method '\w+': (Error: )?/, '')); } finally { setBusy(false); }
  };
  return (
    <>
      <button className={`offline-pill ${st.online ? 'is-back' : ''}`} onClick={() => setOpen(true)} title="What is waiting to go up to Stockwell Cloud">
        <span className="dot" aria-hidden="true" />
        {st.online ? 'Internet is back' : 'No internet: working on this PC'}
        {st.waiting > 0 && <span className="count">{st.waiting} to send</span>}
        {problems.length > 0 && <span className="count bad">{problems.length} to check</span>}
      </button>
      {open && (
        <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal offline-box" role="dialog" aria-label="Working without internet">
            <h3>{st.online ? 'The internet is back' : 'Working without internet'}</h3>
            <p className="hint">
              {st.online
                ? 'What was made on this PC goes up to Stockwell Cloud by itself. Continue on the cloud when you are ready: everyone then sees the same books.'
                : 'These are the books as they were in Stockwell Cloud a few minutes before the internet went. New bills, receipts and other vouchers, and new parties and items, can be made here. They go up to Stockwell Cloud by themselves when the internet is back. Bills made here carry on the same number series as Stockwell Cloud. Bill on one office PC at a time while the internet is down: if a number gets used twice, the later bill takes the next free number when it goes up, and is shown here to reprint. Changing older entries and settings waits for the internet.'}
            </p>
            {st.recent.length > 0 && (
              <table className="r" style={{ width: '100%', marginTop: 8 }}>
                <thead><tr><th>Entry</th><th>Party</th><th className="num">Amount</th><th>By</th><th>Now</th></tr></thead>
                <tbody>{st.recent.slice(0, 15).map((r) => (
                  <tr key={r.n}>
                    <td style={{ whiteSpace: 'nowrap' }}>{r.kind === 'voucher' ? r.number : r.kind === 'ledger' ? 'New party' : 'New item'}</td>
                    <td>{r.name ?? ''}</td>
                    <td className="num">{r.total ? formatINR(r.total) : ''}</td>
                    <td>{r.user}</td>
                    <td className={r.state === 'failed' || r.state === 'kept' || renumbered(r) ? 'bad' : ''} title={r.error ?? ''}>
                      {renumbered(r) ? `In Stockwell Cloud as ${r.cloudNumber}, as ${r.number} was given to another bill meanwhile: reprint the bill and give the party the new copy` : `${STATE[r.state] ?? r.state}${r.error && (r.state === 'failed' || r.state === 'kept') ? `: ${r.error}` : ''}`}
                    </td>
                  </tr>
                ))}</tbody>
              </table>
            )}
            {err && <div className="tag warn" style={{ display: 'block', marginTop: 8 }}>{err}</div>}
            <div style={{ display: 'flex', gap: 8, marginTop: 14, justifyContent: 'flex-end' }}>
              <button className="btn" autoFocus onClick={() => setOpen(false)}>Close</button>
              {st.online && desktop?.backToCloud && <button className="btn primary" disabled={busy} onClick={back}>{busy ? 'Sending…' : 'Continue on Stockwell Cloud'}</button>}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
