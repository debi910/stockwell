// "Ask Stockwell": a chat panel that slides in from the right (Ctrl+K, or the button at the top). Answers come from
// the books on the server; this panel only shows them. The chat is kept in this browser tab only, never on the server.
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { Nav } from '../nav';

type Table = { head: string[]; rows: string[][]; right?: number[] };
interface Reply {
  text: string;
  table?: Table;
  insight?: string;
  more?: { text: string; table?: Table; insight?: string }[];
  open?: { label: string; screen: string; props?: Record<string, unknown> }[];
  chips?: string[];
  note?: string;
  left?: number;
}
type Msg = { who: 'me'; text: string } | { who: 'bot'; reply: Reply } | { who: 'err'; text: string };

const KEEP = 'stockwell-ask-chat';
const load = (): Msg[] => { try { const s = sessionStorage.getItem(KEEP); return s ? JSON.parse(s) : []; } catch { return []; } };
const save = (m: Msg[]) => { try { sessionStorage.setItem(KEEP, JSON.stringify(m.slice(-30))); } catch { /* storage blocked */ } };

const STARTERS: Record<string, string[]> = {
  owner: ['How is the business doing?', 'Why are sales up or down this month?', 'Which customers stopped buying?', 'Which brand gives the best margin?', 'Which stock is not selling?', 'Who owes us the most?'],
  // Stockwell Lite's basic helper reads questions by their words: short, plain ones work best.
  lite: ['Sales today', 'Who owes the most?', 'Which bills are overdue?', 'Which items are low on stock?', 'How do I make a sales return?', 'How do I connect the second PC?'],
  operator: ['How many bills today?', 'Which bills are overdue?', 'Which customers stopped buying?', 'Which items are low on stock?', 'How do I make a sales return?', 'How do I send a bill on WhatsApp?'],
};

export function AskPanel({ nav, onClose }: { nav: Nav; onClose: () => void }) {
  const [msgs, setMsgs] = useState<Msg[]>(load);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => { save(msgs); end.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }); }, [msgs, busy]);

  const ask = async (q: string) => {
    q = q.trim();
    if (!q || busy) return;
    const earlier = msgs.filter((m): m is { who: 'me'; text: string } => m.who === 'me').map((m) => m.text).slice(-3);
    setMsgs((m) => [...m, { who: 'me', text: q }]);
    setText('');
    setBusy(true);
    try {
      const reply = await api.post<Reply>('/api/ask', { question: q, earlier });
      setMsgs((m) => [...m, { who: 'bot', reply }]);
    } catch (e: any) {
      setMsgs((m) => [...m, { who: 'err', text: e?.message || 'Stockwell could not be reached. Check the internet and try again.' }]);
    } finally {
      setBusy(false);
      setTimeout(() => input.current?.focus(), 0);
    }
  };
  const open = (o: { screen: string; props?: Record<string, unknown> }) => { nav.push({ name: o.screen, props: o.props }); onClose(); };
  const lite = nav.meta?.edition === 'lite';
  const starters = lite ? STARTERS.lite : STARTERS[nav.user?.role === 'operator' ? 'operator' : 'owner'];
  const last = [...msgs].reverse().find((m): m is { who: 'bot'; reply: Reply } => m.who === 'bot');

  return (
    <div className="ask-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="ask" role="dialog" aria-label="Ask Stockwell"
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
        <header className="ask-head">
          <div className="ask-mark" aria-hidden="true">✦</div>
          <div style={{ flex: 1 }}>
            <h2>Ask Stockwell</h2>
            <div className="ask-sub">Answers from your books. It only reads, never changes anything.</div>
          </div>
          {msgs.length > 0 && <button className="btn small ghost" onClick={() => setMsgs([])} title="Clear this chat">Clear</button>}
          <button className="ask-x" onClick={onClose} aria-label="Close" title="Close (Esc)">×</button>
        </header>

        <div className="ask-body" aria-live="polite">
          {msgs.length === 0 && (
            <div className="ask-hello">
              <p>Hello{nav.user ? ` ${nav.user.name}` : ''}! Ask about sales, dues, bills or stock, or how to do something in Stockwell.{lite ? ' Short, plain questions work best, like "Sales this month" or "How much does Ramesh owe?".' : ''}</p>
              <div className="ask-chips">{starters.map((s) => <button key={s} className="ask-chip" onClick={() => ask(s)}>{s}</button>)}</div>
            </div>
          )}
          {msgs.map((m, i) => m.who === 'me' ? (
            <div key={i} className="ask-me">{m.text}</div>
          ) : m.who === 'err' ? (
            <div key={i} className="ask-bot ask-err" role="alert">{m.text}</div>
          ) : (
            <div key={i} className="ask-bot">
              {m.reply.note && <div className="ask-note">{m.reply.note}</div>}
              <Part part={m.reply} />
              {m.reply.more?.map((p, j) => <div key={j} className="ask-more"><Part part={p} /></div>)}
              {!!m.reply.open?.length && (
                <div className="ask-open">{m.reply.open.map((o, j) => <button key={j} className="btn small" onClick={() => open(o)}>Open {o.label} →</button>)}</div>
              )}
              {!!m.reply.chips?.length && m === last && (
                <div className="ask-chips">{m.reply.chips.map((c) => <button key={c} className="ask-chip" onClick={() => ask(c)}>{c}</button>)}</div>
              )}
            </div>
          ))}
          {busy && <div className="ask-bot ask-typing" role="status" aria-label="Thinking"><span /><span /><span /></div>}
          <div ref={end} />
        </div>

        <form className="ask-input" onSubmit={(e) => { e.preventDefault(); ask(text); }}>
          <textarea ref={input} rows={1} value={text} maxLength={500} placeholder="Ask a question…" aria-label="Your question"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(text); } }} />
          <button className="btn primary" type="submit" disabled={busy || !text.trim()}>Ask</button>
        </form>
        <div className="ask-foot">{last?.reply.left !== undefined && last.reply.left <= 20 ? `${last.reply.left} questions left today · ` : ''}{lite ? 'Basic helper: works on this PC, no internet needed · Esc closes' : 'Uses Cloudflare\'s free AI · Esc closes'}</div>
      </aside>
    </div>
  );
}

/** One answer: its words, its table of figures from the books, and the AI's reading of them, marked as such. */
function Part({ part }: { part: { text: string; table?: Table; insight?: string } }) {
  return (
    <>
      <div className="ask-text">{part.text}</div>
      {part.table && part.table.rows.length > 0 && (
        <table className="ask-table">
          <thead><tr>{part.table.head.map((h, j) => <th key={j} className={part.table!.right?.includes(j) ? 'num' : ''}>{h}</th>)}</tr></thead>
          <tbody>{part.table.rows.map((r, k) => <tr key={k}>{r.map((c, j) => <td key={j} className={part.table!.right?.includes(j) ? 'num' : ''}>{c}</td>)}</tr>)}</tbody>
        </table>
      )}
      {part.insight && (
        <div className="ask-insight">
          <div className="ask-insight-h">What this means</div>
          <div>{part.insight}</div>
        </div>
      )}
    </>
  );
}
