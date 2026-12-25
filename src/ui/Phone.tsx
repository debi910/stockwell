// The Owner's page for a phone (address /m): the day at a glance for each company, from the cloud or, on the
// office Wi-Fi, from the main PC. Read-only; nothing here changes the books.
import { useCallback, useEffect, useState } from 'react';
import { api, getCompany, setCompany, setToken } from './api';
import { LoginScreen } from './screens/Settings';
import { formatINR } from './format';

/** Whole rupees; an overdrawn bank reads −₹500, the usual way. */
const rs = (p: number) => { const r = Math.round(p / 100) * 100; return `${r < 0 ? '−' : ''}₹${formatINR(Math.abs(r)).replace(/\.00$/, '')}`; };
const ago = (iso: string) => {
  if (!iso) return 'never';
  const h = (Date.now() - new Date(iso).getTime()) / 3600_000;
  return h < 1 ? 'within the hour' : h < 48 ? `${Math.floor(h)} hours ago` : `${Math.floor(h / 24)} days ago`;
};

export function Phone() {
  const [companies, setCompanies] = useState<{ id: string; name: string }[]>([]);
  const [session, setSession] = useState<any>(null);
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState('');
  const [at, setAt] = useState<Date | null>(null);
  useEffect(() => { document.title = 'Stockwell · Today'; }, []);

  const load = useCallback(async () => {
    setErr('');
    try {
      const l = await api.get('/api/companies/list').catch(() => ({ companies: [] }));
      setCompanies(l.companies.map((c: any) => ({ id: c.id, name: c.name })));
      if (!getCompany() || !l.companies.some((c: any) => c.id === getCompany())) setCompany(l.companies[0]?.id ?? null);
      const s = await api.get('/api/session');
      setSession(s);
      if (s.usersEnabled && !s.user) return;
      if (s.user && s.user.role === 'operator') { setD(null); return; }
      setD(await api.get('/api/dashboard'));
      setAt(new Date());
    } catch (e: any) { setErr(e.message); }
  }, []);
  // Every 10 minutes while the page is on screen, and at once when it comes back; ↻ for now.
  useEffect(() => {
    load();
    const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 600_000);
    const back = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', back);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', back); };
  }, [load]);

  const pick = (id: string) => { setCompany(id); setToken(null); setD(null); setSession(null); load(); };
  const picker = companies.length > 1 && (
    <select className="ph-co" aria-label="Company" value={getCompany() ?? ''} onChange={(e) => pick(e.target.value)}>
      {companies.map((c) => <option key={c.id} value={c.id}>{c.name || c.id}</option>)}
    </select>
  );

  if (session?.usersEnabled && !session.user) {
    return <div className="phone">{picker}<LoginScreen onLogin={() => load()} /></div>;
  }
  if (session?.needsOwnerSetup) return <div className="phone"><p className="ph-note">Set up the Owner's login on the main PC first.</p></div>;
  if (session?.user && session.user.role === 'operator') return <div className="phone">{picker}<p className="ph-note">This page is for an Owner's or Manager's login.</p></div>;

  return (
    <div className="phone">
      <header className="ph-head">
        <img src="./logo.svg" alt="" />
        <div><b>{d?.company ?? 'Stockwell'}</b><small>{at ? `as of ${at.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}` : 'Loading…'}</small></div>
        <button onClick={load} aria-label="Refresh">↻</button>
      </header>
      {picker}
      {err && <p className="ph-note bad" role="alert">{err}</p>}
      {d && (
        <>
          <section className="ph-card" aria-label="Today">
            <h2>Today</h2>
            <div className="ph-big">{rs(d.today.sales.amount)}<small>sales · {d.today.sales.n} {d.today.sales.n === 1 ? 'bill' : 'bills'}</small></div>
            <div className="ph-row"><span>Received</span><b>{rs(d.today.receipts.amount)}</b></div>
            <div className="ph-row"><span>Paid out</span><b>{rs(d.today.payments.amount)}</b></div>
            <div className="ph-row"><span>Purchases</span><b>{rs(d.today.purchases.amount)}</b></div>
          </section>
          <section className="ph-card" aria-label="This month">
            <h2>This month</h2>
            <div className="ph-row"><span>Sales ({d.month.sales.n})</span><b>{rs(d.month.sales.amount)}</b></div>
            <div className="ph-row"><span>Received</span><b>{rs(d.month.receipts.amount)}</b></div>
            <div className="ph-row"><span>Purchases</span><b>{rs(d.month.purchases.amount)}</b></div>
          </section>
          <section className="ph-card" aria-label="Cash and bank">
            <h2>Cash and bank</h2>
            <div className="ph-big">{rs(d.money.total)}</div>
            {d.money.accounts.map((a: any) => <div key={a.name} className="ph-row"><span>{a.name}</span><b className={a.balance < 0 ? 'bad' : ''}>{rs(a.balance)}</b></div>)}
          </section>
          <section className="ph-card" aria-label="Customers owe">
            <h2>Customers owe</h2>
            <div className="ph-big">{rs(d.receivable.total)}{d.receivable.overdue > 0 && <small className="bad">{rs(d.receivable.overdue)} is late</small>}</div>
            {d.receivable.parties.map((p: any) => (
              <div key={p.name} className="ph-row">
                <span>{p.name}<small>{p.days} days late</small></span>
                <b className="bad">{rs(p.overdue)}</b>
              </div>
            ))}
          </section>
          <section className="ph-card" aria-label="Stock">
            <h2>Stock</h2>
            {d.stock.low === 0 && d.stock.expiring === 0 ? <p>Nothing to reorder.</p> : (
              <>
                {d.stock.lowItems.map((s: any) => <div key={s.name} className="ph-row"><span>{s.name}</span><b className="bad">{s.qty} left</b></div>)}
                {d.stock.low > d.stock.lowItems.length && <p>and {d.stock.low - d.stock.lowItems.length} more to reorder.</p>}
                {d.stock.expiring > 0 && <p>{d.stock.expiring} {d.stock.expiring === 1 ? 'batch is' : 'batches are'} near expiry.</p>}
              </>
            )}
          </section>
          <section className={`ph-card ${d.backup.stale || d.backup.error ? 'warn' : ''}`} aria-label="Backup">
            <h2>Backup</h2>
            <p>{d.backup.last ? `Last good backup ${ago(d.backup.last)}.` : 'No backup yet. Open Backup in Stockwell to set one up.'}{d.backup.error ? ` Problem: ${d.backup.error}` : ''}</p>
          </section>
        </>
      )}
      <p className="ph-full"><a href="/?full">Open the full Stockwell</a></p>
    </div>
  );
}
