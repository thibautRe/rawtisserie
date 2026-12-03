/**
 * The trash records what moved a version there (the app, or an agent by its connection's
 * name), forgets it on restore, and lists by tag and collection. Needs a database
 * (`TEST_DATABASE_URL`, see `shares/scope.test.ts`); its rows are its own user's, deleted at the end.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, test } from 'node:test';
import type { TrashPage } from '@rawtisserie/api';

const { TEST_DATABASE_URL } = process.env;
// Read by `config.databaseUrl` on first use (the imports below come after).
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

test(
  'the trash says what deleted, and filters by tag and collection',
  { skip: !TEST_DATABASE_URL && 'no TEST_DATABASE_URL' },
  async () => {
    const { buildApp } = await import('../app.ts');
    const { db, sql } = await import('../db.ts');
    const { migrate } = await import('../migrate.ts');
    await migrate(db);
    const { createSession, SESSION_COOKIE } = await import('../auth/sessions.ts');
    const { Api } = await import('../mcp/api.ts');

    const { app } = await buildApp();
    const mark = randomBytes(4).toString('hex');
    const [row] = await db.query(sql`
    INSERT INTO users (email, display_name, password_hash)
    VALUES (${`trash-${mark}@trash.test`}, 'trash', 'x') RETURNING id`);
    const user = { id: row!.id as string, email: `trash-${mark}@trash.test`, displayName: 'trash', isAdmin: false };
    const cookie = `${SESSION_COOKIE}=${(await createSession(user.id)).token}`;
    after(async () => {
      await db.query(sql`DELETE FROM users WHERE id = ${user.id}`);
      await app.close();
      await db.dispose();
    });

    const collection = async (name: string, parent: string | null = null) =>
      (
        await db.query(sql`
        INSERT INTO collections (owner_id, parent_id, name) VALUES (${user.id}, ${parent}, ${name}) RETURNING id`)
      )[0]!.id as string;
    const trip = await collection('Trip');
    const day = await collection('Day 1', trip);
    const other = await collection('Other');
    const photo = async (tags: string[], collectionId: string) => {
      const sha = randomBytes(32).toString('hex');
      const [p] = await db.query(sql`
      INSERT INTO photos (owner_id, original_filename, storage_key, file_size, sha256, collection_id)
      VALUES (${user.id}, 'x.ARW', ${`trash-test/${sha}`}, 4, ${sha}, ${collectionId}) RETURNING id`);
      const [v] = await db.query(sql`INSERT INTO versions (photo_id, tags) VALUES (${p!.id}, ${tags}) RETURNING id`);
      return v!.id as string;
    };
    const alice = await photo(['People|Alice'], day);
    const bob = await photo(['People|Bob'], trip);
    const dog = await photo(['Dog'], other);

    const asApp = (method: 'GET' | 'POST', url: string, payload?: object) =>
      app.inject({ method, url, payload, headers: { cookie } });
    const trashed = await asApp('POST', '/api/versions/delete', { ids: [alice, bob] });
    assert.equal(trashed.statusCode, 200, trashed.body);
    await new Api(app, user, 'Claude').post('/api/versions/delete', { ids: [dog] });

    const list = async (query = '') => {
      const res = await asApp('GET', `/api/trash?${query}`);
      assert.equal(res.statusCode, 200, res.body);
      return res.json() as TrashPage;
    };
    const ids = (page: TrashPage) => page.versions.map((v) => v.id).sort();

    const all = await list();
    assert.equal(all.total, 3);
    const by = Object.fromEntries(all.versions.map((v) => [v.id, v.trashedBy]));
    assert.deepEqual(by[alice], { via: 'app' });
    assert.deepEqual(by[dog], { via: 'agent', name: 'Claude' });

    // A tag with those under it, a collection with those under it; `everything` stays the whole trash.
    const people = await list('tag=People');
    assert.deepEqual(ids(people), [alice, bob].sort());
    assert.equal(people.total, 2);
    assert.equal(people.everything, 3);
    assert.deepEqual(ids(await list('tag=People%7CAlice')), [alice]);
    assert.deepEqual(ids(await list(`collection=${trip}`)), [alice, bob].sort());
    assert.deepEqual(ids(await list(`collection=${day}&tag=People`)), [alice]);

    // Restored, it forgets; trashed again, it's told again.
    await asApp('POST', '/api/trash/restore', { ids: [dog] });
    const [restored] = await db.query(sql`SELECT trashed_via, trashed_via_name FROM versions WHERE id = ${dog}`);
    assert.deepEqual(restored, { trashed_via: null, trashed_via_name: null });
    await asApp('POST', '/api/versions/delete', { ids: [dog] });
    assert.deepEqual((await list()).versions.find((v) => v.id === dog)!.trashedBy, { via: 'app' });
  },
);
