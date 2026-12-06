/**
 * What agents pair and curate photos with (#7): the `stem` and `severalVersions` filters,
 * and bulk changes counting only the versions they change. Needs a database
 * (`TEST_DATABASE_URL`, see `shares/scope.test.ts`); its rows are its own user's, deleted at the end.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, test } from 'node:test';

const { TEST_DATABASE_URL } = process.env;
// Read by `config.databaseUrl` on first use (the imports below come after).
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

test(
  'file name stems, photos with several versions, and bulk changes counted',
  { skip: !TEST_DATABASE_URL && 'no TEST_DATABASE_URL' },
  async (t) => {
    const { buildApp } = await import('../app.ts');
    const { db, sql } = await import('../db.ts');
    const { migrate } = await import('../migrate.ts');
    await migrate(db);
    const { createSession, SESSION_COOKIE } = await import('../auth/sessions.ts');

    const { app } = await buildApp();
    const mark = randomBytes(4).toString('hex');
    const [row] = await db.query(sql`
    INSERT INTO users (email, display_name, password_hash)
    VALUES (${`bulk-${mark}@bulk.test`}, 'bulk', 'x') RETURNING id`);
    const userId = row!.id as string;
    const cookie = `${SESSION_COOKIE}=${(await createSession(userId)).token}`;
    after(async () => {
      await db.query(sql`DELETE FROM users WHERE id = ${userId}`);
      await app.close();
    });

    /** A photo named `name`, with a version per entry of `versions` (trashed or not). */
    const photo = async (name: string, versions: boolean[] = [false], rating = 0) => {
      const sha = randomBytes(32).toString('hex');
      const [p] = await db.query(sql`
      INSERT INTO photos (owner_id, original_filename, storage_key, file_size, sha256)
      VALUES (${userId}, ${name}, ${`bulk-test/${sha}`}, 4, ${sha}) RETURNING id`);
      const ids: string[] = [];
      for (const [position, trashed] of versions.entries()) {
        const [v] = await db.query(sql`
        INSERT INTO versions (photo_id, position, rating, trashed_at)
        VALUES (${p!.id}, ${position}, ${rating}, ${trashed ? new Date() : null}) RETURNING id`);
        ids.push(v!.id as string);
      }
      return ids;
    };
    const [raw] = await photo('SWE00788.ARW');
    const [jpeg] = await photo('20230724_SWE00788.JPG', [false], 3);
    const [other] = await photo('swe00788.jpg', [false], 3);
    const [first, second] = await photo('DSC01.ARW', [false, false]);
    const [kept] = await photo('DSC02.ARW', [false, true]);

    const list = async (query: string) => {
      const res = await app.inject({ method: 'GET', url: `/api/versions?${query}`, headers: { cookie } });
      assert.equal(res.statusCode, 200, res.body);
      return (res.json() as { versions: { id: string }[] }).versions.map((v) => v.id).sort();
    };

    await t.test('stems: the name without its extension, any of them, case ignored', async () => {
      assert.deepEqual(await list('stem=SWE00788'), [raw, other].sort());
      assert.deepEqual(await list('stem=20230724_swe00788&stem=DSC02'), [jpeg, kept].sort());
      assert.deepEqual(await list('stem=SWE'), []);
    });

    await t.test('several versions: those in the trash left out', async () => {
      assert.deepEqual(await list('severalVersions=true'), [first, second].sort());
    });

    await t.test('a bulk change counts the versions it changes', async () => {
      const bulk = async (payload: object) => {
        const res = await app.inject({ method: 'POST', url: '/api/versions/bulk', headers: { cookie }, payload });
        assert.equal(res.statusCode, 200, res.body);
        return res.json() as { versions: { id: string }[]; count: number; unchanged: number };
      };
      const all = [raw!, jpeg!, other!];
      const rated = await bulk({ ids: all, patch: { rating: 3 } });
      assert.deepEqual([rated.count, rated.unchanged], [1, 2]);
      assert.deepEqual(
        rated.versions.map((v) => v.id),
        [raw],
      );
      const tagged = await bulk({ ids: [raw!], patch: { addTags: ['workflows|has-raw'] } });
      assert.deepEqual([tagged.count, tagged.unchanged], [1, 0]);
      const again = await bulk({ ids: all, patch: { addTags: ['workflows|has-raw'], rating: 3 } });
      assert.deepEqual([again.count, again.unchanged], [2, 1]);
      const filtered = await bulk({
        filter: 'stem=SWE00788&stem=20230724_SWE00788',
        except: [],
        patch: { removeTags: ['workflows|has-raw'] },
      });
      assert.deepEqual([filtered.count, filtered.unchanged], [3, 0]);
    });

    await t.test('metadata corrections change each photo once, even under a filter on what they set', async () => {
      await db.query(sql`UPDATE photos SET lens = '----' WHERE owner_id = ${userId} AND original_filename LIKE 'DSC%'`);
      const res = await app.inject({
        method: 'POST',
        url: '/api/versions/bulk',
        headers: { cookie },
        payload: { filter: 'lens=----', except: [], patch: { lens: 'TTArtisan 50mm F0.95', focalLength: 50 } },
      });
      assert.equal(res.statusCode, 200, res.body);
      // DSC01's two versions and DSC02's one in the library; its trashed one isn't counted.
      assert.deepEqual([res.json().count, res.json().unchanged], [3, 0]);
      const lenses = await db.query(sql`
        SELECT original_filename AS name, lens, focal_length FROM photos
        WHERE owner_id = ${userId} AND original_filename LIKE 'DSC%' ORDER BY 1`);
      assert.deepEqual(
        lenses.map((r) => [r.name, r.lens, Number(r.focal_length)]),
        [
          ['DSC01.ARW', 'TTArtisan 50mm F0.95', 50],
          ['DSC02.ARW', 'TTArtisan 50mm F0.95', 50],
        ],
      );
      assert.deepEqual(await list('lens=----'), []);
      const again = await app.inject({
        method: 'POST',
        url: '/api/versions/bulk',
        headers: { cookie },
        payload: { ids: [first!, second!], patch: { lens: 'TTArtisan 50mm F0.95', rating: 2 } },
      });
      assert.deepEqual([again.json().count, again.json().unchanged], [2, 0]);
      const same = await app.inject({
        method: 'POST',
        url: '/api/versions/bulk',
        headers: { cookie },
        payload: { ids: [first!, second!], patch: { lens: 'TTArtisan 50mm F0.95' } },
      });
      assert.deepEqual([same.json().count, same.json().unchanged], [0, 2]);
    });
  },
);
