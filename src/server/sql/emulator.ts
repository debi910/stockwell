// A stand-in for a Durable Object's storage (ctx.storage.sql and transactionSync), built on better-sqlite3.
// It copies the rules of Cloudflare's SQLite that matter to Stockwell, as checked against the real runtime
// (workerd) in tests/cloudflare: values bind in order only (an object or true/false is bound as text),
// BEGIN/SAVEPOINT are refused, only some PRAGMAs are allowed, a multi-statement call may not take values,
// and errors arrive as plain Errors ending "SQLITE_X (extended: SQLITE_X_Y)".
// It exists so the whole test suite can run through the Cloudflare driver on a PC. Never used in production.
import type Database from 'better-sqlite3';
import type { DurableStorageLike, SqlCursorLike } from './durable';
import { parseSql, type ParsedSql } from './params';

const TX_MESSAGE = 'To execute a transaction, please use the state.storage.transaction() or state.storage.transactionSync() APIs instead of the SQL BEGIN TRANSACTION or SAVEPOINT statements.';
const PRAGMAS_ALLOWED = /^\s*PRAGMA\s+(table_info|table_xinfo|table_list|index_list|index_info|index_xinfo|foreign_key_list|quick_check|foreign_keys|defer_foreign_keys|optimize)\b/i;

function cloudflareError(e: unknown): unknown {
  const err = e as { code?: string; message?: string };
  if (typeof err?.code !== 'string' || !err.code.startsWith('SQLITE_')) return e;
  const primary = err.code.split('_').slice(0, 2).join('_');
  return new Error(err.code === primary ? `${err.message}: ${primary}` : `${err.message}: ${primary} (extended: ${err.code})`);
}

// As Cloudflare does: only numbers, strings, null and byte arrays keep their type; anything else becomes text.
const asCloudflareBinds = (v: unknown) => (v === undefined ? null : v === null || typeof v === 'number' || typeof v === 'string' || typeof v === 'bigint' || ArrayBuffer.isView(v) ? v : String(v));

function cursor(columnNames: string[], rows: unknown[][]): SqlCursorLike {
  return { columnNames, raw: () => rows[Symbol.iterator]() as IterableIterator<unknown[]> };
}

export function emulateDurableStorage(raw: Database.Database): DurableStorageLike {
  // Cloudflare binds ?1, ?2 … by position; better-sqlite3 does not, so each one becomes a named @pN here.
  const cache = new Map<string, { stmt: Database.Statement; parsed: ParsedSql }>();
  return {
    sql: {
      exec(query: string, ...bindings: unknown[]): SqlCursorLike {
        if (/^\s*(BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(query)) throw new Error(TX_MESSAGE);
        if (/^\s*PRAGMA\b/i.test(query) && !PRAGMAS_ALLOWED.test(query)) throw new Error('not authorized: SQLITE_AUTH');
        try {
          let hit = cache.get(query);
          if (!hit) {
            const parsed = parseSql(query, '@p', 'positional');
            let stmt: Database.Statement;
            try { stmt = raw.prepare(parsed.sql); } catch (e) {
              if (!/more than one statement/i.test((e as Error).message)) throw e;
              if (bindings.length) throw new Error('When executing multiple SQL statements in a single call, only the last statement can have parameters.');
              raw.exec(query);
              return cursor([], []);
            }
            hit = { stmt, parsed };
            cache.set(query, hit);
          }
          const { stmt, parsed } = hit;
          if (parsed.named) throw new Error('Named parameters (@name) are not bound by Cloudflare\'s driver here.');
          const values: Record<string, unknown> = {};
          parsed.slots.forEach((s, i) => { values[`p${i + 1}`] = asCloudflareBinds(bindings[(s as { index: number }).index]); });
          if (!stmt.reader) { stmt.run(values); return cursor([], []); }
          return cursor(stmt.columns().map((c) => c.name), stmt.raw(true).all(values) as unknown[][]);
        } catch (e) { throw cloudflareError(e); }
      },
    },
    transactionSync<T>(fn: () => T): T { return raw.transaction(fn)(); },
  };
}
