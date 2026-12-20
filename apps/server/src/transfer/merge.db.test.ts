/**
 * Receiving a version sent again (roadmap 8.24): culling, metadata and tags merge with
 * what was changed here since, through the user's tag redirects; a copy sent back home
 * updates the version it's a copy of. Needs a database (`TEST_DATABASE_URL`, see
 * `shares/scope.test.ts`); its rows are its own user's, deleted at the end.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import type { SentVersion } from './protocol.ts';

const { TEST_DATABASE_URL } = process.env;
// Read by `config.databaseUrl` on first use (the imports below come after).
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

test(
  'a version sent again merges with what changed here',
  { skip: !TEST_DATABASE_URL && 'no TEST_DATABASE_URL' },
  async (t) => {
    const { buildApp } = await import('../app.ts');
    const { db, sql } = await import('../db.ts');
    const { migrate } = await import('../migrate.ts');
    const { instanceId } = await import('./instance.ts');
    await migrate(db);
    const { app } = await buildApp();
    const mark = randomBytes(4).toString('hex');
    const [user] = await db.query(sql`
    INSERT INTO users (email, display_name, password_hash)
    VALUES (${`merge-${mark}@transfer.test`}, 'merge', 'x') RETURNING id`);
    const userId = user!.id as string;
    const token = `rtt_${randomBytes(24).toString('base64url')}`;
    await db.query(sql`
    INSERT INTO access_tokens (owner_id, name, token_hash, scopes)
    VALUES (${userId}, 'test', ${createHash('sha256').update(token).digest('base64url')}, ${['transfer']})`);
    after(async () => {
      await db.query(sql`DELETE FROM users WHERE id = ${userId}`);
      await app.close();
    });

    // The photo is here already: no original needs sending.
    const sha256 = randomBytes(32).toString('hex');
    const [photo] = await db.query(sql`
    INSERT INTO photos (owner_id, original_filename, storage_key, file_size, sha256)
    VALUES (${userId}, 'x.ARW', ${`merge-test/${sha256}`}, 4, ${sha256}) RETURNING id`);
    const [own] = await db.query(
      sql`INSERT INTO versions (photo_id, tags) VALUES (${photo!.id}, ${['Mine']}) RETURNING id`,
    );
    const ownId = own!.id as string;
    await db.query(sql`INSERT INTO tag_redirects (owner_id, from_tag, to_tag) VALUES (${userId}, 'Lieux', 'Places')`);

    const elsewhere = randomUUID();
    const theirs = randomUUID();
    const sent = (patch: SentVersion['patch'], extra: Partial<SentVersion> = {}): SentVersion => ({
      origin: { instance: elsewhere, id: theirs, label: 'elsewhere.test' },
      importId: randomUUID(),
      sha256,
      filename: 'x.ARW',
      patch,
      exif: null,
      history: { end: 0, entries: [] },
      ...extra,
    });
    const send = async (meta: SentVersion) => {
      const boundary = 'merge-test';
      const res = await app.inject({
        method: 'POST',
        url: '/api/transfer/versions',
        headers: { authorization: `Bearer ${token}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
        payload:
          `--${boundary}\r\nContent-Disposition: form-data; name="meta"\r\nContent-Type: application/json\r\n\r\n` +
          `${JSON.stringify(meta)}\r\n--${boundary}--\r\n`,
      });
      assert.ok(res.statusCode < 300, res.body);
      return (res.json() as { versionId: string }).versionId;
    };
    const row = async (id: string) =>
      (
        await db.query(sql`
        SELECT v.rating, v.title, v.tags, p.lens FROM versions v JOIN photos p ON p.id = v.photo_id WHERE v.id = ${id}`)
      )[0] as { rating: number; title: string | null; tags: string[]; lens: string | null };

    let copy = '';
    await t.test('a new copy takes what is sent, its tags redirected', async () => {
      copy = await send(sent({ rating: 2, title: 'Sent', tags: ['Lieux|Paris', 'Dog'], lens: 'A lens' }));
      assert.notEqual(copy, ownId);
      assert.deepEqual(await row(copy), { rating: 2, title: 'Sent', tags: ['Places|Paris', 'Dog'], lens: 'A lens' });
    });

    await t.test('sent again, what changed here since stays', async () => {
      await db.query(sql`UPDATE versions SET rating = 5, tags = ${['Dog', 'Here', 'Places|Paris']} WHERE id = ${copy}`);
      await send(sent({ rating: 3, title: 'Renamed there', tags: ['Lieux|Paris', 'There'], lens: 'A lens' }));
      assert.deepEqual(await row(copy), {
        rating: 5,
        title: 'Renamed there',
        tags: ['Here', 'Places|Paris', 'There'],
        lens: 'A lens',
      });
    });

    await t.test('a copy sent back home updates the version it is a copy of', async () => {
      const [remote] = await db.query(sql`
      INSERT INTO remote_instances (owner_id, url, token, remote_id, remote_account)
      VALUES (${userId}, 'https://elsewhere.test', 'x', ${elsewhere}, 'me') RETURNING id`);
      // What this instance sent there: the version as it was then.
      await db.query(sql`
      INSERT INTO sent_versions (remote_id, version_id, fingerprint, patch, revision)
      VALUES (${remote!.id}, ${ownId}, 'x', ${JSON.stringify({ rating: 0, tags: ['Mine'] })}::jsonb, 0)`);
      await db.query(sql`UPDATE versions SET rating = 1 WHERE id = ${ownId}`);
      const back = await send(
        sent(
          { rating: 4, tags: ['Mine', 'Lieux'] },
          {
            origin: { instance: elsewhere, id: randomUUID(), label: 'elsewhere.test' },
            home: { instance: await instanceId(), id: ownId },
          },
        ),
      );
      assert.equal(back, ownId);
      // The rating was changed here too: it stays; the tag added there arrives, redirected.
      // (The lens is the photo's, which the copy above shares.)
      assert.deepEqual(await row(ownId), { rating: 1, title: null, tags: ['Mine', 'Places'], lens: 'A lens' });
      const [agreed] = await db.query(sql`SELECT patch FROM sent_versions WHERE version_id = ${ownId}`);
      assert.deepEqual(agreed!.patch, { rating: 4, tags: ['Mine', 'Places'] });
    });
  },
);
