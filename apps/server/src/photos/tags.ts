/**
 * Tags are paths: levels separated by `|`, as XMP's `lr:hierarchicalSubject` has them
 * (`People|Alice`, shown as People › Alice). A version's tags are its `tags` array; a tag
 * counts under each of its ancestors (filters, counts), without them being stored.
 * `user_tags` keeps the tags no photo has: made by the user (in the tag manager, before
 * using them) or given a shortcut. One that had photos goes when the last loses it
 * (`keepingEmptied`), unless it has a shortcut.
 */
import type { Queryable } from '@databases/pg';
import type { TagBatchResult, TagOperation, TagOperationResult } from '@rawtisserie/api';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { currentUser, requireUser } from '../auth/routes.ts';
import { db, sql } from '../db.ts';
import { badRequest } from '../errors.ts';
import { VERSIONS_FROM } from './dto.ts';
import { followTagRename, followTagRenameInShares } from './filterPresets.ts';
import { type Fits, PhotoFilters, whereClause } from './query.ts';
import { MAX_COUNT, checkCount } from '../limits.ts';
import { agents, notForAgents } from '../mcp/exposure.ts';

export const SEPARATOR = '|';

/** A tag as typed: its levels trimmed, empty ones dropped. */
export const normalizeTag = (tag: string) =>
  tag
    .split(SEPARATOR)
    .map((l) => l.trim())
    .filter(Boolean)
    .join(SEPARATOR);

export const Tag = z
  .string()
  .transform(normalizeTag)
  .pipe(
    z
      .string()
      .min(1)
      .max(300)
      .refine((t) => t.split(SEPARATOR).every((l) => l.length <= 100), 'A tag level is at most 100 characters'),
  );

/**
 * Each level of tag `t` (in scope, from `unnest(… ) t`) as `n`: `People`, `People|Alice`.
 * Use as a lateral join.
 */
export const TAG_LEVELS = sql`LATERAL (
  SELECT array_to_string((string_to_array(t, '|'))[1:i], '|') AS n
  FROM generate_series(1, cardinality(string_to_array(t, '|'))) i
) levels`;

/**
 * Each level of version `v`'s tags as `n`, once per version (`People` once for
 * `People|Alice` and `People|Bob`): count versions per level with `count(*)`. Use as a
 * lateral join. Deduplicating within each version keeps it a small sort per version,
 * where `count(DISTINCT v.id)` over every level sorted them all (spilling to disk on
 * 40k versions: 2.5x slower).
 */
export const VERSION_TAG_LEVELS = sql`LATERAL (SELECT DISTINCT n FROM unnest(v.tags) t, ${TAG_LEVELS}) version_levels`;

/**
 * A keyboard shortcut, as the app records it: a sequence of key presses (two for
 * Ctrl+Alt+O, Ctrl+Alt+A), each by its physical key (`code`, as the layout doesn't
 * matter) and what it showed (`key`, for display).
 */
export const Shortcut = z
  .array(
    z.object({
      code: z.string().min(1).max(40),
      key: z.string().max(40),
      ctrl: z.boolean(),
      alt: z.boolean(),
      shift: z.boolean(),
      meta: z.boolean(),
    }),
  )
  .min(1)
  .max(4);

/** Tag `from` or one under it, for a tag `t` in scope (SQL). */
const under = (from: string) => sql`(t = ${from} OR starts_with(t, ${`${from}${SEPARATOR}`}))`;
/** `t` (under `from`) moved under `to`. */
// Characters counted by Postgres (JavaScript counts UTF-16 units: an emoji is two).
const moved = (from: string, to: string) => sql`${to} || substr(t, length(${from}) + 1)`;

/** Every level of `tags`: `People|Alice` gives `People` and `People|Alice`. */
export const levelsOf = (tags: readonly string[]) => [
  ...new Set(tags.flatMap((t) => t.split(SEPARATOR).map((_, i, parts) => parts.slice(0, i + 1).join(SEPARATOR)))),
];

/** Some version of the user's (trashed ones too) has tag `u.tag` or one under it (SQL). */
const hasPhotos = (userId: string) => sql`EXISTS (
  SELECT 1 FROM ${VERSIONS_FROM}, unnest(v.tags) t
  WHERE p.owner_id = ${userId} AND (t = u.tag OR starts_with(t, u.tag || ${SEPARATOR})))`;

