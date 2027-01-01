import { forwardRef, useEffect, useMemo, useRef, useState } from 'react';
import { focusNext } from '../format';

export interface ComboOption {
  id: number | string;
  label: string;
  meta?: string;
}

interface Props {
  value: number | string | null | undefined;
  options: ComboOption[];
  onChange: (id: any, opt: ComboOption | null) => void;
  title: string;
  placeholder?: string;
  /** Shown as "+ Create" in the list (Alt+C) and called with what was typed. */
  onCreate?: (typed: string) => void;
  autoFocus?: boolean;
  name?: string;
  onEnterDone?: () => void;
  /** Enter on an empty field (e.g. to finish the item list). */
  onEmptyEnter?: () => void;
  disabled?: boolean;
  /** Ctrl+Enter: alter the chosen master (Tally's "alter master on the fly"). */
  onAlter?: (id: any) => void;
  /** Enter on the empty field picks the highlighted entry (a list of pending bills), instead of onEmptyEnter. */
  pickOnEmptyEnter?: boolean;
}

/**
 * A type-ahead field with a pop-up list, like picking a ledger or item in Tally.
 * Typing filters, arrows move, Enter picks, Alt+C creates a new master.
 */
export const Combo = forwardRef<HTMLInputElement, Props>(function Combo(
  { value, options, onChange, title, placeholder, onCreate, autoFocus, name, onEnterDone, onEmptyEnter, disabled, onAlter, pickOnEmptyEnter },
  ref,
) {
  const current = options.find((o) => String(o.id) === String(value ?? ''));
  const [text, setText] = useState(current?.label ?? '');
  const [open, setOpen] = useState(false);
  const [notInList, setNotInList] = useState(false);
  const [sel, setSel] = useState(0);
  // Arrows were used in the open list: Enter then picks the highlighted entry even on an empty field.
  const [moved, setMoved] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const setRefs = (el: HTMLInputElement | null) => {
    inputRef.current = el;
    if (typeof ref === 'function') ref(el);
    else if (ref) ref.current = el;
  };

  // What the user typed is kept while the list is open; otherwise (or when nothing was typed yet, e.g. the
  // default Cash account arriving after the screen opened) the box shows the chosen master's name.
  const typed = useRef(false);
  useEffect(() => {
    if (open && typed.current) return;
    setText(current?.label ?? '');
    // A name filled in while the cursor is already in the box (the party's salesman, picked a moment ago) is
    // highlighted, as on entering the box, so typing replaces it instead of adding to it.
    const el = inputRef.current;
    if (el && document.activeElement === el && !typed.current) setTimeout(() => { if (document.activeElement === el && !typed.current) el.select(); }, 0);
  }, [current?.label, open]);

  // The list or the chosen master can arrive after the cursor entered the box (Alt+C's "Under: Sundry Debtors"
  // is filled once the groups load). Until the user types or uses the arrows, the highlight follows the chosen
  // master, so Enter keeps what the box shows instead of picking the first entry. The same holds when what was
  // typed is the chosen master's name: the whole list is shown then, with that master highlighted.
  useEffect(() => {
    if (!open || moved || !current) return;
    if (typed.current && text.trim().toLowerCase() !== current.label.toLowerCase()) return;
    const i = options.findIndex((o) => String(o.id) === String(current.id));
    if (i >= 0) setSel(i);
  }, [open, moved, current?.id, current?.label, options, text]);

  const filtered = useMemo(() => {
    const t = text.trim().toLowerCase();
    if (!open || !t || t === current?.label.toLowerCase()) return options;
    const starts = options.filter((o) => o.label.toLowerCase().startsWith(t));
    const has = options.filter((o) => !o.label.toLowerCase().startsWith(t) && o.label.toLowerCase().includes(t));
    // Then names holding every typed word in any order ("dant 100" finds "Patanjali Dant Kanti Natural 100g").
    const words = t.split(/\s+/).filter(Boolean);
    const all = words.length > 1 ? options.filter((o) => { const l = o.label.toLowerCase(); return !l.includes(t) && words.every((w) => l.includes(w)); }) : [];
    return [...starts, ...has, ...all];
  }, [text, options, open, current?.label]);

  useEffect(() => {
    const el = listRef.current?.querySelector('.opt.sel');
    (el as HTMLElement | null)?.scrollIntoView?.({ block: 'nearest' });
  }, [sel, open]);

  const pick = (o: ComboOption | undefined) => {
    if (!o) return;
    onChange(o.id, o);
    setText(o.label);
    setOpen(false);
    if (onEnterDone) onEnterDone();
    else setTimeout(() => focusNext(inputRef.current), 0);
  };

  // An empty optional field (batch "Auto", no bill) shows no highlight until the arrows are used.
  const emptyDefault = !!onEmptyEnter && !pickOnEmptyEnter && !text.trim() && (value === null || value === undefined || value === '');
  const showSel = !(emptyDefault && !moved);

  return (
    <div className="combo">
      <input
        ref={setRefs}
        name={name}
        aria-label={name ?? title}
        disabled={disabled}
        className="f"
        value={text}
        placeholder={placeholder}
        autoFocus={autoFocus}
        autoComplete="off"
        onFocus={(e) => { typed.current = false; setMoved(false); setNotInList(false); setOpen(true); e.currentTarget.select(); const i = options.findIndex((o) => o.id === current?.id); setSel(i >= 0 ? i : 0); }}
        onBlur={() => {
          // Typed a whole name (or narrowed the list to one) and left with Tab: take it, as Enter would.
          const t = text.trim().toLowerCase();
          if (open && t && t !== (current?.label.toLowerCase() ?? '')) {
            const exact = options.find((o) => o.label.toLowerCase() === t) ?? (filtered.length === 1 ? filtered[0] : undefined);
            if (exact) onChange(exact.id, exact);
          }
          setTimeout(() => setOpen(false), 120);
        }}
        onChange={(e) => { typed.current = true; setNotInList(false); setText(e.target.value); setOpen(true); setSel(0); }}
        onKeyDown={(e) => {
          if (e.ctrlKey && e.key === 'Enter' && onAlter) {
            e.preventDefault(); e.stopPropagation();
            const target = open && filtered[sel] ? filtered[sel] : current;
            if (target) { setOpen(false); onAlter(target.id); }
            return;
          }
          if (e.altKey && (e.key === 'c' || e.key === 'C') && onCreate) { e.preventDefault(); e.stopPropagation(); setOpen(false); onCreate(text === current?.label ? '' : text); return; }
          if (!open) {
            if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (!text.trim() && onEmptyEnter) onEmptyEnter(); else focusNext(inputRef.current); }
            return;
          }
          if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); setMoved(true); setSel((s) => (moved || !emptyDefault ? Math.min(s + 1, filtered.length - 1) : s)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); setMoved(true); setSel((s) => Math.max(s - 1, 0)); }
          else if (e.key === 'Enter') {
            e.preventDefault(); e.stopPropagation();
            if (!text.trim() && onEmptyEnter && !moved && !pickOnEmptyEnter) { setOpen(false); onEmptyEnter(); return; }
            if (filtered.length) pick(filtered[sel]);
            // Not in the list: as in Tally, a new master is made only with Alt+C, never by a typo and Enter.
            else if (text.trim()) setNotInList(true);
            // Nothing to pick from and nothing typed (an optional field with an empty list): move on.
            else if (!text.trim()) { setOpen(false); focusNext(inputRef.current); }
          } else if (e.key === 'Escape' && text !== (current?.label ?? '')) {
            e.stopPropagation(); setText(current?.label ?? '');
          }
        }}
      />
      {open && (
        <div className="picker" ref={listRef} role="listbox" aria-label={title}>
          <div className="ph"><span>{title}</span><span>{onCreate ? 'Alt+C Create' : ''}{onCreate && onAlter ? ' · ' : ''}{onAlter ? 'Ctrl+Enter Alter' : ''}</span></div>
          {filtered.slice(0, 300).map((o, i) => (
            <div key={o.id} role="option" aria-selected={showSel && i === sel} className={`opt ${showSel && i === sel ? 'sel' : ''}`} onMouseDown={(e) => { e.preventDefault(); pick(o); }}>
              <span>{o.label}</span>{o.meta && <span className="meta">{o.meta}</span>}
            </div>
          ))}
          {!filtered.length && (
            <div className="opt create" onMouseDown={(e) => { e.preventDefault(); if (onCreate) onCreate(text.trim()); }}>
              {onCreate ? `Not in list. Alt+C creates "${text.trim()}"` : notInList ? 'Not in list' : 'Nothing matches'}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
