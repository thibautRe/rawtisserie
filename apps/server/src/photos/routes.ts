import {
  type BulkPatch,
  COLOR_LABELS,
  type Facets,
  type InspectViewRequest,
  type MaskMeasureRequest,
  type MaskMeasures,
  type Photo,
  type PhotoPatch,
  type Target as ApiTarget,
  type VersionListRequest,
  type VersionFrame,
  type VersionSharpness,
  type OutputMeasures,
  type VersionPage,
  type VersionPosition,
  type ZoomInfo,
} from '@rawtisserie/api';
import path from 'node:path';
import type { Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  AUTO_RECIPE_LABEL,
  AUTO_RECIPE_LABELS,
  defaultRecipe,
  focusCells,
  focusView,
  type EditParams,
  normalizeEditParams,
  originalRecipe,
} from '@rawtisserie/pipeline';
import { lensfun } from '@rawtisserie/pipeline/node';
import { currentUser, requireUser } from '../auth/routes.ts';
import { db, historyEntries, photos, sql, versions } from '../db.ts';
import type { Queryable } from '@databases/pg';
import { HttpError, badRequest, conflict, notFound } from '../errors.ts';
import type HistoryEntries from '../__generated__/history_entries.ts';
import type Photos from '../__generated__/photos.ts';
import type Versions from '../__generated__/versions.ts';
import type { RenderQueue } from '../render/queue.ts';
import { renderSource } from '../render/source.ts';
import { ZoomError, type ZoomRenderer } from '../render/zoom.ts';
import { ZOOM_TILE } from '../render/zoomTypes.ts';
import sharp from 'sharp';
import { gridSvg } from './grid.ts';
import { paintFocus, sharpnessOf } from './sharpness.ts';
import { outputMeasures } from '../render/measure.ts';
import { storage } from '../storage/index.ts';
import { VERSIONS_FROM, VERSION_COLUMNS, type VersionRow, versionDetailDto, versionDto } from './dto.ts';
import { type SkipKind, ingestFile, versionFor } from './ingest.ts';
import {
  type Fits,
  FILE_FORMAT,
  Kept,
  ListRequest,
  PhotoFilters,
  PhotoListQuery,
  SORTS,
  Target,
  listClause,
  parseLibraryQuery,
  parseListQuery,
  targetClause,
  whereClause,
} from './query.ts';

type ListQuery = z.infer<typeof PhotoListQuery>;
type _SentList = Fits<VersionListRequest, z.input<typeof ListRequest>>;
import { storeFocus } from './focus.ts';
import { RENDER_FORMATS, RENDER_SIZES, originalKey, renderKey, type RenderFormat, type RenderSize } from './storage.ts';
import { TAG_LEVELS, Tag, keepingEmptied } from './tags.ts';
import { MAX_COUNT, RATE_LIMITS, checkCount } from '../limits.ts';
import { type McpExposure, agents, notForAgents } from '../mcp/exposure.ts';

const Id = z.object({ id: z.uuid() });
export const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const nullableText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((s) => s || null);

/**
 * Fields a user may edit on a library item. Curation belongs to the version; metadata
 * corrections belong to the photo (shared by its versions). Originals are never modified.
 */
export const VersionPatch = z
  .object({
    versionName: nullableText(200).describe("The version's name, among the photo's versions"),
    title: nullableText(500),
    description: nullableText(10_000),
    rating: z.number().int().min(0).max(5).describe('0: unrated'),
    flag: z.enum(['picked', 'rejected']).nullable().describe('null: unflagged'),
    colorLabel: z.enum(COLOR_LABELS).nullable(),
    tags: z.array(Tag).max(100).describe('All its tags (replacing them): paths, levels separated by "|"'),
    cameraMake: nullableText(200).describe("A correction of the photo's metadata (every version's)"),
    cameraModel: nullableText(200).describe('A correction of the metadata'),
    lens: nullableText(200).describe('A correction of the metadata'),
    iso: z.number().int().positive().nullable().describe('A correction of the metadata'),
    exposureTime: z.number().positive().nullable().describe('Seconds; a correction of the metadata'),
    fNumber: z.number().positive().nullable().describe('A correction of the metadata'),
    focalLength: z.number().positive().nullable().describe('mm; a correction of the metadata'),
    exposureBias: z.number().nullable().describe('EV; a correction of the metadata'),
    capturedAt: z.coerce.date().nullable().describe('ISO date-time; a correction of the metadata'),
    gpsLatitude: z.number().min(-90).max(90).nullable().describe('A correction of the metadata'),
    gpsLongitude: z.number().min(-180).max(180).nullable().describe('A correction of the metadata'),
    artist: nullableText(200).describe('A correction of the metadata'),
    copyright: nullableText(500).describe('A correction of the metadata'),
  })
  .partial()
  .strict();
export type VersionPatch = z.infer<typeof VersionPatch>;
// The web app's `PhotoPatch` sends what this accepts, and has every field it does.
type _SentPatch = Fits<PhotoPatch, z.input<typeof VersionPatch>>;
type _PatchFields = Fits<keyof VersionPatch, keyof PhotoPatch>;

export const VERSION_FIELDS: Partial<Record<keyof VersionPatch, keyof Versions>> = {
  versionName: 'name',
  title: 'title',
  description: 'description',
  rating: 'rating',
  flag: 'flag',
  colorLabel: 'color_label',
  tags: 'tags',
};

export const PHOTO_FIELDS: Partial<Record<keyof VersionPatch, keyof Photos>> = {
  cameraMake: 'camera_make',
  cameraModel: 'camera_model',
  lens: 'lens',
  iso: 'iso',
  exposureTime: 'exposure_time',
  fNumber: 'f_number',
  focalLength: 'focal_length',
  exposureBias: 'exposure_bias',
  capturedAt: 'captured_at',
  gpsLatitude: 'gps_latitude',
  gpsLongitude: 'gps_longitude',
  artist: 'artist',
  copyright: 'copyright',
};

export function toColumns<T>(patch: VersionPatch, fields: Partial<Record<keyof VersionPatch, keyof T>>): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    const column = fields[key as keyof VersionPatch];
    if (column && value !== undefined) out[column as string] = value;
  }
  return out as Partial<T>;
}

