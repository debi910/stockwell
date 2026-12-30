// Companies (each in its own folder on the main PC, or its own books in Stockwell Cloud), bringing books across from TallyPrime, and exporting them.
import { confirmBox } from '../components/Dialog';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api, desktop, isCloud, getToken, setCompanyToken, downloadText, fileAsBase64 } from '../api';
import { mergeVoucherResults, splitTallyXml } from '../../core/tallySplit';
import { Row, Text } from '../components/Field';
import { isOwner, useKeyBar, useNav, useTitle } from '../nav';
import { parseDate, shortDate, todayISO } from '../format';

export interface CompanyRow { id: string; name: string; books_from: string; gstin: string; city: string; folder: string; vouchers: number | null; last_entry: string | null; error?: string }

const fyStart = (iso: string) => { const [y, m] = iso.split('-').map(Number); return `${m >= 4 ? y : y - 1}-04-01`; };

/** The company list, as TallyPrime shows it: arrows move, Enter opens, Alt+C makes a new one. */
export function CompanyList({ companies, current, onOpen, onCreated, canCreate }: {
  companies: CompanyRow[]; current?: string | null; onOpen: (id: string) => void; onCreated?: (c: CompanyRow) => void; canCreate: boolean;
}) {
  const [sel, setSel] = useState(() => Math.max(0, companies.findIndex((c) => c.id === current)));
  const [making, setMaking] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!making) listRef.current?.focus(); }, [making]);
  const onKey = (e: React.KeyboardEvent) => {
    const own = () => { e.preventDefault(); e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); };
    if (e.key === 'ArrowDown') { own(); setSel((s) => Math.min(companies.length - 1, s + 1)); }
    else if (e.key === 'ArrowUp') { own(); setSel((s) => Math.max(0, s - 1)); }
    else if (e.key === 'Enter') { own(); const c = companies[sel]; if (c && !c.error) onOpen(c.id); }
    else if (e.altKey && e.key.toLowerCase() === 'c' && canCreate) { own(); setMaking(true); }
  };
  return (
    <div>
      {/* A list box of companies drawn as a table: the table is only layout, each row is one choice. */}
      <div className="report" ref={listRef} tabIndex={0} role="listbox" aria-label="Companies" aria-activedescendant={companies.length ? `company-${sel}` : undefined} onKeyDown={onKey} style={{ outline: 'none' }}>
        <table className="r" role="presentation">
          <thead aria-hidden="true"><tr><th>Company</th><th>{isCloud() ? 'Number' : 'Folder'}</th><th>Books from</th><th className="num">Vouchers</th><th>Last entry</th></tr></thead>
          <tbody role="presentation">
            {companies.map((c, i) => (
              <tr key={c.id} id={`company-${i}`} role="option" aria-selected={i === sel} className={`click ${i === sel ? 'sel' : ''}`}
                onMouseDown={() => setSel(i)} onDoubleClick={() => !c.error && onOpen(c.id)} onClick={() => setSel(i)}>
                <td><b>{c.name || `Company ${c.id}`}</b>{c.id === current && <span className="tag" style={{ marginLeft: 8 }}>open</span>}
                  {c.error && <div className="subtle" style={{ color: 'var(--bad)' }}>{c.error}</div>}</td>
                <td className="subtle" title={c.folder}>{c.id}</td>
                <td>{c.books_from ? shortDate(c.books_from) : ''}</td>
                <td className="num">{c.vouchers ?? ''}</td>
                <td>{c.last_entry ? shortDate(c.last_entry) : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="actions" style={{ justifyContent: 'flex-start' }}>
        <button className="btn primary" disabled={!companies[sel] || !!companies[sel].error} onClick={() => companies[sel] && !companies[sel].error && onOpen(companies[sel].id)}>Open (Enter)</button>
        {companies[sel]?.error && desktop?.restore && (
          <button className="btn danger" onClick={async () => {
            try { if (await desktop!.restore!(getToken(), companies[sel].id)) window.location.reload(); }
            catch (e: any) { toast.error(String(e.message ?? e).replace(/^Error invoking remote method '\w+': (Error: )?/, '')); }
          }}>Restore this company from a backup…</button>
        )}
        {canCreate && <button className="btn" onClick={() => setMaking(true)}>Create company (Alt+C)</button>}
      </div>
      {making && <NewCompany onDone={(c) => { setMaking(false); if (c) onCreated?.(c); }} />}
    </div>
  );
}

function NewCompany({ onDone }: { onDone: (c: CompanyRow | null) => void }) {
  const [name, setName] = useState('');
  const [from, setFrom] = useState(shortDate(fyStart(todayISO())));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async () => {
    const d = parseDate(from);
    if (!name.trim()) { setErr('Type the company name.'); return; }
    if (!d) { setErr(`"${from}" is not a date. Type it like 1-4-26.`); return; }
    setBusy(true);
    try { const c = await api.post<CompanyRow & { token?: string | null }>('/api/companies', { name: name.trim(), books_from: d }); setCompanyToken(c.id, c.token); onDone(c); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="panel" style={{ marginTop: 12, padding: 12, maxWidth: 560 }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); onDone(null); }
        if (e.key === 'Enter' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a')) { e.preventDefault(); e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); save(); }
      }}>
      <div className="section-title" style={{ marginTop: 0 }}>{isCloud() ? 'New company (gets books of its own)' : 'New company (gets a folder of its own)'}</div>
      <Row label="Company name"><Text name="Company name" value={name} onChange={setName} autoFocus /></Row>
      <Row label="Books begin from"><Text name="Books begin from" value={from} onChange={setFrom} /></Row>
      {err && <div className="hint" style={{ color: 'var(--bad)' }}>{err}</div>}
      <div className="actions" style={{ justifyContent: 'flex-start' }}>
        <button className="btn primary" disabled={busy} onClick={save}>Create (Ctrl+A)</button>
        <button className="btn" onClick={() => onDone(null)}>Cancel (Esc)</button>
      </div>
    </div>
  );
}

/** Before any company is open: shown when this PC has not picked one yet (or its company was removed). */
export function CompanyPicker({ companies, current, onOpen }: { companies: CompanyRow[]; current: string | null; onOpen: (id: string) => void }) {
  return (
    <div className="form" style={{ maxWidth: 900, margin: '40px auto' }}>
      <h2>Select company</h2>
      <p className="hint" style={{ marginTop: 0 }}>Each company keeps its own books in its own folder on the main PC. Pick one with the arrow keys and press Enter.</p>
      <CompanyList companies={companies} current={current} onOpen={onOpen} canCreate={false} />
      <p className="hint">To make a new company or bring one from Tally, open any company as Owner, then use the Gateway (Select Company, or Import from Tally).</p>
      {companies.some((c) => c.error) && <p className="hint" role="alert">A company marked in red could not be opened: its books file is damaged (often after a power cut). Select it and choose "Restore this company from a backup…" on the main PC. Backups are in Documents &gt; Stockwell &gt; Backups.</p>}
    </div>
  );
}

/** Gateway → Select Company: switch to another company, or make a new one. */
export function CompaniesScreen() {
  const nav = useNav();
  const [list, setList] = useState<{ companies: CompanyRow[]; current: string; multi: boolean } | null>(null);
  useTitle('Select Company');
  const [moveTick, setMoveTick] = useState(0);
  const load = () => api.get('/api/companies/list').then(setList).catch((e) => nav.toast(e.message, true));
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useKeyBar([], []);
  if (!list) return <div className="empty-state">Loading companies…</div>;
  // In the cloud only the companies this login can open are shown.
  const shown = isCloud() ? list.companies.filter((c) => c.vouchers !== null || c.id === list.current) : list.companies;
  return (
    <div className="form" style={{ maxWidth: 960 }}>
      <h2>{isCloud() ? 'Your companies' : 'Companies on the main PC'}</h2>
      {!list.multi && <p className="hint">This Stockwell keeps a single company. More companies can be made in the desktop app on the main PC.</p>}
      <CompanyList companies={shown} current={list.current} canCreate={list.multi && isOwner(nav)}
        onOpen={(id) => (id === list.current ? nav.pop() : nav.openCompany(id))}
        onCreated={(c) => { nav.toast(isCloud() ? `Company "${c.name}" made (number ${c.id})` : `Company "${c.name}" made in folder ${c.id}`); load(); }} />
      {list.multi && isOwner(nav) && nav.meta?.edition !== 'lite' && <BringInBackup onDone={() => { load(); setMoveTick((t) => t + 1); }} />}
      {list.multi && isOwner(nav) && nav.meta?.host === 'cloud' && <MovingCompanies tick={moveTick} onDone={load} />}
    </div>
  );
}

/** A Stockwell backup (.swbk) brought in as a new company: the office PC's books moved up to the cloud, or a
 *  cloud backup opened on the office PC. */
interface Moving { id: string; name: string; state: string; rows_done: number; rows_total: number; percent: number; nights_left: number; started: string; error: string }
const nightsText = (m: Moving) => m.state === 'failed' ? '' : m.nights_left <= 0 ? 'It should be ready within the hour.'
  : `About ${m.nights_left} more ${m.nights_left === 1 ? 'night' : 'nights'} to go.`;

/** Companies on their way up in parts (cloud): how far each has got, and Stop. */
function MovingCompanies({ tick, onDone }: { tick: number; onDone: () => void }) {
  const nav = useNav();
  const [list, setList] = useState<Moving[]>([]);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    let alive = true;
    let was = -1;
    const get = () => api.get<Moving[]>('/api/companies/moving').then((l) => {
      if (!alive) return;
      setList(l);
      if (was > l.length) done.current(); // one finished: it is in the company list now
      was = l.length;
    }).catch(() => { /* shown again next time */ });
    get();
    const t = setInterval(get, 60_000);
    return () => { alive = false; clearInterval(t); };
  }, [tick]);
  if (!list.length) return null;
  const stop = async (m: Moving) => {
    if (!(await confirmBox(`Stop moving "${m.name}" up? What has come up so far is thrown away; the books on the office PC are not touched.`, { yes: 'Stop it', no: 'Keep going', danger: true }))) return;
    try { await api.del(`/api/companies/moving/${m.id}`); setList((l) => l.filter((x) => x.id !== m.id)); nav.toast(`Stopped moving "${m.name}"`); } catch (e: any) { nav.toast(e.message, true); }
  };
  return (
    <div className="panel" style={{ padding: 14, marginTop: 16 }} data-moving>
      <b>Moving up</b>
      <table className="r" style={{ marginTop: 8 }}>
        <thead><tr><th>Company</th><th>Done</th><th>Note</th><th /></tr></thead>
        <tbody>
          {list.map((m) => (
            <tr key={m.id}>
              <td>{m.name} ({m.id})</td>
              <td>{m.state === 'failed' ? '—' : `${m.percent}%`}</td>
              <td className={m.state === 'failed' ? 'bad' : ''}>{m.state === 'failed' ? `Stopped by a problem: ${m.error} Stop it, then bring the file in again.` : nightsText(m)}</td>
              <td><button className="btn small" onClick={() => stop(m)}>Stop</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BringInBackup({ onDone }: { onDone: () => void }) {
  const nav = useNav();
  const [file, setFile] = useState<File | null>(null);
  const [locked, setLocked] = useState(false);
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ id: string; name: string; vouchers: number | null; addedLogin: boolean; made_at: string; moving?: Moving } | null>(null);
  const choose = async (f: File | null) => {
    setFile(f); setMade(null); setKey('');
    if (!f) return;
    const head = new Uint8Array(await f.slice(0, 5).arrayBuffer());
    if (String.fromCharCode(...head.slice(0, 4)) !== 'SWBK') { nav.toast('This is not a Stockwell backup file (.swbk).', true); setFile(null); return; }
    setLocked(head[4] === 1);
  };
  const go = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const r = await api.slow('/api/companies/from-backup', { data: await fileAsBase64(file), key: locked ? key : undefined, name: name.trim() || undefined }, 10);
      setMade(r);
      onDone();
      if (r.moving) { nav.toast(`"${r.name}" is moving up in parts`); return; }
      setCompanyToken(r.id, r.token);
      nav.toast(`"${r.name}" brought in as company ${r.id}`);
    } catch (e: any) { nav.toast(e.message, true); } finally { setBusy(false); }
  };
  const cloud = nav.meta?.host === 'cloud';
  return (
    <div className="panel" style={{ padding: 14, marginTop: 16 }} data-bring-in>
      <b>Bring in a Stockwell backup (.swbk)</b>
      <p className="hint" style={{ marginTop: 4 }}>{cloud
        ? 'Moves a company up from Stockwell on the office PC (Backup → Save the books for Stockwell Cloud), or brings back a downloaded or nightly backup. It becomes a new company here; nothing else changes.'
        : 'Opens a company from Stockwell Cloud (a downloaded backup, or a nightly one from Google Drive or GitHub) as a new company on this PC. Nothing else changes.'}</p>
      <div className="form" data-form style={{ margin: 0, maxWidth: 620 }}>
        <Row label="Backup file"><input type="file" accept=".swbk" aria-label="Backup file" onChange={(e) => choose(e.target.files?.[0] ?? null)} /></Row>
        {file && locked && <Row label="Backup key"><input className="f" aria-label="Backup key" value={key} onChange={(e) => setKey(e.target.value)} placeholder="XXXX-XXXX-…" autoComplete="off" spellCheck={false} /></Row>}
        {file && <Row label="Name"><input className="f" aria-label="Name for the company" value={name} onChange={(e) => setName(e.target.value)} placeholder="As in the backup" /></Row>}
        <div className="actions"><button className="btn primary" disabled={!file || busy || (locked && !key.trim())} onClick={go}>{busy ? 'Bringing in…' : 'Bring in'}</button></div>
      </div>
      {made?.moving && (
        <p role="status">
          <b>{made.name}</b> is big, so it moves up in parts: a share each night, to stay within Cloudflare's free daily
          allowance. {nightsText(made.moving)} It joins the company list by itself when the last part is in; the books on
          the office PC carry on as they are meanwhile.
        </p>
      )}
      {made && !made.moving && (
        <p role="status">
          <b>{made.name}</b> is company {made.id}{made.vouchers !== null ? ` with ${made.vouchers} vouchers` : ''}, from a backup made {new Date(made.made_at).toLocaleString('en-IN')}.
          {made.addedLogin ? ' Your login was added to it as an Owner, since the backup had no login of your name.' : ''}{' '}
          <button className="btn small" onClick={() => nav.openCompany(made.id)}>Open it</button>
        </p>
      )}
    </div>
  );
}

// ---------------- Import from Tally ----------------

/** Text of a Tally file: TallyPrime writes UTF-8 or UTF-16 ("Unicode"). */
function decodeTally(buf: ArrayBuffer): string {
  const b = new Uint8Array(buf);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
  if (b.length > 3 && b[1] === 0 && b[3] === 0) return new TextDecoder('utf-16le').decode(b);
  return new TextDecoder('utf-8').decode(b);
}

interface FileGroup { folder: string; files: File[]; tallyData: boolean; name: string }

/** A chosen folder: each sub-folder is one company (as Tally keeps them); files straight inside it are one company. */
export function groupTallyFiles(files: File[]): FileGroup[] {
  const groups = new Map<string, File[]>();
  for (const f of files) {
    const parts = ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name).split('/');
    const key = parts.length > 2 ? parts[parts.length - 2] : parts.length === 2 ? parts[0] : '';
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  return [...groups.entries()].map(([folder, list]) => ({
    folder, name: folder,
    files: list.filter((f) => /\.xml$/i.test(f.name)),
    // TallyPrime's own data files (Company.1800, Tran.1800, *.TSF): only TallyPrime can read them.
    tallyData: list.some((f) => /\.(\d{3,4}|tsf)$/i.test(f.name)),
  })).filter((g) => g.files.length || g.tallyData).sort((a, b) => a.folder.localeCompare(b.folder));
}

type Job = { id: number; state: 'running' | 'done' | 'failed'; step: string; done: number; total: number; error?: string;
  companies: { tally: string; id: string; name: string; masters?: any; vouchers?: any; error?: string; monthErrors?: string[] }[] };

function ImportSummary({ masters, vouchers, monthErrors }: { masters?: any; vouchers?: any; monthErrors?: string[] }) {
  const notes: string[] = [...(masters?.skipped ?? []), ...(vouchers?.skipped ?? [])];
  return (
    <div className="subtle">
      {masters && <>Masters: {masters.ledgers} ledgers ({masters.bills ?? 0} pending bills), {masters.items} items, {masters.groups} groups, {masters.godowns ?? 0} godowns. </>}
      {vouchers && <>Vouchers: {vouchers.vouchers} brought in{vouchers.already ? `, ${vouchers.already} were already here` : ''}{vouchers.updated ? `, ${vouchers.updated} altered in Tally and updated` : ''}{vouchers.removed ? `, ${vouchers.removed} deleted in Tally and taken out` : ''}{vouchers.from ? ` (${shortDate(vouchers.from)} to ${shortDate(vouchers.to)})` : ''}.
        {Object.keys(vouchers.byType ?? {}).length > 0 && <> {Object.entries(vouchers.byType).map(([k, n]) => `${k} ${n}`).join(', ')}.</>}</>}
      {monthErrors && monthErrors.length > 0 && (
        <div role="alert" style={{ color: 'var(--bad)', marginTop: 4 }}>
          {monthErrors.length} month{monthErrors.length > 1 ? 's' : ''} could not be brought in (the rest were). Import again to try {monthErrors.length > 1 ? 'them' : 'it'} again.
          <ul>{monthErrors.slice(0, 50).map((s, i) => <li key={i}>{s}</li>)}</ul>
        </div>
      )}
      {notes.length > 0 && (
        <details style={{ marginTop: 4 }}>
          <summary style={{ color: 'var(--bad)' }}>{notes.length} to check (left out or changed). See the list</summary>
          <ul>{notes.slice(0, 200).map((s: string, i: number) => <li key={i}>{s}</li>)}</ul>
        </details>
      )}
    </div>
  );
}

/** Tally messages (vouchers) per request when importing into the cloud. */
const CLOUD_PART = 400;

export function ImportTally() {
  const nav = useNav();
  const cloud = nav.meta?.host === 'cloud';
  useTitle('Import from Tally');
  const [url, setUrl] = useState('http://localhost:9000');
  const [found, setFound] = useState<{ name: string; booksFrom: string | null }[] | null>(null);
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [into, setInto] = useState<'new' | 'current'>('new');
  const [job, setJob] = useState<Job | null>(null);
  const [busy, setBusy] = useState(false);
  const [groups, setGroups] = useState<FileGroup[]>([]);
  const [fileInto, setFileInto] = useState<'new' | 'current'>('new');
  const [fileLog, setFileLog] = useState<{ folder: string; id?: string; name: string; status: string; masters?: any; vouchers?: any; error?: string }[]>([]);
  const [multi, setMulti] = useState(true);
  const folderInput = useRef<HTMLInputElement>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  useEffect(() => { api.get('/api/companies/list').then((l) => setMulti(!!l.multi)).catch(() => {}); }, []);
  useEffect(() => { if (!multi) { setInto('current'); setFileInto('current'); } }, [multi]);

  const findCompanies = async () => {
    setBusy(true);
    try {
      const list = await api.get<{ name: string; booksFrom: string | null }[]>(`/api/tally/companies?url=${encodeURIComponent(url)}`);
      setFound(list);
      setPick(new Set(list.length === 1 ? [list[0].name] : []));
      if (!list.length) nav.toast('TallyPrime has no company open. Open the companies there (Alt+F3 > Select Company) and try again.', true);
    } catch (e: any) { nav.toast(e.message, true); } finally { setBusy(false); }
  };
  const start = async () => {
    try {
      const j = await api.post<Job>('/api/tally/import', { url, companies: [...pick], into });
      setJob(j);
    } catch (e: any) { nav.toast(e.message, true); }
  };
  useEffect(() => {
    if (!job || job.state !== 'running') return;
    const t = setInterval(() => api.get<Job>(`/api/tally/jobs/${job.id}`).then((j) => {
      setJob(j);
      if (j.state !== 'running') { nav.toast(j.state === 'done' ? 'Brought across from Tally' : j.error ?? 'The import stopped', j.state !== 'done'); if (into === 'current') nav.refreshCompany(); }
    }).catch(() => {}), 1000);
    return () => clearInterval(t);
  }, [job?.id, job?.state]); // eslint-disable-line react-hooks/exhaustive-deps

  const importFiles = async () => {
    if (groups.some((g) => g.tallyData && !g.files.length)) return;
    setBusy(true);
    const log: typeof fileLog = groups.map((g) => ({ folder: g.folder, name: g.name, status: 'Waiting' }));
    setFileLog([...log]);
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      const row = log[i];
      try {
        let target: string | undefined;
        if (fileInto === 'new') {
          row.status = 'Making the company…'; setFileLog([...log]);
          const c = await api.post<CompanyRow & { token?: string | null }>('/api/companies', { name: g.name || `From Tally ${i + 1}` });
          setCompanyToken(c.id, c.token);
          target = c.id; row.id = c.id; row.name = c.name;
        }
        // Masters first, so every voucher finds its ledgers and items.
        const texts = await Promise.all(g.files.map(async (f) => ({ f, xml: decodeTally(await f.arrayBuffer()) })));
        texts.sort((a, b) => Number(/<VOUCHER\b/.test(a.xml)) - Number(/<VOUCHER\b/.test(b.xml)));
        for (const t of texts) {
          // The cloud takes a big Day Book in parts (each request has a size and time limit); the PC takes it whole.
          const parts = cloud && /<VOUCHER\b/.test(t.xml) ? splitTallyXml(t.xml, CLOUD_PART) : [t.xml];
          for (let p = 0; p < parts.length; p++) {
            row.status = parts.length > 1 ? `Reading ${t.f.name} (part ${p + 1} of ${parts.length})…` : `Reading ${t.f.name}…`; setFileLog([...log]);
            const r = await api.slow('/api/import/tally', { xml: parts[p] }, 15, target);
            if (r.ledgers || r.items || r.groups || r.skipped?.length) row.masters = r;
            if (r.vouchers) row.vouchers = mergeVoucherResults(row.vouchers, r.vouchers);
          }
        }
        row.status = 'Done';
      } catch (e: any) { row.status = 'Stopped'; row.error = e.message; }
      setFileLog([...log]);
    }
    setBusy(false);
    if (fileInto === 'current') nav.refreshCompany();
  };

  const onlyTallyData = groups.length > 0 && groups.every((g) => g.tallyData && !g.files.length);
  const pct = job && job.total ? Math.round((job.done / job.total) * 100) : 0;
  return (
    <div className="form" data-form style={{ maxWidth: 900 }}>
      <h2>Bring books across from TallyPrime</h2>
      <p className="hint" style={{ marginTop: 0 }}>Brings everything: groups, ledgers with opening balances and pending bills, stock items with opening stock, batches and godowns, and every voucher (sales, purchases, receipts, payments, journals, notes and stock journals) exactly as in Tally. Each Tally company becomes a Stockwell company in its own folder. Running it again later brings in only new vouchers.</p>

      {cloud ? (
        <p className="hint" role="note">Bringing books straight from a running TallyPrime works from Stockwell on the office PC. Here, use XML files exported from Tally (below).</p>
      ) : (<>
      <div className="section-title">Way 1: straight from TallyPrime (best)</div>
      <ol className="steps">
        <li>Open TallyPrime on this PC (or another office PC). Its data folder (for example D:\Tally data) is where it reads the companies from.</li>
        <li>In TallyPrime press F1 (Help) → Settings → Connectivity: "TallyPrime acts as" = Both, Port = 9000.</li>
        <li>Open the companies you want (Alt+F3 → Select Company; Shift+Enter picks more than one).</li>
      </ol>
      <Row label="Tally address"><Text name="Tally address" value={url} onChange={setUrl} /></Row>
      <div className="actions" style={{ justifyContent: 'flex-start' }}><button className="btn" disabled={busy} onClick={findCompanies}>Find companies open in Tally</button></div>
      {found && found.length > 0 && (
        <div className="panel" style={{ padding: 12 }}>
          {found.map((c) => (
            <label key={c.name} style={{ display: 'block', padding: '2px 0' }}>
              <input type="checkbox" aria-label={`Tally company ${c.name}`} checked={pick.has(c.name)}
                onChange={(e) => setPick((p) => { const n = new Set(p); if (e.target.checked) n.add(c.name); else n.delete(c.name); return n; })} />
              {' '}<b>{c.name}</b>{c.booksFrom && <span className="subtle"> · books from {shortDate(c.booksFrom)}</span>}
            </label>
          ))}
          <div style={{ marginTop: 8 }}>
            {multi && <label><input type="radio" checked={into === 'new'} onChange={() => setInto('new')} /> Make a new Stockwell company for each</label>}
            <label style={{ marginLeft: multi ? 16 : 0 }}><input type="radio" checked={into === 'current'} disabled={pick.size > 1} onChange={() => setInto('current')} /> Add into this company ({nav.company.name || 'open now'})</label>
          </div>
          <div className="actions" style={{ justifyContent: 'flex-start' }}>
            <button className="btn primary" disabled={!pick.size || job?.state === 'running'} onClick={start}>Bring across ({pick.size})</button>
          </div>
        </div>
      )}
      {job && (
        <div className="panel" style={{ padding: 12, marginTop: 8 }} aria-label="Import progress">
          <div><b>{job.state === 'running' ? job.step : job.state === 'done' ? 'Finished' : 'Stopped'}</b> {job.state === 'running' && <span className="subtle">({pct}%)</span>}</div>
          <div style={{ height: 6, background: 'var(--line-soft)', borderRadius: 3, margin: '6px 0' }}><div style={{ width: `${pct}%`, height: 6, background: 'var(--navy)', borderRadius: 3, transition: 'width 300ms ease-out' }} /></div>
          {job.error && <div className="hint" style={{ color: 'var(--bad)' }}>{job.error}</div>}
          {job.companies.map((c) => (
            <div key={c.tally} style={{ marginTop: 8 }}>
              <b>{c.name}</b>{c.id && <span className="subtle"> · folder {c.id}</span>}
              {c.error ? <div className="hint" style={{ color: 'var(--bad)' }}>{c.error}</div> : <ImportSummary masters={c.masters} vouchers={c.vouchers} monthErrors={c.monthErrors} />}
              {job.state !== 'running' && c.id && !c.error && into === 'new' && <button className="btn" style={{ marginTop: 4 }} onClick={() => nav.openCompany(c.id)}>Open this company</button>}
            </div>
          ))}
          {job.state !== 'running' && <div className="subtle" style={{ marginTop: 8 }}>Next: open the company and compare its Trial Balance and Stock Summary with Tally's for the same date.</div>}
        </div>
      )}
      </>)}

      <div className="section-title" style={{ marginTop: 18 }}>{cloud ? 'From XML files exported from Tally' : 'Way 2: from XML files exported from Tally'}</div>
      <ol className="steps">
        <li>In TallyPrime, for each company: Alt+E (Export) → Masters → Format XML → Export, then Alt+E → Transactions → Day Book (period: from the books start to today) → Format XML → Export.</li>
        <li>Keep each company's files in a folder of its own (one folder per company), then choose the folder that holds them.</li>
      </ol>
      <input ref={folderInput} type="file" aria-label="Tally export folder" multiple hidden {...{ webkitdirectory: '', directory: '' } as any}
        onChange={(e) => { setGroups(groupTallyFiles(Array.from(e.target.files ?? []))); setFileLog([]); e.target.value = ''; }} />
      <input ref={filesInput} type="file" aria-label="Tally XML files" multiple hidden accept=".xml,text/xml,.1800,.tsf"
        onChange={(e) => { setGroups(groupTallyFiles(Array.from(e.target.files ?? []))); setFileLog([]); e.target.value = ''; }} />
      <div className="actions" style={{ justifyContent: 'flex-start' }}>
        <button className="btn" onClick={() => folderInput.current?.click()}>Choose the folder…</button>
        <button className="btn" onClick={() => filesInput.current?.click()}>Choose files of one company…</button>
      </div>
      {onlyTallyData && (
        <div className="panel" style={{ padding: 12, marginTop: 8, borderColor: 'var(--bad)' }} role="alert">
          <b>This is TallyPrime's own data folder.</b> Its files (Company.1800, TranMgr.1800…) are kept in Tally's private format, and only TallyPrime can read them.
          {cloud ? 'In TallyPrime, export each company as XML files (Alt+E, as below) and choose those files here.' : 'Use Way 1 above: open TallyPrime with this folder as its data folder, open the companies, and bring them across. Or export XML files from Tally as in Way 2.'}
        </div>
      )}
      {groups.length > 0 && !onlyTallyData && (
        <div className="panel" style={{ padding: 12, marginTop: 8 }}>
          <table className="r" style={{ width: '100%' }}>
            <thead><tr><th>Folder</th><th>New company name</th><th>Files</th><th>Status</th></tr></thead>
            <tbody>
              {groups.map((g, i) => {
                const log = fileLog[i];
                return (
                  <tr key={g.folder + i}>
                    <td>{g.folder || '(chosen files)'}</td>
                    <td>{fileInto === 'new'
                      ? <input className="f" aria-label={`Company name ${i + 1}`} value={g.name} onChange={(e) => setGroups((gs) => gs.map((x, k) => (k === i ? { ...x, name: e.target.value } : x)))} />
                      : nav.company.name}</td>
                    <td>{g.files.map((f) => f.name).join(', ') || <span className="subtle">Tally data files only (use Way 1)</span>}</td>
                    <td>{log ? <>{log.status}{log.error && <div className="hint" style={{ color: 'var(--bad)' }}>{log.error}</div>}<ImportSummary masters={log.masters} vouchers={log.vouchers} />
                      {log.status === 'Done' && log.id && <button className="btn" onClick={() => nav.openCompany(log.id!)}>Open</button>}</> : ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div style={{ marginTop: 8 }}>
            {multi && <label><input type="radio" checked={fileInto === 'new'} onChange={() => setFileInto('new')} /> A new Stockwell company for each folder</label>}
            <label style={{ marginLeft: multi ? 16 : 0 }}><input type="radio" checked={fileInto === 'current'} disabled={groups.length > 1} onChange={() => setFileInto('current')} /> Into this company ({nav.company.name || 'open now'})</label>
          </div>
          <div className="actions" style={{ justifyContent: 'flex-start' }}>
            <button className="btn primary" disabled={busy || groups.every((g) => !g.files.length)} onClick={importFiles}>{busy ? 'Importing…' : 'Import these files'}</button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------- Export ----------------
export function ExportCompanies() {
  const nav = useNav();
  useTitle('Export to Tally XML');
  const [all, setAll] = useState(false);
  const [dir, setDir] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ dir: string; companies: { id: string; name: string; folder: string; vouchers: number }[] } | null>(null);
  const [main, setMain] = useState(false);
  useEffect(() => { desktop?.connection().then((c) => setMain(c.mode === 'main')).catch(() => {}); }, []);
  // In the cloud the files download to this computer; on the office network the main PC writes them into a folder.
  const cloud = nav.meta?.host === 'cloud';
  const download = async () => {
    const ids = all ? (await api.get('/api/companies/list')).companies.map((c: any) => c.id as string) : [nav.company.id as string];
    const out: { id: string; name: string; folder: string; vouchers: number }[] = [];
    const failed: string[] = [];
    for (const id of ids) {
      try {
        const f = await api.getIn<{ id: string; name: string; masters: string; dayBook: string; vouchers: number }>('/api/export/tally-files', id);
        const base = `${(f.name || 'Company').replace(/[\\/:*?"<>|]/g, '-').trim()} (${f.id})`;
        downloadText(`${base} Masters.xml`, f.masters, 'text/xml');
        downloadText(`${base} DayBook.xml`, f.dayBook, 'text/xml');
        out.push({ id: f.id, name: f.name, folder: 'Downloads', vouchers: f.vouchers });
      } catch (e: any) { failed.push(`${id}: ${e.status === 401 ? 'open this company and log in to it first' : e.message}`); }
    }
    setDone({ dir: 'Downloads', companies: out });
    if (failed.length) nav.toast(`Not exported: ${failed.join('; ')}`, true); else nav.toast('Export finished');
  };
  const run = async () => {
    setBusy(true);
    try {
      if (cloud) await download();
      else { const r = await api.slow<typeof done>('/api/export/companies', { all, dir: dir || undefined }, 10); setDone(r); nav.toast('Export finished'); }
    } catch (e: any) { nav.toast(e.message, true); } finally { setBusy(false); }
  };
  // Ctrl+A always exports what is chosen on screen now, even when pressed straight after a click.
  const runRef = useRef(run);
  runRef.current = run;
  useKeyBar([{ key: 'Ctrl+A', label: 'Export', run: () => runRef.current() }], []);
  return (
    <div className="form" data-form style={{ maxWidth: 820 }}>
      <h2>Export to Tally XML</h2>
      <p className="hint" style={{ marginTop: 0 }}>Each company goes into a folder of its own, named after the company, with two files: Masters.xml (ledgers, items and opening balances) and DayBook.xml (every voucher). TallyPrime can take these files in (Alt+O Import → Masters, then Transactions), and Stockwell's own Import from Tally reads them too.</p>
      <div>
        <label><input type="radio" checked={!all} onChange={() => setAll(false)} /> This company ({nav.company.name})</label>
        <label style={{ marginLeft: 16 }}><input type="radio" checked={all} onChange={() => setAll(true)} /> All companies</label>
      </div>
      <Row label="Folder">
        <span>{cloud ? 'Your Downloads folder (two files per company)' : dir || (main ? 'Documents\\Stockwell\\Exports (on this PC)' : "Documents\\Stockwell\\Exports on the main PC")}</span>
        {main && desktop && <button className="btn" style={{ marginLeft: 8 }} onClick={async () => { const d = await desktop!.chooseFolder(); if (d) setDir(d); }}>Browse…</button>}
      </Row>
      <div className="actions" style={{ justifyContent: 'flex-start' }}><button className="btn primary" disabled={busy} onClick={run}>{busy ? 'Exporting…' : 'Export (Ctrl+A)'}</button></div>
      {done && (
        <div className="panel" style={{ padding: 12 }}>
          {done.companies.map((c) => <div key={c.id}><b>{c.name || c.id}</b>: {c.vouchers} vouchers → <span className="subtle">{c.folder}</span></div>)}
        </div>
      )}
    </div>
  );
}
