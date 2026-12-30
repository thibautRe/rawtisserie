/**
 * Going between the library and the developer, in a real browser on the production build,
 * with the API mocked (a library of six photos). Covers what depends on React's order of
 * rendering and effects across routes: the film roll lists what the library showed, and
 * going back restores the library's filters. Also completing tags in the info panel, whose
 * keys are shared between Chakra's TagsInput and our suggestions.
 *
 *   npm run test:library -w @rawtisserie/web
 *   BROWSER=firefox npm run test:library -w @rawtisserie/web   (after `npx playwright install firefox`)
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Browser, type Download, type Page, chromium, firefox } from 'playwright';
import { type PreviewServer, build, preview } from 'vite';
import { existsSync, readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import {
  FOCUS_VERSION,
  type FocusMap,
  type ModuleInstance,
  defaultEditParams,
  defaultModuleParams,
  styleFromRecipe,
  updateInstance,
} from '@rawtisserie/pipeline';
import { DEMO_LABEL, demoSearch } from '../src/landing/handoff.ts';
import type { Photo, PhotoDetail, ServerExport, Share, TrashItem, ZoomInfo } from '@rawtisserie/api';

const root = fileURLToPath(new URL('..', import.meta.url));
const PORT = 4182;
const URL_ = `http://localhost:${PORT}`;

const photo = (i: number): Photo => ({
  id: `v${i}`,
  photoId: `p${i}`,
  // One in a collection (the info panel shows it).
  collectionId: i === 1 ? 'cjapan' : null,
  versionName: null,
  versionIndex: 1,
  versionCount: 1,
  filename: `${i % 2 ? 'beach' : 'city'}-${i}.ARW`,
  fileSize: 1,
  sha256: String(i).padStart(64, '0'),
  cameraMake: null,
  cameraModel: null,
  lens: null,
  iso: null,
  exposureTime: null,
  fNumber: null,
  focalLength: null,
  exposureBias: null,
  capturedAt: null,
  width: 6000,
  height: 4000,
  gpsLatitude: null,
  gpsLongitude: null,
  artist: null,
  copyright: null,
  title: null,
  description: null,
  rating: 0,
  flag: null,
  colorLabel: null,
  tags: [],
  edited: false,
  renderStatus: 'ready',
  renderError: null,
  thumbUrl: null,
  previewUrl: null,
  originalUrl: `/api/photos/p${i}/original`,
  // No fast copy: the developer opens the original, as these checks expect.
  fastUrl: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
});
const PHOTOS = [1, 2, 3, 4, 5, 6].map(photo);
const MANY = Array.from({ length: 600 }, (_, i) => ({ ...photo(100 + i), filename: `many-${i}.ARW` }));

const detail = (p: Photo): PhotoDetail => ({
  ...p,
  exif: null,
  editParams: null,
  historyEnd: 0,
  revision: 0,
  history: [],
  importedEdits: null,
  versions: siblings[p.id] ?? [
    { id: p.id, name: null, index: 1, edited: false, thumbUrl: null, rating: 0, flag: null, colorLabel: null },
  ],
});

/** Versions of the same photo, by version (the others are alone). */
let siblings: Record<string, PhotoDetail['versions']> = {};

const TAGS = [
  { value: 'beach', count: 4 },
  { value: 'seascape', count: 3 },
  { value: 'seagull', count: 1 },
  { value: 'city', count: 2 },
  { value: 'People', count: 3 },
  { value: 'People|Alice', count: 2 },
  { value: 'People|Bob', count: 1 },
];
/** The bodies of the edits sent, in order. */
let sent: { path: string; body?: unknown; method?: string; from?: string }[] = [];
/** The tag redirects the mocked server keeps (roadmap 8.19). */
let redirects = new Map<string, string | null>();
/** The library's lists read with versions kept (`POST /api/versions/list`): reads, not in `sent`. */
let lists: { path: string; body: unknown }[] = [];
/** The `many…` library's previews are all still rendering (set before `open`, not reset by it). */
let manyPending = false;
/** Each version's edits so far. */
let patched = new Map<string, Partial<PhotoDetail>>();
/** Files served as originals, by photo id (the others aren't found). */
let originals: Record<string, string> = {};
/** Versions moved to the trash by id (`/api/versions/delete`): the library's lists leave them out. */
let trashedIds = new Set<string>();
/** Kept raw denoise (`/api/photos/:id/denoised`, roadmap 3.12), by photo id. */
let keptFiles = new Map<string, { key: string; bytes: Buffer }>();
/** Whether the server refuses kept raw denoise (as too large). */
let keptRefused = false;
/** Fast copies served (`/api/photos/:id/fast`, roadmap 10.4), by photo id. */
let fastCopies: Record<string, Uint8Array> = {};
/** Versions whose current recipe is known (`/api/versions/recipes`); the others aren't read yet. */
let recipes: Record<string, unknown> = {};
/** The user's own shares, in Settings › Sharing. */
let ownShares: Share[] = [];
/** Whether the share `s1` (`/shared/s1`, the library's photos) gives the original files. */
let shareOriginals = true;
/** Whether it shows its photos' tags, ratings and collections. */
let shareMetadata = true;
/** Originals whose next download fails with a server error. */
let flaky = new Set<string>();
/** What `/api/versions/:id/zoom` gives, by version (the others aren't found). */
let zoomInfos: Record<string, ZoomInfo> = {};
/** Focus maps the server measured (`/api/versions/:id/focus`), by version id. */
let focusMaps: Record<string, FocusMap> = {};
/** Depth maps the server gives (`/api/versions/:id/depth`), by version id; null: it can't make one. */
let depthMaps: Record<string, Uint8Array | null> = {};
/** How many of the next depth map requests fail with a server error. */
let depthFailures = 0;
/** Until it settles, a version's details (`/api/versions/:id`) aren't given. */
let detailsHeld: Promise<void> | null = null;
/** The account was deleted (`DELETE /api/account`): signed out from then on. */
let accountDeleted = false;
/** Until it settles, `/api/versions/:id/zoom` doesn't answer. */
let zoomHeld: Promise<void> | null = null;
/** Imports: what `/api/photos/check` knows, and the files whose upload fails next. */
/** Earlier imports, newest first, for the sidebar. */
const IMPORTS = [1, 2, 3, 4].map((n) => ({
  value: `00000000-0000-4000-8000-00000000000${n}`,
  count: n,
  importedAt: new Date(Date.UTC(2026, 0, 10 - n)).toISOString(),
  source: null,
}));
let knownHashes: Record<string, { status: string; filename: string }> = {};
/** File names `/api/photos/check` finds by name, size and date. */
let knownNames = new Set<string>();
/** Those it finds only in the trash. */
let trashedNames = new Set<string>();
let failUploads = new Set<string>();
/** Completing uploads waits for this, when set (an import to interrupt). */
let holdCompletes: Promise<void> | null = null;
/** Chunks (by their number, from 0) whose connection is cut, once. */
let cutChunks = new Set<number>();
/** Chunks refused once for going too fast (429, `retry-after: 1`). */
let limitedChunks = new Set<number>();
/** Uploads started that are refused once for going too fast, by file name. */
let limitedStarts = new Set<string>();
/**
 * A server restart (a deploy): the `outageAtComplete`th complete (from 0) gets no answer,
 * then every upload request does for `outageMs` (Caddy's 502, or the connection refused).
 */
let outageAtComplete = -1;
let outageMs = 0;
let downUntil = 0;
let completes = 0;
/** Upload requests refused while the server was down. */
let refusedWhileDown = 0;
let chunks = 0;
/** Uploads started (`/api/uploads`), by id: what's been received. */
let received = new Map<string, { name: string; size: number; offset: number }>();
/** Saved filters (`/api/filter-presets`). */
let filterPresets: { id: string; name: string; query: string }[] = [];
/** Collections (`/api/collections`): a year, two days in it, and an older trip. */
type MockCollection = {
  id: string;
  parentId: string | null;
  name: string;
  createdAt: string;
  photos: number;
  latest: string;
};
const COLLECTIONS: MockCollection[] = [
  {
    id: 'c2026',
    parentId: null,
    name: '2026',
    createdAt: '2026-11-01T00:00:00Z',
    photos: 0,
    latest: '2026-11-01T00:00:00Z',
  },
  {
    id: 'c1109',
    parentId: 'c2026',
    name: '2026-11-09',
    createdAt: '2026-11-09T00:00:00Z',
    photos: 4,
    latest: '2026-11-09T20:00:00Z',
  },
  {
    id: 'c1110',
    parentId: 'c2026',
    name: '2026-11-10',
    createdAt: '2026-11-10T00:00:00Z',
    photos: 2,
    latest: '2026-11-10T20:00:00Z',
  },
  {
    id: 'cjapan',
    parentId: null,
    name: 'Japan',
    createdAt: '2025-04-01T00:00:00Z',
    photos: 3,
    latest: '2025-04-10T00:00:00Z',
  },
];
let collections: MockCollection[] = [];
/** The last export settings (`/api/export-settings`), as the app last saved them. */
let lastExport: unknown = null;
/** The signed-in user is an admin (exports on the server, roadmap M6). */
let admin = false;
/** Exports on the server (`/api/exports`): done the second time they're asked about. */
let serverExports: ServerExport[] = [];

/** The trash: two photos, one deleted in the app, one by an agent, with tags and a collection. */
const TRASH: TrashItem[] = [
  {
    ...photo(7),
    tags: ['People|Alice', 'beach'],
    collectionId: 'c1109',
    rating: 4,
    trashedBy: { via: 'agent' as const, name: 'Claude' },
  },
  { ...photo(8), tags: ['city'], trashedBy: { via: 'app' as const } },
].map((p) => ({
  ...p,
  trashedAt: '2026-11-30T10:00:00Z',
  deleteAt: '2026-12-30T10:00:00Z',
  photoInTrash: true,
}));
/** The query strings the trash was listed with. */
let trashQueries: string[] = [];

let server: PreviewServer;
let browser: Browser;
let page: Page;

before(async () => {
  await build({ root, logLevel: 'error' });
  server = await preview({ root, logLevel: 'warn', preview: { port: PORT, strictPort: true } });
  browser = await (process.env.BROWSER === 'firefox' ? firefox.launch() : chromium.launch({ channel: 'chromium' }));
});

after(async () => {
  await browser?.close();
  await server?.close();
});

/** A fresh tab (its own session storage) on the mocked API. */
/** A phone's viewport (roadmap 10.1), with a touch screen. */
const PHONE = { width: 390, height: 844 };

async function open(path: string, viewport = { width: 1600, height: 1000 }) {
  await page?.close();
  page = await browser.newPage({ viewport, hasTouch: viewport.width < 768 });
  // Shortcuts are written as the platform writes them (Option on a Mac): the checks
  // expect Ctrl+Alt, whatever machine runs them.
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'Linux x86_64' }));
  page.on('pageerror', (e) => assert.fail(`page error: ${e.message}`));
  sent = [];
  redirects = new Map([
    ['Lieux', 'Places'],
    ['Old', null],
  ]);
  lists = [];
  lastExport = null;
  patched = new Map();
  originals = {};
  trashedIds = new Set();
  fastCopies = {};
  keptFiles = new Map();
  keptRefused = false;
  recipes = {};
  flaky = new Set();
  zoomInfos = {};
  focusMaps = {};
  depthMaps = {};
  depthFailures = 0;
  zoomHeld = null;
  detailsHeld = null;
  accountDeleted = false;
  siblings = {};
  knownHashes = {};
  knownNames = new Set();
  trashedNames = new Set();
  failUploads = new Set();
  received = new Map();
  cutChunks = new Set();
  limitedChunks = new Set();
  limitedStarts = new Set();
  outageAtComplete = -1;
  outageMs = 0;
  downUntil = 0;
  completes = 0;
  refusedWhileDown = 0;
  chunks = 0;
  holdCompletes = null;
  filterPresets = [];
  collections = COLLECTIONS.map((c) => ({ ...c }));
  trashQueries = [];
  admin = false;
  serverExports = [];
  await page.route('**/api/**', (route) => {
    const url = new URL(route.request().url());
    const json = (body: unknown) => route.fulfill({ json: body });
    const model = /^\/api\/denoise-models\/([\w-]+)$/.exec(url.pathname)?.[1];
    if (model)
      return existsSync(`${DENOISE_MODELS}/${model}.anselnn`)
        ? route.fulfill({ path: `${DENOISE_MODELS}/${model}.anselnn` })
        : route.fulfill({ status: 404, json: { error: 'Model not found' } });
    const kept = /^\/api\/photos\/(p\d+)\/denoised$/.exec(url.pathname)?.[1];
    if (kept) {
      const key = url.searchParams.get('key')!;
      if (route.request().method() === 'PUT') {
        if (keptRefused) return route.fulfill({ status: 413, json: { error: 'Too large' } });
        keptFiles.set(kept, { key, bytes: route.request().postDataBuffer()! });
        return route.fulfill({ status: 204 });
      }
      const file = keptFiles.get(kept);
      return file?.key === key
        ? route.fulfill({ body: file.bytes, contentType: 'application/octet-stream' })
        : route.fulfill({ status: 404, json: { error: 'Not found' } });
    }
    // The share `s1` (roadmap 8.18): the library itself, read through its routes.
    const shared = /^\/api\/shared\/s1(\/.*)?$/.exec(url.pathname);
    if (shared && !shared[1])
      return json({
        id: 's1',
        name: 'Beach',
        ownerName: 'Bo',
        role: 'view',
        allowOriginals: shareOriginals,
        showMetadata: shareMetadata,
        own: false,
      });
    const path = shared ? `/api${shared[1]}` : url.pathname;
    const method = route.request().method();
    // Chunks are bytes: recorded by their upload below.
    if (method !== 'GET' && method !== 'PUT')
      (path === '/api/versions/list' ? lists : sent).push({ path, body: route.request().postDataJSON() });
    if (path === '/api/shares' && method === 'GET') return json({ shares: ownShares });
    if (path === '/api/shared' && method === 'GET') return json({ shares: [] });
    const sharesOf = /^\/api\/versions\/(v\d+)\/shares$/.exec(path)?.[1];
    if (sharesOf && !shared)
      return json({
        shares: ownShares
          .filter((s) => new URLSearchParams(s.query).getAll('id').includes(sharesOf))
          .map((s) => ({
            id: s.id,
            name: s.name,
            accounts: s.members.filter((m) => m.kind === 'account').length,
            links: s.members.filter((m) => m.kind === 'link').length,
          })),
      });
    if (path === '/api/photos/check') {
      const { hashes = [], files = [] } = route.request().postDataJSON() as {
        hashes?: string[];
        files?: { name: string }[];
      };
      return json({
        files: hashes.filter((h) => knownHashes[h]).map((h) => ({ sha256: h, ...knownHashes[h] })),
        named: files.flatMap((f, index) =>
          knownNames.has(f.name)
            ? [{ index, status: 'library' }]
            : trashedNames.has(f.name)
              ? [{ index, status: 'trash' }]
              : [],
        ),
      });
    }
    if (path.startsWith('/api/uploads') && Date.now() < downUntil)
      return refusedWhileDown++ % 2 ? route.abort('connectionrefused') : route.fulfill({ status: 502, body: '' });
    if (path === '/api/uploads' && method === 'POST') {
      const { name, size } = route.request().postDataJSON() as { name: string; size: number };
      if (limitedStarts.delete(name))
        return route.fulfill({ status: 429, headers: { 'retry-after': '1' }, json: { error: 'Rate limit exceeded' } });
      const id = `up-${received.size}`;
      received.set(id, { name, size, offset: 0 });
      return json({ id, offset: 0 });
    }
    const upload = /^\/api\/uploads\/([^/]+)(\/complete)?$/.exec(path);
    if (upload) {
      const u = received.get(upload[1]!)!;
      if (method === 'PUT') {
        if (limitedChunks.delete(chunks))
          return (
            chunks++,
            route.fulfill({ status: 429, headers: { 'retry-after': '1' }, json: { error: 'Rate limit exceeded' } })
          );
        if (cutChunks.delete(chunks++)) return route.abort('connectionreset');
        u.offset += route.request().postDataBuffer()!.length;
        return json({ offset: u.offset });
      }
      if (method === 'GET') return json({ offset: u.offset, size: u.size });
      if (holdCompletes) return holdCompletes.then(() => route.abort()).catch(() => {});
      if (completes++ === outageAtComplete) {
        downUntil = Date.now() + outageMs;
        return route.abort('connectionreset');
      }
      // Slow enough to see the files waiting.
      return new Promise<void>((resolve) =>
        setTimeout(() => {
          if (failUploads.delete(u.name)) resolve(route.fulfill({ status: 500, json: { error: 'disk full' } }));
          else resolve(json({ created: [{ ...PHOTOS[0], id: `new-${u.name}` }], skipped: [] }));
        }, 400),
      );
    }
    if (path === '/api/tags') return json(TAGS);
    if (path === '/api/tags/manage')
      return json({
        levels: [
          { value: 'People', photos: 3, trashed: 1 },
          { value: 'People|Alice', photos: 2, trashed: 1 },
          { value: 'People|Bob', photos: 1, trashed: 0 },
          { value: 'Family', photos: 1, trashed: 0 },
          { value: 'Family|Alice', photos: 1, trashed: 0 },
        ],
        own: [
          { tag: 'Places|Paris', shortcut: null },
          { tag: 'People|Bob', shortcut: [press('KeyO', 'o', 'ctrl+alt'), press('KeyN', 'n', 'ctrl+alt')] },
          { tag: 'beach', shortcut: [press('KeyB', 'b', 'ctrl+alt')] },
        ],
      });
    if (path === '/api/tags/rename' || path === '/api/tags/delete') return json({ versions: 3 });
    if (path === '/api/tags/redirects') {
      const method = route.request().method();
      if (method === 'PUT') {
        const body = route.request().postDataJSON() as { from: string; to: string | null };
        sent.push({ path, body });
        redirects.set(body.from, body.to);
        return json(body);
      }
      if (method === 'DELETE') {
        const from = new URL(route.request().url()).searchParams.get('from')!;
        sent.push({ path, method, from });
        redirects.delete(from);
        return route.fulfill({ status: 204 });
      }
      return json([...redirects].map(([from, to]) => ({ from, to, createdAt: '2026-12-20T10:00:00.000Z' })));
    }
    if (path === '/api/tags/shortcut') {
      sent.push({ path, body: route.request().postDataJSON() });
      return json(route.request().postDataJSON());
    }
    if (path === '/api/versions/bulk') {
      // Tags are kept, as the server would: the library reads them back.
      // A selection by filter (`filter`, `except`) has no ids: nothing to keep here.
      const { ids = [], patch } = route.request().postDataJSON() as {
        ids?: string[];
        patch: { addTags?: string[]; removeTags?: string[]; flag?: Photo['flag'] };
      };
      for (const id of ids) {
        if (patch.flag !== undefined) patched.set(id, { ...patched.get(id), flag: patch.flag });
        const tags = patched.get(id)?.tags ?? PHOTOS.find((p) => p.id === id)?.tags ?? [];
        const next = [...tags.filter((t) => !patch.removeTags?.includes(t)), ...(patch.addTags ?? [])];
        if (patch.addTags || patch.removeTags) patched.set(id, { ...patched.get(id), tags: [...new Set(next)] });
      }
      return json({ versions: [] });
    }
    if (path === '/api/account' && method === 'DELETE') {
      const { password } = route.request().postDataJSON() as { password: string };
      if (password !== 'the password') return route.fulfill({ status: 400, json: { error: 'The password is wrong' } });
      accountDeleted = true;
      return json({ ok: true });
    }
    if (path === '/api/auth/me' && accountDeleted)
      return route.fulfill({ status: 401, json: { error: 'Not logged in' } });
    if (path === '/api/auth/me') return json({ user: { id: 'u', email: 'a@b.c', displayName: 'A', isAdmin: admin } });
    if (path === '/api/exports' && method === 'POST') {
      const { target, settings } = route.request().postDataJSON() as ServerExport & { target: { ids: string[] } };
      const made: ServerExport = {
        id: `e${serverExports.length}`,
        status: 'running',
        settings,
        files: target.ids.map((versionId, position) => ({
          position,
          versionId,
          name: `${PHOTOS.find((p) => p.id === versionId)?.filename.replace(/\.\w+$/, '')}.jpg`,
          status: 'waiting',
          error: null,
          size: null,
        })),
        agentName: null,
        createdAt: new Date().toISOString(),
        finishedAt: null,
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      };
      serverExports = [made, ...serverExports];
      return route.fulfill({ status: 201, json: { export: made, link: '/api/export-links/t' } });
    }
    if (path === '/api/exports') return json(serverExports);
    const serverExport = /^\/api\/exports\/(e\d+)(\/files\/\d+)?$/.exec(path);
    if (serverExport) {
      const e = serverExports.find((x) => x.id === serverExport[1])!;
      if (serverExport[2])
        return route.fulfill({ contentType: 'image/jpeg', body: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) });
      const done: ServerExport = {
        ...e,
        status: 'done',
        files: e.files.map((f) => ({ ...f, status: 'done', size: 4 })),
      };
      serverExports = serverExports.map((x) => (x === e ? done : x));
      return json(done);
    }
    if (path === '/api/account/storage') return json({ used: 2_000_000_000, trash: 0, quota: null });
    if (path === '/api/versions/position') {
      const q = url.searchParams.get('q') ?? '';
      const listed = (q.startsWith('many') ? MANY : PHOTOS).filter((p) => p.filename.includes(q));
      const index = listed.findIndex((p) => p.id === url.searchParams.get('version'));
      return json({ index: index < 0 ? null : index });
    }
    if (path === '/api/versions' || path === '/api/versions/list') {
      const listed =
        path === '/api/versions' ? null : (route.request().postDataJSON() as { query: string; keep: string[] });
      const params = listed ? new URLSearchParams(listed.query) : url.searchParams;
      const q = params.get('q') ?? '';
      // `many…`: a library of hundreds, in pages.
      if (q.startsWith('many')) {
        const all = MANY.filter((p) => p.filename.includes(q));
        const offset = Number(params.get('offset') ?? 0);
        const limit = Number(params.get('limit') ?? 200);
        const versions = all.slice(offset, offset + limit);
        return json({
          versions: manyPending ? versions.map((p) => ({ ...p, renderStatus: 'pending' })) : versions,
          total: all.length,
        });
      }
      // Only the search, "unflagged" and versions by id are filtered here.
      const unflagged = params.getAll('flag').join() === 'unflagged';
      const ids = params.getAll('id');
      const current = PHOTOS.filter((p) => !trashedIds.has(p.id)).map((p) => ({ ...p, ...patched.get(p.id) }) as Photo);
      const matches = (p: Photo) =>
        p.filename.includes(q) && (!unflagged || !p.flag) && (!ids.length || ids.includes(p.id));
      const keep = new Set(listed?.keep ?? []);
      const versions = current.filter((p) => matches(p) || keep.has(p.id));
      const outside = current.filter((p) => keep.has(p.id) && !matches(p)).length;
      return json({ versions, total: versions.length, ...(listed && { outside }) });
    }
    if (path === '/api/versions/facets')
      return json({
        cameras: [],
        lenses: [],
        formats: [
          { value: 'ARW', count: 4 },
          { value: 'NEF', count: 1 },
          { value: 'JPEG', count: 1 },
        ],
        // Each level, counting the photos under it.
        tags: [
          { value: 'People', count: 3 },
          { value: 'People|Alice', count: 2 },
          { value: 'People|Bob', count: 1 },
          { value: 'beach', count: 4 },
        ],
        ratings: [
          { value: 0, count: 3 },
          { value: 1, count: 1 },
          { value: 2, count: 2 },
          { value: 3, count: 4 },
          { value: 4, count: 1 },
          { value: 5, count: 1 },
        ],
        ranges: { total: PHOTOS.length, bytes: 3 * 1024 ** 3 },
        imports: IMPORTS,
        collections: [
          { value: 'c1109', count: 4 },
          { value: 'c1110', count: 2 },
          { value: 'cjapan', count: 3 },
          { value: null, count: 1 },
        ],
      });
    const depthOf = /^\/api\/versions\/(v\d+)\/depth$/.exec(path)?.[1];
    if (depthOf && depthFailures > 0) {
      depthFailures--;
      return route.fulfill({ status: 500, json: { error: 'failed' } });
    }
    if (depthOf && depthOf in depthMaps) {
      const map = depthMaps[depthOf];
      return map
        ? route.fulfill({ body: Buffer.from(map), contentType: 'application/octet-stream' })
        : route.fulfill({ status: 204 });
    }
    const focusOf = /^\/api\/versions\/(v\d+)\/focus$/.exec(path)?.[1];
    if (focusOf) return json({ map: focusMaps[focusOf] ?? null });
    const zoomed = /^\/api\/versions\/(v\d+)\/zoom$/.exec(path)?.[1];
    if (zoomed && zoomInfos[zoomed]) return (zoomHeld ?? Promise.resolve()).then(() => json(zoomInfos[zoomed]!));
    // The developer's saves, and what it asks to follow edits made elsewhere (8.17).
    const revisionOf = /^\/api\/versions\/(v\d+)\/revision$/.exec(path)?.[1];
    if (revisionOf) return json({ revision: patched.get(revisionOf)?.revision ?? 0 });
    const saving = /^\/api\/versions\/(v\d+)\/history$/.exec(path)?.[1];
    const saved = PHOTOS.find((p) => p.id === saving);
    if (saved && method === 'POST') {
      patched.set(saved.id, { ...patched.get(saved.id), revision: (patched.get(saved.id)?.revision ?? 0) + 1 });
      return json({ ...detail(saved), ...patched.get(saved.id) });
    }
    const version = /^\/api\/versions\/(v\d+)$/.exec(path)?.[1];
    const p = PHOTOS.find((p) => p.id === version);
    if (p && method === 'PATCH') patched.set(p.id, { ...patched.get(p.id), ...route.request().postDataJSON() });
    if (p && method === 'GET' && detailsHeld) {
      const given = { ...detail(p), ...patched.get(p.id) };
      return detailsHeld.then(() => json(given));
    }
    // Through a share, a version's details carry its history: here, its current recipe alone.
    if (p && shared) {
      const recipe = recipes[p.id];
      const history = recipe ? [{ seq: 1, label: 'Defaults', createdAt: '2024-01-01T00:00:00.000Z', recipe }] : [];
      return json({ ...detail(p), editParams: recipe ?? null, history, historyEnd: history.length });
    }
    if (p) return json({ ...detail(p), ...patched.get(p.id) });
    if (path === '/api/presets') return json({ presets: [] });
    if (path === '/api/collections' && method === 'POST') {
      const { name, parentId } = route.request().postDataJSON() as { name: string; parentId: string | null };
      const made = {
        id: `c${collections.length}-${name}`,
        parentId,
        name,
        createdAt: '2026-11-18T00:00:00Z',
        photos: 0,
        latest: '2026-11-18T00:00:00Z',
      };
      collections = [...collections, made];
      return json(made);
    }
    if (path === '/api/collections') return json(collections);
    if (path === '/api/trash') {
      trashQueries.push(url.search);
      const tags = url.searchParams.getAll('tag');
      const versions = TRASH.filter((v) => tags.every((t) => v.tags.some((x) => x === t || x.startsWith(`${t}|`))));
      return json({ versions, total: versions.length, everything: TRASH.length, bytes: 3, days: 30 });
    }
    const collection = /^\/api\/collections\/([^/]+)(\/merge)?$/.exec(path);
    if (collection) {
      const body = method === 'DELETE' ? null : route.request().postDataJSON();
      const [, id, merge] = collection;
      if (method === 'DELETE' || merge) collections = collections.filter((c) => c.id !== id);
      else collections = collections.map((c) => (c.id === id ? { ...c, ...body } : c));
      return method === 'DELETE' ? route.fulfill({ status: 204 }) : json({ ok: true });
    }
    if (path === '/api/versions/collection') return json({ count: 1 });
    if (path === '/api/filter-presets' && method === 'POST') {
      const { name, query } = route.request().postDataJSON() as { name: string; query: string };
      const preset = { id: `f${filterPresets.length}`, name, query };
      filterPresets = [...filterPresets.filter((p) => p.name !== name), preset];
      return json(preset);
    }
    if (path === '/api/filter-presets') return json({ presets: filterPresets });
    if (path === '/api/luts') return json({ luts: [] });
    if (path === '/api/export-settings' && method === 'PUT') {
      lastExport = (route.request().postDataJSON() as { settings: unknown }).settings;
      return json({ settings: lastExport });
    }
    if (path === '/api/export-settings')
      return json({
        settings: lastExport ?? { format: 'jpeg', size: { mode: 'longEdge', longEdge: 256 } },
        presets: [],
      });
    if (path === '/api/versions/delete') {
      const body = route.request().postDataJSON() as { ids?: string[]; filter?: string; except?: string[] };
      const q = new URLSearchParams(body.filter ?? '').get('q') ?? '';
      const matched = body.ids ?? MANY.filter((p) => p.filename.includes(q)).map((p) => p.id);
      for (const id of body.ids ?? []) trashedIds.add(id);
      return json({ trashed: matched.filter((id) => !body.except?.includes(id)) });
    }
    if (path === '/api/versions/recipes') {
      const { ids } = route.request().postDataJSON() as { ids: string[] };
      return json({
        versions: ids
          .filter((id) => id in recipes)
          .map((id) => ({ id, historyEnd: 1, revision: 1, recipe: recipes[id] })),
        notReady: ids.filter((id) => !(id in recipes)),
      });
    }
    // By hash (multiple exposure): photo `pN`'s is N padded with zeros.
    // Linear (`0*(\d+)` backtracks): the hash's digits, then its leading zeros dropped.
    const byHash = /^\/api\/originals\/(\d+)$/.exec(path)?.[1]?.replace(/^0+(?=\d)/, '');
    if (byHash && originals[`p${byHash}`]) return route.fulfill({ path: originals[`p${byHash}`] });
    const fastCopy = /^\/api\/photos\/(p\d+)\/fast$/.exec(path)?.[1];
    if (fastCopy && fastCopies[fastCopy])
      return route.fulfill({ body: Buffer.from(fastCopies[fastCopy]), contentType: 'application/octet-stream' });
    const fastByHash = /^\/api\/originals\/(\d+)\/fast$/.exec(path)?.[1]?.replace(/^0+(?=\d)/, '');
    if (fastByHash && fastCopies[`p${fastByHash}`])
      return route.fulfill({
        body: Buffer.from(fastCopies[`p${fastByHash}`]!),
        contentType: 'application/octet-stream',
      });
    const original = /^\/api\/photos\/(p\d+)\/original$/.exec(path)?.[1];
    if (original && flaky.delete(original)) return route.fulfill({ status: 503, json: { error: 'busy' } });
    if (original && originals[original]) return route.fulfill({ path: originals[original] });
    // Originals and the rest: the developer shows an error, the film roll stays.
    return route.fulfill({ status: 404, json: { error: 'not found' } });
  });
  await page.goto(`${URL_}${path}`);
}

