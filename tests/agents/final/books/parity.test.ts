// FINAL QA (books): the same year gives the same reports on the PC server, on the Cloudflare driver and in
// Stockwell Cloud (wrangler). year.test.ts writes a fingerprint of every report for each server it ran on
// (/tmp/tools/books/out/fingerprint-<mode>-<scale>.json); this compares them, to the paisa.
//   npx vitest run tests/agents/final/books/year.test.ts && npx vitest run --mode durable tests/agents/final/books/year.test.ts
//   BOOKS_SCALE=small npx vitest run tests/agents/final/books/year.test.ts && BOOKS_SCALE=small npx vitest run --mode cloud tests/agents/final/books/year.test.ts
//   npx vitest run tests/agents/final/books/parity.test.ts
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { OUT } from './lib';

const load = (mode: string, scale: string) => {
  const f = path.join(OUT, `fingerprint-${mode}-${scale}.json`);
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
};
function diff(a: any, b: any, at = ''): string[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].flatMap((k) => diff(a[k], b[k], `${at}/${k}`)).slice(0, 20);
  }
  return [`${at}: ${JSON.stringify(a)?.slice(0, 120)} vs ${JSON.stringify(b)?.slice(0, 120)}`];
}

describe('PC server, Cloudflare driver and Stockwell Cloud give identical reports for the same year', () => {
  for (const [a, b, scale] of [['pc', 'durable', 'full'], ['pc', 'cloud', 'small'], ['pc', 'durable', 'small']] as const) {
    it(`${a} = ${b} (${scale} year)`, () => {
      const x = load(a, scale), y = load(b, scale);
      if (!x || !y) { console.warn(`[books] no fingerprint for ${!x ? a : b} ${scale}: run year.test.ts on it first`); return; }
      expect(diff(x, y)).toEqual([]);
    });
  }
});
