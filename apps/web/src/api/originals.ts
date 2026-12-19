/**
 * Photos' original files, kept in the browser (Cache API) so opening one again doesn't
 * download it again. The HTTP cache can't be relied on for that: Firefox keeps nothing
 * over 50 MB there, and many RAW files are bigger. An original's URL never changes, so
 * there's nothing to invalidate; the least recently used ones go past `budget()`.
 *
 * The cache belongs to the signed-in user (`setOriginalsUser`), and is dropped when
 * someone else signs in or they log out (`clearOriginals`). Without a user, or where the Cache API isn't
 * available (plain HTTP), originals are downloaded every time.
 */
import { FAST_FORMAT } from '@rawtisserie/api';
import { fetchBytes } from './client.ts';

const PREFIX = 'originals:';
/** At most this much, and at most a third of what the browser lets the site store. */
const MAX_BYTES = 4 * 1024 ** 3;
const USED_KEY = 'originals.used';

let user: string | null = null;

const cacheName = (id: string) => PREFIX + id;
const available = () => typeof caches !== 'undefined';

/**
 * Who is signed in: their originals are kept, anyone else's are dropped. Null (signed
 * out, or the session expired) keeps them for when the same user signs in again.
 */
export function setOriginalsUser(id: string | null) {
  if (id === user) return;
  user = id;
  if (id) dropAllBut(id);
}

/** Drop every user's originals (signing out). */
export function clearOriginals() {
  user = null;
  dropAllBut(null);
}

function dropAllBut(id: string | null) {
  if (!id) writeUsed({});
  if (!available()) return;
  void caches
    .keys()
    .then((names) =>
      Promise.all(
        names.filter((n) => n.startsWith(PREFIX) && n !== (id && cacheName(id))).map((n) => caches.delete(n)),
      ),
    )
    .catch(() => {});
}

/** Whether the original at `url` is in the browser already (it then opens at once). */
export async function hasOriginal(url: string): Promise<boolean> {
  const name = user && available() ? cacheName(user) : null;
  const cache = name ? await caches.open(name).catch(() => null) : null;
  return !!(await cache?.match(url).catch(() => undefined));
}

const SPEED_KEY = 'downloads.speed';
/** Downloads smaller or quicker than this don't say much about the connection. */
const MIN_BYTES = 1_000_000;
const MIN_MS = 300;
/** How much a new measure counts against what was known. */
const WEIGHT = 0.5;

/** Note how fast a download went (for Fast mode, roadmap 10.4: `quickFor`). */
function recordDownload(bytes: number, ms: number) {
  if (bytes < MIN_BYTES || ms < MIN_MS) return;
  const speed = bytes / (ms / 1000);
  const known = knownSpeed();
  const next = known === null ? speed : known * (1 - WEIGHT) + speed * WEIGHT;
  localStorage.setItem(SPEED_KEY, String(Math.round(next)));
}

/** Bytes per second the last downloads went at, or null before any. */
export function knownSpeed(): number | null {
  const v = Number(localStorage.getItem(SPEED_KEY));
  return Number.isFinite(v) && v > 0 ? v : null;
}

export interface FetchOriginalOptions {
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
  /** Keep it once downloaded (default). False for a one-off, like exporting many photos. */
  keep?: boolean;
}

/** An original's bytes: from the browser's copy when there is one, else downloaded. */
export async function fetchOriginal(
  url: string,
  { onProgress, signal, keep = true }: FetchOriginalOptions = {},
): Promise<ArrayBuffer> {
  const name = user && available() ? cacheName(user) : null;
  const cache = name ? await caches.open(name).catch(() => null) : null;
  const hit = await cache?.match(url).catch(() => undefined);
  if (hit) {
    try {
      const bytes = await hit.arrayBuffer();
      touch(url);
      onProgress?.(1);
      return bytes;
    } catch {
      // Unreadable: downloaded again below, which replaces it.
    }
  }
  // Not in the HTTP cache as well: it would only be a second copy.
  const started = performance.now();
  const bytes = await fetchBytes(url, onProgress, signal, cache ? 'no-store' : undefined);
  recordDownload(bytes.byteLength, performance.now() - started);
  if (cache && keep) {
    // The response copies the bytes now, so the caller may transfer `bytes` meanwhile.
    const stored = new Response(bytes, { headers: { 'content-length': String(bytes.byteLength) } });
    void cache
      .put(url, stored)
      .then(() => {
        touch(url);
        return trim(cache);
      })
      .catch(() => trim(cache).catch(() => {}));
  }
  return bytes;
}