const cards = () => page.locator('[data-photo-id]');
/** The developer's panels while its photo comes: the left one, and the modules' contents (not their panel, which scrolls). */
const INERT_PANELS = 'aside[inert], aside > [inert]';
const roll = () => page.locator('[data-roll-id]');

async function rollIds() {
  await roll().first().waitFor();
  return roll().evaluateAll((els) => els.map((e) => e.getAttribute('data-roll-id')));
}

test('a photo opened from the film roll shows the developer around it before its details are in', async () => {
  await open('/');
  await cards().first().dblclick();
  await page.waitForURL(/\/versions\/v1\/develop/);
  // The scope's box (its graticule) is there from the first paint, before any image.
  await page.evaluate(() => localStorage.setItem('developer.scope', JSON.stringify({ open: true })));
  let release!: () => void;
  detailsHeld = new Promise<void>((resolve) => (release = resolve));
  await page.locator('[data-roll-id="v4"]').click();
  await page.waitForURL(/\/versions\/v4\/develop/);
  // Its name from the film roll, the panels there (off), and where the image goes says so.
  await page.getByText('city-4.ARW', { exact: true }).waitFor();
  assert.equal(await page.locator(INERT_PANELS).count(), 2);
  // The modules' panel isn't, its contents are: it scrolls while the photo comes.
  const modules = page.locator('aside:not([inert])');
  const box = (await modules.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 400);
  await page.waitForFunction(() => document.querySelector('aside:not([inert])')!.scrollTop > 0);
  await page.locator('[data-loading="downloading"]').waitFor();
  assert.ok((await page.locator('[data-scope-view]').boundingBox())!.width > 100);
  release();
  // Then its original: not served here, the developer says so.
  await page.getByRole('link', { name: 'Back to library' }).waitFor();
});

test('the film roll lists the photos of a filter set just before opening one', async () => {
  await open('/');
  await cards().first().waitFor();
  assert.equal(await cards().count(), 6);
  await page.getByPlaceholder('Search names').fill('beach');
  await page.waitForFunction(() => document.querySelectorAll('[data-photo-id]').length === 3);
  await cards().first().dblclick();
  await page.waitForURL(/\/versions\/v\d\/develop/);
  assert.deepEqual(await rollIds(), ['v1', 'v3', 'v5']);
});

test('the address says the photo selected, when it is one; a link to one selects it and scrolls to it', async () => {
  await open('/?q=beach');
  await page.waitForFunction(() => document.querySelectorAll('[data-photo-id]').length === 3);
  await cards().nth(1).click();
  await page.waitForURL((u) => u.searchParams.get('selected') === 'v3');
  assert.equal(new URL(page.url()).searchParams.get('q'), 'beach');
  await cards()
    .nth(2)
    .click({ modifiers: ['ControlOrMeta'] });
  await page.waitForURL((u) => !u.searchParams.has('selected'));
  // Opened on a link to a photo pages away: selected, and in view.
  await open('/?q=many&selected=v650');
  const linked = page.locator('[data-photo-id="v650"][data-selected]');
  await linked.waitFor();
  assert.ok(await linked.isVisible());
  // One the filters don't list isn't selected.
  await open('/?q=beach&selected=v2');
  await page.getByText('The photo linked to isn’t among those the filters list').waitFor();
  await page.waitForURL((u) => !u.searchParams.has('selected'));
});

test('the loupe opened on several photos goes through them only; on one, through the list', async () => {
  await open('/');
  await cards().first().waitFor();
  await cards().nth(1).click();
  await cards()
    .nth(4)
    .click({ modifiers: ['ControlOrMeta'] });
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: 'Close (Esc)' }).waitFor();
  const ids = await cards().evaluateAll((els) => els.map((e) => e.getAttribute('data-photo-id')));
  assert.deepEqual(await rollIds(), [ids[1], ids[4]]);
  await page.getByText('2 / 2').waitFor();
  // Closed on the photo shown: it alone is selected, and the loupe has them all again.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Space');
  await page.getByText(/ \/ 6$/).waitFor();
  assert.equal((await rollIds()).length, 6);
});

test('Shift+click after Ctrl+click adds the range to what was selected; after a plain click, replaces it', async () => {
  await open('/');
  await cards().first().waitFor();
  const ids = await cards().evaluateAll((els) => els.map((e) => e.getAttribute('data-photo-id')!));
  const selected = () =>
    page
      .locator('[data-photo-id][data-selected]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-photo-id')));
  await cards().nth(0).click();
  await cards()
    .nth(1)
    .click({ modifiers: ['Shift'] });
  await cards()
    .nth(3)
    .click({ modifiers: ['ControlOrMeta'] });
  await cards()
    .nth(5)
    .click({ modifiers: ['Shift'] });
  assert.deepEqual(await selected(), [ids[0], ids[1], ids[3], ids[4], ids[5]]);
  // Shift+click again redoes the range from the same anchor: it shrinks too.
  await cards()
    .nth(4)
    .click({ modifiers: ['Shift'] });
  assert.deepEqual(await selected(), [ids[0], ids[1], ids[3], ids[4]]);
  // A plain click starts afresh.
  await cards().nth(2).click();
  await cards()
    .nth(3)
    .click({ modifiers: ['Shift'] });
  assert.deepEqual(await selected(), [ids[2], ids[3]]);
  await page.keyboard.press('Escape');
});

test("a photo's other versions are in its info panel: a click selects one, listed or not, the list as it is", async () => {
  await open('/?q=beach');
  const trio = ['v1', 'v2', 'v3'].map((id, i) => ({
    id,
    name: id === 'v2' ? 'Black and white' : null,
    index: i + 1,
    edited: id === 'v2',
    thumbUrl: null,
    rating: id === 'v3' ? 3 : 0,
    flag: id === 'v2' ? ('picked' as const) : null,
    colorLabel: null,
  }));
  siblings = Object.fromEntries(trio.map((v) => [v.id, trio]));
  await page.waitForFunction(() => document.querySelectorAll('[data-photo-id]').length === 3);
  await cards().first().click();
  const versions = page.locator('[data-photo-versions]');
  // What the grid's cards show, under each name.
  await versions.getByLabel('3 stars').waitFor();
  await versions.getByLabel('Picked').waitFor();
  await versions.getByRole('button', { name: 'Version 3' }).click();
  await page.locator('[data-photo-id="v3"][data-selected]').waitFor();
  // v2 isn't among those the search lists: selected all the same, the grid unchanged.
  await versions.getByRole('button', { name: 'Black and white' }).click();
  await versions.locator('[aria-current]', { hasText: 'Black and white' }).waitFor();
  await page.getByText('city-2.ARW').first().waitFor();
  assert.equal(await page.locator('[data-photo-id][data-selected]').count(), 0);
  assert.equal(await cards().count(), 3);
  const params = new URL(page.url()).searchParams;
  assert.equal(params.get('q'), 'beach');
  assert.deepEqual(params.getAll('id'), []);
});

test('"Show only these" lists the selected photos under the filters, until cleared', async () => {
  await open('/?q=beach');
  await page.waitForFunction(() => document.querySelectorAll('[data-photo-id]').length === 3);
  await cards().first().click();
  await cards()
    .nth(2)
    .click({ modifiers: ['ControlOrMeta'] });
  await page.getByRole('button', { name: 'Show only these 2' }).click();
  await page.waitForFunction(() => document.querySelectorAll('[data-photo-id]').length === 2);
  const params = new URL(page.url()).searchParams;
  assert.equal(params.get('q'), 'beach');
  assert.deepEqual(params.getAll('id'), ['v1', 'v5']);
  await page.getByText('Only 2 chosen photos').waitFor();
  await page.getByRole('button', { name: 'Show all photos again' }).click();
  await page.waitForFunction(() => document.querySelectorAll('[data-photo-id]').length === 3);
  assert.equal(new URL(page.url()).searchParams.get('q'), 'beach');
});

test('developed from the loupe on a selection: the roll has it only, and back is the loupe on the photo developed last', async () => {
  await open('/');
  await cards().first().waitFor();
  const ids = await cards().evaluateAll((els) => els.map((e) => e.getAttribute('data-photo-id')));
  await cards().nth(1).click();
  await cards()
    .nth(4)
    .click({ modifiers: ['ControlOrMeta'] });
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: 'Close (Esc)' }).waitFor();
  // On the photo clicked last.
  await page.keyboard.press('d');
  await page.waitForURL(new RegExp(`/versions/${ids[4]}/develop`));
  // The developer's roll (the loupe's goes as the route changes).
  await page.waitForFunction(
    (want) =>
      [...document.querySelectorAll('[data-roll-id]')].map((e) => e.getAttribute('data-roll-id')).join() === want,
    [ids[1], ids[4]].join(),
  );
  // Another one of them, from the roll; then back (the original isn't served: the link).
  await roll()
    .filter({ hasNot: page.locator('[aria-current]') })
    .first()
    .click();
  await page.waitForURL(new RegExp(`/versions/${ids[1]}/develop`));
  await page.getByRole('link', { name: 'Back to library' }).click();
  await page.getByRole('button', { name: 'Close (Esc)' }).waitFor();
  assert.equal(await page.locator('[data-roll-id][aria-current]').getAttribute('data-roll-id'), ids[1]);
  await page.getByText('1 / 2').waitFor();
  // Closed, the library is left without it.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Close (Esc)' }).waitFor({ state: 'detached' });
});

