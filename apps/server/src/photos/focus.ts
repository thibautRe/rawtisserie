/**
 * Focus maps (roadmap 8.9) in the object store: one JSON file per photo
 * (`focus/<storage key>.json`, a `FocusMap` as the pipeline writes it), and
 * `photos.focus_version` says which measure it's from (NULL: none stored). They're
 * hundreds of KB each, so they stay out of the database. Derived data, like renders:
 * they don't count against the storage quota.
 */
import type { FastifyBaseLogger } from 'fastify';
import { FOCUS_VERSION, type FocusMap, isCurrentFocus } from '@rawtisserie/pipeline';
import { db, sql } from '../db.ts';
import { storage } from '../storage/index.ts';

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

export async function deleteFocus(storageKey: string): Promise<void> {
  await storage.delete(focusKey(storageKey));
}

/**
 * Moves the maps that migration 00031 left in `photos.focus_legacy` to the object
 * store, a few at a time, then gives the space they took back to the disk
 * (`VACUUM FULL`: it locks `photos` while it copies what's left, seconds once the
 * maps are gone). Run in the background on start; nothing to do once moved.
 */
export async function moveFocusMaps(log: FastifyBaseLogger): Promise<void> {
  const [column] = await db.query(sql`
    SELECT 1 FROM information_schema.columns WHERE table_name = 'photos' AND column_name = 'focus_legacy'`);
  if (!column) return;
  let moved = 0;
  for (;;) {
    const rows = (await db.query(sql`
      SELECT id, storage_key, focus_legacy FROM photos WHERE focus_legacy IS NOT NULL LIMIT 20`)) as {
      id: string;
      storage_key: string;
      focus_legacy: unknown;
    }[];
    if (!rows.length) break;
    for (const row of rows) {
      // Maps of an older measure would be measured again anyway: dropped.
      const map = isCurrentFocus(row.focus_legacy) ? row.focus_legacy : null;
      if (map) await storage.put(focusKey(row.storage_key), Buffer.from(JSON.stringify(map)));
      await db.query(sql`
        UPDATE photos SET focus_legacy = NULL, focus_version = COALESCE(focus_version, ${map?.version ?? null})
        WHERE id = ${row.id}`);
    }
    moved += rows.length;
    if (moved % 1000 < rows.length) log.info({ moved }, 'moving focus maps to the object store');
  }
  if (!moved) return;
  log.info({ moved }, 'focus maps moved; reclaiming their space');
  const started = Date.now();
  await db.query(sql`VACUUM FULL photos`);
  log.info({ ms: Date.now() - started }, 'focus maps space reclaimed');
}