/** A change to the curation of the versions of a `Target` (ids, or what a filter matches). */
/** What a bulk change sets on each version (agents' `curate_photos` takes the same). */
export const BulkPatchFields = VersionPatch.pick({ rating: true, flag: true, colorLabel: true }).extend({
  addTags: z.array(Tag).optional().describe('Tags to add: paths, levels separated by "|"'),
  removeTags: z.array(Tag).optional().describe('Tags to remove'),
});

const Bulk = z.object({ patch: BulkPatchFields }).and(Target);
type _SentBulk = Fits<{ patch: BulkPatch } & ApiTarget, z.input<typeof Bulk>>;
type _BulkFields = Fits<keyof z.input<typeof Bulk>['patch'], keyof BulkPatch>;

const Duplicate = z.object({
  /** Start from the original (an empty history) instead of copying the history. */
  fromOriginal: z.boolean().default(false),
});

export const HistoryEntryInput = z.object({
  label: z.string().trim().min(1).max(200),
  recipe: z.unknown().refine((r) => r !== null && r !== undefined, 'A recipe is required'),
  createdAt: z.coerce.date().optional(),
});

/**
 * A change to a version's history. Entries are numbered from 1; `end` is the new
 * `history_end` (0 = the original).
 * - `splice`: drop the entries from `from` on, then insert `entries` there. Appending
 *   is `from = end + 1`, replacing the latest entry is `from = end`.
 * - `goto`: move `history_end` (undo/redo, or a click in the history stack).
 */
const HistoryOp = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('splice'),
    from: z.number().int().min(1),
    entries: z.array(HistoryEntryInput).max(1000),
    end: z.number().int().min(0),
  }),
  z.object({ type: z.literal('goto'), end: z.number().int().min(0) }),
]);

const HistoryChange = z.object({
  ops: z.array(HistoryOp).min(1).max(100),
  /** The `revision` the client based its changes on; a mismatch means someone else edited it. */
  baseRevision: z.number().int().optional(),
});
export type HistoryChange = z.infer<typeof HistoryChange>;

const Ids = z.object({ ids: z.array(z.uuid()).min(1).max(5000) });

/** History changes to several versions (a preset or style applied to a selection, or its undo). */
const BatchHistoryChange = z.object({
  changes: z
    .array(HistoryChange.extend({ id: z.uuid(), baseRevision: z.number().int() }))
    .min(1)
    .max(200),
});