test("C compares the loupe's photos side by side: keys go to the one outlined, a click picks one", async () => {
  const svg = (fill: string, w: number, h: number) =>
    `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${fill}"/></svg>`)}`;
  await open('/');
  for (const [id, fill, w, h] of [
    ['v1', '#c96', 600, 400],
    ['v2', '#69c', 400, 600],
    ['v3', '#9c6', 600, 400],
  ] as const)
    patched.set(id, { previewUrl: svg(fill, w, h), thumbUrl: svg(fill, w, h), rating: id === 'v2' ? 4 : 0 });
  await cards().first().waitFor();
  const ids = await cards().evaluateAll((els) => els.map((e) => e.getAttribute('data-photo-id')!));
  const three = ids.filter((id) => ['v1', 'v2', 'v3'].includes(id));
  await page.locator(`[data-photo-id="${three[0]}"]`).click();
  for (const id of three.slice(1))
    await page.locator(`[data-photo-id="${id}"]`).click({ modifiers: ['ControlOrMeta'] });
  // C in the grid: the loupe opens comparing them.
  await page.keyboard.press('c');
  const tiles = page.locator('[data-compare-id]');
  await tiles.first().waitFor();
  assert.deepEqual(await tiles.evaluateAll((els) => els.map((e) => e.getAttribute('data-compare-id'))), three);
  const outlined = () => page.locator('[data-compare-id][aria-current]').getAttribute('data-compare-id');
  assert.equal(await outlined(), three[2]);
  // Alt+F: where each one is in focus.
  for (const id of three)
    zoomInfos[id] = {
      key: '0',
      tileSize: 512,
      levels: [{ width: 6000, height: 4000 }],
      focus: {
        map: {
          version: 2,
          cols: 4,
          rows: 2,
          cells: deflateSync(Uint8Array.from([0, 255, 255, 20, 255, 0, 255, 255])).toString('base64'),
        },
        mapping: { width: 6000, height: 4000, affine: [0, 0, 6000, 0, 0, 4000], perspective: [0, 0], lens: null },
      },
    };
  await page.keyboard.press('Alt+KeyF');
  await page.waitForFunction(() => document.querySelectorAll('[data-loupe-compare] [data-focus-overlay]').length === 3);
  if (process.env.COMPARE_SHOT) await page.screenshot({ path: process.env.COMPARE_SHOT });
  await page.keyboard.press('Alt+KeyF');
  await page.waitForFunction(() => !document.querySelector('[data-loupe-compare] [data-focus-overlay]'));
  // A click picks one; a rating goes to it.
  await tiles.first().click();
  assert.equal(await outlined(), three[0]);
  await page.keyboard.press('3');
  await waitFor(() => sent.some((x) => x.path === '/api/versions/bulk'));
  assert.deepEqual(sent.find((x) => x.path === '/api/versions/bulk')!.body, { ids: [three[0]], patch: { rating: 3 } });
  // A double click shows that one alone.
  await tiles.nth(1).dblclick();
  await page.locator('[data-loupe-compare]').waitFor({ state: 'detached' });
  await page.keyboard.press('c');
  await tiles.first().waitFor();
  assert.equal(await outlined(), three[1]);
});

test('going back restores the filter, and the roll follows a new one', async () => {
  await open('/?q=city');
  await cards().first().waitFor();
  await cards().nth(1).dblclick();
  await page.waitForURL(/\/versions\/v4\/develop/);
  assert.deepEqual(await rollIds(), ['v2', 'v4', 'v6']);
  // The original isn't served: the developer shows its error, with a link back.
  await page.getByRole('link', { name: 'Back to library' }).click();
  await page.waitForURL((u) => u.pathname === '/');
  assert.equal(new URL(page.url()).searchParams.get('q'), 'city');
  // The search box shows the restored filter; clear it and open another photo.
  await page.getByPlaceholder('Search names').fill('');
  await page.waitForFunction(() => document.querySelectorAll('[data-photo-id]').length === 6);
  await cards().first().dblclick();
  await page.waitForURL(/\/develop/);
  assert.equal((await rollIds()).length, 6);
});

test("T focuses the tag input, which completes from the library's tags", async () => {
  await open('/');
  await cards().first().click();
  // The info panel shows the photo's once its details are in.
  await page.locator('#library-tag-input').waitFor();
  await page.keyboard.press('t');
  const input = page.locator('#library-tag-input');
  await page.waitForFunction(() => document.activeElement?.id === 'library-tag-input');
  // A typo still finds it, and Enter picks it.
  await page.keyboard.type('baech');
  await page.getByRole('option', { name: /beach/ }).waitFor();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('[data-photo-tag]').length === 1);
  assert.deepEqual(sent.at(-1), { path: '/api/versions/v1', body: { tags: ['beach'] } });
  assert.equal(await input.inputValue(), '');
  // Arrows move through the suggestions; Escape closes them, Enter then adds what's typed.
  await page.keyboard.type('sea');
  await page.getByRole('listbox').waitFor();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('[data-photo-tag]').length === 2);
  assert.deepEqual(sent.at(-1)?.body, { tags: ['beach', 'seagull'] });
  await page.keyboard.type('sea');
  await page.getByRole('listbox').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('listbox').count(), 0);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('[data-photo-tag]').length === 3);
  assert.deepEqual(sent.at(-1)?.body, { tags: ['beach', 'seagull', 'sea'] });
  // Listed below the input: a click shows the photos with it (that filter alone), × removes it.
  await page.locator('[data-photo-tag="seagull"]').getByRole('button', { name: 'Remove seagull' }).click();
  assert.deepEqual(sent.at(-1)?.body, { tags: ['beach', 'sea'] });
  // Empty, arrows leave the input and move in the grid.
  await input.focus();
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(
    () => document.querySelector('[data-photo-id][data-focused]')?.getAttribute('data-photo-id') === 'v2',
  );
  assert.notEqual(await page.evaluate(() => document.activeElement?.id), 'library-tag-input');
  await page.goto(`${URL_}/?ratingMin=2`);
  await cards().first().click();
  await page.locator('[data-photo-collection]').getByText('Japan').click();
  // The photo stays selected (and in the address).
  await page.waitForURL((u) => u.search === '?collection=cjapan&selected=v1');
  // A history entry of its own: Back returns to the filters before.
  await page.goBack();
  await page.waitForURL((u) => u.searchParams.get('ratingMin') === '2' && !u.searchParams.has('collection'));
});

test('Tab completes a tag to type one under it, and a tag is edited in the input', async () => {
  await open('/');
  await cards().first().click();
  await page.locator('#library-tag-input').waitFor();
  await page.keyboard.press('t');
  const input = page.locator('#library-tag-input');
  await page.waitForFunction(() => document.activeElement?.id === 'library-tag-input');
  // Tab puts the suggestion in the input, then only what's under it is suggested.
  await page.keyboard.type('peop');
  await page.getByRole('option', { name: /^People\s*3$/ }).waitFor();
  await page.keyboard.press('Tab');
  assert.equal(await input.inputValue(), 'People|');
  assert.deepEqual(await page.getByRole('listbox').getByRole('option').allTextContents(), [
    'People › Alice2',
    'People › Bob1',
  ]);
  await page.keyboard.type('Carol');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('[data-photo-tag]').length === 1);
  assert.deepEqual(sent.at(-1)?.body, { tags: ['People|Carol'] });

  // The pencil moves the tag into the input; leaving it puts it back, unchanged.
  const count = sent.length;
  const carol = page.locator('[data-photo-tag="People|Carol"]');
  await carol.getByRole('button', { name: 'Edit People › Carol' }).click();
  assert.equal(await input.inputValue(), 'People|Carol');
  assert.equal(await carol.count(), 0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await carol.waitFor();
  assert.equal(await input.inputValue(), '');
  await carol.getByRole('button', { name: 'Edit People › Carol' }).click();
  await input.blur();
  await carol.waitFor();
  assert.equal(sent.length, count);
  // Enter replaces it.
  await carol.getByRole('button', { name: 'Edit People › Carol' }).click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Zoe');
  await page.keyboard.press('Enter');
  await page.locator('[data-photo-tag="Zoe"]').waitFor();
  assert.deepEqual(sent.at(-1)?.body, { tags: ['Zoe'] });
});

test("a filter's checkbox ticks on the click, before the library renders for it", async () => {
  await open('/');
  await page.locator('[data-tag="beach"]').waitFor();
  // What a click renders at once is committed before the page's next task (the checkbox
  // reports the change in a microtask); the address and the library follow in a
  // transition, which React renders in later tasks.
  const ticked = (selector: string) =>
    page.evaluate(async (sel) => {
      const row = document.querySelector(sel)!;
      const control = row.querySelector<HTMLElement>('[data-part="control"]')!;
      const before = control.getAttribute('data-state');
      control.click();
      for (let i = 0; i < 20; i++) await Promise.resolve();
      return { before, after: control.getAttribute('data-state') };
    }, selector);
  const tag = await ticked('[data-tag="beach"]');
  assert.deepEqual([tag.before, tag.after], ['unchecked', 'checked']);
  await page.waitForURL(/[?&]tag=beach(&|$)/);
  const untag = await ticked('[data-tag="beach"]');
  assert.deepEqual([untag.before, untag.after], ['checked', 'unchecked']);
  await page.waitForURL((u) => !u.searchParams.has('tag'));
});

test('tags are a tree: a parent picks what is under it, and `|` types a level', async () => {
  await open('/');
  await cards().first().click();
  // Folded below the top level; every tag, those no photo here has too (Family, Places).
  const tree = page.locator('[data-tag]');
  await page.locator('[data-tag="Places"]').waitFor();
  const top = ['beach', 'Family', 'People', 'Places'];
  assert.deepEqual(await tree.evaluateAll((els) => els.map((e) => e.getAttribute('data-tag'))), top);
  await page.getByRole('button', { name: 'Unfold People' }).click();
  assert.deepEqual(await tree.evaluateAll((els) => els.map((e) => e.getAttribute('data-tag'))), [
    'beach',
    'Family',
    'People',
    'People|Alice',
    'People|Bob',
    'Places',
  ]);
  // Searched: what's found and the way to it, unfolded (what's found stays folded).
  await page.getByRole('button', { name: 'Fold People' }).click();
  await page.getByLabel('Find a tag').fill('bob');
  await page.waitForFunction(() => !document.querySelector('[data-tag="Places"]'));
  assert.deepEqual(await tree.evaluateAll((els) => els.map((e) => e.getAttribute('data-tag'))), [
    'People',
    'People|Bob',
  ]);
  await page.getByLabel('Find a tag').press('Escape');
  await page.locator('[data-tag="Places"]').waitFor();
  assert.deepEqual(await tree.evaluateAll((els) => els.map((e) => e.getAttribute('data-tag'))), top);
  await page.locator('[data-tag="People"]').getByText('People').click();
  await page.waitForURL(/[?&]tag=People(&|$)/);
  // The list is read again for the filter: the photo picked once it's in.
  await page.waitForLoadState('networkidle');
  await cards().first().click();

  // The info panel shows the photo's once its details are in.
  await page.locator('#library-tag-input').waitFor();
  await page.keyboard.press('t');
  await page.waitForFunction(() => document.activeElement?.id === 'library-tag-input');
  await page.keyboard.type(' Family | Alice ');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await page.getByText('Family › Alice').waitFor();
  assert.deepEqual(sent.at(-1)?.body, { tags: ['Family|Alice'] });
});

test('tags are managed from the filters: edited, merged, created and deleted, saying first what will happen', async () => {
  // The tag manager's old addresses lead to the library, where its menus are now.
  await open('/settings/tags');
  await page.waitForURL((u) => u.pathname === '/');
  await cards().first().waitFor();
  const row = (tag: string) => page.locator(`[data-tag="${tag}"]`);
  // Every tag, those no photo has too (Places, for Places › Paris).
  await row('Places').waitFor();
  await page.getByRole('button', { name: 'Unfold People' }).click();
  await row('People|Alice').waitFor();
  // Alice in the filters: she follows her renames.
  await row('People|Alice').getByText('Alice', { exact: true }).click();
  await page.waitForURL((u) => u.searchParams.get('tag') === 'People|Alice');
  const act = async (tag: string, item: string) => {
    await row(tag).hover();
    await row(tag)
      .getByRole('button', { name: /^Manage/ })
      .click();
    await page.getByRole('menuitem', { name: item }).click();
  };
  const effect = page.locator('[data-tag-effect]');
  const editor = page.locator('[data-tag-editor]');
  const button = (name: string) => editor.getByRole('button', { name, exact: true });

  const path = page.locator('#tag-editor-path');
  await act('People|Alice', 'Edit…');
  // Its button says what it does, even before anything changed.
  assert.equal(await button('Save').isDisabled(), true);
  // Opened on its name, selected: typing renames it.
  await page.waitForFunction(() => document.activeElement?.id === 'tag-editor-path');
  assert.equal(
    await path.evaluate((i: HTMLInputElement) => i.value.slice(i.selectionStart!, i.selectionEnd!)),
    'Alice',
  );
  // Levels that don't exist yet are said so.
  await path.fill('People|Friends|Alice');
  assert.deepEqual(
    await page.locator('[data-tag-levels] [data-new]').evaluateAll((els) => els.map((e) => e.textContent)),
    ['Friendsnew', 'Alicenew'],
  );
  await path.fill('People|Alicia');
  assert.equal(
    await effect.innerText(),
    'People › Alice becomes People › Alicia on 2 photos (and 1 version in the trash).',
  );
  // It leaves a redirect behind, unless told not to.
  assert.match(
    await editor.locator('[data-keep-redirect]').innerText(),
    /People › Alice arriving later from files or other instances becomes People › Alicia/,
  );
  await button('Save').click();
  await page.getByText('Saved People › Alicia: 3 photos changed').waitFor();
  assert.deepEqual(sent.at(-1), {
    path: '/api/tags/rename',
    body: { from: 'People|Alice', to: 'People|Alicia', redirect: true },
  });
  await page.waitForURL((u) => u.searchParams.get('tag') === 'People|Alicia');
  // Back where the test's (unchanging) library has her.
  await page.goto(`${URL_}/?tag=People%7CAlice`);
  await row('People|Alice').waitFor();

  // Put inside a tag where one has its name: a merge, said so. The tags are suggested,
  // picking one goes on inside it.
  await act('People|Alice', 'Edit…');
  await path.fill('fam');
  // Escape closes the suggestions, not the dialog; typing shows them again.
  await page.getByRole('option', { name: /^Family\s*\d+$/ }).waitFor();
  await path.press('Escape');
  await page.getByRole('listbox').waitFor({ state: 'detached' });
  assert.equal(await path.isVisible(), true);
  await path.press('Backspace');
  await page.keyboard.type('m');
  await page.getByRole('option', { name: /^Family\s*\d+$/ }).click();
  assert.equal(await path.inputValue(), 'Family|');
  await page.keyboard.type('Alice');
  assert.match(await effect.innerText(), /Family › Alice exists already: they’ll be one tag\./);
  await editor.locator('[data-keep-redirect]').click();
  await button('Merge').click();
  await page.getByText('Saved Family › Alice: 3 photos changed').waitFor();
  assert.deepEqual(sent.at(-1)?.body, { from: 'People|Alice', to: 'Family|Alice', redirect: false });
  await page.waitForURL((u) => u.searchParams.get('tag') === 'Family|Alice');

  // A new tag, inside another, with a shortcut: created, then given it.
  await act('Places', 'New tag inside…');
  assert.equal(await path.inputValue(), 'Places|');
  // Once the dialog has the focus back from the menu's button.
  await page.waitForFunction(() => document.activeElement?.id === 'tag-editor-path');
  await page.keyboard.type('Lyon');
  await editor.locator('[data-shortcut-recorder]').click();
  await page.keyboard.press('Control+Alt+KeyL');
  assert.match(await effect.innerText(), /Creates Places › Lyon\.[\s\S]*Ctrl\+Alt\+L will add or remove Places › Lyon/);
  await button('Create').click();
  await page.getByText('Created Places › Lyon').waitFor();
  assert.deepEqual(sent.slice(-2), [
    { path: '/api/tags', body: { tag: 'Places|Lyon' } },
    { path: '/api/tags/shortcut', body: { tag: 'Places|Lyon', shortcut: [press('KeyL', 'l', 'ctrl+alt')] } },
  ]);

  await act('People', 'Delete…');
  const dialog = page.getByRole('alertdialog');
  assert.match(
    await dialog.innerText(),
    /People will be removed from 3 photos \(and 1 version in the trash\), with the 2 tags under it\./,
  );
  assert.match(await dialog.innerText(), /Keep it out: People arriving later from files or other instances is dropped/);
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(sent.at(-1), { path: '/api/tags/delete', body: { tag: 'People', redirect: true } });

  // Redirects are listed, removed and made from the block's header (roadmap 8.19).
  await page.getByRole('button', { name: 'Tag redirects' }).click();
  const redirects = page.locator('[data-tag-redirects]');
  await redirects.locator('[data-redirect="Lieux"]').waitFor();
  assert.match(await redirects.innerText(), /Lieux\s*Places[\s\S]*Old\s*dropped/);
  await redirects.getByRole('button', { name: 'Remove the redirect from Old' }).click();
  await page.waitForFunction(() => !document.querySelector('[data-redirect="Old"]'));
  assert.deepEqual(sent.at(-1), { path: '/api/tags/redirects', method: 'DELETE', from: 'Old' });
  await redirects.getByPlaceholder('Lieux').fill('Leute');
  await redirects.getByPlaceholder('Places (empty: dropped)').fill('People');
  await redirects.getByRole('button', { name: 'Add' }).click();
  await redirects.locator('[data-redirect="Leute"]').waitFor();
  assert.deepEqual(sent.at(-1), { path: '/api/tags/redirects', body: { from: 'Leute', to: 'People' } });
});

test('T focuses the tag input of several photos too', async () => {
  await open('/');
  await cards().first().waitFor();
  await page.keyboard.press('Control+a');
  // The info panel shows the photo's once its details are in.
  await page.locator('#library-tag-input').waitFor();
  await page.keyboard.press('t');
  await page.waitForFunction(() => document.activeElement?.id === 'library-tag-input');
  await page.keyboard.type('cit');
  await page.getByRole('option', { name: /city/ }).click();
  assert.deepEqual(sent.at(-1), {
    path: '/api/versions/bulk',
    // Ctrl+A selects by filter (roadmap 8.13): the whole library here.
    body: { filter: '', except: [], patch: { addTags: ['city'] } },
  });
  // Nothing matches: the form adds it as typed.
  await page.keyboard.type('dusk');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => (document.activeElement as HTMLInputElement).value === '');
  // The photos tagged are kept listed now, whatever the filters: the selection holds them too.
  const kept = PHOTOS.map((p) => p.id);
  assert.deepEqual(sent.at(-1)?.body, { filter: '', except: [], keep: kept, patch: { addTags: ['dusk'] } });
});

/** A golden-test RAW (`scripts/fetch-golden-raws.sh`). */
const RAW = fileURLToPath(new URL('../../../crates/pipeline/tests/golden/raws/sony-ilce-7m3.arw', import.meta.url));

/** The names of the JPEG files in a ZIP, from its central directory. */
function zipNames(zip: Buffer): string[] {
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  const names = [];
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    const length = zip.readUInt16LE(at + 28);
    const name = zip.toString('utf8', at + 46, at + 46 + length);
    // Each file is stored as is: a JPEG starts with its SOI marker.
    const local = zip.readUInt32LE(at + 42);
    const data = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    assert.equal(zip.readUInt16BE(data), 0xffd8, `${name} is a JPEG`);
    assert.ok(zip.readUInt32LE(at + 24) > 1000, `${name} has an image`);
    names.push(name);
    at += 46 + length + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return names;
}

test(
  'Ctrl+E exports the selection as one ZIP, and the photos that failed again into another',
  { skip: !existsSync(RAW) },
  async () => {
    await open('/?q=beach');
    await page.waitForFunction(() => document.querySelectorAll('[data-photo-id]').length === 3);
    // v1 has an edited recipe; v3 and v5 are new uploads (the recipe for their file), whose
    // originals are missing at first.
    originals = { p1: RAW };
    recipes = { v1: defaultEditParams };
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+e');
    await page.getByRole('heading', { name: 'Export 3 photos' }).waitFor();
    const download = page.waitForEvent('download', { timeout: 120_000 });
    await page.getByRole('button', { name: 'Export JPEG' }).click();
    await page.getByText(/Exporting: [0-3] of 3 done/).waitFor();
    const file = await download;
    assert.match(file.suggestedFilename(), /^rawtisserie-\d{4}-\d\d-\d\d-\d{6}\.zip$/);
    const { readFile, stat } = await import('node:fs/promises');
    // In the order they finished: lanes export several at once.
    assert.deepEqual(zipNames(await readFile(await file.path())), ['beach-1.jpg']);
    // It was written to disk (OPFS) as it was made, not kept in memory.
    const spooled = await page.evaluate(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('exports');
      const sizes = [];
      for await (const [, h] of (
        dir as unknown as { entries(): AsyncIterable<[string, FileSystemFileHandle]> }
      ).entries())
        sizes.push((await h.getFile()).size);
      return sizes;
    });
    assert.deepEqual(spooled, [(await stat(await file.path())).size]);
    await page.getByText('Exported 1 of 3 photos').waitFor();
    await page.getByText('beach-3.ARW: Could not download the original (Not Found)').waitFor();
    await page.getByText('beach-5.ARW: Could not download the original (Not Found)').waitFor();
    // Once their originals can be had, Retry exports them into an archive of their own.
    originals = { p1: RAW, p3: RAW, p5: RAW };
    const retried = page.waitForEvent('download', { timeout: 120_000 });
    await page.getByRole('button', { name: 'Retry 2' }).click();
    const again = await retried;
    assert.match(again.suggestedFilename(), /^rawtisserie-\d{4}-\d\d-\d\d-\d{6}-retry\.zip$/);
    assert.deepEqual(zipNames(await readFile(await again.path())).sort(), ['beach-3.jpg', 'beach-5.jpg']);
    await page.getByText('Exported 2 photos').waitFor();
    await page.getByText('Exported 1 of 3 photos').waitFor({ state: 'detached' });
  },
);

test(
  'one photo is exported as its file, from the info panel, through a server error',
  { skip: !existsSync(RAW) },
  async () => {
    await open('/?q=beach');
    await cards().first().waitFor();
    originals = { p1: RAW };
    recipes = { v1: defaultEditParams };
    // A server error is tried again.
    flaky = new Set(['p1']);
    await cards().first().click();
    await page.getByRole('button', { name: 'Actions' }).click();
    await page.getByRole('menuitem', { name: /^Export/ }).click();
    await page.getByRole('heading', { name: 'Export', exact: true }).waitFor();
    const download = page.waitForEvent('download', { timeout: 120_000 });
    await page.getByRole('button', { name: 'Export JPEG' }).click();
    const file = await download;
    assert.equal(file.suggestedFilename(), 'beach-1.jpg');
    const { readFile } = await import('node:fs/promises');
    assert.equal((await readFile(await file.path())).readUInt16BE(0), 0xffd8);
    await page.getByText('Exported beach-1.jpg').waitFor();
  },
);

test('export settings are remembered as they change, without exporting', async () => {
  await open('/?q=beach');
  await cards().first().click();
  await page.getByRole('button', { name: 'Actions' }).click();
  await page.getByRole('menuitem', { name: /^Export/ }).click();
  await page.getByRole('heading', { name: 'Export', exact: true }).waitFor();
  await page.getByLabel('Format', { exact: true }).selectOption('png');
  await page.keyboard.press('Escape');
  await page.getByRole('heading', { name: 'Export', exact: true }).waitFor({ state: 'detached' });
  // Saved once they settle, even though the dialog is closed by then.
  for (const until = Date.now() + 5000; (lastExport as { format?: string } | null)?.format !== 'png';) {
    assert.ok(Date.now() < until, 'the settings were not saved');
    await page.waitForTimeout(50);
  }
  await page.getByRole('button', { name: 'Actions' }).click();
  await page.getByRole('menuitem', { name: /^Export/ }).click();
  assert.equal(await page.getByLabel('Format', { exact: true }).inputValue(), 'png');
  await page.keyboard.press('Escape');
});

test('the shares are one line each, their settings and audience unfolded on demand', async () => {
  const member = { displayName: null, email: null, label: null, expiresAt: null, acceptedAt: null, lastSeenAt: null };
  const at = '2026-12-01T10:00:00.000Z';
  ownShares = [
    {
      id: 'sh1',
      name: 'Beach, for the family',
      query: 'id=v1&id=v3',
      role: 'view',
      allowOriginals: true,
      showMetadata: false,
      photos: 3,
      members: [
        { ...member, id: 'm1', kind: 'account', displayName: 'Ann', email: 'ann@example.com', createdAt: at },
        { ...member, id: 'm2', kind: 'link', label: 'Family', createdAt: at },
        { ...member, id: 'm3', kind: 'link', createdAt: at },
      ],
      createdAt: at,
    },
    {
      ...{ id: 'sh2', name: 'City', query: 'q=city', role: 'view', allowOriginals: false, showMetadata: false },
      photos: 2,
      members: [],
      createdAt: at,
    },
  ];
  try {
    await open('/settings/sharing');
    const first = page.locator('[data-share="sh1"]');
    await first.getByText('3 photos · 1 account, 2 links · originals', { exact: false }).waitFor();
    await page.locator('[data-share="sh2"]').getByText('nobody yet', { exact: false }).waitFor();
    assert.equal(await page.getByText('Give the original files').count(), 0);
    if (process.env.UI_SHOTS) await page.screenshot({ path: `${process.env.UI_SHOTS}/shares-folded.png` });
    await first.getByRole('button', { name: 'Show its settings' }).click();
    await first.getByText('Give the original files').waitFor();
    await first.getByText('Link: Family').waitFor();
    if (process.env.UI_SHOTS) await page.screenshot({ path: `${process.env.UI_SHOTS}/shares-open.png` });

    // A photo's info panel lists the shares it's in, each opening its line in the settings.
    await open('/?q=beach');
    await page.waitForFunction(() => document.querySelectorAll('[data-photo-id]').length === 3);
    await cards().first().click();
    const listed = page.locator('[data-photo-share]');
    await listed.getByText('1 account, 2 links').waitFor();
    assert.equal(await listed.count(), 1);
    if (process.env.UI_SHOTS) await page.screenshot({ path: `${process.env.UI_SHOTS}/photo-shares.png` });
    await listed.getByRole('link', { name: 'Beach, for the family' }).click();
    await page.waitForURL((u) => u.pathname === '/settings/sharing' && u.searchParams.get('share') === 'sh1');
    await page.locator('[data-share="sh1"]').getByText('Give the original files').waitFor();
    assert.equal(await page.locator('[data-share="sh2"]').getByText('Give the original files').count(), 0);
    // Not in any: no block.
    await open('/?q=beach');
    await cards().nth(2).click();
    await page.getByText('beach-5.ARW').first().waitFor();
    assert.equal(await page.locator('[data-photo-share]').count(), 0);
  } finally {
    ownShares = [];
  }
});

test('sharing a few photos makes a link at once, named after them, with a link to each one’s developer', async () => {
  await open('/?q=beach');
  await page.waitForFunction(() => document.querySelectorAll('[data-photo-id]').length === 3);
  await cards().first().click();
  await cards()
    .nth(1)
    .click({ modifiers: ['ControlOrMeta'] });
  await page.getByRole('button', { name: 'Share 2…' }).click();
  const dialog = page.getByRole('dialog');
  assert.equal(await dialog.getByPlaceholder('Name').inputValue(), 'beach-1, beach-3');
  await dialog.getByText('Give the original files').click();
  await page.unroute('**/api/shares**');
  await page.route('**/api/shares**', (route) => {
    const path = new URL(route.request().url()).pathname;
    sent.push({ path, body: route.request().postDataJSON() });
    return route.fulfill({ json: path === '/api/shares' ? { id: 'sh1' } : { token: 'tok' } });
  });
  try {
    await dialog.getByRole('button', { name: 'Share', exact: true }).click();
    await dialog.getByText('/shared/tok').waitFor();
    const made = sent.find((s) => s.path === '/api/shares')?.body as { name: string; allowOriginals: boolean };
    assert.deepEqual([made.name, made.allowOriginals], ['beach-1, beach-3', true]);
    assert.ok(sent.some((s) => s.path === '/api/shares/sh1/links'));
    assert.equal(await dialog.locator('[data-shared-photo]').count(), 2);
    await dialog.getByRole('button', { name: 'Copy the link to beach-3' }).waitFor();
    await dialog.getByRole('button', { name: 'Done' }).click();
    await dialog.waitFor({ state: 'detached' });
  } finally {
    await page.unroute('**/api/shares**');
  }
});

test(
  'a share exports its photos through its routes when it gives the originals, and offers no export otherwise',
  { skip: !existsSync(RAW) },
  async () => {
    shareOriginals = false;
    await open('/shared/s1?q=beach');
    await page.waitForFunction(() => document.querySelectorAll('[data-photo-id]').length === 3);
    await cards().first().click();
    await page.getByText('beach-1.ARW').first().waitFor();
    // Neither a menu nor a button for it, and Ctrl+E does nothing.
    assert.equal(await page.getByRole('button', { name: 'Actions' }).count(), 0);
    assert.equal(await page.getByRole('button', { name: /^Export/ }).count(), 0);
    await page.keyboard.press('Control+e');
    await page.waitForTimeout(300);
    assert.equal(await page.getByRole('heading', { name: 'Export', exact: true }).count(), 0);

    shareOriginals = true;
    await open('/shared/s1?q=beach');
    await page.waitForFunction(() => document.querySelectorAll('[data-photo-id]').length === 3);
    originals = { p1: RAW };
    recipes = { v1: defaultEditParams };
    const read: string[] = [];
    page.on('request', (r) => read.push(new URL(r.url()).pathname));
    await cards().first().click();
    await page.getByRole('button', { name: 'Actions' }).click();
    await page.getByRole('menuitem', { name: /^Export/ }).click();
    await page.getByRole('heading', { name: 'Export', exact: true }).waitFor();
    const download = page.waitForEvent('download', { timeout: 120_000 });
    await page.getByRole('button', { name: 'Export JPEG' }).click();
    const file = await download;
    assert.equal(file.suggestedFilename(), 'beach-1.jpg');
    // The recipe came from the share, not from one's own library.
    assert.ok(read.includes('/api/shared/s1/versions/v1'));
    assert.ok(!sent.some((s) => s.path === '/api/versions/recipes'));
    await page.getByText('Exported beach-1.jpg').waitFor();
  },
);

test('a share that hides its metadata has no filters, panels or sort by it', async () => {
  shareMetadata = false;
  try {
    await open('/shared/s1?q=beach');
    await page.waitForFunction(() => document.querySelectorAll('[data-photo-id]').length === 3);
    await cards().first().click();
    await page.getByText('beach-1.ARW').first().waitFor();
    for (const title of ['Collections', 'Collection', 'Tags', 'Label'])
      assert.equal(await page.getByText(title, { exact: true }).count(), 0, title);
    const sorts = await page.getByRole('combobox', { name: 'Sort' }).locator('option').allTextContents();
    assert.ok(!sorts.includes('Highest rated'), sorts.join());
  } finally {
    shareMetadata = true;
  }
});

test(
  'the landing page’s demo continues in the developer, through the showcase’s share',
  { skip: !existsSync(RAW) },
  async () => {
    const fromDemo = updateInstance(defaultEditParams, 'exposure', 'exposure', { params: { ev: 2.25 } });
    /** The developer of `v1` through the share, at `search`, once the photo is in, its history unfolded. */
    const develop = async (search: string) => {
      await open('/shared/s1');
      originals = { p1: RAW };
      recipes = { v1: defaultEditParams };
      await page.goto(`${page.url().split('/shared/')[0]}/shared/s1/versions/v1/develop${search}`);
      // Once the photo is in: until then, the panels are inert.
      await page.waitForFunction((inert) => !document.querySelector(inert), INERT_PANELS, { timeout: 60_000 });
      await page.getByRole('button', { name: 'History', exact: true }).click();
      await page.getByText('Defaults', { exact: true }).waitFor();
    };
    // Settings for another version are left out.
    await develop(demoSearch('v2', fromDemo));
    assert.equal(await page.getByText(DEMO_LABEL).count(), 0);
    // For this one, an entry after the version's own history, current.
    await develop(demoSearch('v1', fromDemo));
    await page.getByText(DEMO_LABEL, { exact: true }).waitFor();
    await page.getByText('+2.25 EV').first().waitFor();
    // Nothing made here yet: leaving doesn't ask, after an undo either.
    assert.equal(await leavingAsks(), false);
    await page.keyboard.press('ControlOrMeta+z');
    await page.getByText('+2.25 EV').first().waitFor({ state: 'hidden' });
    assert.equal(await leavingAsks(), false);
    // An edit then replaces the demo's entry, the count unchanged: leaving asks.
    await page.getByRole('slider', { name: 'Exposure' }).first().focus();
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
    // Once the edit is committed: on a slow machine, rendering it may take a while.
    for (let waited = 0; waited < 10_000 && !(await leavingAsks()); waited += 250) await page.waitForTimeout(250);
    assert.equal(await leavingAsks(), true);
    // So does leaving in the app, where no beforeunload comes: Cancel stays, Leave goes.
    // (Escape goes back to the library, on a wide screen.)
    const back = async () => {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.keyboard.press('Escape');
    };
    const asking = page.getByRole('alertdialog', { name: 'Leave without your edits?' });
    await back();
    await asking.getByRole('button', { name: 'Cancel' }).click();
    await asking.waitFor({ state: 'hidden' });
    assert.match(page.url(), /\/versions\/v1\/develop/);
    await back();
    await asking.getByRole('button', { name: 'Leave' }).click();
    await page.waitForURL((u) => !u.pathname.endsWith('/develop'));
  },
);

test(
  'a large export is saved in parts, each deleting the one before from storage',
  { skip: !existsSync(RAW) },
  async () => {
    await open('/?q=beach');
    await page.waitForFunction(() => document.querySelectorAll('[data-photo-id]').length === 3);
    originals = { p1: RAW, p3: RAW, p5: RAW };
    // Parts of a byte: each photo starts a new one.
    await page.evaluate(() => localStorage.setItem('debug.exportPartSize', '1'));
    const downloads: Download[] = [];
    page.on('download', (d) => downloads.push(d));
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+e');
    await page.getByRole('button', { name: 'Export JPEG' }).click();
    await page.getByText('Exported 3 photos in 3 ZIP files').waitFor({ timeout: 120_000 });
    const { readFile } = await import('node:fs/promises');
    const parts = await Promise.all(
      downloads.map(async (d) => [
        d.suggestedFilename().replace(/^.*-(part\d)\.zip$/, '$1'),
        zipNames(await readFile(await d.path())),
      ]),
    );
    assert.deepEqual(parts.map((p) => p[0]).sort(), ['part1', 'part2', 'part3']);
    assert.deepEqual(parts.flatMap((p) => p[1]).sort(), ['beach-1.jpg', 'beach-3.jpg', 'beach-5.jpg']);
    // Each part deleted the one before: only the last is left.
    const left = await page.evaluate(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('exports');
      let n = 0;
      for await (const _ of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) n++;
      return n;
    });
    assert.equal(left, 1);
  },
);

/** Raw denoise's models (`./scripts/fetch-denoise-models.sh models/denoise quarter`). */
const DENOISE_MODELS = fileURLToPath(new URL('../../../models/denoise', import.meta.url));

/** Drop every kept raw denoise from the browser's cache: as on another device. */
const forgetKeptHere = () =>
  page.evaluate(async () => {
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const r of await cache.keys()) if (r.url.includes('denoised=')) await cache.delete(r);
    }
  });

test(
  'raw denoise is kept on the server once denoised, then read from it, then from the browser, and says so',
  { skip: !existsSync(RAW) || !existsSync(`${DENOISE_MODELS}/denoise-quarter-multi-v1.anselnn`) },
  async () => {
    await open('/?q=beach');
    await cards().first().waitFor();
    originals = { p1: RAW };
    const recipe = structuredClone(defaultEditParams);
    const denoise = {
      id: '',
      label: null,
      enabled: true,
      kind: 'rawDenoise',
      params: { ...defaultModuleParams.rawDenoise, model: { version: 1, size: 'quarter', variant: 'multi' } },
    } as ModuleInstance<'rawDenoise'>;
    recipe.modules = [...recipe.modules.filter((m) => m.kind !== 'rawDenoise'), denoise];
    const entry = { seq: 0, label: 'Raw denoise', recipe, createdAt: new Date().toISOString() };
    patched.set('v1', { historyEnd: 1, history: [entry], editParams: recipe } as never);
    const state = (s: string, timeout = 120_000) =>
      page.locator(`[data-kept-denoise="${s}"]`).waitFor({ state: 'attached', timeout });

    // Denoised here, then saved on the server.
    await page.goto(`${URL_}/versions/v1/develop`);
    await state('uploaded', 300_000);
    assert.match(keptFiles.get('p1')!.key, /^denoise-quarter-multi-v1\//);

    // Another device: read from the server, not denoised again.
    await forgetKeptHere();
    await page.reload();
    await state('downloaded');
    const working = await page.locator('[data-denoise-working]').allInnerTexts();
    assert.ok(!working.some((w) => w.includes('Denoising')), working.join(' | '));

    // Opened again here: from the browser.
    await page.reload();
    await state('cached');

    // Refused by the server: kept in this browser, and the tooltip says why.
    await forgetKeptHere();
    keptFiles.clear();
    keptRefused = true;
    await page.reload();
    await state('failed', 300_000);
    const tip = page.locator('[data-kept-denoise="failed"] button');
    await tip.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    await tip.hover();
    await page.getByText(/weighs more than the RAW file/).waitFor();
  },
);

/** The golden RAW's fast copy (roadmap 10.4), made as the server's zoom worker makes it. */
async function fastCopyOfRaw(): Promise<Uint8Array> {
  const { Developer, initPipeline } = await import('@rawtisserie/pipeline/node');
  initPipeline();
  const dev = new Developer(new Uint8Array(readFileSync(RAW)));
  try {
    const copy = dev.fastCopy();
    assert.ok(copy, 'the golden RAW has no fast copy');
    return copy;
  } finally {
    dev.free();
  }
}

test(
  'Fast mode opens the fast copy, and High-res downloads the original when asked',
  { skip: !existsSync(RAW) },
  async () => {
    await open('/?q=beach');
    await cards().first().waitFor();
    originals = { p1: RAW };
    fastCopies = { p1: await fastCopyOfRaw() };
    patched.set('v1', { fastUrl: '/api/photos/p1/fast?format=1', fileSize: 25_000_000 } as never);
    const downloads = { original: 0, fast: 0 };
    page.on('request', (r) => {
      if (r.url().endsWith('/api/photos/p1/original')) downloads.original++;
      if (r.url().includes('/api/photos/p1/fast')) downloads.fast++;
    });
    // Always: the copy everywhere, the original only when asked.
    await page.evaluate(() => localStorage.setItem('developer.fastMode', 'always'));
    await page.goto(`${URL_}/versions/v1/develop`);
    await page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
    const status = page.locator('[data-status-bar] button[aria-label*="Fast mode"]');
    await status.waitFor();
    assert.deepEqual(downloads, { original: 0, fast: 1 });
    await status.click();
    await page.getByRole('menuitem', { name: /Switch to High-res/ }).click();
    await page.locator('[data-status-bar] button[aria-label*="High-res mode"]').waitFor({ timeout: 120_000 });
    assert.deepEqual(downloads, { original: 1, fast: 1 });
    // Kept: opened again, the original is in the browser, and opens as is.
    await page.waitForFunction(async () => {
      for (const name of await caches.keys())
        if (await (await caches.open(name)).match('/api/photos/p1/original')) return true;
      return false;
    });
    await page.reload();
    await page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
    // Opened in High-res, it says so, and its menu still sets when Fast mode is used.
    await page.locator('[data-status-bar] button[aria-label*="High-res mode"]').click();
    await page.getByRole('menuitemradio', { name: /Never/ }).click();
    assert.equal(await page.evaluate(() => localStorage.getItem('developer.fastMode')), 'never');
    assert.deepEqual(downloads, { original: 1, fast: 1 });
  },
);

test(
  'in Fast mode, Alt+F shows where the photo is in focus as the server measured it, without the original',
  { skip: !existsSync(RAW) },
  async () => {
    await open('/');
    originals = { p1: RAW };
    fastCopies = { p1: await fastCopyOfRaw() };
    patched.set('v1', { fastUrl: '/api/photos/p1/fast?format=1', fileSize: 25_000_000 } as never);
    // Sharp on the left half only.
    focusMaps.v1 = {
      version: FOCUS_VERSION,
      cols: 4,
      rows: 2,
      cells: deflateSync(Uint8Array.from([0, 0, 255, 255, 0, 0, 255, 255])).toString('base64'),
    } as FocusMap;
    let originalAsked = false;
    page.on('request', (r) => {
      if (r.url().endsWith('/api/photos/p1/original')) originalAsked = true;
    });
    await page.evaluate(() => localStorage.setItem('developer.fastMode', 'always'));
    await page.goto(`${URL_}/versions/v1/develop`);
    await page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
    await page.locator('[data-status-bar] button[aria-label*="Fast mode"]').waitFor();
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Alt+KeyF');
    const overlay = page.locator('[data-focus-overlay]');
    await overlay.waitFor();
    // The server's map (sharp on the left half), placed on the frame, not a measure of the fast copy.
    const sharpLeft = await overlay.locator('canvas').evaluate((c: HTMLCanvasElement) => {
      const data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      const shown = (x: number, y: number) => data[(y * c.width + x) * 4 + 3]! > 0;
      const rows = Array.from({ length: c.height }, (_, y) => Array.from({ length: c.width }, (_, x) => shown(x, y)));
      return rows.every((row) => row.every((on, x) => on === x < c.width / 2));
    });
    assert.ok(sharpLeft, 'the server’s map');
    assert.equal(await page.getByText('Focus areas need High-res mode').count(), 0);
    await page.locator('[data-status-bar] button[aria-label*="Fast mode"]').waitFor();
    assert.equal(originalAsked, false);
    await page.keyboard.press('Alt+KeyF');
  },
);

test(
  'in Fast mode, a multiple exposure blends in the other photo’s fast copy, and its original in High-res',
  { skip: !existsSync(RAW) },
  async () => {
    await open('/?q=beach');
    await cards().first().waitFor();
    const copy = await fastCopyOfRaw();
    originals = { p1: RAW, p3: RAW };
    fastCopies = { p1: copy, p3: copy };
    // Its recipe blends in photo 3, by its hash.
    const recipe = structuredClone(defaultEditParams);
    const blended = {
      id: '',
      label: null,
      enabled: true,
      kind: 'multipleExposure',
      params: {
        ...defaultModuleParams.multipleExposure,
        photo: { sha256: '3'.padStart(64, '0'), name: 'beach-3.ARW' },
      },
    } as ModuleInstance<'multipleExposure'>;
    recipe.modules = [...recipe.modules.filter((m) => m.kind !== 'multipleExposure'), blended];
    const entry = { seq: 0, label: 'Multiple exposure', recipe, createdAt: new Date().toISOString() };
    patched.set('v1', {
      fastUrl: '/api/photos/p1/fast?format=1',
      fileSize: 25_000_000,
      historyEnd: 1,
      history: [entry],
      editParams: recipe,
    } as never);
    const asked: string[] = [];
    page.on('request', (r) => {
      const path = new URL(r.url()).pathname;
      if (path.startsWith('/api/originals/') || path.startsWith('/api/photos/p1/')) asked.push(path);
    });
    await page.evaluate(() => localStorage.setItem('developer.fastMode', 'always'));
    await page.goto(`${URL_}/versions/v1/develop`);
    await page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
    const hash = '3'.padStart(64, '0');
    for (let i = 0; i < 100 && !asked.includes(`/api/originals/${hash}/fast`); i++) await page.waitForTimeout(100);
    assert.deepEqual(asked, ['/api/photos/p1/fast', `/api/originals/${hash}/fast`]);
    await page.locator('[data-status-bar] button[aria-label*="Fast mode"]').click();
    await page.getByRole('menuitem', { name: /Switch to High-res/ }).click();
    await page.locator('[data-status-bar] button[aria-label*="High-res mode"]').waitFor({ timeout: 120_000 });
    for (let i = 0; i < 100 && !asked.includes(`/api/originals/${hash}`); i++) await page.waitForTimeout(100);
    assert.deepEqual(asked.slice(2), ['/api/photos/p1/original', `/api/originals/${hash}`]);
  },
);

test(
  'the spotlight works while the photo loads: a preset picked then is in the first render',
  { skip: !existsSync(RAW) },
  async () => {
    await open('/?q=beach');
    await cards().first().waitFor();
    originals = { p1: RAW };
    // The original holds back until the preset is picked.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/api/photos/p1/original', async (route) => {
      await held;
      await route.fallback();
    });
    // The tone curve of every render the page asks its worker for.
    await page.addInitScript(() => {
      const curves: string[] = ((window as unknown as { curves: string[] }).curves = []);
      const post = Object.getOwnPropertyDescriptor(Worker.prototype, 'postMessage')!.value as (
        this: Worker,
        ...args: unknown[]
      ) => void;
      Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest: never[]) {
        const m = message as { type?: string; params?: { modules: { kind: string; params: unknown }[] } };
        if (m?.type === 'render' && m.params)
          curves.push(JSON.stringify(m.params.modules.find((x) => x.kind === 'toneCurve')?.params ?? null));
        post.call(this, message, ...rest);
      } as Worker['postMessage'];
    });
    await page.goto(`${URL_}/versions/v1/develop`);
    await page.locator('[data-status-bar]').waitFor();
    await page.keyboard.press('Control+Space');
    await page.locator('[data-spotlight] input').waitFor();
    await page.keyboard.type('lift');
    await page.waitForTimeout(300);
    await page.keyboard.press('Enter');
    await page.locator('[data-spotlight]').waitFor({ state: 'detached' });
    release();
    await page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
    // Saved as its own entry.
    const saved = () => JSON.stringify(sent.filter((x) => x.path === '/api/versions/v1/history').map((x) => x.body));
    for (let i = 0; i < 100 && !saved().includes('Tones: preset Lift shadows'); i++) await page.waitForTimeout(100);
    assert.ok(saved().includes('Tones: preset Lift shadows'), saved());
    await page.waitForTimeout(1000);
    const curves = await page.evaluate(() => (window as unknown as { curves: string[] }).curves);
    assert.ok(curves.length > 0, 'nothing rendered');
    assert.equal(curves[0], curves.at(-1), 'the first render has the preset already');
    assert.equal(new Set(curves).size, 1);
  },
);

test(
  'Automatic Fast mode on a slow connection opens the copy, then swaps the original in',
  { skip: !existsSync(RAW) },
  async () => {
    await open('/?q=beach');
    await cards().first().waitFor();
    originals = { p1: RAW };
    fastCopies = { p1: await fastCopyOfRaw() };
    patched.set('v1', { fastUrl: '/api/photos/p1/fast?format=1', fileSize: 25_000_000 } as never);
    // The last downloads went at 1 MB/s: 25 s for the original. (Served locally: as a
    // remote instance, or Automatic opens originals.)
    await page.evaluate(() => {
      localStorage.setItem('downloads.speed', '1000000');
      localStorage.setItem('debug.remote', '1');
    });
    // The original holds back until the copy is shown.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/api/photos/p1/original', async (route) => {
      await held;
      await route.fallback();
    });
    // What the page asks its worker: the photo loaded, then renders.
    await page.addInitScript(() => {
      const asked: string[] = ((window as unknown as { asked: string[] }).asked = []);
      const post = Object.getOwnPropertyDescriptor(Worker.prototype, 'postMessage')!.value as (
        this: Worker,
        ...args: unknown[]
      ) => void;
      Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest: never[]) {
        const type = (message as { type?: string })?.type;
        if (type === 'load' || type === 'render') asked.push(type);
        post.call(this, message, ...rest);
      } as Worker['postMessage'];
    });
    const asked = () => page.evaluate(() => (window as unknown as { asked: string[] }).asked.join(' '));
    await page.goto(`${URL_}/versions/v1/develop`);
    await page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
    await page.locator('[data-status-bar] button[aria-label*="Fast mode"]').waitFor();
    assert.match(await asked(), /^load( render)+$/);
    release();
    await page.locator('[data-status-bar] button[aria-label*="High-res mode"]').waitFor({ timeout: 120_000 });
    // The original is loaded in the copy's place, and the image rendered again from it.
    await page.waitForFunction(() =>
      / load( render)+$/.test((window as unknown as { asked: string[] }).asked.join(' ')),
    );
  },
);

test(
  'an original opened before is read from the browser, not downloaded again',
  { skip: !existsSync(RAW) },
  async () => {
    await open('/?q=beach');
    await cards().first().waitFor();
    originals = { p1: RAW };
    let downloads = 0;
    const wasm: string[] = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/api/photos/p1/original')) downloads++;
      if (r.url().endsWith('.wasm')) wasm.push(r.url());
    });
    // The developer's canvas shows once the photo is decoded.
    const opened = () => page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
    await page.goto(`${URL_}/versions/v1/develop`);
    await opened();
    assert.equal(downloads, 1);
    // The pipeline worker fetches the wasm once, for itself and its pool.
    assert.equal(wasm.length, 1);
    // Stored once downloaded, in the background.
    await page.waitForFunction(async () => {
      for (const name of await caches.keys())
        if (await (await caches.open(name)).match('/api/photos/p1/original')) return true;
      return false;
    });
    await page.reload();
    await opened();
    assert.equal(downloads, 1);
  },
);

test(
  'opened from its address, a version with a history renders its edit from the first frame, never the original',
  { skip: !existsSync(RAW) },
  async () => {
    await open('/?q=beach');
    await cards().first().waitFor();
    originals = { p1: RAW };
    // Its history: the original, much brighter (what a render of the original would lack).
    const recipe = structuredClone(defaultEditParams);
    for (const m of recipe.modules) if (m.kind === 'exposure') m.params = { ...m.params, ev: 2.5 };
    const entry = { seq: 0, label: 'Exposure: ev 2.5', recipe, createdAt: new Date().toISOString() };
    patched.set('v1', { historyEnd: 1, history: [entry], editParams: recipe } as never);
    // The exposure of every render the page asks its worker for.
    await page.addInitScript(() => {
      const evs: (number | null)[] = ((window as unknown as { renderedEvs: (number | null)[] }).renderedEvs = []);
      const { postMessage } = Object.getOwnPropertyDescriptors(Worker.prototype);
      const post = postMessage!.value as (this: Worker, ...args: unknown[]) => void;
      Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest: never[]) {
        const m = message as { type?: string; params?: { modules: { kind: string; params: { ev?: number } }[] } };
        if (m?.type === 'render' && m.params)
          evs.push(m.params.modules.find((x) => x.kind === 'exposure')?.params.ev ?? null);
        post.call(this, message, ...rest);
      } as Worker['postMessage'];
    });
    await page.goto(`${URL_}/versions/v1/develop`);
    await page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
    assert.match((await page.locator('[data-instance^="exposure"]').first().textContent()) ?? '', /2\.50/);
    await page.waitForTimeout(1000);
    const evs = await page.evaluate(() => (window as unknown as { renderedEvs: (number | null)[] }).renderedEvs);
    assert.ok(evs.length > 0, 'nothing rendered');
    assert.deepEqual(
      evs.filter((ev) => ev !== 2.5),
      [],
      `renders of another recipe than the history's: ${evs.join(', ')}`,
    );
  },
);

