/**
 * Exports rendered on the server (roadmap M6, server exports): a golden RAW exported by
 * an admin through the agents' tool and the app's routes, its file downloaded signed in
 * and by its address, then deleted and swept. Needs a database (`TEST_DATABASE_URL`, see
 * `shares/scope.test.ts`) and the golden RAWs (`scripts/fetch-golden-raws.sh`); its rows
 * are its own users', deleted at the end, and its files in a folder of its own.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import type { Photo, ServerExport, ServerExportCreated } from '@rawtisserie/api';
import sharp from 'sharp';

const { TEST_DATABASE_URL } = process.env;
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;
const RAW = new URL('../../../../crates/pipeline/tests/golden/raws/canon-eos-r6.cr3', import.meta.url);

type Handler = (args: unknown) => Promise<CallToolResult>;

/** The mean difference of each pixel's lightness with its right and lower neighbours: noise, mostly. */
async function grain(image: Buffer): Promise<number> {
  const { data, info } = await sharp(image).greyscale().raw().toBuffer({ resolveWithObject: true });
  let sum = 0;
  for (let y = 0; y + 1 < info.height; y++)
    for (let x = 0; x + 1 < info.width; x++) {
      const i = y * info.width + x;
      sum += Math.abs(data[i]! - data[i + 1]!) + Math.abs(data[i]! - data[i + info.width]!);
    }
  return sum / ((info.width - 1) * (info.height - 1));
}