/**
 * Run `change`, which takes tags off the user's versions (`tags` and those under them may
 * lose some), then drop the `user_tags` rows of those levels that had photos and have
 * none left: a tag goes with its last photo. Tags with a shortcut stay, and so do tags
 * made empty and never used. A trashed version still has its tags (a restore brings
 * them back); deleting it for good takes them (`deleteForever`).
 */
export async function keepingEmptied<T>(
  tx: Queryable,
  userId: string,
  tags: readonly string[],
  change: () => Promise<T>,
): Promise<T> {
  const levels = levelsOf(tags);
  if (!levels.length) return change();
  const used = (await tx.query(sql`
    SELECT u.tag FROM user_tags u
    WHERE u.owner_id = ${userId} AND u.shortcut IS NULL AND u.tag = ANY(${levels}) AND ${hasPhotos(userId)}`)) as {
    tag: string;
  }[];
  const result = await change();
  if (used.length)
    await dropEmptied(
      tx,
      userId,
      used.map((r) => r.tag),
    );
  return result;
}

/** Drop the `user_tags` rows of `tags` (as they are, not their levels) that no version has, but those with a shortcut. */
export async function dropEmptied(tx: Queryable, userId: string, tags: readonly string[]) {
  if (!tags.length) return;
  await tx.query(sql`
    DELETE FROM user_tags u
    WHERE u.owner_id = ${userId} AND u.shortcut IS NULL AND u.tag = ANY(${[...tags]}) AND NOT ${hasPhotos(userId)}`);
}

/** Versions changed, in the library and in the trash. */
interface Changed {
  photos: number;
  trashedPhotos: number;
}

const changedOf = (rows: { trashed: boolean }[]): Changed => ({
  photos: rows.filter((r) => !r.trashed).length,
  trashedPhotos: rows.filter((r) => r.trashed).length,
});

/** Whether the user has `tag` or a tag under it: on a version (trashed ones too), or saved (`user_tags`). */
async function tagExists(tx: Queryable, userId: string, tag: string) {
  const [row] = await tx.query(sql`
    SELECT EXISTS (
      SELECT 1 FROM ${VERSIONS_FROM}, unnest(v.tags) t WHERE p.owner_id = ${userId} AND ${under(tag)}
    ) OR EXISTS (
      SELECT 1 FROM user_tags u, LATERAL (SELECT u.tag AS t) x WHERE u.owner_id = ${userId} AND ${under(tag)}
    ) AS found`);
  return row!.found as boolean;
}

/** Why `from` can't be renamed to `to`, whatever the library has. */
const renameRefused = (from: string, to: string) =>
  from === to
    ? 'That’s its name already'
    : to.startsWith(`${from}${SEPARATOR}`)
      ? 'A tag can’t go under itself'
      : undefined;

/** Why `operation` can't be done on the user's tags as they are now, if it can't. */
async function conflictOf(tx: Queryable, userId: string, operation: TagOperation): Promise<string | undefined> {
  if (operation.op !== 'delete') {
    const refused = renameRefused(operation.from, operation.to);
    if (refused) return refused;
  }
  if (!(await tagExists(tx, userId, operation.from))) return `No tag “${operation.from}”`;
  if (operation.op === 'rename' && (await tagExists(tx, userId, operation.to)))
    return `“${operation.to}” exists: renaming onto it merges them (a merge)`;
  return undefined;
}

/**
 * Rename (or move, or merge) `from` and the tags under it to `to`, on every version,
 * trashed ones included (so nothing comes back with a restore), and in the tag manager,
 * saved filters and shares.
 */
async function renameTag(tx: Queryable, userId: string, from: string, to: string): Promise<Changed> {
  // The levels above `from` may be left without photos (`from` itself moves to `to`).
  return keepingEmptied(tx, userId, [from], async () => {
    const rows = (await tx.query(sql`
      UPDATE versions v SET updated_at = now(), tags = ARRAY(
        SELECT DISTINCT CASE WHEN ${under(from)} THEN ${moved(from, to)} ELSE t END FROM unnest(v.tags) t ORDER BY 1)
      FROM photos p
      WHERE p.id = v.photo_id AND p.owner_id = ${userId}
        AND EXISTS (SELECT 1 FROM unnest(v.tags) t WHERE ${under(from)})
      RETURNING v.trashed_at IS NOT NULL AS trashed`)) as { trashed: boolean }[];
    // Merged onto a tag of the manager: it keeps its shortcut, else gets this one's.
    await tx.query(sql`
      WITH gone AS (
        DELETE FROM user_tags u WHERE u.owner_id = ${userId}
          AND (u.tag = ${from} OR starts_with(u.tag, ${`${from}${SEPARATOR}`}))
        RETURNING u.tag AS t, u.shortcut, u.created_at
      )
      INSERT INTO user_tags (owner_id, tag, shortcut, created_at)
      SELECT ${userId}, ${moved(from, to)}, shortcut, created_at FROM gone
      ON CONFLICT (owner_id, tag) DO UPDATE SET shortcut = COALESCE(user_tags.shortcut, EXCLUDED.shortcut)`);
    await followTagRename(tx, userId, from, to);
    await followTagRenameInShares(tx, userId, from, to);
    return changedOf(rows);
  });
}

