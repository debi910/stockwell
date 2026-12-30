import { useEffect, useRef, useState, type ReactElement } from 'react';
import { api, blankWindow, openWhatsApp } from '../api';
import { isOwner, useKeyBar, useNav, useScreenKeys, useTitle, useBooksVersion, reportList } from '../nav';
import { confirmBox } from '../components/Dialog';
import { VOUCHER_LABEL, addDays, drCr, financialYear, formatINR, parseDate, shortDate } from '../format';

/** Arrow keys move through rows; Enter opens the selected one. */
export function useRows<T>(rows: T[], open: (r: T) => void, onEsc?: () => boolean) {
  const [sel, setSel] = useState(0);
  useScreenKeys((e) => {
    if (e.key === 'Escape' && onEsc?.()) return true; // close a pop-up first, not the report
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return false;
    }
    if (e.key === 'ArrowDown') { setSel((s) => Math.min(s + 1, rows.length - 1)); return true; }
    if (e.key === 'ArrowUp') { setSel((s) => Math.max(s - 1, 0)); return true; }
    if (e.key === 'Enter' && rows[sel]) { open(rows[sel]); return true; }
    return false;
  });
  useEffect(() => {
    document.querySelector('.main > div:not([style*="none"]) tr.sel')?.scrollIntoView?.({ block: 'nearest' });
  }, [sel]);
  return { sel, setSel };
}

/** A salesman pick list for a report's toolbar (shown once the firm has salesmen). Returns the chosen name ('' = all). */
export function useSalesmanFilter(): [string, ReactElement | null] {
  const [list, setList] = useState<string[]>([]);
  const [v, setV] = useState('');
  useEffect(() => { api.get('/api/salesmen').then((r: any[]) => setList(r.map((x) => x.name))).catch(() => {}); }, []);
  const el = list.length ? (
    <select className="f" aria-label="Salesman filter" style={{ width: 170, background: 'var(--paper)', border: '1px solid var(--line)' }} value={v} onChange={(e) => setV(e.target.value)}>
      <option value="">All salesmen</option>{list.map((n) => <option key={n}>{n}</option>)}
    </select>
  ) : null;
  return [v, el];
}

/** A "From – To" period picker (F2 in Tally) shown in the report toolbar. */
export function Period({ from, to, onChange, single }: { from?: string; to: string; onChange: (from: string, to: string) => void; single?: boolean }) {
  const [f, setF] = useState(from ? shortDate(from) : '');
  const [t, setT] = useState(shortDate(to));
  const nav = useNav();
  const apply = () => {
    const tt = parseDate(t, to);
    const ff = single ? undefined : parseDate(f, from ?? to);
    if (!tt || (!single && !ff)) {
      nav.toast(`"${!tt ? t : f}" is not a date. Type it like 1-10-26.`, true);
      setF(from ? shortDate(from) : ''); setT(shortDate(to));
      return;
    }
    if (ff && ff > tt) { nav.toast('The From date is after the To date.', true); return; }
    onChange(ff ?? tt, tt);
  };
  const keys = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault(); e.stopPropagation();
    if (e.currentTarget.getAttribute('aria-label') === 'From date') (e.currentTarget.parentElement?.querySelector('[aria-label="To date"]') as HTMLInputElement | null)?.focus();
    else {
      // Leaving the box applies the period; the cursor goes back to the list so Enter opens a row.
      const host = e.currentTarget.closest('[data-depth]');
      e.currentTarget.blur();
      if (host) reportList(host)?.focus();
    }
  };
  const sel = (e: React.FocusEvent<HTMLInputElement>) => e.currentTarget.select();
  return (
    <>
      {!single && <><span className="subtle">From</span><input className="f" aria-label="From date" value={f} onFocus={sel} onChange={(e) => setF(e.target.value)} onBlur={(e) => { if ((e.relatedTarget as HTMLElement | null)?.getAttribute('aria-label') !== 'To date') apply(); }} onKeyDown={keys} /></>}
      <span className="subtle">{single ? 'As on' : 'To'}</span><input className="f" aria-label="To date" value={t} onFocus={sel} onChange={(e) => setT(e.target.value)} onBlur={apply} onKeyDown={keys} />
    </>
  );
}

