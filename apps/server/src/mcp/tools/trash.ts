/** The trash: the agents' tools (see `../tools.ts`). */
/**
 * The MCP server's tools (roadmap 8.17), by scope: `read`, `curate`, `edit` and `delete`.
 * Each goes through the app's routes as the token's user (`Api`): the same queries,
 * checks and limits as the app's requests. Results are JSON text (and images, as JPEG).
 */
import { type TrashPage } from '@rawtisserie/api';
import { z } from 'zod';
import { queryString } from '../api.ts';
import {
  Ids,
  AGENT_FILTER_NOTES,
  Target,
  json,
  refused,
  handle,
  collectionPaths,
  collectionIds,
  apiTarget,
  brief,
} from './common.ts';
import type { ToolContext } from '../tools.ts';

export function registerTrash({ server, api, has, read }: ToolContext) {
  if (has('delete')) {
    server.registerTool(
      'trash_photos',
      {
        title: 'Move photos to the trash',
        description:
          'Move versions to the trash, by ids or filters (every photo they match). The user can restore them for ' +
          'some days, in the app or with restore_photos; nothing is deleted for good here.',
        inputSchema: z.object({ target: Target }),
        annotations: { destructiveHint: true, openWorldHint: false },
      },
      handle(async ({ target }) => {
        const { trashed } = await api.post<{ trashed: string[] }>('/api/versions/delete', await apiTarget(api, target));
        return json({ trashed: trashed.length, ids: trashed.length <= 500 ? trashed : undefined });
      }),
    );

    server.registerTool(
      'list_trash',
      {
        title: 'List the trash',
        description:
          'Versions in the trash, most recently trashed first, with what moved them there (the app, or an agent by ' +
          'its connection’s name) and when they go for good. With compact, only ' +
          "each one's id, file name and tags, up to 500 a page. How many trashed photos have each tag is in " +
          'list_tags (trashedPhotos).',
        inputSchema: z.object({
          limit: z.number().int().min(1).max(500).optional().describe('At most 100 unless compact (default 50)'),
          offset: z.number().int().min(0).optional(),
          compact: z.boolean().optional().describe('Only ids, file names and tags'),
          tag: z
            .array(z.string())
            .optional()
            .describe('Only versions with all of these tags (paths, "People|Alice"), each with the tags under it'),
          collection: z.array(z.string()).optional().describe(AGENT_FILTER_NOTES.collection!),
        }),
        annotations: read,
      },
      handle(async ({ limit, offset, compact, tag, collection }) => {
        if (!compact && limit && limit > 100) return refused('At most 100 a page, or 500 with compact');
        const filters = {
          ...(tag && { tag }),
          ...(collection && { collection: await collectionIds(api, collection) }),
        };
        const [page, paths] = await Promise.all([
          api.get<TrashPage>(`/api/trash?${queryString({ limit: limit ?? 50, offset, ...filters })}`),
          compact ? undefined : collectionPaths(api),
        ]);
        return json({
          total: page.total,
          photos: page.versions.map((v) =>
            compact
              ? { id: v.id, filename: v.filename, tags: v.tags }
              : { ...brief(v, paths), trashedAt: v.trashedAt, trashedBy: v.trashedBy, deleteAt: v.deleteAt },
          ),
        });
      }),
    );

    server.registerTool(
      'restore_photos',
      {
        title: 'Restore photos from the trash',
        description: 'Put versions back in the library, as they were.',
        inputSchema: z.object({ ids: Ids }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ ids }) => {
        const { restored } = await api.post<{ restored: string[] }>('/api/trash/restore', { ids });
        return json({ restored: restored.length });
      }),
    );
  }
}
