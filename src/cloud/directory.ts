// Stockwell Cloud's directory: which companies exist (and, later, which customer each belongs to, with its plan
// and limits). One object for the whole service. Only the Worker and the company objects talk to it.
import { DurableObject } from 'cloudflare:workers';
import type { CloudEnv } from './env';

export interface DirectoryCompany { id: string; name: string; customer: string; created_at: string }

const FIRST_ID = 100000;

export class Directory extends DurableObject<CloudEnv> {
  constructor(ctx: DurableObjectState, env: CloudEnv) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS customers (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, plan TEXT NOT NULL DEFAULT 'unlimited', created_at TEXT NOT NULL)`);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS companies (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, customer TEXT NOT NULL REFERENCES customers(id),
        created_at TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('creating','ready')))`);
  }

  list(): DirectoryCompany[] {
    return this.ctx.storage.sql.exec(`SELECT id, name, customer, created_at FROM companies WHERE state='ready' ORDER BY id`).toArray() as unknown as DirectoryCompany[];
  }

  has(id: string): boolean {
    return this.ctx.storage.sql.exec(`SELECT 1 FROM companies WHERE id=? AND state='ready'`, id).toArray().length > 0;
  }

  /** Holds the next company number while the company is being made, so two at once never get the same one. */
  reserve(name: string, customer = 'main'): string {
    const sql = this.ctx.storage.sql;
    if (!sql.exec(`SELECT 1 FROM customers WHERE id=?`, customer).toArray().length) {
      sql.exec(`INSERT INTO customers (id, name, created_at) VALUES (?, ?, ?)`, customer, customer === 'main' ? 'Own firm' : customer, new Date().toISOString());
    }
    const clean = name.trim().toLowerCase();
    if (clean && sql.exec(`SELECT 1 FROM companies WHERE lower(name)=? AND customer=?`, clean, customer).toArray().length) {
      throw new Error(`There is already a company called "${name.trim()}".`);
    }
    const row = sql.exec(`SELECT MAX(CAST(id AS INTEGER)) AS m FROM companies`).one() as { m: number | null };
    const id = String(row.m ? row.m + 1 : FIRST_ID);
    if (Number(id) > 999999) throw new Error('No more company numbers are free.');
    sql.exec(`INSERT INTO companies (id, name, customer, created_at, state) VALUES (?, ?, ?, ?, 'creating')`, id, name.trim(), customer, new Date().toISOString());
    return id;
  }

  ready(id: string, name: string) {
    this.ctx.storage.sql.exec(`UPDATE companies SET state='ready', name=? WHERE id=?`, name, id);
  }

  /** A company that could not be made is let go, so its number is used again. */
  release(id: string) {
    this.ctx.storage.sql.exec(`DELETE FROM companies WHERE id=? AND state='creating'`, id);
  }

  rename(id: string, name: string) {
    this.ctx.storage.sql.exec(`UPDATE companies SET name=? WHERE id=?`, name, id);
  }
}
