// Guards the two-driver run: `npm test` must use the PC driver and `npm run test:durable` the Cloudflare one.
import { expect, it } from 'vitest';
import { openDb } from '../../src/server/db';

it('opens books with the driver this run asked for', () => {
  const db = openDb(':memory:');
  expect(db.driver).toBe(process.env.STOCKWELL_SQL_DRIVER === 'durable-emulator' ? 'durable' : 'node');
  console.log(`database driver for this run: ${db.driver}`);
  db.close();
});
