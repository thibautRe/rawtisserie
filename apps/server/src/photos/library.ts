/**
 * Reading the library through a `Scope` (roadmap 8.18): one's own (`{ ownerId }`), or a
 * share's (its owner's within its filters). The library's routes (`routes.ts`) and the
 * share's (`shares/routes.ts`) both read through these, so a share's viewers see the
 * same lists, counts and files as the owner, and nothing outside the share.
 */
import type { Facets, Photo, VersionPage, VersionPosition } from '@rawtisserie/api';
import type { FastifyReply } from 'fastify';
import type { Readable } from 'node:stream';
import type { SQLQuery } from '@databases/pg';
import { db, sql } from '../db.ts';
import { HttpError, notFound } from '../errors.ts';
import type Photos from '../__generated__/photos.ts';
import { ZoomError } from '../render/zoom.ts';
import { VERSIONS_FROM, VERSION_COLUMNS, type VersionRow } from './dto.ts';
import {
  FILE_FORMAT,
  type PhotoFilters,
  type PhotoListQuery,
  listSort,
  orderBy,
  type Scope,
  whereClause,
} from './query.ts';
import { RENDER_FORMATS, type RenderFormat, type RenderSize, originalKey, renderKey } from './storage.ts';
import { VERSION_TAG_LEVELS } from './tags.ts';
import { storage } from '../storage/index.ts';
import type { z } from 'zod';

type ListQuery = z.infer<typeof PhotoListQuery>;

/** A version in scope (in the library, not the trash), or 404. */
export async function findInScope(scope: Scope, id: string): Promise<VersionRow> {
  const [row] = (await db.query(sql`
    SELECT ${VERSION_COLUMNS} FROM ${VERSIONS_FROM}
    WHERE v.id = ${id} AND ${await whereClause(scope, {})}`)) as VersionRow[];
  if (!row) throw notFound('Photo not found');
  return row;
}

/**
 * A page of the library: the versions `where` matches (the filters, and in one's own
 * library the versions kept listed: `listClause`), and how many of the versions kept
 * don't match the filters (`IS NOT TRUE`, not `NOT`: a filter on a null column, as a flag,
 * is null there).
 */
export async function listPage(
  scope: Scope,
  q: ListQuery,
  dto: (row: VersionRow) => Photo,
  { where: given, keep = [] }: { where?: SQLQuery; keep?: readonly string[] } = {},
): Promise<VersionPage> {
  // Before the order: it reads the search `whereClause` made (`orderBy`'s relevance).
  const [filtered, inScope] = await Promise.all([whereClause(scope, q), whereClause(scope, {})]);
  const where = given ?? filtered;
  const [rows, [{ count }], outside] = await Promise.all([
    db.query(sql`
      SELECT ${VERSION_COLUMNS} FROM ${VERSIONS_FROM}
      WHERE ${where} ORDER BY ${orderBy(scope, listSort(scope, q))} LIMIT ${q.limit} OFFSET ${q.offset}`),
    db.query(sql`SELECT count(*)::int AS count FROM ${VERSIONS_FROM} WHERE ${where}`),
    keep.length
      ? db.query(sql`
          SELECT count(*)::int AS count FROM ${VERSIONS_FROM}
          WHERE ${inScope} AND v.id = ANY(${keep}::uuid[])
            AND (${filtered}) IS NOT TRUE`)
      : null,
  ]);
  return {
    versions: (rows as VersionRow[]).map((r) => dto(r)),
    total: count as number,
    ...(outside && { outside: outside[0]!.count as number }),
  };
}

/** Where a version is in the list the filters and sort make (`VersionPosition`). */
export async function positionOf(scope: Scope, q: ListQuery, version: string): Promise<VersionPosition> {
  const where = await whereClause(scope, q);
  const [row] = await db.query(sql`
    SELECT n FROM (
      SELECT v.id, (row_number() OVER (ORDER BY ${orderBy(scope, listSort(scope, q))}) - 1)::int AS n
      FROM ${VERSIONS_FROM} WHERE ${where}
    ) listed WHERE id = ${version}`);
  return { index: (row?.n as number | undefined) ?? null };
}

