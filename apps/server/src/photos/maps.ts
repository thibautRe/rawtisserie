/**
 * Photo maps (roadmap 4.23: depth, sky) in the object store: one file per photo and kind
 * (`depth/<storage key>.rtdepth`, `sky/<storage key>.rtsky`, as `Developer.encodeMap`
 * encodes them, a few hundred KB at most), and `photos.depth_version`/`sky_version` say
 * which model made it (NULL: none stored). Estimated on demand, the first time something
 * needs it: the developer when a mask gets a part of its kind, or a render of a recipe
 * with one. A developer with WebGPU estimates it in the browser: it claims the photo
 * (`claimMap`), and until its map arrives (`receiveMap`) or the claim runs out, whatever
 * else needs the map waits for it rather than estimate it too. Otherwise the zoom worker
 * prepares the photo and encodes the map, and the model runs here (`maps/model.ts`). The
 * first map stored is the photo's. Derived data, like focus maps: outside the storage
 * quota.
 */
import { inflateRawSync } from 'node:zlib';
import type { FastifyReply } from 'fastify';
import {
  type EditParams,
  MAP_KINDS,
  MAP_VERSIONS,
  type MapKind,
  mapsUsed,
  normalizeEditParams,
} from '@rawtisserie/pipeline';
import { db, sql } from '../db.ts';
import { mapAvailable, runMapNet } from '../maps/model.ts';
import { storage } from '../storage/index.ts';
import type { MapSource, RenderSource } from '../render/source.ts';
import { ZoomError, type ZoomRenderer } from '../render/zoom.ts';
import { clientGone, zoomFailed } from './library.ts';

const EXTENSIONS: Record<MapKind, string> = { depth: 'rtdepth', sky: 'rtsky' };
const COLUMNS = { depth: 'depth_version', sky: 'sky_version' } as const satisfies Record<MapKind, string>;

export const mapKey = (kind: MapKind, storageKey: string) => `${kind}/${storageKey}.${EXTENSIONS[kind]}`;

/** Whether a photo's stored map (by its version column) is the current model's. */
export const hasCurrentMap = (kind: MapKind, version: number | null) => version === MAP_VERSIONS[kind];

/** Which kinds of map a photo has stored, from its version columns. */
export const mapsStoredOf = (row: { depth_version: number | null; sky_version: number | null }) =>
  Object.fromEntries(MAP_KINDS.map((k) => [k, hasCurrentMap(k, row[COLUMNS[k]])])) as Record<MapKind, boolean>;

/**
 * Store a photo's map, then mark it stored. A photo deleted meanwhile has nothing left
 * to refer to the file, so it's deleted again (its deletion may have run first).
 */
async function storeMap(kind: MapKind, photoId: string, storageKey: string, map: Uint8Array): Promise<void> {
  await storage.put(mapKey(kind, storageKey), Buffer.from(map));
  const version = MAP_VERSIONS[kind];
  const updated = await db.query(
    kind === 'depth'
      ? sql`UPDATE photos SET depth_version = ${version} WHERE id = ${photoId} RETURNING id`
      : sql`UPDATE photos SET sky_version = ${version} WHERE id = ${photoId} RETURNING id`,
  );
  if (!updated.length) await storage.delete(mapKey(kind, storageKey));
}

/** A photo's map of a kind, as the maps below are keyed. */
const slot = (kind: MapKind, photoId: string) => `${kind}:${photoId}`;

/** Estimations running, by slot: asked twice, a photo's map is estimated once. */
const running = new Map<string, Promise<Uint8Array | null>>();

/** How long a browser's claim holds: past it, the server estimates the map itself. */
export const CLAIM_MS = 90_000;

interface Claim {
  /** The browser's map once it arrives, or null once the claim runs out. */
  arrived: Promise<Uint8Array | null>;
  settle: (map: Uint8Array | null) => void;
  timer: NodeJS.Timeout;
}

/** Maps a browser is estimating, by slot (one process: renders and routes share it). */
const claims = new Map<string, Claim>();

/**
 * A browser is estimating this photo's map of `kind` (roadmap 4.23's runner): until it
 * sends it, or for `CLAIM_MS`, renders and requests that need the map wait for it.
 * Claimed again, the claim starts over.
 */
