import {
  type BulkPatch,
  COLOR_LABELS,
  type Facets,
  type PhotoPatch,
  type Target as ApiTarget,
  type VersionListRequest,
  type VersionPage,
  type VersionPosition,
} from '@rawtisserie/api';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AUTO_RECIPE_LABEL,
  AUTO_RECIPE_LABELS,
  defaultRecipe,
  normalizeEditParams,
  originalRecipe,
} from '@rawtisserie/pipeline';
import { lensfun } from '@rawtisserie/pipeline/node';
import { currentUser, requireUser } from '../auth/routes.ts';
import { db, historyEntries, photos, sql, versions } from '../db.ts';
import type { Queryable } from '@databases/pg';
import { badRequest, conflict, notFound } from '../errors.ts';
import type HistoryEntries from '../__generated__/history_entries.ts';
import type Photos from '../__generated__/photos.ts';
import type Versions from '../__generated__/versions.ts';
import type { RenderQueue } from '../render/queue.ts';
import type { ZoomRenderer } from '../render/zoom.ts';
import { VERSIONS_FROM, VERSION_COLUMNS, type VersionRow, versionDetailDto, versionDto } from './dto.ts';
import { facetsOf, listPage as libraryPage, positionOf, sendRender } from './library.ts';
import {
  type Fits,
  Kept,
  ListRequest,
  PhotoFilters,
  PhotoListQuery,
  orderBy,
  Target,
  listClause,
  parseLibraryQuery,
  parseListQuery,
  targetClause,
} from './query.ts';

type ListQuery = z.infer<typeof PhotoListQuery>;
type _SentList = Fits<VersionListRequest, z.input<typeof ListRequest>>;
import { RENDER_SIZES, type RenderSize } from './storage.ts';
import { Tag, keepingEmptied } from './tags.ts';
import { MAX_COUNT, checkCount } from '../limits.ts';
import { agents, notForAgents } from '../mcp/exposure.ts';
import { originalRoutes } from './originals.ts';
import { viewRoutes } from './views.ts';

export const Id = z.object({ id: z.uuid() });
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

/** The curation a change per version sets (`curate.ts`, agents' `curate_batch`). */
export const CurationFields = VersionPatch.pick({ rating: true, flag: true, colorLabel: true }).extend({
  addTags: z.array(Tag).optional().describe('Tags to add: paths, levels separated by "|"'),
  removeTags: z.array(Tag).optional().describe('Tags to remove'),
});

/**
 * What a bulk change sets on the versions of a `Target` (agents' `curate_photos` takes the
 * same): their curation, and corrections of their photos' metadata that hold for a whole
 * shoot (a manual lens, an artist), each photo changed once. Not the capture time nor the
 * exposure, which differ from shot to shot.
 */
export const BulkPatchFields = CurationFields.extend(
  VersionPatch.pick({
    cameraMake: true,
    cameraModel: true,
    lens: true,
    focalLength: true,
    fNumber: true,
    gpsLatitude: true,
    gpsLongitude: true,
    artist: true,
    copyright: true,
  }).shape,
);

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

/** A version of the user's in the library (or, with `inTrash`, in their trash too). */
export async function findVersion(ownerId: string, id: string, { inTrash = false } = {}) {
  const [row] = (await db.query(sql`
    SELECT ${VERSION_COLUMNS} FROM ${VERSIONS_FROM}
    WHERE v.id = ${id} AND p.owner_id = ${ownerId} AND (v.trashed_at IS NULL OR ${inTrash})`)) as VersionRow[];
  if (!row) throw notFound('Photo not found');
  return row;
}

