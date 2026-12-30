/**
 * Depth maps a browser sends (roadmap 4.23's runner) are checked as `DepthMap::from_bytes`
 * reads them, so none can fail a render: the form, the size, the values' range. With a
 * database (`TEST_DATABASE_URL`, as `shares/scope.test.ts`; its rows are its own users'),
 * the exchange: a developer claims the photo, what needs the map meanwhile waits for it,
 * the first map stored is the photo's.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { after, test } from 'node:test';
import { DEPTH_MODEL } from '@rawtisserie/pipeline';

const { TEST_DATABASE_URL } = process.env;
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;
// A model file the server would run (never here: the browser's map comes first).
const models = mkdtempSync(join(tmpdir(), 'depth-models-'));
writeFileSync(join(models, `${DEPTH_MODEL}.onnx`), '');
process.env.DEPTH_MODELS_DIR = models;
// Read once `config` loads, which `depth.ts` imports: after the settings above (a static
// import would load it first, finding the repository's models or none).
const { isDepthMap } = await import('./depth.ts');

/** A map encoded as `DepthMap::to_bytes` does (residuals from the left, else above). */
function encode(width: number, height: number, values: number[], magic = 'RTDEPTH1'): Buffer {
  const n = width * height;
  const raw = Buffer.alloc(2 * n);
  for (let k = 0; k < n; k++) {
    const prev = k % width > 0 ? values[k - 1]! : k >= width ? values[k - width]! : 0;
    const r = (values[k]! - prev) & 0xffff;
    raw[k] = r & 0xff;
    raw[n + k] = r >> 8;
  }
  const header = Buffer.alloc(16);
  header.write(magic, 0, 'latin1');
  header.writeUInt32LE(width, 8);
  header.writeUInt32LE(height, 12);
  return Buffer.concat([header, deflateRawSync(raw)]);
}

const ramp = (width: number, height: number) =>
  Array.from({ length: width * height }, (_, k) => Math.round(((k % width) / (width - 1)) * 1023));

test('a map as the developer encodes it is taken', () => {
  assert.ok(isDepthMap(encode(64, 48, ramp(64, 48))));
});

test('what isn’t a map is refused', () => {
  assert.ok(!isDepthMap(Buffer.alloc(0)));
  assert.ok(!isDepthMap(encode(64, 48, ramp(64, 48), 'RTDEPTH2')));
  assert.ok(!isDepthMap(Buffer.concat([encode(8, 8, ramp(8, 8)).subarray(0, 16), Buffer.from('not deflate')])));
});

test('a map whose values don’t fill its size is refused', () => {
  const map = encode(64, 48, ramp(64, 48));
  map.writeUInt32LE(65, 8);
  assert.ok(!isDepthMap(map));
});

test('values past the levels, and maps too large, are refused', () => {
  const values = ramp(16, 16);
  values[40] = 1024;
  assert.ok(!isDepthMap(encode(16, 16, values)));
  assert.ok(
    !isDepthMap(
      encode(
        5000,
        1,
        Array.from({ length: 5000 }, () => 0),
      ),
    ),
  );
});

test(
  "a browser's map is the photo's: claimed, waited for, kept first",
  { skip: !TEST_DATABASE_URL && 'no TEST_DATABASE_URL' },
  async () => {
    const { buildApp } = await import('../app.ts');
    const { db, sql } = await import('../db.ts');
    const { migrate } = await import('../migrate.ts');
    await migrate(db);
    const { createSession, SESSION_COOKIE } = await import('../auth/sessions.ts');
    const { storage } = await import('../storage/index.ts');
    const { depthKey } = await import('./depth.ts');

    const { app } = await buildApp();
    const tag = randomBytes(4).toString('hex');
    const storageKey = `depth-test/${tag}`;
    after(async () => {
      await db.query(sql`DELETE FROM users WHERE email LIKE ${`%-${tag}@depth.test`}`);
      await storage.delete(depthKey(storageKey)).catch(() => {});
      await app.close();
    });
    const user = async (name: string) => {
      const [row] = await db.query(sql`
        INSERT INTO users (email, display_name, password_hash)
        VALUES (${`${name}-${tag}@depth.test`}, ${name}, 'x') RETURNING id`);
      return { id: row!.id as string, cookie: `${SESSION_COOKIE}=${(await createSession(row!.id as string)).token}` };
    };
    const owner = await user('owner');
    const other = await user('other');
    const sha = randomBytes(32).toString('hex');
    const [p] = await db.query(sql`
      INSERT INTO photos (owner_id, original_filename, storage_key, file_size, sha256)
      VALUES (${owner.id}, 'a.ARW', ${storageKey}, 1024, ${sha}) RETURNING id`);
    const [v] = await db.query(sql`INSERT INTO versions (photo_id, history_end) VALUES (${p!.id}, 0) RETURNING id`);
    const url = `/api/versions/${v!.id as string}/depth`;
    const get = (cookie: string, query = '') =>
      app.inject({ method: 'GET', url: `${url}?model=x${query}`, headers: { cookie } });
    const put = (cookie: string, payload: Buffer) =>
      app.inject({ method: 'PUT', url, headers: { cookie, 'content-type': 'application/octet-stream' }, payload });

    // None stored: claimed for the browser.
    assert.equal((await get(owner.cookie, '&estimate=browser')).statusCode, 404);
    // What needs the map now (a render, another tab) waits for the browser's.
    const waiting = get(owner.cookie);
    assert.equal((await put(other.cookie, encode(8, 8, ramp(8, 8)))).statusCode, 404);
    assert.equal((await put(owner.cookie, Buffer.from('not a map'))).statusCode, 400);
    const first = encode(64, 48, ramp(64, 48));
    const sent = await put(owner.cookie, first);
    assert.equal(sent.statusCode, 200, sent.body);
    assert.deepEqual(sent.rawPayload, first);
    const waited = await waiting;
    assert.equal(waited.statusCode, 200);
    assert.deepEqual(waited.rawPayload, first);
    assert.deepEqual((await get(owner.cookie, '&estimate=browser')).rawPayload, first);
    // Another browser's map, later: the first stays, and is answered.
    const second = encode(32, 24, ramp(32, 24));
    assert.deepEqual((await put(owner.cookie, second)).rawPayload, first);
    assert.deepEqual((await get(owner.cookie, '&estimate=server')).rawPayload, first);
    assert.equal((await get(other.cookie)).statusCode, 404);
  },
);
