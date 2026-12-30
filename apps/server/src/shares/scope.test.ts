/**
 * Nothing outside a share leaks to its audience (roadmap 8.18): every route of a shared
 * library is called, for an account it's shared with and through a link, on a library
 * with photos outside the share, in the trash and with a location, and nothing of
 * those may come back. Needs a database: `TEST_DATABASE_URL` (CI starts one), migrated
 * here first; skipped without it. Its rows are its own users', deleted at the end, so
 * the development database does too:
 * `TEST_DATABASE_URL=postgres://rawtisserie:rawtisserie@localhost:5433/rawtisserie npm test -w @rawtisserie/server`.
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, test } from 'node:test';

const { TEST_DATABASE_URL } = process.env;
// Read by `config.databaseUrl` on first use (the imports below come after).
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

/** Every route of a shared library the test calls, by `METHOD path`: a new one must be added here. */
const COVERED = [
  'GET /api/shared/:key',
  'GET /api/shared/:key/versions',
  'GET /api/shared/:key/versions/position',
  'GET /api/shared/:key/versions/facets',
  'GET /api/shared/:key/collections',
  'GET /api/shared/:key/versions/:id',
  'GET /api/shared/:key/versions/:id/render/:size',
  'GET /api/shared/:key/versions/:id/sky',
  'GET /api/shared/:key/versions/:id/zoom',
  'GET /api/shared/:key/versions/:id/focus',
  'GET /api/shared/:key/versions/:id/depth',
  'GET /api/shared/:key/versions/:id/zoom/:level/:col/:row',
  'GET /api/shared/:key/photos/:id/original',
  'GET /api/shared/:key/photos/:id/fast',
  'GET /api/shared/:key/photos/:id/denoised',
  'GET /api/shared/:key/originals/:sha256',
  'GET /api/shared/:key/originals/:sha256/fast',
  'GET /api/shared/:key/luts/:lutId/data',
];