/**
 * The original of the photo whose file has this SHA-256 (what multiple exposures refer
 * to another photo by), or null when the user has none: a `RenderBackend` exposure source.
 */
export function originalByHash(sha256: string): Promise<ArrayBuffer | null> {
  return fetchOriginal(`/api/originals/${encodeURIComponent(sha256)}`).catch(() => null);
}

/**
 * The fast copy (roadmap 10.4) of the photo `sha256` that a multiple exposure blends in,
 * from `base` (`/api`, or a share's): null when it has none, or when its original is in the
 * browser already (then that's quicker).
 */
export async function fastByHash(base: string, sha256: string): Promise<ArrayBuffer | null> {
  const at = `${base}/originals/${encodeURIComponent(sha256)}`;
  if (await hasOriginal(at)) return null;
  return fetchBytes(`${at}/fast?format=${FAST_FORMAT}`).catch(() => null);
}

/** `originalByHash` through a share (roadmap 8.18): the photos its multiple exposures blend in. */
export const originalByHashAt =
  (base: string) =>
  (sha256: string): Promise<ArrayBuffer | null> =>
    fetchOriginal(`${base}/originals/${encodeURIComponent(sha256)}`).catch(() => null);

/** Where a kept raw denoise of `url` named `key` (`denoiseKeyName`) is in the cache. */
function denoisedUrl(url: string, key: string): string {
  const u = new URL(url, location.href);
  u.searchParams.set('denoised', key);
  return u.href;
}

/** The original `url` a cache entry is for (itself, or the one it's a kept denoise of). */
function originalOf(entry: string): string {
  const u = new URL(entry);
  u.searchParams.delete('denoised');
  return u.href;
}

/**
 * Where the server keeps the raw denoise of the photo whose original is at `url` (roadmap
 * 3.12): one's own photo's (`/api/photos/:id/original`), or a shared one's, read only
 * (`/api/shared/:key/photos/:id/original`; `write`: null for those).
 */
export function serverDenoisedUrl(url: string, key: string, write = false): string | null {
  const m = /^(\/api(\/shared\/[^/]+)?)\/photos\/([^/?]+)\/original$/.exec(url);
  if (!m || (write && m[2])) return null;
  return `${m[1]}/photos/${m[3]}/denoised?key=${encodeURIComponent(key)}`;
}

/**
 * The raw denoise of the original at `url` kept for `key` (roadmap 3.12), and where it
 * came from, or null: from the browser's cache (`keepDenoised`), else from the server
 * (`onProgress` follows it), then kept in the cache. It's read with the RAW file.
 */
export async function fetchDenoised(
  url: string,
  key: string,
  onProgress?: (fraction: number) => void,
): Promise<{ bytes: ArrayBuffer; from: 'browser' | 'server' } | null> {
  const name = user && available() ? cacheName(user) : null;
  const cache = name ? await caches.open(name).catch(() => null) : null;
  const entry = denoisedUrl(url, key);
  const hit = await cache?.match(entry).catch(() => undefined);
  if (hit) {
    try {
      const bytes = await hit.arrayBuffer();
      touch(entry);
      return { bytes, from: 'browser' };
    } catch {
      // Read from the server instead.
    }
  }
  const at = serverDenoisedUrl(url, key);
  const bytes = at ? await fetchBytes(at, onProgress).catch(() => null) : null;
  if (!bytes) return null;
  if (name) void keepInCache(name, url, key, bytes.slice(0));
  return { bytes, from: 'server' };
}

