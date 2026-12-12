/**
 * Fast copies (roadmap 10.4, "Fast mode" in the app): a RAW file's mosaic binned and
 * coded in a few MB (`fast.rs` in the pipeline), which the developer opens on phones and
 * slow connections until the original is there. Made on demand by the zoom worker, from
 * the RAW it decodes (or already has, for a photo looked at in the loupe), then kept in
 * the object store (`fast/<storage key>.<format>`) until the photo is deleted. A file
 * that has none (X-Trans, a small file) keeps an empty one, so it's asked only once.
 * Derived data, like renders and focus maps: outside the storage quota.
 */
import type { FastifyReply } from 'fastify';
import path from 'node:path';
import { db, sql } from '../db.ts';
import { notFound } from '../errors.ts';
import type Photos from '../__generated__/photos.ts';
import type { ZoomRenderer } from '../render/zoom.ts';
import { storage } from '../storage/index.ts';
import { IMAGE_EXTENSIONS, originalKey } from './storage.ts';

/**
 * The copies' format: in their keys and URLs, so copies of another format are made
 * again rather than read. Bump it with `fast.rs`'s `MAGIC`.
 */
export const FAST_FORMAT = 1;

export const fastKey = (storageKey: string) => `fast/${storageKey}.${FAST_FORMAT}`;

/**
 * Where the photo's fast copy is (`base`: its routes, its own or a share's), or null
 * for an image, which has none and is small anyway.
 */
export function fastUrl(photoId: string, filename: string, base = '/api'): string | null {
  if (IMAGE_EXTENSIONS.has(path.extname(filename).toLowerCase())) return null;
  return `${base}/photos/${photoId}/fast?format=${FAST_FORMAT}`;
}

/** Copies being made, by key: a second request waits for the first. */
const making = new Map<string, Promise<Buffer | null>>();

/** The photo's fast copy, made now if it hasn't been; null when it has none. */
export async function fastCopy(photo: Pick<Photos, 'storage_key'>, zoom: ZoomRenderer): Promise<Buffer | null> {
  const key = fastKey(photo.storage_key);
  const stored = await storage.read(key);
  if (stored) return stored.length ? stored : null;
  let made = making.get(key);
  if (!made) {
    made = (async () => {
      const copy = await zoom.fast(originalKey(photo.storage_key));
      const bytes = copy ? Buffer.from(copy.buffer, copy.byteOffset, copy.byteLength) : Buffer.alloc(0);
      await storage.put(key, bytes);
      // Deleted meanwhile: nothing refers to the file any more (its deletion may have run first).
      const [kept] = await db.query(sql`SELECT 1 FROM photos WHERE storage_key = ${photo.storage_key} LIMIT 1`);
      if (!kept) await deleteFast(photo.storage_key);
      return copy ? bytes : null;
    })().finally(() => making.delete(key));
    making.set(key, made);
  }
  return made;
}

export async function deleteFast(storageKey: string): Promise<void> {
  await storage.delete(fastKey(storageKey));
}

/** Answer the photo's fast copy, or 404 when it has none (the app then opens the original). */
export async function sendFast(reply: FastifyReply, photo: Photos | null, zoom: ZoomRenderer) {
  if (!photo) throw notFound('Photo not found');
  const copy = await fastCopy(photo, zoom);
  if (!copy) throw notFound('This photo has no fast copy');
  return reply
    .header('content-type', 'application/octet-stream')
    .header('content-length', copy.length)
    .header('cache-control', 'private, max-age=31536000, immutable')
    .send(copy);
}
