/**
 * The receiving side of transfers. The kept tags' test needs a database
 * (`TEST_DATABASE_URL`, see `shares/scope.test.ts`); its rows are its own user's, deleted at the end.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { after, test } from 'node:test';
import Fastify from 'fastify';
import type { RenderQueue } from '../render/queue.ts';
import { receiveRoutes } from './receive.ts';

const { TEST_DATABASE_URL } = process.env;
// Read by `config.databaseUrl` on first use (none of the imports above uses it).
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

test('the receiving side reads packed LUTs (`/api/transfer/luts`), not only JSON', async () => {
  const app = Fastify();
  let accepts = false;
  await app.register(async (scope) => {
    await receiveRoutes(scope, { renderQueue: {} as RenderQueue });
    // A plugin's own: without it, a sent LUT is answered 415 Unsupported Media Type.
    accepts = scope.hasContentTypeParser('application/octet-stream');
  });
  await app.close();
  assert.ok(accepts);
});

test("a received photo's size comes from the sent metadata, as a render would read it", async () => {
  const { exifColumns } = await import('./receive.ts');
  assert.deepEqual(exifColumns({ width: 5304, height: 7952, lensModel: '----' }), { width: 5304, height: 7952 });
  assert.deepEqual(exifColumns({ width: '5304', height: 7952 }), {});
  assert.deepEqual(exifColumns({ width: 5304 }), {});
});

test(
  'a kept tag arrives through redirects, never taking or overwriting a shortcut',
  { skip: !TEST_DATABASE_URL && 'no TEST_DATABASE_URL' },
  async () => {
    const { buildApp } = await import('../app.ts');
    const { db, sql } = await import('../db.ts');
    const { migrate } = await import('../migrate.ts');
    await migrate(db);
    const { app } = await buildApp();
    const mark = randomBytes(4).toString('hex');
    const [user] = await db.query(sql`
    INSERT INTO users (email, display_name, password_hash)
    VALUES (${`kept-tags-${mark}@transfer.test`}, 'kept tags', 'x') RETURNING id`);
    const userId = user!.id as string;
    const token = `rtt_${randomBytes(24).toString('base64url')}`;
    await db.query(sql`
    INSERT INTO access_tokens (owner_id, name, token_hash, scopes)
    VALUES (${userId}, 'test', ${createHash('sha256').update(token).digest('base64url')}, ${['transfer']})`);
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
    const keys = (...letters: string[]) => JSON.stringify(letters.map(press));
    await db.query(sql`
    INSERT INTO tag_redirects (owner_id, from_tag, to_tag)
    VALUES (${userId}, 'Lieux', 'Places'), (${userId}, 'Old', NULL)`);
    await db.query(sql`
    INSERT INTO user_tags (owner_id, tag, shortcut)
    VALUES (${userId}, 'People|Atlas', ${keys('A')}::jsonb), (${userId}, 'Mine', ${keys('M')}::jsonb),
      (${userId}, 'Plain', NULL)`);

    const receive = async (tag: string, ...letters: string[]) => {
      const res = await app.inject({
        method: 'PUT',
        url: '/api/transfer/tags',
        headers: { authorization: `Bearer ${token}` },
        payload: { tag, shortcut: letters.length ? letters.map(press) : null },
      });
      assert.equal(res.statusCode, 200, res.body);
      return (res.json() as { status: string }).status;
    };
    const kept = async () =>
      (await db.query(sql`SELECT tag, shortcut FROM user_tags WHERE owner_id = ${userId} ORDER BY tag`)).map(
        (r) =>
          `${r.tag as string}${r.shortcut ? ` ${(r.shortcut as { code: string }[]).map((k) => k.code).join('+')}` : ''}`,
      );

    // Through the redirects; one to nothing drops it.
    assert.equal(await receive('Lieux|Paris'), 'updated');
    assert.equal(await receive('Old|Thing', 'O'), 'skipped');
    // Another tag's shortcut, or one overlapping it as sequences, isn't taken.
    assert.equal(await receive('People|Family|Atlas', 'A'), 'updated');
    await receive('People|Family|Bob', 'A', 'B');
    // The receiver's own shortcut stays, never overwritten nor cleared.
    await receive('Mine', 'N');
    await receive('Mine');
    // Where it has none, a free one is taken.
    await receive('Plain', 'P');
    const expected = [
      'Mine KeyM',
      'People|Atlas KeyA',
      'People|Family|Atlas',
      'People|Family|Bob',
      'Places|Paris',
      'Plain KeyP',
    ];
    assert.deepEqual(await kept(), expected);

    // Received again (links echo), nothing changes.
    for (const [tag, ...letters] of [['Lieux|Paris'], ['People|Family|Atlas', 'A'], ['Mine', 'N'], ['Plain', 'P']])
      await receive(tag!, ...letters);
    assert.deepEqual(await kept(), expected);
  },
);
