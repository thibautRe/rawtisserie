/**
 * Chunked uploads (`uploads.ts`, roadmap 8.2): started, filled in order, resumed where the
 * server stopped (across a restart too), taken in, and answered again when `complete`'s
 * answer was lost. Needs a database (`TEST_DATABASE_URL`, see `shares/scope.test.ts`); its
 * rows are its own user's, deleted at the end, and its files in a folder of its own.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const { TEST_DATABASE_URL } = process.env;
// Read by `config` on first use (the imports below come after).
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

test('chunked uploads', { skip: !TEST_DATABASE_URL && 'no TEST_DATABASE_URL' }, async (t) => {
  const storage = await mkdtemp(path.join(tmpdir(), 'uploads-test-'));
  process.env.STORAGE_DIR = storage;
  process.env.LOG_LEVEL ??= 'error';
  const { buildApp } = await import('../app.ts');
  const { db, sql } = await import('../db.ts');
  const { migrate } = await import('../migrate.ts');
  await migrate(db);
  const { createSession, SESSION_COOKIE } = await import('../auth/sessions.ts');
  const { sweepUploads } = await import('./uploads.ts');

  let { app } = await buildApp();
  const mark = randomBytes(4).toString('hex');
  const [row] = await db.query(sql`
    INSERT INTO users (email, display_name, password_hash)
    VALUES (${`uploads-${mark}@uploads.test`}, 'uploads', 'x') RETURNING id`);
  const userId = row!.id as string;
  const cookie = `${SESSION_COOKIE}=${(await createSession(userId)).token}`;
  after(async () => {
    await db.query(sql`DELETE FROM users WHERE id = ${userId}`);
    await app.close();
    await rm(storage, { recursive: true, force: true });
  });

  const request = (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    payload?: object | Buffer,
    offset?: number,
  ) =>
    app.inject({
      method,
      url,
      headers: {
        cookie,
        ...(Buffer.isBuffer(payload) && { 'content-type': 'application/octet-stream' }),
        ...(offset !== undefined && { 'upload-offset': String(offset) }),
      },
      payload,
    });
  const start = async (body: object) => {
    const res = await request('POST', '/api/uploads', body);
    assert.ok(res.statusCode < 300, res.body);
    return res.json();
  };
  const fileOf = (id: string) => path.join(storage, 'tmp', 'uploads', id);
  const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

  await t.test('files it can’t take are skipped before any byte is sent', async () => {
    assert.deepEqual((await start({ name: 'notes.txt', size: 10 })).skipped.kind, 'unsupported');
    assert.deepEqual((await start({ name: 'huge.ARW', size: 2 * 1024 ** 3 })).skipped.kind, 'tooLarge');
    await db.query(sql`UPDATE users SET storage_quota = 100 WHERE id = ${userId}`);
    try {
      // Uploads in progress count too.
      const open = await start({ name: 'first.ARW', size: 60 });
      assert.ok(open.id);
      assert.equal((await start({ name: 'second.ARW', size: 60 })).skipped.kind, 'quota');
      assert.equal((await request('DELETE', `/api/uploads/${open.id}`)).statusCode, 204);
      assert.equal(existsSync(fileOf(open.id)), false);
    } finally {
      await db.query(sql`UPDATE users SET storage_quota = NULL WHERE id = ${userId}`);
    }
    assert.equal((await request('GET', `/api/uploads/${randomUUID()}`)).statusCode, 404);
    assert.equal((await request('GET', '/api/uploads/not-an-id')).statusCode, 404);
  });

  await t.test('chunks go in order, at the offset the server has', async () => {
    const bytes = randomBytes(3000);
    const { id, offset } = await start({ name: 'DSC00001.ARW', size: bytes.length });
    assert.equal(offset, 0);
    let res = await request('PUT', `/api/uploads/${id}`, bytes.subarray(0, 1000), 0);
    assert.deepEqual(res.json(), { offset: 1000 });
    // A chunk sent again (its answer lost): refused, with where to go on from.
    res = await request('PUT', `/api/uploads/${id}`, bytes.subarray(0, 1000), 0);
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().offset, 1000);
    // Too far ahead, too.
    res = await request('PUT', `/api/uploads/${id}`, bytes.subarray(2000), 2000);
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().offset, 1000);
    // More than the file's size.
    res = await request('PUT', `/api/uploads/${id}`, Buffer.concat([bytes.subarray(1000), bytes]), 1000);
    assert.equal(res.statusCode, 413);
    assert.deepEqual((await request('GET', `/api/uploads/${id}`)).json(), { offset: 1000, size: 3000 });
    // Not all there: not taken in.
    res = await request('POST', `/api/uploads/${id}/complete`, {});
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().offset, 1000);
    assert.deepEqual((await request('PUT', `/api/uploads/${id}`, bytes.subarray(1000), 1000)).json(), {
      offset: 3000,
    });
    res = await request('POST', `/api/uploads/${id}/complete`, {});
    assert.equal(res.statusCode, 201, res.body);
    const { created, skipped } = res.json();
    assert.deepEqual(skipped, []);
    assert.equal(created.length, 1);
    assert.equal(created[0].filename, 'DSC00001.ARW');
    const [photo] = await db.query(sql`
      SELECT p.sha256, p.file_size FROM photos p JOIN versions v ON v.photo_id = p.id WHERE v.id = ${created[0].id}`);
    assert.equal(photo!.sha256, sha256(bytes));
    assert.equal(Number(photo!.file_size), 3000);
    // The upload and its file are gone.
    assert.equal((await request('GET', `/api/uploads/${id}`)).statusCode, 404);
    assert.equal(existsSync(fileOf(id)), false);
  });

  await t.test('an upload survives a restart and resumes where it stopped', async () => {
    const bytes = randomBytes(2500);
    const importId = randomUUID();
    const { id } = await start({ name: 'DSC00002.ARW', size: bytes.length, import: importId });
    await request('PUT', `/api/uploads/${id}`, bytes.subarray(0, 1200), 0);
    // A deploy: another server, the same database and disk.
    await app.close();
    ({ app } = await buildApp());
    const listed = (await request('GET', `/api/uploads?import=${importId}`)).json();
    assert.deepEqual(listed.uploads, [{ id, filename: 'DSC00002.ARW', size: 2500, offset: 1200, replaces: null }]);
    assert.deepEqual((await request('PUT', `/api/uploads/${id}`, bytes.subarray(1200), 1200)).json(), {
      offset: 2500,
    });
    const res = await request('POST', `/api/uploads/${id}/complete`, {});
    assert.equal(res.statusCode, 201, res.body);
    const [version] = await db.query(sql`SELECT import_id FROM versions WHERE id = ${res.json().created[0].id}`);
    assert.equal(version!.import_id, importId);
  });

  await t.test('a complete sent again after its answer was lost answers the same versions', async () => {
    const bytes = randomBytes(800);
    const importId = randomUUID();
    const { id } = await start({ name: 'DSC00003.ARW', size: bytes.length, import: importId });
    await request('PUT', `/api/uploads/${id}`, bytes, 0);
    const first = await request('POST', `/api/uploads/${id}/complete`, {});
    assert.equal(first.statusCode, 201, first.body);
    // As if the server stopped after taking it in, before deleting the upload: its row is
    // still there, hashed, without its file.
    const [lost] = await db.query(sql`
      INSERT INTO uploads (owner_id, filename, size, import_id, sha256)
      VALUES (${userId}, 'DSC00003.ARW', ${bytes.length}, ${importId}, ${sha256(bytes)}) RETURNING id`);
    const again = await request('POST', `/api/uploads/${lost!.id}/complete`, {});
    assert.equal(again.statusCode, 201, again.body);
    assert.deepEqual(
      again.json().created.map((v: { id: string }) => v.id),
      first.json().created.map((v: { id: string }) => v.id),
    );
    assert.equal((await request('GET', `/api/uploads/${lost!.id}`)).statusCode, 404);
    // Lost before anything was made: sent again from the start, it gets its answer.
    const [nothing] = await db.query(sql`
      INSERT INTO uploads (owner_id, filename, size, sha256)
      VALUES (${userId}, 'DSC00004.ARW', 10, ${sha256(randomBytes(10))}) RETURNING id`);
    assert.equal((await request('POST', `/api/uploads/${nothing!.id}/complete`, {})).statusCode, 404);
  });

  await t.test('a version gets what the file says, its collection and its duplicates', async () => {
    const bytes = randomBytes(500);
    const { id } = await start({
      name: 'DSC00005.ARW',
      size: bytes.length,
      tags: ['Places|Sweden', 'Places|Sweden'],
      rating: 3,
      label: 'red',
      collection: ['2024', 'Sweden'],
      duplicates: [{ rating: 5, versionName: 'black and white' }, { flag: 'picked' }],
    });
    await request('PUT', `/api/uploads/${id}`, bytes, 0);
    const res = await request('POST', `/api/uploads/${id}/complete`, {});
    assert.equal(res.statusCode, 201, res.body);
    const ids = res.json().created.map((v: { id: string }) => v.id) as string[];
    assert.equal(ids.length, 3);
    const rows = await db.query(sql`
      SELECT v.id, v.tags, v.rating, v.color_label, v.flag, v.name, c.name AS collection, parent.name AS parent
      FROM versions v JOIN photos p ON p.id = v.photo_id
      LEFT JOIN collections c ON c.id = p.collection_id LEFT JOIN collections parent ON parent.id = c.parent_id
      WHERE v.id = ANY(${ids}) ORDER BY v.position`);
    // The upload's own version first, then its duplicates in order.
    assert.deepEqual(
      rows.map((r) => r.id),
      ids,
    );
    assert.deepEqual(rows[0]!.tags, ['Places|Sweden']);
    assert.equal(rows[0]!.rating, 3);
    assert.equal(rows[0]!.color_label, 'red');
    assert.equal(rows[1]!.rating, 5);
    assert.equal(rows[1]!.name, 'black and white');
    assert.equal(rows[2]!.flag, 'picked');
    assert.ok(rows.every((r) => r.collection === 'Sweden' && r.parent === '2024'));
  });

  await t.test('the same file again is skipped, once hashed', async () => {
    const bytes = randomBytes(300);
    const send = async (name: string) => {
      const { id } = await start({ name, size: bytes.length });
      await request('PUT', `/api/uploads/${id}`, bytes, 0);
      return request('POST', `/api/uploads/${id}/complete`, {});
    };
    assert.equal((await send('DSC00006.ARW')).statusCode, 201);
    const again = await send('copy of DSC00006.ARW');
    assert.equal(again.statusCode, 200, again.body);
    assert.deepEqual(again.json().created, []);
    assert.equal(again.json().skipped[0].kind, 'duplicate');
  });

  await t.test('uploads left for a day are swept, with their files', async () => {
    const { id } = await start({ name: 'DSC00007.ARW', size: 100 });
    await request('PUT', `/api/uploads/${id}`, randomBytes(50), 0);
    const { id: fresh } = await start({ name: 'DSC00008.ARW', size: 100 });
    await db.query(sql`UPDATE uploads SET updated_at = now() - interval '25 hours' WHERE id = ${id}`);
    assert.ok((await sweepUploads()) >= 1);
    assert.equal((await request('GET', `/api/uploads/${id}`)).statusCode, 404);
    assert.equal(existsSync(fileOf(id)), false);
    assert.equal((await request('GET', `/api/uploads/${fresh}`)).statusCode, 200);
    await request('DELETE', `/api/uploads/${fresh}`);
  });

  await t.test('another user’s upload is not found', async () => {
    const { id } = await start({ name: 'DSC00009.ARW', size: 100 });
    const [other] = await db.query(sql`
      INSERT INTO users (email, display_name, password_hash)
      VALUES (${`uploads-other-${mark}@uploads.test`}, 'other', 'x') RETURNING id`);
    try {
      const theirs = `${SESSION_COOKIE}=${(await createSession(other!.id as string)).token}`;
      for (const [method, url] of [
        ['GET', `/api/uploads/${id}`],
        ['PUT', `/api/uploads/${id}`],
        ['POST', `/api/uploads/${id}/complete`],
        ['DELETE', `/api/uploads/${id}`],
      ] as const) {
        const res = await app.inject({
          method,
          url,
          headers: { cookie: theirs, 'content-type': 'application/octet-stream', 'upload-offset': '0' },
          payload: method === 'PUT' ? randomBytes(10) : method === 'POST' ? Buffer.alloc(0) : undefined,
        });
        assert.equal(res.statusCode, 404, `${method} ${url}: ${res.body}`);
      }
    } finally {
      await db.query(sql`DELETE FROM users WHERE id = ${other!.id}`);
    }
    assert.deepEqual((await request('GET', `/api/uploads/${id}`)).json(), { offset: 0, size: 100 });
  });
});