test(
  'exports rendered on the server',
  { skip: (!TEST_DATABASE_URL && 'no TEST_DATABASE_URL') || (!existsSync(RAW) && 'no golden RAWs') },
  async (t) => {
    const storage = await mkdtemp(path.join(tmpdir(), 'server-export-test-'));
    process.env.STORAGE_DIR = storage;
    process.env.LOG_LEVEL ??= 'error';
    const { buildApp } = await import('../app.ts');
    const { db, sql, users } = await import('../db.ts');
    const { migrate } = await import('../migrate.ts');
    await migrate(db);
    const { toSessionUser } = await import('../auth/sessions.ts');
    const { AS_USER_HEADER, asUser } = await import('../auth/routes.ts');
    const { Api } = await import('../mcp/api.ts');
    const { registerTools } = await import('../mcp/tools.ts');
    const { app, exports, renderQueue } = await buildApp();

    const mark = randomBytes(4).toString('hex');
    const [admin] = await users(db).insert({
      email: `admin-${mark}@exports.test`,
      display_name: 'Admin',
      password_hash: 'x',
      is_admin: true,
    });
    const [other] = await users(db).insert({
      email: `user-${mark}@exports.test`,
      display_name: 'User',
      password_hash: 'x',
    });
    after(async () => {
      await exports.idle();
      await renderQueue.stop();
      await db.query(sql`DELETE FROM users WHERE id = ANY(${[admin!.id, other!.id]}::uuid[])`);
      await app.close();
      await rm(storage, { recursive: true, force: true });
    });
    const api = new Api(app, toSessionUser(admin!), 'Test agent');
    const as = (row: typeof admin) => ({ [AS_USER_HEADER]: asUser(toSessionUser(row!), null) });

    // The RAW file, through the app's uploads.
    const bytes = await readFile(RAW);
    const { id: upload } = await api.post<{ id: string }>('/api/uploads', { name: 'IMG_0001.CR3', size: bytes.length });
    const put = await app.inject({
      method: 'PUT',
      url: `/api/uploads/${upload}`,
      headers: { 'content-type': 'application/octet-stream', 'upload-offset': '0', ...as(admin) },
      payload: bytes,
    });
    assert.ok(put.statusCode < 300, put.body);
    const { created } = await api.post<{ created: Photo[] }>(`/api/uploads/${upload}/complete`);
    const version = created[0]!.id;

    await t.test('only admins export on the server, and agents without the tool otherwise', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/exports',
        headers: as(other),
        payload: { target: { ids: [version] }, settings: {} },
      });
      assert.equal(res.statusCode, 403);
      const names = new Set<string>();
      const server = { registerTool: (name: string) => names.add(name) } as unknown as McpServer;
      registerTools(server, new Api(app, toSessionUser(other!)), ['read'], 'Test agent', 'https://example.test');
      assert.ok(!names.has('export_photos'));
    });

    let exported: { id: string; files: { url: string; status: string; name: string }[] };
    await t.test('export_photos makes a 4:5 framed JPEG, at the size asked, downloadable by its address', async () => {
      const handlers = new Map<string, Handler>();
      const server = {
        registerTool: (name: string, _: unknown, h: Handler) => handlers.set(name, h),
      } as unknown as McpServer;
      registerTools(server, api, ['read'], 'Test agent', 'https://example.test');
      const result = await handlers.get('export_photos')!({
        target: { ids: [version] },
        size: { longEdge: 600 },
        frame: { border: 0.05, aspect: '4:5' },
        filename: '{name}-social',
      });
      const text = (result.content[0] as { text: string }).text;
      assert.ok(!result.isError, text);
      exported = JSON.parse(text);
      await exports.idle();
      const followed = JSON.parse(
        ((await handlers.get('get_export')!({ id: exported.id })).content[0] as { text: string }).text,
      );
      assert.equal(followed.status, 'done');
      assert.equal(followed.files[0].status, 'done', followed.files[0].error);
      assert.equal(exported.files[0]!.name, 'IMG_0001-social.jpg');
      const url = new URL(exported.files[0]!.url);
      assert.equal(url.origin, 'https://example.test');
      // Signed out: the address authorises.
      const file = await app.inject({ method: 'GET', url: url.pathname });
      assert.equal(file.statusCode, 200, file.body);
      assert.equal(file.headers['content-type'], 'image/jpeg');
      assert.match(String(file.headers['content-disposition']), /IMG_0001-social\.jpg/);
      const { width, height, format } = await sharp(file.rawPayload).metadata();
      assert.equal(format, 'jpeg');
      assert.equal(Math.max(width, height), 600);
      assert.ok(Math.abs(width / height - 4 / 5) < 0.01, `${width} × ${height}`);
      // A made-up address finds nothing.
      const wrong = await app.inject({ method: 'GET', url: `/api/export-links/${'x'.repeat(43)}/0` });
      assert.equal(wrong.statusCode, 404);
      // The export says the agent asked for it.
      const [row] = await db.query(sql`SELECT agent_name FROM exports WHERE id = ${exported.id}`);
      assert.equal(row!.agent_name, 'Test agent');
    });

    await t.test('the app lists it and downloads it signed in; others can’t', async () => {
      const list = await api.get<ServerExport[]>('/api/exports');
      assert.deepEqual(
        list.map((e) => e.id),
        [exported.id],
      );
      const file = await app.inject({ method: 'GET', url: `/api/exports/${exported.id}/files/0`, headers: as(admin) });
      assert.equal(file.statusCode, 200);
      const theirs = await app.inject({ method: 'GET', url: `/api/exports/${exported.id}`, headers: as(other) });
      assert.equal(theirs.statusCode, 403);
    });

    await t.test('raw denoise made by an export is kept, read by the next and by previews', async (t) => {
      const { config } = await import('../config.ts');
      if (!existsSync(path.join(config.denoiseModelsDir, 'denoise-quarter-multi-v1.anselnn')))
        return t.skip('no denoise models');
      const handlers = new Map<string, Handler>();
      const server = {
        registerTool: (name: string, _: unknown, h: Handler) => handlers.set(name, h),
      } as unknown as McpServer;
      registerTools(server, api, ['read', 'edit'], 'Test agent', 'https://example.test');
      // Edited once rendered: its first render reads what its starting recipe needs.
      const renderVersion = async () =>
        (await db.query(sql`SELECT render_version FROM versions WHERE id = ${version}`))[0]!.render_version as number;
      /** Waits for a render after the `after`th (and the queue to have nothing for the version). */
      const rendered = async (after: number) => {
        for (let waited = 0; (await renderVersion()) <= after; waited += 200) {
          assert.ok(waited < 300_000, 'never rendered');
          await new Promise((r) => setTimeout(r, 200));
        }
      };
      const preview = () => readFile(path.join(storage, 'renders', version.slice(0, 2), `${version}-preview.avif`));
      renderQueue.start();
      let renders = await renderVersion();
      renderQueue.enqueue(version);
      await rendered(renders);
      renders = await renderVersion();
      const set = await handlers.get('set_module')!({
        id: version,
        module: 'rawDenoise',
        enabled: true,
        params: { model: { version: 1, size: 'quarter', variant: 'multi' } },
      });
      assert.ok(!set.isError, (set.content[0] as { text: string }).text);
      // Its preview, with nothing kept yet: as noisy as the photo.
      await rendered(renders);
      renders = await renderVersion();
      const noisy = await preview();
      // And at 100 %, in the zoom worker (which keeps the RAW decoded between views).
      const view = async () => {
        const res = await app.inject({
          method: 'POST',
          url: `/api/versions/${version}/view`,
          headers: as(admin),
          payload: { size: 600, region: [0.45, 0.45, 0.55, 0.55] },
        });
        assert.equal(res.statusCode, 200, res.body);
        return grain(res.rawPayload);
      };
      const noisyView = await view();
      const exportOnce = async () => {
        const made = await api.post<ServerExportCreated>('/api/exports', {
          target: { ids: [version] },
          settings: { size: { mode: 'longEdge', longEdge: 200 } },
        });
        await exports.idle();
        const [item] = await db.query(sql`SELECT status, error FROM export_items WHERE export_id = ${made.export.id}`);
        assert.equal(item!.status, 'done', item!.error);
      };
      await exportOnce();
      const photoId = created[0]!.photoId;
      const [kept] = await db.query(sql`SELECT key, size, created_at FROM kept_denoise WHERE photo_id = ${photoId}`);
      assert.match(kept!.key, /^denoise-quarter-multi-v1\//);
      assert.ok(kept!.size < bytes.length, `${kept!.size} B kept, the RAW file ${bytes.length}`);
      assert.ok(existsSync(path.join(storage, 'denoised', photoId)));
      // Its previews are rendered again with it (the same recipe renders the same bytes otherwise).
      await rendered(renders);
      assert.notDeepEqual(await preview(), noisy);
      // A low-ISO photo: a little less grain (views of one recipe vary by 0.2 %).
      const smoothView = await view();
      assert.ok(smoothView < noisyView * 0.99, `${smoothView} after, ${noisyView} before`);

      // The next reads it (not made again), and says so.
      await db.query(sql`UPDATE kept_denoise SET read_at = now() - interval '30 days' WHERE photo_id = ${photoId}`);
      await exportOnce();
      const [again] = await db.query(sql`
        SELECT created_at, read_at > now() - interval '1 hour' AS read FROM kept_denoise WHERE photo_id = ${photoId}`);
      assert.deepEqual(again!.created_at, kept!.created_at);
      assert.equal(again!.read, true);
    });

    await t.test('deleted: its files go with it; expired ones are swept', async () => {
      const del = await app.inject({ method: 'DELETE', url: `/api/exports/${exported.id}`, headers: as(admin) });
      assert.equal(del.statusCode, 204);
      const gone = await app.inject({ method: 'GET', url: new URL(exported.files[0]!.url).pathname });
      assert.equal(gone.statusCode, 404);
      assert.ok(!existsSync(path.join(storage, 'exports', exported.id, '0')));

      const made = await api.post<ServerExportCreated>('/api/exports', {
        target: { ids: [version] },
        settings: { size: { mode: 'longEdge', longEdge: 200 } },
      });
      await exports.idle();
      assert.ok(existsSync(path.join(storage, 'exports', made.export.id, '0')));
      await db.query(sql`UPDATE exports SET expires_at = now() - interval '1 minute' WHERE id = ${made.export.id}`);
      await exports.deleteExpired();
      assert.equal((await db.query(sql`SELECT 1 FROM exports WHERE id = ${made.export.id}`)).length, 0);
      assert.ok(!existsSync(path.join(storage, 'exports', made.export.id, '0')));
    });
  },
);