test(
  'a shared library shows nothing outside the share',
  { skip: !TEST_DATABASE_URL && 'no TEST_DATABASE_URL' },
  async (t) => {
    const { buildApp } = await import('../app.ts');
    const { db, sql } = await import('../db.ts');
    const { migrate } = await import('../migrate.ts');
    await migrate(db);
    const { createSession, SESSION_COOKIE } = await import('../auth/sessions.ts');
    const { storage } = await import('../storage/index.ts');
    const { originalKey, renderKey } = await import('../photos/storage.ts');
    const { fastKey } = await import('../photos/fast.ts');
    const { keptKey } = await import('../photos/keptDenoise.ts');
    const DENOISE_KEY = 'denoise-quarter-multi-v1/n1/r1g1b1';
    const { declared } = await import('../mcp/exposure.ts');

    const { app } = await buildApp();
    const tag = randomBytes(4).toString('hex');
    const user = async (name: string) => {
      const [row] = await db.query(sql`
      INSERT INTO users (email, display_name, password_hash)
      VALUES (${`${name}-${tag}@share.test`}, ${name}, 'x') RETURNING id`);
      return { id: row!.id as string, cookie: `${SESSION_COOKIE}=${(await createSession(row!.id as string)).token}` };
    };
    const owner = await user('owner');
    const viewer = await user('viewer');
    const stranger = await user('stranger');
    const files: string[] = [];
    after(async () => {
      await db.query(sql`DELETE FROM users WHERE email LIKE ${`%-${tag}@share.test`}`);
      await Promise.all(files.map((k) => storage.delete(k).catch(() => {})));
      await app.close();
    });

    // The owner's library: a shared collection (a photo with a location and a sub-collection's
    // photo), a version of it in the trash, and a private collection whose photo must never show.
    const collection = async (name: string, parent: string | null = null) =>
      (
        await db.query(sql`
        INSERT INTO collections (owner_id, parent_id, name) VALUES (${owner.id}, ${parent}, ${name}) RETURNING id`)
      )[0]!.id as string;
    const shared = await collection(`Shared-${tag}`);
    const sub = await collection(`Sub-${tag}`, shared);
    const hidden = await collection(`Hidden-${tag}`);
    const photo = async (o: {
      name: string;
      collection: string;
      camera: string;
      tags: string[];
      trashed?: boolean;
    }) => {
      const sha = randomBytes(32).toString('hex');
      const [p] = await db.query(sql`
      INSERT INTO photos (owner_id, original_filename, storage_key, file_size, sha256, camera_model, lens,
        collection_id, gps_latitude, gps_longitude, exif)
      VALUES (${owner.id}, ${o.name}, ${`share-test/${sha}`}, 4, ${sha}, ${o.camera}, ${`${o.camera} lens`},
        ${o.collection}, 48.8566137, 2.3522219, ${JSON.stringify({ gpsLatitude: 48.8566137, gpsLongitude: 2.3522219, gpsAltitude: 30 })})
      RETURNING id`);
      const [v] = await db.query(sql`
      INSERT INTO versions (photo_id, tags, render_status, render_version, trashed_at)
      VALUES (${p!.id}, ${o.tags}, 'ready', 1, ${o.trashed ? new Date() : null}) RETURNING id`);
      // A fast copy made already (any bytes): a photo out of the share must 404 all the same.
      for (const key of [
        originalKey(`share-test/${sha}`),
        renderKey(v!.id as string, 'thumb', 'avif'),
        fastKey(`share-test/${sha}`),
      ]) {
        await storage.put(key, new Uint8Array([1, 2, 3, 4]));
        files.push(key);
      }
      // A kept raw denoise (roadmap 3.12; any bytes).
      await storage.put(keptKey(p!.id as string), new Uint8Array([5, 6]));
      files.push(keptKey(p!.id as string));
      await db.query(sql`INSERT INTO kept_denoise (photo_id, key, size) VALUES (${p!.id}, ${DENOISE_KEY}, 2)`);
      return { photoId: p!.id as string, versionId: v!.id as string, sha };
    };
    const inside = await photo({
      name: `in-${tag}.ARW`,
      collection: shared,
      camera: 'SharedCam',
      tags: ['People|Alice'],
    });
    const below = await photo({ name: `below-${tag}.ARW`, collection: sub, camera: 'SharedCam', tags: ['Places'] });
    const outside = await photo({ name: `out-${tag}.ARW`, collection: hidden, camera: 'HiddenCam', tags: ['Secret'] });
    const trashed = await photo({
      name: `trashed-${tag}.ARW`,
      collection: shared,
      camera: 'TrashedCam',
      tags: ['Binned'],
      trashed: true,
    });
    // Two LUTs of the owner's: one the shared photo's recipe uses, one only the outside photo's.
    const { uploadedLutKey } = await import('../luts/files.ts');
    const usedLut = async (version: string) => {
      const id = randomBytes(32).toString('hex');
      await db.query(sql`INSERT INTO luts (id, size, bit_depth, file_size) VALUES (${id}, 2, 8, 4)`);
      await db.query(
        sql`INSERT INTO user_luts (owner_id, lut_id, name) VALUES (${owner.id}, ${id}, ${`lut-${id.slice(0, 8)}`})`,
      );
      const recipe = {
        version: 8,
        modules: [{ id: 'lut', kind: 'lut', enabled: true, params: { lut: { id, name: 'x' } } }],
      };
      await db.query(sql`
      INSERT INTO history_entries (version_id, seq, label, recipe) VALUES (${version}, 1, 'LUT', ${JSON.stringify(recipe)})`);
      await db.query(sql`UPDATE versions SET history_end = 1 WHERE id = ${version}`);
      await storage.put(uploadedLutKey(id), new Uint8Array([1, 2, 3, 4]));
      files.push(uploadedLutKey(id));
      luts.push(id);
      return id;
    };
    const luts: string[] = [];
    after(async () => {
      await db.query(sql`DELETE FROM luts WHERE id = ANY(${luts})`);
      await db.dispose();
    });
    const sharedLut = await usedLut(inside.versionId);
    const lut = await usedLut(outside.versionId);
    // The shared photo was developed further: its LUT is only in its history now, which
    // a share gives whole. And it's curated: none of it shows unless the share says so.
    await db.query(sql`
      INSERT INTO history_entries (version_id, seq, label, recipe)
      VALUES (${inside.versionId}, 2, 'No LUT', ${JSON.stringify({ version: 8, modules: [] })})`);
    await db.query(sql`
      UPDATE versions SET history_end = 2, rating = 4, flag = 'picked', color_label = 'red'
      WHERE id = ${inside.versionId}`);

    const as = (cookie?: string) => (method: 'GET' | 'POST' | 'DELETE' | 'PATCH', url: string, payload?: object) =>
      app.inject({ method, url, payload, headers: cookie ? { cookie } : {} });
    const ownerApi = as(owner.cookie);

    // The owner's own facets list their imports (a share's never do, below): an import
    // query that fails takes the whole sidebar with it.
    const importId = randomUUID();
    await db.query(sql`INSERT INTO imports (owner_id, id, agent_name) VALUES (${owner.id}, ${importId}, 'Agent')`);
    await db.query(sql`UPDATE versions SET import_id = ${importId} WHERE id = ${inside.versionId}`);
    const ownFacets = await ownerApi('GET', '/api/versions/facets');
    assert.equal(ownFacets.statusCode, 200, ownFacets.body);
    assert.deepEqual(
      ownFacets.json().imports.map((i: { value: string; count: number; agent: string }) => [i.value, i.count, i.agent]),
      [[importId, 1, 'Agent']],
    );

    const made = await ownerApi('POST', '/api/shares', {
      name: 'Holiday',
      target: { filter: `collection=${shared}&sort=capturedAsc`, except: [] },
    });
    assert.equal(made.statusCode, 201, made.body);
    const share = made.json() as { id: string; photos: number; query: string };
    assert.equal(share.photos, 2, 'the collection and the one under it, not the trash');
    assert.equal(
      (await ownerApi('POST', `/api/shares/${share.id}/members`, { email: `viewer-${tag}@share.test` })).statusCode,
      201,
    );
    const link = (await ownerApi('POST', `/api/shares/${share.id}/links`, { label: 'Family' })).json() as {
      token: string;
    };

    await t.test('a photo’s info panel lists the shares that show it, for its owner only', async () => {
      const of = async (call: ReturnType<typeof as>, version: string) => {
        const res = await call('GET', `/api/versions/${version}/shares`);
        assert.equal(res.statusCode, 200, res.body);
        return res.json().shares as { id: string; name: string; accounts: number; links: number }[];
      };
      assert.deepEqual(await of(ownerApi, inside.versionId), [
        { id: share.id, name: 'Holiday', accounts: 1, links: 1 },
      ]);
      assert.deepEqual(await of(ownerApi, below.versionId), [{ id: share.id, name: 'Holiday', accounts: 1, links: 1 }]);
      assert.deepEqual(await of(ownerApi, outside.versionId), []);
      assert.deepEqual(await of(ownerApi, trashed.versionId), [], 'the trash leaves the share');
      assert.deepEqual(await of(as(viewer.cookie), inside.versionId), [], 'not to its audience');
      assert.equal((await as()('GET', `/api/versions/${inside.versionId}/shares`)).statusCode, 401);
    });

    const forbidden = [
      outside.versionId,
      outside.photoId,
      outside.sha,
      lut,
      trashed.versionId,
      'HiddenCam',
      'Secret',
      'Binned',
      'TrashedCam',
      `Hidden-${tag}`,
      '48.8566137',
      '2.3522219',
    ];
    const noLeak = (what: string, body: string) => {
      for (const f of forbidden) assert.ok(!body.includes(f), `${what} gives away ${f}: ${body.slice(0, 500)}`);
    };

    const audiences = [
      { who: 'an account', key: share.id, call: as(viewer.cookie) },
      { who: 'a link', key: link.token, call: as() },
    ];
    for (const { who, key, call } of audiences) {
      await t.test(who, async () => {
        const base = `/api/shared/${key}`;
        const get = async (url: string, status = 200) => {
          const res = await call('GET', url);
          assert.equal(res.statusCode, status, `${url}: ${res.body}`);
          if (res.headers['content-type']?.toString().includes('json')) noLeak(url, res.body);
          return res;
        };
        const info = (await get(base)).json();
        assert.equal(info.name, 'Holiday');
        assert.equal(info.ownerName, 'owner');

        const page = (await get(`${base}/versions?sort=capturedAsc`)).json();
        assert.deepEqual(
          page.versions.map((v: { id: string }) => v.id).sort(),
          [inside.versionId, below.versionId].sort(),
        );
        assert.ok(page.versions.every((v: { thumbUrl: string }) => v.thumbUrl.startsWith(base)));
        // The viewer's filters go on top of the share's, never past them.
        const asked = (await get(`${base}/versions?collection=${hidden}`)).json();
        assert.ok(!asked.versions.some((v: { id: string }) => v.id === outside.versionId));
        assert.equal((await get(`${base}/versions?id=${outside.versionId}`)).json().total, 0);

        assert.equal((await get(`${base}/versions/position?version=${outside.versionId}`)).json().index, null);
        assert.notEqual((await get(`${base}/versions/position?version=${inside.versionId}`)).json().index, null);

        const facets = (await get(`${base}/versions/facets`)).json();
        assert.equal(facets.ranges.total, 2);
        assert.deepEqual(facets.imports, []);
        assert.deepEqual(
          facets.cameras.map((c: { value: string }) => c.value),
          ['SharedCam'],
        );

        // Its metadata hidden (a share's default): none of it shows, and nothing filters,
        // searches or sorts by it (the share's own filter by collection still holds).
        const metadata = ['People|Alice', 'Places', `Shared-${tag}`, `Sub-${tag}`, 'picked', '"red"'];
        const unfiled = async (url: string) => {
          const body = (await get(url)).body;
          for (const m of metadata) assert.ok(!body.includes(m), `${url} gives away ${m}: ${body.slice(0, 500)}`);
          return JSON.parse(body);
        };
        const listed = await unfiled(`${base}/versions?sort=ratingDesc`);
        assert.ok(listed.versions.every((v: { rating: number }) => v.rating === 0));
        assert.deepEqual(await unfiled(`${base}/collections`), []);
        const blind = await unfiled(`${base}/versions/facets`);
        assert.deepEqual([blind.tags, blind.ratings, blind.collections, blind.ranges.untagged], [[], [], [], 0]);
        assert.equal((await unfiled(`${base}/versions?tag=People`)).total, 2, 'its filter by tag is left out');
        assert.equal((await unfiled(`${base}/versions?flag=picked`)).total, 2, 'its filter by flag is left out');
        assert.equal((await unfiled(`${base}/versions?q=Alice`)).total, 0, 'its search reads no tags');
        assert.equal((await unfiled(`${base}/versions?q=Sub-${tag}`)).total, 0, 'nor collections');
        await unfiled(`${base}/versions/${inside.versionId}`);

        // Shown, it's all there.
        await ownerApi('PATCH', `/api/shares/${share.id}`, { showMetadata: true });
        assert.equal((await get(base)).json().showMetadata, true);
        const collections = (await get(`${base}/collections`)).json();
        assert.deepEqual(collections.map((c: { id: string }) => c.id).sort(), [shared, sub].sort());
        assert.equal((await get(`${base}/versions?tag=People`)).json().total, 1);
        assert.equal((await get(`${base}/versions?collection=${hidden}`)).json().total, 0, 'never past the share');
        assert.equal((await get(`${base}/versions?q=Alice`)).json().total, 1);
        const search = async (q: string) => (await get(`${base}/versions?q=${q}`)).json().total;
        assert.equal(await search(`Shared-${tag}`), 2, 'a collection finds the photos under it too');
        assert.equal(await search(`Sub-${tag}`), 1);
        assert.equal(await search(`Hidden-${tag}`), 0, 'never past the share');
        const curated = (await get(`${base}/versions/${inside.versionId}`)).json();
        assert.deepEqual(
          [curated.tags, curated.rating, curated.flag, curated.colorLabel, curated.collectionId],
          [['People|Alice'], 4, 'picked', 'red', shared],
        );
        await ownerApi('PATCH', `/api/shares/${share.id}`, { showMetadata: false });

        const detail = (await get(`${base}/versions/${inside.versionId}`)).json();
        assert.equal(detail.gpsLatitude, null);
        assert.equal(detail.exif.gpsLatitude, null);
        // Its whole history, as stored.
        assert.deepEqual(
          detail.history.map((h: { seq: number; label: string }) => [h.seq, h.label]),
          [
            [1, 'LUT'],
            [2, 'No LUT'],
          ],
        );
        assert.equal(detail.historyEnd, 2);
        await get(`${base}/versions/${outside.versionId}`, 404);
        await get(`${base}/versions/${trashed.versionId}`, 404);

        await get(`${base}/versions/${inside.versionId}/render/thumb`);
        await get(`${base}/versions/${outside.versionId}/render/thumb`, 404);
        await get(`${base}/versions/${trashed.versionId}/render/thumb`, 404);
        // Zoom levels need a render; out of the share, they're never asked of the renderer.
        await get(`${base}/versions/${outside.versionId}/zoom`, 404);
        await get(`${base}/versions/${outside.versionId}/zoom/0/0/0`, 404);
        await get(`${base}/versions/${outside.versionId}/focus`, 404);
        await get(`${base}/versions/${outside.versionId}/depth`, 404);
        await get(`${base}/versions/${outside.versionId}/sky`, 404);

        // Originals: refused while the share doesn't give them, then only those in it.
        await get(`${base}/photos/${inside.photoId}/original`, 403);
        await get(`${base}/photos/${inside.photoId}/fast`, 403);
        await get(`${base}/photos/${inside.photoId}/denoised?key=${encodeURIComponent(DENOISE_KEY)}`, 403);
        await get(`${base}/originals/${inside.sha}/fast`, 403);
        await ownerApi('PATCH', `/api/shares/${share.id}`, { allowOriginals: true });
        await get(`${base}/photos/${inside.photoId}/original`);
        await get(`${base}/photos/${outside.photoId}/original`, 404);
        await get(`${base}/photos/${inside.photoId}/fast`);
        await get(`${base}/photos/${outside.photoId}/fast`, 404);
        await get(`${base}/photos/${inside.photoId}/denoised?key=${encodeURIComponent(DENOISE_KEY)}`);
        await get(`${base}/photos/${outside.photoId}/denoised?key=${encodeURIComponent(DENOISE_KEY)}`, 404);
        await get(`${base}/photos/${trashed.photoId}/denoised?key=${encodeURIComponent(DENOISE_KEY)}`, 404);
        await get(`${base}/originals/${inside.sha}`);
        await get(`${base}/originals/${outside.sha}`, 404);
        await get(`${base}/originals/${trashed.sha}`, 404);
        await get(`${base}/originals/${inside.sha}/fast`);
        await get(`${base}/originals/${outside.sha}/fast`, 404);
        await get(`${base}/originals/${trashed.sha}/fast`, 404);
        await ownerApi('PATCH', `/api/shares/${share.id}`, { allowOriginals: false });

        await get(`${base}/luts/${sharedLut}/data`);
        await get(`${base}/luts/${lut}/data`, 404);
      });
    }

    await t.test('only its audience opens it', async () => {
      assert.equal((await as(stranger.cookie)('GET', `/api/shared/${share.id}`)).statusCode, 404);
      assert.equal((await as()('GET', `/api/shared/${share.id}`)).statusCode, 401);
      assert.equal((await as()('GET', `/api/shared/${randomBytes(32).toString('base64url')}`)).statusCode, 404);
      assert.equal((await as(viewer.cookie)('GET', `/api/shared/${randomUUID()}/versions`)).statusCode, 404);
      // Nor can they change anything of the owner's.
      assert.equal((await as(viewer.cookie)('PATCH', `/api/shares/${share.id}`, { name: 'Mine' })).statusCode, 404);
      assert.equal((await as(viewer.cookie)('POST', `/api/shares/${share.id}/links`, {})).statusCode, 404);
    });

    await t.test('its owner changes its filters', async () => {
      const res = await ownerApi('PATCH', `/api/shares/${share.id}`, { query: `collection=${hidden}&sort=filename` });
      assert.equal(res.statusCode, 200, res.body);
      assert.equal(res.json().query, `collection=${hidden}`, 'the sort left out');
      const page = (await as(viewer.cookie)('GET', `/api/shared/${share.id}/versions`)).json();
      assert.deepEqual(
        page.versions.map((v: { id: string }) => v.id),
        [outside.versionId],
      );
      assert.equal((await ownerApi('PATCH', `/api/shares/${share.id}`, { query: 'rating=9' })).statusCode, 400);
    });

    await t.test('a revoked link and a deleted share stop working', async () => {
      const { members } = (await ownerApi('GET', '/api/shares')).json().shares[0];
      const linkMember = members.find((m: { kind: string }) => m.kind === 'link');
      assert.equal((await ownerApi('DELETE', `/api/shares/${share.id}/members/${linkMember.id}`)).statusCode, 200);
      assert.equal((await as()('GET', `/api/shared/${link.token}`)).statusCode, 404);
      assert.equal((await ownerApi('DELETE', `/api/shares/${share.id}`)).statusCode, 200);
      assert.equal((await as(viewer.cookie)('GET', `/api/shared/${share.id}`)).statusCode, 404);
    });

    await t.test('every route of a shared library is covered here', () => {
      const routes = [...declared.keys()].filter((r) => r.includes('/api/shared/:key'));
      assert.deepEqual(routes.sort(), [...COVERED].sort());
    });
  },
);