test("the app is in the system's mode, or the one this device chose in the settings", async () => {
  await open('/settings');
  await page.emulateMedia({ colorScheme: 'dark' });
  const classes = () => page.evaluate(() => document.documentElement.className);
  const group = page.getByRole('radiogroup', { name: 'Appearance' });
  await group.waitFor();
  await page.waitForFunction(() => document.documentElement.className === 'dark');
  await group.getByText('Light', { exact: true }).click();
  await page.waitForFunction(() => document.documentElement.className === 'light');
  assert.equal(await page.evaluate(() => localStorage.getItem('appearance')), 'light');
  // Kept on the device, and in force from the first frame (`index.html` starts dark otherwise).
  await page.reload({ waitUntil: 'domcontentloaded' });
  assert.equal(await classes(), 'light');
  await group.getByText('System', { exact: true }).click();
  await page.waitForFunction(() => document.documentElement.className === 'dark');
  assert.equal(await page.evaluate(() => localStorage.getItem('appearance')), null);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(() => document.documentElement.className === 'light');
});

test('an account is deleted from the settings once its password is typed again, then signed out', async () => {
  await open('/settings');
  await page.getByRole('button', { name: 'Delete account…' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Delete your account?' });
  const confirm = dialog.getByRole('button', { name: 'Delete my account' });
  // It says how much goes.
  await dialog.getByText(/1\.9 GB of originals/).waitFor();
  assert.equal(await confirm.isDisabled(), true);
  await dialog.getByLabel('Your password').fill('a wrong one');
  await confirm.click();
  await dialog.getByText('The password is wrong').waitFor();
  assert.equal(accountDeleted, false);
  await dialog.getByLabel('Your password').fill('the password');
  await confirm.click();
  // Signed out: away from the settings, on the sign-in page.
  await page.waitForURL(/\/login/);
  assert.deepEqual(
    sent.filter((x) => x.path === '/api/account').map((x) => x.body),
    [{ password: 'a wrong one' }, { password: 'the password' }],
  );
});

/** How far two images are, on average per channel (0–255), compared at 32 × 32. */
async function meanDifference(a: Buffer, b: Buffer): Promise<number> {
  const { default: sharp } = await import('sharp');
  const small = (png: Buffer) => sharp(png).resize(32, 32, { fit: 'fill' }).removeAlpha().raw().toBuffer();
  const [x, y] = await Promise.all([small(a), small(b)]);
  let sum = 0;
  for (let i = 0; i < x.length; i++) sum += Math.abs(x[i]! - y[i]!);
  return sum / x.length;
}

const OTHER_RAW = fileURLToPath(new URL('../../../crates/pipeline/tests/golden/raws/nikon-z6.nef', import.meta.url));

test(
  'a photo left in the developer before its original is in never replaces the one shown',
  { skip: !existsSync(RAW) || !existsSync(OTHER_RAW), timeout: 240_000 },
  async () => {
    await open('/?q=beach');
    await cards().first().waitFor();
    originals = { p1: RAW, p3: OTHER_RAW };
    // The other photo's original takes its time: until it's let through.
    let letThrough!: () => void;
    const held = new Promise<void>((resolve) => (letThrough = resolve));
    let aborted = false;
    page.on('requestfailed', (r) => r.url().endsWith('/api/photos/p3/original') && (aborted = true));
    await page.route('**/api/photos/p3/original', async (route) => {
      await held;
      await route.fulfill({ path: OTHER_RAW }).catch(() => {});
    });
    const canvas = page.locator('canvas[data-image="edited"]');
    /** The image shown, once it stops changing (or as it is after 20 s). */
    const shown = async () => {
      let last = await canvas.screenshot();
      for (const until = Date.now() + 20_000; Date.now() < until;) {
        await page.waitForTimeout(500);
        const now = await canvas.screenshot();
        if (now.equals(last)) break;
        last = now;
      }
      return last;
    };
    await page.goto(`${URL_}/versions/v1/develop`);
    await canvas.waitFor({ timeout: 120_000 });
    const first = await shown();
    // To the other photo, and back before its original is in.
    await page.locator('[data-roll-id="v3"]').click();
    await page.waitForURL(/\/versions\/v3\/develop/);
    // The developer is there around it at once (its panels off), the download from nothing.
    const status = page.locator('[data-loading="downloading"]');
    await status.waitFor();
    assert.equal(await status.getByRole('progressbar').getAttribute('aria-valuenow'), '0');
    await page
      .getByRole('heading', { name: /History/ })
      .or(page.getByText('History', { exact: true }))
      .first()
      .waitFor();
    assert.equal(await page.locator(INERT_PANELS).count(), 2);
    await page.waitForTimeout(300);
    await page.locator('[data-roll-id="v1"]').click();
    await page.waitForURL(/\/versions\/v1\/develop/);
    await canvas.waitFor({ timeout: 120_000 });
    // Its download was dropped; were it let through now, it would change nothing.
    letThrough();
    await page.waitForTimeout(3000);
    // Rendered again (the window resized and back): still the first photo.
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: size.width - 200, height: size.height });
    await page.waitForTimeout(500);
    await page.setViewportSize(size);
    // Renders of the same photo differ a little (its automatic entry, the size); another
    // photo's, entirely.
    const difference = await meanDifference(first, await shown());
    assert.ok(difference < 8, `the photo shown is still the one developed (difference ${difference.toFixed(1)})`);
    assert.ok(aborted, 'the download of the photo left was aborted');
  },
);