// ---------------- Day Book ----------------
export function DayBook({ active }: { active: boolean }) {
  const nav = useNav();
  const [range, setRange] = useState({ from: nav.workDate, to: nav.workDate });
  const [rows, setRows] = useState<any[]>([]);
  const [salesman, salesmanBox] = useSalesmanFilter();
  useTitle(salesman ? `Day Book · ${salesman}` : 'Day Book');
  const dayBookUrl = `/api/reports/day-book?from=${range.from}&to=${range.to}${salesman ? `&salesman=${encodeURIComponent(salesman)}` : ''}`;
  useEffect(() => { if (active) api.get(dayBookUrl).then(setRows); }, [active, useBooksVersion(), dayBookUrl]);
  const { sel, setSel } = useRows(rows, (r) => nav.push({ name: 'voucher', props: { type: r.type, id: r.id } }));
  const reload = () => api.get(dayBookUrl).then(setRows);
  const cur = rows[sel];
  // The row chosen as of the latest render: a key pressed the instant a row is clicked acts on that row, never on
  // the one the key bar was last set up with.
  const curRef = useRef<any>(cur);
  curRef.current = cur;
  // TallyPrime's Day Book keys: Alt+2 duplicate, Alt+X cancel, Alt+D delete the selected voucher.
  const act = async (what: 'dup' | 'cancel' | 'delete') => {
    const cur = curRef.current;
    if (!cur) return;
    if (what === 'dup') { nav.push({ name: 'voucher', props: { type: cur.type, copyFrom: cur.id } }); return; }
    const label = `${VOUCHER_LABEL[cur.type]} ${cur.number}`;
    if (what === 'cancel') {
      if (cur.cancelled || !(await confirmBox(`Cancel ${label}?\nThe number stays used and the voucher shows as cancelled.`, { danger: true }))) return;
      try { await api.post(`/api/vouchers/${cur.id}/cancel`); nav.toast(`${cur.number} cancelled`); reload(); } catch (e: any) { nav.toast(e.message, true); }
      return;
    }
    const warn = cur.type === 'sales' ? '\nFor sales bills, Cancel (Alt+X) is usually better: GST wants every bill number accounted for.' : '';
    if (!(await confirmBox(`Delete ${label}? This cannot be undone. A copy stays in the edit log.${warn}`, { yes: 'Delete', no: 'Keep', danger: true }))) return;
    try { await api.del(`/api/vouchers/${cur.id}`); nav.toast(`${cur.number} deleted`); reload(); } catch (e: any) { nav.toast(e.message, true); }
  };
  const owner = isOwner(nav);
  useKeyBar([
    { key: 'Alt+F2', label: 'Period', run: () => (document.querySelector('[aria-label="From date"]') as HTMLInputElement)?.focus() },
    { key: 'Alt+2', label: 'Duplicate', run: () => act('dup'), disabled: !cur },
    ...(owner ? [{ key: 'Alt+X', label: 'Cancel voucher', run: () => act('cancel'), disabled: !cur || !!cur?.cancelled }, { key: 'Alt+D', label: 'Delete', run: () => act('delete'), disabled: !cur }]
      : [{ key: 'Alt+X', label: 'Cancel voucher', hidden: true, run: () => nav.toast('Only an Owner or Manager can cancel or delete a voucher.', true) }, { key: 'Alt+D', label: 'Delete', hidden: true, run: () => nav.toast('Only an Owner or Manager can cancel or delete a voucher.', true) }]),
  ], [cur, owner, range]);
  // Orders, notes, memoranda and optional vouchers are listed but are not money in the books.
  const BOOK_TYPES = ['sales', 'purchase', 'credit_note', 'debit_note', 'receipt', 'payment', 'contra', 'journal'];
  const total = rows.filter((r) => !r.cancelled && !r.optional && BOOK_TYPES.includes(r.type)).reduce((a, r) => a + r.total, 0);
  return (
    <div className="report">
      <div className="toolbar"><Period from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} />{salesmanBox}<span className="subtle">{rows.length} vouchers</span></div>
      <table className="r">
        <thead><tr><th>Date</th><th>Particulars</th><th>Vch type</th><th>Vch no.</th><th className="num">Amount</th></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.id} className={`click ${i === sel ? 'sel' : ''} ${r.cancelled ? 'cancelled' : ''}`} onClick={() => setSel(i)} onDoubleClick={() => nav.push({ name: 'voucher', props: { type: r.type, id: r.id } })}>
              <td>{shortDate(r.date)}</td><td>{r.particulars}{r.cancelled ? ' (cancelled)' : ''}</td><td>{VOUCHER_LABEL[r.type]}</td><td>{r.number}</td><td className="num">{formatINR(r.total)}</td>
            </tr>
          ))}
          {rows.length > 0 && <tr className="total"><td colSpan={4}>Total</td><td className="num">{formatINR(total)}</td></tr>}
        </tbody>
      </table>
      {!rows.length && <div className="empty-state">No vouchers on these dates. Press F8 to make a sales bill.</div>}
    </div>
  );
}

// ---------------- group tree helpers ----------------
interface Node { id: number; name: string; balance: number; groups: Node[]; ledgers: { id: number; name: string; balance: number }[] }
type Flat = { key: string; name: string; balance: number; depth: number; kind: 'group' | 'ledger'; id: number };

function flatten(nodes: Node[], expanded: boolean, depth = 0, out: Flat[] = []): Flat[] {
  for (const n of nodes) {
    out.push({ key: `g${n.id}`, name: n.name, balance: n.balance, depth, kind: 'group', id: n.id });
    if (expanded) {
      flatten(n.groups, expanded, depth + 1, out);
      for (const l of n.ledgers) out.push({ key: `l${l.id}`, name: l.name, balance: l.balance, depth: depth + 1, kind: 'ledger', id: l.id });
    }
  }
  return out;
}

/** Opens a group or a ledger from a report, for the same date (and period) the report is showing. */
function useDrill(to: string, from?: string) {
  const nav = useNav();
  return (r: Flat) => nav.push(r.kind === 'ledger' ? { name: 'ledger-report', props: { id: r.id, to, from } } : { name: 'group-summary', props: { id: r.id, name: r.name, to, from } });
}

/** The first day a report may start from: the financial year of the date, but never before the books begin. */
function periodStart(date: string, booksFrom: string) {
  const fy = financialYear(date);
  return fy.start < booksFrom ? booksFrom : fy.start;
}

// ---------------- Trial Balance ----------------
export function TrialBalance({ active }: { active: boolean }) {
  const nav = useNav();
  const [to, setTo] = useState(nav.workDate);
  const [data, setData] = useState<any>(null);
  const [detailed, setDetailed] = useState(false);
  useTitle('Trial Balance');
  useEffect(() => { if (active) api.get(`/api/reports/trial-balance?to=${to}`).then(setData); }, [active, useBooksVersion(), to]);
  const rows = data ? flatten(data.tree, detailed) : [];
  const drill = useDrill(to);
  const { sel, setSel } = useRows(rows, drill);
  useKeyBar([{ key: 'Alt+F1', label: detailed ? 'Condensed' : 'Detailed', run: () => setDetailed((d) => !d) }], [detailed]);
  if (!data) return null;
  // As in Tally, the Grand Total is the sum of the group closing balances shown (each group nets its own ledgers),
  // so the column adds up on paper.
  const totals = { dr: 0, cr: 0 };
  const add = (v: number) => { if (v > 0) totals.dr += v; else totals.cr -= v; };
  for (const g of data.tree as Node[]) add(g.balance);
  add(data.profitLossAc);
  add(data.openingStock);
  add(-data.openingDiff);
  return (
    <div className="report">
      <div className="toolbar"><Period to={to} single onChange={(_, t) => setTo(t)} /></div>
      <table className="r">
        <thead><tr><th>Particulars</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.key} className={`click ${r.kind === 'group' && r.depth === 0 ? 'group' : 'sub'} ${i === sel ? 'sel' : ''}`} onClick={() => setSel(i)} onDoubleClick={() => drill(r)}>
              <td style={{ paddingLeft: 8 + r.depth * 18 }}>{r.name}</td>
              <td className="num">{r.balance > 0 ? formatINR(r.balance) : ''}</td>
              <td className="num">{r.balance < 0 ? formatINR(-r.balance) : ''}</td>
            </tr>
          ))}
          {data.profitLossAc !== 0 && <tr className="group"><td>Profit &amp; Loss A/c</td><td className="num">{data.profitLossAc > 0 ? formatINR(data.profitLossAc) : ''}</td><td className="num">{data.profitLossAc < 0 ? formatINR(-data.profitLossAc) : ''}</td></tr>}
          {data.openingStock > 0 && <tr><td>Opening Stock</td><td className="num">{formatINR(data.openingStock)}</td><td /></tr>}
          {data.openingDiff !== 0 && <tr><td><span className="status warn">Difference in opening balances</span></td><td className="num">{data.openingDiff < 0 ? formatINR(-data.openingDiff) : ''}</td><td className="num">{data.openingDiff > 0 ? formatINR(data.openingDiff) : ''}</td></tr>}
          <tr className="total"><td>Grand Total</td><td className="num">{formatINR(totals.dr)}</td><td className="num">{formatINR(totals.cr)}</td></tr>
        </tbody>
      </table>
    </div>
  );
}

