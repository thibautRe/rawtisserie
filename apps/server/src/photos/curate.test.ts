/**
 * A change per version in one step (`POST /api/versions/batch`, roadmap 8.20). Needs a
 * database (`TEST_DATABASE_URL`, see `shares/scope.test.ts`); its rows are its own
 * user's, deleted at the end.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, test } from 'node:test';

const { TEST_DATABASE_URL } = process.env;
// Read by `config` on first use (the imports below come after).
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

test(
  'a change per version, by id or file name, all or nothing, with a dry run',
  { skip: !TEST_DATABASE_URL && 'no TEST_DATABASE_URL' },
  async (t) => {
    process.env.LOG_LEVEL ??= 'error';
    const { buildApp } = await import('../app.ts');
    const { db, sql } = await import('../db.ts');
    const { migrate } = await import('../migrate.ts');
    await migrate(db);
    const { createSession, SESSION_COOKIE } = await import('../auth/sessions.ts');

    const { app } = await buildApp();
    const mark = randomBytes(4).toString('hex');
    const [row] = await db.query(sql`
      INSERT INTO users (email, display_name, password_hash)
      VALUES (${`curate-${mark}@curate.test`}, 'curate', 'x') RETURNING id`);
    const userId = row!.id as string;
    const cookie = `${SESSION_COOKIE}=${(await createSession(userId)).token}`;
    after(async () => {
      await db.query(sql`DELETE FROM users WHERE id = ${userId}`);
      await app.close();
    });

    const photo = async (name: string, at: string, v: { rating?: number; tags?: string[]; trashed?: boolean } = {}) => {
      const sha = randomBytes(32).toString('hex');
      const [p] = await db.query(sql`
        INSERT INTO photos (owner_id, original_filename, storage_key, file_size, sha256, captured_at)
        VALUES (${userId}, ${name}, ${`curate-test/${sha}`}, 4, ${sha}, ${new Date(at)}) RETURNING id`);
      const [version] = await db.query(sql`
        INSERT INTO versions (photo_id, rating, tags, render_status, trashed_at)
        VALUES (${p!.id}, ${v.rating ?? 0}, ${v.tags ?? []}, 'ready', ${v.trashed ? new Date() : null}) RETURNING id`);
      return version!.id as string;
    };
    const a = await photo('SWE00788.ARW', '2023-07-24T10:00:00Z', { rating: 2, tags: ['Cats'] });
    const aJpeg = await photo('20230724_SWE00788.JPG', '2023-07-24T10:00:00Z');
    // The counter repeated: the same name, another year.
    const old = await photo('DSC02157.ARW', '2022-05-01T08:00:00Z');
    const recent = await photo('DSC02157.ARW', '2025-03-02T09:30:00Z', { tags: ['Dogs'] });
    const trashed = await photo('GONE0001.ARW', '2024-01-01T00:00:00Z', { trashed: true });

    const post = async (payload: object) => {
      const res = await app.inject({ method: 'POST', url: '/api/versions/batch', headers: { cookie }, payload });
      assert.equal(res.statusCode, 200, res.body);
      return res.json();
    };
    const version = async (id: string) =>
      (await db.query(sql`SELECT rating, flag, color_label, tags FROM versions WHERE id = ${id}`))[0]!;

    const entries = [
      { target: { file: 'swe00788.arw' }, rating: 3, addTags: ['Places|Sweden'], removeTags: ['Cats'] },
      { target: { file: 'DSC02157', captured: '2025-03-02' }, flag: 'picked', addTags: ['Dogs'] },
      { target: { file: 'DSC02157.ARW', captured: '2022-05-01T08:00:00Z' }, colorLabel: 'red' },
      { target: { id: aJpeg }, rating: 0 },
    ];

    await t.test('a dry run answers what would change, and keeps nothing', async () => {
      const result = await post({ entries, dryRun: true });
      assert.equal(result.applied, false);
      assert.equal(result.changed, 3);
      // The JPEG is already unrated.
      assert.equal(result.unchanged, 1);
      assert.deepEqual(result.entries, [
        {
          index: 0,
          id: a,
          filename: 'SWE00788.ARW',
          changes: { rating: [2, 3], addedTags: ['Places|Sweden'], removedTags: ['Cats'] },
        },
        // Dogs it had already.
        { index: 1, id: recent, filename: 'DSC02157.ARW', changes: { flag: [null, 'picked'] } },
        { index: 2, id: old, filename: 'DSC02157.ARW', changes: { colorLabel: [null, 'red'] } },
      ]);
      assert.equal((await version(a)).rating, 2);
    });

    await t.test('a name meaning several versions, or none, stops the batch', async () => {
      const result = await post({
        entries: [
          { target: { id: a }, rating: 5 },
          { target: { file: 'DSC02157' }, rating: 1 },
          { target: { file: 'SWE00788' }, rating: 1 },
          { target: { id: trashed }, rating: 1 },
          { target: { file: 'NOPE.ARW' }, rating: 1 },
        ],
      });
      assert.equal(result.applied, false);
      assert.deepEqual(
        result.entries.map((e: { index: number; candidates?: { id: string }[] }) => [
          e.index,
          e.candidates?.map((c) => c.id),
        ]),
        [
          [0, undefined],
          [1, [old, recent]],
          // The JPEG's name has a date in front: a file name is matched whole.
          [2, undefined],
          [3, undefined],
          [4, undefined],
        ],
      );
      assert.match(result.entries[1].problem, /2 versions are named DSC02157/);
      assert.equal(result.entries[2].id, a);
      assert.ok(result.entries[3].problem);
      assert.ok(result.entries[4].problem);
      // Nothing kept, the entry that could be done neither.
      assert.equal((await version(a)).rating, 2);
    });

    await t.test('applied in order, a version changed twice keeps the last', async () => {
      const result = await post({ entries: [...entries, { target: { id: a }, rating: 4 }] });
      assert.equal(result.applied, true);
      assert.deepEqual(await version(a), { rating: 4, flag: null, color_label: null, tags: ['Places|Sweden'] });
      assert.deepEqual(await version(recent), { rating: 0, flag: 'picked', color_label: null, tags: ['Dogs'] });
      assert.equal((await version(old)).color_label, 'red');
      assert.equal(result.entries.at(-1).changes.rating[0], 3);
    });
  },
);
