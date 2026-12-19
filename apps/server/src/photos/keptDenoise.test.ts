/**
 * Raw denoise kept on the server (roadmap 3.12): kept per photo for its owner only,
 * checked for its form, key and size, replaced by the next, and swept once unread for
 * long. Needs a database (`TEST_DATABASE_URL`, as `shares/scope.test.ts`); its rows are
 * its own users'.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, test } from 'node:test';
import type { AdminStats } from '@rawtisserie/api';
import { defaultRecipe, denoiseKeyName, updateModule } from '@rawtisserie/pipeline';
import { keptFileKey } from './keptDenoise.ts';

const { TEST_DATABASE_URL } = process.env;
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

/** A recipe with raw denoise, and what its kept denoise is named by. */
const DENOISED = updateModule(defaultRecipe({}), 'rawDenoise', {
  enabled: true,
  params: { model: { version: 1, size: 'quarter', variant: 'multi' } },
});
const KEY = denoiseKeyName(DENOISED)!;

/** A file shaped like `denoise/kept.rs`' (magic, header length, header, tiles). */
function keptFile(key: string, body = 64): Buffer {
  const header = Buffer.from(JSON.stringify({ key, width: 8, height: 8, tiles: [] }));
  const len = Buffer.alloc(8);
  len.writeUInt32LE(header.length);
  return Buffer.concat([Buffer.from('RTDN2\0\0\0', 'latin1'), len, header, Buffer.alloc(body, 7)]);
}

test('a kept file names its key', () => {
  assert.equal(keptFileKey(keptFile(KEY)), KEY);
  assert.equal(keptFileKey(Buffer.from('RTDN1\0\0\0nonsense')), null);
  const cut = keptFile(KEY).subarray(0, 20);
  assert.equal(keptFileKey(cut), null);
});