export function GroupSummary({ id, name, active, to: asOn, from }: { id: number; name: string; active: boolean; to?: string; from?: string }) {
  const nav = useNav();
  const [data, setData] = useState<any>(null);
  const [to, setTo] = useState(asOn ?? nav.workDate);
  useTitle(`Group Summary: ${name}`);
  // Opened from the Profit & Loss A/c, the group shows that period's figures; otherwise the balance as on the date.
  const url = from ? `/api/reports/profit-loss?from=${from}&to=${to}` : `/api/reports/trial-balance?to=${to}`;
  useEffect(() => { if (active) api.get(url).then(setData); }, [active, useBooksVersion(), url]);
  const find = (nodes: Node[]): Node | null => { for (const n of nodes) { if (n.id === id) return n; const f = find(n.groups); if (f) return f; } return null; };
  const node = data ? find(data.tree ?? [...data.tradingDr, ...data.tradingCr, ...data.indirectDr, ...data.indirectCr]) : null;
  const rows: Flat[] = node ? [
    ...node.groups.map((g) => ({ key: `g${g.id}`, name: g.name, balance: g.balance, depth: 0, kind: 'group' as const, id: g.id })),
    ...node.ledgers.map((l) => ({ key: `l${l.id}`, name: l.name, balance: l.balance, depth: 0, kind: 'ledger' as const, id: l.id })),
  ] : [];
  const drill = useDrill(to, from);
  const { sel, setSel } = useRows(rows, drill);
  return (
    <div className="report">
      <div className="toolbar">{from ? <span className="subtle">{shortDate(from)} to {shortDate(to)}</span> : <Period to={to} single onChange={(_, t) => setTo(t)} />}</div>
      <table className="r">
        <thead><tr><th>Particulars</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.key} className={`click ${i === sel ? 'sel' : ''}`} onClick={() => setSel(i)} onDoubleClick={() => drill(r)}>
              <td>{r.name}</td><td className="num">{r.balance > 0 ? formatINR(r.balance) : ''}</td><td className="num">{r.balance < 0 ? formatINR(-r.balance) : ''}</td>
            </tr>
          ))}
          {node && <tr className="total"><td>Total</td><td className="num">{node.balance > 0 ? formatINR(node.balance) : ''}</td><td className="num">{node.balance < 0 ? formatINR(-node.balance) : ''}</td></tr>}
        </tbody>
      </table>
      {!rows.length && <div className="empty-state">Nothing in this group yet.</div>}
    </div>
  );
}

// ---------------- P&L ----------------
export function ProfitLoss({ active, to: asOn }: { active: boolean; to?: string }) {
  const nav = useNav();
  const [range, setRange] = useState({ from: periodStart(asOn ?? nav.workDate, nav.company.books_from), to: asOn ?? nav.workDate });
  const [d, setD] = useState<any>(null);
  useTitle('Profit & Loss A/c');
  useEffect(() => { if (active) api.get(`/api/reports/profit-loss?from=${range.from}&to=${range.to}`).then(setD); }, [active, useBooksVersion(), range]);
  const drill = useDrill(range.to, range.from);
  // One list for the arrow keys: the left side top to bottom, then the right side.
  const flat: Flat[] = d ? [...d.tradingDr, ...d.indirectDr, ...d.tradingCr, ...d.indirectCr].map((n: Node) => ({ key: `g${n.id}`, name: n.name, balance: n.balance, depth: 0, kind: 'group' as const, id: n.id })) : [];
  const { sel, setSel } = useRows(flat, drill);
  useKeyBar([{ key: 'Alt+F2', label: 'Period', run: () => (document.querySelector('[data-depth]:not([style*="none"]) [aria-label="From date"]') as HTMLInputElement | null)?.focus() }], []);
  if (!d) return null;
  const sideRows = (nodes: Node[], sign: number) => nodes.map((n) => {
    const i = flat.findIndex((f) => f.id === n.id);
    return <tr key={n.id} className={`click ${i === sel ? 'sel' : ''}`} onClick={() => setSel(i)} onDoubleClick={() => drill(flat[i])}><td>{n.name}</td><td className="num">{formatINR(sign * n.balance)}</td></tr>;
  });
  const gp = d.grossProfit;
  const leftTrading = d.openingStock + d.tradingDr.reduce((a: number, n: Node) => a + n.balance, 0) + (gp > 0 ? gp : 0);
  const rightTrading = -d.tradingCr.reduce((a: number, n: Node) => a + n.balance, 0) + d.closingStock + (gp < 0 ? -gp : 0);
  const np = d.netProfit;
  const leftPl = (gp < 0 ? -gp : 0) + d.indirectDr.reduce((a: number, n: Node) => a + n.balance, 0) + (np > 0 ? np : 0);
  const rightPl = (gp > 0 ? gp : 0) - d.indirectCr.reduce((a: number, n: Node) => a + n.balance, 0) + (np < 0 ? -np : 0);
  return (
    <div className="report">
      <div className="toolbar"><Period from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} />
        <span className={`tag ${np >= 0 ? 'good' : 'bad'}`}>{np >= 0 ? 'Net profit' : 'Net loss'} ₹{formatINR(Math.abs(np))}</span></div>
      <div className="twocol">
        <div><table className="r"><thead><tr><th>Particulars</th><th className="num">Amount</th></tr></thead><tbody>
          <tr><td>Opening Stock</td><td className="num">{formatINR(d.openingStock)}</td></tr>
          {sideRows(d.tradingDr, 1)}
          {gp > 0 && <tr className="group"><td>Gross Profit c/o</td><td className="num">{formatINR(gp)}</td></tr>}
          <tr className="total"><td /><td className="num">{formatINR(leftTrading)}</td></tr>
          {gp < 0 && <tr><td>Gross Loss b/f</td><td className="num">{formatINR(-gp)}</td></tr>}
          {sideRows(d.indirectDr, 1)}
          {np > 0 && <tr className="group"><td>Nett Profit</td><td className="num">{formatINR(np)}</td></tr>}
          <tr className="total"><td>Total</td><td className="num">{formatINR(leftPl)}</td></tr>
        </tbody></table></div>
        <div><table className="r"><thead><tr><th>Particulars</th><th className="num">Amount</th></tr></thead><tbody>
          {sideRows(d.tradingCr, -1)}
          <tr><td>Closing Stock</td><td className="num">{formatINR(d.closingStock)}</td></tr>
          {gp < 0 && <tr className="group"><td>Gross Loss c/o</td><td className="num">{formatINR(-gp)}</td></tr>}
          <tr className="total"><td /><td className="num">{formatINR(rightTrading)}</td></tr>
          {gp > 0 && <tr><td>Gross Profit b/f</td><td className="num">{formatINR(gp)}</td></tr>}
          {sideRows(d.indirectCr, -1)}
          {np < 0 && <tr className="group"><td>Nett Loss</td><td className="num">{formatINR(-np)}</td></tr>}
          <tr className="total"><td>Total</td><td className="num">{formatINR(rightPl)}</td></tr>
        </tbody></table></div>
      </div>
    </div>
  );
}