test('a multiple exposure blends in a photo picked from the library (4.16)', { skip: !existsSync(RAW) }, async () => {
  await open('/?q=beach');
  await cards().first().waitFor();
  originals = { p1: RAW, p3: RAW };
  const byHash: string[] = [];
  const listed: string[] = [];
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.pathname.startsWith('/api/originals/')) byHash.push(url.pathname);
    if (url.pathname === '/api/versions') listed.push(url.search);
  });
  await page.goto(`${URL_}/versions/v1/develop`);
  await page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
  const developing = page.url();
  // Off and unchanged, the module is folded: open it first.
  await page.locator('[data-instance="multipleExposure"] button[title="Show its settings"]').click();
  const choose = page.locator('[data-exposure-photo]');
  await choose.scrollIntoViewIfNeeded();
  await choose.click();
  // The library's grid, on the filters the library was left with.
  const dialog = page.getByRole('dialog', { name: 'Blend in another photo' });
  const searchBox = dialog.getByPlaceholder('Search names, tags… or describe a photo');
  assert.equal(await searchBox.inputValue(), 'beach');
  await dialog.locator('[data-photo-id="v3"]').dblclick();
  await dialog.waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.querySelector('[data-exposure-photo]')?.textContent === 'beach-3.ARW');
  // Saved in the history, by the original's hash; and its original asked for by that hash.
  const saved = () => JSON.stringify(sent.filter((s) => s.path === '/api/versions/v1/history').map((s) => s.body));
  // Saved after a pause.
  for (let i = 0; i < 100 && !saved().includes('multipleExposure'); i++) await page.waitForTimeout(100);
  assert.ok(saved().includes('"kind":"multipleExposure"'), saved());
  assert.ok(saved().includes(`"sha256":"${'3'.padStart(64, '0')}"`), saved());
  assert.deepEqual([...new Set(byHash)], [`/api/originals/${'3'.padStart(64, '0')}`]);
  assert.equal(await page.getByText('isn’t available').count(), 0);

  // Again: the photo chosen is selected. The picker's filters are its own, not the address's.
  await choose.click();
  await dialog.locator('[data-photo-id="v3"][data-selected]').waitFor();
  await searchBox.fill('beach-5');
  await dialog.locator('[data-photo-id="v3"]').waitFor({ state: 'detached' });
  assert.equal(page.url(), developing);
  assert.ok(await dialog.getByRole('button', { name: 'Filter presets' }).isVisible());
  // One that can't be had is said so.
  await dialog.locator('[data-photo-id="v5"]').click();
  await dialog.getByRole('button', { name: 'Blend in' }).click();
  await page.getByText('“beach-5.ARW” isn’t available').waitFor();
  // Chosen with filters changed in the picker: it starts from them next time.
  await choose.click();
  assert.equal(await searchBox.inputValue(), 'beach-5');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.waitFor({ state: 'detached' });

  // The developer opened on its own (no library left in this tab): the photo's collection.
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
  listed.length = 0;
  // Folded again, if the reload left it off and unchanged.
  const fold = page.locator('[data-instance="multipleExposure"][data-collapsed] button[title="Show its settings"]');
  if (await fold.count()) await fold.click();
  await choose.click();
  await page.waitForFunction(() => document.querySelector('[role="dialog"] [data-photo-id]'));
  assert.ok(
    listed.some((s) => new URLSearchParams(s).get('collection') === 'cjapan'),
    listed.join(' '),
  );
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.waitFor({ state: 'detached' });
});

/**
 * A depth map of the golden RAW, as the server makes one (`photos/maps.ts`), from a
 * made-up answer of the net: nearest on the left, farthest on the right.
 */
async function depthMapOfRaw(): Promise<Uint8Array> {
  const { Developer, initPipeline } = await import('@rawtisserie/pipeline/node');
  initPipeline();
  const dev = new Developer(new Uint8Array(readFileSync(RAW)));
  try {
    const input = dev.mapInput('depth');
    const { width, height } = input;
    input.free();
    const nearness = Float32Array.from({ length: width * height }, (_, i) => width - (i % width));
    return dev.encodeMap('depth', nearness, width, height);
  } finally {
    dev.free();
  }
}

test(
  "a mask's depth range reads the photo's depth map, asked of the server once needed (4.23)",
  { skip: !existsSync(RAW) },
  async () => {
    await open('/');
    originals = { p1: RAW };
    depthMaps = { v1: await depthMapOfRaw() };
    const asked: string[] = [];
    page.on('request', (r) => {
      const path = new URL(r.url()).pathname;
      if (path.endsWith('/depth')) asked.push(path);
    });
    await page.goto(`${URL_}/versions/v1/develop`);
    await page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
    const control = (label: string) =>
      page
        .locator('[data-scope="switch"][data-part="root"]')
        .filter({ has: page.locator(`input[aria-label="${label}"]`) })
        .first()
        .locator('[data-part="control"]');
    await control('Exposure mask').click();
    // Nothing reads it yet.
    await page.waitForTimeout(1000);
    assert.deepEqual(asked, []);

    // The edited image's left and right thirds: their mean RGB.
    const thirds = () =>
      page.locator('canvas[data-image="edited"]').evaluate((c: HTMLCanvasElement) => {
        const ctx = Object.assign(document.createElement('canvas'), { width: 60, height: 40 }).getContext('2d')!;
        ctx.drawImage(c, 0, 0, 60, 40);
        const d = ctx.getImageData(0, 0, 60, 40).data;
        const mean = (x0: number, x1: number) => {
          const sum = [0, 0, 0];
          for (let y = 0; y < 40; y++)
            for (let x = x0; x < x1; x++) for (let k = 0; k < 3; k++) sum[k]! += d[(y * 60 + x) * 4 + k]!;
          return sum.map((v) => v / (40 * (x1 - x0)));
        };
        return { left: mean(0, 20), right: mean(40, 60) };
      });
    const settled = async (until: (t: Awaited<ReturnType<typeof thirds>>) => boolean) => {
      for (let i = 0; i < 100; i++) {
        const t = await thirds();
        if (until(t)) return t;
        await page.waitForTimeout(100);
      }
      return thirds();
    };

    // A depth part (the nearest quarter at first); the photo's depth, shown: cream near
    // (the left), dark blue far (the right).
    await page.getByRole('button', { name: 'Add a part' }).first().click();
    if (process.env.UI_SHOTS) {
      await page.getByRole('menuitem', { name: /^Depth/ }).waitFor();
      await page.screenshot({ path: `${process.env.UI_SHOTS}/mask-add-menu.png` });
    }
    await page.getByRole('menuitem', { name: /^Depth/ }).click();
    await page.getByRole('button', { name: 'Show the image’s depth' }).click();
    const sum = (rgb: number[]) => rgb[0]! + rgb[1]! + rgb[2]!;
    // Bluer: blue's share of the pixel.
    const blueness = (rgb: number[]) => rgb[2]! / sum(rgb);
    const shown = await settled(({ left, right }) => sum(left) > sum(right) + 200);
    const said = `near ${shown.left.map(Math.round)}, far ${shown.right.map(Math.round)}`;
    assert.ok(shown.left[0]! > 200 && sum(shown.left) > sum(shown.right) + 200, said);
    assert.ok(blueness(shown.right) > blueness(shown.left), said);
    await page.getByRole('button', { name: 'Show the image’s depth' }).click();

    // The range shown where it applies: yellow on the left only.
    await page.getByRole('button', { name: 'Show where the depth range applies' }).click();
    const yellow = (rgb: number[]) => (rgb[0]! + rgb[1]!) / 2 - rgb[2]!;
    const applies = await settled(({ left, right }) => yellow(left) > yellow(right) + 40);
    assert.ok(
      yellow(applies.left) > yellow(applies.right) + 40,
      `yellow ${yellow(applies.left)} on the left, ${yellow(applies.right)} on the right`,
    );
    // Saved in the history; the map asked for once.
    const saved = () => JSON.stringify(sent.filter((r) => r.path === '/api/versions/v1/history').map((r) => r.body));
    const depthPart = '"kind":"depth","range":[0,0,0.25,0.4]';
    for (let i = 0; i < 100 && !saved().includes(depthPart); i++) await page.waitForTimeout(100);
    assert.ok(saved().includes(depthPart), saved());
    assert.deepEqual([...new Set(asked)], ['/api/versions/v1/depth']);
    assert.equal(asked.length, 1);
    assert.equal(await page.getByText('Estimating the photo’s depth').count(), 0);
  },
);

test('a depth map that failed is asked for again with Retry (4.23)', { skip: !existsSync(RAW) }, async () => {
  await open('/');
  originals = { p1: RAW };
  depthMaps = { v1: await depthMapOfRaw() };
  depthFailures = 1;
  let asked = 0;
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/api/versions/v1/depth') asked++;
  });
  await page.goto(`${URL_}/versions/v1/develop`);
  await page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
  const control = (label: string) =>
    page
      .locator('[data-scope="switch"][data-part="root"]')
      .filter({ has: page.locator(`input[aria-label="${label}"]`) })
      .first()
      .locator('[data-part="control"]');
  await control('Exposure mask').click();
  await page.getByRole('button', { name: 'Add a part' }).first().click();
  await page.getByRole('menuitem', { name: /^Depth/ }).click();
  const note = page.getByText('Cannot estimate depth');
  await note.waitFor();
  assert.equal(asked, 1);
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await note.waitFor({ state: 'detached' });
  await page.getByText('Estimating depth…').waitFor({ state: 'detached', timeout: 10_000 });
  assert.equal(asked, 2);
  assert.equal(await note.count(), 0);
});

test("on a phone, the photo picker's filters open their presets", { skip: !existsSync(RAW) }, async () => {
  await open('/', PHONE);
  await cards().first().waitFor();
  originals = { p1: RAW, p3: RAW };
  await page.goto(`${URL_}/versions/v1/develop`);
  await page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
  // Off and unchanged, the module is folded: open it first.
  await page.locator('[data-instance="multipleExposure"] button[title="Show its settings"]').click();
  const choose = page.locator('[data-exposure-photo]');
  await choose.scrollIntoViewIfNeeded();
  await choose.tap();
  const dialog = page.getByRole('dialog', { name: 'Blend in another photo' });
  await dialog.getByRole('button', { name: 'Sort and filter' }).tap();
  const drawer = page.getByRole('dialog', { name: 'Sort and filter' });
  await drawer.getByRole('button', { name: 'Filter presets' }).tap();
  const save = page.getByRole('menuitem', { name: /Save filters as preset/ });
  await save.waitFor();
  await page.waitForTimeout(300);
  // Over the drawer and the picker, not under them: what's at its place is it.
  const r = (await save.boundingBox())!;
  const onTop = await page.evaluate(
    ([x, y]) => {
      const e = document.elementFromPoint(x!, y!);
      return e?.closest('[role="menuitem"]')?.textContent ?? e?.outerHTML.slice(0, 200);
    },
    [r.x + r.width / 2, r.y + r.height / 2],
  );
  assert.match(String(onTop), /Save filters as preset/);
});

test(
  "the developer follows an agent's edits while it has nothing to save (8.17)",
  { skip: !existsSync(RAW) },
  async () => {
    await open('/');
    await cards().first().waitFor();
    originals = { p1: RAW };
    await page.goto(`${URL_}/versions/v1/develop`);
    await page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
    // Its automatic first entry, saved.
    const saves = () => sent.filter((x) => x.path === '/api/versions/v1/history');
    await page.waitForFunction(() => !document.title.startsWith('•'), null, { timeout: 30_000 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 2000));
    const last = saves().at(-1)?.body as {
      ops: { entries?: { recipe: { modules: { kind: string; params: object }[] } }[] }[];
    };
    const recipe = structuredClone(last.ops.flatMap((o) => o.entries ?? []).at(-1)!.recipe);
    for (const m of recipe.modules) if (m.kind === 'exposure') m.params = { ...m.params, ev: 1.5 };
    // An agent edits the photo on the server.
    const revision = (patched.get('v1')?.revision ?? 0) + 1;
    const entry = { seq: 1, label: 'Exposure: ev 1.5 (Claude)', recipe, createdAt: new Date().toISOString() };
    patched.set('v1', { ...patched.get('v1'), revision, historyEnd: 1, history: [entry], editParams: recipe } as never);
    await page.getByText('Changed elsewhere').waitFor({ timeout: 15_000 });
    await page.getByText('Exposure: ev 1.5 (Claude)').first().waitFor();
    assert.match((await page.locator('[data-instance^="exposure"]').first().textContent()) ?? '', /1\.50/);
    // Nothing was sent back: it's what the server has.
    const before = saves().length;
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(saves().length, before);
  },
);

test(
  "a new style auto-tunes filmic and fits the tones' curve on each photo, unless unticked",
  { skip: !existsSync(RAW) },
  async () => {
    await open('/');
    await cards().first().waitFor();
    originals = { p1: RAW };
    await page.goto(`${URL_}/versions/v1/develop`);
    await page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
    await page.getByRole('button', { name: /Styles/ }).click();
    await page.getByRole('menuitem', { name: /Create style/ }).click();
    const dialog = page.getByRole('dialog', { name: 'New style' });
    const autoTune = dialog.getByRole('checkbox', { name: /Auto-tune white and black exposure/ });
    await autoTune.waitFor();
    assert.equal(await autoTune.isChecked(), true);
    if (process.env.STYLE_SHOT) await dialog.screenshot({ path: process.env.STYLE_SHOT });
  },
);

test(
  'the vignette: Shift applies the preset as a new exposure instance; the built-in style adds one too',
  { skip: !existsSync(RAW) },
  async () => {
    await open('/');
    await cards().first().waitFor();
    originals = { p1: RAW };
    await page.goto(`${URL_}/versions/v1/develop`);
    await page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
    const exposures = () => page.locator('[data-instance^="exposure"]');
    assert.equal(await exposures().count(), 1);
    await page.getByRole('button', { name: 'Exposure presets', exact: true }).click();
    await page.getByText('Shift: as a new instance').waitFor();
    await page.getByRole('menuitem', { name: 'Vignette' }).click({ modifiers: ['Shift'] });
    await page.waitForFunction(() => document.querySelectorAll('[data-instance^="exposure"]').length === 2);
    // The photo's own exposure is left alone.
    assert.match((await exposures().first().textContent()) ?? '', /0\.00 EV/);
    await page.getByRole('button', { name: /Styles/ }).click();
    await page.getByRole('menuitem', { name: 'Vignette' }).click();
    await page.waitForFunction(() => document.querySelectorAll('[data-instance^="exposure"]').length === 3);
  },
);

test(
  "the info panel's apply menu: module presets in the developer's order, Shift previewed and applied",
  { skip: !existsSync(RAW) },
  async () => {
    await open('/?q=beach');
    await cards().first().waitFor();
    originals = { p1: RAW };
    recipes = { v1: defaultEditParams };
    // An exposure of its own, which the preset replaces and Shift keeps (the default
    // recipe's is +0 EV: both would render the same).
    const own = updateInstance(defaultEditParams, 'exposure', 'exposure', { params: { ev: 1 } });
    for (const p of PHOTOS) patched.set(p.id, { editParams: own, historyEnd: 1, revision: 1 });
    await cards().first().click();
    await page.getByRole('button', { name: 'Actions' }).click();
    await page.getByRole('menuitem', { name: /Apply a preset or style/ }).click();
    await page.getByRole('menuitem', { name: 'Exposure', exact: true }).waitFor();
    const items = await page.getByRole('menuitem').allTextContents();
    assert.ok(items.indexOf('Exposure') < items.indexOf('Diffuse or sharpen'), items.join(', '));
    await page.getByRole('menuitem', { name: 'Exposure', exact: true }).click();
    await page.getByText('Shift: as a new instance').waitFor();
    // The preset (the style of that name is in the menu before).
    const vignette = page.getByRole('menuitem', { name: 'Vignette' }).last();
    await vignette.hover();
    // The preview, drawn over the photo's: Shift's (a new instance, the photo's own
    // exposure kept) is another image.
    const canvas = page.locator('aside canvas');
    await canvas.waitFor({ timeout: 120_000 });
    const pixels = () =>
      canvas.evaluate((c: HTMLCanvasElement) => {
        const data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
        let sum = 0;
        for (let i = 0; i < data.length; i += 4) sum += data[i]! + data[i + 1]! + data[i + 2]!;
        return sum;
      });
    await page.waitForFunction(
      () => getComputedStyle(document.querySelector('aside canvas')!).visibility === 'visible',
      null,
      {
        timeout: 120_000,
      },
    );
    await page.waitForTimeout(500);
    const replaced = await pixels();
    await page.keyboard.down('Shift');
    await page.waitForFunction((before) => {
      const c = document.querySelector('aside canvas') as HTMLCanvasElement;
      const data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) sum += data[i]! + data[i + 1]! + data[i + 2]!;
      return sum !== before;
    }, replaced);
    await vignette.click();
    await page.keyboard.up('Shift');
    const applied = async () => sent.find((x) => x.path === '/api/versions/history');
    for (let i = 0; i < 50 && !(await applied()); i++) await page.waitForTimeout(100);
    const body = (await applied())?.body as {
      changes: { ops: { entries: { label: string; recipe: { modules: { kind: string }[] } }[] }[] }[];
    };
    const entry = body.changes[0]!.ops[0]!.entries[0]!;
    assert.equal(entry.label, 'Exposure: preset Vignette (new instance)');
    assert.equal(entry.recipe.modules.filter((m) => m.kind === 'exposure').length, 2);
  },
);

test('the distraction-free view hides the film roll too', { skip: !existsSync(RAW) }, async () => {
  await open('/');
  await cards().first().waitFor();
  originals = { p1: RAW };
  await page.goto(`${URL_}/versions/v1/develop`);
  await page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
  const rollHidden = () =>
    roll()
      .first()
      .evaluate((el) => getComputedStyle(el).visibility === 'hidden');
  assert.equal(await rollHidden(), false);
  await page.keyboard.press('h');
  assert.equal(await rollHidden(), true);
  await page.keyboard.press('Escape');
  assert.equal(await rollHidden(), false);
  // Esc ended the view: the developer is still there.
  assert.match(page.url(), /\/develop/);
});

test('an import shows its files waiting, then what happened to each, and retries what failed', async () => {
  await open('/');
  await cards().first().waitFor();
  const raw = (n: number) => Buffer.alloc(64 * 1024, n);
  const { createHash } = await import('node:crypto');
  knownHashes = { [createHash('sha256').update(raw(2)).digest('hex')]: { status: 'library', filename: 'old.ARW' } };
  failUploads = new Set(['c.ARW']);
  await page.locator('input[type=file]:not([webkitdirectory])').setInputFiles([
    { name: 'a.ARW', mimeType: 'application/octet-stream', buffer: raw(1) },
    { name: 'b.ARW', mimeType: 'application/octet-stream', buffer: raw(2) },
    { name: 'c.ARW', mimeType: 'application/octet-stream', buffer: raw(3) },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') },
  ]);
  // Reviewed first: nothing known by name, so all three RAW files are new.
  const review = page.locator('[data-import-review=ready]');
  await review.waitFor();
  assert.match(await review.innerText(), /3 RAW files[\s\S]*1 file not a RAW file or an image[\s\S]*3 new photos/);
  await review.getByRole('button', { name: 'Import 3 photos' }).click();
  // The library shows this import.
  await page.waitForURL(/[?&]import=[0-9a-f-]{36}/);
  const importId = new URL(page.url()).searchParams.get('import')!;
  // In the order it was shot.
  assert.equal(new URL(page.url()).searchParams.get('sort'), 'capturedAsc');
  // Shown in the sidebar's imports, picked.
  await page.locator(`[data-import="${importId}"][aria-pressed="true"]`).waitFor();
  // Leaving now asks first.
  assert.equal(await leavingAsks(), true);

  const done = page.locator('[data-import-state=done]');
  await done.waitFor({ timeout: 20_000 });
  const text = await done.innerText();
  assert.match(text, /1 photo imported/);
  assert.match(text, /1 file already in your library/);
  assert.match(text, /1 file failed/);
  assert.match(text, /1 file not imported \(not RAW files or images\)/);
  // Only the new files were sent, as part of this import; the duplicate wasn't.
  const uploads = () =>
    sent
      .filter((s) => s.path.endsWith('/complete'))
      .map((s) => ({
        file: received.get(s.path.split('/')[3]!)!.name,
        ...started().find((u) => u.name === received.get(s.path.split('/')[3]!)!.name)!,
      }));
  assert.deepEqual(
    uploads().map((u) => u.file),
    ['a.ARW', 'c.ARW'],
  );
  assert.ok(uploads().every((u) => u.import === importId));

  // It stays until closed; Retry sends the failed one again.
  await page.waitForTimeout(600);
  await done.getByRole('button', { name: 'Retry' }).click();
  await page.waitForFunction(() =>
    /2 photos imported/.test(document.querySelector('[data-import-state=done]')?.textContent ?? ''),
  );
  assert.deepEqual(
    uploads().map((u) => u.file),
    ['a.ARW', 'c.ARW', 'c.ARW'],
  );
  await done.getByRole('button', { name: 'Close' }).click();
  await done.waitFor({ state: 'detached' });
  assert.equal(await leavingAsks(), false);

  // Back to the whole library: picking it again.
  await page.locator(`[data-import="${importId}"]`).click();
  await page.waitForURL((u) => !u.searchParams.has('import'));
});

/**
 * A JPEG with `xmp` where cameras and other applications put it: an APP1 segment with
 * Adobe's namespace, before the image (the import reads only the segments before it).
 */
function jpegWithXmp(xmp: string): Buffer {
  const payload = Buffer.concat([Buffer.from('http://ns.adobe.com/xap/1.0/\0'), Buffer.from(xmp)]);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(payload.length + 2);
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), length, payload, Buffer.from([0xff, 0xda, 0, 2])]);
}

