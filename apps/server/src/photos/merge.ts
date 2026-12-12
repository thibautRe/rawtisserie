/**
 * Merging a non-RAW image into the RAW file of the same capture (roadmap 8.20): a camera's
 * JPEG, culled and tagged before its RAW was in the library, gives the RAW its curation,
 * then goes to the trash. Checked both ways: the source is an image (JPEG, PNG, TIFF,
 * WebP), the target a RAW file from the same camera captured within a second; anything
 * else is refused rather than merged. Pairs are given, or found by capture (the names,
 * without a date prefix, tell apart several shots of the same second).
 */
import {
  IMAGE_FORMATS,
  type MergeChanges,
  type MergeRequest,
  type MergeResult,
  type MergeSide,
  type MergedPair,
  fileFormat,
} from '@rawtisserie/api';
import type { Queryable } from '@databases/pg';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { currentUser, requireUser } from '../auth/routes.ts';
import { db, sql } from '../db.ts';
import { badRequest } from '../errors.ts';
import { agents } from '../mcp/exposure.ts';
import { VERSIONS_FROM } from './dto.ts';
import { FILE_FORMAT, type Fits, Target, targetClause } from './query.ts';
import { SEPARATOR, Tag } from './tags.ts';

/** The most pairs in one merge. */
export const MAX_MERGE = 500;
/** How far apart the two files' capture times may be. */
const SAME_CAPTURE_MS = 1000;

const MergeBody = z
  .object({
    pairs: z
      .array(z.object({ source: z.uuid(), target: z.uuid() }))
      .min(1)
      .max(MAX_MERGE)
      .optional(),
    find: Target.optional(),
    leaveTags: z.array(Tag).max(100).optional(),
    dryRun: z.boolean().optional(),
  })
  .refine((b) => !!b.pairs !== !!b.find, 'Give either pairs or find');
type _SentMerge = Fits<MergeRequest, z.input<typeof MergeBody>>;

/** A version with what a merge reads of it and its photo. */
interface Side {
  id: string;
  photoId: string;
  filename: string;
  capturedAt: Date | null;
  cameraMake: string | null;
  cameraModel: string | null;
  renderStatus: string;
  rating: number;
  flag: string | null;
  colorLabel: string | null;
  tags: string[];
  title: string | null;
  description: string | null;
  collectionId: string | null;
  edited: boolean;
  position: number;
}

const SIDE_COLUMNS = sql`v.id, v.photo_id AS "photoId", p.original_filename AS filename,
  p.captured_at AS "capturedAt", p.camera_make AS "cameraMake", p.camera_model AS "cameraModel",
  v.render_status AS "renderStatus", v.rating, v.flag, v.color_label AS "colorLabel", v.tags, v.title,
  v.description, p.collection_id AS "collectionId", v.edited, v.position`;

const told = (s: Side): MergeSide => ({ id: s.id, filename: s.filename });
const isImage = (s: Side) => IMAGE_FORMATS.includes(fileFormat(s.filename));

/**
 * A file's name without its extension nor a date in front (`20240709_SWE02605.JPG` and
 * `SWE02605.ARW` are both `swe02605`), lower case.
 */
export function bareStem(filename: string): string {
  return filename
    .replace(/\.[^.]*$/, '')
    .replace(/^(\d{8}|\d{4}-\d{2}-\d{2})[ _-]+/, '')
    .toLowerCase();
}

const sameText = (a: string | null, b: string | null) => !a || !b || a.trim().toLowerCase() === b.trim().toLowerCase();
const sameCamera = (a: Side, b: Side) => sameText(a.cameraMake, b.cameraMake) && sameText(a.cameraModel, b.cameraModel);
const sameCapture = (a: Side, b: Side) =>
  !!a.capturedAt && !!b.capturedAt && Math.abs(a.capturedAt.getTime() - b.capturedAt.getTime()) <= SAME_CAPTURE_MS;

/** Why a capture time isn't known: not read yet (its first render), or there's none in the file. */
const noCaptureTime = (s: Side) =>
  s.renderStatus === 'pending'
    ? `${s.filename} isn't read yet (its first render is running): try again once it's rendered`
    : `${s.filename} has no capture time`;

/** Why `source` can't be merged into `target`, or null when it can. */
export function refusal(source: Side, target: Side): string | null {
  if (source.id === target.id || source.photoId === target.photoId) return 'They are versions of the same photo';
  if (!isImage(source)) return `${source.filename} is a RAW file: only an image (a JPEG…) is merged into its RAW`;
  if (isImage(target)) return `${target.filename} isn't a RAW file`;
  if (!source.capturedAt) return noCaptureTime(source);
  if (!target.capturedAt) return noCaptureTime(target);
  if (!sameCamera(source, target))
    return `Not the same camera: ${[source.cameraMake, source.cameraModel].join(' ')} and ${[target.cameraMake, target.cameraModel].join(' ')}`;
  if (!sameCapture(source, target))
    return `Not the same capture: ${source.capturedAt.toISOString()} and ${target.capturedAt.toISOString()}`;
  return null;
}

