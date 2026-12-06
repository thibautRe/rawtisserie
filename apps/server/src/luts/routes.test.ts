/**
 * The user's LUTs (`routes.ts`): adding, listing, renaming, removing, and who gets their
 * tables. Needs a database (`TEST_DATABASE_URL`, see `shares/scope.test.ts`); its rows
 * are its own users' and tables', deleted at the end, and its files in a folder of its own.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const { TEST_DATABASE_URL } = process.env;
// Read by `config` on first use (the imports below come after).
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

test("the user's LUTs", { skip: !TEST_DATABASE_URL && 'no TEST_DATABASE_URL' }, async (t) => {
  const storage = await mkdtemp(path.join(tmpdir(), 'luts-test-'));
  process.env.STORAGE_DIR = storage;
  process.env.LOG_LEVEL ??= 'error';
  const { buildApp } = await import('../app.ts');
  const { db, sql } = await import('../db.ts');
  const { migrate } = await import('../migrate.ts');
  await migrate(db);
  const { createSession, SESSION_COOKIE } = await import('../auth/sessions.ts');
  const { BUILTIN_LUTS } = await import('@rawtisserie/pipeline');
  const { initPipeline, parseLut } = await import('@rawtisserie/pipeline/node');
  initPipeline();
  const { app } = await buildApp();

  const mark = randomBytes(4).toString('hex');
  const user = async (name: string) => {
    const [row] = await db.query(sql`
      INSERT INTO users (email, display_name, password_hash)
      VALUES (${`${name}-${mark}@luts.test`}, ${name}, 'x') RETURNING id`);
    return { [SESSION_COOKIE]: (await createSession(row!.id as string)).token };
  };
  const owner = await user('owner');
  const other = await user('other');
  const tables: string[] = [];
  after(async () => {
    await db.query(sql`DELETE FROM users WHERE email LIKE ${`%-${mark}@luts.test`}`);
    await db.query(sql`DELETE FROM luts WHERE id = ANY(${tables})`);
    await app.close();
    await rm(storage, { recursive: true, force: true });
  });

  /** A LUT of its own (2×2×2), packed as the app sends it. */
  const packedLut = () => {
    const g = Math.random();
    const rows = [];
    for (let b = 0; b < 2; b++)
      for (let gr = 0; gr < 2; gr++) for (let r = 0; r < 2; r++) rows.push(`${r} ${gr * g} ${b}`);
    const parsed = parseLut(new TextEncoder().encode(`LUT_3D_SIZE 2\n${rows.join('\n')}\n`));
    tables.push(parsed.id);
    const packed = Buffer.from(parsed.takePacked());
    parsed.free();
    return packed;
  };
  const add = (cookies: object, name: string, body: Buffer) =>
    app.inject({
      method: 'POST',
      url: `/api/luts?name=${encodeURIComponent(name)}`,
      headers: { 'content-type': 'application/octet-stream' },
      cookies: cookies as Record<string, string>,
      payload: body,
    });
  const list = async (cookies: object) =>
    (await app.inject({ method: 'GET', url: '/api/luts', cookies: cookies as Record<string, string> })).json().luts as {
      id: string;
      lutId: string;
      name: string;
      size: number;
    }[];
  const data = (lutId: string, cookies: object = {}) =>
    app.inject({ method: 'GET', url: `/api/luts/${lutId}/data`, cookies: cookies as Record<string, string> });

  const film = packedLut();
  let added: { id: string; lutId: string; name: string };

  await t.test('a packed LUT is added and listed; anything else is refused', async () => {
    const res = await add(owner, 'Film', film);
    assert.equal(res.statusCode, 201, res.body);
    added = res.json();
    assert.equal(added.name, 'Film');
    assert.deepEqual(
      (await list(owner)).map((l) => [l.name, l.size]),
      [['Film', 2]],
    );
    const text = await add(owner, 'Text', Buffer.from('LUT_3D_SIZE 2\n'));
    assert.equal(text.statusCode, 400, text.body);
    assert.deepEqual(await list(other), []);
  });

  await t.test('adding the same table again renames it rather than adding another', async () => {
    const res = await add(owner, 'Film again', film);
    assert.equal(res.statusCode, 201, res.body);
    assert.equal(res.json().id, added.id);
    assert.deepEqual(
      (await list(owner)).map((l) => l.name),
      ['Film again'],
    );
  });

  await t.test('names are unique per user', async () => {
    const second = packedLut();
    assert.equal((await add(owner, 'Film again', second)).statusCode, 409);
    const made = await add(owner, 'Second', second);
    assert.equal(made.statusCode, 201, made.body);
    const rename = (id: string, name: string, cookies: object = owner) =>
      app.inject({
        method: 'PATCH',
        url: `/api/luts/${id}`,
        cookies: cookies as Record<string, string>,
        payload: { name },
      });
    assert.equal((await rename(made.json().id, 'Film again')).statusCode, 409);
    assert.equal((await rename(made.json().id, 'Second, renamed')).json().name, 'Second, renamed');
    // Another user's name doesn't matter, and their LUT can't be renamed.
    assert.equal((await add(other, 'Second, renamed', second)).statusCode, 201);
    assert.equal((await rename(made.json().id, 'Mine now', other)).statusCode, 404);
  });

  await t.test('a table is served to users who have it, built-in ones to anyone', async () => {
    const mine = await data(added.lutId, owner);
    assert.equal(mine.statusCode, 200);
    assert.match(mine.headers['cache-control'] as string, /^private/);
    assert.deepEqual(mine.rawPayload, film);
    assert.equal((await data(added.lutId, other)).statusCode, 404);
    assert.equal((await data(added.lutId)).statusCode, 401);
    const builtin = await data(BUILTIN_LUTS[0]!.id);
    assert.equal(builtin.statusCode, 200);
    assert.match(builtin.headers['cache-control'] as string, /^public/);
  });

  await t.test('removing hides it, its table still served for recipes; adding it again brings it back', async () => {
    const remove = (cookies: object) =>
      app.inject({ method: 'DELETE', url: `/api/luts/${added.id}`, cookies: cookies as Record<string, string> });
    assert.equal((await remove(other)).statusCode, 404);
    assert.equal((await remove(owner)).statusCode, 200);
    assert.equal((await remove(owner)).statusCode, 404);
    assert.ok(!(await list(owner)).some((l) => l.id === added.id));
    assert.equal((await data(added.lutId, owner)).statusCode, 200);
    const back = await add(owner, 'Film back', film);
    assert.equal(back.json().id, added.id);
    assert.ok((await list(owner)).some((l) => l.name === 'Film back'));
  });
});