// ---------------- Balance Sheet ----------------
export function BalanceSheet({ active }: { active: boolean }) {
  const nav = useNav();
  const [to, setTo] = useState(nav.workDate);
  const [d, setD] = useState<any>(null);
  useTitle('Balance Sheet');
  useEffect(() => { if (active) api.get(`/api/reports/balance-sheet?to=${to}`).then(setD); }, [active, useBooksVersion(), to]);
  const drill = useDrill(to);
  type BsRow = Flat | { key: 'pl' | 'stock' };
  const asRow = (n: Node): Flat => ({ key: `g${n.id}`, name: n.name, balance: n.balance, depth: 0, kind: 'group', id: n.id });
  // One list for the arrow keys: liabilities top to bottom, then assets.
  const flat: BsRow[] = d ? [...d.liabilities.map(asRow), { key: 'pl' }, ...d.assets.map(asRow), { key: 'stock' }] : [];
  const open = (r: BsRow) => {
    if (r.key === 'pl') nav.push({ name: 'profit-loss', props: { to } });
    else if (r.key === 'stock') nav.push({ name: 'stock-summary', props: { to } });
    else drill(r as Flat);
  };
  const { sel, setSel } = useRows(flat, open);
  const at = (key: string) => flat.findIndex((f) => f.key === key);
  const rowProps = (key: string) => ({ className: `click group ${at(key) === sel ? 'sel' : ''}`, onClick: () => setSel(at(key)), onDoubleClick: () => open(flat[at(key)]) });
  if (!d) return null;
  const rows = (nodes: Node[], sign: number) => nodes.map((n) => (
    <tr key={n.id} {...rowProps(`g${n.id}`)}><td>{n.name}</td><td className="num">{formatINR(sign * n.balance)}</td></tr>
  ));
  return (
    <div className="report">
      <div className="toolbar"><Period to={to} single onChange={(_, t) => setTo(t)} /><span className="subtle tip">Enter on a group shows its ledgers</span></div>
      <div className="twocol">
        <div><table className="r"><thead><tr><th>Liabilities</th><th className="num">as at {shortDate(to)}</th></tr></thead><tbody>
          {rows(d.liabilities, -1)}
          <tr {...rowProps('pl')}><td>Profit & Loss A/c</td><td className="num">{formatINR(d.profit)}</td></tr>
          {d.openingDiff > 0 && <tr><td><span className="status warn">Diff. in opening balances</span></td><td className="num">{formatINR(d.openingDiff)}</td></tr>}
          <tr className="total"><td>Total</td><td className="num">{formatINR(d.totalLiabilities)}</td></tr>
        </tbody></table></div>
        <div><table className="r"><thead><tr><th>Assets</th><th className="num">as at {shortDate(to)}</th></tr></thead><tbody>
          {rows(d.assets, 1)}
          <tr {...rowProps('stock')}><td>Closing Stock</td><td className="num">{formatINR(d.closingStock)}</td></tr>
          {d.openingDiff < 0 && <tr><td><span className="status warn">Diff. in opening balances</span></td><td className="num">{formatINR(-d.openingDiff)}</td></tr>}
          <tr className="total"><td>Total</td><td className="num">{formatINR(d.totalAssets)}</td></tr>
        </tbody></table></div>
      </div>
    </div>
  );
}

