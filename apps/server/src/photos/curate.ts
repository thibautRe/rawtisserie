/**
 * A change per version in one step (roadmap 8.20, asked in #7): each entry rates, flags,
 * labels or tags one version, found by id or by its file's name, in order and all or
 * nothing, with a dry run. `/api/versions/bulk` sets the same on many versions at once.
 */
import type {
  CurateBatch,
  CurateBatchResult,
  CurateCandidate,
  CurateChanges,
  CurateEntryResult,
  CurateTarget,
} from '@rawtisserie/api';
import type { Queryable, SQLQuery } from '@databases/pg';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { currentUser, requireUser } from '../auth/routes.ts';
import { db, sql } from '../db.ts';
import { agents } from '../mcp/exposure.ts';
import { VERSIONS_FROM } from './dto.ts';
import { type Fits, STEM } from './query.ts';
import { BulkPatchFields } from './routes.ts';
import { keepingEmptied } from './tags.ts';
import type Versions from '../__generated__/versions.ts';

/** The most entries in one batch. */
export const MAX_CURATE = 1000;
/** Versions listed for a file name that means several. */
const MAX_CANDIDATES = 10;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const CurateTargetSchema = z.union([
  z.object({ id: z.uuid() }).strict(),
  z
    .object({
      file: z
        .string()
        .trim()
        .min(1)
        .max(500)
        .describe('The file name, with or without its extension (case ignored): "SWE00788.ARW" or "SWE00788"'),
      captured: z
        .string()
        .refine((s) => DATE.test(s) || !Number.isNaN(Date.parse(s)), 'A date (2024-07-09) or an ISO date-time')
        .optional()
        .describe(
          'When the name repeats: the capture day (2024-07-09, UTC as capturedAt gives it) or time (ISO, to the second)',
        ),
    })
    .strict(),
]);

export const CurateEntrySchema = BulkPatchFields.extend({ target: CurateTargetSchema });

const CurateBody = z.object({
  entries: z.array(CurateEntrySchema).min(1).max(MAX_CURATE),
  dryRun: z.boolean().optional(),
});
type _SentCurate = Fits<CurateBatch, z.input<typeof CurateBody>>;

type Row = Pick<Versions, 'id' | 'rating' | 'flag' | 'color_label' | 'tags'> & { filename: string };

const ROW_COLUMNS = sql`v.id, v.rating, v.flag, v.color_label, v.tags, p.original_filename AS filename`;

/** The versions a target means (a file name may mean several, or none). */
async function resolve(
  tx: Queryable,
  userId: string,
  target: CurateTarget,
): Promise<{ row: Row } | { problem: string; candidates?: CurateCandidate[] }> {
  const mine = sql`p.owner_id = ${userId} AND v.trashed_at IS NULL`;
  if ('id' in target) {
    const [row] = (await tx.query(sql`
      SELECT ${ROW_COLUMNS} FROM ${VERSIONS_FROM} WHERE ${mine} AND v.id = ${target.id} FOR UPDATE OF v`)) as Row[];
    return row ? { row } : { problem: 'No such version in the library (it may be in the trash)' };
  }
  const name = target.file.toLowerCase();
  const conditions = [mine, sql`(lower(p.original_filename) = ${name} OR lower(${STEM}) = ${name})`];
  if (target.captured && DATE.test(target.captured))
    conditions.push(sql`p.captured_at >= ${target.captured}::date AND p.captured_at < ${target.captured}::date + 1`);
  else if (target.captured) {
    const at = new Date(target.captured);
    conditions.push(sql`abs(extract(epoch FROM p.captured_at - ${at})) < 1`);
  }
  const found = (await tx.query(sql`
    SELECT ${ROW_COLUMNS}, p.captured_at, v.name AS version_name FROM ${VERSIONS_FROM}
    WHERE ${sql.join(conditions, sql` AND `)}
    ORDER BY p.captured_at NULLS LAST, p.original_filename, v.position, v.id
    LIMIT ${MAX_CANDIDATES + 1}`)) as (Row & { captured_at: Date | null; version_name: string | null })[];
  if (found.length === 1) {
    const [row] = (await tx.query(sql`
      SELECT ${ROW_COLUMNS} FROM ${VERSIONS_FROM} WHERE v.id = ${found[0]!.id} FOR UPDATE OF v`)) as Row[];
    return { row: row! };
  }
  const what = target.captured ? `${target.file} captured ${target.captured}` : target.file;
  if (!found.length) return { problem: `No version in the library is named ${what}` };
  return {
    problem:
      `${found.length > MAX_CANDIDATES ? `More than ${MAX_CANDIDATES}` : found.length} versions are named ${what}: ` +
      'give its extension, its capture time, or the id of the one meant',
    candidates: found.slice(0, MAX_CANDIDATES).map((c) => ({
      id: c.id,
      filename: c.filename,
      capturedAt: c.captured_at?.toISOString() ?? null,
      versionName: c.version_name,
    })),
  };
}