export function claimMap(kind: MapKind, photoId: string): void {
  const key = slot(kind, photoId);
  const claim = claims.get(key);
  if (claim) {
    claim.timer.refresh();
    return;
  }
  let settle!: (map: Uint8Array | null) => void;
  const arrived = new Promise<Uint8Array | null>((resolve) => (settle = resolve));
  const timer = setTimeout(() => endClaim(key, null), CLAIM_MS);
  timer.unref();
  claims.set(key, { arrived, settle, timer });
}

/** The browser couldn't estimate the photo's map after all: the server does, now. */
export const releaseMap = (kind: MapKind, photoId: string) => endClaim(slot(kind, photoId), null);

function endClaim(key: string, map: Uint8Array | null) {
  const claim = claims.get(key);
  if (!claim) return;
  clearTimeout(claim.timer);
  claims.delete(key);
  claim.settle(map);
}

/** The largest map a browser may send: the nets' grids are 770 px on their short side at most. */
const MAX_SIDE = 4096;
const MAGIC: Record<MapKind, string> = { depth: 'RTDEPTH1', sky: 'RTSKYMP1' };
const LEVELS = 1024;

/**
 * Whether `bytes` is a map of `kind` that `PhotoMap::from_bytes` reads (the same checks,
 * so a map from a browser can't fail a render), at most `MAX_SIDE` on a side.
 */
export function isPhotoMap(kind: MapKind, bytes: Uint8Array): boolean {
  const magic = MAGIC[kind];
  const header = magic.length + 8;
  if (bytes.length < header || Buffer.from(bytes.subarray(0, magic.length)).toString('latin1') !== magic) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(magic.length, true);
  const height = view.getUint32(magic.length + 4, true);
  if (!width || !height || width > MAX_SIDE || height > MAX_SIDE) return false;
  const n = width * height;
  let raw: Buffer;
  try {
    raw = inflateRawSync(bytes.subarray(header), { maxOutputLength: 2 * n + 1 });
  } catch {
    return false;
  }
  if (raw.length !== 2 * n) return false;
  const values = new Uint16Array(n);
  for (let k = 0; k < n; k++) {
    const prev = k % width > 0 ? values[k - 1]! : k >= width ? values[k - width]! : 0;
    const v = (prev + (raw[k]! | (raw[n + k]! << 8))) & 0xffff;
    if (v >= LEVELS) return false;
    values[k] = v;
  }
  return true;
}

export const isDepthMap = (bytes: Uint8Array) => isPhotoMap('depth', bytes);

type Source = Pick<RenderSource, 'photoId' | 'storageKey' | 'mapsStored'>;

/** The photo's map of `kind` as stored now (the claim may have run out meanwhile), or null. */
async function currentStored(kind: MapKind, source: Pick<RenderSource, 'photoId' | 'storageKey'>) {
  const [row] = (await db.query(sql`SELECT depth_version, sky_version FROM photos WHERE id = ${source.photoId}`)) as {
    depth_version: number | null;
    sky_version: number | null;
  }[];
  return row && mapsStoredOf(row)[kind] ? storage.read(mapKey(kind, source.storageKey)) : null;
}

/**
 * A map of `kind` a browser estimated for this photo (checked: `isPhotoMap`): stored
 * unless the photo has one already, or the server is estimating one, which it then
 * answers instead, so every renderer reads the same map. Null when `bytes` isn't one.
 */
export async function receiveMap(
  kind: MapKind,
  source: Pick<RenderSource, 'photoId' | 'storageKey'>,
  bytes: Uint8Array,
): Promise<Uint8Array | null> {
  if (!isPhotoMap(kind, bytes)) return null;
  const key = slot(kind, source.photoId);
  const kept = (await currentStored(kind, source)) ?? (await running.get(key));
  if (kept) {
    endClaim(key, kept);
    return kept;
  }
  await storeMap(kind, source.photoId, source.storageKey, bytes);
  endClaim(key, bytes);
  return bytes;
}

/**
 * The photo's stored map of `kind`, or null: whether a browser should estimate it (and
 * claim it: `claimMap`) before anything else needs it.
 */
export async function storedMap(kind: MapKind, source: Pick<RenderSource, 'storageKey' | 'mapsStored'>) {
  return source.mapsStored[kind] ? storage.read(mapKey(kind, source.storageKey)) : null;
}

