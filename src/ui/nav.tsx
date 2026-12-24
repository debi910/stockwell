import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';

export interface Screen {
  name: string;
  props?: Record<string, any>;
  uid?: number;
}

export interface KeyAction {
  key: string; // shown in the key bar, e.g. "Ctrl+A"
  label: string;
  run?: () => void;
  disabled?: boolean;
  /** Works but is not listed in the key bar. */
  hidden?: boolean;
}

export interface Nav {
  stack: Screen[];
  push(s: Screen): void;
  pop(): void;
  replace(s: Screen): void;
  home(): void;
  toast(message: string, error?: boolean): void;
  /** Logged-in user, or null when logins are off (then everyone acts as Owner). */
  user: { id: number; name: string; role: 'owner' | 'manager' | 'operator' } | null;
  company: any;
  meta: any;
  refreshCompany(): Promise<void>;
  /** Opens another company (each company is its own folder on the main PC); its own login is asked if it has one. */
  openCompany(id: string): void;
  workDate: string;
  setWorkDate(d: string): void;
  /** slot: which part of the screen these keys come from (each hook has its own; they are shown together). */
  setScreenKeys(depth: number, keys: KeyAction[], slot?: string): void;
  setTitle(depth: number, title: string): void;
  registerHandler(depth: number, h: ((e: KeyboardEvent) => boolean | void) | null, slot?: string): void;
  depth: number;
}

export const NavContext = createContext<Nav>(null as never);
export const DepthContext = createContext(0);

export function useNav(): Nav & { depth: number } {
  const nav = useContext(NavContext);
  const depth = useContext(DepthContext);
  return { ...nav, depth };
}

/** Work typed but not saved yet, on any open screen (a half-filled voucher): leaving the company asks first. */
export const unsavedWork = new Map<string, string>();
/** Notes this screen's unsaved work while `dirty` is true (label: what would be lost, e.g. "Sales voucher"). */
export function useUnsaved(dirty: boolean, label: string) {
  const id = useId();
  useEffect(() => {
    if (dirty) unsavedWork.set(id, label); else unsavedWork.delete(id);
    return () => { unsavedWork.delete(id); };
  }, [dirty, label, id]);
}

/** Register a keyboard handler for the screen on top; return true when the key was used. */
export function useScreenKeys(handler: (e: KeyboardEvent) => boolean | void) {
  const nav = useContext(NavContext);
  const depth = useContext(DepthContext);
  const ref = useRef(handler);
  ref.current = handler;
  const slot = useId();
  useEffect(() => {
    nav.registerHandler(depth, (e) => ref.current(e), slot);
    return () => nav.registerHandler(depth, null, slot);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [depth]);
}

/** Buttons shown in the right-hand key bar for the current screen. */
export function useKeyBar(keys: KeyAction[], deps: unknown[]) {
  const nav = useContext(NavContext);
  const depth = useContext(DepthContext);
  const slot = useId();
  useEffect(() => {
    nav.setScreenKeys(depth, keys, slot);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

export function useTitle(title: string) {
  const nav = useContext(NavContext);
  const depth = useContext(DepthContext);
  useEffect(() => nav.setTitle(depth, title), [title, depth]);
}

/** "Ctrl+A", "Alt+C", "F8", "Esc", "Enter" … from a keyboard event. */
export function keyName(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey && e.key.length > 1) parts.push('Shift');
  let k = e.key;
  if (k === 'Escape') k = 'Esc';
  else if (k.length === 1) k = k.toUpperCase();
  parts.push(k);
  return parts.join('+');
}

/** True when the person may see owner-only things (profit, edit log, settings). */
/** An Owner or a Manager: everything in the books (a Manager just cannot manage Owners' and Managers' logins). */
export const isOwner = (nav: Nav) => !nav.user || nav.user.role !== 'operator';
/** Only an Owner. */
export const isRealOwner = (nav: Nav) => !nav.user || nav.user.role === 'owner';
export const ROLE_LABEL: Record<string, string> = { owner: 'Owner', manager: 'Manager', operator: 'Billing operator' };

/** Goes up whenever anyone, on any PC, changes the books. Put it in a report's fetch deps so an open
 *  report refreshes by itself instead of showing figures from when it was opened. */
export function useBooksVersion(): number {
  const [v, setV] = useState(0);
  useEffect(() => {
    const on = () => setV((x) => x + 1);
    window.addEventListener('stockwell:changed', on);
    return () => window.removeEventListener('stockwell:changed', on);
  }, []);
  return v;
}

/** The list of a report screen (a table with no boxes to type in), made focusable. */
export function reportList(host: Element): HTMLElement | null {
  const t = host.querySelector<HTMLElement>('.report table.r');
  if (!t || t.offsetParent === null || t.querySelector('input, select, textarea')) return null;
  if (!t.hasAttribute('tabindex')) t.tabIndex = -1;
  return t;
}
