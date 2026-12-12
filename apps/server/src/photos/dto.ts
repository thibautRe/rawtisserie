import type { Photo, PhotoDetail } from '@rawtisserie/api';
import { normalizeEditParams } from '@rawtisserie/pipeline';
import { sql } from '../db.ts';
import type HistoryEntries from '../__generated__/history_entries.ts';
import type Photos from '../__generated__/photos.ts';
import type Versions from '../__generated__/versions.ts';
import { fastUrl } from './fast.ts';

/** `versions v JOIN photos p`: what the library lists. */
export const VERSIONS_FROM = sql`versions v JOIN photos p ON p.id = v.photo_id`;

/** A version together with the columns of its photo it is displayed with. */
export type VersionRow = Versions &
  Pick<
    Photos,
    | 'owner_id'
    | 'original_filename'
    | 'file_size'
    | 'sha256'
    | 'camera_make'
    | 'camera_model'
    | 'lens'
    | 'iso'
    | 'exposure_time'
    | 'f_number'
    | 'focal_length'
    | 'exposure_bias'
    | 'captured_at'
    | 'width'
    | 'height'
    | 'gps_latitude'
    | 'gps_longitude'
    | 'artist'
    | 'copyright'
    | 'collection_id'
  > & { version_count: number; version_index: number };

/** Siblings `s` that count for a version `v`: those in the library, and itself (in the trash). */
const COUNTED = sql`(s.trashed_at IS NULL OR s.id = v.id)`;

export const VERSION_COLUMNS = sql`v.*, p.owner_id, p.original_filename, p.file_size, p.sha256, p.camera_make, p.camera_model,
  p.lens, p.iso, p.exposure_time, p.f_number, p.focal_length, p.exposure_bias, p.captured_at, p.width, p.height,
  p.gps_latitude, p.gps_longitude, p.artist, p.copyright, p.collection_id,
  (SELECT count(*)::int FROM versions s WHERE s.photo_id = v.photo_id AND ${COUNTED}) AS version_count,
  (SELECT count(*)::int + 1 FROM versions s
    WHERE s.photo_id = v.photo_id AND ${COUNTED} AND (s.position, s.id) < (v.position, v.id)) AS version_index`;

const renderUrl = (v: Pick<Versions, 'id' | 'render_version'>, size: 'thumb' | 'preview') =>
  v.render_version > 0 ? `/api/versions/${v.id}/render/${size}?v=${v.render_version}` : null;

/** The JSON shape of a library item (one version of a photo) in the API. */
export function versionDto(v: VersionRow): Photo {
  return {
    id: v.id,
    photoId: v.photo_id,
    /** The photo's collection (roadmap 8.14), if it's in one. */
    collectionId: v.collection_id,
    versionName: v.name,
    /** 1-based position among the photo's versions ("Version 2" when unnamed). */
    versionIndex: v.version_index,
    versionCount: v.version_count,
    filename: v.original_filename,
    fileSize: v.file_size,
    /** The original's SHA-256: what a multiple exposure refers to it by. */
    sha256: v.sha256,
    cameraMake: v.camera_make,
    cameraModel: v.camera_model,
    lens: v.lens,
    iso: v.iso,
    exposureTime: v.exposure_time,
    fNumber: v.f_number,
    focalLength: v.focal_length,
    exposureBias: v.exposure_bias,
    capturedAt: v.captured_at?.toISOString() ?? null,
    width: v.width,
    height: v.height,
    gpsLatitude: v.gps_latitude,
    gpsLongitude: v.gps_longitude,
    artist: v.artist,
    copyright: v.copyright,
    title: v.title,
    description: v.description,
    rating: v.rating,
    flag: v.flag,
    colorLabel: v.color_label,
    tags: v.tags.filter((t): t is string => t !== null),
    edited: v.edited,
    renderStatus: v.render_status,
    renderError: v.render_error,
    thumbUrl: renderUrl(v, 'thumb'),
    previewUrl: renderUrl(v, 'preview'),
    originalUrl: `/api/photos/${v.photo_id}/original`,
    fastUrl: fastUrl(v.photo_id, v.original_filename),
    createdAt: v.created_at.toISOString(),
    updatedAt: v.updated_at.toISOString(),
  };
}