/**
 * A photo's map of `kind`: the stored one, or else estimated now (then stored). Null
 * without the model, or when the photo can't be read.
 */
export async function photoMap(
  zoom: ZoomRenderer,
  kind: MapKind,
  source: Source & Pick<RenderSource, 'sourceKey'>,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  if (source.mapsStored[kind]) {
    const stored = await storage.read(mapKey(kind, source.storageKey));
    if (stored) return stored;
  }
  if (!mapAvailable(kind)) return null;
  const key = slot(kind, source.photoId);
  // A browser estimating it sends it soon (or its claim runs out: then here).
  const claim = claims.get(key);
  if (claim) {
    const map = await (signal ? abortable(claim.arrived, signal) : claim.arrived);
    if (map) return map;
  }
  let estimate = running.get(key);
  if (!estimate) {
    estimate = (async () => {
      // Not cancelled with the request that started it: another may be waiting.
      const input = await zoom.mapInput(kind, source.sourceKey);
      const values = await runMapNet(kind, input);
      const map = await zoom.encodeMap(kind, source.sourceKey, values, input.width, input.height);
      await storeMap(kind, source.photoId, source.storageKey, map);
      return map;
    })().finally(() => running.delete(key));
    running.set(key, estimate);
  }
  return signal ? abortable(estimate, signal) : estimate;
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  const cancelled = () => new ZoomError('Cancelled', 'cancelled');
  if (signal.aborted) return Promise.reject(cancelled());
  return new Promise((resolve, reject) => {
    const abort = () => reject(cancelled());
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/** The kinds of map a recipe reads (`mapsUsed`). */
export const recipeMaps = (params: EditParams | null): MapKind[] =>
  params ? mapsUsed(normalizeEditParams(params)) : [];

/** Where the photo's stored maps of `kinds` are. */
export const mapSources = (storageKey: string, kinds: MapKind[]): MapSource[] =>
  kinds.map((kind) => ({ kind, key: mapKey(kind, storageKey) }));

/**
 * Point `source` at its photo's maps of the kinds its recipe reads (`recipeMaps`), and
 * of `also` (a view of one), estimating each first if there's none: renders then take
 * them (`RenderSource.maps`). Without one (no model), its parts select everything.
 */
export async function withMaps<S extends RenderSource>(zoom: ZoomRenderer, source: S, also?: MapKind): Promise<S> {
  const kinds = new Set(recipeMaps(source.params));
  if (also) kinds.add(also);
  const missing = [...kinds].filter((k) => !source.maps.some((m) => m.kind === k));
  if (!missing.length) return source;
  const found = await Promise.all(missing.map(async (k) => ((await photoMap(zoom, k, source)) ? k : null)));
  const got = found.filter((k): k is MapKind => k !== null);
  if (!got.length) return source;
  const mapsStored = { ...source.mapsStored };
  for (const k of got) mapsStored[k] = true;
  return { ...source, mapsStored, maps: [...source.maps, ...mapSources(source.storageKey, got)] };
}

/**
 * Answer a version's photo's map of `kind` (estimated now if need be: seconds), or 204
 * when there's none (no model on this server): the developer's parts of that kind then
 * select everything. The same for every version of the photo, until the model changes
 * (the address names it: `?model=`).
 */
export async function sendMap(reply: FastifyReply, zoom: ZoomRenderer, kind: MapKind, source: RenderSource) {
  const map = await photoMap(zoom, kind, source, clientGone(reply)).catch((err: unknown) => {
    throw zoomFailed(err);
  });
  if (!map) return reply.code(204).header('cache-control', 'no-store').send();
  return sendMapBytes(reply, map);
}

/** Answer a stored map: the same until the model changes (the address names it). */
export function sendMapBytes(reply: FastifyReply, map: Uint8Array) {
  return reply
    .header('content-type', 'application/octet-stream')
    .header('content-length', map.length)
    .header('cache-control', 'private, max-age=31536000, immutable')
    .send(Buffer.from(map));
}

/** Delete a photo's maps, of every kind. */
export async function deleteMaps(storageKey: string): Promise<void> {
  await Promise.all(MAP_KINDS.map((k) => storage.delete(mapKey(k, storageKey))));
}