type SQLColumn = 'camera_model' | 'lens';

/**
 * Distinct values (with counts) to populate the filter sidebar. Without `imports`, the
 * imports' list is left empty (a share's viewers don't get the owner's imports). A share
 * hiding its metadata (`Scope.hideMetadata`) lists no tags, ratings or collections.
 */
export async function facetsOf(scope: Scope, filters: PhotoFilters, { imports = true } = {}): Promise<Facets> {
  const facets = await allFacetsOf(scope, filters, imports);
  if (!scope.hideMetadata) return facets;
  return { ...facets, tags: [], ratings: [], collections: [], ranges: { ...facets.ranges, untagged: 0 } };
}

async function allFacetsOf(scope: Scope, filters: PhotoFilters, imports: boolean): Promise<Facets> {
  const [where, notByImport, notByRating, notByCollection, notByFormat] = await Promise.all([
    whereClause(scope, filters),
    // Imports are listed under the other filters, not their own: picking one shows the others still.
    whereClause(scope, { ...filters, import: undefined }),
    // Ratings too: the rating filter's bars show what each rating would give.
    whereClause(scope, { ...filters, ratingMin: undefined, rating: undefined }),
    // Collections too: each one's photos (not those under it; null for none) under the other filters.
    whereClause(scope, { ...filters, collection: undefined }),
    // Formats too: the filter is a checklist of them.
    whereClause(scope, { ...filters, format: undefined }),
  ]);
  const facet = (column: SQLColumn) =>
    db.query(sql`
      SELECT ${sql.ident('p', column)} AS value, count(*)::int AS count FROM ${VERSIONS_FROM}
      WHERE ${where} AND ${sql.ident('p', column)} IS NOT NULL
      GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 100`);
  const [cameras, lenses, formats, tags, ratings, ranges, importRows, collections, files] = await Promise.all([
    facet('camera_model'),
    facet('lens'),
    db.query(sql`
      SELECT ${FILE_FORMAT} AS value, count(*)::int AS count FROM ${VERSIONS_FROM}
      WHERE ${notByFormat} GROUP BY 1 ORDER BY 2 DESC, 1`),
    // Every level of the tree, counting the versions under it once.
    db.query(sql`
      SELECT n AS value, count(*)::int AS count FROM ${VERSIONS_FROM}, ${VERSION_TAG_LEVELS}
      WHERE ${where} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 500`),
    db.query(sql`
      SELECT v.rating AS value, count(*)::int AS count FROM ${VERSIONS_FROM} WHERE ${notByRating} GROUP BY 1 ORDER BY 1`),
    db.query(sql`
      SELECT count(*)::int AS total, min(p.captured_at) AS "capturedFrom", max(p.captured_at) AS "capturedTo",
        min(p.iso) AS "isoMin", max(p.iso) AS "isoMax", min(p.focal_length) AS "focalMin",
        max(p.focal_length) AS "focalMax", min(p.f_number) AS "apertureMin", max(p.f_number) AS "apertureMax",
        (count(*) FILTER (WHERE cardinality(v.tags) = 0))::int AS untagged
      FROM ${VERSIONS_FROM} WHERE ${where}`),
    imports
      ? db.query(sql`
          SELECT i.id AS value, count(*)::int AS count, i.created_at AS "importedAt", i.source, i.agent_name AS agent
          FROM ${VERSIONS_FROM} JOIN imports i ON i.owner_id = p.owner_id AND i.id = v.import_id
          WHERE ${notByImport} GROUP BY i.owner_id, i.id ORDER BY i.created_at DESC LIMIT 50`)
      : [],
    db.query(sql`
      SELECT p.collection_id AS value, count(*)::int AS count FROM ${VERSIONS_FROM}
      WHERE ${notByCollection} GROUP BY 1`),
    // Each photo's file once, however many of its versions match.
    db.query(sql`
      SELECT coalesce(sum(file_size), 0)::float8 AS bytes FROM photos
      WHERE id IN (SELECT p.id FROM ${VERSIONS_FROM} WHERE ${where})`) as Promise<{ bytes: number }[]>,
  ]);
  return {
    cameras,
    lenses,
    formats,
    tags,
    ratings,
    ranges: { ...ranges[0], bytes: files[0]!.bytes },
    imports: importRows,
    collections,
  } as Facets;
}