// ---------------- Ledger ----------------
export function LedgerReport({ id, active, to: asOn, from }: { id: number; active: boolean; to?: string; from?: string }) {
  const nav = useNav();
  const [range, setRange] = useState({ from: from ?? periodStart(asOn ?? nav.workDate, nav.company.books_from), to: asOn ?? nav.workDate });
  const [d, setD] = useState<any>(null);
  useTitle(d ? `Ledger: ${d.ledger.name}` : 'Ledger');
  useEffect(() => { if (active) api.get(`/api/reports/ledger/${id}?from=${range.from}&to=${range.to}`).then(setD); }, [active, useBooksVersion(), id, range]);
  const rows = d?.lines ?? [];
  const { sel, setSel } = useRows(rows, (r: any) => nav.push({ name: 'voucher', props: { type: r.type, id: r.voucher_id } }));
  const remind = async () => {
    const win = blankWindow();
    let m: any;
    try { m = await api.get(`/api/reports/reminder/${id}`); } catch (e: any) { win?.close(); nav.toast(e.message, true); return; }
    if (!m.total) { win?.close(); nav.toast('Nothing is due from this party'); return; }
    await openWhatsApp(m.phone, m.text, win);
    // Noted, so "when was this party last reminded?" has an answer (Ask Stockwell, the party's ledger).
    api.post(`/api/reports/reminder/${id}/sent`, {}).catch(() => {});
  };
  useKeyBar([
    { key: 'Ctrl+Alt+W', label: 'WhatsApp reminder', run: remind, disabled: !d?.ledger || d.closing <= 0 },
    { key: 'Alt+W', label: 'WhatsApp reminder', run: remind, disabled: !d?.ledger || d.closing <= 0, hidden: true },
    { key: 'Ctrl+Enter', label: 'Alter ledger', run: () => nav.push({ name: 'ledger-form', props: { id } }) },
  ], [d]);
  if (!d) return null;
  const dr = rows.filter((r: any) => r.amount > 0).reduce((a: number, r: any) => a + r.amount, 0);
  const cr = -rows.filter((r: any) => r.amount < 0).reduce((a: number, r: any) => a + r.amount, 0);
  return (
    <div className="report">
      <div className="toolbar"><Period from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} />
        {d.ledger.phone && <span className="subtle">Ph {d.ledger.phone}</span>}</div>
      <table className="r">
        <thead><tr><th>Date</th><th>Particulars</th><th>Vch type</th><th>Vch no.</th><th className="num">Debit</th><th className="num">Credit</th><th className="num">Balance</th></tr></thead>
        <tbody>
          <tr className="sub"><td /><td>Opening Balance</td><td /><td /><td className="num">{d.opening > 0 ? formatINR(d.opening) : ''}</td><td className="num">{d.opening < 0 ? formatINR(-d.opening) : ''}</td><td className="num">{drCr(d.opening)}</td></tr>
          {rows.map((r: any, i: number) => (
            <tr key={i} className={`click ${i === sel ? 'sel' : ''}`} onClick={() => setSel(i)} onDoubleClick={() => nav.push({ name: 'voucher', props: { type: r.type, id: r.voucher_id } })}>
              <td>{shortDate(r.date)}</td><td>{r.particulars}</td><td>{VOUCHER_LABEL[r.type]}</td><td>{r.number}</td>
              <td className="num">{r.amount > 0 ? formatINR(r.amount) : ''}</td><td className="num">{r.amount < 0 ? formatINR(-r.amount) : ''}</td><td className="num">{drCr(r.balance)}</td>
            </tr>
          ))}
          <tr className="total"><td /><td>Current Total</td><td /><td /><td className="num">{formatINR(dr)}</td><td className="num">{formatINR(cr)}</td><td className="num">{drCr(d.closing)}</td></tr>
        </tbody>
      </table>
    </div>
  );
}