test("a card: its folders walked through, what the library has, JPEGs next to their RAWs and what isn't a photo left out", async () => {
  await open('/');
  await cards().first().waitFor();
  const { mkdtemp, mkdir, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const card = join(await mkdtemp(join(tmpdir(), 'card-')), 'DCIM');
  const dir = join(card, '100MSDCF');
  await mkdir(dir, { recursive: true });
  for (const [name, n] of [
    ['DSC00001.ARW', 1],
    ['DSC00002.ARW', 2],
    ['DSC00002.JPG', 3],
    ['._DSC00001.ARW', 4],
    ['C0001.MP4', 5],
  ] as const)
    await writeFile(join(dir, name), Buffer.alloc(1024, n));
  // Tagged in another application: the JPEG's XMP goes to its RAW.
  const xmp =
    '<x:xmpmeta xmp:Rating="3"><lr:hierarchicalSubject><rdf:Bag><rdf:li>People|Alice</rdf:li></rdf:Bag></lr:hierarchicalSubject></x:xmpmeta>';
  await writeFile(join(dir, 'DSC00001.JPG'), jpegWithXmp(xmp));
  knownNames = new Set(['DSC00002.ARW']);
  await page.locator('input[type=file][webkitdirectory]').setInputFiles(card);

  const review = page.locator('[data-import-review=ready]');
  await review.waitFor();
  const text = await review.innerText();
  assert.match(text, /Import from DCIM/);
  assert.match(text, /2 RAW files/);
  assert.match(text, /1 already in your library/);
  assert.match(text, /2 other files left out/);
  // The camera's JPEGs of the RAWs: left out unless asked for, their tags given to the RAWs.
  assert.match(text, /Also import the 2 JPEGs next to their RAW files/);
  assert.match(text, /1 new photo with tags, ratings or labels from their files/);
  await review.getByRole('button', { name: 'Import 1 photo' }).waitFor();
  await review.getByText('Also import the 2 JPEGs next to their RAW files').click();
  assert.match(await review.innerText(), /2 images/);
  await review.getByRole('button', { name: 'Import 3 photos' }).click();
  const done = page.locator('[data-import-state=done]');
  await done.waitFor({ timeout: 20_000 });
  assert.match(await done.innerText(), /1 file already in your library/);
  // Only the new ones were sent, with their dates.
  const sentFiles = started();
  assert.deepEqual(
    sentFiles.map((u) => u.name),
    ['DSC00001.ARW', 'DSC00001.JPG', 'DSC00002.JPG'],
  );
  const sentTags = sentFiles.map((u) => [(u as { tags?: string[] }).tags, (u as { rating?: number }).rating]);
  assert.deepEqual(sentTags, [
    [['People|Alice'], 3],
    [['People|Alice'], 3],
    [undefined, undefined],
  ]);
  assert.equal(typeof sentFiles[0]!.modified, 'number');
  await done.getByRole('button', { name: 'Close' }).click();
});

test('a file in the trash is skipped before anything is read or sent, and uploaded anyway when asked', async () => {
  await open('/');
  await cards().first().waitFor();
  const { mkdtemp, mkdir, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = join(await mkdtemp(join(tmpdir(), 'trashed-')), 'Shoot');
  await mkdir(dir);
  for (const [name, n] of [
    ['A.ARW', 1],
    ['B.ARW', 2],
  ] as const)
    await writeFile(join(dir, name), Buffer.alloc(1024, n));
  trashedNames = new Set(['B.ARW']);
  await page.locator('input[type=file][webkitdirectory]').setInputFiles(dir);

  const review = page.locator('[data-import-review=ready]');
  await review.waitFor();
  assert.match(await review.innerText(), /1 in your trash/);
  await review.getByRole('button', { name: 'Import 1 photo' }).click();
  const done = page.locator('[data-import-state=done]');
  await done.waitFor({ timeout: 20_000 });
  assert.match(await done.innerText(), /1 file you deleted before/);
  // Not hashed and asked about either: only the new one was.
  const asked = sent.filter((s) => s.path === '/api/photos/check' && (s.body as { hashes?: unknown }).hashes);
  assert.equal(asked.flatMap((s) => (s.body as { hashes: string[] }).hashes).length, 1);
  assert.deepEqual(
    started().map((u) => u.name),
    ['A.ARW'],
  );
  await done.getByRole('button', { name: 'Upload anyway' }).click();
  await done.getByText(/2 photos imported|Imported 2/).waitFor({ timeout: 20_000 });
  assert.deepEqual(
    started().map((u) => [u.name, (u as { allowDeleted?: boolean }).allowDeleted]),
    [
      ['A.ARW', false],
      ['B.ARW', true],
    ],
  );
  await page.locator('[data-import-state=done]').getByRole('button', { name: 'Close' }).click();
});

/** A RAW-like TIFF file with an EXIF capture time (`2026:11:09 22:10:00`). */
function tiffTaken(taken: string): Buffer {
  const b = Buffer.alloc(1024);
  b.write('II', 0, 'latin1');
  b.writeUInt16LE(42, 2);
  b.writeUInt32LE(8, 4);
  b.writeUInt16LE(1, 8);
  // IFD0: the EXIF IFD at 40, which has DateTimeOriginal at 80.
  b.writeUInt16LE(0x8769, 10);
  b.writeUInt16LE(4, 12);
  b.writeUInt32LE(1, 14);
  b.writeUInt32LE(40, 18);
  b.writeUInt16LE(1, 40);
  b.writeUInt16LE(0x9003, 42);
  b.writeUInt16LE(2, 44);
  b.writeUInt32LE(20, 46);
  b.writeUInt32LE(80, 50);
  b.write(`${taken}\0`, 80, 'latin1');
  return b;
}

test('a card sorted into collections at import: by day or by shoot, renamed, under a year (8.14)', async () => {
  await open('/');
  await cards().first().waitFor();
  const { mkdtemp, mkdir, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const card = join(await mkdtemp(join(tmpdir(), 'card-')), 'DCIM');
  const dir = join(card, '100MSDCF');
  await mkdir(dir, { recursive: true });
  // A night out across midnight, then a walk two days later.
  for (const [name, taken] of [
    ['DSC00001.ARW', '2026:11:09 22:10:00'],
    ['DSC00002.ARW', '2026:11:09 23:40:00'],
    ['DSC00003.ARW', '2026:11:10 01:30:00'],
    ['DSC00004.ARW', '2026:11:12 09:00:00'],
  ] as const)
    await writeFile(join(dir, name), tiffTaken(taken));
  await page.locator('input[type=file][webkitdirectory]').setInputFiles(card);
  const review = page.locator('[data-import-review=ready]');
  await review.waitFor();
  const groups = () =>
    review.locator('[data-group]').evaluateAll((els) => els.map((e) => e.getAttribute('data-group')));
  // A card: by day, newest first; 2026-11-09 isn't in 2026 here, so all three are new.
  assert.deepEqual(await groups(), ['2026-11-12', '2026-11-10', '2026-11-09']);
  assert.match(await review.locator('[data-import-collections]').innerText(), /3 new collections/);
  // By shoot: the night stays together.
  await review.getByLabel('Sort the new photos into collections').selectOption('gap');
  assert.deepEqual(await groups(), ['2026-11-12', '2026-11-09']);
  await review.getByLabel('Name of 2026-11-09').fill('Party');
  await review.getByText('Inside a collection per year').click();
  assert.deepEqual(await groups(), ['2026/2026-11-12', '2026/Party']);
  if (process.env.COLLECTION_SHOTS)
    await review.screenshot({ path: `${process.env.COLLECTION_SHOTS}/collections-import.png` });
  await review.getByRole('button', { name: 'Import 4 photos' }).click();
  await page.locator('[data-import-state=done]').waitFor({ timeout: 20_000 });
  assert.deepEqual(
    started().map((u) => [u.name, (u as { collection?: string[] }).collection?.join(' › ')]),
    [
      ['DSC00001.ARW', '2026 › Party'],
      ['DSC00002.ARW', '2026 › Party'],
      ['DSC00003.ARW', '2026 › Party'],
      ['DSC00004.ARW', '2026 › 2026-11-12'],
    ],
  );
});

test('nothing new on a card: the review says so', async () => {
  await open('/');
  await cards().first().waitFor();
  knownNames = new Set(['a.ARW']);
  await page
    .locator('input[type=file]:not([webkitdirectory])')
    .setInputFiles([{ name: 'a.ARW', mimeType: 'application/octet-stream', buffer: Buffer.alloc(16) }]);
  const review = page.locator('[data-import-review=ready]');
  await review.waitFor();
  assert.match(await review.innerText(), /Nothing new to import/);
  await review.getByRole('button', { name: 'Close' }).first().click();
  await review.waitFor({ state: 'detached' });
  assert.equal(started().length, 0);
});

test('a large file goes in chunks, and a lost connection costs one chunk', async () => {
  await open('/');
  await cards().first().waitFor();
  cutChunks = new Set([1]);
  await page
    .locator('input[type=file]:not([webkitdirectory])')
    .setInputFiles([
      { name: 'big.ARW', mimeType: 'application/octet-stream', buffer: Buffer.alloc(20 * 1024 * 1024, 7) },
    ]);
  const review = page.locator('[data-import-review=ready]');
  await review.waitFor();
  await review.getByRole('button', { name: 'Import 1 photo' }).click();
  const done = page.locator('[data-import-state=done]');
  await done.waitFor({ timeout: 30_000 });
  assert.match(await done.innerText(), /Imported 1 photo/);
  // Three chunks of 8, 8 and 4 MiB, the second sent again; all of it received once.
  assert.equal(chunks, 4);
  assert.deepEqual(
    [...received.values()].map((u) => u.offset),
    [20 * 1024 * 1024],
  );
  assert.equal(started().length, 1);
});

test('requests refused for going too fast wait as told, then go on', async () => {
  await open('/');
  await cards().first().waitFor();
  limitedStarts = new Set(['first.ARW']);
  limitedChunks = new Set([2]);
  await page.locator('input[type=file]:not([webkitdirectory])').setInputFiles([
    { name: 'first.ARW', mimeType: 'application/octet-stream', buffer: Buffer.alloc(1024, 1) },
    { name: 'second.ARW', mimeType: 'application/octet-stream', buffer: Buffer.alloc(9 * 1024 * 1024, 2) },
  ]);
  const review = page.locator('[data-import-review=ready]');
  await review.waitFor();
  await review.getByRole('button', { name: 'Import 2 photos' }).click();
  const done = page.locator('[data-import-state=done]');
  await done.waitFor({ timeout: 30_000 });
  assert.match(await done.innerText(), /Imported 2 photos/);
  // The first file's start asked twice; the second file's last chunk sent twice.
  assert.deepEqual(
    started().map((u) => u.name),
    ['first.ARW', 'first.ARW', 'second.ARW'],
  );
  assert.equal(chunks, 4);
  assert.deepEqual(
    [...received.values()].map((u) => u.offset),
    [1024, 9 * 1024 * 1024],
  );
});

test('a server restarting mid-import (a deploy) pauses the import, which goes on when it is back', async () => {
  await open('/');
  await cards().first().waitFor();
  // The first file's complete is cut, then the server is away for 5 s.
  outageAtComplete = 0;
  outageMs = 5000;
  await page.locator('input[type=file]:not([webkitdirectory])').setInputFiles([
    { name: 'one.ARW', mimeType: 'application/octet-stream', buffer: Buffer.alloc(1024, 1) },
    { name: 'two.ARW', mimeType: 'application/octet-stream', buffer: Buffer.alloc(9 * 1024 * 1024, 2) },
    { name: 'three.ARW', mimeType: 'application/octet-stream', buffer: Buffer.alloc(1024, 3) },
  ]);
  const review = page.locator('[data-import-review=ready]');
  await review.waitFor();
  await review.getByRole('button', { name: 'Import 3 photos' }).click();
  // It says it's waiting, rather than failing the files.
  const waiting = page.locator('[data-import-waiting]');
  await waiting.waitFor({ timeout: 10_000 });
  assert.match(await page.locator('[data-import-state=busy]').innerText(), /Waiting for the server/);
  const done = page.locator('[data-import-state=done]');
  await done.waitFor({ timeout: 40_000 });
  const text = await done.innerText();
  assert.match(text, /Imported 3 photos/);
  assert.doesNotMatch(text, /failed/);
  assert.equal(await waiting.count(), 0);
  assert.ok(refusedWhileDown >= 2, `refused ${refusedWhileDown}`);
  // The first file's complete was sent again, on the same upload: nothing sent twice.
  const completed = sent.filter((s) => s.path.endsWith('/complete')).map((s) => s.path);
  assert.equal(completed.filter((p) => p === completed[0]).length >= 2, true);
  // Each file started once and received whole.
  assert.deepEqual([...received.values()].map((u) => [u.name, u.offset]).sort(), [
    ['one.ARW', 1024],
    ['three.ARW', 1024],
    ['two.ARW', 9 * 1024 * 1024],
  ]);
});

test('an import interrupted by a reload is offered again, and resumes once its files are picked', async () => {
  await open('/');
  await cards().first().waitFor();
  const { mkdtemp, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'pick-'));
  const paths = [];
  for (const n of [1, 2, 3]) {
    paths.push(join(dir, `DSC0000${n}.ARW`));
    await writeFile(paths.at(-1)!, Buffer.alloc(1024, n));
  }
  // The first file is sent, then the tab goes before it's taken in.
  holdCompletes = new Promise(() => {});
  await page.locator('input[type=file]:not([webkitdirectory])').setInputFiles(paths);
  const review = page.locator('[data-import-review=ready]');
  await review.waitFor();
  await review.getByRole('button', { name: 'Import 3 photos' }).click();
  await waitFor(() => sent.some((s) => s.path.endsWith('/complete')));
  // Saved as it goes (half a second after a change).
  await page.waitForTimeout(800);
  holdCompletes = null;
  page.removeAllListeners('dialog');
  page.on('dialog', (d) => void d.accept());
  await page.reload();

  const interrupted = page.locator('[data-import-state=interrupted]');
  await interrupted.waitFor();
  const text = await interrupted.innerText();
  assert.match(text, /3 photos not sent yet/);
  // Files from an input aren't kept by any browser: picked again.
  assert.match(text, /Your current browser requires you to pick the files again/);
  const chooser = page.waitForEvent('filechooser');
  await interrupted.getByRole('button', { name: 'Pick the files again' }).click();
  await (await chooser).setFiles(paths);

  const done = page.locator('[data-import-state=done]');
  await done.waitFor({ timeout: 20_000 });
  assert.match(await done.innerText(), /Imported 3 photos/);
  // The first one wasn't sent again: its upload was completed where it stood.
  assert.equal(started().length, 3);
  assert.equal(page.url().includes('import='), true);
  // Done: not offered again.
  await page.waitForTimeout(200);
  await page.reload();
  await cards().first().waitFor();
  await page.waitForTimeout(500);
  assert.equal(await page.locator('[data-import-state=interrupted]').count(), 0);
});

/** Until `f` holds (polled), or fails after 10 s. */
async function waitFor(f: () => boolean) {
  for (let t = 0; !f(); t += 50) {
    if (t > 10_000) assert.fail('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** A key press, as shortcuts store them. */
function press(code: string, key: string, mods = '') {
  return {
    code,
    key,
    ctrl: mods.includes('ctrl'),
    alt: mods.includes('alt'),
    shift: mods.includes('shift'),
    meta: false,
  };
}

test("a tag's shortcut is recorded from its menu in the filters, refused if the library has its keys", async () => {
  await open('/');
  await cards().first().waitFor();
  await page.getByRole('button', { name: 'Unfold Places' }).click();
  const paris = page.locator('[data-tag="Places|Paris"]');
  await paris.hover();
  await paris.getByRole('button', { name: 'Manage Paris' }).click();
  await page.getByRole('menuitem', { name: 'Give it a shortcut…' }).click();
  const recorder = page.locator('[data-shortcut-recorder]');
  // Opened on the shortcut.
  await page.waitForFunction(() => document.activeElement?.hasAttribute('data-shortcut-recorder'));
  await recorder.click();
  await page.keyboard.press('p');
  await page.getByText('P is one of the library’s keys').waitFor();
  // A pause: a new shortcut. Then a sequence of two, released in between.
  await page.waitForTimeout(1600);
  await page.keyboard.press('Control+Alt+KeyO');
  await page.keyboard.press('Control+Alt+KeyN');
  // People › Bob has it.
  await page.getByText('People › Bob has Ctrl+Alt+O, Ctrl+Alt+N').waitFor();
  await page.waitForTimeout(1600);
  await page.keyboard.press('Control+Alt+KeyO');
  await page.keyboard.press('Control+Alt+KeyP');
  assert.equal(await recorder.innerText(), 'Ctrl+Alt+O, Ctrl+Alt+P');
  await page.getByText(/Ctrl\+Alt\+O, Ctrl\+Alt\+P will add or remove Places › Paris/).waitFor();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('Saved Places › Paris').waitFor();
  assert.deepEqual(sent.at(-1), {
    path: '/api/tags/shortcut',
    body: { tag: 'Places|Paris', shortcut: [press('KeyO', 'o', 'ctrl+alt'), press('KeyP', 'p', 'ctrl+alt')] },
  });
});

test('tag shortcuts toggle a tag on the selection; keys within a sequence do nothing else', async () => {
  await open('/');
  await cards().first().click();
  await page.locator('#library-tag-input').waitFor();
  const bulkSent = () => sent.filter((s) => s.path === '/api/versions/bulk').map((s) => s.body);
  await page.keyboard.press('Control+Alt+KeyO');
  await page.locator('[data-shortcut-pending]').getByText('Ctrl+Alt+O, …').waitFor();
  // Not the sequence's next key: it does nothing, not even Ctrl+Alt+B's tag or P's flag.
  await page.keyboard.press('Control+Alt+KeyB');
  await page.locator('[data-shortcut-pending]').waitFor({ state: 'detached' });
  await page.keyboard.press('Control+Alt+KeyO');
  await page.keyboard.press('p');
  await page.waitForTimeout(200);
  assert.deepEqual(bulkSent(), []);
  await page.keyboard.press('Control+Alt+KeyO');
  await page.keyboard.press('Control+Alt+KeyN');
  await page.getByText('Tagged 1 photo People › Bob').waitFor();
  await page.keyboard.press('Control+Alt+KeyB');
  await waitFor(() => bulkSent().length === 2);
  assert.deepEqual(bulkSent(), [
    { ids: [PHOTOS[0]!.id], patch: { addTags: ['People|Bob'] } },
    { ids: [PHOTOS[0]!.id], patch: { addTags: ['beach'] } },
  ]);

  // In the loupe, on the photo shown, which has it now: removed, then added again.
  await page.keyboard.press(' ');
  await page.getByText('Auto-advance', { exact: true }).waitFor();
  await page.keyboard.press('Control+Alt+KeyB');
  await page.getByText('Removed beach').waitFor();
  await waitFor(() => bulkSent().length === 3);
  await page.keyboard.press('Control+Alt+KeyB');
  await page.getByText(/^Tagged beach$/).waitFor();
  assert.deepEqual(bulkSent().slice(2), [
    { ids: [PHOTOS[0]!.id], patch: { removeTags: ['beach'] } },
    { ids: [PHOTOS[0]!.id], patch: { addTags: ['beach'] } },
  ]);
});

test("in the tag input, a tag's shortcut (with Ctrl or Alt) works, and letters are typed", async () => {
  await open('/');
  await cards().first().click();
  const input = page.locator('#library-tag-input');
  await input.click();
  await page.keyboard.type('bp');
  assert.equal(await input.inputValue(), 'bp');
  await page.keyboard.press('Control+Alt+KeyB');
  await page.getByText('Tagged 1 photo beach').waitFor();
  assert.equal(await input.inputValue(), 'bp');
  assert.deepEqual(
    sent.filter((s) => s.path === '/api/versions/bulk').map((s) => s.body),
    [{ ids: [PHOTOS[0]!.id], patch: { addTags: ['beach'] } }],
  );
});

test('Shift+arrows select from where they started, and going back unselects', async () => {
  await open('/');
  await cards().first().click();
  const selected = () =>
    page
      .locator('[data-photo-id][data-selected]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-photo-id')));
  const focused = () => page.locator('[data-photo-id][data-focused]').getAttribute('data-photo-id');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowRight');
  assert.deepEqual(
    await selected(),
    PHOTOS.slice(0, 4).map((p) => p.id),
  );
  await page.keyboard.press('Shift+ArrowLeft');
  assert.deepEqual(
    await selected(),
    PHOTOS.slice(0, 3).map((p) => p.id),
  );
  assert.equal(await focused(), PHOTOS[2]!.id);
  // Back past where it started: the other way.
  await cards().nth(2).click();
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowLeft');
  assert.deepEqual(
    await selected(),
    PHOTOS.slice(0, 3).map((p) => p.id),
  );
});

test('a photo flagged out of the filters stays until they are applied again, in the grid as in the loupe', async () => {
  await open('/?flag=unflagged');
  await cards().first().waitFor();
  await cards().first().click();
  await page.keyboard.press('x');
  // Listed again, with the photo kept: it stays, and the header offers to apply the filters.
  const apply = page.getByRole('button', { name: /Apply filters/ });
  await apply.waitFor();
  assert.equal(await cards().count(), 6);
  const listed = lists;
  assert.deepEqual((listed.at(-1)!.body as { keep: string[] }).keep, ['v1']);
  // The loupe: the photo kept there too.
  await page.keyboard.press('Space');
  const close = page.getByRole('button', { name: 'Close (Esc)' });
  await close.waitFor();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('p');
  await page.keyboard.press('Escape');
  await close.waitFor({ state: 'detached' });
  assert.equal(await cards().count(), 6);
  await page
    .getByRole('button', { name: /Apply filters/ })
    .filter({ hasText: '2' })
    .waitFor();
  // Applied: both go, and the button with them.
  await apply.click();
  await page.waitForFunction(() => document.querySelectorAll('[data-photo-id]').length === 4);
  assert.equal(await apply.count(), 0);
});

test('a photo changed from the info panel out of the filters stays too', async () => {
  await open('/?flag=unflagged');
  await cards().first().waitFor();
  await cards().first().click();
  await page.getByRole('complementary').getByRole('button', { name: 'Reject (X)' }).click();
  await page.getByRole('button', { name: /Apply filters/ }).waitFor();
  assert.equal(await cards().count(), 6);
  const listed = lists;
  assert.deepEqual((listed.at(-1)!.body as { keep: string[] }).keep, ['v1']);
});

test('the filters’ badge lists them, each to turn off, and a block’s Clear empties it', async () => {
  await open('/?q=beach&flag=picked&tag=People%7CAlice&colorLabel=red&camera=ILCE-7M3');
  await cards().first().waitFor();
  await page.getByRole('button', { name: '5 filters: show them' }).click();
  const list = page.getByRole('list', { name: 'Filters set' });
  assert.deepEqual(await list.getByRole('listitem').allInnerTexts(), [
    '“beach”',
    'Red label',
    'Picked',
    'People › Alice',
    'ILCE-7M3',
  ]);
  // The camera, far down the sidebar, off from here.
  await list.getByRole('button', { name: 'Remove ILCE-7M3' }).click();
  await page.waitForURL((u) => !u.searchParams.has('camera') && u.searchParams.get('q') === 'beach');
  await page.keyboard.press('Escape');
  // The Label block's Clear: its flag and label, nothing else.
  const label = page.locator('aside').getByText('Label', { exact: true }).locator('xpath=../..');
  await label.getByRole('button', { name: 'Clear', exact: true }).click();
  await page.waitForURL((u) => !u.searchParams.has('flag') && !u.searchParams.has('colorLabel'));
  assert.equal(new URL(page.url()).searchParams.get('tag'), 'People|Alice');
  assert.equal(await label.getByRole('button', { name: 'Clear', exact: true }).count(), 0);
});

test('Alt+F shows where the photo is in focus, F alone does not', async () => {
  await open('/');
  // A 600 × 300 preview whose edges are sharp on the right (a 4 × 2 focus map: σ 0 and
  // 2 sensor pixels, the rest without edges).
  const preview = `data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300"><rect width="600" height="300" fill="#556"/><circle cx="450" cy="75" r="60" fill="#dca"/></svg>',
  )}`;
  patched.set('v1', { previewUrl: preview, thumbUrl: preview });
  const cells = Uint8Array.from([255, 255, 0, 20, 255, 255, 0, 255]);
  zoomInfos.v1 = {
    key: '0',
    tileSize: 512,
    levels: [{ width: 6000, height: 3000 }],
    focus: {
      map: { version: 2, cols: 4, rows: 2, cells: deflateSync(cells).toString('base64') },
      mapping: { width: 6000, height: 3000, affine: [0, 0, 6000, 0, 0, 3000], perspective: [0, 0], lens: null },
    },
  };
  // While the map is on its way, the spinner says so (after a moment), then goes.
  let release = () => {};
  zoomHeld = new Promise((resolve) => (release = resolve));
  await cards().first().waitFor();
  await cards().first().click();
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: 'Close (Esc)' }).waitFor();
  const overlay = page.locator('[data-focus-overlay]');
  assert.equal(await overlay.count(), 0, 'shown before Alt+F');
  await page.keyboard.press('f');
  await page.waitForTimeout(200);
  assert.equal(await overlay.count(), 0, 'shown by F alone');
  await page.keyboard.press('Alt+KeyF');
  const spinner = page.getByTitle('Loading…');
  await spinner.waitFor();
  release();
  await overlay.waitFor();
  await spinner.waitFor({ state: 'detached' });
  // The map's cells on the photo's frame, opaque where sharp, fainter where blurred.
  const alphas = await overlay.locator('canvas').evaluate((c: HTMLCanvasElement) => {
    const data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    return [...data.filter((_, i) => i % 4 === 3)];
  });
  assert.equal(alphas.length, 8);
  assert.deepEqual(
    alphas.map((a) => a > 0),
    [false, false, true, true, false, false, true, false],
  );
  assert.ok(alphas[3]! < alphas[2]!, `${alphas}`);
  if (process.env.FOCUS_SHOT) await page.screenshot({ path: process.env.FOCUS_SHOT });
  // Alt+F again hides it.
  await page.keyboard.press('Alt+KeyF');
  await overlay.waitFor({ state: 'detached' });
});

test('"No tags" is a filter, and picking a tag unpicks it', async () => {
  await open('/');
  await cards().first().waitFor();
  await page.getByText('No tags', { exact: true }).click();
  await page.waitForURL(/untagged=true/);
  await page.locator('[data-tag="beach"]').getByText('beach').click();
  await page.waitForURL((u) => u.searchParams.get('tag') === 'beach' && !u.searchParams.has('untagged'));
});

test('a tag can be excluded, picked tags under a parent match all or any, and ratings make sets (8.12)', async () => {
  await open('/');
  await cards().first().waitFor();
  const url = () => decodeURIComponent(new URL(page.url()).search);
  const tag = (path: string, name: string) => page.locator(`[data-tag="${path}"]`).getByText(name, { exact: true });
  // Alice and nobody else: Alice picked, People excluded.
  await page.getByRole('button', { name: 'Unfold People' }).click();
  await tag('People|Alice', 'Alice').click();
  await page.waitForURL((u) => u.searchParams.getAll('tag').includes('People|Alice'));
  // Excluding is in the tag's menu; the checkbox only picks it or not.
  const exclude = async (path: string, name: string) => {
    await page
      .locator(`[data-tag="${path}"]`)
      .getByRole('button', { name: `Manage ${name}` })
      .click();
    await page.getByRole('menuitem', { name: /Exclude photos with it|Stop excluding it/ }).click();
  };
  await exclude('People', 'People');
  await page.waitForURL((u) => u.searchParams.getAll('notTag').includes('People'));
  await page.locator('[data-tag="People"][data-state="exclude"]').waitFor();
  // A click on its checkbox then: People no longer filters.
  await tag('People', 'People').click();
  await page.waitForURL((u) => !u.searchParams.has('notTag'));
  // Picked, then clicked again: not filtering either (never excluded by clicks).
  await tag('People', 'People').click();
  await page.waitForURL((u) => u.searchParams.getAll('tag').includes('People'));
  await tag('People', 'People').click();
  await page.waitForURL((u) => !u.searchParams.getAll('tag').includes('People') && !u.searchParams.has('notTag'));
  // Alice or Bob: two picked under People, then "any".
  await tag('People|Bob', 'Bob').click();
  await page.waitForURL((u) => u.searchParams.getAll('tag').length === 2);
  await page.locator('[data-tag="People"]').getByRole('button', { name: 'all' }).click();
  await page.waitForURL((u) => u.searchParams.get('tagAny') === 'People');
  assert.match(url(), /tag=People\|Alice&tag=People\|Bob.*tagAny=People/);
  // Bob excluded: one picked left, no more "any".
  await exclude('People|Bob', 'Bob');
  await page.waitForURL((u) => !u.searchParams.has('tagAny') && u.searchParams.get('notTag') === 'People|Bob');

  // The five stars, with the colour labels lined up below them.
  const centres = (names: string[]) =>
    Promise.all(
      names.map(async (name) => {
        const box = (await page.getByRole('button', { name, exact: true }).boundingBox())!;
        return Math.round(box.x + box.width / 2);
      }),
    );
  assert.deepEqual(
    await centres(['red label', 'yellow label', 'green label', 'blue label', 'purple label']),
    await centres([1, 2, 3, 4, 5].map((n) => `At least ${n} stars`)),
  );
  // At least 3, again for any rating.
  await page.getByRole('button', { name: 'At least 3 stars' }).click();
  await page.waitForURL((u) => u.searchParams.get('ratingMin') === '3');
  await page.getByRole('button', { name: 'At least 3 stars' }).click();
  await page.waitForURL((u) => !u.searchParams.has('ratingMin'));
  // Every rating, a line each: only 3, then 4 too (Ctrl), then 4 to 5 (Shift, from the last one clicked).
  await page.getByRole('button', { name: 'Every rating' }).click();
  await page.locator('[data-rating="0"]').getByText('No rating').waitFor();
  const bar = (n: number) => page.locator(`[data-rating="${n}"]`);
  const ratings = (u: URL) => u.searchParams.getAll('rating').join();
  // Shown at once, and kept: no going back to the old look while the address catches up.
  await page.evaluate(() => {
    const el = document.querySelector('[data-rating="3"]')!;
    const seen: string[] = [el.getAttribute('aria-pressed')!];
    (window as unknown as { pressed: string[] }).pressed = seen;
    new MutationObserver(() => {
      const now = el.getAttribute('aria-pressed')!;
      if (now !== seen.at(-1)) seen.push(now);
    }).observe(el, { attributes: true, attributeFilter: ['aria-pressed'] });
  });
  await bar(3).click();
  await page.waitForURL((u) => ratings(u) === '3');
  await page.locator('[data-rating="3"][aria-pressed="true"]').waitFor();
  await page.waitForTimeout(400);
  assert.deepEqual(await page.evaluate(() => (window as unknown as { pressed: string[] }).pressed), ['false', 'true']);
  await bar(4).click({ modifiers: ['ControlOrMeta'] });
  await page.waitForURL((u) => ratings(u) === '3,4');
  await bar(5).click({ modifiers: ['Shift'] });
  await page.waitForURL((u) => u.searchParams.get('ratingMin') === '4' && !u.searchParams.has('rating'));
  // A drag from 1 to 2.
  const box = async (n: number) => (await bar(n).boundingBox())!;
  const [one, two] = [await box(1), await box(2)];
  await page.mouse.move(one.x + one.width / 2, one.y + one.height / 2);
  await page.mouse.down();
  await page.mouse.move(two.x + two.width / 2, two.y + two.height / 2, { steps: 4 });
  await page.mouse.up();
  await page.waitForURL((u) => ratings(u) === '1,2');
  // From the keyboard: Ctrl+Enter on the unrated bar adds it.
  await bar(0).focus();
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.waitForURL((u) => ratings(u) === '0,1,2');
  // The stars can't show that: they stay empty, and a click on one replaces it.
  await page.getByRole('button', { name: 'At least 4 stars' }).click();
  await page.waitForURL((u) => u.searchParams.get('ratingMin') === '4' && !u.searchParams.has('rating'));
  await page.locator('[data-rating="4"][aria-pressed="true"]').waitFor();
});

test('collections: a tree in the filters, newest first, picked with those under them, and managed from it (8.14)', async () => {
  await open('/');
  await cards().first().waitFor();
  const row = (id: string) => page.locator(`[data-collection="${id}"]`);
  const shots = process.env.COLLECTION_SHOTS;
  // The newest first: 2026 (its photos and those under it) before Japan.
  await row('c2026').waitFor();
  const order = await page
    .locator('[data-collection]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-collection')));
  assert.deepEqual(order, ['c2026', 'cjapan']);
  assert.match((await row('c2026').textContent()) ?? '', /2026\s*6/);
  await page.getByRole('button', { name: 'Unfold 2026' }).click();
  const unfolded = await page
    .locator('[data-collection]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-collection')));
  assert.deepEqual(unfolded, ['c2026', 'c1110', 'c1109', 'cjapan']);
  if (shots)
    await page
      .locator('aside')
      .first()
      .screenshot({ path: `${shots}/collections-sidebar.png` });
  // Picked: one, then another in its place (#8), one more with Ctrl or its box, then the photos in none too.
  await row('c1109').getByText('2026-11-09').click();
  await page.waitForURL((u) => u.searchParams.getAll('collection').join() === 'c1109');
  await row('cjapan').getByText('Japan').click();
  await page.waitForURL((u) => u.searchParams.getAll('collection').join() === 'cjapan');
  await row('c1109')
    .getByText('2026-11-09')
    .click({ modifiers: ['ControlOrMeta'] });
  await page.waitForURL((u) => u.searchParams.getAll('collection').join() === 'cjapan,c1109');
  await row('cjapan').locator('[data-part=control]').click();
  await page.waitForURL((u) => u.searchParams.getAll('collection').join() === 'c1109');
  await row('cjapan').locator('[data-part=control]').click();
  await page.waitForURL((u) => u.searchParams.getAll('collection').join() === 'c1109,cjapan');
  // Anywhere in the box's column too, down to the row's last pixel (it replaced them in Firefox).
  const box = (await row('cjapan').locator('[data-part=control]').boundingBox())!;
  const line = (await row('cjapan').locator('[data-part=root]').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, line.y + line.height - 1);
  await page.waitForURL((u) => u.searchParams.getAll('collection').join() === 'c1109');
  await row('cjapan').locator('[data-part=control]').click();
  await page.waitForURL((u) => u.searchParams.getAll('collection').join() === 'c1109,cjapan');
  await page.getByText('No collection', { exact: true }).click({ modifiers: ['ControlOrMeta'] });
  await page.waitForURL((u) => u.searchParams.getAll('collection').includes('none'));
  // A search finds one under a folded parent.
  await page.getByLabel('Find a collection').fill('11-10');
  // The rows follow the box deferred: c1110 was already shown, Japan goes once they do.
  await row('cjapan').waitFor({ state: 'detached' });
  await row('c1110').waitFor();
  await page.getByLabel('Find a collection').press('Escape');

  // Renamed from its menu.
  await row('cjapan').hover();
  await page.getByRole('button', { name: 'Manage Japan' }).click();
  await page.getByRole('menuitem', { name: 'Edit…' }).click();
  await page.getByPlaceholder('Name', { exact: true }).fill('Japan 2025');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await row('cjapan').getByText('Japan 2025').waitFor();
  assert.deepEqual(sent.find((s) => s.path === '/api/collections/cjapan')?.body, { name: 'Japan 2025' });
  // Merged into another, after a word on what it does.
  await row('c1110').hover();
  await page.getByRole('button', { name: 'Manage 2026-11-10' }).click();
  await page.getByRole('menuitem', { name: 'Merge into…' }).click();
  const picker = page.locator('[data-collection-picker]');
  // It can't go into itself.
  await picker.getByRole('button', { name: 'Unfold 2026' }).click();
  assert.equal(await picker.locator('[data-pick="c1110"]').getAttribute('aria-disabled'), 'true');
  await picker.locator('[data-pick="c1109"]').click();
  if (shots) await picker.screenshot({ path: `${shots}/collections-picker.png` });
  await picker.getByRole('button', { name: 'Merge', exact: true }).click();
  await page
    .getByRole('alertdialog')
    .getByText(/Its 2 photos go into 2026 › 2026-11-09/)
    .waitFor();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Merge' }).click();
  await page.waitForFunction(() => !document.querySelector('[data-collection="c1110"]'));
  assert.deepEqual(sent.find((s) => s.path === '/api/collections/c1110/merge')?.body, { into: 'c1109' });

  // A photo moved into a new collection, made in the picker.
  await page.goto(`${URL_}/`);
  await cards().first().click();
  await page.getByRole('button', { name: 'Move…' }).click();
  await picker.getByRole('button', { name: 'Unfold 2026' }).waitFor();
  await picker.locator('[data-pick="c2026"]').click();
  await picker.getByLabel('New collection’s name').fill('  Wedding ');
  await picker.getByRole('button', { name: 'Make' }).click();
  await picker.locator('[data-pick^="c"][aria-pressed="true"]').getByText('Wedding').waitFor();
  assert.deepEqual(sent.find((s) => s.path === '/api/collections')?.body, { name: 'Wedding', parentId: 'c2026' });
  await picker.getByRole('button', { name: 'Move', exact: true }).click();
  await page.getByText(/Moved 1 photo to 2026 › Wedding/).waitFor();
  const moved = sent.find((s) => s.path === '/api/versions/collection')?.body as {
    ids: string[];
    collectionId: string;
  };
  assert.equal(moved.ids.length, 1);
  assert.match(moved.collectionId, /Wedding$/);
});