/** Whether `tag` is one of `leave`, or under one. */
const left = (tag: string, leave: readonly string[]) =>
  leave.some(
    (l) => tag.toLowerCase() === l.toLowerCase() || tag.toLowerCase().startsWith(`${l.toLowerCase()}${SEPARATOR}`),
  );

/**
 * What merging `source` into `target` sets on it: tags together (but those left), the
 * higher rating, and the label, flag, title and description it lacks; its photo goes to
 * the source's collection.
 */
export function mergeChanges(source: Side, target: Side, leaveTags: readonly string[]): MergeChanges {
  const changes: MergeChanges = {};
  const addTags = source.tags.filter((t) => !target.tags.includes(t) && !left(t, leaveTags));
  if (addTags.length) changes.addTags = addTags;
  if (source.rating > target.rating) changes.rating = source.rating;
  if (source.colorLabel && !target.colorLabel) changes.colorLabel = source.colorLabel;
  if (source.flag && !target.flag) changes.flag = source.flag;
  if (source.title && !target.title) changes.title = source.title;
  if (source.description && !target.description) changes.description = source.description;
  if (source.collectionId && source.collectionId !== target.collectionId) changes.collectionId = source.collectionId;
  return changes;
}

/** The owner's versions in the library among `ids`. */
async function sides(tx: Queryable, ownerId: string, ids: string[]): Promise<Map<string, Side>> {
  const rows = (await tx.query(sql`
    SELECT ${SIDE_COLUMNS} FROM ${VERSIONS_FROM}
    WHERE p.owner_id = ${ownerId} AND v.trashed_at IS NULL AND v.id = ANY(${ids}::uuid[])`)) as Side[];
  return new Map(rows.map((r) => [r.id, r]));
}

/**
 * Each source's counterpart: the RAW files of its camera captured within a second of it;
 * among several, those of its name. Sources without one (or with several) are `unpaired`.
 */
async function findPairs(tx: Queryable, ownerId: string, sources: Side[]) {
  const pairs: { source: Side; target: Side }[] = [];
  const unpaired: MergeResult['unpaired'] = [];
  const dated = sources.filter((s) => s.capturedAt);
  const stems = [...new Set(sources.map((s) => bareStem(s.filename)))];
  // Candidates: the owner's RAW files captured within a second of a source, or named as one.
  const raws = sql`NOT (${FILE_FORMAT} = ANY(${IMAGE_FORMATS}::text[]))`;
  const byTime = dated.length
    ? sql`EXISTS (
        SELECT 1 FROM unnest(${dated.map((s) => s.capturedAt!.toISOString())}::timestamptz[]) t(at)
        WHERE p.captured_at BETWEEN t.at - ${SAME_CAPTURE_MS} * interval '1 millisecond'
          AND t.at + ${SAME_CAPTURE_MS} * interval '1 millisecond')`
    : sql`false`;
  const byName = sql`lower(regexp_replace(regexp_replace(p.original_filename, '\\.[^.]*$', ''),
    '^([0-9]{8}|[0-9]{4}-[0-9]{2}-[0-9]{2})[ _-]+', '')) = ANY(${stems}::text[])`;
  const candidates = (await tx.query(sql`
    SELECT ${SIDE_COLUMNS} FROM ${VERSIONS_FROM}
    WHERE p.owner_id = ${ownerId} AND v.trashed_at IS NULL AND ${raws} AND (${byTime} OR ${byName})
    ORDER BY v.position, v.id`)) as Side[];

  for (const source of sources) {
    if (!isImage(source)) {
      unpaired.push({ source: told(source), reason: `${source.filename} is a RAW file already` });
      continue;
    }
    if (!source.capturedAt) {
      unpaired.push({ source: told(source), reason: noCaptureTime(source) });
      continue;
    }
    const stem = bareStem(source.filename);
    const named = candidates.filter((c) => bareStem(c.filename) === stem);
    let found = candidates.filter(
      (c) => c.photoId !== source.photoId && sameCapture(source, c) && sameCamera(source, c),
    );
    // Several photos of that second (a burst): the one of its name.
    const photosOf = (list: Side[]) => new Set(list.map((c) => c.photoId));
    if (photosOf(found).size > 1) {
      const narrowed = found.filter((c) => bareStem(c.filename) === stem);
      if (photosOf(narrowed).size !== 1) {
        unpaired.push({
          source: told(source),
          reason: 'Several RAW files of the same camera were captured within a second of it',
          candidates: [...new Map(found.map((c) => [c.photoId, told(c)])).values()],
        });
        continue;
      }
      found = narrowed;
    }
    if (!found.length) {
      const notRead = named.find((c) => !c.capturedAt);
      const other = named.find((c) => c.capturedAt);
      unpaired.push({
        source: told(source),
        reason: notRead
          ? noCaptureTime(notRead)
          : other
            ? `${other.filename} has its name but was captured ${other.capturedAt!.toISOString()}, not ${source.capturedAt.toISOString()} (a camera's counter repeats)`
            : 'No RAW file of the same capture in the library',
      });
      continue;
    }
    // Its photo's first version (they're in position order).
    pairs.push({ source, target: found[0]! });
  }
  return { pairs, unpaired };
}