// ---------------- Stock Summary ----------------
export function StockSummary({ active, to: asOn }: { active: boolean; to?: string }) {
  const nav = useNav();
  const [to, setTo] = useState(asOn ?? nav.workDate);
  const [rows, setRows] = useState<any[]>([]);
  const [batchesOf, setBatchesOf] = useState<any>(null);
  useTitle('Stock Summary');
  useEffect(() => { if (active) api.get(`/api/reports/stock-summary?to=${to}`).then(setRows); }, [active, useBooksVersion(), to]);
  const { sel, setSel } = useRows(rows, async (r: any) => setBatchesOf({ item: r, list: await api.get(`/api/items/${r.id}/batches?asOf=${to}`) }),
    () => { if (!batchesOf) return false; setBatchesOf(null); return true; });
  const groups = [...new Set(rows.map((r) => r.stock_group ?? 'Other items'))];
  const total = rows.reduce((a, r) => a + r.value, 0);
  let idx = -1;
  return (
    <div className="report">
      <div className="toolbar"><Period to={to} single onChange={(_, t) => setTo(t)} /><span className="subtle">Valued at average purchase cost</span><span className="subtle tip">Enter shows batches</span></div>
      <table className="r">
        <thead><tr><th>Particulars</th><th className="num">Quantity</th><th className="num">Rate</th><th className="num">Value</th></tr></thead>
        <tbody>
          {groups.map((g) => {
            const list = rows.filter((r) => (r.stock_group ?? 'Other items') === g);
            return [
              <tr key={`g-${g}`} className="group"><td>{g}</td><td /><td /><td className="num">{formatINR(list.reduce((a, r) => a + r.value, 0))}</td></tr>,
              ...list.map((r) => {
                idx = rows.indexOf(r);
                const i = idx;
                const low = r.reorder_level > 0 && r.closing_qty <= r.reorder_level;
                return (
                  <tr key={r.id} className={`click sub ${i === sel ? 'sel' : ''}`} onClick={() => setSel(i)}>
                    <td>{r.name} {low && <span className="tag warn">reorder</span>}</td>
                    <td className="num">{r.closing_qty} {r.unit}</td><td className="num">{formatINR(r.rate)}</td><td className="num">{formatINR(r.value)}</td>
                  </tr>
                );
              }),
            ];
          })}
          <tr className="total"><td>Grand Total</td><td /><td /><td className="num">{formatINR(total)}</td></tr>
        </tbody>
      </table>
      {!rows.length && <div className="empty-state">No stock items yet. Gateway › Create › Stock Item.</div>}
      {batchesOf && (
        <div className="modal-back" onClick={() => setBatchesOf(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>{batchesOf.item.name}: batches</h3>
            <table className="lines"><thead><tr><th>Batch</th><th>Expiry</th><th className="num">Quantity</th></tr></thead><tbody>
              {batchesOf.list.map((b: any) => <tr key={b.id}><td>{b.batch_no}</td><td>{b.expiry_date ? shortDate(b.expiry_date) : '—'}</td><td className="num">{b.qty}</td></tr>)}
            </tbody></table>
            {!batchesOf.list.length && <p className="hint">This item is not tracked by batch.</p>}
            <div className="actions"><button className="btn" autoFocus onClick={() => setBatchesOf(null)}>Close</button></div>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------- Outstandings ----------------
export function Outstanding({ kind, active }: { kind: 'receivable' | 'payable'; active: boolean }) {
  const nav = useNav();
  const [rows, setRows] = useState<any[]>([]);
  const [beat, setBeat] = useState('');
  useTitle(kind === 'receivable' ? 'Bills Receivable' : 'Bills Payable');
  const [asOn, setAsOn] = useState(nav.workDate);
  const [partyWise, setPartyWise] = useState(false);
  useEffect(() => { if (active) api.get(`/api/reports/outstanding?kind=${kind}&asOf=${asOn}`).then(setRows); }, [active, useBooksVersion(), kind, asOn]);
  const [salesman, setSalesman] = useState('');
  const beats = [...new Set(rows.map((r) => r.beat).filter(Boolean))].sort();
  const salesmen = [...new Set(rows.map((r) => r.salesman).filter(Boolean))].sort();
  const sign = kind === 'receivable' ? 1 : -1;
  const bills = rows.filter((r) => (!beat || r.beat === beat) && (!salesman || r.salesman === salesman));
  // Ageing by the bill's age in days, as in Tally's age-wise analysis. Advances reduce the first bucket.
  const BUCKETS: [string, number][] = [['0 to 30 days', 30], ['31 to 60 days', 60], ['61 to 90 days', 90], ['Over 90 days', Infinity]];
  const bucketOf = (r: any) => (sign * r.pending < 0 ? 0 : BUCKETS.findIndex(([, max]) => (r.age_days ?? 0) <= max));
  const ageing = BUCKETS.map((_, b) => bills.filter((r) => bucketOf(r) === b).reduce((a, r) => a + sign * r.pending, 0));
  // Party-wise (Alt+F1): one line per party with its own ageing.
  const parties = [...bills.reduce((m, r) => {
    const p = m.get(r.ledger_id) ?? { ledger_id: r.ledger_id, ledger_name: r.ledger_name, beat: r.beat, salesman: r.salesman, pending: 0, bills: 0, age: [0, 0, 0, 0] };
    p.pending += sign * r.pending; p.bills += 1; p.age[bucketOf(r)] += sign * r.pending;
    return m.set(r.ledger_id, p);
  }, new Map<number, any>()).values()];
  const shown: any[] = partyWise ? parties : bills;
  const { sel, setSel } = useRows(shown, (r: any) => nav.push({ name: 'ledger-report', props: { id: r.ledger_id, to: asOn } }));
  const remind = async (ledgerId: number) => {
    const win = blankWindow();
    let m: any;
    try { m = await api.get(`/api/reports/reminder/${ledgerId}`); } catch (e: any) { win?.close(); nav.toast(e.message, true); return; }
    await openWhatsApp(m.phone, m.text, win);
    // Noted, so "when was this party last reminded?" has an answer (Ask Stockwell, the party's ledger).
    api.post(`/api/reports/reminder/${ledgerId}/sent`, {}).catch(() => {});
    if (!m.phone) nav.toast(`No mobile number saved for ${m.partyName}`, true);
  };
  useKeyBar([{ key: 'Alt+F1', label: partyWise ? 'Bill-wise' : 'Party-wise', run: () => { setPartyWise((x) => !x); setSel(0); } }, ...(kind === 'receivable' ? [
    { key: 'Ctrl+Alt+W', label: 'WhatsApp reminder', run: () => shown[sel] && remind(shown[sel].ledger_id) },
    { key: 'Alt+W', label: 'WhatsApp reminder', run: () => shown[sel] && remind(shown[sel].ledger_id), hidden: true },
  ] : [])], [shown, sel, partyWise]);
  // What is owed counts up; an advance or money on account counts down, so the total equals the parties' ledger balances.
  const total = bills.reduce((a, r) => a + sign * r.pending, 0);
  return (
    <div className="report">
      <div className="toolbar">
        <Period to={asOn} single onChange={(_, t) => setAsOn(t)} />
        {beats.length > 0 && <select className="f" aria-label="Beat" style={{ width: 200, background: 'var(--paper)', border: '1px solid var(--line)' }} value={beat} onChange={(e) => setBeat(e.target.value)}>
          <option value="">All areas</option>{beats.map((b) => <option key={b}>{b}</option>)}
        </select>}
        {salesmen.length > 0 && <select className="f" aria-label="Salesman filter" style={{ width: 200, background: 'var(--paper)', border: '1px solid var(--line)' }} value={salesman} onChange={(e) => setSalesman(e.target.value)}>
          <option value="">All salesmen</option>{salesmen.map((b) => <option key={b}>{b}</option>)}
        </select>}
        <span className="subtle">{bills.length} bills · {parties.length} parties · ₹{formatINR(total)}</span>
      </div>
      <table className="r" aria-label="Ageing" style={{ marginBottom: 10 }}>
        <thead><tr>{BUCKETS.map(([l]) => <th key={l} className="num">{l}</th>)}<th className="num">Total</th></tr></thead>
        <tbody><tr>{ageing.map((v, i) => <td key={i} className="num">{formatINR(v)}</td>)}<td className="num"><b>{formatINR(total)}</b></td></tr></tbody>
      </table>
      {partyWise ? (
        <table className="r">
          <thead><tr><th>Party</th><th>Area</th><th>Salesman</th><th className="num">Bills</th>{BUCKETS.map(([l]) => <th key={l} className="num">{l}</th>)}<th className="num">Pending</th></tr></thead>
          <tbody>
            {parties.map((r, i) => (
              <tr key={r.ledger_id} className={`click ${i === sel ? 'sel' : ''}`} onClick={() => setSel(i)} onDoubleClick={() => nav.push({ name: 'ledger-report', props: { id: r.ledger_id, to: asOn } })}>
                <td>{r.ledger_name}</td><td>{r.beat}</td><td>{r.salesman}</td><td className="num">{r.bills}</td>
                {r.age.map((v: number, b: number) => <td key={b} className="num">{v ? formatINR(v) : ''}</td>)}<td className="num">{formatINR(r.pending)}</td>
              </tr>
            ))}
            {parties.length > 0 && <tr className="total"><td colSpan={4}>Total</td>{ageing.map((v, i) => <td key={i} className="num">{formatINR(v)}</td>)}<td className="num">{formatINR(total)}</td></tr>}
          </tbody>
        </table>
      ) : (
      <table className="r">
        <thead><tr><th>Date</th><th>Ref. no.</th><th>Party</th><th>Area</th><th>Salesman</th><th className="num">Pending</th><th>Due on</th><th className="num">Overdue by</th><th /></tr></thead>
        <tbody>
          {shown.map((r, i) => (
            <tr key={`${r.ledger_id}-${r.ref}`} className={`click ${i === sel ? 'sel' : ''}`} onClick={() => setSel(i)} onDoubleClick={() => nav.push({ name: 'ledger-report', props: { id: r.ledger_id, to: asOn } })}>
              <td>{shortDate(r.bill_date)}</td><td>{r.ref}</td><td>{r.ledger_name}</td><td>{r.beat}</td><td>{r.salesman}</td>
              <td className="num">{sign * r.pending < 0 ? <><span className="tag">advance / on account</span> −{formatINR(Math.abs(r.pending))}</> : formatINR(Math.abs(r.pending))}</td><td>{sign * r.pending < 0 ? '' : shortDate(r.due_date)}</td>
              <td className="num">{sign * r.pending > 0 && r.overdue_days > 0 ? <span className={`tag ${r.overdue_days > 30 ? 'bad' : 'warn'}`}>{r.overdue_days} days</span> : ''}</td>
              <td>{kind === 'receivable' && <button className="btn small wa" onClick={(e) => { e.stopPropagation(); remind(r.ledger_id); }}>Remind</button>}</td>
            </tr>
          ))}
          {shown.length > 0 && <tr className="total"><td colSpan={5}>Total</td><td className="num">{formatINR(total)}</td><td colSpan={3} /></tr>}
        </tbody>
      </table>
      )}
      {!shown.length && <div className="empty-state">Nothing pending.</div>}
    </div>
  );
}

// ---------------- Alerts ----------------
export function Alerts({ active }: { active: boolean }) {
  const nav = useNav();
  const [a, setA] = useState<any>(null);
  useTitle('Alerts & Reminders');
  useEffect(() => { if (active) api.get(`/api/reports/alerts?asOf=${nav.workDate}`).then(setA); }, [active, useBooksVersion(), nav.workDate]);
  // Stockwell Cloud with the firm's Gmail connected: an Email reminder button beside WhatsApp.
  const [mail, setMail] = useState<{ available: boolean; connected: boolean; error: string; settings: { reminders: boolean } } | null>(null);
  const cloud = nav.meta?.host === 'cloud';
  useEffect(() => { if (active && cloud) api.get('/api/email/status').then(setMail).catch(() => setMail(null)); }, [active, cloud]);
  const [mailing, setMailing] = useState<number | null>(null);
  const emailRemind = async (ledgerId: number) => {
    setMailing(ledgerId);
    try { const r = await api.post(`/api/email/remind/${ledgerId}`, {}); nav.toast(`Reminder emailed to ${r.to.join(', ')} (₹${formatINR(r.total)})`); }
    catch (e: any) { nav.toast(e.message, true); } finally { setMailing(null); }
  };
  if (!a) return null;
  const remind = async (ledgerId: number) => {
    const win = blankWindow();
    let m: any;
    try { m = await api.get(`/api/reports/reminder/${ledgerId}`); } catch (e: any) { win?.close(); nav.toast(e.message, true); return; }
    await openWhatsApp(m.phone, m.text, win);
    // Noted, so "when was this party last reminded?" has an answer (Ask Stockwell, the party's ledger).
    api.post(`/api/reports/reminder/${ledgerId}/sent`, {}).catch(() => {});
  };
  const parties = [...new Map(a.overdue.map((b: any) => [b.ledger_id, b])).values()] as any[];
  return (
    <div className="report">
      <div className="cards">
        <div className={`card ${a.overdue.length ? 'bad' : ''}`}><div className="subtle">Overdue from retailers</div><div className="v">₹{formatINR(a.overdueTotal)}</div><div className="subtle">{a.overdue.length} bills · {parties.length} parties</div></div>
        <div className={`card ${a.msmeReceivables.length ? 'warn' : ''}`}><div className="subtle">MSME interest claimable</div><div className="v">₹{formatINR(a.msmeReceivables.reduce((s: number, b: any) => s + b.interest, 0))}</div><div className="subtle">{nav.company.msme_interest_rate ? `at ${nav.company.msme_interest_rate}% a year` : 'set the rate in Company settings'}</div></div>
        <div className={`card ${a.msmePayables.length ? 'warn' : ''}`}><div className="subtle">Pay MSME suppliers (43B(h))</div><div className="v">{a.msmePayables.length}</div></div>
        <div className={`card ${a.expiringBatches.length ? 'warn' : ''}`}><div className="subtle">Batches near expiry</div><div className="v">{a.expiringBatches.length}</div></div>
      </div>

      {cloud && mail?.available && (
        <div className="panel" aria-label="Email alerts" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
          {mail.connected
            ? <><span className={`tag ${mail.error ? 'bad' : 'good'}`}>{mail.error ? 'Email problem' : 'Email on'}</span><span className="subtle">{mail.error || (mail.settings.reminders ? 'Overdue retailers get an email reminder each morning, and you get a summary.' : 'You get a morning summary. Reminders to retailers are off.')}</span></>
            : <span className="subtle">Email each retailer their dues, and get one morning summary, free from the firm's Gmail.</span>}
          {isOwner(nav) && <button className="btn small" onClick={() => nav.push({ name: 'email-alerts' })}>{mail.connected ? 'Email settings' : 'Set up email alerts'}</button>}
        </div>
      )}

      <h3>Overdue bills</h3>
      <table className="r">
        <thead><tr><th>Party</th><th>Bill</th><th>Bill date</th><th className="num">Pending</th><th className="num">Overdue</th><th /></tr></thead>
        <tbody>
          {a.overdue.map((b: any) => (
            <tr key={`${b.ledger_id}-${b.ref}`}>
              <td>{b.ledger_name}</td><td>{b.ref}</td><td>{shortDate(b.bill_date)}</td><td className="num">{formatINR(b.pending)}</td>
              <td className="num"><span className={`tag ${b.overdue_days > 30 ? 'bad' : 'warn'}`}>{b.overdue_days} days</span></td>
              <td style={{ whiteSpace: 'nowrap' }}>
                <button className="btn small wa" onClick={() => remind(b.ledger_id)}>WhatsApp reminder</button>
                {mail?.connected && <> <button className="btn small" disabled={mailing === b.ledger_id} onClick={() => emailRemind(b.ledger_id)}>{mailing === b.ledger_id ? 'Sending…' : 'Email reminder'}</button></>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!a.overdue.length && <div className="empty-state">No overdue bills.</div>}

      {a.msmeReceivables.length > 0 && <>
        <h3>Late payments under the MSME Act (buyers marked as covered)</h3>
        <p className="hint" style={{ marginTop: 0 }}>{a.msmeNote}</p>
        <table className="r"><thead><tr><th>Party</th><th>Bill</th><th>Was due</th><th className="num">Pending</th><th className="num">Days late</th><th className="num">Interest</th></tr></thead><tbody>
          {a.msmeReceivables.map((b: any) => <tr key={`${b.ledger_id}-${b.ref}`}><td>{b.ledger_name}</td><td>{b.ref}</td><td>{shortDate(b.msme_due)}</td><td className="num">{b.paid_late ? <span className="tag warn">paid late</span> : formatINR(b.pending)}</td><td className="num">{b.late_days}</td><td className="num">{formatINR(b.interest)}</td></tr>)}
        </tbody></table>
      </>}

      {a.msmePayables.length > 0 && <>
        <h3>MSME suppliers to pay (Section 43B(h))</h3>
        <p className="hint">Unpaid past the date below, the purchase is not tax-deductible this year until it is paid.</p>
        <table className="r"><thead><tr><th>Supplier</th><th>Bill</th><th>Pay by</th><th className="num">Pending</th><th /></tr></thead><tbody>
          {a.msmePayables.map((b: any) => <tr key={`${b.ledger_id}-${b.ref}`}><td>{b.ledger_name}</td><td>{b.ref}</td><td>{shortDate(b.pay_by)}</td><td className="num">{formatINR(-b.pending)}</td>
            <td><span className={`tag ${b.days_left < 0 ? 'bad' : 'warn'}`}>{b.days_left < 0 ? `${-b.days_left} days late` : `${b.days_left} days left`}</span></td></tr>)}
        </tbody></table>
      </>}

      <h3>Stock expiring within {nav.company.expiry_alert_days} days</h3>
      <table className="r"><thead><tr><th>Item</th><th>Batch</th><th>Expiry</th><th className="num">Quantity</th><th /></tr></thead><tbody>
        {a.expiringBatches.map((b: any) => <tr key={`${b.item_id}-${b.batch_no}`}><td>{b.item_name}</td><td>{b.batch_no}</td><td>{shortDate(b.expiry_date)}</td><td className="num">{b.qty}</td>
          <td><span className={`tag ${b.days_left < 0 ? 'bad' : 'warn'}`}>{b.days_left < 0 ? 'expired' : `${b.days_left} days`}</span></td></tr>)}
      </tbody></table>
      {!a.expiringBatches.length && <div className="empty-state">No batches near expiry.</div>}
    </div>
  );
}

// ---------------- Edit log ----------------
const ACTION_LABEL: Record<string, string> = {
  create: 'Created', update: 'Altered', delete: 'Deleted', cancel: 'Cancelled', bounce: 'Cheque bounced', 'bank-date': 'Bank date set',
  'gst-rate': 'GST rate changed', 'gst-rate-remove': 'GST rate change removed', prices: 'Price list changed', 'opening-bills': 'Opening bills set',
};
/** The log keeps UTC; show the PC's own date and time. */
function localStamp(at: string) {
  const d = new Date(`${at.replace(' ', 'T')}Z`);
  if (Number.isNaN(d.getTime())) return { day: '', text: at };
  const p = (n: number) => String(n).padStart(2, '0');
  const day = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  return { day, text: `${shortDate(day)} ${p(d.getHours())}:${p(d.getMinutes())}` };
}

export function AuditLog({ active }: { active: boolean }) {
  const nav = useNav();
  const [range, setRange] = useState({ from: addDays(nav.workDate, -30), to: nav.workDate });
  const [all, setAll] = useState<any[]>([]);
  useTitle('Edit Log');
  useEffect(() => { if (active) api.get(`/api/audit?from=${range.from}&to=${range.to}&limit=5000`).then(setAll).catch((e) => nav.toast(e.message, true)); }, [active, useBooksVersion(), range]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = all.map((r) => ({ ...r, when: localStamp(r.at) })).filter((r) => !r.when.day || (r.when.day >= range.from && r.when.day <= range.to));
  const { sel, setSel } = useRows(rows, (r: any) => {
    if (r.voucher) nav.push({ name: 'voucher', props: { type: r.voucher.type, id: r.voucher.id } });
    else nav.toast(r.entity === 'voucher' ? 'This voucher was deleted, so it cannot be opened.' : 'Open this master from Gateway, Alter.');
  });
  return (
    <div className="report">
      <div className="toolbar"><Period from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} /><span className="subtle">{rows.length} entries · Enter opens a voucher</span></div>
      <table className="r"><thead><tr><th>When</th><th>User</th><th>What</th><th>Action</th><th>Details</th></tr></thead><tbody>
        {rows.map((r, i) => (
          <tr key={r.id} className={`click ${i === sel ? 'sel' : ''}`} onClick={() => setSel(i)}>
            <td>{r.when.text}</td><td>{r.user_name ?? ''}</td><td>{r.what}</td><td>{ACTION_LABEL[r.action] ?? r.action}</td><td>{r.detail}</td>
          </tr>
        ))}
      </tbody></table>
      {!rows.length && <div className="empty-state">Nothing was changed in this period.</div>}
    </div>
  );
}
