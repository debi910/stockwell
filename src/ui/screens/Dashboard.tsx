// The Owner's sales overview: the day and the month at a glance, opened first when an Owner logs in to Stockwell
// Cloud (Esc goes to the Gateway). Read-only; nothing here changes the books.
import { useEffect, useState } from 'react';
import { api } from '../api';
import { formatINR } from '../../core/money';
import { useBooksVersion, useKeyBar, useNav, useTitle } from '../nav';
import { Skeleton } from '../components/Skeleton';

const rs = (p: number) => `₹${formatINR(p)}`;
/** "1 bill", "3 bills". */
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };

export function Dashboard({ active }: { active: boolean }) {
  const nav = useNav();
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState('');
  useTitle('Sales Overview');
  const version = useBooksVersion();
  useEffect(() => {
    if (!active) return;
    api.get(`/api/dashboard?asOf=${nav.workDate}`).then((x) => { setD(x); setErr(''); }).catch((e) => setErr(e.message));
  }, [active, version, nav.workDate]); // eslint-disable-line react-hooks/exhaustive-deps
  useKeyBar([
    { key: 'Alt+Y', label: 'Sales Analysis', run: () => nav.push({ name: 'sales-analysis' }) },
    { key: 'Alt+O', label: 'Outstandings', run: () => nav.push({ name: 'outstanding', props: { kind: 'receivable' } }) },
  ], []);
  if (err) return <div className="empty-state" role="alert">{err}</div>;
  if (!d) return <Skeleton kind="cards" />;
  return (
    <div className="report dashboard">
      <div className="dash-hello">
        <h2>{greeting()}{nav.user?.name ? `, ${nav.user.name}` : ''}</h2>
        <span className="subtle">{new Date(`${nav.workDate}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</span>
      </div>
      <h3 style={{ marginTop: 0 }}>Today</h3>
      <div className="cards">
        <div className="card"><div className="subtle">Sales</div><div className="v">{rs(d.today.sales.amount)}</div><div className="subtle">{count(d.today.sales.n, 'bill')}{d.today.returns?.amount ? ` · after returns of ${rs(d.today.returns.amount)}` : ''}</div></div>
        <div className="card"><div className="subtle">Received</div><div className="v">{rs(d.today.receipts.amount)}</div><div className="subtle">{count(d.today.receipts.n, 'receipt')}</div></div>
        <div className="card"><div className="subtle">Purchases</div><div className="v">{rs(d.today.purchases.amount)}</div><div className="subtle">{count(d.today.purchases.n, 'bill')}</div></div>
        <div className="card"><div className="subtle">Paid out</div><div className="v">{rs(d.today.payments.amount)}</div><div className="subtle">{count(d.today.payments.n, 'payment')}</div></div>
      </div>
      <h3>This month</h3>
      <div className="cards">
        <div className="card"><div className="subtle">Sales</div><div className="v">{rs(d.month.sales.amount)}</div><div className="subtle">{count(d.month.sales.n, 'bill')}{d.month.returns?.amount ? ` · after returns of ${rs(d.month.returns.amount)}` : ''}</div></div>
        <div className="card"><div className="subtle">Received</div><div className="v">{rs(d.month.receipts.amount)}</div></div>
        <div className="card"><div className="subtle">Purchases</div><div className="v">{rs(d.month.purchases.amount)}</div></div>
        <div className="card"><div className="subtle">Cash and bank now</div><div className="v">{rs(d.money.total)}</div></div>
      </div>
      <div className="dash-cols">
        <div>
          <h3>Customers owe {rs(d.receivable.total)}{d.receivable.overdue > 0 && <span className="tag bad" style={{ marginLeft: 8 }}>{rs(d.receivable.overdue)} late</span>}</h3>
          {d.receivable.parties.length === 0 ? <p className="subtle">No bill is late.</p> : (
            <table className="r">
              <thead><tr><th>Party</th><th className="num">Late by</th><th className="num">Late amount</th></tr></thead>
              <tbody>{d.receivable.parties.map((p: any) => <tr key={p.name}><td>{p.name}</td><td className="num">{p.days} days</td><td className="num">{formatINR(p.overdue)}</td></tr>)}</tbody>
            </table>
          )}
        </div>
        <div>
          <h3>Cash and bank</h3>
          {d.money.accounts.length === 0 ? <p className="subtle">No balances yet.</p> : (
            <table className="r"><tbody>{d.money.accounts.map((a: any) => <tr key={a.name}><td>{a.name}</td><td className="num">{formatINR(a.balance)}</td></tr>)}</tbody></table>
          )}
          <h3>Stock</h3>
          {d.stock.low === 0 && d.stock.expiring === 0 ? <p className="subtle">Nothing to reorder.</p> : (
            <>
              {d.stock.lowItems.length > 0 && <table className="r"><tbody>{d.stock.lowItems.map((s: any) => <tr key={s.name}><td>{s.name}</td><td className="num">{s.qty} left</td></tr>)}</tbody></table>}
              {d.stock.low > d.stock.lowItems.length && <p className="subtle">and {d.stock.low - d.stock.lowItems.length} more to reorder.</p>}
              {d.stock.expiring > 0 && <p className="subtle">{d.stock.expiring} {d.stock.expiring === 1 ? 'batch is' : 'batches are'} near expiry.</p>}
            </>
          )}
        </div>
      </div>
      <div className="actions" style={{ justifyContent: 'flex-start' }}>
        <button className="btn primary" onClick={() => nav.push({ name: 'sales-analysis' })}>Sales by salesperson, item, area and month</button>
        <button className="btn" onClick={() => nav.pop()}>Go to the Gateway (Esc)</button>
      </div>
    </div>
  );
}