/**
 * The collections in scope, with their photos in it (not those under it) and their
 * latest capture time (null if none has one): the tree is built by the app. One's own
 * library has every collection; a share, those holding its photos and the ones leading
 * to them.
 */
export async function collectionsIn(scope: Scope) {
  if (scope.hideMetadata) return [];
  const counts = sql`
    SELECT p.collection_id, count(DISTINCT p.id) AS photos, max(p.captured_at) AS latest
    FROM ${VERSIONS_FROM} WHERE ${await whereClause(scope, {})} GROUP BY 1`;
  const columns = sql`c.id, c.parent_id AS "parentId", c.name, c.created_at AS "createdAt",
    coalesce(s.photos, 0)::int AS photos, s.latest`;
  if (!scope.within)
    return db.query(sql`
      SELECT ${columns} FROM collections c LEFT JOIN (${counts}) s ON s.collection_id = c.id
      WHERE c.owner_id = ${scope.ownerId} ORDER BY c.name`);
  return db.query(sql`
    WITH RECURSIVE s AS (${counts}), up AS (
      SELECT c.id, c.parent_id FROM collections c JOIN s ON s.collection_id = c.id WHERE c.owner_id = ${scope.ownerId}
      UNION SELECT c.id, c.parent_id FROM collections c JOIN up ON c.id = up.parent_id
    )
    SELECT ${columns} FROM collections c JOIN up ON up.id = c.id LEFT JOIN s ON s.collection_id = c.id
    ORDER BY c.name`);
}

/** A version's render (`size`) as stored, immutable when asked with its render version (`v`). */
export async function sendRender(
  reply: FastifyReply,
  version: Pick<VersionRow, 'id' | 'render_format' | 'render_version'>,
  size: RenderSize,
  v: string | undefined,
) {
  // In the format recorded, or the other one: a render that just changed format deletes
  // the old files right after recording the new one, and this may have read either.
  const formats = [version.render_format, ...(Object.keys(RENDER_FORMATS) as RenderFormat[])];
  let found: { file: Readable; format: RenderFormat } | null = null;
  for (const format of new Set(formats)) {
    const file = await storage.get(renderKey(version.id, size, format));
    if (file) {
      found = { file, format };
      break;
    }
  }
  if (!found) throw notFound('Not rendered yet');
  const versioned = v === String(version.render_version) && found.format === version.render_format;
  return reply
    .header('content-type', RENDER_FORMATS[found.format].mimeType)
    .header('cache-control', versioned ? 'private, max-age=31536000, immutable' : 'private, no-cache')
    .send(found.file);
}

/**
 * A signal aborted when the client goes away before the reply (the loupe moved on),
 * so that its queued renders are dropped.
 */
export const clientGone = (reply: FastifyReply) => {
  const ac = new AbortController();
  reply.raw.on('close', () => !reply.raw.writableFinished && ac.abort());
  return ac.signal;
};

/** A zoom worker's failure as the reply it makes. */
export const zoomFailed = (err: unknown) => {
  if (!(err instanceof ZoomError) || err.reason === 'failed') return err;
  // 499: the client closed the request (nginx's code), so nobody reads it and it isn't logged.
  return err.reason === 'notFound' ? notFound(err.message) : new HttpError(499, err.message);
};

/** A photo's original file, or 404. */
export async function sendOriginal(reply: FastifyReply, photo: Photos | null) {
  if (!photo) throw notFound('Photo not found');
  const file = await storage.get(originalKey(photo.storage_key));
  if (!file) throw notFound('Original file not found');
  return reply
    .header('content-type', 'application/octet-stream')
    .header('content-length', photo.file_size)
    .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(photo.original_filename)}`)
    .header('cache-control', 'private, max-age=31536000, immutable')
    .send(file);
}