/** Delete `tag` and the tags under it, from every version (trashed ones too) and the tag manager. */
async function deleteTag(tx: Queryable, userId: string, tag: string): Promise<Changed> {
  // The levels above `tag` may be left without photos.
  return keepingEmptied(tx, userId, [tag], async () => {
    const rows = (await tx.query(sql`
      UPDATE versions v SET updated_at = now(),
        tags = ARRAY(SELECT t FROM unnest(v.tags) t WHERE NOT ${under(tag)} ORDER BY 1)
      FROM photos p
      WHERE p.id = v.photo_id AND p.owner_id = ${userId}
        AND EXISTS (SELECT 1 FROM unnest(v.tags) t WHERE ${under(tag)})
      RETURNING v.trashed_at IS NOT NULL AS trashed`)) as { trashed: boolean }[];
    await tx.query(sql`
      DELETE FROM user_tags WHERE owner_id = ${userId}
        AND (tag = ${tag} OR starts_with(tag, ${`${tag}${SEPARATOR}`}))`);
    await followTagRename(tx, userId, tag, null);
    return changedOf(rows);
  });
}

const TagOperationInput = z.discriminatedUnion('op', [
  z.object({ op: z.literal('rename'), from: Tag, to: Tag }),
  z.object({ op: z.literal('merge'), from: Tag, to: Tag }),
  z.object({ op: z.literal('delete'), from: Tag }),
]);
const TagBatch = z.object({ operations: z.array(TagOperationInput).min(1).max(500), dryRun: z.boolean().optional() });
type _SentBatch = Fits<{ operations: TagOperation[]; dryRun?: boolean }, z.input<typeof TagBatch>>;

/** Refuse one more `user_tags` row over `MAX_COUNT` (one for `tag` already isn't more). */
async function checkUserTags(userId: string, tag: string) {
  const [row] = (await db.query(sql`
    SELECT count(*)::int AS n FROM user_tags WHERE owner_id = ${userId} AND tag <> ${tag}`)) as { n: number }[];
  checkCount(row!.n, MAX_COUNT.userTags, 'saved tags');
}

/**
 * The tag manager's routes. Renaming a tag renames those under it too (`People` to
 * `Family` makes `People|Alice` `Family|Alice`); renaming onto an existing tag merges
 * them; moving is renaming its path. Deleting removes the tags under it too. Both apply
 * to every version, trashed ones included, so nothing comes back with a restore. The
 * batch route does many in a row, all or nothing, or tells what they would change.
 */
