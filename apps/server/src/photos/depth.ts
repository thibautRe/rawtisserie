/**
 * Depth maps (roadmap 4.23) in the object store: one file per photo
 * (`depth/<storage key>.rtdepth`, as `Developer.depthMap` encodes it, a few hundred KB),
 * and `photos.depth_version` says which model made it (NULL: none stored). Estimated on
 * demand, the first time something needs the photo's depth: the developer when a mask
 * gets a depth range (`GET /api/versions/:id/depth`), or a render of a recipe with one.
 * The zoom worker prepares the photo and encodes the map; the model runs here
 * (`depth/model.ts`). Derived data, like focus maps: outside the storage quota.
 */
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
  return reply
    .header('content-type', 'application/octet-stream')
    .header('content-length', map.length)
    .header('cache-control', 'private, max-age=31536000, immutable')
    .send(Buffer.from(map));
}

export async function deleteDepth(storageKey: string): Promise<void> {
  await storage.delete(depthKey(storageKey));
}