/** Merge (or, `dryRun`, say what merging would do), inside `tx`. */
export async function merge(
  tx: Queryable,
  ownerId: string,
  body: z.infer<typeof MergeBody>,
  agent: string | null,
): Promise<MergeResult> {
  const leaveTags = body.leaveTags ?? [];
  let pairs: { source: Side; target: Side }[] = [];
  const refused: MergeResult['refused'] = [];
  let unpaired: MergeResult['unpaired'] = [];
  if (body.pairs) {
    const found = await sides(
      tx,
      ownerId,
      body.pairs.flatMap((p) => [p.source, p.target]),
    );
    for (const p of body.pairs) {
      const [source, target] = [found.get(p.source), found.get(p.target)];
      if (!source || !target) {
        const missing = !source ? p.source : p.target;
        refused.push({
          source: source ? told(source) : { id: p.source, filename: '?' },
          ...(target && { target: told(target) }),
          reason: `No version ${missing} in the library`,
        });
        continue;
      }
      pairs.push({ source, target });
    }
  } else {
    const ids = (await tx.query(sql`
      SELECT v.id FROM ${VERSIONS_FROM} WHERE ${await targetClause(ownerId, body.find!)} LIMIT ${MAX_MERGE + 1}`)) as {
      id: string;
    }[];
    if (ids.length > MAX_MERGE) throw badRequest(`At most ${MAX_MERGE} sources at once (narrow the filters)`);
    const found = await sides(
      tx,
      ownerId,
      ids.map((r) => r.id),
    );
    ({ pairs, unpaired } = await findPairs(tx, ownerId, [...found.values()]));
  }

  // Each checked, and each version in one pair only.
  const uses = new Map<string, number>();
  for (const { source, target } of pairs)
    for (const id of [source.id, target.id]) uses.set(id, (uses.get(id) ?? 0) + 1);
  const ok: { source: Side; target: Side }[] = [];
  for (const pair of pairs) {
    const twice = [pair.source, pair.target].find((s) => uses.get(s.id)! > 1);
    const reason = twice ? `${twice.filename} is in several pairs` : refusal(pair.source, pair.target);
    if (!reason) ok.push(pair);
    else if (body.find && twice)
      unpaired.push({ source: told(pair.source), reason: `${pair.target.filename} would take several images` });
    else refused.push({ source: told(pair.source), target: told(pair.target), reason });
  }

  const merged: MergedPair[] = ok.map(({ source, target }) => ({
    source: told(source),
    target: told(target),
    changes: mergeChanges(source, target, leaveTags),
    sourceEdited: source.edited,
  }));
  const applied = !body.dryRun && !refused.length && merged.length > 0;
  if (applied) {
    for (const [i, { source, target }] of ok.entries()) {
      const c = merged[i]!.changes;
      await tx.query(sql`
        UPDATE versions SET updated_at = now(),
          tags = ARRAY(SELECT DISTINCT t FROM unnest(tags || ${c.addTags ?? []}::text[]) t ORDER BY 1),
          rating = greatest(rating, ${c.rating ?? 0}),
          color_label = coalesce(color_label, ${c.colorLabel ?? null}),
          flag = coalesce(flag, ${c.flag ?? null}),
          title = coalesce(title, ${c.title ?? null}),
          description = coalesce(description, ${c.description ?? null}),
          merge_from = NULL
        WHERE id = ${target.id}`);
      if (c.collectionId)
        await tx.query(sql`UPDATE photos SET collection_id = ${c.collectionId} WHERE id = ${target.photoId}`);
      await tx.query(sql`
        UPDATE versions SET trashed_at = now(), updated_at = now(),
          trashed_via = ${agent ? 'agent' : 'app'}, trashed_via_name = ${agent}
        WHERE id = ${source.id}`);
    }
  }
  return { dryRun: !!body.dryRun, applied, pairs: merged, refused, unpaired };
}

export async function mergeRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireUser);

  app.post(
    '/api/versions/merge',
    { config: { mcp: agents('merge_photos', 'finish_import') } },
    async (request): Promise<MergeResult> => {
      const body = MergeBody.parse(request.body);
      const user = currentUser(request);
      return db.tx((tx) => merge(tx, user.id, body, request.actingAgent));
    },
  );
}
