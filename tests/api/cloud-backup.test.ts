// The cloud's backup places (GitHub release files, Google Drive), run against stand-ins of their APIs, and the
// rule for which old copies are kept. The whole nightly run inside Cloudflare is in tests/e2e/cloud-api.test.ts.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startFakeServices, type FakeServices } from '../fakes/backupServices';
import { backupPlaces, drivePlace, fileName, githubPlace, sendEverywhere, toDelete, type StoredFile } from '../../src/cloud/backup';
import type { BackupSettings as CloudEnv } from '../../src/cloud/backup';

const files = (names: string[]): StoredFile[] => names.map((name, i) => ({ id: String(i), name }));

describe('which old backups are kept', () => {
  it('keeps 30 days and every 1st of the month, and touches nothing else', () => {
    const names = [
      fileName('100000', '2026-12-04'), fileName('100000', '2026-11-04'), fileName('100000', '2026-11-03'),
      fileName('100000', '2026-11-01'), fileName('100000', '2026-10-15'), fileName('100000', '2025-04-01'),
      fileName('100001', '2026-10-15'), 'stockwell-100000-notes.txt', 'holiday photo.jpg',
    ];
    expect(toDelete(files(names), '100000', '2026-12-04').map((f) => f.name)).toEqual([fileName('100000', '2026-11-03'), fileName('100000', '2026-10-15')]);
    // Across a year end and a leap day.
    expect(toDelete(files([fileName('100000', '2027-12-31'), fileName('100000', '2028-01-30')]), '100000', '2028-02-29').map((f) => f.name)).toEqual([fileName('100000', '2027-12-31')]);
  });
});

describe('backup places', () => {
  let fake: FakeServices;
  let env: CloudEnv;
  const bytes = (n: number, seed = 7) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 255);
  beforeEach(async () => { fake = await startFakeServices(); env = { ...fake.vars } as unknown as CloudEnv; });
  afterEach(async () => { await fake.close(); });

  it('is off until set up, and says what is wrong with a bad setting', () => {
    expect(backupPlaces({} as CloudEnv)).toEqual({ places: [], problems: [] });
    expect(backupPlaces({ ...env, GITHUB_BACKUP_REPO: 'not a repo' } as CloudEnv).problems[0]).toMatch(/owner\/name/);
    expect(backupPlaces(env).places.map((p) => p.label)).toEqual(['Google Drive', 'GitHub']);
  });

  it('sends a copy to both, checks each one fetched back, and keeps the right old ones', async () => {
    const { places } = backupPlaces(env);
    // Forty nights of backups.
    const start = Date.parse('2026-10-26T00:00:00Z');
    let last: Awaited<ReturnType<typeof sendEverywhere>> = [];
    for (let d = 0; d < 40; d++) {
      const day = new Date(start + d * 86_400_000).toISOString().slice(0, 10);
      last = await sendEverywhere(places, '100000', day, bytes(5000 + d, d));
      expect(last.every((r) => r.ok)).toBe(true);
    }
    // Today is 2026-12-04: 31 days kept (Nov 4 to Dec 4) plus Nov 1 (a 1st), nothing from October except none were 1st.
    const kept = (names: string[]) => names.sort();
    const ghNames = kept([...fake.github.assets.values()].map((a) => a.name));
    const driveNames = kept([...fake.drive.files.values()].filter((f) => !f.folder).map((f) => f.name));
    expect(ghNames).toEqual(driveNames);
    expect(ghNames).toContain(fileName('100000', '2026-11-01'));
    expect(ghNames).toContain(fileName('100000', '2026-11-04'));
    expect(ghNames).not.toContain(fileName('100000', '2026-11-03'));
    expect(ghNames).toHaveLength(32);
    // Exactly the bytes sent are kept.
    const todays = [...fake.github.assets.values()].find((a) => a.name === fileName('100000', '2026-12-04'))!;
    expect(Buffer.from(todays.bytes).equals(Buffer.from(bytes(5039, 39)))).toBe(true);
    // One draft release and one Drive folder, made once.
    expect(fake.github.releases).toEqual([expect.objectContaining({ name: 'Stockwell backups', draft: true })]);
    expect([...fake.drive.files.values()].filter((f) => f.folder).map((f) => f.name)).toEqual(['Stockwell backups']);
    // A second backup the same day replaces the first.
    await sendEverywhere(backupPlaces(env).places, '100000', '2026-12-04', bytes(100));
    expect([...fake.github.assets.values()].filter((a) => a.name === fileName('100000', '2026-12-04'))).toHaveLength(1);
    expect([...fake.drive.files.values()].filter((a) => a.name === fileName('100000', '2026-12-04'))).toHaveLength(1);
  });

  it('carries on with one place when the other fails, and says why', async () => {
    fake.fail('drive-token', 400);
    let r = await sendEverywhere(backupPlaces(env).places, '100000', '2026-12-04', bytes(1000));
    expect(r[0]).toMatchObject({ place: 'Google Drive', ok: false });
    expect(r[0].error).toMatch(/Google Drive: sign in failed\. .*Connect Google Drive again/);
    expect(r[1]).toMatchObject({ place: 'GitHub', ok: true });

    fake.fail('github-upload', 503);
    r = await sendEverywhere(backupPlaces(env).places, '100000', '2026-12-05', bytes(1000));
    expect(r.map((x) => x.ok)).toEqual([true, false]);
    expect(r[1].error).toMatch(/GitHub: upload the backup failed \(503\)/);

    // A copy that comes back changed is not counted as a backup.
    fake.fail('github-corrupt');
    fake.fail('drive-corrupt');
    r = await sendEverywhere(backupPlaces(env).places, '100000', '2026-12-06', bytes(1000));
    expect(r.map((x) => x.ok)).toEqual([false, false]);
    for (const x of r) expect(x.error).toMatch(/fetched back is not the same/);

    // A taken-back token says so.
    r = await sendEverywhere([githubPlace({ ...env, GITHUB_BACKUP_TOKEN: 'ghp_revoked' } as CloudEnv)!], '100000', '2026-12-07', bytes(10));
    expect(r[0].error).toMatch(/\(401\)\. Its access may have expired/);
    // Nothing listening at all.
    r = await sendEverywhere([drivePlace({ ...env, GOOGLE_TOKEN_URL: 'http://127.0.0.1:9/token' } as CloudEnv)!], '100000', '2026-12-07', bytes(10));
    expect(r[0].error).toMatch(/could not reach it/);
  });
});
