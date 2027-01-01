// F10 (list of voucher types) and Alt+G (Go To), as in TallyPrime.
import { Fragment, useEffect, useMemo, useState } from 'react';
import { Menu } from '../components/Menu';
import { isOwner, useNav, useScreenKeys, type Nav } from '../nav';
import { changeMyPassword } from './Settings';

/** Voucher types grouped the way TallyPrime's F10 list groups them, with their keys. */
const GROUPS: { section: string; types: [string, string, string][] }[] = [
  { section: 'Accounting Vouchers', types: [
    ['contra', 'Contra', 'F4'], ['payment', 'Payment', 'F5'], ['receipt', 'Receipt', 'F6'], ['journal', 'Journal', 'F7'],
    ['sales', 'Sales', 'F8'], ['purchase', 'Purchase', 'F9'], ['credit_note', 'Credit Note', 'Alt+F6'], ['debit_note', 'Debit Note', 'Alt+F5'],
  ] },
  { section: 'Inventory Vouchers', types: [
    ['stock_journal', 'Stock Journal', 'Alt+F7'], ['physical_stock', 'Physical Stock', 'Ctrl+F7'],
    ['delivery_note', 'Delivery Note', 'Alt+F8'], ['receipt_note', 'Receipt Note', 'Alt+F9'],
    ['rejection_in', 'Rejection In', 'Ctrl+F6'], ['rejection_out', 'Rejection Out', 'Ctrl+F5'],
  ] },
  { section: 'Order Vouchers', types: [['sales_order', 'Sales Order', 'Ctrl+F8'], ['purchase_order', 'Purchase Order', 'Ctrl+F9']] },
  { section: 'Other Vouchers', types: [['memorandum', 'Memorandum', ''], ['reversing_journal', 'Reversing Journal', '']] },
];

export function VoucherTypesMenu() {
  const nav = useNav();
  const open = (type: string) => () => nav.replace({ name: 'voucher', props: { type } });
  return (
    <div style={{ padding: 24 }}>
      <Menu title="Change Voucher Type" entries={GROUPS.flatMap((g) => [
        { section: g.section },
        ...g.types.map(([t, label, key]) => ({ label: key ? `${label}   ${key}` : label, run: open(t) })),
      ])} />
    </div>
  );
}

type Dest = { label: string; group: string; open: (nav: Nav) => void; owner?: boolean };
const screen = (name: string, props?: any) => (nav: Nav) => nav.replace({ name, props });

const DESTS: Dest[] = [
  ...GROUPS.flatMap((g) => g.types.map(([t, label]) => ({ label, group: 'Voucher', open: screen('voucher', { type: t }) }))),
  { label: 'Ledger', group: 'Create Master', open: screen('ledger-form', { again: true }) },
  { label: 'Group', group: 'Create Master', open: screen('group-form', { again: true }) },
  { label: 'Stock Item', group: 'Create Master', open: screen('item-form', { again: true }) },
  { label: 'Stock Group', group: 'Create Master', open: screen('stock-group-form', { again: true }) },
  { label: 'Salesman', group: 'Create Master', open: screen('salesman-form', { again: true }) },
  { label: 'Salesmen', group: 'Alter Master', open: screen('salesmen') },
  { label: 'Unit', group: 'Create Master', open: screen('unit-form', { again: true }) },
  { label: 'Group', group: 'Alter Master', open: screen('simple-masters', { kind: 'group' }) },
  { label: 'Stock Group', group: 'Alter Master', open: screen('simple-masters', { kind: 'stock-group' }) },
  { label: 'Unit', group: 'Alter Master', open: screen('simple-masters', { kind: 'unit' }) },
  { label: 'Ledger', group: 'Alter Master', open: screen('master-list', { kind: 'ledger', mode: 'alter' }) },
  { label: 'Stock Item', group: 'Alter Master', open: screen('master-list', { kind: 'item', mode: 'alter' }) },
  { label: 'Chart of Accounts', group: 'Report', open: screen('master-list', { kind: 'ledger', mode: 'view' }) },
  { label: 'Day Book', group: 'Report', open: screen('day-book') },
  { label: 'Cash Book', group: 'Report', open: screen('master-list', { kind: 'ledger', mode: 'report', only: 'cashbank' }) },
  { label: 'Bank Book', group: 'Report', open: screen('master-list', { kind: 'ledger', mode: 'report', only: 'cashbank' }) },
  { label: 'Ageing of Outstandings (Receivables)', group: 'Report', open: screen('outstanding', { kind: 'receivable' }) },
  { label: 'HSN Summary (in GST Returns)', group: 'Report', open: screen('gst') },
  { label: 'Reorder and Batch Expiry (Alerts)', group: 'Report', open: screen('alerts') },
  { label: 'Ledger Vouchers', group: 'Report', open: screen('master-list', { kind: 'ledger', mode: 'report' }) },
  { label: 'Balance Sheet', group: 'Report', open: screen('balance-sheet'), owner: true },
  { label: 'Profit & Loss A/c', group: 'Report', open: screen('profit-loss'), owner: true },
  { label: 'Trial Balance', group: 'Report', open: screen('trial-balance'), owner: true },
  { label: 'Stock Summary', group: 'Report', open: screen('stock-summary') },
  { label: 'Bills Receivable (Outstandings)', group: 'Report', open: screen('outstanding', { kind: 'receivable' }) },
  { label: 'Bills Payable (Outstandings)', group: 'Report', open: screen('outstanding', { kind: 'payable' }) },
  { label: 'Alerts & Reminders (overdue, MSME, expiry)', group: 'Report', open: screen('alerts') },
  { label: 'GST Returns (GSTR-1, GSTR-3B) & e-Way Bills', group: 'Report', open: screen('gst') },
  { label: 'Edit Log (Audit trail)', group: 'Report', open: screen('audit'), owner: true },
  { label: 'Sales Register', group: 'Report', open: screen('register', { type: 'sales' }) },
  { label: 'Purchase Register', group: 'Report', open: screen('register', { type: 'purchase' }) },
  { label: 'Credit Note Register', group: 'Report', open: screen('register', { type: 'credit_note' }) },
  { label: 'Debit Note Register', group: 'Report', open: screen('register', { type: 'debit_note' }) },
  { label: 'Receipt Register', group: 'Report', open: screen('register', { type: 'receipt' }) },
  { label: 'Payment Register', group: 'Report', open: screen('register', { type: 'payment' }) },
  { label: 'Sales Analysis: by Salesman / Area / Party / Item / Month', group: 'Report', open: screen('sales-analysis') },
  { label: 'Salesman-wise Sales and Collection', group: 'Report', open: screen('sales-analysis', { by: 'salesman' }) },
  { label: 'Godown Summary', group: 'Report', open: screen('godown-stock') },
  { label: 'Scheme Claims (free goods)', group: 'Report', open: screen('scheme-claims') },
  { label: 'Bank Reconciliation', group: 'Report', open: screen('bank-reco') },
  { label: 'Post-dated Cheques', group: 'Report', open: screen('pdc') },
  { label: 'Sales Orders / Delivery Notes Pending', group: 'Report', open: screen('pending-orders', { kind: 'sales' }) },
  { label: 'Purchase Orders / Receipt Notes Pending', group: 'Report', open: screen('pending-orders', { kind: 'purchase' }) },
  { label: 'TDS Register', group: 'Report', open: screen('tds') },
  { label: 'GSTR-2B Reconciliation', group: 'Report', open: screen('gstr2b') },
  { label: 'Godowns', group: 'Create Master', open: screen('godowns') },
  { label: 'Change GST Rate (many items)', group: 'Alter Master', open: screen('gst-rate'), owner: true },
  { label: 'Company Features (F11)', group: 'Company', open: screen('features'), owner: true },
  { label: 'Company Settings', group: 'Company', open: screen('company'), owner: true },
  { label: 'Users and Passwords', group: 'Company', open: screen('users'), owner: true },
  { label: 'Change my password', group: 'Company', open: (nav) => { if (nav.user) changeMyPassword(nav); else nav.toast('Logins are off: there is no password to change.', true); } },
  { label: 'Backup / Restore', group: 'Data', open: screen('backup'), owner: true },
  { label: 'Import from Tally', group: 'Data', open: screen('import-tally'), owner: true },
  { label: 'Export to Tally (XML)', group: 'Data', open: screen('export-companies'), owner: true },
  { label: 'Select Company', group: 'Data', open: screen('companies') },
];

