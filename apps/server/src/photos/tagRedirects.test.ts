/**
 * Tag redirects (roadmap 8.19): how arriving tags go through them, and how renames and
 * deletions keep them. The second test needs a database (`TEST_DATABASE_URL`, see
 * `shares/scope.test.ts`); its rows are its own user's, deleted at the end.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, test } from 'node:test';
import type { TagOperation, TagRedirectDto } from '@rawtisserie/api';
import { redirected } from './tags.ts';

const { TEST_DATABASE_URL } = process.env;
// Read by `config.databaseUrl` on first use (the imports below come after).
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

test('arriving tags take the longest redirect that applies, once', () => {
  const redirects = new Map<string, string | null>([
    ['Lieux', 'Places'],
    ['Lieux|Paris', 'Places|France|Paris'],
    ['Old', null],
  ]);
  assert.deepEqual(redirected(['Lieux|Lyon', 'Lieux|Paris|Montmartre', 'Lieux', 'Kept'], redirects), [
    'Places|Lyon',
    'Places|France|Paris|Montmartre',
    'Places',
    'Kept',
  ]);
  // Dropped by a redirect to nothing; duplicates made by redirects go.
  assert.deepEqual(redirected(['Old|Thing', 'Places', 'Lieux', 'LieuxDits'], redirects), ['Places', 'LieuxDits']);
  assert.deepEqual(redirected(['A', 'A'], new Map()), ['A']);
});

test(
  'renames and deletions leave redirects, kept final',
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
      VALUES (${`redirects-${mark}@tags.test`}, 'redirects', 'x') RETURNING id`);
    const userId = row!.id as string;
    const cookie = `${SESSION_COOKIE}=${(await createSession(userId)).token}`;
    after(async () => {
      await db.query(sql`DELETE FROM users WHERE id = ${userId}`);
      await app.close();
    });
    const sha = randomBytes(32).toString('hex');
    const [p] = await db.query(sql`
      INSERT INTO photos (owner_id, original_filename, storage_key, file_size, sha256)
      VALUES (${userId}, 'x.ARW', ${`redirects-test/${sha}`}, 4, ${sha}) RETURNING id`);
    await db.query(sql`INSERT INTO versions (photo_id, tags) VALUES (${p!.id}, ${['Lieux|Paris', 'Dog', 'Cat']})`);

    const call = async (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: object) => {
      const res = await app.inject({ method, url, headers: { cookie }, ...(payload && { payload }) });
      assert.ok(res.statusCode < 300, res.body);
      return res.body ? (res.json() as unknown) : null;
    };
    const batch = async (operations: TagOperation[]) =>
      assert.equal(((await call('POST', '/api/tags/batch', { operations })) as { applied: boolean }).applied, true);
    const redirects = async () =>
      ((await call('GET', '/api/tags/redirects')) as TagRedirectDto[]).map((r) => `${r.from} → ${r.to ?? '∅'}`);

    await batch([
      { op: 'rename', from: 'Lieux', to: 'Places', redirect: true },
      { op: 'delete', from: 'Dog', redirect: true },
      { op: 'delete', from: 'Cat' },
    ]);
    assert.deepEqual(await redirects(), ['Dog → ∅', 'Lieux → Places']);
    // Renamed again: the old redirect follows, so they never chain.
    await batch([{ op: 'rename', from: 'Places', to: 'World', redirect: true }]);
    assert.deepEqual(await redirects(), ['Dog → ∅', 'Lieux → World', 'Places → World']);
    // Back to a name a redirect takes: that redirect goes, a real tag isn't redirected.
    await batch([{ op: 'rename', from: 'World', to: 'Lieux' }]);
    assert.deepEqual(await redirects(), ['Dog → ∅', 'Places → Lieux']);

    // By hand; refused onto itself.
    await call('PUT', '/api/tags/redirects', { from: 'Persons', to: 'People' });
    const refused = await app.inject({
      method: 'PUT',
      url: '/api/tags/redirects',
      headers: { cookie },
      payload: { from: 'People', to: 'People|Sub' },
    });
    assert.equal(refused.statusCode, 400);
    await call('DELETE', '/api/tags/redirects?from=Dog');
    assert.deepEqual(await redirects(), ['Persons → People', 'Places → Lieux']);
  },
);
