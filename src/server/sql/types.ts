// The one way the accounting core talks to its database. Two drivers implement it:
//   node.ts     better-sqlite3 on a PC (Stockwell for Windows, the tests)
//   durable.ts  a Cloudflare Durable Object's own SQLite (Stockwell Cloud)
// Both are SQLite and both answer synchronously, so the core's statements are the same everywhere.
// The interface is the part of better-sqlite3 the core uses, with the same rules, so code written
// against one driver behaves the same on the other.

export interface RunResult {
  /** Rows changed by the statement (SQLite's changes()). */
  changes: number;
  /** The rowid of the last row inserted on this database (SQLite's last_insert_rowid()). */
  lastInsertRowid: number | bigint;
}

/** A prepared statement. Parameters follow better-sqlite3: values in order for `?`, or one object for `@name`. */
export interface Statement {
  run(...params: unknown[]): RunResult;
  /** The first row, or undefined when there is none. */
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

export interface SqlDb {
  /** Which driver is underneath, for the few places that must know (backups on a PC). */
  readonly driver: 'node' | 'durable';
  prepare(sql: string): Statement;
  /** Runs one or more statements that take no parameters (schema, migrations). */
  exec(sql: string): void;
  /** Wraps fn in a transaction: all of it is saved, or none of it. Transactions may nest; an inner one
   *  that throws is rolled back on its own, and the outer one carries on if the error is caught. */
  transaction<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R;
  close(): void;
}

/** An error from SQLite, shaped like better-sqlite3's: `code` is the extended result code,
 *  e.g. SQLITE_CONSTRAINT_UNIQUE, whichever driver raised it. */
export class SqliteError extends Error {
  constructor(message: string, public code: string) {
    super(message);
    this.name = 'SqliteError';
  }
}