export async function tagRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireUser);

  /** Every tag in the user's library, most used first (then those of the tag manager no photo has): for completing tags as they're typed. */
  app.get('/api/tags', { config: { mcp: agents('list_tags') } }, async (request) => {
    const user = currentUser(request);
    const where = await whereClause(user.id, PhotoFilters.parse({}));
    return db.query(sql`
      SELECT value, max(count)::int AS count FROM (
        SELECT t AS value, count(*) AS count FROM ${VERSIONS_FROM}, unnest(v.tags) t WHERE ${where} GROUP BY 1
        UNION ALL SELECT tag, 0 FROM user_tags WHERE owner_id = ${user.id}
      ) x GROUP BY 1 ORDER BY 2 DESC, 1`);
  });

  /**
   * For the tag manager: every level of every tag with the photos under it (in the
   * library, and only in the trash), and the user's own tags with their shortcuts.
   */
  app.get('/api/tags/manage', { config: { mcp: agents('list_tags') } }, async (request) => {
    const user = currentUser(request);
    const [levels, own] = await Promise.all([
      db.query(sql`
        SELECT n AS value,
          (count(*) FILTER (WHERE v.trashed_at IS NULL))::int AS photos,
          (count(*) FILTER (WHERE v.trashed_at IS NOT NULL))::int AS trashed
        FROM ${VERSIONS_FROM}, ${VERSION_TAG_LEVELS}
        WHERE p.owner_id = ${user.id} GROUP BY 1`),
      db.query(sql`SELECT tag, shortcut FROM user_tags WHERE owner_id = ${user.id} ORDER BY tag`),
    ]);
    return { levels, own };
  });

  /** A tag no photo has yet (to give it a shortcut, or to have it completed). */
  app.post('/api/tags', { config: { mcp: agents('create_tag') } }, async (request) => {
    const { tag } = z.object({ tag: Tag }).parse(request.body);
    const user = currentUser(request);
    await checkUserTags(user.id, tag);
    await db.query(sql`
      INSERT INTO user_tags (owner_id, tag) VALUES (${user.id}, ${tag}) ON CONFLICT DO NOTHING`);
    return { tag };
  });

  /** Rename (or move, or merge) `from` and the tags under it to `to`. Answers how many versions changed. */
  app.post('/api/tags/rename', { config: { mcp: agents('rename_tag', 'merge_tags') } }, async (request) => {
    const { from, to } = z.object({ from: Tag, to: Tag }).parse(request.body);
    const refused = renameRefused(from, to);
    if (refused) throw badRequest(refused);
    const user = currentUser(request);
    const changed = await db.tx((tx) => renameTag(tx, user.id, from, to));
    return { versions: changed.photos + changed.trashedPhotos, ...changed };
  });

  /** Delete `tag` and the tags under it, from every version. Answers how many versions changed. */
  app.post('/api/tags/delete', { config: { mcp: agents('delete_tag') } }, async (request) => {
    const { tag } = z.object({ tag: Tag }).parse(request.body);
    const user = currentUser(request);
    const changed = await db.tx((tx) => deleteTag(tx, user.id, tag));
    return { versions: changed.photos + changed.trashedPhotos, ...changed };
  });

  /**
   * Many renames, merges and deletions, in the order given (so a tag can be moved out
   * before its parent goes), all or nothing: an operation that can't be done (its tag
   * doesn't exist, a rename onto a tag that does…) says why, and then none is kept. With
   * `dryRun` nothing is kept either, and each answers what it would change, in the
   * library and in the trash, after those before it.
   */
  app.post(
    '/api/tags/batch',
    { config: { mcp: agents('bulk_update_tags', 'rename_tag', 'merge_tags', 'delete_tag') } },
    async (request): Promise<TagBatchResult> => {
      const { operations, dryRun = false } = TagBatch.parse(request.body);
      const user = currentUser(request);
      const results: TagOperationResult[] = [];
      const rollback = new Error('not kept');
      try {
        await db.tx(async (tx) => {
          for (const operation of operations) {
            const conflict = await conflictOf(tx, user.id, operation);
            if (conflict) {
              results.push({ ...operation, photos: 0, trashedPhotos: 0, conflict });
              continue;
            }
            const changed =
              operation.op === 'delete'
                ? await deleteTag(tx, user.id, operation.from)
                : await renameTag(tx, user.id, operation.from, operation.to);
            results.push({ ...operation, ...changed });
          }
          if (dryRun || results.some((r) => r.conflict)) throw rollback;
        });
      } catch (err) {
        if (err !== rollback) throw err;
      }
      return { operations: results, dryRun, applied: !dryRun && !results.some((r) => r.conflict) };
    },
  );

  /** Set (or, with null, remove) the shortcut toggling `tag`. */
  app.put(
    '/api/tags/shortcut',
    { config: { mcp: notForAgents('keyboard shortcuts are the user’s') } },
    async (request) => {
      const { tag, shortcut } = z.object({ tag: Tag, shortcut: Shortcut.nullable() }).parse(request.body);
      const user = currentUser(request);
      await checkUserTags(user.id, tag);
      await db.query(sql`
      INSERT INTO user_tags (owner_id, tag, shortcut) VALUES (${user.id}, ${tag}, ${shortcut && JSON.stringify(shortcut)}::jsonb)
      ON CONFLICT (owner_id, tag) DO UPDATE SET shortcut = EXCLUDED.shortcut`);
      return { tag, shortcut };
    },
  );
}
