/**
 * Sending to another instance (`send.ts`), end to end: this server, listening, receives
 * its own transfers for another user (`receive.ts`), over HTTP with a transfer token, as
 * two instances would. Needs a database (`TEST_DATABASE_URL`, see `shares/scope.test.ts`);
 * its rows are its own users', deleted at the end, and its files in a folder of its own.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { AddressInfo } from 'node:net';

const { TEST_DATABASE_URL } = process.env;
// Read by `config` on first use (the imports below come after).
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

test('sending versions to another instance', { skip: !TEST_DATABASE_URL && 'no TEST_DATABASE_URL' }, async (t) => {
  const storage = await mkdtemp(path.join(tmpdir(), 'send-test-'));
  process.env.STORAGE_DIR = storage;
  process.env.LOG_LEVEL ??= 'error';
  // The other instance is this one, on localhost.
  process.env.ALLOW_PRIVATE_INSTANCES = 'true';
  const { buildApp } = await import('../app.ts');
  const { db, sql } = await import('../db.ts');
  const { migrate } = await import('../migrate.ts');
  await migrate(db);
  const { createSession, SESSION_COOKIE } = await import('../auth/sessions.ts');
  const { instanceId } = await import('./instance.ts');
  const { storage: store } = await import('../storage/index.ts');
  const { originalKey } = await import('../photos/storage.ts');

  const { app, transfers } = await buildApp();
  await app.listen({ port: 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

  const mark = randomBytes(4).toString('hex');
  const user = async (name: string) => {
    const [row] = await db.query(sql`
      INSERT INTO users (email, display_name, password_hash)
      VALUES (${`${name}-${mark}@send.test`}, ${name}, 'x') RETURNING id`);
    const id = row!.id as string;
    return { id, cookie: `${SESSION_COOKIE}=${(await createSession(id)).token}` };
  };
  const sender = await user('sender');
  const receiver = await user('receiver');
  const puller = await user('puller');
  after(async () => {
    await transfers.idle();
    await db.query(sql`DELETE FROM users WHERE id = ANY(${[sender.id, receiver.id, puller.id]})`);
    await app.close();
    await rm(storage, { recursive: true, force: true });
  });

  const call = async (
    who: { cookie: string },
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object | Buffer,
  ) => {
    const res = await app.inject({
      method,
      url,
      headers: {
        cookie: who.cookie,
        ...(Buffer.isBuffer(payload) && { 'content-type': 'application/octet-stream', 'upload-offset': '0' }),
      },
      payload,
    });
    assert.ok(res.statusCode < 300, `${method} ${url}: ${res.statusCode} ${res.body}`);
    return res.statusCode === 204 ? null : res.json();
  };
  /** A file in the sender's library, through the app's uploads. */
  const upload = async (name: string, fields: object = {}) => {
    const bytes = randomBytes(700);
    const { id } = await call(sender, 'POST', '/api/uploads', { name, size: bytes.length, ...fields });
    await call(sender, 'PUT', `/api/uploads/${id}`, bytes);
    const { created } = await call(sender, 'POST', `/api/uploads/${id}/complete`, {});
    return { versionId: created[0].id as string, bytes };
  };
  const tokenFor = async () =>
    (await call(receiver, 'POST', '/api/access-tokens', { name: `from sender ${randomBytes(2).toString('hex')}` })) as {
      id: string;
      token: string;
    };
  /** Sends, waits for the transfer to finish, and answers it. */
  const send = async (remoteId: string, body: object) => {
    const started = await call(sender, 'POST', `/api/instances/${remoteId}/send`, body);
    await transfers.idle();
    return call(sender, 'GET', `/api/transfers/${started.id}`);
  };
  /** The receiver's copy of a sender's version. */
  const copyOf = async (versionId: string) =>
    (
      await db.query(sql`
      SELECT v.id, v.rating, v.tags, v.color_label, v.import_id, p.sha256, p.storage_key, p.original_filename,
        c.name AS collection, parent.name AS parent
      FROM versions v JOIN photos p ON p.id = v.photo_id
      LEFT JOIN collections c ON c.id = p.collection_id LEFT JOIN collections parent ON parent.id = c.parent_id
      WHERE p.owner_id = ${receiver.id} AND v.origin_version = ${versionId}`)
    )[0];

  const first = await upload('DSC01001.ARW', { tags: ['Places|Sweden'], rating: 4, collection: ['2024', 'Sweden'] });
  const second = await upload('DSC01002.ARW', { label: 'green' });
  let token = await tokenFor();

  await t.test('connecting this very instance is refused', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/instances',
      headers: { cookie: sender.cookie },
      payload: { url, token: token.token },
    });
    assert.equal(res.statusCode, 400, res.body);
    assert.match(res.json().error, /this instance/);
  });

  // As if it were another one: the row connecting would have made.
  const [remote] = await db.query(sql`
    INSERT INTO remote_instances (owner_id, url, token, remote_id, remote_account)
    VALUES (${sender.id}, ${url}, ${token.token}, ${await instanceId()}, 'receiver') RETURNING id`);
  const remoteId = remote!.id as string;

  await t.test('a version goes with its original, tags, rating and collection', async () => {
    const transfer = await send(remoteId, { ids: [first.versionId] });
    assert.equal(transfer.status, 'done', JSON.stringify(transfer));
    assert.equal(transfer.created, 1);
    assert.deepEqual(transfer.failures, []);
    const copy = await copyOf(first.versionId);
    assert.ok(copy, 'the receiver has it');
    assert.deepEqual(copy.tags, ['Places|Sweden']);
    assert.equal(copy.rating, 4);
    assert.equal(copy.original_filename, 'DSC01001.ARW');
    assert.equal([copy.parent, copy.collection].join('|'), '2024|Sweden');
    // The other side shows what a transfer brought as one import.
    assert.equal(copy.import_id, transfer.id);
    // The original came along, byte for byte.
    assert.equal(copy.sha256, createHash('sha256').update(first.bytes).digest('hex'));
    const file = await store.get(originalKey(copy.storage_key));
    assert.ok(file);
    const chunks: Buffer[] = [];
    for await (const c of file) chunks.push(c as Buffer);
    assert.deepEqual(Buffer.concat(chunks), first.bytes);
  });

  await t.test('sent again unchanged, nothing goes; changed, it updates the copy', async () => {
    let transfer = await send(remoteId, { ids: [first.versionId] });
    assert.equal(transfer.unchanged, 1, JSON.stringify(transfer));
    await call(sender, 'PATCH', `/api/versions/${first.versionId}`, { rating: 2, colorLabel: 'blue' });
    transfer = await send(remoteId, { ids: [first.versionId, second.versionId] });
    assert.equal(transfer.status, 'done', JSON.stringify(transfer));
    assert.equal(transfer.updated, 1);
    assert.equal(transfer.created, 1);
    const copy = await copyOf(first.versionId);
    assert.equal(copy!.rating, 2);
    assert.equal(copy!.color_label, 'blue');
    assert.equal((await copyOf(second.versionId))!.color_label, 'green');
  });

  await t.test('a version in the trash isn’t sent', async () => {
    const third = await upload('DSC01003.ARW');
    await db.query(sql`UPDATE versions SET trashed_at = now() WHERE id = ${third.versionId}`);
    const transfer = await send(remoteId, { ids: [third.versionId] });
    assert.equal(transfer.total, 0, JSON.stringify(transfer));
    assert.equal(await copyOf(third.versionId), undefined);
  });

  await t.test('a revoked token stops the transfer; with a new one, retrying finishes it', async () => {
    const fourth = await upload('DSC01004.ARW');
    await call(receiver, 'DELETE', `/api/access-tokens/${token.id}`);
    const failed = await send(remoteId, { ids: [fourth.versionId] });
    assert.equal(failed.status, 'failed', JSON.stringify(failed));
    assert.match(failed.error, /refused the token/);
    assert.equal(failed.waiting, 1);
    assert.equal(await copyOf(fourth.versionId), undefined);

    // A new token, checked by asking the other side (the same instance, so it carries over).
    token = await tokenFor();
    await call(sender, 'PATCH', `/api/instances/${remoteId}`, { token: token.token });
    await call(sender, 'POST', `/api/transfers/${failed.id}/retry`, {});
    await transfers.idle();
    const retried = await call(sender, 'GET', `/api/transfers/${failed.id}`);
    assert.equal(retried.status, 'done', JSON.stringify(retried));
    assert.equal(retried.created, 1);
    assert.ok(await copyOf(fourth.versionId));
  });

  await t.test('settings follow each sending, removals too (roadmap 8.24)', async () => {
    const sync = async () => {
      const transfer = await send(remoteId, { ids: [first.versionId] });
      assert.equal(transfer.status, 'done', JSON.stringify(transfer));
      return transfer.extrasSent as number;
    };
    // The receiver has a tag by an old name, which the sender renamed, leaving a redirect.
    const [theirs] = await db.query(sql`SELECT id FROM versions WHERE id = (
      SELECT v.id FROM versions v JOIN photos p ON p.id = v.photo_id WHERE p.owner_id = ${receiver.id} LIMIT 1)`);
    await db.query(sql`UPDATE versions SET tags = ${['Lieux|Paris']} WHERE id = ${theirs!.id}`);
    await call(sender, 'POST', '/api/tags/batch', {
      operations: [{ op: 'rename', from: 'Places|Sweden', to: 'Lieux|Sweden', redirect: true }],
    });
    await call(sender, 'POST', '/api/tags/batch', {
      operations: [{ op: 'rename', from: 'Lieux', to: 'Places', redirect: true }],
    });
    const [preset] = await db.query(sql`
      INSERT INTO presets (owner_id, kind, module_kind, name, payload)
      VALUES (${sender.id}, 'module', 'exposure', 'Brighter', ${JSON.stringify({ version: 9, params: { ev: 0.5 } })}::jsonb)
      RETURNING id`);
    await call(sender, 'POST', '/api/tags', { tag: 'Later' });
    const [collection] = await db.query(
      sql`SELECT id FROM collections WHERE owner_id = ${sender.id} AND name = 'Sweden'`,
    );
    await call(sender, 'POST', '/api/filter-presets', {
      name: 'Sweden picks',
      query: `collection=${collection!.id}&tag=Lieux%7CSweden&rating=4`,
    });

    assert.ok((await sync()) >= 4);
    const presets = await db.query(sql`SELECT name, origin_preset FROM presets WHERE owner_id = ${receiver.id}`);
    assert.deepEqual(presets, [{ name: 'Brighter', origin_preset: preset!.id }]);
    assert.deepEqual(
      (await db.query(sql`SELECT tag FROM user_tags WHERE owner_id = ${receiver.id}`)).map((r) => r.tag),
      ['Later'],
    );
    // The redirect renamed the receiver's own tag, and stays for tags arriving later.
    assert.deepEqual((await db.query(sql`SELECT tags FROM versions WHERE id = ${theirs!.id}`))[0]!.tags, [
      'Places|Paris',
    ]);
    const redirects = await db.query(sql`
      SELECT from_tag, to_tag FROM tag_redirects WHERE owner_id = ${receiver.id} ORDER BY from_tag`);
    assert.deepEqual(redirects, [{ from_tag: 'Lieux', to_tag: 'Places' }]);
    // The saved search finds the receiver's own collection, its tag redirected.
    const [search] = await db.query(sql`SELECT query FROM filter_presets WHERE owner_id = ${receiver.id}`);
    const [theirCollection] = await db.query(sql`
      SELECT c.id FROM collections c JOIN collections p ON p.id = c.parent_id
      WHERE c.owner_id = ${receiver.id} AND c.name = 'Sweden' AND p.name = '2024'`);
    const sorted = (q: string) => [...new URLSearchParams(q)].sort().join('&');
    assert.equal(sorted(search!.query), sorted(`collection=${theirCollection!.id}&tag=Places%7CSweden&rating=4`));

    // Unchanged: nothing more. Removed here: removed there.
    assert.equal(await sync(), 0);
    await call(sender, 'DELETE', `/api/presets/${preset!.id}`);
    await call(sender, 'DELETE', '/api/tags/redirects?from=Lieux');
    assert.equal(await sync(), 2);
    assert.deepEqual(await db.query(sql`SELECT 1 FROM presets WHERE owner_id = ${receiver.id}`), []);
    assert.deepEqual(await db.query(sql`SELECT 1 FROM tag_redirects WHERE owner_id = ${receiver.id}`), []);

    // Turned off for this connection: no longer sent.
    await call(sender, 'PATCH', `/api/instances/${remoteId}`, { sync: ['presets', 'luts'] });
    await call(sender, 'POST', '/api/tags', { tag: 'Even later' });
    assert.equal(await sync(), 0);
  });

  await t.test('pulling: what changed there comes here, merged as a sending (roadmap 8.24)', async () => {
    const made = (await call(sender, 'POST', '/api/access-tokens', {
      name: 'for the laptop',
      scopes: ['pull', 'transfer'],
    })) as { token: string };
    // A pull token can't add, a transfer token can't read.
    const asToken = (token: string, method: 'GET' | 'POST', path: string) =>
      app.inject({
        method,
        url: path,
        headers: { authorization: `Bearer ${token}` },
        payload: method === 'POST' ? {} : undefined,
      });
    const pullOnly = (await call(sender, 'POST', '/api/access-tokens', { name: 'pull only', scopes: ['pull'] })) as {
      token: string;
    };
    assert.equal((await asToken(pullOnly.token, 'POST', '/api/transfer/check')).statusCode, 401);
    assert.equal((await asToken(token.token, 'GET', `/api/transfer/pull/settings`)).statusCode, 401);

    const [row] = await db.query(sql`
      INSERT INTO remote_instances (owner_id, url, token, remote_id, remote_account, can)
      VALUES (${puller.id}, ${url}, ${made.token}, ${await instanceId()}, 'sender', '{transfer,pull}') RETURNING id`);
    const pullId = row!.id as string;
    const pull = async () => {
      const started = await call(puller, 'POST', `/api/instances/${pullId}/pull`, {});
      await transfers.idle();
      const done = await call(puller, 'GET', `/api/transfers/${started.id}`);
      assert.equal(done.status, 'done', JSON.stringify(done));
      return done;
    };
    const pulled = async (versionId: string) =>
      (
        await db.query(sql`
        SELECT v.id, v.rating, v.tags, v.trashed_at, v.trashed_via, p.sha256 FROM versions v JOIN photos p ON p.id = v.photo_id
        WHERE p.owner_id = ${puller.id} AND v.origin_version = ${versionId}`)
      )[0];
    const [{ n: live }] = await db.query(sql`
      SELECT count(*)::int AS n FROM versions v JOIN photos p ON p.id = v.photo_id
      WHERE p.owner_id = ${sender.id} AND v.trashed_at IS NULL`);

    let done = await pull();
    assert.equal(done.direction, 'pull');
    assert.equal(done.created, live);
    const copy = await pulled(first.versionId);
    assert.equal(copy.sha256, createHash('sha256').update(first.bytes).digest('hex'));
    assert.equal(copy.rating, 2);
    // Its settings came too.
    const tags = (await db.query(sql`SELECT tag FROM user_tags WHERE owner_id = ${puller.id}`)).map((r) => r.tag);
    assert.ok(tags.includes('Later'), JSON.stringify(tags));

    // Nothing changed: nothing comes. A change there comes, merged with one made here.
    done = await pull();
    assert.equal(done.total, 0, JSON.stringify(done));
    await call(puller, 'PATCH', `/api/versions/${copy.id}`, { tags: [...copy.tags, 'Laptop'] });
    await call(sender, 'PATCH', `/api/versions/${first.versionId}`, { rating: 5 });
    done = await pull();
    assert.equal(done.updated, 1, JSON.stringify(done));
    const merged = await pulled(first.versionId);
    assert.equal(merged.rating, 5);
    assert.ok(merged.tags.includes('Laptop'), JSON.stringify(merged.tags));

    // Kept in step: a round pulls, then sends what changed here (and nothing it just pulled).
    await call(puller, 'PATCH', `/api/instances/${pullId}`, {
      link: true,
      sync: ['presets', 'luts', 'tags', 'searches', 'trash'],
    });
    await transfers.idle();
    await call(puller, 'PATCH', `/api/versions/${copy.id}`, { colorLabel: 'purple' });
    const round = await call(puller, 'POST', `/api/instances/${pullId}/sync`, {});
    await transfers.idle();
    const results = await Promise.all(
      round.transfers.map((x: { id: string }) => call(puller, 'GET', `/api/transfers/${x.id}`)),
    );
    const sent = results.find((x) => x.direction === 'send');
    assert.equal(sent.status, 'done', JSON.stringify(sent));
    assert.equal(sent.updated, 1, JSON.stringify(sent));
    const [home] = await db.query(sql`SELECT color_label, rating, tags FROM versions WHERE id = ${first.versionId}`);
    assert.equal(home!.color_label, 'purple');
    // The sender's rating stayed; the tag added on the laptop went home too.
    assert.equal(home!.rating, 5);
    assert.ok(home!.tags.includes('Laptop'));
    const [instance] = await call(puller, 'GET', '/api/instances').then((r) =>
      r.instances.filter((i: { id: string }) => i.id === pullId),
    );
    assert.ok(instance.linkedAt, JSON.stringify(instance));

    // Trash follows (as asked): there to the trash, here too.
    await call(sender, 'POST', '/api/versions/delete', { ids: [second.versionId] });
    await call(puller, 'POST', `/api/instances/${pullId}/sync`, {});
    await transfers.idle();
    const gone = await pulled(second.versionId);
    assert.ok(gone.trashed_at, JSON.stringify(gone));
    assert.equal(gone.trashed_via, 'instance');
  });

  await t.test('another user’s instance and transfers are not found', async () => {
    const [transfer] = await db.query(sql`SELECT id FROM transfers WHERE owner_id = ${sender.id} LIMIT 1`);
    for (const [method, path] of [
      ['POST', `/api/instances/${remoteId}/send`],
      ['GET', `/api/transfers/${transfer!.id}`],
      ['POST', `/api/transfers/${transfer!.id}/retry`],
    ] as const) {
      const res = await app.inject({
        method,
        url: path,
        headers: { cookie: receiver.cookie },
        payload: method === 'POST' ? { ids: [first.versionId] } : undefined,
      });
      assert.equal(res.statusCode, 404, `${method} ${path}: ${res.body}`);
    }
  });
});
