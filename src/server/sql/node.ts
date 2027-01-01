// The PC driver: better-sqlite3, exactly as Stockwell for Windows has always used it.
import Database from 'better-sqlite3';
import type { SqlDb, Statement } from './types';

/** Statements kept ready, by their SQL text. Far more than the core's own statements; a few built ones come and go. */
const CACHE_SIZE = 1000;

export class NodeSqlDb implements SqlDb {
  readonly driver = 'node' as const;
  // Each better-sqlite3 prepare() holds native memory that is not given back (it grew the server by about 1 MB a
  // bill), so each statement is prepared once and used again, as the Cloudflare stand-in (emulator.ts) does.
  private cache = new Map<string, Database.Statement>();
  constructor(readonly raw: Database.Database) {}
  prepare(sql: string): Statement {
    let stmt = this.cache.get(sql);
    if (!stmt) {
      stmt = this.raw.prepare(sql);
      if (this.cache.size >= CACHE_SIZE) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(sql, stmt);
    }
    return stmt as unknown as Statement;
  }
  exec(sql: string): void { this.raw.exec(sql); }
  transaction<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
    return this.raw.transaction(fn) as unknown as (...args: A) => R;
  }
  close(): void { this.cache.clear(); this.raw.close(); }
}
