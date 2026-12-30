/** What renders a version: its original, its current recipe and the LUTs and other photos it may use. */
import { type EditParams, type MapKind, exposurePhotos, lutIds, normalizeEditParams } from '@rawtisserie/pipeline';
import type { Queryable } from '@databases/pg';
import { db, sql } from '../db.ts';
import { usableLuts, userLutNames } from '../luts/storage.ts';
import { mapSources, mapsStoredOf, recipeMaps } from '../photos/maps.ts';
import { hasCurrentFocus } from '../photos/focus.ts';
import { originalKey } from '../photos/storage.ts';
import { keptSource } from '../photos/keptDenoise.ts';
import type { KeptSource } from './kept.ts';

export interface RenderSource {
  photoId: string;
  ownerId: string;
  /** The photo's `storage_key` (`sourceKey` is the original's key in the object store). */
  storageKey: string;
  sourceKey: string;
  /** The applied history entry's recipe; null for the original. */
  params: EditParams | null;
  /** The version has no history yet: render the recipe a new image starts with. */
  autoDefaults: boolean;
  /** With `autoDefaults`: edits from another application to import on top of it (`startingHistory`). */
  importedEdits: string | null;
  /** With `importedEdits`: the owner's LUTs by name, for those the edits refer to (`ImportContext.luts`). */
  userLuts: { id: string; name: string }[];
  /** The photo's metadata hasn't been read yet. */
  needsMetadata: boolean;
  /** Where the photo is in focus (roadmap 8.9) is stored, by the current measure (`readFocus`). */
  focusStored: boolean;
  /** Bumped on every history change. */
  revision: number;
  /** The LUTs the recipe uses that its owner may use. */
  luts: string[];
  /** The other photos the recipe blends in (multiple exposure) that its owner has. */
  exposures: ExposureSource[];
  /** The photo's kept raw denoise (roadmap 3.12), when it's the recipe's. */
  kept: KeptSource | null;
  /** Which of the photo's maps (roadmap 4.23: depth, sky) are stored, by the current models. */
  mapsStored: Record<MapKind, boolean>;
  /** Where those the recipe reads are (`withMaps` estimates them if need be). */
  maps: MapSource[];
}

/** A photo's map in the object store. */
export interface MapSource {
  kind: MapKind;
  key: string;
}

/** A photo a recipe blends in: the SHA-256 it's referred to by, and its original's key. */
export interface ExposureSource {
  sha256: string;
  key: string;
}

/** The originals of the photos `recipe` blends in (`exposurePhotos`) that `ownerId` has. */
export async function exposureSources(tx: Queryable, ownerId: string, recipe: EditParams): Promise<ExposureSource[]> {
  const hashes = exposurePhotos(recipe);
  if (!hashes.length) return [];
  const rows = (await tx.query(sql`
    SELECT sha256, storage_key FROM photos WHERE owner_id = ${ownerId} AND sha256 = ANY(${hashes})`)) as {
    sha256: string;
    storage_key: string;
  }[];
  return rows.map((r) => ({ sha256: r.sha256, key: originalKey(r.storage_key) }));
}

export async function renderSource(versionId: string): Promise<RenderSource | null> {
  const [row] = (await db.query(sql`
    SELECT v.photo_id, v.revision, v.imported_edits, p.owner_id, p.storage_key, p.exif IS NULL AS needs_metadata, p.focus_version, p.depth_version, p.sky_version, h.recipe,
      NOT EXISTS (SELECT 1 FROM history_entries e WHERE e.version_id = v.id) AS no_history
    FROM versions v
    JOIN photos p ON p.id = v.photo_id
    LEFT JOIN history_entries h ON h.version_id = v.id AND h.seq = v.history_end
    WHERE v.id = ${versionId}`)) as {
    photo_id: string;
    revision: number;
    imported_edits: string | null;
    owner_id: string;
    storage_key: string;
    needs_metadata: boolean;
    focus_version: number | null;
    depth_version: number | null;
    sky_version: number | null;
    recipe: EditParams | null;
    no_history: boolean;
  }[];
  if (!row) return null;
  const recipe = row.recipe && normalizeEditParams(row.recipe);
  const mapsStored = mapsStoredOf(row);
  return {
    photoId: row.photo_id,
    ownerId: row.owner_id,
    storageKey: row.storage_key,
    sourceKey: originalKey(row.storage_key),
    params: row.recipe,
    autoDefaults: row.no_history,
    importedEdits: row.no_history ? row.imported_edits : null,
    userLuts: row.no_history && row.imported_edits ? await userLutNames(db, row.owner_id) : [],
    needsMetadata: row.needs_metadata,
    focusStored: hasCurrentFocus(row.focus_version),
    revision: row.revision,
    luts: recipe ? await usableLuts(db, row.owner_id, lutIds(recipe)) : [],
    exposures: recipe ? await exposureSources(db, row.owner_id, recipe) : [],
    kept: await keptSource(row.photo_id, recipe),
    mapsStored,
    maps: mapSources(
      row.storage_key,
      recipeMaps(recipe).filter((k) => mapsStored[k]),
    ),
  };
}
