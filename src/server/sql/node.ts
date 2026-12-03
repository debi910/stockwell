// The PC driver: better-sqlite3, exactly as Stockwell for Windows has always used it.
import Database from 'better-sqlite3';
import type { SqlDb, Statement } from './types';

export class NodeSqlDb implements SqlDb {
  readonly driver = 'node' as const;
  constructor(readonly raw: Database.Database) {}
  prepare(sql: string): Statement { return this.raw.prepare(sql) as unknown as Statement; }
  exec(sql: string): void { this.raw.exec(sql); }
  transaction<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
    return this.raw.transaction(fn) as unknown as (...args: A) => R;
  }
  close(): void { this.raw.close(); }
}