/**
 * Keep the raw denoise of the original at `url` (roadmap 3.12): beside it in the cache,
 * where others of it go (one per photo, as on the server), and on the server, for the
 * user's other devices and exports (only one's own photos: `browser` for the others).
 * Rejects, saying why, when the server doesn't take it: it's in the cache still.
 */
export async function keepDenoised(url: string, key: string, file: ArrayBuffer): Promise<'server' | 'browser'> {
  const name = user && available() ? cacheName(user) : null;
  if (name) void keepInCache(name, url, key, file.slice(0));
  const at = serverDenoisedUrl(url, key, true);
  if (!at) return 'browser';
  const res = await fetch(at, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/octet-stream' },
    body: file,
  });
  if (res.ok) return 'server';
  if (res.status === 413) throw new Error('It weighs more than the RAW file, which is compressed further.');
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  throw new Error(body?.error ?? `The server answered ${res.status}.`);
}

/** Counted in the same budget as originals. */
async function keepInCache(name: string, url: string, key: string, file: ArrayBuffer) {
  const entry = denoisedUrl(url, key);
  const original = new URL(url, location.href).href;
  try {
    const cache = await caches.open(name);
    await cache.put(entry, new Response(file, { headers: { 'content-length': String(file.byteLength) } }));
    touch(entry);
    const others = (await cache.keys()).filter(
      (r) => r.url !== entry && r.url !== original && originalOf(r.url) === original,
    );
    await Promise.all(others.map((r) => cache.delete(r)));
    await trim(cache);
  } catch {
    // Not kept here: the server has it.
  }
}

export interface CachedOriginal {
  url: string;
  size: number;
  /** When it was last opened (ms), 0 when unknown: those go first. */
  usedAt: number;
}

/** Which originals to drop for the rest to fit in `budget` bytes: the least recently used. */
export function evictions(entries: CachedOriginal[], budget: number): string[] {
  let total = entries.reduce((sum, e) => sum + e.size, 0);
  const out: string[] = [];
  for (const e of [...entries].sort((a, b) => a.usedAt - b.usedAt)) {
    if (total <= budget) break;
    out.push(e.url);
    total -= e.size;
  }
  return out;
}

async function budget() {
  const quota = (await navigator.storage?.estimate?.().catch(() => null))?.quota;
  return quota ? Math.min(MAX_BYTES, quota / 3) : MAX_BYTES;
}

let trimming: Promise<void> | null = null;

/** Drop the least recently used originals past the budget (one pass at a time). */
function trim(cache: Cache): Promise<void> {
  trimming ??= (async () => {
    const used = readUsed();
    const requests = await cache.keys();
    const entries = await Promise.all(
      requests.map(async (req) => {
        const res = await cache.match(req);
        return { url: req.url, size: Number(res?.headers.get('content-length')) || 0, usedAt: used[req.url] ?? 0 };
      }),
    );
    const gone = new Set(evictions(entries, await budget()));
    await Promise.all([...gone].map((url) => cache.delete(url)));
    // Only those still kept: the others were dropped, or another user's.
    writeUsed(Object.fromEntries(entries.filter((e) => !gone.has(e.url) && e.usedAt).map((e) => [e.url, e.usedAt])));
  })().finally(() => (trimming = null));
  return trimming;
}

/** When each original was last opened, by absolute URL (as `cache.keys()` gives them). */
function readUsed(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(USED_KEY) ?? '{}');
  } catch {
    return {};
  }
}

function writeUsed(used: Record<string, number>) {
  try {
    localStorage.setItem(USED_KEY, JSON.stringify(used));
  } catch {
    // Not remembered: the oldest stored go first instead.
  }
}

function touch(url: string) {
  const used = readUsed();
  used[new URL(url, location.href).href] = Date.now();
  writeUsed(used);
}
