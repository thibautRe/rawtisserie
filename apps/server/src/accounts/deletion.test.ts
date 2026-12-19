/**
 * Deleting an account (`DELETE /api/account`): the password is asked again, the last admin
 * can't, and the user's photos, files and rows go while another user's stay. Needs a
 * database (`TEST_DATABASE_URL`, as `shares/scope.test.ts`); its rows are its own users'.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, test } from 'node:test';

const { TEST_DATABASE_URL } = process.env;
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

test(
  'an account is deleted with its photos and files, once its password is typed again',
  { skip: !TEST_DATABASE_URL && 'no TEST_DATABASE_URL' },
  async () => {
    const { buildApp } = await import('../app.ts');
    const { db, sql } = await import('../db.ts');
    const { migrate } = await import('../migrate.ts');
    await migrate(db);
    const { createSession, SESSION_COOKIE } = await import('../auth/sessions.ts');
    const { hashPassword } = await import('../auth/password.ts');
    const { storage } = await import('../storage/index.ts');
    const { originalKey } = await import('../photos/storage.ts');
    const { keptKey } = await import('../photos/keptDenoise.ts');

    const { app } = await buildApp();
    const tag = randomBytes(4).toString('hex');
    const PASSWORD = 'a long enough password';
    const hash = await hashPassword(PASSWORD);
    const files: string[] = [];
    after(async () => {
      await db.query(sql`DELETE FROM users WHERE email LIKE ${`%-${tag}@delete.test`}`);
      await Promise.all(files.map((k) => storage.delete(k).catch(() => {})));
      await app.close();
    });
    const user = async (name: string, admin = false) => {
      const [row] = await db.query(sql`
        INSERT INTO users (email, display_name, password_hash, is_admin)
        VALUES (${`${name}-${tag}@delete.test`}, ${name}, ${hash}, ${admin}) RETURNING id`);
      return { id: row!.id as string, cookie: `${SESSION_COOKIE}=${(await createSession(row!.id as string)).token}` };
    };
    const photo = async (owner: string) => {
      const sha = randomBytes(32).toString('hex');
      const key = `delete-test/${sha}`;
      await storage.put(originalKey(key), new Uint8Array([1, 2, 3, 4]));
      files.push(originalKey(key));
      const [p] = await db.query(sql`
        INSERT INTO photos (owner_id, original_filename, storage_key, file_size, sha256)
        VALUES (${owner}, 'a.ARW', ${key}, 4, ${sha}) RETURNING id`);
      await db.query(sql`INSERT INTO versions (photo_id) VALUES (${p!.id})`);
      // Its raw denoise kept (roadmap 3.12).
      await storage.put(keptKey(p!.id as string), new Uint8Array([5, 6]));
      files.push(keptKey(p!.id as string));
      await db.query(sql`INSERT INTO kept_denoise (photo_id, key, size) VALUES (${p!.id}, 'k', 2)`);
      return { id: p!.id as string, key };
    };
    const leaving = await user('leaving');
    const staying = await user('staying');
    const mine = await photo(leaving.id);
    const theirs = await photo(staying.id);
    await db.query(sql`INSERT INTO collections (owner_id, name) VALUES (${leaving.id}, 'Trip')`);

    const remove = (cookie: string, password: string) =>
      app.inject({ method: 'DELETE', url: '/api/account', headers: { cookie }, payload: { password } });

    // The wrong password deletes nothing.
    const wrong = await remove(leaving.cookie, 'not the password');
    assert.equal(wrong.statusCode, 400);
    assert.equal((await db.query(sql`SELECT 1 FROM users WHERE id = ${leaving.id}`)).length, 1);

    const done = await remove(leaving.cookie, PASSWORD);
    assert.equal(done.statusCode, 200, done.body);
    // Signed out, and gone: the user, their photos (versions too), collections and sessions.
    assert.match(String(done.headers['set-cookie']), new RegExp(`${SESSION_COOKIE}=;`));
    assert.equal((await db.query(sql`SELECT 1 FROM users WHERE id = ${leaving.id}`)).length, 0);
    assert.equal((await db.query(sql`SELECT 1 FROM photos WHERE id = ${mine.id}`)).length, 0);
    assert.equal((await db.query(sql`SELECT 1 FROM collections WHERE owner_id = ${leaving.id}`)).length, 0);
    assert.equal((await db.query(sql`SELECT 1 FROM sessions WHERE user_id = ${leaving.id}`)).length, 0);
    assert.equal(await storage.read(originalKey(mine.key)), null);
    assert.equal(await storage.read(keptKey(mine.id)), null);
    // Another user's photo stays, file and all.
    assert.equal((await db.query(sql`SELECT 1 FROM photos WHERE id = ${theirs.id}`)).length, 1);
    assert.notEqual(await storage.read(originalKey(theirs.key)), null);
    assert.notEqual(await storage.read(keptKey(theirs.id)), null);
    // The session went with the account.
    assert.equal(
      (await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: leaving.cookie } })).statusCode,
      401,
    );

    // The instance's only admin can't leave it without one.
    const admins = (await db.query(sql`SELECT id FROM users WHERE is_admin`)) as { id: string }[];
    if (admins.length === 0) {
      const admin = await user('admin', true);
      const refused = await remove(admin.cookie, PASSWORD);
      assert.equal(refused.statusCode, 400);
      assert.match(refused.body, /only admin/);
    }
  },
);
