/**
 * Saved library filters (filter presets): a name for a set of filters, the library's
 * query string without its sort. Applied in the browser like a module preset; tag
 * renames and deletions follow into them (`followTagRename`).
 */
import type { FilterPreset } from '@rawtisserie/api';
import type { Queryable } from '@databases/pg';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { currentUser, requireUser } from '../auth/routes.ts';
import { db, sql } from '../db.ts';
import { badRequest, conflict, notFound } from '../errors.ts';
import type FilterPresets from '../__generated__/filter_presets.ts';
import type Shares from '../__generated__/shares.ts';
import { normalizeFilterQuery } from './query.ts';
import { SEPARATOR } from './tags.ts';
import { MAX_COUNT, checkCount } from '../limits.ts';
import { agents } from '../mcp/exposure.ts';

const Id = z.object({ id: z.uuid() });
const Name = z.string().trim().min(1).max(200);
const UNIQUE_VIOLATION = '23505';

export type { FilterPreset };

const dto = (row: FilterPresets): FilterPreset => ({ id: row.id, name: row.name, query: row.query });

/**
 * The tag manager renamed (or moved, or merged) `from` to `to`, or deleted it (`to`
 * null): the presets' tag filters follow (`tag`, `notTag`, and the groups of `tagAny`),
 * the tags under it too. A deleted tag's filter is dropped.
 */
export async function followTagRename(tx: Queryable, ownerId: string, from: string, to: string | null) {
  const rows = (await tx.query(sql`SELECT * FROM filter_presets WHERE owner_id = ${ownerId}`)) as FilterPresets[];
  for (const row of rows) {
    const query = renameInQuery(row.query, from, to);
    if (query === row.query) continue;
    await tx.query(sql`UPDATE filter_presets SET query = ${query}, updated_at = now() WHERE id = ${row.id}`);
  }
}

/**
 * The owner renamed (or moved, or merged) tag `from` to `to`: their shares' filters
 * follow, as saved searches do (`followTagRename`, roadmap 8.18). A deleted tag (`to` null) stays in
 * them: no photo has it any more, so a share that asked for it shows nothing rather than
 * the whole library.
 */
export async function followTagRenameInShares(tx: Queryable, ownerId: string, from: string, to: string | null) {
  if (to === null) return;
  const rows = (await tx.query(sql`SELECT id, query FROM shares WHERE owner_id = ${ownerId}`)) as Pick<
    Shares,
    'id' | 'query'
  >[];
  for (const row of rows) {
    const query = renameInQuery(row.query, from, to);
    if (query !== row.query)
      await tx.query(sql`UPDATE shares SET query = ${query}, updated_at = now() WHERE id = ${row.id}`);
  }
}

/** `query` with tag `from` (and those under it) renamed to `to`, or dropped for null. */
export function renameInQuery(query: string, from: string, to: string | null): string {
  const keys = new Set(['tag', 'notTag', 'tagAny']);
  const out = new URLSearchParams();
  const seen = new Set<string>();
  let changed = false;
  for (const [key, value] of new URLSearchParams(query)) {
    let v: string | null = value;
    if (keys.has(key) && (value === from || value.startsWith(`${from}${SEPARATOR}`))) {
      v = to === null ? null : to + value.slice(from.length);
      changed = true;
    }
    // A merge can make two the same: one is enough.
    if (v === null || (keys.has(key) && seen.has(`${key}=${v}`))) continue;
    seen.add(`${key}=${v}`);
    out.append(key, v);
  }
  return changed ? out.toString() : query;
}

export async function filterPresetRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireUser);

  app.get('/api/filter-presets', { config: { mcp: agents('list_saved_searches') } }, async (request) => {
    const rows = (await db.query(
      sql`SELECT * FROM filter_presets WHERE owner_id = ${currentUser(request).id} ORDER BY lower(name), name`,
    )) as FilterPresets[];
    return { presets: rows.map(dto) };
  });

  /** Saving under a name the user already has replaces that preset. */
  app.post('/api/filter-presets', { config: { mcp: agents('save_search') } }, async (request, reply) => {
    const user = currentUser(request);
    const input = z.object({ name: Name, query: z.string().max(20_000) }).parse(request.body);
    const query = normalizeFilterQuery(input.query);
    if (!query) throw badRequest('A filter preset needs a filter');
    const [{ others }] = (await db.query(sql`
      SELECT count(*)::int AS others FROM filter_presets WHERE owner_id = ${user.id} AND name <> ${input.name}`)) as [
      { others: number },
    ];
    checkCount(others, MAX_COUNT.filterPresets, 'saved filters');
    const [row] = (await db.query(sql`
      INSERT INTO filter_presets (owner_id, name, query) VALUES (${user.id}, ${input.name}, ${query})
      ON CONFLICT (owner_id, name) DO UPDATE SET query = excluded.query, updated_at = now()
      RETURNING *`)) as FilterPresets[];
    return reply.code(201).send(dto(row!));
  });

  app.patch('/api/filter-presets/:id', { config: { mcp: agents('rename_saved_search') } }, async (request) => {
    const user = currentUser(request);
    const { id } = Id.parse(request.params);
    const { name } = z.object({ name: Name }).parse(request.body);
    const rows = await db
      .query(
        sql`UPDATE filter_presets SET name = ${name}, updated_at = now()
          WHERE id = ${id} AND owner_id = ${user.id} RETURNING *`,
      )
      .catch((err: { code?: string }) => {
        throw err.code === UNIQUE_VIOLATION ? conflict(`There is already a filter preset named “${name}”`) : err;
      });
    const [row] = rows as FilterPresets[];
    if (!row) throw notFound('Filter preset not found');
    return dto(row);
  });

  app.delete('/api/filter-presets/:id', { config: { mcp: agents('delete_saved_search') } }, async (request) => {
    const user = currentUser(request);
    const { id } = Id.parse(request.params);
    const deleted = await db.query(
      sql`DELETE FROM filter_presets WHERE id = ${id} AND owner_id = ${user.id} RETURNING id`,
    );
    if (!deleted.length) throw notFound('Filter preset not found');
    return { ok: true };
  });
}
