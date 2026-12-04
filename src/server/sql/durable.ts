// The Cloudflare driver: a Durable Object's own SQLite (ctx.storage.sql), used synchronously.
// Nothing here imports Node; it runs inside Cloudflare Workers.
import { bindValues, parseSql, type ParsedSql } from './params';
import { SqliteError, type RunResult, type SqlDb, type Statement } from './types';

/** The parts of Cloudflare's SqlStorage cursor this driver uses. */
export interface SqlCursorLike {
  raw(): IterableIterator<unknown[]>;
  readonly columnNames: string[];
  /** Cloudflare counts these for billing; the PC emulator leaves them out. */
  readonly rowsRead?: number;
  readonly rowsWritten?: number;
}
/** The parts of a Durable Object's storage this driver uses (ctx.storage). */
export interface DurableStorageLike {
  sql: { exec(query: string, ...bindings: unknown[]): SqlCursorLike };
  transactionSync<T>(fn: () => T): T;
}

/** "UNIQUE constraint failed: a.name: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_UNIQUE)" → message and code. */
export function toSqliteError(e: unknown): unknown {
  if (!(e instanceof Error) || e instanceof SqliteError) return e;
  const m = /^([\s\S]*?):\s*(SQLITE_[A-Z_]+)(?:\s*\(extended:\s*(SQLITE_[A-Z_]+)\))?\s*$/.exec(e.message);
  if (!m) return e;
  // Cloudflare adds where a syntax error is ("… at offset 0"); better-sqlite3 does not.
  return new SqliteError(m[1].replace(/ at offset \d+$/, ''), m[3] ?? m[2]);
}

/** Rows as objects; when two columns share a name the last one wins, as in better-sqlite3. */
function rowsOf(cursor: SqlCursorLike): Record<string, unknown>[] {
  const cols = cursor.columnNames;
  const out: Record<string, unknown>[] = [];
  for (const r of cursor.raw()) {
    const row: Record<string, unknown> = {};
    for (let i = 0; i < cols.length; i++) row[cols[i]] = r[i];
    out.push(row);
  }
  return out;
}

class DurableStatement implements Statement {
  private parsed: ParsedSql;
  constructor(private db: DurableSqlDb, sql: string) { this.parsed = parseSql(sql); }
  private query(params: unknown[]) {
    const values = bindValues(this.parsed, params);
    return this.db.query(this.parsed.sql, values);
  }
  run(...params: unknown[]): RunResult {
    this.query(params);
    const r = this.db.query('SELECT changes() AS c, last_insert_rowid() AS r', [])[0];
    return { changes: Number(r.c), lastInsertRowid: r.r as number };
  }
  get(...params: unknown[]): unknown { return this.query(params)[0]; }
  all(...params: unknown[]): unknown[] { return this.query(params); }
}

export class DurableSqlDb implements SqlDb {
  readonly driver = 'durable' as const;
  /** Rows read and written so far, as Cloudflare counts them against the daily allowance. */
  readonly usage = { rowsRead: 0, rowsWritten: 0 };
  constructor(private storage: DurableStorageLike) {}
  private count(c: SqlCursorLike) {
    this.usage.rowsRead += c.rowsRead ?? 0;
    this.usage.rowsWritten += c.rowsWritten ?? 0;
  }
  /** Runs one statement with its values and returns every row (the cursor is read to the end, so the work is done). */
  query(sql: string, values: unknown[]): Record<string, unknown>[] {
    try {
      const c = this.storage.sql.exec(sql, ...values);
      const rows = rowsOf(c);
      this.count(c);
      return rows;
    } catch (e) { throw toSqliteError(e); }
  }
  prepare(sql: string): Statement { return new DurableStatement(this, sql); }
  exec(sql: string): void {
    try {
      const c = this.storage.sql.exec(sql);
      for (const _ of c.raw()) { /* read to the end */ }
      this.count(c);
    } catch (e) { throw toSqliteError(e); }
  }
  transaction<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
    return (...args: A) => this.storage.transactionSync(() => fn(...args));
  }
  close(): void { /* the Durable Object owns its database */ }
}
