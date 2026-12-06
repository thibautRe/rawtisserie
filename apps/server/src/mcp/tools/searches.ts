/** Saved searches: the agents' tools (see `../tools.ts`). */
/**
 * The MCP server's tools (roadmap 8.17), by scope: `read`, `curate`, `edit` and `delete`.
 * Each goes through the app's routes as the token's user (`Api`): the same queries,
 * checks and limits as the app's requests. Results are JSON text (and images, as JPEG).
 */
import { type FilterPreset } from '@rawtisserie/api';
import { z } from 'zod';
import { ApiError } from '../api.ts';
import { Filters, json, handle, filterQuery, savedSearch } from './common.ts';
import type { ToolContext } from '../tools.ts';

export function registerSearches({ server, api, has, read }: ToolContext) {
  if (has('read')) {
    server.registerTool(
      'list_saved_searches',
      {
        title: 'List saved searches',
        description:
          "The user's saved searches (the library's saved filters), by name: give one as filters.savedSearch.",
        inputSchema: z.object({}),
        annotations: read,
      },
      handle(async () => {
        const { presets } = await api.get<{ presets: FilterPreset[] }>('/api/filter-presets');
        return json(
          presets.map((p) => {
            const params = new URLSearchParams(p.query);
            const filters = Object.fromEntries(
              [...new Set(params.keys())].map((k) => [
                k,
                params.getAll(k).length > 1 ? params.getAll(k) : params.get(k),
              ]),
            );
            return { id: p.id, name: p.name, filters };
          }),
        );
      }),
    );
  }

  if (has('curate')) {
    server.registerTool(
      'save_search',
      {
        title: 'Save a search',
        description:
          "Save filters under a name, as the library's saved filters: the user finds it in the sidebar. A search " +
          'with that name is replaced only with replace.',
        inputSchema: z.object({
          name: z.string().trim().min(1).max(200),
          filters: Filters,
          replace: z.boolean().optional(),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ name, filters, replace }) => {
        const { presets } = await api.get<{ presets: FilterPreset[] }>('/api/filter-presets');
        const same = presets.find((p) => p.name === name);
        if (same && !replace) throw new ApiError(409, `There is a saved search “${name}”: replace it?`);
        const saved = await api.post<FilterPreset>('/api/filter-presets', {
          name,
          query: await filterQuery(api, filters),
        });
        return json({ id: saved.id, name: saved.name, replaced: !!same });
      }),
    );

    server.registerTool(
      'rename_saved_search',
      {
        title: 'Rename a saved search',
        description: "Rename one of the user's saved searches.",
        inputSchema: z.object({
          search: z.string().describe('Its name or id'),
          name: z.string().trim().min(1).max(200),
        }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ search, name }) => {
        const found = await savedSearch(api, search);
        await api.patch(`/api/filter-presets/${found.id}`, { name });
        return json({ id: found.id, was: found.name, name });
      }),
    );
  }

  if (has('delete')) {
    server.registerTool(
      'delete_saved_search',
      {
        title: 'Delete a saved search',
        description: "Delete one of the user's saved searches (the photos stay as they are).",
        inputSchema: z.object({ search: z.string().describe('Its name or id') }),
        annotations: { destructiveHint: true, openWorldHint: false },
      },
      handle(async ({ search }) => {
        const found = await savedSearch(api, search);
        await api.delete(`/api/filter-presets/${found.id}`);
        return json({ deleted: found.name });
      }),
    );
  }
}
