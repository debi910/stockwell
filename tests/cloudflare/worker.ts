// A test Worker: one Durable Object per company, its books in the object's own SQLite, reached only
// through DurableSqlDb (the driver Stockwell Cloud will use). Bundled by parity.test.ts and run in workerd.
import { DurableSqlDb, type DurableStorageLike } from '../../src/server/sql/durable';
import { driverChecks, runScenario, runTallyImport } from './scenario';

interface Ctx { storage: DurableStorageLike }

export class CompanyBooks {
  constructor(private ctx: Ctx) {}
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const db = new DurableSqlDb(this.ctx.storage);
    try {
      let out: unknown;
      if (url.pathname === '/driver') out = driverChecks(db);
      else if (url.pathname === '/scenario') out = runScenario(db);
      else if (url.pathname === '/tally') {
        const body = (await req.json()) as { masters: string; dayBook: string };
        out = runTallyImport(db, body.masters, body.dayBook);
      } else return new Response('not found', { status: 404 });
      return Response.json(out);
    } catch (e) {
      const err = e as Error;
      return Response.json({ crashed: `${err.name}: ${err.message}`, stack: err.stack }, { status: 500 });
    }
  }
}

interface Env { BOOKS: { idFromName(n: string): unknown; get(id: unknown): { fetch(r: Request): Promise<Response> } } }

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const company = new URL(req.url).searchParams.get('company') ?? 'default';
    return env.BOOKS.get(env.BOOKS.idFromName(company)).fetch(req);
  },
};