export async function photoRoutes(
  app: FastifyInstance,
  { renderQueue, zoom }: { renderQueue: RenderQueue; zoom: ZoomRenderer },
) {
  app.addHook('preHandler', requireUser);

  /** A version of the user's in the library (or, with `inTrash`, in their trash too). */
  const findVersion = async (ownerId: string, id: string, { inTrash = false } = {}) => {
    const [row] = (await db.query(sql`
      SELECT ${VERSION_COLUMNS} FROM ${VERSIONS_FROM}
      WHERE v.id = ${id} AND p.owner_id = ${ownerId} AND (v.trashed_at IS NULL OR ${inTrash})`)) as VersionRow[];
    if (!row) throw notFound('Photo not found');
    return row;
  };

  const versionDetail = async (ownerId: string, id: string) => {
    const row = await findVersion(ownerId, id);
    const [photo, history, siblings] = await Promise.all([
      photos(db).findOne({ id: row.photo_id }),
      historyEntries(db).find({ version_id: id }).orderByAsc('seq').all(),
      db.query(sql`
        SELECT * FROM versions WHERE photo_id = ${row.photo_id} AND trashed_at IS NULL
        ORDER BY position, id`) as Promise<Versions[]>,
    ]);
    return versionDetailDto(row, photo!, history, siblings);
  };

  // ── Library (versions) ────────────────────────────────────────────────────

  /**
   * A page of the library, and how many of the versions kept don't match the filters
   * (`IS NOT TRUE`, not `NOT`: a filter on a null column, as a flag, is null there).
   */
  const listPage = async (ownerId: string, q: ListQuery, keep: readonly string[] = []): Promise<VersionPage> => {
    const where = listClause(ownerId, q, keep);
    const [rows, [{ count }], outside] = await Promise.all([
      db.query(sql`
        SELECT ${VERSION_COLUMNS} FROM ${VERSIONS_FROM}
        WHERE ${where} ORDER BY ${SORTS[q.sort]} LIMIT ${q.limit} OFFSET ${q.offset}`),
      db.query(sql`SELECT count(*)::int AS count FROM ${VERSIONS_FROM} WHERE ${where}`),
      keep.length
        ? db.query(sql`
            SELECT count(*)::int AS count FROM ${VERSIONS_FROM}
            WHERE p.owner_id = ${ownerId} AND v.trashed_at IS NULL AND v.id = ANY(${keep}::uuid[])
              AND (${whereClause(ownerId, q)}) IS NOT TRUE`)
        : null,
    ]);
    return {
      versions: (rows as VersionRow[]).map(versionDto),
      total: count as number,
      ...(outside && { outside: outside[0]!.count as number }),
    };
  };

  app.get('/api/versions', { config: { mcp: agents('search_photos') } }, async (request) =>
    listPage(currentUser(request).id, PhotoListQuery.parse(request.query)),
  );

  /** Where a version is in the list the filters and sort make (`VersionPosition`). */
  app.get(
    '/api/versions/position',
    { config: { mcp: notForAgents('the library grid scrolling to a linked photo: agents search by id') } },
    async (request): Promise<VersionPosition> => {
      const user = currentUser(request);
      const q = PhotoListQuery.parse(request.query);
      const { version } = z.object({ version: z.uuid() }).parse(request.query);
      const [row] = await db.query(sql`
        SELECT n FROM (
          SELECT v.id, (row_number() OVER (ORDER BY ${SORTS[q.sort]}) - 1)::int AS n
          FROM ${VERSIONS_FROM} WHERE ${whereClause(user.id, q)}
        ) listed WHERE id = ${version}`);
      return { index: (row?.n as number | undefined) ?? null };
    },
  );

  /**
   * The same, keeping versions changed since the filters were applied (`keep`, too many
   * for an address): the library lists them until its filters are applied again.
   */
  app.post(
    '/api/versions/list',
    {
      config: {
        mcp: notForAgents('the library’s paging, keeping changed photos listed: agents search with search_photos'),
      },
    },
    async (request) => {
      const { query, keep } = ListRequest.parse(request.body);
      return listPage(currentUser(request).id, parseListQuery(query), keep);
    },
  );

  /** Distinct values (with counts) to populate the filter sidebar. */
  app.get('/api/versions/facets', { config: { mcp: agents('library_overview') } }, async (request): Promise<Facets> => {
    const user = currentUser(request);
    const filters = PhotoFilters.parse(request.query);
    const where = whereClause(user.id, filters);
    const facet = (column: SQLColumn) =>
      db.query(sql`
        SELECT ${sql.ident('p', column)} AS value, count(*)::int AS count FROM ${VERSIONS_FROM}
        WHERE ${where} AND ${sql.ident('p', column)} IS NOT NULL
        GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 100`);
    // Imports are listed under the other filters, not their own: picking one shows the others still.
    const notByImport = whereClause(user.id, { ...filters, import: undefined });
    // Ratings too: the rating filter's bars show what each rating would give.
    const notByRating = whereClause(user.id, { ...filters, ratingMin: undefined, rating: undefined });
    // Collections too: each one's photos (not those under it; null for none) under the other filters.
    const notByCollection = whereClause(user.id, { ...filters, collection: undefined });
    // Formats too: the filter is a checklist of them.
    const notByFormat = whereClause(user.id, { ...filters, format: undefined });
    const [cameras, lenses, formats, tags, ratings, ranges, imports, collections] = await Promise.all([
      facet('camera_model'),
      facet('lens'),
      db.query(sql`
        SELECT ${FILE_FORMAT} AS value, count(*)::int AS count FROM ${VERSIONS_FROM}
        WHERE ${notByFormat} GROUP BY 1 ORDER BY 2 DESC, 1`),
      // Every level of the tree, counting the versions under it once.
      db.query(sql`
        SELECT n AS value, count(DISTINCT v.id)::int AS count FROM ${VERSIONS_FROM}, unnest(v.tags) t, ${TAG_LEVELS}
        WHERE ${where} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 500`),
      db.query(sql`
        SELECT v.rating AS value, count(*)::int AS count FROM ${VERSIONS_FROM} WHERE ${notByRating} GROUP BY 1 ORDER BY 1`),
      db.query(sql`
        SELECT count(*)::int AS total, min(p.captured_at) AS "capturedFrom", max(p.captured_at) AS "capturedTo",
          min(p.iso) AS "isoMin", max(p.iso) AS "isoMax", min(p.focal_length) AS "focalMin",
          max(p.focal_length) AS "focalMax", min(p.f_number) AS "apertureMin", max(p.f_number) AS "apertureMax",
          (count(*) FILTER (WHERE cardinality(v.tags) = 0))::int AS untagged
        FROM ${VERSIONS_FROM} WHERE ${where}`),
      db.query(sql`
        SELECT i.id AS value, count(*)::int AS count, i.created_at AS "importedAt", i.source
        FROM ${VERSIONS_FROM} JOIN imports i ON i.owner_id = p.owner_id AND i.id = v.import_id
        WHERE ${notByImport} GROUP BY i.id, i.created_at, i.source ORDER BY i.created_at DESC LIMIT 50`),
      db.query(sql`
        SELECT p.collection_id AS value, count(*)::int AS count FROM ${VERSIONS_FROM}
        WHERE ${notByCollection} GROUP BY 1`),
    ]);
    return { cameras, lenses, formats, tags, ratings, ranges: ranges[0], imports, collections };
  });

  app.get('/api/versions/:id', { config: { mcp: agents('get_photo') } }, async (request) => {
    const { id } = Id.parse(request.params);
    return versionDetail(currentUser(request).id, id);
  });

  /**
   * A version's history revision, cheaply: the developer asks it every few seconds to
   * follow edits made elsewhere (an agent's, another tab's) and reloads when it moved.
   */
  app.get(
    '/api/versions/:id/revision',
    { config: { mcp: notForAgents('the developer following edits made elsewhere') } },
    async (request): Promise<{ revision: number }> => {
      const { id } = Id.parse(request.params);
      return { revision: (await findVersion(currentUser(request).id, id)).revision };
    },
  );

  app.patch('/api/versions/:id', { config: { mcp: agents('set_photo_details') } }, async (request) => {
    const user = currentUser(request);
    const { id } = Id.parse(request.params);
    const patch = VersionPatch.parse(request.body);
    const row = await findVersion(user.id, id);
    const versionColumns = toColumns<Versions>(patch, VERSION_FIELDS);
    const photoColumns = toColumns<Photos>(patch, PHOTO_FIELDS);
    await db.tx((tx) =>
      // A tag taken off may have been its last photo's (`keepingEmptied`).
      keepingEmptied(tx, user.id, patch.tags ? row.tags.filter((t): t is string => !!t) : [], async () => {
        if (Object.keys(versionColumns).length)
          await versions(tx).update({ id }, { ...versionColumns, updated_at: new Date() });
        if (Object.keys(photoColumns).length) {
          await photos(tx).update({ id: row.photo_id }, { ...photoColumns, updated_at: new Date() });
        }
      }),
    );
    return versionDetail(user.id, id);
  });

  /**
   * Rate, flag, label or tag a selection. Versions picked by id come back changed; for a
   * filter (it may be thousands), only how many changed.
   */
  app.post('/api/versions/bulk', { config: { mcp: agents('curate_photos') } }, async (request) => {
    const user = currentUser(request);
    const { patch, ...target } = Bulk.parse(request.body);
    const { addTags, removeTags, ...simple } = patch;
    const sets = [sql`updated_at = now()`];
    for (const [key, value] of Object.entries(toColumns<Versions>(simple, VERSION_FIELDS))) {
      sets.push(sql`${sql.ident(key)} = ${value}`);
    }
    if (addTags?.length || removeTags?.length)
      sets.push(sql`tags = ARRAY(
        SELECT DISTINCT t FROM unnest(tags || ${addTags ?? []}::text[]) t
        WHERE t <> ALL(${removeTags ?? []}::text[]) ORDER BY 1)`);
    // A tag taken off may have been its last photo's (`keepingEmptied`).
    const updated = await db.tx((tx) =>
      keepingEmptied(tx, user.id, removeTags ?? [], () =>
        tx.query(sql`
          UPDATE versions SET ${sql.join(sets, sql`, `)}
          WHERE id IN (SELECT v.id FROM ${VERSIONS_FROM} WHERE ${targetClause(user.id, target)})
          RETURNING id`),
      ),
    );
    if (!('ids' in target)) return { versions: [], count: updated.length };
    const rows = (await db.query(sql`
      SELECT ${VERSION_COLUMNS} FROM ${VERSIONS_FROM} WHERE v.id = ANY(${updated.map((r) => r.id)})`)) as VersionRow[];
    return { versions: rows.map(versionDto), count: rows.length };
  });

  /** Move versions (a `Target`) to the trash (`trash.ts`): restorable for `TRASH_DAYS`. */
  app.post('/api/versions/delete', { config: { mcp: agents('trash_photos') } }, async (request) => {
    const user = currentUser(request);
    const target = Target.parse(request.body);
    const trashed = await db.query(sql`
      UPDATE versions SET trashed_at = now(), updated_at = now()
      WHERE id IN (SELECT v.id FROM ${VERSIONS_FROM} WHERE ${targetClause(user.id, target)})
      RETURNING id`);
    return { trashed: trashed.map((v) => v.id as string) };
  });

  /**
   * The ids of the versions a filter matches (but `except`), in the library's order: for
   * what the browser does one photo at a time over a selection by filter (roadmap 8.13:
   * presets and styles, pasted settings, duplicates).
   */
  app.post(
    '/api/versions/ids',
    { config: { mcp: agents('apply_preset', 'apply_style', 'copy_edits', 'auto_tune') } },
    async (request) => {
      const user = currentUser(request);
      const { filter, except, keep } = z
        .object({
          filter: z.string().max(20_000),
          except: z.array(z.uuid()).max(5000).default([]),
          keep: Kept.optional(),
        })
        .parse(request.body);
      const query = parseLibraryQuery(filter);
      const rows = await db.query(sql`
      SELECT v.id FROM ${VERSIONS_FROM}
      WHERE ${listClause(user.id, query, keep)} AND v.id <> ALL(${except}::uuid[])
      ORDER BY ${SORTS[query.sort]}`);
      return { ids: rows.map((r) => r.id as string) };
    },
  );

  /**
   * Duplicate a version, right after it among its photo's versions. The copy keeps the
   * curation (rating, flag, labels, tags, title, description) and, unless `fromOriginal`,
   * the whole history, undone entries included.
   */
  app.post('/api/versions/:id/duplicate', { config: { mcp: agents('create_version') } }, async (request, reply) => {
    const user = currentUser(request);
    const { id } = Id.parse(request.params);
    const { fromOriginal } = Duplicate.parse(request.body ?? {});
    const { photo_id } = await findVersion(user.id, id);
    const created = await db.tx(async (tx) => {
      // Lock the photo's versions: positions are renumbered below.
      const siblings = (await tx.query(sql`
        SELECT * FROM versions WHERE photo_id = ${photo_id} ORDER BY position, id FOR UPDATE`)) as Versions[];
      const index = siblings.findIndex((v) => v.id === id);
      const source = siblings[index];
      if (!source) throw notFound('Photo not found');
      checkCount(siblings.length, MAX_COUNT.versionsPerPhoto, 'versions of a photo');
      const [copy] = await versions(tx).insert({
        photo_id,
        position: index + 1,
        title: source.title,
        description: source.description,
        rating: source.rating,
        flag: source.flag,
        color_label: source.color_label,
        tags: source.tags,
        history_end: fromOriginal ? 0 : source.history_end,
        edited: fromOriginal ? false : source.edited,
        edited_at: fromOriginal ? null : source.edited_at,
        // With the history, the import it may hold (the developer reports on it).
        imported_edits: fromOriginal ? null : source.imported_edits,
      });
      await setPositions(
        tx,
        siblings.toSpliced(index + 1, 0, copy!).map((v) => v.id),
      );
      if (!fromOriginal) {
        await tx.query(sql`
          INSERT INTO history_entries (version_id, seq, created_at, label, recipe)
          SELECT ${copy!.id}, seq, created_at, label, recipe FROM history_entries WHERE version_id = ${id}`);
      } else {
        // From the original: what a new upload starts with (lens correction when the file
        // has its data), now rather than after its first render, which the developer
        // opening it right away would miss. Its auto-tunes run when it's rendered (or opened).
        const photo = await photos(tx).findOne({ id: photo_id });
        const recipe = photo?.exif && defaultRecipe(photo.exif, lensfun());
        if (recipe) {
          await historyEntries(tx).insert({ version_id: copy!.id, seq: 1, label: AUTO_RECIPE_LABEL, recipe });
          await versions(tx).update({ id: copy!.id }, { history_end: 1 });
        }
      }
      return copy!;
    });
    renderQueue.enqueue(created.id);
    return reply.code(201).send(await versionDetail(user.id, created.id));
  });

  /** Move a version to `position` (0-based) among its photo's versions. */
  app.post('/api/versions/:id/move', { config: { mcp: agents('move_version') } }, async (request) => {
    const user = currentUser(request);
    const { id } = Id.parse(request.params);
    const { position } = z.object({ position: z.number().int().min(0) }).parse(request.body);
    const { photo_id } = await findVersion(user.id, id);
    await db.tx(async (tx) => {
      const ids = (
        (await tx.query(sql`
          SELECT id FROM versions WHERE photo_id = ${photo_id} ORDER BY position, id FOR UPDATE`)) as Pick<
          Versions,
          'id'
        >[]
      ).map((v) => v.id);
      const others = ids.filter((v) => v !== id);
      await setPositions(tx, others.toSpliced(Math.min(position, others.length), 0, id));
    });
    return versionDetail(user.id, id);
  });

  /**
   * Apply a batch of history changes (see `HistoryOp`) in one transaction. The client
   * sends everything it has queued at once, so a batch also works with `keepalive`
   * while the page unloads. Previews are re-rendered in the background.
   */
  app.post('/api/versions/:id/history', { config: { mcp: agents('undo', 'redo') } }, async (request) => {
    const user = currentUser(request);
    const { id } = Id.parse(request.params);
    const change = HistoryChange.parse(request.body);
    await db.tx((tx) => applyHistoryChange(tx, user.id, id, change));
    renderQueue.enqueue(id);
    return versionDetail(user.id, id);
  });

  /**
   * The current recipe of each version (for editing them all from the library): the
   * history entry at `history_end`, or the recipe a new image starts with. Versions that
   * aren't found are left out. New uploads whose file hasn't been read yet are listed in
   * `notReady` instead: their starting recipe (lens correction) isn't known, and the
   * render queue only records it while their history is empty.
   */
  app.post(
    '/api/versions/recipes',
    {
      config: {
        mcp: agents(
          'set_module',
          'set_mask',
          'apply_preset',
          'apply_style',
          'copy_edits',
          'auto_tune',
          'set_crop',
          'reset_edits',
        ),
      },
    },
    async (request) => {
      const user = currentUser(request);
      const { ids } = Ids.parse(request.body);
      const rows = (await db.query(sql`
      SELECT v.id, v.history_end, v.revision, v.render_status, h.recipe, p.exif, v.imported_edits IS NOT NULL AS imports,
        NOT EXISTS (SELECT 1 FROM history_entries e WHERE e.version_id = v.id) AS no_history
      FROM ${VERSIONS_FROM}
      LEFT JOIN history_entries h ON h.version_id = v.id AND h.seq = v.history_end
      WHERE v.id = ANY(${ids}) AND p.owner_id = ${user.id} AND v.trashed_at IS NULL`)) as (Pick<
        Versions,
        'id' | 'history_end' | 'revision' | 'render_status'
      > &
        Pick<HistoryEntries, 'recipe'> &
        Pick<Photos, 'exif'> & { no_history: boolean; imports: boolean })[];
      // Without history, a version starts from the recipe for its file, which needs its
      // metadata: not known yet for a new upload. Undone to the original, it's the default.
      // Nor, for one imported with edits from another application, until its first render
      // records the import (`startingHistory`).
      const notReady = (r: (typeof rows)[number]) =>
        r.no_history && (r.imports || (!r.exif && r.render_status === 'pending'));
      return {
        versions: rows
          .filter((r) => !notReady(r))
          .map((r) => ({
            id: r.id,
            historyEnd: r.history_end,
            revision: r.revision,
            recipe: r.recipe
              ? normalizeEditParams(r.recipe)
              : r.no_history
                ? defaultRecipe(r.exif ?? {}, lensfun())
                : originalRecipe(r.exif),
            // What the recipe may hold (`forPhoto`).
            imageFormat: r.exif?.imageFormat ?? null,
          })),
        notReady: rows.filter(notReady).map((r) => r.id),
      };
    },
  );

  /**
   * History changes to several versions, in one transaction. A version that changed
   * since the client read it (`baseRevision`) is left alone and listed in `conflicts`,
   * so the client can read it again and retry; the others are applied.
   */
  app.post(
    '/api/versions/history',
    {
      config: {
        mcp: agents(
          'set_module',
          'set_mask',
          'apply_preset',
          'apply_style',
          'copy_edits',
          'auto_tune',
          'set_crop',
          'reset_edits',
        ),
      },
    },
    async (request) => {
      const user = currentUser(request);
      const { changes } = BatchHistoryChange.parse(request.body);
      const { applied, conflicts } = await db.tx(async (tx) => {
        const applied: { id: string; historyEnd: number; revision: number }[] = [];
        const conflicts: string[] = [];
        // In a fixed order, so concurrent batches lock rows the same way.
        for (const change of changes.toSorted((a, b) => a.id.localeCompare(b.id))) {
          const result = await applyHistoryChange(tx, user.id, change.id, change, { skipConflicts: true });
          if (result) applied.push({ id: change.id, ...result });
          else conflicts.push(change.id);
        }
        return { applied, conflicts };
      });
      for (const { id } of applied) renderQueue.enqueue(id);
      return { applied, conflicts };
    },
  );

  app.post(
    '/api/versions/:id/rerender',
    { config: { mcp: notForAgents('a failed render is retried by the queue itself') } },
    async (request) => {
      const user = currentUser(request);
      const { id } = Id.parse(request.params);
      await findVersion(user.id, id);
      await versions(db).update({ id }, { render_status: 'pending', render_error: null });
      renderQueue.enqueue(id);
      return { ok: true };
    },
  );

  // Files, asked for by the hundred when the grid scrolls: not rate limited.
  app.get(
    '/api/versions/:id/render/:size',
    { config: { mcp: agents('view_photo'), rateLimit: false } },
    async (request, reply) => {
      const { id, size } = Id.extend({ size: z.enum(Object.keys(RENDER_SIZES) as [RenderSize]) }).parse(request.params);
      // Also for the trash page's thumbnails.
      const version = await findVersion(currentUser(request).id, id, { inTrash: true });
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
      const versioned =
        (request.query as Record<string, string>).v === String(version.render_version) &&
        found.format === version.render_format;
      return reply
        .header('content-type', RENDER_FORMATS[found.format].mimeType)
        .header('cache-control', versioned ? 'private, max-age=31536000, immutable' : 'private, no-cache')
        .send(found.file);
    },
  );

  // ── Zoomed-in views (culling loupe) ──────────────────────────────────────

  /**
   * A signal aborted when the client goes away before the reply (the loupe moved on),
   * so that its queued renders are dropped.
   */
  const clientGone = (reply: FastifyReply) => {
    const ac = new AbortController();
    reply.raw.on('close', () => !reply.raw.writableFinished && ac.abort());
    return ac.signal;
  };
  const zoomSource = async (ownerId: string, id: string) => {
    await findVersion(ownerId, id);
    const source = await renderSource(id);
    if (!source) throw notFound('Photo not found');
    return source;
  };
  const zoomFailed = (err: unknown) => {
    if (!(err instanceof ZoomError) || err.reason === 'failed') return err;
    // 499: the client closed the request (nginx's code), so nobody reads it and it isn't logged.
    return err.reason === 'notFound' ? notFound(err.message) : new HttpError(499, err.message);
  };

  /**
   * The zoom levels of a version's current recipe (level 0 is 100 %, each next one half
   * of it), and the key its tiles are cached under (the history revision).
   */
  app.get(
    '/api/versions/:id/zoom',
    { config: { mcp: notForAgents('the loupe’s tiles: agents zoom with view_photo’s region') } },
    async (request, reply) => {
      const { id } = Id.parse(request.params);
      const source = await zoomSource(currentUser(request).id, id);
      const { levels, focus, measured } = await zoom.levels(source, clientGone(reply)).catch((err) => {
        throw zoomFailed(err);
      });
      if (measured) await storeFocus(source.photoId, source.storageKey, measured);
      return { key: String(source.revision), tileSize: ZOOM_TILE, levels, focus } satisfies ZoomInfo;
    },
  );

  /** One tile of a zoom level (`ZOOM_TILE` square, smaller at the right and bottom edges). */
  app.get(
    '/api/versions/:id/zoom/:level/:col/:row',
    {
      config: {
        mcp: notForAgents('the loupe’s tiles: agents zoom with view_photo’s region'),
        rateLimit: RATE_LIMITS.zoomTiles,
      },
    },
    async (request, reply) => {
      const { id, level, col, row } = Id.extend({
        level: z.coerce.number().int().min(0).max(8),
        col: z.coerce.number().int().min(0).max(1000),
        row: z.coerce.number().int().min(0).max(1000),
      }).parse(request.params);
      const source = await zoomSource(currentUser(request).id, id);
      const jpeg = await zoom.tile(source, level, col, row, clientGone(reply)).catch((err) => {
        throw zoomFailed(err);
      });
      const versioned = (request.query as Record<string, string>).k === String(source.revision);
      return reply
        .header('content-type', 'image/jpeg')
        .header('cache-control', versioned ? 'private, max-age=31536000, immutable' : 'private, no-cache')
        .send(Buffer.from(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength));
    },
  );

  // ── Inspecting a version (roadmap 8.17: what agents see to mask it) ──────
  // Renders of the current recipe by the zoom worker (which keeps the photo decoded),
  // in its frame: what the MCP server's mask tools read and draw in.

  const Fraction = z.number().min(0).max(1);
  const Point = z.tuple([Fraction, Fraction]);
  const Rect = z.tuple([Fraction, Fraction, Fraction, Fraction]);
  /** The inspecting routes' options: their rate limit, and the tools that use them. */
  const inspectConfig = (mcp: McpExposure) => ({ config: { rateLimit: RATE_LIMITS.inspect, mcp } });

  /** The current recipe's frame at full size, and how it maps onto the sensor (where shapes live). */
  app.get(
    '/api/versions/:id/frame',
    inspectConfig(agents('set_mask', 'get_mask', 'set_crop')),
    async (request, reply) => {
      const { id } = Id.parse(request.params);
      const source = await zoomSource(currentUser(request).id, id);
      const frame = await zoom.frame(source, clientGone(reply)).catch((err) => {
        throw zoomFailed(err);
      });
      return { revision: source.revision, ...frame } satisfies VersionFrame;
    },
  );

  const InspectOverlay = z.object({
    instance: z.string().max(100),
    part: z.enum(['mask', 'luminance', 'saturation', 'hue', 'red', 'green', 'blue']),
    values: z.boolean(),
  });
  /**
   * A version's focus map on its frame (roadmap 8.9), measured now if it never was (then
   * stored, as the loupe's levels do); null if the photo has none.
   */
  const focusOnFrame = async (source: Awaited<ReturnType<typeof zoomSource>>, reply: FastifyReply) => {
    const { levels, focus, measured } = await zoom.levels(source, clientGone(reply)).catch((err) => {
      throw zoomFailed(err);
    });
    if (measured) await storeFocus(source.photoId, source.storageKey, measured);
    if (!focus) return null;
    const { width, height } = levels[0]!;
    return { view: focusView(focus.map, await focusCells(focus.map), focus.mapping, width, height), width, height };
  };

  /**
   * `source` rendering history step `step` of the version rather than its current one
   * (0: the original, as the developer's step 0 shows it).
   */
  const atStep = async (source: Awaited<ReturnType<typeof zoomSource>>, id: string, step: number) => {
    let params: EditParams;
    if (step === 0) {
      const photo = await photos(db).findOne({ id: source.photoId });
      if (!photo?.exif) throw badRequest('The original isn’t known yet: try again once the photo is rendered');
      params = originalRecipe(photo.exif as never);
    } else {
      const entry = await historyEntries(db).findOne({ version_id: id, seq: step });
      if (!entry) throw notFound(`No step ${step} in this photo’s history`);
      params = normalizeEditParams(entry.recipe);
    }
    return { ...source, params, autoDefaults: false, importedEdits: null };
  };

  const InspectView = z.object({
    size: z.number().int().min(64).max(2048),
    region: Rect.refine(([x0, y0, x1, y1]) => x1 > x0 && y1 > y0, 'An empty region').optional(),
    overlay: InspectOverlay.optional(),
    grid: z.boolean().optional(),
    focus: z.boolean().optional(),
    step: z.number().int().min(0).optional(),
  }) satisfies z.ZodType<InspectViewRequest & { grid?: boolean }>;

  /**
   * A render of the current recipe as JPEG (interactive quality, as the developer shows
   * it), of a region if asked (up to 100 %), with the mask overlay and a grid of the
   * frame's fractions if asked.
   */
  app.post('/api/versions/:id/view', inspectConfig(agents('view_photo')), async (request, reply) => {
    const { id } = Id.parse(request.params);
    const body = InspectView.parse(request.body);
    const current = await zoomSource(currentUser(request).id, id);
    const source = body.step === undefined ? current : await atStep(current, id, body.step);
    const region = body.region ?? null;
    const { rgba, width, height } = await zoom
      .view(source, body.size, region, body.overlay ?? null, clientGone(reply))
      .catch((err) => {
        throw zoomFailed(err);
      });
    if (body.focus) {
      const focus = await focusOnFrame(source, reply);
      if (focus) paintFocus(rgba, width, height, focus.view, region ?? [0, 0, 1, 1]);
    }
    let image = sharp(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength), {
      raw: { width, height, channels: 4 },
    });
    if (body.grid) image = image.composite([{ input: Buffer.from(gridSvg(width, height, region ?? [0, 0, 1, 1])) }]);
    const jpeg = await image.removeAlpha().jpeg({ quality: 85 }).toBuffer();
    return reply.header('content-type', 'image/jpeg').header('cache-control', 'private, no-cache').send(jpeg);
  });

  const Area = z.union([
    z.object({ name: z.string().max(100).optional(), rect: Rect }),
    z.object({
      name: z.string().max(100).optional(),
      ellipse: z.object({ center: Point, size: z.tuple([Fraction, Fraction]), rotation: z.number().optional() }),
    }),
    z.object({ name: z.string().max(100).optional(), polygon: z.array(Point).min(3).max(200) }),
  ]);
  const MeasureRequest = z.object({
    instance: z.string().max(100),
    areas: z.array(Area).max(10),
  }) satisfies z.ZodType<MaskMeasureRequest>;

  const OutputRequest = z.object({ areas: z.array(Area).max(10).default([]) });

  /** The final image's tones and clipping (its render, as displayed), in areas of the frame. */
  app.post('/api/versions/:id/output', inspectConfig(agents('measure_photo')), async (request, reply) => {
    const { id } = Id.parse(request.params);
    const { areas } = OutputRequest.parse(request.body ?? {});
    const source = await zoomSource(currentUser(request).id, id);
    const { rgba, width, height } = await zoom.view(source, 1024, null, null, clientGone(reply)).catch((err) => {
      throw zoomFailed(err);
    });
    return { revision: source.revision, areas: outputMeasures(rgba, width, height, areas) } satisfies OutputMeasures;
  });

  const SharpnessRequest = z.object({ areas: z.array(Area).max(10).default([]) });

  /** How sharp areas of a version's frame are (its focus map): the whole frame if none. */
  app.post('/api/versions/:id/sharpness', inspectConfig(agents('sharpness')), async (request, reply) => {
    const { id } = Id.parse(request.params);
    const { areas } = SharpnessRequest.parse(request.body ?? {});
    const source = await zoomSource(currentUser(request).id, id);
    const focus = await focusOnFrame(source, reply);
    if (!focus) throw notFound('No focus map for this photo');
    return {
      revision: source.revision,
      areas: sharpnessOf(focus.view, areas, focus.width / focus.height),
    } satisfies VersionSharpness;
  });

  /** What a maskable instance's mask ranges measure on its input, in areas of the frame. */
  app.post('/api/versions/:id/measure', inspectConfig(agents('measure_photo')), async (request, reply) => {
    const { id } = Id.parse(request.params);
    const { instance, areas } = MeasureRequest.parse(request.body);
    const source = await zoomSource(currentUser(request).id, id);
    const measured = await zoom.measure(source, 1024, instance, areas, clientGone(reply)).catch((err) => {
      throw zoomFailed(err);
    });
    return { revision: source.revision, areas: measured } satisfies MaskMeasures;
  });

  // ── Photos (original files) ───────────────────────────────────────────────

  /**
   * Which of these files the user has: in the library, only in the trash, or deleted for
   * good. By SHA-256 (`hashes`), or before hashing them by name, size and modification
   * time (`files`, as the upload recorded them: files imported before that aren't found,
   * and a file deleted for good is only known by its hash). An import asks before
   * sending them; the upload checks again.
   */
  app.post(
    '/api/photos/check',
    { config: { mcp: notForAgents('imports are files, sent from the browser, not tool calls') } },
    async (request) => {
      const { hashes = [], files = [] } = z
        .object({
          hashes: z.array(Sha256).max(1000).optional(),
          files: z
            .array(z.object({ name: z.string().max(1000), size: z.number().int().min(0), modified: z.number().int() }))
            .max(5000)
            .optional(),
        })
        .refine((b) => b.hashes?.length || b.files?.length, 'Nothing to check')
        .parse(request.body);
      const user = currentUser(request);
      const rows = hashes.length
        ? ((await db.query(sql`
          SELECT p.sha256, p.original_filename AS filename,
            EXISTS (SELECT 1 FROM versions v WHERE v.photo_id = p.id AND v.trashed_at IS NULL) AS in_library
          FROM photos p WHERE p.owner_id = ${user.id} AND p.sha256 = ANY(${hashes})`)) as {
            sha256: string;
            filename: string;
            in_library: boolean;
          }[])
        : [];
      const deleted = hashes.length
        ? ((await db.query(sql`
          SELECT sha256 FROM deleted_originals WHERE owner_id = ${user.id} AND sha256 = ANY(${hashes})`)) as {
            sha256: string;
          }[])
        : [];
      const byName = files.length
        ? ((await db.query(sql`
          SELECT DISTINCT ON (f.i) f.i,
            EXISTS (SELECT 1 FROM versions v WHERE v.photo_id = p.id AND v.trashed_at IS NULL) AS in_library
          FROM jsonb_to_recordset(${JSON.stringify(files.map((f, i) => ({ ...f, i })))}::jsonb)
            AS f(i int, name text, size bigint, modified bigint)
          JOIN photos p ON p.owner_id = ${user.id} AND p.original_filename = f.name AND p.file_size = f.size
            AND p.file_modified_at = 'epoch'::timestamptz + f.modified * interval '1 millisecond'
          ORDER BY f.i, in_library DESC`)) as { i: number; in_library: boolean }[])
        : [];
      const known = new Set(rows.map((r) => r.sha256));
      return {
        files: [
          ...rows.map((r) => ({
            sha256: r.sha256,
            status: r.in_library ? ('library' as const) : ('trash' as const),
            filename: r.filename,
          })),
          ...deleted.filter((d) => !known.has(d.sha256)).map((d) => ({ sha256: d.sha256, status: 'deleted' as const })),
        ],
        /** By index in `files`: those found. */
        named: byName.map((r) => ({ index: r.i, status: r.in_library ? ('library' as const) : ('trash' as const) })),
      };
    },
  );

  /**
   * Upload one or more RAW files (multipart/form-data, field name `files`). Each gets one
   * version, marked with `import` (the client's id for this import) when given. A file
   * deleted before (for good, or only in the trash) is skipped unless `allowDeleted`.
   */
  app.post(
    '/api/photos',
    { config: { mcp: notForAgents('imports are files, sent from the browser, not tool calls') } },
    async (request, reply) => {
      const user = currentUser(request);
      const query = z
        .object({
          import: z.uuid().optional(),
          allowDeleted: z.enum(['true', 'false']).optional(),
          /** The file's modification time (ms since the epoch), as the browser saw it. */
          modified: z.coerce.number().int().optional(),
        })
        .parse(request.query);
      const importId = query.import ?? null;
      // When it began, for the library's list of imports (its versions are counted there).
      if (importId)
        await db.query(sql`INSERT INTO imports (owner_id, id) VALUES (${user.id}, ${importId}) ON CONFLICT DO NOTHING`);
      const created: Photo[] = [];
      const skipped: { filename: string; kind: SkipKind; reason: string }[] = [];

      for await (const part of request.files()) {
        const filename = path.basename(part.filename || 'unnamed');
        const result = await ingestFile(user.id, filename, part.file, {
          allowDeleted: query.allowDeleted === 'true',
          version: { import_id: importId },
          modifiedAt: query.modified === undefined ? null : new Date(query.modified),
        });
        const taken = await versionFor(result, filename, { import_id: importId });
        if ('skipped' in taken) {
          skipped.push(taken.skipped);
          continue;
        }
        created.push(versionDto(await findVersion(user.id, taken.versionId)));
        renderQueue.enqueue(taken.versionId);
      }
      return reply.code(created.length ? 201 : 200).send({ created, skipped });
    },
  );

  app.get(
    '/api/photos/:id/original',
    {
      config: {
        mcp: notForAgents('original files, for the browser’s developer: agents see renders'),
        rateLimit: false,
      },
    },
    async (request, reply) => {
      const { id } = Id.parse(request.params);
      return sendOriginal(reply, await photos(db).findOne({ id, owner_id: currentUser(request).id }));
    },
  );

  // By its hash: what multiple exposures refer to another photo by.
  app.get(
    '/api/originals/:sha256',
    {
      config: {
        mcp: notForAgents('original files, for the browser’s developer: agents see renders'),
        rateLimit: false,
      },
    },
    async (request, reply) => {
      const sha256 = Sha256.parse((request.params as { sha256: string }).sha256);
      return sendOriginal(reply, await photos(db).findOne({ sha256, owner_id: currentUser(request).id }));
    },
  );

  async function sendOriginal(reply: FastifyReply, photo: Photos | null) {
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
}

