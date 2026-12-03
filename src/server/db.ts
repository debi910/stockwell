// Opening a company's books file on a PC (Stockwell for Windows and the tests).
import Database from 'better-sqlite3';
import { NodeSqlDb } from './sql/node';
import { DurableSqlDb } from './sql/durable';
import { emulateDurableStorage } from './sql/emulator';
import { setupBooks, type DB } from './schema';

export type { DB } from './schema';

/** The better-sqlite3 database under a books file opened on a PC, for backups and closing. */
export function rawDatabase(db: DB): Database.Database {
  const raw = (db as { raw?: Database.Database }).raw;
  if (!raw) throw new Error('These books are not a file on this PC.');
  return raw;
}

/** Which driver the core uses on a PC. STOCKWELL_SQL_DRIVER=durable-emulator runs it through the Cloudflare
 *  driver over a stand-in for Cloudflare's storage, so the whole test suite checks that driver too. */
function wrap(raw: Database.Database): DB {
  if (process.env.STOCKWELL_SQL_DRIVER === 'durable-emulator') {
    const db = new DurableSqlDb(emulateDurableStorage(raw));
    return Object.assign(db, { raw, close: () => raw.close() });
  }
  return new NodeSqlDb(raw);
}

export function openDb(path: string): DB {
  const raw = new Database(path);
  raw.pragma('journal_mode = WAL');
  raw.pragma('foreign_keys = ON');
  raw.pragma('busy_timeout = 5000');
  // Refuse to open a damaged file rather than build new entries on top of it.
  const check = raw.pragma('quick_check', { simple: true });
  if (check !== 'ok') {
    raw.close();
    throw new Error(`The books file looks damaged (${check}). Restore the latest backup before using Stockwell.`);
  }
  const db = wrap(raw);
  setupBooks(db);
  return db;
}
