/**
 * Depth maps (roadmap 4.23) in the object store: one file per photo
 * (`depth/<storage key>.rtdepth`, as `Developer.depthMap` encodes it, a few hundred KB),
 * and `photos.depth_version` says which model made it (NULL: none stored). Estimated on
 * demand, the first time something needs the photo's depth: the developer when a mask
 * gets a depth range, or a render of a recipe with one. A developer with WebGPU estimates
 * it in the browser: it claims the photo (`claimDepth`), and until its map arrives
 * (`receiveDepth`) or the claim runs out, whatever else needs the map waits for it rather
 * than estimate it too. Otherwise the zoom worker prepares the photo and encodes the
 * map, and the model runs here (`depth/model.ts`). The first map stored is the photo's.
 * Derived data, like focus maps: outside the storage quota.
 */
import { inflateRawSync } from 'node:zlib';
import type { FastifyReply } from 'fastify';
import { DEPTH_VERSION, type EditParams, normalizeEditParams, usesDepth } from '@rawtisserie/pipeline';
import { db, sql } from '../db.ts';
import { depthAvailable, nearness } from '../depth/model.ts';
import { storage } from '../storage/index.ts';
import type { RenderSource } from '../render/source.ts';
import { ZoomError, type ZoomRenderer } from '../render/zoom.ts';
import { clientGone, zoomFailed } from './library.ts';

export const depthKey = (storageKey: string) => `depth/${storageKey}.rtdepth`;

/** Whether a photo's stored map (by its `depth_version`) is the current model's. */
export const hasCurrentDepth = (version: number | null) => version === DEPTH_VERSION;

/**
 * Store a photo's map, then mark it stored. A photo deleted meanwhile has nothing left
 * to refer to the file, so it's deleted again (its deletion may have run first).
 */
async function storeDepth(photoId: string, storageKey: string, map: Uint8Array): Promise<void> {
  await storage.put(depthKey(storageKey), Buffer.from(map));
  const updated = await db.query(
    sql`UPDATE photos SET depth_version = ${DEPTH_VERSION} WHERE id = ${photoId} RETURNING id`,
  );
  if (!updated.length) await deleteDepth(storageKey);
}

/** Estimations running, by photo: asked twice, a photo is estimated once. */
const running = new Map<string, Promise<Uint8Array | null>>();

/** How long a browser's claim holds: past it, the server estimates the map itself. */
export const CLAIM_MS = 90_000;

interface Claim {
  /** The browser's map once it arrives, or null once the claim runs out. */
  arrived: Promise<Uint8Array | null>;
  settle: (map: Uint8Array | null) => void;
  timer: NodeJS.Timeout;
}

/** Photos whose map a browser is estimating (one process: renders and routes share it). */
const claims = new Map<string, Claim>();

/**
 * A browser is estimating this photo's map (roadmap 4.23's runner): until it sends it, or
 * for `CLAIM_MS`, renders and requests that need the map wait for it. Claimed again, the
 * claim starts over.
 */
export function claimDepth(photoId: string): void {
  const claim = claims.get(photoId);
  if (claim) {
    claim.timer.refresh();
    return;
  }
  let settle!: (map: Uint8Array | null) => void;
  const arrived = new Promise<Uint8Array | null>((resolve) => (settle = resolve));
  const timer = setTimeout(() => endClaim(photoId, null), CLAIM_MS);
  timer.unref();
  claims.set(photoId, { arrived, settle, timer });
}

/** The browser couldn't estimate the photo's map after all: the server does, now. */
export const releaseDepth = (photoId: string) => endClaim(photoId, null);

function endClaim(photoId: string, map: Uint8Array | null) {
  const claim = claims.get(photoId);
  if (!claim) return;
  clearTimeout(claim.timer);
  claims.delete(photoId);
  claim.settle(map);
}

/** The largest map a browser may send: the net's grid is 770 px on its short side. */
const MAX_SIDE = 4096;
const MAGIC = 'RTDEPTH1';
const LEVELS = 1024;

/**
 * Whether `bytes` is a depth map that `DepthMap::from_bytes` reads (the same checks, so a
 * map from a browser can't fail a render), at most `MAX_SIDE` on a side.
 */
