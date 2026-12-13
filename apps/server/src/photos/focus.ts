/**
 * Focus maps (roadmap 8.9) in the object store: one JSON file per photo
 * (`focus/<storage key>.json`, a `FocusMap` as the pipeline writes it), and
 * `photos.focus_version` says which measure it's from (NULL: none stored). They're
 * hundreds of KB each, so they stay out of the database. Derived data, like renders:
 * they don't count against the storage quota.
 */
import { FOCUS_VERSION, type FocusMap, isCurrentFocus } from '@rawtisserie/pipeline';
import { db, sql } from '../db.ts';
import { storage } from '../storage/index.ts';
import type { RenderSource } from '../render/source.ts';
import type { ZoomRenderer } from '../render/zoom.ts';

export const focusKey = (storageKey: string) => `focus/${storageKey}.json`;

/** Whether a photo's stored map (by its `focus_version`) is the current measure's. */
export const hasCurrentFocus = (version: number | null) => version === FOCUS_VERSION;

/** A photo's stored map, if it's the current measure's. */
export async function readFocus(storageKey: string): Promise<FocusMap | null> {
  const bytes = await storage.read(focusKey(storageKey));
  if (!bytes) return null;
  const map = JSON.parse(bytes.toString('utf8')) as unknown;
  return isCurrentFocus(map) ? map : null;
}

/**
 * Store a photo's map, then mark it stored. A photo deleted meanwhile has nothing
 * left to refer to the file, so it's deleted again (its deletion may have run first).
 */
export async function storeFocus(photoId: string, storageKey: string, map: FocusMap): Promise<void> {
  await storage.put(focusKey(storageKey), Buffer.from(JSON.stringify(map)));
  const updated = await db.query(
    sql`UPDATE photos SET focus_version = ${map.version} WHERE id = ${photoId} RETURNING id`,
  );
  if (!updated.length) await deleteFocus(storageKey);
}

/**
 * A photo's map: the stored one, or else measured now by the zoom worker (then stored,
 * as the loupe's levels do). Null if the photo has none.
 */
export async function photoFocus(
  zoom: ZoomRenderer,
  source: RenderSource,
  signal?: AbortSignal,
): Promise<FocusMap | null> {
  const stored = source.focusStored ? await readFocus(source.storageKey) : null;
  if (stored) return stored;
  const { focus, measured } = await zoom.levels(source, signal);
  if (measured) await storeFocus(source.photoId, source.storageKey, measured);
  return focus?.map ?? null;
}

export async function deleteFocus(storageKey: string): Promise<void> {
  await storage.delete(focusKey(storageKey));
}
