/**
 * Merging JPEGs into their RAW files (roadmap 8.20) and uploads through an address
 * (roadmap 8.21). Needs a database (`TEST_DATABASE_URL`, see `shares/scope.test.ts`); its
 * rows are its own user's, deleted at the end, and its files in a folder of its own.
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { bareStem } from './merge.ts';

const { TEST_DATABASE_URL } = process.env;
// Read by `config` on first use (the imports below come after).
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

test('a stem leaves out the extension and a date in front', () => {
  assert.equal(bareStem('20240709_SWE02605.JPG'), 'swe02605');
  assert.equal(bareStem('2024-07-09 SWE02605.jpg'), 'swe02605');
  assert.equal(bareStem('SWE02605.ARW'), 'swe02605');
  assert.equal(bareStem('IMG_1234.CR3'), 'img_1234');
});

test(
  'merging JPEGs into RAW files, and uploads by address',
  { skip: !TEST_DATABASE_URL && 'no TEST_DATABASE_URL' },
  async (t) => {
    const storage = await mkdtemp(path.join(tmpdir(), 'merge-test-'));
    process.env.STORAGE_DIR = storage;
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
    VALUES (${`merge-${mark}@merge.test`}, 'merge', 'x') RETURNING id`);
    const userId = row!.id as string;
    const cookie = `${SESSION_COOKIE}=${(await createSession(userId)).token}`;
    after(async () => {
      await db.query(sql`DELETE FROM users WHERE id = ${userId}`);
      await app.close();
      await rm(storage, { recursive: true, force: true });
    });
    const [collection] = await db.query(sql`
    INSERT INTO collections (owner_id, name) VALUES (${userId}, 'Sweden') RETURNING id`);

    const T = Date.parse('2024-07-09T10:00:00Z');
    /** A photo's first version. */
    const photo = async (
      name: string,
      at: number | null,
      v: { rating?: number; tags?: string[]; label?: string; model?: string; collection?: string } = {},
    ) => {
      const sha = randomBytes(32).toString('hex');
      const [p] = await db.query(sql`
      INSERT INTO photos (owner_id, original_filename, storage_key, file_size, sha256, captured_at, camera_make,
        camera_model, collection_id)
      VALUES (${userId}, ${name}, ${`merge-test/${sha}`}, 4, ${sha}, ${at === null ? null : new Date(at)}, 'Sony',
        ${v.model ?? 'ILCE-7M4'}, ${v.collection ?? null}) RETURNING id`);
      const [version] = await db.query(sql`
      INSERT INTO versions (photo_id, rating, tags, color_label, render_status)
      VALUES (${p!.id}, ${v.rating ?? 0}, ${v.tags ?? []}, ${v.label ?? null}, 'ready') RETURNING id`);
      return version!.id as string;
    };
    const jpeg = await photo('20240709_SWE02605.JPG', T, {
      rating: 4,
      tags: ['Places|Sweden', 'workflows|need-raw'],
      label: 'green',
      collection: collection!.id as string,
    });
    const raw = await photo('SWE02605.ARW', T + 400, { rating: 1, tags: ['Cats'] });
    // A burst: two RAW files in the same second, told apart by name.
    const burstJpeg = await photo('SWE02700.JPG', T + 60_000);
    const burstRaw = await photo('SWE02700.ARW', T + 60_000);
    await photo('SWE02701.ARW', T + 60_300);
    // The counter repeated: same name, another year.
    const lonely = await photo('SWE09999.JPG', T + 120_000);
    await photo('SWE09999.ARW', T - 365 * 86400_000);
    const alreadyRaw = await photo('SWE05555.ARW', T + 180_000, { tags: ['workflows|need-raw'] });
    const otherCamera = await photo('DSC00001.ARW', T + 450, { model: 'ILCE-7RM5' });

    const post = async (url: string, payload: object, headers: Record<string, string> = { cookie }) => {
      const res = await app.inject({ method: 'POST', url, headers, payload });
      assert.ok(res.statusCode < 300, res.body);
      return res.json();
    };
    const version = async (id: string) =>
      (
        await db.query(sql`
        SELECT v.rating, v.tags, v.color_label, v.trashed_at, v.trashed_via, p.collection_id
        FROM versions v JOIN photos p ON p.id = v.photo_id WHERE v.id = ${id}`)
      )[0]!;

    await t.test('found by capture time, a burst by name; the others answered, not guessed', async () => {
      const result = await post('/api/versions/merge', {
        find: { ids: [jpeg, burstJpeg, lonely, alreadyRaw] },
        leaveTags: ['workflows'],
        dryRun: true,
      });
      assert.equal(result.applied, false);
      assert.deepEqual(
        result.pairs.map((p: { source: { id: string }; target: { id: string } }) => [p.source.id, p.target.id]),
        [
          [jpeg, raw],
          [burstJpeg, burstRaw],
        ],
      );
      assert.deepEqual(result.pairs[0].changes, {
        addTags: ['Places|Sweden'],
        rating: 4,
        colorLabel: 'green',
        collectionId: collection!.id,
      });
      const unpaired = new Map(
        result.unpaired.map((u: { source: { id: string }; reason: string }) => [u.source.id, u.reason]),
      );
      assert.match(unpaired.get(lonely) as string, /SWE09999\.ARW has its name but was captured/);
      assert.match(unpaired.get(alreadyRaw) as string, /RAW file already/);
      // A dry run changes nothing.
      assert.equal((await version(jpeg)).trashed_at, null);
    });

    await t.test('a pair refused stops the merge', async () => {
      const result = await post('/api/versions/merge', {
        pairs: [
          { source: jpeg, target: raw },
          { source: burstJpeg, target: otherCamera },
        ],
      });
      assert.equal(result.applied, false);
      assert.match(result.refused[0].reason, /Not the same/);
      assert.equal((await version(jpeg)).trashed_at, null);
    });

    await t.test('merged: the RAW takes the curation, the JPEG goes to the trash', async () => {
      const result = await post('/api/versions/merge', {
        pairs: [{ source: jpeg, target: raw }],
        leaveTags: ['workflows'],
      });
      assert.equal(result.applied, true);
      const target = await version(raw);
      assert.deepEqual([target.rating, target.tags, target.color_label], [4, ['Cats', 'Places|Sweden'], 'green']);
      assert.equal(target.collection_id, collection!.id);
      const source = await version(jpeg);
      assert.ok(source.trashed_at);
      assert.equal(source.trashed_via, 'app');
    });

    await t.test('an upload address takes the file without a cookie, whole or resumed', async () => {
      const bytes = randomBytes(1000);
      const importId = randomUUID();
      const started = await post('/api/uploads', {
        name: 'SWE03000.ARW',
        size: bytes.length,
        import: importId,
        link: true,
        replaces: burstJpeg,
      });
      assert.ok(started.link);
      const url = `/api/upload-links/${started.link}`;
      // A first try cut short, then resumed from where it stopped.
      let res = await app.inject({ method: 'PUT', url, payload: bytes.subarray(0, 400) });
      assert.equal(res.statusCode, 200, res.body);
      assert.deepEqual(res.json(), { filename: 'SWE03000.ARW', offset: 400, size: 1000, complete: false });
      res = await app.inject({
        method: 'PUT',
        url,
        headers: { 'upload-offset': '400', 'content-type': 'application/octet-stream' },
        payload: bytes.subarray(400),
      });
      assert.equal(res.json().complete, true, res.body);
      // Sent again whole (curl -T after a failure): from the start.
      res = await app.inject({ method: 'PUT', url, payload: bytes });
      assert.equal(res.json().offset, 1000, res.body);
      assert.equal((await app.inject({ method: 'GET', url })).json().offset, 1000);
      // Too much is refused.
      res = await app.inject({ method: 'PUT', url, payload: Buffer.concat([bytes, bytes]) });
      assert.equal(res.statusCode, 413);
      assert.equal(
        (await app.inject({ method: 'PUT', url: '/api/upload-links/nope', payload: bytes })).statusCode,
        404,
      );

      const listed = await app.inject({ method: 'GET', url: `/api/uploads?import=${importId}`, headers: { cookie } });
      assert.deepEqual(listed.json().uploads, [
        { id: started.id, filename: 'SWE03000.ARW', size: 1000, offset: 1000, replaces: burstJpeg },
      ]);
      // Taken in: the address no longer works.
      const done = await post(`/api/uploads/${started.id}/complete`, {});
      assert.equal(done.created.length, 1);
      assert.equal((await app.inject({ method: 'GET', url })).statusCode, 404);

      // The upload is gone, but its merge still waits, for any later finish_import to find.
      const target = done.created[0].id as string;
      const waiting = async () =>
        (await app.inject({ method: 'GET', url: `/api/uploads?import=${importId}`, headers: { cookie } })).json();
      const before = await waiting();
      assert.deepEqual(before.uploads, []);
      assert.deepEqual(
        before.merges.map((m: { source: string; target: string }) => [m.source, m.target]),
        [[burstJpeg, target]],
      );
      // Rendered: its capture time read (by hand here), merged, and no longer waiting.
      await db.query(sql`
        UPDATE photos SET captured_at = ${new Date(T + 60_000)}, camera_make = 'Sony', camera_model = 'ILCE-7M4'
        WHERE id = (SELECT photo_id FROM versions WHERE id = ${target})`);
      await db.query(sql`UPDATE versions SET render_status = 'ready' WHERE id = ${target}`);
      const result = await post('/api/versions/merge', { pairs: [{ source: burstJpeg, target }] });
      assert.equal(result.applied, true, JSON.stringify(result.refused));
      assert.deepEqual((await waiting()).merges, []);
    });
  },
);
