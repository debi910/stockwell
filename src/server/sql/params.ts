// Parameters in better-sqlite3's style, for drivers that only take values in order.
// "SELECT … WHERE id=@id AND date<=?" becomes "SELECT … WHERE id=?1 AND date<=?2", and the values
// are checked the way better-sqlite3 checks them, so a mistake gives the same error on every driver.

export type Slot = { kind: 'anon'; index: number } | { kind: 'num'; index: number } | { kind: 'named'; name: string };

export interface ParsedSql {
  /** The SQL with every parameter written as ?N. */
  sql: string;
  /** What fills ?1, ?2, … in order. */
  slots: Slot[];
  /** How many values are expected in order (anonymous ? and ?N). */
  positional: number;
  named: boolean;
}

const NAME = /[A-Za-z0-9_]/;

/** Finds the parameters in a statement, skipping quoted text, quoted names and comments.
 *  Each is written back as prefix + its slot number: ?1, ?2 … by default.
 *  ?N means "the value named N" in better-sqlite3 (the default here) and "the Nth value" in Cloudflare
 *  (numbered: 'positional', used only by the PC emulator of Cloudflare's storage). */
export function parseSql(sql: string, prefix = '?', numbered: 'named' | 'positional' = 'named'): ParsedSql {
  const slots: Slot[] = [];
  const byKey = new Map<string, number>();
  let anon = 0;
  let maxNum = 0;
  let out = '';
  let i = 0;
  const slotFor = (key: string, slot: Slot) => {
    let n = byKey.get(key);
    if (n === undefined) { slots.push(slot); n = slots.length; byKey.set(key, n); }
    return n;
  };
  while (i < sql.length) {
    const c = sql[i];
    // Quoted text ('…'), quoted names ("…", `…`, […]): copied as they are.
    if (c === "'" || c === '"' || c === '`' || c === '[') {
      const close = c === '[' ? ']' : c;
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === close) {
          if (close !== ']' && sql[j + 1] === close) { j += 2; continue; } // '' inside '…'
          break;
        }
        j++;
      }
      out += sql.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (c === '-' && sql[i + 1] === '-') {
      const j = sql.indexOf('\n', i);
      const end = j < 0 ? sql.length : j;
      out += sql.slice(i, end);
      i = end;
      continue;
    }
    if (c === '/' && sql[i + 1] === '*') {
      const j = sql.indexOf('*/', i + 2);
      const end = j < 0 ? sql.length : j + 2;
      out += sql.slice(i, end);
      i = end;
      continue;
    }
    if (c === '?') {
      let j = i + 1;
      while (j < sql.length && /[0-9]/.test(sql[j])) j++;
      if (j > i + 1) {
        const n = Number(sql.slice(i + 1, j));
        if (numbered === 'positional') {
          maxNum = Math.max(maxNum, n);
          out += `${prefix}${slotFor(`#${n}`, { kind: 'num', index: n - 1 })}`;
        } else {
          // better-sqlite3 treats ?N as a parameter named "N" (bound from { N: value }), so we do too.
          out += `${prefix}${slotFor(`@${n}`, { kind: 'named', name: String(n) })}`;
        }
      } else {
        const index = anon++;
        out += `${prefix}${slotFor(`?${index}`, { kind: 'anon', index })}`;
      }
      i = j;
      continue;
    }
    if ((c === '@' || c === ':' || c === '$') && NAME.test(sql[i + 1] ?? '')) {
      let j = i + 1;
      while (j < sql.length && NAME.test(sql[j])) j++;
      const name = sql.slice(i + 1, j);
      out += `${prefix}${slotFor(`@${name}`, { kind: 'named', name })}`;
      i = j;
      continue;
    }
    out += c;
    i++;
  }
  return { sql: out, slots, positional: Math.max(anon, maxNum), named: slots.some((s) => s.kind === 'named') };
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (v === null || typeof v !== 'object' || Array.isArray(v) || ArrayBuffer.isView(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

function checkValue(v: unknown): unknown {
  if (v === undefined || v === null) return null;
  if (typeof v === 'number' || typeof v === 'string' || typeof v === 'bigint') return v;
  if (ArrayBuffer.isView(v)) return v;
  throw new TypeError('SQLite3 can only bind numbers, strings, bigints, buffers, and null');
}

/** Turns better-sqlite3-style arguments into the values for ?1, ?2, … of a parsed statement. */
export function bindValues(parsed: ParsedSql, args: unknown[]): unknown[] {
  const ordered: unknown[] = [];
  let named: Record<string, unknown> | null = null;
  for (const a of args) {
    if (Array.isArray(a)) ordered.push(...a);
    else if (isPlainObject(a)) {
      if (named) throw new TypeError('You cannot specify named parameters in two different objects');
      named = a;
    } else ordered.push(a);
  }
  if (ordered.length < parsed.positional) throw new RangeError('Too few parameter values were provided');
  if (ordered.length > parsed.positional) throw new RangeError('Too many parameter values were provided');
  if (named && !parsed.named) throw new TypeError('This statement has no named parameters');
  return parsed.slots.map((s) => {
    if (s.kind !== 'named') return checkValue(ordered[s.index]);
    if (!named) throw new TypeError('Missing named parameters');
    if (!(s.name in named)) throw new RangeError(`Missing named parameter "${s.name}"`);
    return checkValue(named[s.name]);
  });
}