type SQLColumn = 'camera_model' | 'lens';

/**
 * Apply history ops (see `HistoryOp`) to one version, inside `tx`, and mark it for
 * re-rendering. A missing version or a `baseRevision` mismatch throws, or with
 * `skipConflicts` returns null and changes nothing.
 */
export async function applyHistoryChange(
  tx: Queryable,
  ownerId: string,
  id: string,
  { ops, baseRevision }: HistoryChange,
  { skipConflicts = false } = {},
): Promise<{ historyEnd: number; revision: number } | null> {
  const [current] = (await tx.query(sql`
    SELECT v.history_end, v.revision,
      (SELECT coalesce(max(seq), 0)::int FROM history_entries h WHERE h.version_id = v.id) AS count
    FROM ${VERSIONS_FROM}
    WHERE v.id = ${id} AND p.owner_id = ${ownerId} AND v.trashed_at IS NULL FOR UPDATE OF v`)) as (Pick<
    Versions,
    'history_end' | 'revision'
  > & {
    count: number;
  })[];
  if (!current) {
    if (skipConflicts) return null;
    throw notFound('Photo not found');
  }
  if (baseRevision !== undefined && baseRevision !== current.revision) {
    if (skipConflicts) return null;
    throw conflict('This version changed elsewhere — reload');
  }
  let { count, history_end: end } = current;
  for (const op of ops) {
    if (op.type === 'splice') {
      if (op.from > count + 1) throw badRequest(`Cannot splice history at ${op.from}: it has ${count} entries`);
      await tx.query(sql`DELETE FROM history_entries WHERE version_id = ${id} AND seq >= ${op.from}`);
      if (op.entries.length) {
        await historyEntries(tx).insert(
          ...op.entries.map((e, i) => ({
            version_id: id,
            seq: op.from + i,
            label: e.label,
            recipe: normalizeEditParams(e.recipe),
            ...(e.createdAt && { created_at: e.createdAt }),
          })),
        );
      }
      count = op.from - 1 + op.entries.length;
    }
    if (op.end > count) throw badRequest(`History has no entry ${op.end}`);
    end = op.end;
  }
  const revision = current.revision + 1;
  // The entry a new upload starts with (`AUTO_RECIPE_LABEL`) isn't an edit.
  const [first] = end === 1 ? await historyEntries(tx).find({ version_id: id, seq: 1 }).select('label').all() : [];
  const edited = end > 1 || (end === 1 && !AUTO_RECIPE_LABELS.includes(first?.label ?? ''));
  await versions(tx).update(
    { id },
    { history_end: end, edited, revision, edited_at: new Date(), render_status: 'pending', updated_at: new Date() },
  );
  return { historyEnd: end, revision };
}

/** Number versions 0, 1, 2… in the given order. */
async function setPositions(tx: Queryable, ids: string[]) {
  await tx.query(sql`
    UPDATE versions v SET position = o.ordinality - 1
    FROM unnest(${ids}::uuid[]) WITH ORDINALITY AS o(id, ordinality)
    WHERE v.id = o.id AND v.position <> o.ordinality - 1`);
}