export function isDepthMap(bytes: Uint8Array): boolean {
  const header = MAGIC.length + 8;
  if (bytes.length < header || Buffer.from(bytes.subarray(0, MAGIC.length)).toString('latin1') !== MAGIC) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(MAGIC.length, true);
  const height = view.getUint32(MAGIC.length + 4, true);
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

/**
 * A map a browser estimated for this photo (checked: `isDepthMap`): stored unless the
 * photo has one already, or the server is estimating one, which it then answers instead,
 * so every renderer reads the same map. Null when `bytes` isn't a depth map.
 */
export async function receiveDepth(
  source: Pick<RenderSource, 'photoId' | 'storageKey'>,
  bytes: Uint8Array,
): Promise<Uint8Array | null> {
  if (!isDepthMap(bytes)) return null;
  // As stored now: the claim may have run out, and the server estimated it meanwhile.
  const [row] = (await db.query(sql`SELECT depth_version FROM photos WHERE id = ${source.photoId}`)) as {
    depth_version: number | null;
  }[];
  const stored = hasCurrentDepth(row?.depth_version ?? null) ? await storage.read(depthKey(source.storageKey)) : null;
  const kept = stored ?? (await running.get(source.photoId));
  if (kept) {
    endClaim(source.photoId, kept);
    return kept;
  }
  await storeDepth(source.photoId, source.storageKey, bytes);
  endClaim(source.photoId, bytes);
  return bytes;
}

/**
 * The photo's stored map, or null: whether a browser should estimate it (and claim it:
 * `claimDepth`) before anything else needs it.
 */
export async function storedDepth(source: Pick<RenderSource, 'storageKey' | 'depthStored'>) {
  return source.depthStored ? storage.read(depthKey(source.storageKey)) : null;
}

/**
 * A photo's map: the stored one, or else estimated now (then stored). Null without the
 * model, or when the photo can't be read.
 */
export async function photoDepth(
  zoom: ZoomRenderer,
  source: Pick<RenderSource, 'photoId' | 'storageKey' | 'sourceKey' | 'depthStored'>,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  if (source.depthStored) {
    const stored = await storage.read(depthKey(source.storageKey));
    if (stored) return stored;
  }
  if (!depthAvailable()) return null;
  // A browser estimating it sends it soon (or its claim runs out: then here).
  const claim = claims.get(source.photoId);
  if (claim) {
    const map = await (signal ? abortable(claim.arrived, signal) : claim.arrived);
    if (map) return map;
  }
  let estimate = running.get(source.photoId);
  if (!estimate) {
    estimate = (async () => {
      // Not cancelled with the request that started it: another may be waiting.
      const input = await zoom.depthInput(source.sourceKey);
      const near = await nearness(input);
      const map = await zoom.depthMap(source.sourceKey, near, input.width, input.height);
      await storeDepth(source.photoId, source.storageKey, map);
      return map;
    })().finally(() => running.delete(source.photoId));
    running.set(source.photoId, estimate);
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

/**
 * Point `source` at its photo's map when its recipe reads one (`usesDepth`), or `always`
 * (a view of the depth), estimating it first if there's none: renders then take it
 * (`RenderSource.depth`). Without one (no model), depth ranges select everything.
 */
export async function withDepth<S extends RenderSource>(zoom: ZoomRenderer, source: S, always = false): Promise<S> {
  if (source.depth || !(always || recipeUsesDepth(source.params))) return source;
  const map = await photoDepth(zoom, source);
  return map ? { ...source, depthStored: true, depth: { key: depthKey(source.storageKey) } } : source;
}

export const recipeUsesDepth = (params: EditParams | null) => !!params && usesDepth(normalizeEditParams(params));

/**
 * Answer a version's photo's depth map (estimated now if need be: seconds), or 204 when
 * there's none (no model on this server): the developer's depth ranges then select
 * everything. The same for every version of the photo, until the model changes (the
 * address names it: `?model=`).
 */
export async function sendDepth(reply: FastifyReply, zoom: ZoomRenderer, source: RenderSource) {
  const map = await photoDepth(zoom, source, clientGone(reply)).catch((err: unknown) => {
    throw zoomFailed(err);
  });
  if (!map) return reply.code(204).header('cache-control', 'no-store').send();
  return sendDepthBytes(reply, map);
}

/** Answer a stored map: the same until the model changes (the address names it). */
export function sendDepthBytes(reply: FastifyReply, map: Uint8Array) {
  return reply
    .header('content-type', 'application/octet-stream')
    .header('content-length', map.length)
    .header('cache-control', 'private, max-age=31536000, immutable')
    .send(Buffer.from(map));
}

export async function deleteDepth(storageKey: string): Promise<void> {
  await storage.delete(depthKey(storageKey));
}