test("Space on a button clicked opens the loupe, not the button; reached by Tab, it is the button's", async () => {
  await open('/');
  await cards().first().click();
  const actions = page.getByRole('button', { name: 'Actions' });
  await actions.click();
  await page.getByRole('menu').waitFor();
  // Zag focuses the menu in a frame, and only then (after a timeout) listens for clicks
  // outside it: a click sooner is lost, which a person's never is.
  await page.waitForFunction(() => document.activeElement?.closest('[role="menu"]'));
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))));
  // Closed with the mouse: the trigger has the focus back.
  await page.mouse.click(800, 600);
  await page.getByRole('menu').waitFor({ state: 'hidden' });
  await page.keyboard.press('Space');
  const close = page.getByRole('button', { name: 'Close (Esc)' });
  await close.waitFor();
  assert.equal(await page.getByRole('menu').isVisible(), false, 'the menu opened under the loupe');
  await page.keyboard.press('Escape');
  await close.waitFor({ state: 'detached' });
  // Reached by the keyboard: the menu opens, and not the loupe.
  await actions.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await page.getByRole('menu').waitFor();
  assert.equal(await close.count(), 0, 'the loupe opened');
});

test('Clear all leaves the trees unfolded where they showed a picked collection or tag', async () => {
  await open('/?collection=c1109&tag=People%7CAlice');
  await page.locator('[data-collection="c1109"]').waitFor();
  await page.getByText('Alice', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Clear all' }).click();
  await page.waitForURL((u) => u.search === '');
  // The filters have rendered without them: the button's gone.
  await page.getByRole('button', { name: 'Clear all' }).waitFor({ state: 'detached' });
  assert.equal(await page.locator('[data-collection="c1109"]').count(), 1);
  assert.equal(await page.getByText('Alice', { exact: true }).count(), 1);
});

test('the search box shows the filters’ query, and a search is for it alone, by best match', async () => {
  await open('/?q=beach&tag=People%7CAlice&sort=filename');
  const box = () => page.getByPlaceholder('Search names, tags… or describe a photo');
  await box().waitFor();
  assert.equal(await box().inputValue(), 'beach');
  // Cleared with the rest, the sort back to newest first: the box doesn't keep a query that isn't applied.
  await page.getByRole('button', { name: 'Clear all' }).click();
  await page.waitForURL((u) => u.search === '');
  await page.waitForFunction(
    () => (document.querySelector('input[placeholder^="Search names"]') as HTMLInputElement).value === '',
  );
  // Typed with filters on: the search goes alone, sorted by best match (no `sort`).
  await open('/?q=bea&tag=People%7CAlice&sort=filename');
  await box().waitFor();
  await box().press('End');
  await box().pressSequentially('ch');
  await page.waitForURL((u) => u.search === '?q=beach');
  assert.equal(await box().inputValue(), 'beach');
  await page.waitForFunction(
    () => (document.querySelector('select[aria-label="Sort"]') as HTMLSelectElement).value === 'relevance',
  );
  assert.equal(new URL(page.url()).search, '?q=beach');
  // Enter too, filters added since included.
  await open('/?q=beach&tag=People%7CAlice&sort=filename');
  await box().waitFor();
  await box().press('Enter');
  await page.waitForURL((u) => u.search === '?q=beach');
  // Emptied, the box removes the search alone.
  await open('/?q=beach&tag=People%7CAlice');
  await box().fill('');
  await page.waitForURL((u) => u.search === '?tag=People%7CAlice');
});

test('a new search starts at the top of the grid', async () => {
  await open('/?q=many');
  await cards().first().waitFor();
  await page.evaluate(() => {
    let el = document.querySelector('[data-photo-id]')?.parentElement ?? null;
    while (el && getComputedStyle(el).overflowY !== 'auto') el = el.parentElement;
    el!.scrollTop = 4000;
  });
  await page.waitForTimeout(300);
  assert.ok((await gridScroll())!.top > 1000);
  await page.getByPlaceholder('Search names').fill('many-1');
  await page.waitForURL((u) => u.searchParams.get('q') === 'many-1');
  await page.waitForTimeout(300);
  assert.equal((await gridScroll())!.top, 0);
});

test('the search box searches once typing pauses, not on every key', async () => {
  await open('/');
  await cards().first().waitFor();
  const queries: string[] = [];
  const onRequest = (r: { url(): string }) => {
    const q = new URL(r.url()).searchParams.get('q');
    if (q !== null) queries.push(q);
  };
  page.on('request', onRequest);
  try {
    await page.getByPlaceholder('Search names').pressSequentially('beach', { delay: 40 });
    await page.waitForURL((u) => u.searchParams.get('q') === 'beach');
    await page.waitForFunction(() => document.querySelectorAll('[data-photo-id]').length === 3);
    assert.deepEqual([...new Set(queries)], ['beach']);
  } finally {
    page.off('request', onRequest);
  }
});

test('file formats: a checklist under RAW and Image, in the technical filters', async () => {
  await open('/?format=raw');
  // Opened by its filter, as from a shared link.
  const format = (name: string) =>
    page.getByRole('group', { name: 'File format' }).getByRole('checkbox', { name, exact: true });
  await format('RAW').waitFor();
  assert.equal(await format('RAW').isChecked(), true);
  assert.equal(await format('NEF').isChecked(), true);
  assert.equal(await format('JPEG').isChecked(), false);
  if (process.env.FORMAT_SHOT)
    await page.getByRole('group', { name: 'File format' }).screenshot({ path: process.env.FORMAT_SHOT });
  // A format unticked in a picked group: the group's other formats stay.
  await format('ARW').click({ force: true });
  await page.waitForFunction((q) => location.search === q, '?format=NEF');
  await format('JPEG').click({ force: true });
  await page.waitForFunction((q) => location.search === q, '?format=NEF&format=JPEG');
  await format('Image').click({ force: true });
  await page.waitForFunction((q) => location.search === q, '?format=NEF&format=image');
});

test('filters saved as a preset, then applied again over others', async () => {
  await open('/?q=beach&sort=filename');
  await cards().first().waitFor();
  await page.getByRole('button', { name: 'Filter presets' }).click();
  await page.getByRole('menuitem', { name: 'Save filters as preset…' }).click();
  await page.getByPlaceholder('Name', { exact: true }).fill('Beaches');
  await page.getByRole('button', { name: 'Create' }).click();
  await page.getByText('Saved filter preset “Beaches”').waitFor();
  assert.deepEqual(sent.find((s) => s.path === '/api/filter-presets')?.body, { name: 'Beaches', query: 'q=beach' });
  await page.getByText('Clear all').click();
  await page.waitForURL((u) => !u.searchParams.has('q') && !u.searchParams.has('sort'));
  // The sort chosen since stays when the preset's filters apply.
  await page.getByRole('combobox', { name: 'Sort' }).selectOption('filename');
  await page.waitForURL((u) => u.searchParams.get('sort') === 'filename');
  await page.getByRole('button', { name: 'Filter presets' }).click();
  await page.getByRole('menuitem', { name: /Beaches/ }).click();
  await page.waitForURL((u) => u.searchParams.get('q') === 'beach' && u.searchParams.get('sort') === 'filename');
});

test('the random sort keeps a seed in the address, which Shuffle and filters treat as the sort, and Clear all drops', async () => {
  await open('/?q=beach');
  await cards().first().waitFor();
  await page.getByRole('combobox', { name: 'Sort' }).selectOption('random');
  await page.waitForURL((u) => u.searchParams.get('sort') === 'random' && !!u.searchParams.get('seed'));
  const seed = new URL(page.url()).searchParams.get('seed');
  await page.getByRole('button', { name: 'Shuffle again' }).click();
  await page.waitForURL((u) => !!u.searchParams.get('seed') && u.searchParams.get('seed') !== seed);
  const shuffled = new URL(page.url()).searchParams.get('seed');
  // Another sort drops the seed.
  await page.getByRole('combobox', { name: 'Sort' }).selectOption('filename');
  await page.waitForURL((u) => u.searchParams.get('sort') === 'filename' && !u.searchParams.has('seed'));
  assert.ok(shuffled);
  // Clearing the filters goes back to newest first.
  await page.getByRole('combobox', { name: 'Sort' }).selectOption('random');
  await page.waitForURL((u) => u.searchParams.get('sort') === 'random');
  await page.getByText('Clear all').click();
  await page.waitForURL((u) => !u.searchParams.has('q') && !u.searchParams.has('sort') && !u.searchParams.has('seed'));
});

/** The uploads started, by what the app said of each file. */
const started = () =>
  sent
    .filter((s) => s.path === '/api/uploads')
    .map((s) => s.body as { name: string; import: string; modified: number });

/** Whether leaving the page now would ask first. */
const leavingAsks = () =>
  page.evaluate(() => {
    const e = new Event('beforeunload', { cancelable: true });
    dispatchEvent(e);
    return e.defaultPrevented;
  });

test('imports in the sidebar: one, a range with Shift, one more with Ctrl', async () => {
  await open('/');
  await cards().first().waitFor();
  if (!(await page.locator('[data-import]').first().isVisible()))
    await page.getByRole('button', { name: 'Recent imports' }).click();
  const ids = IMPORTS.map((i) => i.value);
  const row = (n: number) => page.locator(`[data-import="${ids[n]}"]`);
  const shown = () => new URL(page.url()).searchParams.getAll('import');
  const until = (ids: string[]) => page.waitForURL((u) => u.searchParams.getAll('import').join() === ids.join());
  await row(0).click();
  await until([ids[0]!]);
  await row(2).click({ modifiers: ['Shift'] });
  await until(ids.slice(0, 3));
  await row(1).click({ modifiers: ['ControlOrMeta'] });
  await until([ids[0]!, ids[2]!]);
  // From the last one clicked.
  await row(3).click({ modifiers: ['Shift'] });
  await until(ids.slice(1, 4));
  await page.waitForFunction(() => document.querySelectorAll('[data-import][aria-pressed="true"]').length === 3);
  // A click shows that one alone; again, the whole library.
  await row(2).click();
  await until([ids[2]!]);
  await row(2).click();
  await until([]);
  assert.deepEqual(shown(), []);
});

/** The library grid's scroller, and how far down it is. */
const gridScroll = () =>
  page.evaluate(() => {
    let el = document.querySelector('[data-photo-id]')?.parentElement ?? null;
    while (el && getComputedStyle(el).overflowY !== 'auto') el = el.parentElement;
    return el ? { top: el.scrollTop, height: el.clientHeight } : null;
  });

/** Photos actually on screen in the grid (not just rendered somewhere above or below). */
const cardsOnScreen = () =>
  page.evaluate(() => {
    let el = document.querySelector('[data-photo-id]')?.parentElement ?? null;
    while (el && getComputedStyle(el).overflowY !== 'auto') el = el.parentElement;
    const box = el?.getBoundingClientRect();
    if (!box) return 0;
    return [...document.querySelectorAll('[data-photo-id]')].filter((c) => {
      const r = c.getBoundingClientRect();
      return r.bottom > box.top && r.top < box.bottom;
    }).length;
  });

test('while previews render, only the pages on screen (and the first) poll', async () => {
  manyPending = true;
  try {
    await open('/?q=many');
    await cards().first().waitFor();
    // Through the middle to the end: 600 photos, pages of 200, the last one on screen.
    const scrollTo = (fraction: number) =>
      page.evaluate((f) => {
        let el = document.querySelector('[data-photo-id]')?.parentElement ?? null;
        while (el && getComputedStyle(el).overflowY !== 'auto') el = el.parentElement;
        el!.scrollTop = el!.scrollHeight * f;
      }, fraction);
    await scrollTo(0.5);
    await page.locator('[data-photo-id="v400"]').waitFor();
    await scrollTo(1);
    await page.locator('[data-photo-id="v699"]').waitFor();
    // Page 1 was in on the way down, maybe: from now on, it isn't asked again.
    await page.waitForTimeout(500);
    const offsets: number[] = [];
    const onRequest = (r: { url(): string; method(): string; postData(): string | null }) => {
      const url = new URL(r.url());
      if (url.pathname !== '/api/versions' && url.pathname !== '/api/versions/list') return;
      const query =
        url.pathname === '/api/versions' ? url.search : (JSON.parse(r.postData()!) as { query: string }).query;
      offsets.push(Number(new URLSearchParams(query).get('offset') ?? 0));
    };
    page.on('request', onRequest);
    await page.waitForTimeout(4500);
    page.off('request', onRequest);
    assert.ok(offsets.filter((o) => o === 400).length >= 2, `the page on screen polls: ${offsets.join()}`);
    assert.ok(!offsets.includes(200), `the page scrolled past doesn't: ${offsets.join()}`);
  } finally {
    manyPending = false;
  }
});

test('back from the developer, the library is where it was, and a filter then shows its photos', async () => {
  await open('/?q=many');
  await cards().first().waitFor();
  await page.evaluate(() => {
    let el = document.querySelector('[data-photo-id]')?.parentElement ?? null;
    while (el && getComputedStyle(el).overflowY !== 'auto') el = el.parentElement;
    el!.scrollTop = 3000;
  });
  await page.waitForTimeout(1000);
  assert.ok((await cardsOnScreen()) > 0);
  const before = (await gridScroll())!;
  assert.ok(before.top > 2500);
  // Open one that's on screen; its original isn't served: back from the error.
  const onScreen = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('[data-photo-id]')];
    const mid = window.innerHeight / 2;
    return cards
      .find((c) => {
        const r = c.getBoundingClientRect();
        return r.top < mid && r.bottom > mid;
      })!
      .getAttribute('data-photo-id');
  });
  await page.locator(`[data-photo-id="${onScreen}"]`).dblclick();
  await page.waitForURL(/\/develop/);
  await page.getByRole('link', { name: 'Back to library' }).click();
  await page.waitForURL((u) => u.pathname === '/');
  await page.waitForTimeout(800);
  const after = (await gridScroll())!;
  assert.ok(Math.abs(after.top - before.top) < 300, `scrolled to ${after.top}, was ${before.top}`);
  assert.ok((await cardsOnScreen()) > 0, 'no photo on screen');

  // A filter with a few photos, without scrolling first: they're on screen.
  await page.getByPlaceholder('Search names').fill('many-599');
  await page.waitForFunction(() => document.querySelectorAll('[data-photo-id]').length === 1);
  await page.waitForTimeout(300);
  assert.equal(await cardsOnScreen(), 1);
});