export async function photoRoutes(
  app: FastifyInstance,
  { renderQueue, zoom }: { renderQueue: RenderQueue; zoom: ZoomRenderer },
) {
  app.addHook('preHandler', requireUser);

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

  /** A page of the user's library, the versions kept (`listClause`) listed too. */
  const listPage = async (ownerId: string, q: ListQuery, keep: readonly string[] = []): Promise<VersionPage> =>
    libraryPage({ ownerId }, q, versionDto, { where: await listClause(ownerId, q, keep), keep });

  app.get('/api/versions', { config: { mcp: agents('search_photos') } }, async (request) =>
    listPage(currentUser(request).id, PhotoListQuery.parse(request.query)),
  );

  /** Where a version is in the list the filters and sort make (`VersionPosition`). */
  app.get(
    '/api/versions/position',
    { config: { mcp: notForAgents('the library grid scrolling to a linked photo: agents search by id') } },
    async (request): Promise<VersionPosition> => {
      const q = PhotoListQuery.parse(request.query);
      const { version } = z.object({ version: z.uuid() }).parse(request.query);
      return positionOf({ ownerId: currentUser(request).id }, q, version);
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
  app.get('/api/versions/facets', { config: { mcp: agents('library_overview') } }, async (request): Promise<Facets> =>
    facetsOf({ ownerId: currentUser(request).id }, PhotoFilters.parse(request.query)),
  );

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
   * Rate, flag, label or tag a selection, or correct its photos' metadata. Versions picked
   * by id come back changed; for a filter (it may be thousands), only how many changed. A
   * version counts as changed when it or its photo did.
   */
  app.post('/api/versions/bulk', { config: { mcp: agents('curate_photos') } }, async (request) => {
    const user = currentUser(request);
    const { patch, ...target } = Bulk.parse(request.body);
    const { addTags, removeTags, ...simple } = patch;
    /** `SET` and the condition that it changes something, for a table's columns. */
    const assignments = (columns: Record<string, unknown>) => ({
      sets: [sql`updated_at = now()`, ...Object.entries(columns).map(([k, v]) => sql`${sql.ident(k)} = ${v}`)],
      differs: Object.entries(columns).map(([k, v]) => sql`${sql.ident(k)} IS DISTINCT FROM ${v}`),
    });
    // Only the rows it changes are updated and counted (`count`); `unchanged` already were.
    const version = assignments(toColumns<Versions>(simple, VERSION_FIELDS));
    const photo = assignments(toColumns<Photos>(simple, PHOTO_FIELDS));
    if (addTags?.length || removeTags?.length) {
      const tags = sql`ARRAY(
        SELECT DISTINCT t FROM unnest(tags || ${addTags ?? []}::text[]) t
        WHERE t <> ALL(${removeTags ?? []}::text[]) ORDER BY 1)`;
      version.sets.push(sql`tags = ${tags}`);
      version.differs.push(sql`tags IS DISTINCT FROM ${tags}`);
    }
    // A tag taken off may have been its last photo's (`keepingEmptied`).
    const [matched, updated] = await db.tx(async (tx) => {
      // Read once, before anything changes: a filter may be on what the change sets (the lens).
      const targeted = (await tx.query(sql`
        SELECT v.id, v.photo_id FROM ${VERSIONS_FROM} WHERE ${await targetClause(user.id, target)}`)) as {
        id: string;
        photo_id: string;
      }[];
      const ids = targeted.map((r) => r.id);
      const changed = new Set<string>();
      await keepingEmptied(tx, user.id, removeTags ?? [], async () => {
        if (version.differs.length) {
          const rows = await tx.query(sql`
            UPDATE versions SET ${sql.join(version.sets, sql`, `)}
            WHERE id = ANY(${ids}::uuid[]) AND (${sql.join(version.differs, sql` OR `)})
            RETURNING id`);
          for (const r of rows) changed.add(r.id as string);
        }
      });
      if (photo.differs.length) {
        const rows = await tx.query(sql`
          UPDATE photos SET ${sql.join(photo.sets, sql`, `)}
          WHERE id = ANY(${[...new Set(targeted.map((r) => r.photo_id))]}::uuid[])
            AND (${sql.join(photo.differs, sql` OR `)})
          RETURNING id`);
        const photoIds = new Set(rows.map((r) => r.id as string));
        for (const r of targeted) if (photoIds.has(r.photo_id)) changed.add(r.id);
      }
      return [targeted.length, [...changed]] as const;
    });
    const unchanged = matched - updated.length;
    if (!('ids' in target)) return { versions: [], count: updated.length, unchanged };
    const rows = (await db.query(sql`
      SELECT ${VERSION_COLUMNS} FROM ${VERSIONS_FROM} WHERE v.id = ANY(${updated})`)) as VersionRow[];
    return { versions: rows.map(versionDto), count: rows.length, unchanged };
  });

  /** Move versions (a `Target`) to the trash (`trash.ts`): restorable for `TRASH_DAYS`. */
  app.post('/api/versions/delete', { config: { mcp: agents('trash_photos') } }, async (request) => {
    const user = currentUser(request);
    const target = Target.parse(request.body);
    const trashed = await db.query(sql`
      UPDATE versions SET trashed_at = now(), updated_at = now(),
        trashed_via = ${request.actingAgent ? 'agent' : 'app'}, trashed_via_name = ${request.actingAgent}
      WHERE id IN (SELECT v.id FROM ${VERSIONS_FROM} WHERE ${await targetClause(user.id, target)})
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
      const where = await listClause(user.id, query, keep);
      const rows = await db.query(sql`
      SELECT v.id FROM ${VERSIONS_FROM}
      WHERE ${where} AND v.id <> ALL(${except}::uuid[])
      ORDER BY ${orderBy(user.id, query)}`);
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
      return sendRender(reply, version, size, (request.query as Record<string, string>).v);
    },
  );

  viewRoutes(app, { zoom });
  originalRoutes(app, { renderQueue, zoom });
}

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
