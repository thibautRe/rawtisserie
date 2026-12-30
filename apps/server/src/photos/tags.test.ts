/**
 * Tag operations in a batch (`POST /api/tags/batch`): in order, all or nothing, counted in
 * the library and in the trash, and a dry run that keeps nothing; and shortcuts
 * (`PUT /api/tags/shortcut`), refused when another tag's overlaps. Needs a database
 * (`TEST_DATABASE_URL`, see `shares/scope.test.ts`); its rows are its own user's, deleted at the end.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, test } from 'node:test';
import type { TagBatchResult, TagOperation } from '@rawtisserie/api';

const { TEST_DATABASE_URL } = process.env;
// Read by `config.databaseUrl` on first use (the imports below come after).
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

test(
  'tags change in batches, trashed photos too',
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
    VALUES (${`tags-${mark}@tags.test`}, 'tags', 'x') RETURNING id`);
    const userId = row!.id as string;
    const cookie = `${SESSION_COOKIE}=${(await createSession(userId)).token}`;
    after(async () => {
      await db.query(sql`DELETE FROM users WHERE id = ${userId}`);
      await app.close();
    });

    const photo = async (tags: string[], trashed = false) => {
      const sha = randomBytes(32).toString('hex');
      const [p] = await db.query(sql`
      INSERT INTO photos (owner_id, original_filename, storage_key, file_size, sha256)
      VALUES (${userId}, 'x.ARW', ${`tags-test/${sha}`}, 4, ${sha}) RETURNING id`);
      const [v] = await db.query(sql`
      INSERT INTO versions (photo_id, tags, trashed_at)
      VALUES (${p!.id}, ${tags}, ${trashed ? new Date() : null}) RETURNING id`);
      return v!.id as string;
    };
    const tagsOf = async (id: string) =>
      ((await db.query(sql`SELECT tags FROM versions WHERE id = ${id}`))[0]!.tags as string[]).join(', ');

    const alice = await photo(['People|Alice', 'People|Alice|Kids']);
    const bob = await photo(['People|Bob']);
    const binned = await photo(['People|Alice', 'Dog'], true);
    await app.inject({ method: 'POST', url: '/api/tags', headers: { cookie }, payload: { tag: 'Empty' } });

    const batch = async (operations: TagOperation[], dryRun = false) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/tags/batch',
        headers: { cookie },
        payload: { operations, dryRun },
      });
      assert.equal(res.statusCode, 200, res.body);
      return res.json() as TagBatchResult;
    };
    const restructure: TagOperation[] = [
      { op: 'rename', from: 'People|Alice|Kids', to: 'People|Kids' },
      { op: 'rename', from: 'People', to: 'Persons' },
      { op: 'merge', from: 'Persons|Bob', to: 'Persons|Alice' },
      { op: 'delete', from: 'Dog' },
      { op: 'delete', from: 'Empty' },
    ];

    await t.test('a dry run counts, in order, and keeps nothing', async () => {
      const result = await batch(restructure, true);
      assert.equal(result.applied, false);
      assert.deepEqual(
        result.operations.map((o) => [o.photos, o.trashedPhotos, o.conflict]),
        [
          [1, 0, undefined],
          [2, 1, undefined],
          [1, 0, undefined],
          [0, 1, undefined],
          [0, 0, undefined],
        ],
      );
      assert.equal(await tagsOf(alice), 'People|Alice, People|Alice|Kids');
    });

    await t.test('a conflict stops the batch, and every one is told', async () => {
      const result = await batch([
        { op: 'rename', from: 'People|Bob', to: 'People|Robert' },
        { op: 'merge', from: 'Nobody', to: 'People' },
        { op: 'rename', from: 'People|Robert', to: 'People|Alice' },
        { op: 'rename', from: 'People', to: 'People|Sub' },
      ]);
      assert.equal(result.applied, false);
      assert.deepEqual(
        result.operations.map((o) => o.conflict),
        [
          undefined,
          'No tag “Nobody”',
          '“People|Alice” exists: renaming onto it merges them (a merge)',
          'A tag can’t go under itself',
        ],
      );
      assert.equal(await tagsOf(bob), 'People|Bob');
    });

    await t.test('applied, it changes trashed photos too, and empty tags go', async () => {
      const result = await batch(restructure);
      assert.equal(result.applied, true);
      assert.equal(await tagsOf(alice), 'Persons|Alice, Persons|Kids');
      assert.equal(await tagsOf(bob), 'Persons|Alice');
      assert.equal(await tagsOf(binned), 'Persons|Alice');
      const own = await db.query(sql`SELECT tag FROM user_tags WHERE owner_id = ${userId}`);
      assert.deepEqual(own, []);
    });
  },
);

test(
  'a shortcut another tag has, or starts, or starts with, is refused',
  { skip: !TEST_DATABASE_URL && 'no TEST_DATABASE_URL' },
  async () => {
    const { buildApp } = await import('../app.ts');
    const { db, sql } = await import('../db.ts');
    const { migrate } = await import('../migrate.ts');
    await migrate(db);
    const { createSession, SESSION_COOKIE } = await import('../auth/sessions.ts');

    const { app } = await buildApp();
    const mark = randomBytes(4).toString('hex');
    const [row] = await db.query(sql`
    INSERT INTO users (email, display_name, password_hash)
    VALUES (${`shortcuts-${mark}@tags.test`}, 'shortcuts', 'x') RETURNING id`);
    const userId = row!.id as string;
    const cookie = `${SESSION_COOKIE}=${(await createSession(userId)).token}`;
    after(async () => {
      await db.query(sql`DELETE FROM users WHERE id = ${userId}`);
      await app.close();
    });

    const press = (letter: string) => ({
      code: `Key${letter}`,
      key: letter.toLowerCase(),
      ctrl: true,
      alt: true,
      shift: false,
      meta: false,
    });
    const put = async (tag: string, ...letters: string[]) =>
      (
        await app.inject({
          method: 'PUT',
          url: '/api/tags/shortcut',
          headers: { cookie },
          payload: { tag, shortcut: letters.length ? letters.map(press) : null },
        })
      ).statusCode;

    assert.equal(await put('People|Atlas', 'O', 'A'), 200);
    assert.equal(await put('People|Family|Atlas', 'O', 'A'), 409);
    assert.equal(await put('People|Family|Atlas', 'O'), 409);
    assert.equal(await put('People|Family|Atlas', 'O', 'A', 'B'), 409);
    // Its own shortcut isn't another's.
    assert.equal(await put('People|Atlas', 'O', 'A'), 200);
    assert.equal(await put('People|Family|Atlas', 'O', 'F'), 200);
    // A tag's own shortcut is never refused: it may change what overlapped it.
    assert.equal(await put('People|Family|Atlas', 'O', 'F'), 200);
    assert.equal(await put('Places', 'O', 'F'), 409);
    // Removed (no keys), it frees its keys.
    assert.equal(await put('People|Family|Atlas'), 200);
    assert.equal(await put('Places', 'O', 'F'), 200);
    const rows = await db.query(sql`SELECT tag, shortcut FROM user_tags WHERE owner_id = ${userId} ORDER BY tag`);
    assert.deepEqual(
      rows.map((r) => [r.tag, (r.shortcut as { code: string }[] | null)?.map((k) => k.code).join(' ') ?? null]),
      [
        ['People|Atlas', 'KeyO KeyA'],
        ['People|Family|Atlas', null],
        ['Places', 'KeyO KeyF'],
      ],
    );
  },
);
