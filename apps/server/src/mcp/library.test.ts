/**
 * The agents' library tools (`tools/`: tags, collections, curation, saved searches, the
 * trash), called as an agent calls them, on the app's real routes (`Api`), and checked
 * through the library the app reads. Needs a database (`TEST_DATABASE_URL`, see
 * `shares/scope.test.ts`); its rows are its own user's, deleted at the end, and its files
 * in a folder of its own.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import type { Photo } from '@rawtisserie/api';

const { TEST_DATABASE_URL } = process.env;
// Read by `config` on first use (the imports below come after).
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

type Handler = (args: unknown) => Promise<CallToolResult>;

test("the agents' library tools", { skip: !TEST_DATABASE_URL && 'no TEST_DATABASE_URL' }, async (t) => {
  const storage = await mkdtemp(path.join(tmpdir(), 'mcp-library-test-'));
  process.env.STORAGE_DIR = storage;
  process.env.LOG_LEVEL ??= 'error';
  const { buildApp } = await import('../app.ts');
  const { db, sql, users } = await import('../db.ts');
  const { migrate } = await import('../migrate.ts');
  await migrate(db);
  const { toSessionUser } = await import('../auth/sessions.ts');
  const { Api } = await import('./api.ts');
  const { registerTools } = await import('./tools.ts');
  const { app } = await buildApp();

  const mark = randomBytes(4).toString('hex');
  const [row] = await users(db).insert({ email: `agent-${mark}@mcp.test`, display_name: 'User', password_hash: 'x' });
  after(async () => {
    await db.query(sql`DELETE FROM users WHERE id = ${row!.id}`);
    await app.close();
    await rm(storage, { recursive: true, force: true });
  });
  const api = new Api(app, toSessionUser(row!), 'Test agent');

  const handlers = new Map<string, Handler>();
  const server = {
    registerTool: (name: string, _: unknown, h: Handler) => handlers.set(name, h),
  } as unknown as McpServer;
  registerTools(server, api, ['read', 'curate', 'edit', 'delete'], 'Test agent', 'https://example.test');
  /** A tool's answer, parsed; a refusal throws with its text. */
  const call = async (name: string, args: object = {}) => {
    const result = await handlers.get(name)!(args);
    const text = (result.content[0] as { text: string }).text;
    if (result.isError) throw new Error(`${name} refused: ${text}`);
    return JSON.parse(text);
  };
  const refusal = async (name: string, args: object) => {
    const result = await handlers.get(name)!(args);
    assert.ok(result.isError, `${name} should refuse ${JSON.stringify(args)}`);
    return (result.content[0] as { text: string }).text;
  };

  /** A file in the library, through the app's uploads (never rendered: it isn't a photo). */
  const upload = async (name: string, fields: object = {}) => {
    const bytes = randomBytes(500);
    const { id } = await api.post<{ id: string }>('/api/uploads', { name, size: bytes.length, ...fields });
    const put = await app.inject({
      method: 'PUT',
      url: `/api/uploads/${id}`,
      headers: { 'content-type': 'application/octet-stream', 'upload-offset': '0', ...asUserHeader() },
      payload: bytes,
    });
    assert.ok(put.statusCode < 300, put.body);
    const { created } = await api.post<{ created: Photo[] }>(`/api/uploads/${id}/complete`);
    return created[0]!.id;
  };
  const { AS_USER_HEADER, asUser } = await import('../auth/routes.ts');
  const asUserHeader = () => ({ [AS_USER_HEADER]: asUser(toSessionUser(row!), 'Test agent') });
  /** The library's versions, as the app lists them, by id. */
  const library = async (query = '') => {
    const { versions } = await api.get<{ versions: Photo[] }>(`/api/versions?limit=100&${query}`);
    return new Map(versions.map((v) => [v.id, v]));
  };

  const a = await upload('DSC00001.ARW', { tags: ['People|Alice'], collection: ['2024', 'Japan'] });
  const b = await upload('DSC00002.ARW', { tags: ['People|Bob'], collection: ['2024', 'Japan'] });
  const c = await upload('DSC00003.ARW', { collection: ['2023'] });

  await t.test('search_photos finds by tag (with its children) and collection path', async () => {
    let found = await call('search_photos', { filters: { tag: ['People'] }, compact: true });
    assert.equal(found.total, 2);
    found = await call('search_photos', { filters: { collection: ['2024|Japan'] }, compact: true });
    assert.deepEqual(found.photos.map((p: { id: string }) => p.id).sort(), [a, b].sort());
    assert.match(found.link, /^https:\/\/example\.test\/\?/);
  });

  await t.test('curate_photos on a filter reaches every version it matches, and nothing else', async () => {
    await call('curate_photos', { target: { filters: { collection: ['2024'] } }, rating: 4, addTags: ['Trips|Japan'] });
    const all = await library();
    assert.equal(all.get(a)!.rating, 4);
    assert.equal(all.get(b)!.rating, 4);
    assert.equal(all.get(c)!.rating, 0);
    assert.ok(all.get(a)!.tags.includes('Trips|Japan'));
    assert.ok(!all.get(c)!.tags.includes('Trips|Japan'));
    await call('set_photo_details', { id: c, flag: 'picked', title: 'A title' });
    assert.equal((await library()).get(c)!.flag, 'picked');
  });

  await t.test('tags: a dry run changes nothing; renaming and merging carry the children', async () => {
    const dry = await call('rename_tag', { from: 'People', to: 'Persons', dryRun: true });
    assert.ok(dry);
    assert.ok((await library()).get(a)!.tags.includes('People|Alice'));
    await call('rename_tag', { from: 'People', to: 'Persons' });
    let all = await library();
    assert.ok(all.get(a)!.tags.includes('Persons|Alice'));
    assert.ok(all.get(b)!.tags.includes('Persons|Bob'));
    await call('merge_tags', { from: 'Persons|Bob', into: 'Persons|Alice' });
    all = await library();
    assert.ok(all.get(b)!.tags.includes('Persons|Alice'));
    assert.ok(!all.get(b)!.tags.includes('Persons|Bob'));
    // All or nothing: a batch with an impossible step changes nothing.
    await refusal('bulk_update_tags', {
      operations: [
        { op: 'rename', from: 'Trips|Japan', to: 'Trips|Nippon' },
        { op: 'rename', from: 'Nowhere', to: 'Anywhere' },
      ],
    });
    assert.ok((await library()).get(a)!.tags.includes('Trips|Japan'));
    await call('bulk_update_tags', { operations: [{ op: 'delete', from: 'Trips' }], dryRun: true });
    assert.ok((await library()).get(a)!.tags.includes('Trips|Japan'));
    await call('delete_tag', { tag: 'Trips' });
    assert.ok(!(await library()).get(a)!.tags.some((t) => t.startsWith('Trips')));
    // A tag made by hand is listed with no photo.
    await call('create_tag', { tag: 'Later|Maybe' });
    const listed = JSON.stringify(await call('list_tags'));
    assert.match(listed, /Later/);
  });

  await t.test('collections: moving, renaming, merging and deleting, by path', async () => {
    await call('create_collection', { path: '2025|Sweden' });
    await call('move_to_collection', { target: { ids: [c] }, collection: '2025|Sweden' });
    let found = await call('search_photos', { filters: { collection: ['2025|Sweden'] }, compact: true });
    assert.deepEqual(
      found.photos.map((p: { id: string }) => p.id),
      [c],
    );
    await call('rename_collections', { renames: [{ collection: '2024|Japan', name: 'Nihon' }] });
    found = await call('search_photos', { filters: { collection: ['2024|Nihon'] }, compact: true });
    assert.equal(found.total, 2);
    await call('merge_collections', { from: '2025|Sweden', into: '2024|Nihon' });
    found = await call('search_photos', { filters: { collection: ['2024|Nihon'] }, compact: true });
    assert.equal(found.total, 3);
    assert.match(await refusal('search_photos', { filters: { collection: ['2025|Sweden'] } }), /Sweden/);
    // 2023 has nothing left (its photo moved to Sweden, merged).
    await call('delete_collection', { collection: '2023' });
    const tree = JSON.stringify(await call('list_collections'));
    assert.match(tree, /Nihon/);
    assert.doesNotMatch(tree, /Sweden|2023/);
  });

  await t.test('saved searches: saved, found by name, renamed and deleted', async () => {
    await call('save_search', { name: 'Four stars', filters: { ratingMin: 4 } });
    let found = await call('search_photos', { filters: { savedSearch: 'Four stars' }, compact: true });
    assert.deepEqual(found.photos.map((p: { id: string }) => p.id).sort(), [a, b].sort());
    await refusal('save_search', { name: 'Four stars', filters: { ratingMin: 3 } });
    await call('rename_saved_search', { search: 'Four stars', name: 'Best' });
    found = await call('search_photos', { filters: { savedSearch: 'Best' }, compact: true });
    assert.equal(found.total, 2);
    await call('delete_saved_search', { search: 'Best' });
    await refusal('search_photos', { filters: { savedSearch: 'Best' } });
  });

  await t.test('the trash: trashed by the agent, out of searches, restored', async () => {
    await call('trash_photos', { target: { ids: [a] } });
    assert.ok(!(await library()).has(a));
    const trash = await call('list_trash');
    const entry = JSON.stringify(trash);
    assert.match(entry, new RegExp(a));
    assert.match(entry, /Test agent/);
    await call('restore_photos', { ids: [a] });
    assert.ok((await library()).has(a));
  });
});
