/**
 * A version as it travels (`SentVersion`), read from the database: what a sending posts
 * (`send.ts`) and what a pull reads (`pull.ts`), one code path for both directions
 * (roadmap 8.24 phase 3), with the fingerprint that tells whether it changed and the
 * patch both sides then agree on (`merge.ts`).
 */
import { createHash } from 'node:crypto';
import type { EditParams } from '@rawtisserie/pipeline';
import { db, sql } from '../db.ts';
import { collectionPath } from '../photos/collections.ts';
import type Photos from '../__generated__/photos.ts';
import type Versions from '../__generated__/versions.ts';
import { shareable } from './merge.ts';
import type { SentVersion } from './protocol.ts';

export interface FeedVersion {
  meta: SentVersion;
  /** The original's key in the object store. */
  storageKey: string;
  revision: number;
  trashed: boolean;
  /** The newest recipe version its history uses. */
  newestRecipe: number;
}

/**
 * The user's version `versionId` as it would be sent (`importId` empty: the sending sets
 * it), or null when it isn't theirs, or is in the trash and `trashed` isn't asked for.
 */
export async function feedVersion(
  ownerId: string,
  versionId: string,
  origin: { instance: string; label: string },
  { trashed = false }: { trashed?: boolean } = {},
): Promise<FeedVersion | null> {
  const [row] = (await db.query(sql`
    SELECT v.*, p.sha256, p.original_filename, p.storage_key, p.exif,
      p.camera_make, p.camera_model, p.lens, p.iso, p.exposure_time, p.f_number, p.focal_length,
      p.exposure_bias, p.captured_at, p.gps_latitude, p.gps_longitude, p.artist, p.copyright, p.file_modified_at,
      p.collection_id
    FROM versions v JOIN photos p ON p.id = v.photo_id
    WHERE v.id = ${versionId} AND p.owner_id = ${ownerId}
      ${trashed ? sql`` : sql`AND v.trashed_at IS NULL`}`)) as (Versions & Photos)[];
  if (!row) return null;
  const entries = (await db.query(sql`
    SELECT label, recipe, created_at FROM history_entries WHERE version_id = ${versionId} ORDER BY seq`)) as {
    label: string;
    recipe: EditParams;
    created_at: Date;
  }[];
  const meta: SentVersion = {
    origin: { ...origin, id: versionId },
    // A copy: sent back home, it updates what it's a copy of (roadmap 8.24).
    home: row.origin_instance && row.origin_version ? { instance: row.origin_instance, id: row.origin_version } : null,
    importId: '00000000-0000-0000-0000-000000000000',
    sha256: row.sha256,
    filename: row.original_filename,
    fileModifiedAt: row.file_modified_at?.getTime() ?? null,
    collection: row.collection_id ? await collectionPath(db, ownerId, row.collection_id) : null,
    importedEdits: row.imported_edits,
    patch: {
      versionName: row.name,
      title: row.title,
      description: row.description,
      rating: row.rating,
      flag: row.flag,
      colorLabel: row.color_label,
      tags: row.tags.filter((t): t is string => !!t),
      cameraMake: row.camera_make,
      cameraModel: row.camera_model,
      lens: row.lens,
      iso: row.iso,
      exposureTime: row.exposure_time,
      fNumber: row.f_number,
      focalLength: row.focal_length,
      exposureBias: row.exposure_bias,
      capturedAt: row.captured_at,
      gpsLatitude: row.gps_latitude,
      gpsLongitude: row.gps_longitude,
      artist: row.artist,
      copyright: row.copyright,
    },
    exif: (row.exif as Record<string, unknown> | null) ?? null,
    history: {
      end: row.history_end,
      entries: entries.map((e) => ({ label: e.label, recipe: e.recipe, createdAt: e.created_at })),
    },
  };
  return {
    meta,
    storageKey: row.storage_key,
    revision: row.revision,
    trashed: row.trashed_at !== null,
    newestRecipe: Math.max(0, ...entries.map((e) => e.recipe.version ?? 0)),
  };
}

/** What tells a version sent again from one unchanged (its import aside). */
export const fingerprintOf = (meta: SentVersion) =>
  createHash('sha256')
    .update(JSON.stringify({ ...meta, importId: null }))
    .digest('base64url');

/** What both sides agree on once it's taken (`merge.ts`), as stored. */
export const agreedPatch = (meta: SentVersion) =>
  JSON.stringify(shareable({ ...meta.patch, ...(meta.collection && { collection: meta.collection }) }));
