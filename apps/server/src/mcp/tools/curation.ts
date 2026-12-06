/** Rating, flags, labels and versions: the agents' tools (see `../tools.ts`). */
/**
 * The MCP server's tools (roadmap 8.17), by scope: `read`, `curate`, `edit` and `delete`.
 * Each goes through the app's routes as the token's user (`Api`): the same queries,
 * checks and limits as the app's requests. Results are JSON text (and images, as JPEG).
 */
import { MAX_FILTER_IDS, type CurateBatchResult, type PhotoDetail } from '@rawtisserie/api';
import { z } from 'zod';
import { CurateEntrySchema, MAX_CURATE } from '../../photos/curate.ts';
import { BulkPatchFields, CurationFields, VersionPatch } from '../../photos/routes.ts';
import { agentFields } from '../values.ts';
import { Uuid, Target, json, refused, handle, apiTarget, DryRun, brief } from './common.ts';
import type { ToolContext } from '../tools.ts';

export function registerCuration({ server, api, has, links }: ToolContext) {
  if (has('curate')) {
    server.registerTool(
      'curate_photos',
      {
        title: 'Rate, flag, label, tag or correct the metadata of photos',
        description:
          'Set the rating, flag or colour label of photos, and add or remove tags, by ids or by filters (every ' +
          'photo they match, in the library: not those in the trash). It also corrects metadata that holds for a ' +
          'whole shoot (camera, lens, focal length, f-number, GPS, artist, copyright; null clears a correction): ' +
          "that is the photo's, so every version of it changes, including versions the target leaves out. " +
          'Answers how many changed, and how many already ' +
          'were as asked (unchanged). To rename, merge ' +
          'or delete a tag everywhere, trashed photos included, use rename_tag, merge_tags, delete_tag or ' +
          'bulk_update_tags instead: adding and removing tags here leaves the old one on trashed photos.',
        inputSchema: z.object({ target: Target, ...agentFields(BulkPatchFields.partial().shape) }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ target, ...patch }) => {
        const { count, unchanged } = await api.post<{ count: number; unchanged: number }>('/api/versions/bulk', {
          ...(await apiTarget(api, target)),
          patch,
        });
        return json({ changed: count, unchanged });
      }),
    );

    server.registerTool(
      'curate_batch',
      {
        title: 'Rate, flag, label or tag photos, each its own way',
        description:
          `A different change for each photo in one call (up to ${MAX_CURATE} entries), in order, all or nothing: ` +
          'each entry names one version, by id or by its file name ({ file: "SWE00788.ARW" }, or the name without ' +
          'its extension; with captured, a day or an ISO time, when the name repeats across years), and sets its ' +
          'rating, flag or colour label, or adds and removes tags. Check with dryRun first (nothing is kept): it ' +
          'answers each entry that would change something, before and after, and how many were already as asked. ' +
          'An entry that can’t be done (no such version, a name meaning several: their ids are listed) stops the ' +
          'whole batch. For the same change on many photos, curate_photos is simpler.',
        inputSchema: z.object({
          entries: z
            .array(z.object({ target: CurateEntrySchema.shape.target, ...agentFields(CurationFields.partial().shape) }))
            .min(1)
            .max(MAX_CURATE),
          dryRun: DryRun,
        }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ entries, dryRun }) => {
        const result = await api.post<CurateBatchResult>('/api/versions/batch', { entries, dryRun: !!dryRun });
        const problems = result.entries.filter((e) => e.problem);
        if (problems.length && !dryRun)
          return refused(
            `Nothing was changed: ${problems
              .map(
                (p) =>
                  `entry ${p.index}: ${p.problem}` +
                  (p.candidates?.length
                    ? ` (${p.candidates.map((c) => `${c.id} ${c.filename} ${c.capturedAt ?? 'not read yet'}${c.versionName ? ` “${c.versionName}”` : ''}`).join('; ')})`
                    : ''),
              )
              .join('; ')}`,
          );
        const ids = [...new Set(result.entries.flatMap((e) => (e.id ? [e.id] : [])))];
        return json({
          ...(dryRun && {
            dryRun: problems.length
              ? 'nothing was changed; the entries with a problem would stop it'
              : 'nothing was changed',
          }),
          changed: result.changed,
          unchanged: result.unchanged,
          entries: result.entries,
          ...(!dryRun &&
            ids.length > 0 &&
            ids.length <= MAX_FILTER_IDS && { link: links.library(ids.map((id) => `id=${id}`).join('&')) }),
        });
      }),
    );

    server.registerTool(
      'set_photo_details',
      {
        title: "Set a photo's details",
        description:
          'Set the details of one version, as its info panel does: title, description, version name, rating, flag, ' +
          'colour label, all its tags, and corrections of the metadata (capture time, camera, lens, exposure, GPS, ' +
          "artist, copyright: the photo's, every version's). Only the fields given change; null clears one.",
        inputSchema: z.object({ id: Uuid, ...agentFields(VersionPatch.partial().shape) }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ id, ...patch }) => json(brief(await api.patch<PhotoDetail>(`/api/versions/${id}`, patch)))),
    );

    server.registerTool(
      'move_version',
      {
        title: 'Reorder a version',
        description:
          "Move a version among its photo's versions (get_photo lists them in order): to position 1 for the first.",
        inputSchema: z.object({ id: Uuid, position: z.number().int().min(1) }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ id, position }) => {
        await api.post(`/api/versions/${id}/move`, { position: position - 1 });
        const d = await api.get<PhotoDetail>(`/api/versions/${id}`);
        return json({ versions: d.versions.map((v) => ({ id: v.id, name: v.name, index: v.index })) });
      }),
    );
  }
}