export function GoTo() {
  const nav = useNav();
  const owner = isOwner(nav);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const all = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return DESTS.filter((d) => words.every((w) => `${d.group} ${d.label}`.toLowerCase().includes(w)));
  }, [q]);
  const allowed = all.filter((d) => owner || !d.owner);
  // With nothing typed the list is shown under its group headings; once typing starts, best matches stay in order.
  const groups = [...new Set(DESTS.map((d) => d.group))];
  const list = q.trim() ? allowed : [...allowed].sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group));
  const locked = q.trim() && !list.length ? all.find((d) => d.owner) : undefined;
  useScreenKeys((e) => {
    if (e.key === 'ArrowDown') { setSel((s) => Math.min(s + 1, list.length - 1)); return true; }
    if (e.key === 'ArrowUp') { setSel((s) => Math.max(s - 1, 0)); return true; }
    if (e.key === 'Enter') { list[sel]?.open(nav); return true; }
    return false;
  });
  // Keep the highlighted row in view as the arrows move through a long list.
  useEffect(() => { document.getElementById(`goto-${sel}`)?.scrollIntoView({ block: 'nearest' }); }, [sel]);
  let lastGroup = '';
  return (
    <div className="goto-wrap">
      <div className="goto">
        <div className="goto-search">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
          <input className="f" autoFocus aria-label="Go To" aria-controls="goto-list" aria-activedescendant={list.length ? `goto-${sel}` : undefined} placeholder="Type a report, voucher or master…" value={q}
            onChange={(e) => { setQ(e.target.value); setSel(0); }} />
          <kbd>Alt+G</kbd>
        </div>
        <div role="listbox" id="goto-list" aria-label="Go To list" className="goto-list" tabIndex={0}>
          {list.map((d, i) => {
            const head = !q.trim() && d.group !== lastGroup ? d.group : '';
            lastGroup = d.group;
            return (
              <Fragment key={d.group + d.label}>
                {head && <div className="goto-head" aria-hidden="true">{head}</div>}
                <div id={`goto-${i}`} role="option" aria-selected={i === sel} className={`goto-row menu-row ${i === sel ? 'sel' : ''}`}
                  onMouseEnter={() => setSel(i)} onClick={() => d.open(nav)}>
                  <span>{d.label}</span><span className="g">{d.group}</span>
                </div>
              </Fragment>
            );
          })}
          {!list.length && <div className="goto-empty">{locked ? `${locked.label} is for the Owner or Manager only.` : 'Nothing matches.'}</div>}
        </div>
        <div className="goto-foot" aria-hidden="true">
          <span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> back</span>
          <span style={{ marginLeft: 'auto' }}>{list.length} {list.length === 1 ? 'place' : 'places'}</span>
        </div>
      </div>
    </div>
  );
}