/** Applies the entries in order; rolls back unless every one could be done and it's no dry run. */
export async function curateBatch(userId: string, body: z.infer<typeof CurateBody>): Promise<CurateBatchResult> {
  const results: CurateEntryResult[] = [];
  let unchanged = 0;
  const rollback = new Error('not kept');
  const removed = [...new Set(body.entries.flatMap((e) => e.removeTags ?? []))];
  try {
    await db.tx((tx) =>
      // A tag taken off may have been its last photo's (`keepingEmptied`).
      keepingEmptied(tx, userId, removed, async () => {
        for (const [index, { target, addTags, removeTags, ...simple }] of body.entries.entries()) {
          const found = await resolve(tx, userId, target);
          if (!('row' in found)) {
            results.push({ index, ...found });
            continue;
          }
          const { row } = found;
          const changes: CurateChanges = {};
          const sets: SQLQuery[] = [];
          if (simple.rating !== undefined && simple.rating !== row.rating) {
            changes.rating = [row.rating, simple.rating];
            sets.push(sql`rating = ${simple.rating}`);
          }
          if (simple.flag !== undefined && simple.flag !== row.flag) {
            changes.flag = [row.flag as NonNullable<CurateChanges['flag']>[0], simple.flag];
            sets.push(sql`flag = ${simple.flag}`);
          }
          if (simple.colorLabel !== undefined && simple.colorLabel !== row.color_label) {
            changes.colorLabel = [row.color_label as NonNullable<CurateChanges['colorLabel']>[0], simple.colorLabel];
            sets.push(sql`color_label = ${simple.colorLabel}`);
          }
          const before = row.tags.filter((t): t is string => !!t);
          const has = new Set(before);
          const added = [...new Set(addTags ?? [])].filter((t) => !has.has(t) && !removeTags?.includes(t));
          const taken = [...new Set(removeTags ?? [])].filter((t) => has.has(t));
          if (added.length || taken.length) {
            if (added.length) changes.addedTags = added;
            if (taken.length) changes.removedTags = taken;
            // As `/api/versions/bulk` writes them: distinct, in the database's order.
            sets.push(sql`tags = ARRAY(
              SELECT DISTINCT t FROM unnest(tags || ${added}::text[]) t WHERE t <> ALL(${taken}::text[]) ORDER BY 1)`);
          }
          if (!sets.length) {
            unchanged++;
            continue;
          }
          await tx.query(sql`UPDATE versions SET ${sql.join(sets, sql`, `)}, updated_at = now() WHERE id = ${row.id}`);
          results.push({ index, id: row.id, filename: row.filename, changes });
        }
        if (body.dryRun || results.some((r) => r.problem)) throw rollback;
      }),
    );
  } catch (err) {
    if (err !== rollback) throw err;
  }
  const applied = !body.dryRun && !results.some((r) => r.problem);
  return {
    dryRun: !!body.dryRun,
    applied,
    changed: results.filter((r) => !r.problem).length,
    unchanged,
    entries: results,
  };
}

export async function curateRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireUser);

  /**
   * A change per version, in order, all or nothing: an entry that can't be done (its
   * version not found, a file name meaning several) says why, and then none is kept.
   * With `dryRun` nothing is kept either, and each entry answers what it would change.
   */
  app.post(
    '/api/versions/batch',
    { config: { mcp: agents('curate_batch') } },
    async (request): Promise<CurateBatchResult> => curateBatch(currentUser(request).id, CurateBody.parse(request.body)),
  );
}