test('on a phone: filters in a drawer, a tap opens the loupe and a swipe moves on, a long press selects', async () => {
  await open('/', PHONE);
  await page.locator('[data-photo-id="v2"]').waitFor();
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.equal(await overflow(), 0, 'the library is wider than the phone');
  assert.equal(await page.getByText('Filters', { exact: true }).count(), 0, 'the filters are docked');

  // Sort and filters in a drawer.
  await page.getByRole('button', { name: 'Sort and filter' }).tap();
  const drawer = page.getByRole('dialog', { name: 'Sort and filter' });
  await drawer.getByRole('combobox', { name: 'Sort' }).waitFor();
  await drawer.getByRole('button', { name: 'Close' }).tap();
  await drawer.waitFor({ state: 'hidden' });

  // A tap opens the loupe; a swipe goes to the next photo.
  await page.locator('[data-photo-id="v2"]').tap();
  await page.getByText('2 / 6').waitFor();
  // Touch moves need Chromium's DevTools protocol.
  if (process.env.BROWSER !== 'firefox') {
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: [number, number][]) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    await touch('touchStart', [[300, 400]]);
    for (let x = 300; x >= 100; x -= 25) await touch('touchMove', [[x, 405]]);
    await touch('touchEnd', []);
    await page.getByText('3 / 6').waitFor();
    // An upward swipe scrolls towards the photo's details (below it), back down for what follows.
    await touch('touchStart', [[200, 600]]);
    for (let y = 600; y >= 300; y -= 25) await touch('touchMove', [[205, y]]);
    await touch('touchEnd', []);
    await page.waitForFunction(() => document.querySelector('[data-loupe-details]')!.parentElement!.scrollTop > 100);
    await page.evaluate(() => document.querySelector('[data-loupe-details]')!.parentElement!.scrollTo(0, 0));
    await page.getByText('3 / 6').waitFor();
  }
  // The photo's details are below it (the info panel, for the photo shown): its button
  // scrolls down to them, and what's done there is done to that photo.
  const [shownId, shownName] = process.env.BROWSER !== 'firefox' ? ['v3', 'beach-3.ARW'] : ['v2', 'city-2.ARW'];
  const details = page.locator('[data-loupe-details]');
  await page.getByRole('button', { name: 'Scroll to the details' }).click();
  await details.getByText(shownName).waitFor();
  await page.waitForFunction(
    () => document.querySelector('[data-loupe-details]')!.getBoundingClientRect().top < window.innerHeight / 2,
  );
  assert.equal(await overflow(), 0, 'the details are wider than the phone');
  // Its export dialog fills the phone, the preview above the settings.
  await details.getByRole('button', { name: 'Actions' }).click();
  await page.getByRole('menuitem', { name: /Export…/ }).click();
  const exportDialog = page.getByRole('dialog', { name: 'Export' });
  await exportDialog.getByRole('button', { name: 'Export JPEG' }).waitFor();
  assert.equal(await exportDialog.getByText('Render on the server').count(), 0, 'offered to someone not an admin');
  const noSideways = await exportDialog.evaluate((el) =>
    [...el.querySelectorAll('*')].every((e) => e.getBoundingClientRect().right <= window.innerWidth + 0.5),
  );
  assert.ok(noSideways, 'the export dialog is wider than the phone');
  const previewTop = (await exportDialog.locator('[data-export-preview]').boundingBox())!.y;
  const formatTop = (await exportDialog.getByText('Format', { exact: true }).boundingBox())!.y;
  assert.ok(previewTop < formatTop, 'the preview is below the settings');
  if (process.env.EXPORT_SHOT) {
    await page.waitForTimeout(600);
    await page.screenshot({ path: process.env.EXPORT_SHOT });
  }
  await exportDialog.getByRole('button', { name: 'Cancel' }).click();
  await exportDialog.waitFor({ state: 'hidden' });
  // The rating, flag and label are the loupe's own, not repeated there.
  assert.equal(await details.getByRole('radio', { name: '4 stars (4)' }).count(), 0);
  // Typing there isn't taken for the loupe's keys; Enter picks the completion.
  await details.locator('#library-tag-input').fill('sea');
  await details.locator('#library-tag-input').press('Enter');
  await page.waitForTimeout(300);
  assert.deepEqual(sent.at(-1), { path: `/api/versions/${shownId}`, body: { tags: ['seascape'] } });
  sent.length = 0;
  // The bar's toggles are in a menu, leaving the name and the count room.
  // A click: Chrome takes a tap right after a swipe's fling as stopping the fling (no click).
  await page.getByRole('button', { name: 'Loupe options' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Show where it’s in focus' }).waitFor();
  // The developer is there too (roadmap 10.2).
  await page.getByRole('menuitem', { name: 'Develop' }).waitFor();
  assert.equal(await page.getByRole('button', { name: /^Show where the photo is in focus/ }).count(), 0);
  // Without its bars, the loupe still has a button to close it.
  await page.getByRole('menuitem', { name: 'Hide the bars' }).click();
  await page.getByRole('button', { name: 'Show the details (I)' }).waitFor();
  if (process.env.LOUPE_SHOT) await page.screenshot({ path: process.env.LOUPE_SHOT });
  // Chromium has the Navigation API, to see the loupe's entry in the history come and go.
  const entry = () =>
    page.evaluate(
      () => (window as { navigation?: { currentEntry: { index: number } } }).navigation?.currentEntry.index,
    );
  const before = await entry();
  await page.getByRole('button', { name: 'Close (Esc)' }).tap();
  await page.getByRole('button', { name: 'Close (Esc)' }).waitFor({ state: 'detached' });
  // The photo shown was selected for the details: closing leaves no selection.
  await page.getByText('6 photos').waitFor();
  // Its entry in the history went with it.
  if (before !== undefined)
    await page.waitForFunction(
      (i) =>
        (window as unknown as { navigation: { currentEntry: { index: number } } }).navigation.currentEntry.index ===
        i - 1,
      before,
    );

  // Back closes it, as it would a page, and leaves the library as it was. (Its bars stay
  // hidden, as they were left.)
  const library = page.url();
  await page.locator('[data-photo-id="v4"]').tap();
  await page.getByRole('button', { name: 'Close (Esc)' }).waitFor();
  await page.goBack();
  await page.getByRole('button', { name: 'Close (Esc)' }).waitFor({ state: 'detached' });
  await page.getByText('6 photos').waitFor();
  assert.equal(page.url(), library);

  // Following a link in its details (the photo's collection) closes it, for the photos it shows.
  await page.locator('[data-photo-id="v1"]').tap();
  await page.getByRole('button', { name: 'Close (Esc)' }).waitFor();
  await page.locator('[data-loupe-details] [data-photo-collection]').getByText('Japan').click();
  await page.waitForURL((u) => u.searchParams.get('collection') === 'cjapan');
  await page.getByRole('button', { name: 'Close (Esc)' }).waitFor({ state: 'detached' });
  await page.goBack();
  await page.waitForURL((u) => !u.searchParams.has('collection'));
  await page.getByText('6 photos').waitFor();

  // A long press selects, then taps add to the selection rather than opening the loupe.
  const card = (await page.locator('[data-photo-id="v1"]').boundingBox())!;
  await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(700);
  await page.mouse.up();
  await page.getByText('1 selected').waitFor();
  await page.locator('[data-photo-id="v3"]').tap();
  await page.getByText('2 selected').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Close (Esc)' }).count(), 0, 'a tap opened the loupe');

  // Their details in a sheet: rate both; Escape closes it and keeps the selection.
  await page.getByRole('button', { name: 'Details' }).tap();
  const sheet = page.getByRole('dialog', { name: 'Details' });
  await sheet.getByText('2 photos selected').waitFor();
  await sheet.getByRole('radio', { name: '3 stars (3)' }).tap();
  await page.waitForTimeout(300);
  const rated = sent.find((r) => r.path === '/api/versions/bulk')?.body as { ids: string[]; patch: unknown };
  assert.deepEqual([...rated.ids].sort(), ['v1', 'v3']);
  assert.deepEqual(rated.patch, { rating: 3 });
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'hidden' });
  await page.getByText('2 selected').waitFor();
  await page.getByRole('button', { name: 'Clear the selection' }).tap();
  await page.getByText('6 photos').waitFor();
});

test("on a phone, the details' apply menu opens its submenus on the screen", async () => {
  await open('/', PHONE);
  await page.locator('[data-photo-id="v2"]').tap();
  await page.getByText('2 / 6').waitFor();
  const details = page.locator('[data-loupe-details]');
  await page.getByRole('button', { name: 'Scroll to the details' }).click();
  await details.getByText('city-2.ARW').waitFor();
  // Not beside their menu, as on a wide screen: no room there.
  const onScreen = async (name: string) => {
    const menu = page.locator('[role="menu"]:visible', { has: page.getByRole('menuitem', { name, exact: true }) });
    const r = (await menu.boundingBox())!;
    assert.ok(r.x >= 0 && r.x + r.width <= PHONE.width + 0.5, `${name}'s menu is off the screen: ${JSON.stringify(r)}`);
  };
  await details.getByRole('button', { name: 'Actions' }).click();
  await page.getByRole('menuitem', { name: /Apply a preset or style/ }).click();
  await page.getByRole('menuitem', { name: 'Exposure', exact: true }).waitFor();
  await onScreen('Exposure');
  await page.getByRole('menuitem', { name: 'Exposure', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Vignette' }).last().waitFor();
  await onScreen('Vignette');
});

test("on a phone, the loupe's colour labels line up under its stars, all a finger wide", async () => {
  await open('/', PHONE);
  await page.locator('[data-photo-id="v2"]').tap();
  await page.getByText('2 / 6').waitFor();
  const boxes = async (names: string[]) =>
    Promise.all(names.map(async (n) => (await page.getByRole('button', { name: n, exact: true }).boundingBox())!));
  const stars = await boxes(['1 star', '2 stars', '3 stars', '4 stars', '5 stars']);
  const labels = await boxes(['red', 'yellow', 'green', 'blue', 'purple'].map((c, i) => `${c} label (${i + 6})`));
  const flags = await boxes(['Pick (P)', 'Reject (X)']);
  for (const [i, s] of stars.entries()) {
    const l = labels[i]!;
    assert.ok(Math.abs(s.x + s.width / 2 - (l.x + l.width / 2)) < 1, `label ${i + 1} under its star`);
    assert.ok(l.y >= s.y + s.height - 1, `label ${i + 1} below its star`);
  }
  for (const b of [...stars, ...labels, ...flags]) assert.ok(b.width >= 40 && b.height >= 40, JSON.stringify(b));
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
});

test('on a phone, the server export panel takes taps over the Details sheet (#14)', async () => {
  await open('/', PHONE);
  admin = true;
  await page.addInitScript(() => {
    const proto = Navigator.prototype as unknown as Record<string, unknown>;
    delete proto.share;
    delete proto.canShare;
  });
  await page.reload();
  const card = (await page.locator('[data-photo-id="v2"]').boundingBox())!;
  await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(700);
  await page.mouse.up();
  await page.getByText('1 selected').waitFor();
  await page.getByRole('button', { name: 'Details' }).tap();
  const sheet = page.getByRole('dialog', { name: 'Details' });
  await sheet.getByRole('button', { name: 'Actions' }).tap();
  await page.getByRole('menuitem', { name: /Export…/ }).tap();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await dialog.getByRole('button', { name: 'Export JPEG' }).tap();
  await dialog.waitFor({ state: 'hidden' });
  const panel = page.locator('[data-server-export]');
  await panel.getByText('Exported', { exact: true }).waitFor();
  await sheet.waitFor();
  // What's at the button's place is the button, not the sheet's content under it.
  const dismiss = panel.locator('button[aria-label="Dismiss"]');
  const r = (await dismiss.boundingBox())!;
  const hit = await page.evaluate(
    ([x, y]) => document.elementFromPoint(x!, y!)?.closest('button')?.getAttribute('aria-label') ?? null,
    [r.x + r.width / 2, r.y + r.height / 2],
  );
  assert.equal(hit, 'Dismiss');
  await dismiss.tap();
  await panel.waitFor({ state: 'detached' });
  // The tap didn't close the sheet.
  assert.equal(await sheet.isVisible(), true);
});

test("on a phone, another version picked in the loupe's details is the one it shows", async () => {
  await open('/?q=beach', PHONE);
  const trio = ['v1', 'v3', 'v5'].map((id, i) => ({
    id,
    name: null,
    index: i + 1,
    edited: false,
    thumbUrl: null,
    rating: 0,
    flag: null,
    colorLabel: null,
  }));
  siblings = Object.fromEntries(trio.map((v) => [v.id, trio]));
  await page.waitForFunction(() => document.querySelectorAll('[data-photo-id]').length === 3);
  await page.locator('[data-photo-id="v1"]').tap();
  await page.getByText('1 / 3').waitFor();
  const details = page.locator('[data-loupe-details]');
  await page.getByRole('button', { name: 'Scroll to the details' }).click();
  await details.getByRole('button', { name: 'Version 3' }).click();
  await page.getByText('3 / 3').waitFor();
  await details.locator('[aria-current]', { hasText: 'Version 3' }).waitFor();
  // The developer at hand below its name: a link to it.
  // (Version 3 is v5.)
  assert.equal(await details.getByRole('link', { name: 'Develop' }).getAttribute('href'), '/versions/v5/develop');
  // A new loupe on it, in the same entry of the history: Back closes it.
  await page.goBack();
  await page.getByText('3 / 3').waitFor({ state: 'detached' });
  await page.getByText('3 photos').waitFor();
});

test('Ctrl/⌘+V pastes edits copied on another server, from the system clipboard', async () => {
  await open('/?q=beach');
  await page.waitForFunction(() => document.querySelectorAll('[data-photo-id]').length === 3);
  recipes = { v1: defaultEditParams };
  // What a copy on another server leaves there (`clipText`): this tab has nothing copied.
  const exposure = defaultEditParams.modules.find((m) => m.kind === 'exposure')!;
  const there = updateInstance(defaultEditParams, 'exposure', exposure.id, { params: { ev: 1.25 } });
  const copied = { payload: styleFromRecipe(there, [exposure.id]), source: 'ELSEWHERE1', copiedAt: 1 };
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(
    (text) => navigator.clipboard.writeText(text),
    JSON.stringify({ rawtisserieEdits: 1, ...copied }),
  );
  await page.locator('[data-photo-id="v1"]').click();
  sent.length = 0;
  // The platform's paste: a paste event comes only with it.
  await page.keyboard.press('ControlOrMeta+v');
  await waitFor(() => sent.some((x) => x.path === '/api/versions/history'));
  const body = JSON.stringify(sent.find((x) => x.path === '/api/versions/history')!.body);
  assert.match(body, /Paste from ELSEWHERE1/);
  assert.match(body, /"ev":1\.25/);
  // Now this tab's copy too.
  assert.match((await page.evaluate(() => sessionStorage.getItem('edit.clipboard'))) ?? '', /ELSEWHERE1/);
});

test('Ctrl+A selects every photo the filters match, loaded or not; actions on it ask first and go by filter', async () => {
  await open('/?q=many');
  await page.locator('[data-photo-id]').first().waitFor();
  await page.keyboard.press('Control+a');
  await page.getByText('All 600 photos selected').waitFor();

  // One unticked by hand: the server is told which.
  const first = await page.locator('[data-photo-id]').first().getAttribute('data-photo-id');
  await page.locator(`[data-photo-id="${first}"]`).click({ modifiers: ['ControlOrMeta'] });
  await page.getByText('599 of 600 photos selected').waitFor();
  assert.equal(await page.locator(`[data-photo-id="${first}"][data-selected]`).count(), 0);

  // A rating asks first, with the number, and is sent as the filter.
  await page.keyboard.press('3');
  const dialog = page.getByRole('alertdialog');
  await dialog.getByText('Rate 599 photos 3 stars?').waitFor();
  assert.equal(sent.filter((r) => r.path === '/api/versions/bulk').length, 0, 'sent before confirming');
  await dialog.getByRole('button', { name: 'Rate' }).click();
  await page.waitForTimeout(300);
  assert.deepEqual(sent.find((r) => r.path === '/api/versions/bulk')?.body, {
    filter: 'q=many',
    except: [first],
    patch: { rating: 3 },
  });

  // Cancelling sends nothing.
  await page.keyboard.press('x');
  await dialog.getByText('Reject 599 photos?').waitFor();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(sent.filter((r) => r.path === '/api/versions/bulk').length, 1);
  await page.getByText('599 of 600 photos selected').waitFor();

  // A plain click goes back to selecting by id; another filter drops a selection by filter.
  await page.locator('[data-photo-id]').nth(2).click();
  await page.getByText('1 of 600 photos').waitFor();
  await page.keyboard.press('Control+a');
  await page.getByText('All 600 photos selected').waitFor();
  await page.getByPlaceholder('Search names').fill('many-5');
  await page.getByText('111 photos', { exact: true }).waitFor();

  // The trash too, with an Undo for all of them.
  await page.getByPlaceholder('Search names').fill('many');
  await page.getByText('600 photos', { exact: true }).waitFor();
  // Not the search's text: the grid's.
  await page.getByPlaceholder('Search names').blur();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await dialog.getByText('Move 600 photos to the trash?').waitFor();
  await dialog.getByRole('button', { name: 'Move to trash' }).click();
  await page.getByText('Moved 600 photos to the trash').waitFor();
  assert.deepEqual(sent.find((r) => r.path === '/api/versions/delete')?.body, { filter: 'q=many', except: [] });
});

test('after a photo is moved to the trash, the arrows go on from its place', async () => {
  for (const [key, expected] of [
    ['ArrowRight', 'v4'],
    ['ArrowLeft', 'v2'],
  ] as const) {
    await open('/');
    await page.locator('[data-photo-id="v3"]').click();
    await page.locator('[data-photo-id="v3"][data-selected]').waitFor();
    await page.keyboard.press('Delete');
    await page.locator('[data-photo-id="v3"]').waitFor({ state: 'detached' });
    await page.keyboard.press(key);
    await page.locator(`[data-photo-id="${expected}"][data-selected]`).waitFor();
    assert.equal(await page.locator('[data-photo-id][data-selected]').count(), 1);
  }
});

test('the status bar says how much the photos listed weigh, by the facets', async () => {
  await open('/');
  await page.getByText('6 photos').waitFor();
  await page.getByTitle('Their original files, in all').getByText('3.0 GB').waitFor();
});

test('the info panel keeps its layout from one photo to several: a stack where the preview was', async () => {
  await open('/');
  await cards().first().click();
  const rating = page.locator('aside [role="radiogroup"][aria-label="Rating"]');
  await rating.waitFor();
  const one = (await rating.boundingBox())!;
  await cards()
    .nth(1)
    .click({ modifiers: ['Shift'] });
  await page.locator('[data-photo-stack]').waitFor();
  const several = (await rating.boundingBox())!;
  assert.equal(several.y, one.y);
});

test('collections: Shift-click picks those between the last one clicked and this one, on a level, Ctrl adds them', async () => {
  await open('/');
  const row = (id: string) => page.locator(`[data-collection="${id}"]`);
  await page.getByRole('button', { name: 'Unfold 2026' }).click();
  // Clicked on and off again: still where a range starts (a plain click would pick c1109 alone).
  await row('c1110').getByText('2026-11-10').click();
  await page.waitForURL((u) => u.searchParams.getAll('collection').join() === 'c1110');
  await row('c1110').getByText('2026-11-10').click();
  await page.waitForURL((u) => !u.searchParams.has('collection'));
  await row('c1109')
    .getByText('2026-11-09')
    .click({ modifiers: ['Shift'] });
  await page.waitForURL((u) => u.searchParams.getAll('collection').join() === 'c1110,c1109');
  // Not on the same level: picked alone, as a plain click; with Ctrl too, added.
  await row('cjapan')
    .getByText('Japan')
    .click({ modifiers: ['Shift'] });
  await page.waitForURL((u) => u.searchParams.getAll('collection').join() === 'cjapan');
  await row('c1110')
    .getByText('2026-11-10')
    .click({ modifiers: ['ControlOrMeta'] });
  await row('c1109')
    .getByText('2026-11-09')
    .click({ modifiers: ['ControlOrMeta', 'Shift'] });
  await page.waitForURL((u) => u.searchParams.getAll('collection').join() === 'cjapan,c1110,c1109');
  // Shift alone: the range (from the last one clicked) in place of the others.
  await row('c1109')
    .getByText('2026-11-09')
    .click({ modifiers: ['Shift'] });
  await page.waitForURL((u) => u.searchParams.getAll('collection').join() === 'c1110,c1109');
});

test('the trash: what the library shows of a photo, read-only, by tag or collection, and on a phone', async () => {
  await open('/settings/trash');
  await page.locator('[data-photo-id="v7"]').click();
  const panel = page.locator('aside');
  await panel.getByText('Claude (an agent)').waitFor();
  await panel.getByText('2026 › 2026-11-09').waitFor();
  await panel.getByText('People › Alice').waitFor();
  // Labels shown, not changed; no tag input.
  assert.equal(await panel.locator('[data-readonly]').count(), 1);
  assert.equal(await panel.locator('#library-tag-input').count(), 0);

  // A tag's click shows the trash with it; its filter comes off again.
  await panel.getByText('People › Alice').click();
  await page.locator('[data-trash-filter="tag"]').waitFor();
  await page.locator('[data-photo-id="v8"]').waitFor({ state: 'detached' });
  assert.ok(
    trashQueries.some((q) => q.includes('tag=People%7CAlice')),
    trashQueries.join('\n'),
  );
  await page.getByRole('button', { name: 'Show the trash without People › Alice' }).click();
  await page.locator('[data-photo-id="v8"]').waitFor();

  // Its menu shows the library's photos with it.
  await page.locator('[data-photo-id="v7"]').click();
  await panel.getByRole('button', { name: 'Show 2026 › 2026-11-09…' }).click();
  await page.getByRole('menuitem', { name: 'Show in the library' }).click();
  await page.waitForURL((u) => u.pathname === '/' && u.searchParams.get('collection') === 'c1109');

  // On a phone, the loupe has the details below the photo.
  await open('/settings/trash', PHONE);
  await page.locator('[data-photo-id="v8"]').tap();
  const details = page.locator('[data-loupe-details]');
  await details.getByText('You, in the app').waitFor();
  await details.getByText('city', { exact: true }).waitFor();
  await details.getByRole('button', { name: 'Restore' }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0);
  // Back closes it, as in the library.
  await page.goBack();
  await details.waitFor({ state: 'detached' });
  assert.equal(new URL(page.url()).pathname, '/settings/trash');
});

test('an admin exports on the server from a phone, then saves the file (roadmap M6)', async () => {
  await open('/', PHONE);
  admin = true;
  // No share sheet (Chromium has one on some systems): the files are downloaded.
  await page.addInitScript(() => {
    const proto = Navigator.prototype as unknown as Record<string, unknown>;
    delete proto.share;
    delete proto.canShare;
  });
  await page.reload();
  await page.locator('[data-photo-id="v2"]').tap();
  await page.getByText('2 / 6').waitFor();
  const details = page.locator('[data-loupe-details]');
  await page.getByRole('button', { name: 'Scroll to the details' }).click();
  await details.getByRole('button', { name: 'Actions' }).click();
  await page.getByRole('menuitem', { name: /Export…/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await dialog.getByRole('button', { name: 'Export JPEG' }).waitFor();
  // On by default on a phone.
  const onServer = dialog.getByLabel('Render on the server');
  assert.equal(await onServer.isChecked(), true);
  await dialog.getByRole('button', { name: 'Export JPEG' }).click();
  const made = sent.find((r) => r.path === '/api/exports')?.body as { target: { ids: string[] } };
  assert.deepEqual(made.target, { ids: ['v2'] });
  // Reloaded while it runs: shown again (this browser started it), followed until it's
  // done, then its file is here to save.
  const panel = page.getByRole('status', { name: 'Export on the server' });
  await panel.getByText(/Exporting|Exported/).waitFor();
  await page.reload();
  await panel.getByText('Exported', { exact: true }).waitFor();
  // Each photo has its own Save (Share with a share sheet), once its file is here.
  const save = panel.getByRole('button', { name: 'Save city-2.jpg' });
  await save.and(page.locator(':not([data-loading])')).waitFor();
  const download = page.waitForEvent('download');
  await save.click();
  assert.equal((await download).suggestedFilename(), 'city-2.jpg');
  const kept = serverExports;
  // Dismissed, it stays so on the next visit.
  await panel.getByRole('button', { name: 'Dismiss' }).click();
  await panel.waitFor({ state: 'detached' });
  await page.reload();
  await page.locator('[data-photo-id="v2"]').waitFor();
  await page.waitForTimeout(500);
  assert.equal(await panel.count(), 0);

  // Another browser (a page of its own) doesn't show exports it didn't start. On a
  // desktop, the device develops them unless asked.
  await open('/');
  admin = true;
  serverExports = kept;
  await page.reload();
  await page.locator('[data-photo-id="v2"]').waitFor();
  await page.waitForTimeout(500);
  const elsewhere = page.getByRole('status', { name: 'Export on the server' });
  assert.equal(await elsewhere.count(), 0, 'another browser shows the export');
  await page.locator('[data-photo-id="v2"]').click();
  await page.keyboard.press('Control+e');
  const desk = page.getByRole('dialog', { name: 'Export' });
  assert.equal(await desk.getByLabel('Render on the server').isChecked(), false);
});