export function versionDetailDto(
  v: VersionRow,
  photo: Pick<Photos, 'exif'>,
  history: Pick<HistoryEntries, 'seq' | 'label' | 'created_at' | 'recipe'>[],
  /** All versions of the photo, in order (this one included). */
  siblings: Versions[],
): PhotoDetail {
  // Stored recipes may predate the current version; they are migrated on read.
  const entries = history.map((h) => ({
    seq: h.seq,
    label: h.label,
    createdAt: h.created_at.toISOString(),
    recipe: normalizeEditParams(h.recipe),
  }));
  return {
    ...versionDto(v),
    exif: photo.exif,
    editParams: entries.find((h) => h.seq === v.history_end)?.recipe ?? null,
    historyEnd: v.history_end,
    revision: v.revision,
    history: entries,
    /** Edits from another application it was imported with (`importEdits`: the developer reports how that went). */
    importedEdits: v.imported_edits,
    versions: siblings.map((s, i) => ({
      id: s.id,
      name: s.name,
      index: i + 1,
      edited: s.edited,
      thumbUrl: renderUrl(s, 'thumb'),
      rating: s.rating,
      flag: s.flag,
      colorLabel: s.color_label,
    })),
  };
}

/** Where an own version's files are served from (`renderUrl`): a share serves them under its own path instead. */
const OWN_BASE = '/api';
const throughShare = (url: string | null, base: string) => url && base + url.slice(OWN_BASE.length);

/** What a share shows of its photos besides their files (`Access`, `shares/routes.ts`). */
export interface SharedAs {
  /** Where its files are served (`/api/shared/<key>`). */
  base: string;
  /** Tags, rating, flag, colour label and collection (`shares.show_metadata`). */
  metadata: boolean;
}

/** A version's curation and filing, for a share that doesn't show them: none. */
const UNFILED = { collectionId: null, rating: 0, flag: null, colorLabel: null, tags: [] } satisfies Partial<Photo>;

/**
 * A version as a share's viewers see it (roadmap 8.18): its files through the share
 * (`base`), without the photo's location, and without its curation and filing unless
 * the share shows them.
 */
export function sharedVersionDto(v: VersionRow, { base, metadata }: SharedAs): Photo {
  const own = versionDto(v);
  return {
    ...own,
    ...(!metadata && UNFILED),
    gpsLatitude: null,
    gpsLongitude: null,
    thumbUrl: throughShare(own.thumbUrl, base),
    previewUrl: throughShare(own.previewUrl, base),
    originalUrl: throughShare(own.originalUrl, base)!,
    fastUrl: throughShare(own.fastUrl, base),
  };
}

/**
 * A version's detail for a share's viewers: as `sharedVersionDto`, and its whole history
 * as stored (how the owner got there: a share can be a tutorial). The developer starts
 * from it and saves nothing. `siblings` are the photo's versions in the share.
 */
export function sharedVersionDetailDto(
  v: VersionRow,
  photo: Pick<Photos, 'exif'>,
  history: Pick<HistoryEntries, 'seq' | 'label' | 'created_at' | 'recipe'>[],
  siblings: Versions[],
  as: SharedAs,
): PhotoDetail {
  const own = versionDetailDto(v, photo, history, siblings);
  return {
    ...own,
    ...sharedVersionDto(v, as),
    exif: own.exif && { ...own.exif, gpsLatitude: null, gpsLongitude: null, gpsAltitude: null },
    importedEdits: null,
    versions: own.versions.map((s) => ({
      ...s,
      ...(!as.metadata && { rating: 0, flag: null, colorLabel: null }),
      thumbUrl: throughShare(s.thumbUrl, as.base),
    })),
  };
}