test(
  'kept denoise is stored per photo, for its owner, until unread for long',
  { skip: !TEST_DATABASE_URL && 'no TEST_DATABASE_URL' },
  async () => {
    const { buildApp } = await import('../app.ts');
    const { db, sql } = await import('../db.ts');
    const { migrate } = await import('../migrate.ts');
    await migrate(db);
    const { createSession, SESSION_COOKIE } = await import('../auth/sessions.ts');
    const { storage } = await import('../storage/index.ts');
    const { keptKey, sweepKept, KEPT_UNREAD_DAYS, versionsUsing, keptSource } = await import('./keptDenoise.ts');
    const { deleteForever } = await import('./trash.ts');

    const { app } = await buildApp();
    const tag = randomBytes(4).toString('hex');
    const files: string[] = [];
    after(async () => {
      await db.query(sql`DELETE FROM users WHERE email LIKE ${`%-${tag}@kept.test`}`);
      await Promise.all(files.map((k) => storage.delete(k).catch(() => {})));
      await app.close();
    });
    const user = async (name: string, admin = false) => {
      const [row] = await db.query(sql`
        INSERT INTO users (email, display_name, password_hash, is_admin)
        VALUES (${`${name}-${tag}@kept.test`}, ${name}, 'x', ${admin}) RETURNING id`);
      return { id: row!.id as string, cookie: `${SESSION_COOKIE}=${(await createSession(row!.id as string)).token}` };
    };
    const owner = await user('owner');
    const other = await user('other');
    const admin = await user('admin', true);
    const stats = async () =>
      (
        await app.inject({ method: 'GET', url: '/api/admin/stats', headers: { cookie: admin.cookie } })
      ).json<AdminStats>().denoised;
    const before = await stats();
    const sha = randomBytes(32).toString('hex');
    // A 1 MB RAW file (never read here): kept files up to its size (and the header's slack).
    const [p] = await db.query(sql`
      INSERT INTO photos (owner_id, original_filename, storage_key, file_size, sha256)
      VALUES (${owner.id}, 'a.ARW', ${`kept-test/${sha}`}, ${1024 * 1024}, ${sha}) RETURNING id`);
    const photoId = p!.id as string;
    // Two versions: one denoised (its previews are rendered again once a file is kept), one not.
    const [denoised, plain] = (await db.query(sql`
      INSERT INTO versions (photo_id, history_end) VALUES (${photoId}, 1), (${photoId}, 1) RETURNING id`)) as {
      id: string;
    }[];
    await db.query(sql`
      INSERT INTO history_entries (version_id, seq, label, recipe) VALUES
        (${denoised!.id}, 1, 'Raw denoise', ${JSON.stringify(DENOISED)}),
        (${plain!.id}, 1, 'Plain', ${JSON.stringify(defaultRecipe({}))})`);
    files.push(keptKey(photoId));

    const url = (key = KEY) => `/api/photos/${photoId}/denoised?key=${encodeURIComponent(key)}`;
    const put = (cookie: string, payload: Buffer, key = KEY) =>
      app.inject({
        method: 'PUT',
        url: url(key),
        headers: { cookie, 'content-type': 'application/octet-stream' },
        payload,
      });
    const get = (cookie: string, key = KEY) => app.inject({ method: 'GET', url: url(key), headers: { cookie } });

    assert.equal((await get(owner.cookie)).statusCode, 404);
    // Another user's photo, a file for another key, not a kept file, too large: refused.
    assert.equal((await put(other.cookie, keptFile(KEY))).statusCode, 404);
    const otherKey = KEY.replace('quarter', 'large');
    assert.equal((await put(owner.cookie, keptFile(otherKey))).statusCode, 400);
    assert.equal((await put(owner.cookie, Buffer.from('not a kept file at all'))).statusCode, 400);
    assert.equal((await put(owner.cookie, keptFile(KEY, 1024 * 1024 + 300 * 1024))).statusCode, 413);
    assert.equal((await put(owner.cookie, keptFile(KEY), 'nonsense')).statusCode, 400);

    const file = keptFile(KEY);
    const stored = await put(owner.cookie, file);
    assert.equal(stored.statusCode, 204, stored.body);
    const got = await get(owner.cookie);
    assert.equal(got.statusCode, 200);
    assert.deepEqual(got.rawPayload, file);
    // The denoised version renders with it, the other without.
    assert.deepEqual(await versionsUsing(photoId, KEY), [denoised!.id]);
    assert.deepEqual(await keptSource(photoId, DENOISED), { storageKey: keptKey(photoId), key: KEY });
    assert.equal(await keptSource(photoId, defaultRecipe({})), null);
    // The admin's overview counts it (other tests' files may come and go meanwhile).
    const counted = await stats();
    assert.ok(
      counted.photos >= before.photos + 1 && counted.bytes >= before.bytes + file.length,
      JSON.stringify(counted),
    );
    assert.equal(counted.sweptAfterDays, KEPT_UNREAD_DAYS);
    assert.equal((await get(other.cookie)).statusCode, 404);
    // Asked for another key: none (a recipe with another model denoises again).
    assert.equal((await get(owner.cookie, otherKey)).statusCode, 404);

    // The next replaces it.
    const next = keptFile(otherKey, 100);
    assert.equal((await put(owner.cookie, next, otherKey)).statusCode, 204);
    assert.equal((await get(owner.cookie)).statusCode, 404);
    assert.deepEqual((await get(owner.cookie, otherKey)).rawPayload, next);

    // Read lately: kept. Unread for long: swept, file and all.
    await sweepKept();
    assert.equal((await get(owner.cookie, otherKey)).statusCode, 200);
    await db.query(sql`
      UPDATE kept_denoise SET read_at = now() - ${KEPT_UNREAD_DAYS + 1} * interval '1 day'
      WHERE photo_id = ${photoId}`);
    await sweepKept();
    assert.equal((await db.query(sql`SELECT 1 FROM kept_denoise WHERE photo_id = ${photoId}`)).length, 0);
    assert.equal(await storage.read(keptKey(photoId)), null);

    // Deleted with the photo.
    assert.equal((await put(owner.cookie, file)).statusCode, 204);
    await db.query(sql`UPDATE versions SET trashed_at = now() WHERE photo_id = ${photoId}`);
    await deleteForever(sql`p.id = ${photoId}`);
    assert.equal(await storage.read(keptKey(photoId)), null);
  },
);
