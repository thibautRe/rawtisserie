/** Collections: the agents' tools (see `../tools.ts`). */
/**
 * The MCP server's tools (roadmap 8.17), by scope: `read`, `curate`, `edit` and `delete`.
 * Each goes through the app's routes as the token's user (`Api`): the same queries,
 * checks and limits as the app's requests. Results are JSON text (and images, as JPEG).
 */
import { z } from 'zod';
import { ApiError } from '../api.ts';
import { Target, json, handle, collections, findCollection, collectionAt, apiTarget } from './common.ts';
import type { ToolContext } from '../tools.ts';

export function registerCollections({ server, api, has, read }: ToolContext) {
  if (has('read')) {
    server.registerTool(
      'list_collections',
      {
        title: 'List collections',
        description:
          'The collections (folders photos come from), by path, with their own photos (not those under them).',
        inputSchema: z.object({}),
        annotations: read,
      },
      handle(async () =>
        json(
          (await collections(api))
            .sort((a, b) => a.path.localeCompare(b.path))
            .map((c) => ({ id: c.id, path: c.path, photos: c.photos })),
        ),
      ),
    );
  }

  if (has('curate')) {
    server.registerTool(
      'move_to_collection',
      {
        title: 'Move photos to a collection',
        description:
          'Put photos in a collection, by path ("2024|Japan": levels made if missing), or null for none. A photo ' +
          'moves with all its versions. Answers how many photos moved.',
        inputSchema: z.object({ target: Target, collection: z.string().min(1).nullable() }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ target, collection }) => {
        const collectionId = collection === null ? null : await collectionAt(api, collection);
        return json({
          moved: (
            await api.post<{ count: number }>('/api/versions/collection', {
              ...(await apiTarget(api, target)),
              collectionId,
            })
          ).count,
        });
      }),
    );

    server.registerTool(
      'rename_collections',
      {
        title: 'Rename collections in bulk',
        description:
          'Rename or move many collections at once (up to 500), all or nothing: work out the new names from ' +
          'list_collections, check them with dryRun (nothing is kept), then apply. Collections may swap names; a ' +
          'name taken among its new siblings stops the whole batch and says where. Answers each path before and after.',
        inputSchema: z.object({
          renames: z
            .array(
              z.object({
                collection: z.string().describe('Its path ("2024|Japan") or id'),
                name: z.string().min(1).optional().describe('Its new name ("|" is not allowed)'),
                parent: z
                  .string()
                  .nullable()
                  .optional()
                  .describe('An existing collection to move it under, by path or id; null: the top'),
              }),
            )
            .min(1)
            .max(500),
          dryRun: z.boolean().optional().describe('Check it and answer what it would make, changing nothing'),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ renames, dryRun }) => {
        const all = await collections(api);
        const idOf = (ref: string) => {
          const found = all.find((c) => c.id === ref || c.path.toLowerCase() === ref.toLowerCase());
          if (!found) throw new ApiError(404, `No collection “${ref}” (list_collections lists them)`);
          return found.id;
        };
        const body = renames.map((r) => ({
          id: idOf(r.collection),
          ...(r.name !== undefined && { name: r.name }),
          ...(r.parent !== undefined && { parentId: r.parent === null ? null : idOf(r.parent) }),
        }));
        const result = await api.post<{ renamed: { was: string; path: string }[]; dryRun: boolean }>(
          '/api/collections/rename',
          { renames: body, dryRun: !!dryRun },
        );
        return json({
          ...(result.dryRun && { dryRun: 'nothing was changed' }),
          renamed: result.renamed.map((r) => ({ was: r.was, now: r.path })),
        });
      }),
    );

    server.registerTool(
      'create_collection',
      {
        title: 'Create a collection',
        description: 'Make a collection by path ("2024|Japan"), its missing levels with it. Answers its id.',
        inputSchema: z.object({ path: z.string().min(1) }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ path }) => json({ id: await collectionAt(api, path), path })),
    );

    server.registerTool(
      'move_collection',
      {
        title: 'Rename or move a collection',
        description:
          'Rename a collection, or move it (with the collections and photos under it) under another one, or to the ' +
          'top with parent null. Names are unique among siblings: to combine two, merge_collections (delete scope). ' +
          'Many at once: rename_collections.',
        inputSchema: z.object({
          collection: z.string().describe('Its path ("2024|Japan") or id'),
          name: z.string().min(1).optional().describe('Its new name ("|" is not allowed in names)'),
          parent: z
            .string()
            .nullable()
            .optional()
            .describe('The collection to move it under, by path (made if missing) or id; null: the top'),
        }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ collection, name, parent }) => {
        if (name === undefined && parent === undefined) throw new ApiError(400, 'Give a new name, a parent, or both');
        const { found } = await findCollection(api, collection);
        const parentId = parent === undefined ? undefined : parent === null ? null : await collectionAt(api, parent);
        await api.patch(`/api/collections/${found.id}`, {
          ...(name !== undefined && { name }),
          ...(parentId !== undefined && { parentId }),
        });
        const path = (await collections(api)).find((c) => c.id === found.id)?.path;
        return json({ id: found.id, was: found.path, path });
      }),
    );
  }

  if (has('delete')) {
    server.registerTool(
      'merge_collections',
      {
        title: 'Merge collections',
        description:
          'Merge a collection into another: its photos and the collections under it go there, and it is gone.',
        inputSchema: z.object({
          from: z.string().describe('Path or id'),
          into: z.string().describe('Path or id'),
        }),
        annotations: { destructiveHint: true, openWorldHint: false },
      },
      handle(async ({ from, into }) => {
        const [source, target] = [await findCollection(api, from), await findCollection(api, into)];
        await api.post(`/api/collections/${source.found.id}/merge`, { into: target.found.id });
        return json({ merged: source.found.path, into: target.found.path });
      }),
    );

    server.registerTool(
      'delete_collection',
      {
        title: 'Delete a collection',
        description:
          'Delete a collection and the collections under it. Their photos stay in the library, in no collection ' +
          '(move_to_collection first to keep them sorted). Answers how many photos that leaves without one.',
        inputSchema: z.object({ collection: z.string().describe('Path or id') }),
        annotations: { destructiveHint: true, openWorldHint: false },
      },
      handle(async ({ collection }) => {
        const { found, all } = await findCollection(api, collection);
        const prefix = `${found.path.toLowerCase()}|`;
        const gone = all.filter((c) => c.id === found.id || c.path.toLowerCase().startsWith(prefix));
        await api.delete(`/api/collections/${found.id}`);
        return json({
          deleted: gone.map((c) => c.path),
          photosWithoutCollection: gone.reduce((n, c) => n + c.photos, 0),
        });
      }),
    );
  }
}
