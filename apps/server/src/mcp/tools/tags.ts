/** Tags: the agents' tools (see `../tools.ts`). */
/**
 * The MCP server's tools (roadmap 8.17), by scope: `read`, `curate`, `edit` and `delete`.
 * Each goes through the app's routes as the token's user (`Api`): the same queries,
 * checks and limits as the app's requests. Results are JSON text (and images, as JPEG).
 */
import { type TagOperation } from '@rawtisserie/api';
import { z } from 'zod';
import { json, refused, handle, DryRun, tagCounts, tagBatch, tagOperation } from './common.ts';
import type { ToolContext } from '../tools.ts';

export function registerTags({ server, api, has, read }: ToolContext) {
  if (has('read')) {
    server.registerTool(
      'list_tags',
      {
        title: 'List tags',
        description:
          'Every tag of the library (each level of the paths), with how many photos in the library have it or one ' +
          'under it (photos, what the app shows) and how many in the trash (trashedPhotos). Tags only trashed ' +
          'photos have are listed too (photos 0), as are tags made without photos (both 0). Renaming, merging and ' +
          'deleting tags changes trashed photos too.',
        inputSchema: z.object({}),
        annotations: read,
      },
      handle(async () => json(await tagCounts(api))),
    );
  }

  if (has('curate')) {
    server.registerTool(
      'rename_tag',
      {
        title: 'Rename or move a tag',
        description:
          'Rename a tag, or move it by giving another path ("Alice" → "People|Alice"), with the tags under it, on ' +
          'every photo, those in the trash too (so a restore brings back none of the old name). Answers how many ' +
          'changed in the library (photos) and in the trash (trashedPhotos); dryRun answers it changing nothing. ' +
          (has('delete')
            ? 'Merging into a tag that exists is merge_tags; many changes at once are bulk_update_tags.'
            : "Renaming onto a tag that exists would merge them, which this connection can't: merging needs the " +
              'delete scope, which the user grants when connecting. Many renames at once are bulk_update_tags.'),
        inputSchema: z.object({ from: z.string(), to: z.string(), dryRun: DryRun }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ from, to, dryRun }) => tagOperation(api, { op: 'rename', from, to }, dryRun)),
    );

    server.registerTool(
      'bulk_update_tags',
      {
        title: 'Rename, merge or delete tags in bulk',
        description:
          'Many tag changes at once (up to 500), in the order given, all or nothing: rename (or move: another path), ' +
          (has('delete') ? 'merge (into a tag, existing or not) and delete, ' : '') +
          'each with the tags under it, on every photo, those in the trash too. Order matters: move a tag out ' +
          '("People|Alice|Kids" → "People|Kids") before renaming or deleting its parent. Check with dryRun first ' +
          '(nothing is kept): each operation answers how many photos it changes in the library (photos) and in the ' +
          'trash (trashedPhotos), after those before it, or the conflict that stops the batch (a tag that does not ' +
          'exist, a rename onto one that does). Read the tags with list_tags.' +
          (has('delete')
            ? ''
            : " Merging and deleting need the delete scope, which this connection doesn't have (the user grants it " +
              'when connecting).'),
        inputSchema: z.object({
          operations: z
            .array(
              z.object({
                op: z.enum(has('delete') ? ['rename', 'merge', 'delete'] : ['rename']),
                from: z.string().describe('The tag, as a path ("People|Alice")'),
                to: z.string().optional().describe('Its new path (rename), or the tag it merges into (merge)'),
              }),
            )
            .min(1)
            .max(500),
          dryRun: DryRun,
        }),
        annotations: { destructiveHint: has('delete'), openWorldHint: false },
      },
      handle(async ({ operations, dryRun }) => {
        const ops: TagOperation[] = [];
        for (const [i, { op, from, to }] of operations.entries()) {
          if (op !== 'delete' && to === undefined) return refused(`Operation ${i + 1} (${op}) needs “to”`);
          if (op !== 'rename' && !has('delete'))
            return refused(`Operation ${i + 1}: ${op} needs the delete scope, which this connection doesn't have`);
          ops.push(op === 'delete' ? { op, from } : { op, from, to: to! });
        }
        return tagBatch(api, ops, dryRun);
      }),
    );

    server.registerTool(
      'create_tag',
      {
        title: 'Create a tag',
        description:
          'Add a tag no photo has yet (a path: "People|Alice"), so that it is offered in the app; tagging a photo ' +
          '(curate_photos) makes tags too.',
        inputSchema: z.object({ tag: z.string() }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ tag }) => json(await api.post('/api/tags', { tag }))),
    );
  }

  if (has('delete')) {
    server.registerTool(
      'delete_tag',
      {
        title: 'Delete a tag',
        description:
          'Remove a tag, and the tags under it, from every photo, those in the trash too (the photos stay). Answers ' +
          'how many changed in the library (photos) and in the trash (trashedPhotos); check with dryRun first.',
        inputSchema: z.object({ tag: z.string(), dryRun: DryRun }),
        annotations: { destructiveHint: true, openWorldHint: false },
      },
      handle(async ({ tag, dryRun }) => tagOperation(api, { op: 'delete', from: tag }, dryRun)),
    );

    server.registerTool(
      'merge_tags',
      {
        title: 'Merge tags',
        description:
          'Merge a tag into another (it and those under it get its name, on every photo, those in the trash too). ' +
          'Answers how many changed in the library (photos) and in the trash (trashedPhotos); dryRun answers it ' +
          'changing nothing.',
        inputSchema: z.object({ from: z.string(), into: z.string(), dryRun: DryRun }),
        annotations: { destructiveHint: true, openWorldHint: false },
      },
      handle(async ({ from, into, dryRun }) => tagOperation(api, { op: 'merge', from, to: into }, dryRun)),
    );
  }
}
