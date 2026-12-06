/** Imports, and merging JPEGs into their RAW files: the agents' tools (see `../tools.ts`). */
/**
 * The MCP server's tools (roadmap 8.17), by scope: `read`, `curate`, `edit` and `delete`.
 * Each goes through the app's routes as the token's user (`Api`): the same queries,
 * checks and limits as the app's requests. Results are JSON text (and images, as JPEG).
 */
import { type MergeRequest, type MergeResult, type Photo } from '@rawtisserie/api';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ApiError, queryString } from '../api.ts';
import {
  Uuid,
  Target,
  json,
  refused,
  handle,
  collectionPaths,
  apiTarget,
  DryRun,
  ImportFields,
  LeaveTags,
  mergeBrief,
  type ImportUploads,
  TAKE_IN_MS,
  FINISH_MS,
} from './common.ts';
import type { ToolContext } from '../tools.ts';

export function registerImports({ server, api, has, origin, links }: ToolContext) {
  if (has('curate')) {
    server.registerTool(
      'start_import',
      {
        title: 'Import files: start',
        description:
          "Import RAW files or images from where you are (the user's computer) into the library: the files don't " +
          "go through tool calls. Give each file's name, size and SHA-256 (sha256sum or shasum -a 256): those the " +
          'library has already (or its trash, or deleted before) are answered as skipped, sending nothing. Each other ' +
          'file gets an upload address of its own, valid some hours and only for it: send the whole file there with ' +
          'a PUT (curl -sS --fail-with-body -T <file> <url>; send it again if it fails), then call finish_import. ' +
          "Collection, tags, rating, label and flag are given for all files, or per file (the file's win). Sidecars " +
          "(.xmp) aren't read: give what they say as tags, rating and label. Files the server won't start yet (too " +
          'many uploads in progress) are answered as notStarted, after those that got an address.' +
          (has('delete')
            ? ' A file given replaces (a version in the library: its JPEG) is its RAW: finish_import merges the ' +
              'JPEG into it, as merge_photos does.'
            : ''),
        inputSchema: z.object({
          files: z
            .array(
              z.object({
                name: z.string().min(1).max(500).describe('Its file name (SWE02605.ARW)'),
                size: z.number().int().min(1).describe('In bytes'),
                sha256: z
                  .string()
                  .regex(/^[0-9a-fA-F]{64}$/)
                  .describe('Its SHA-256, in hex'),
                modified: z.string().optional().describe('When it was last modified (ISO 8601)'),
                ...ImportFields,
                ...(has('delete') && {
                  replaces: Uuid.optional().describe(
                    'The version (a JPEG of the same capture) this RAW file replaces: merged into it once in',
                  ),
                }),
              }),
            )
            .min(1)
            .max(200),
          ...ImportFields,
          allowDeleted: z
            .boolean()
            .optional()
            .describe('Import files deleted before, or only in the trash (they come back as new versions)'),
          import: Uuid.optional().describe(
            "An import started before (start_import's answer): its files are added to it",
          ),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ files, allowDeleted, import: given, ...all }) => {
        const hashes = [...new Set(files.map((f) => f.sha256.toLowerCase()))];
        const { files: known } = await api.post<{
          files: { sha256: string; status: 'library' | 'trash' | 'deleted'; filename?: string; versionId?: string }[];
        }>('/api/photos/check', { hashes });
        const knownBy = new Map(known.map((k) => [k.sha256, k]));
        const importId = given ?? randomUUID();
        const send: { name: string; url: string; size: number }[] = [];
        const skipped: { name: string; reason: string; versionId?: string }[] = [];
        const seen = new Set<string>();
        let expiresAt: string | undefined;
        // Files not started because the server refused one (too many uploads in progress, a
        // rate limit): those started before keep their addresses, answered with the rest.
        const refused: { names: string[]; reason: string }[] = [];
        for (const [index, file] of files.entries()) {
          const sha256 = file.sha256.toLowerCase();
          const k = knownBy.get(sha256);
          if (seen.has(sha256)) {
            skipped.push({ name: file.name, reason: 'The same file as another one given' });
            continue;
          }
          seen.add(sha256);
          if (k?.status === 'library') {
            skipped.push({
              name: file.name,
              reason: `Already in the library as ${k.filename}`,
              ...(k.versionId && { versionId: k.versionId }),
            });
            continue;
          }
          if (k && !allowDeleted) {
            skipped.push({
              name: file.name,
              reason:
                k.status === 'trash'
                  ? 'In the trash (restore_photos brings it back; allowDeleted imports it again as a new version)'
                  : 'Deleted for good before (allowDeleted imports it again)',
            });
            continue;
          }
          // The file's own fields win over those given for all.
          const fields = {
            ...all,
            ...Object.fromEntries(Object.entries(file).filter(([, v]) => v !== undefined)),
          } as typeof file;
          const replaces = (file as { replaces?: string }).replaces;
          const modified = fields.modified ? Date.parse(fields.modified) : NaN;
          const started = await api
            .post<{
              id?: string;
              link?: string;
              linkExpiresAt?: string;
              skipped?: { reason: string };
            }>('/api/uploads', {
              name: file.name,
              size: file.size,
              ...(Number.isFinite(modified) && { modified }),
              import: importId,
              allowDeleted: !!allowDeleted,
              link: true,
              ...(fields.collection && { collection: fields.collection.split('|').map((n) => n.trim()) }),
              ...(fields.tags && { tags: fields.tags }),
              ...(fields.rating !== undefined && { rating: fields.rating }),
              ...(fields.label && { label: fields.label }),
              ...(fields.flag && { flag: fields.flag }),
              ...(replaces && { replaces }),
            })
            .catch((err: unknown) => {
              // Refused before any was started: the call failed as a whole, nothing to keep.
              if (!(err instanceof ApiError) || !send.length) throw err;
              refused.push({ names: files.slice(index).map((f) => f.name), reason: err.message });
              return null;
            });
          if (!started) break;
          if (started.skipped) {
            skipped.push({ name: file.name, reason: started.skipped.reason });
            continue;
          }
          send.push({ name: file.name, url: `${origin}/api/upload-links/${started.link}`, size: file.size });
          expiresAt = started.linkExpiresAt;
        }
        return json({
          import: importId,
          ...(send.length && {
            send,
            expiresAt,
            next:
              'PUT each file to its url (curl -sS --fail-with-body -T <file> <url>; a GET of the url says how much ' +
              `arrived), then finish_import with import ${importId}`,
          }),
          ...(skipped.length && { skipped }),
          ...(refused[0] && {
            notStarted: refused[0].names,
            notStartedNote:
              `Refused (${refused[0].reason}): send the files above, call finish_import, ` +
              `then give these to start_import again with import ${importId}`,
          }),
          link: links.library(queryString({ import: importId })),
        });
      }),
    );

    server.registerTool(
      'finish_import',
      {
        title: 'Import files: finish',
        description:
          'Take in the files of an import (start_import) that were sent whole: each becomes a photo in the library, ' +
          'rendered in the background. Answers the new versions, the files skipped and why, and those not all sent ' +
          '(send them again, then call this again; abandon drops them). It takes in what it can in under a minute: ' +
          'if some are left (waiting), call it again, as many times as it says.' +
          (has('delete')
            ? ' Files that replace a JPEG are merged into it once their capture time is read (their first render), ' +
              'by this call or a later one: those not read yet are answered as toMerge. Call it again a few ' +
              'minutes later to merge them (or merge_photos with the pairs).'
            : ''),
        inputSchema: z.object({
          import: Uuid,
          abandon: z.boolean().optional().describe('Drop the files not all sent, rather than wait for them'),
          ...(has('delete') && { leaveTags: LeaveTags }),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async (args) => {
        const { import: importId, abandon } = args;
        const leaveTags = 'leaveTags' in args ? (args.leaveTags as string[] | undefined) : undefined;
        const started = Date.now();
        const listUploads = () => api.get<ImportUploads>(`/api/uploads?${queryString({ import: importId })}`);
        const { uploads } = await listUploads();
        const created: { name: string; id: string }[] = [];
        const skipped: { name: string; reason: string }[] = [];
        const notSent: { name: string; received: number; size: number }[] = [];
        const failed: { name: string; error: string }[] = [];
        let waiting = 0;
        for (const u of uploads) {
          // Clients give up on a call after a while: the rest is for the next one.
          if (Date.now() - started > TAKE_IN_MS) {
            waiting++;
            continue;
          }
          if (u.offset !== u.size) {
            if (abandon) await api.delete(`/api/uploads/${u.id}`);
            else notSent.push({ name: u.filename, received: u.offset, size: u.size });
            continue;
          }
          try {
            const done = await api.post<{ created: Photo[]; skipped: { reason: string }[] }>(
              `/api/uploads/${u.id}/complete`,
            );
            for (const s of done.skipped) skipped.push({ name: u.filename, reason: s.reason });
            const first = done.created[0];
            if (first) created.push({ name: u.filename, id: first.id });
          } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            failed.push({ name: u.filename, error: err.message });
          }
        }
        // The import's RAWs waiting to replace their JPEGs, whichever call took them in: merged
        // once their capture time is read (their first render), as long as that takes here.
        let merged: ReturnType<typeof mergeBrief> | undefined;
        const pair = ({ source, target }: { source: string; target: string }) => ({ source, target });
        let toMerge = (await listUploads()).merges.map(pair);
        if (toMerge.length && has('delete')) {
          let ready: typeof toMerge = [];
          for (;;) {
            const { merges } = await listUploads();
            toMerge = merges.map(pair);
            ready = merges.filter((m) => m.renderStatus !== 'pending').map(pair);
            if (ready.length === toMerge.length || Date.now() - started > FINISH_MS) break;
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }
          const mergePairs = (pairs: typeof ready) =>
            api.post<MergeResult>('/api/versions/merge', { pairs, leaveTags } satisfies MergeRequest);
          if (ready.length) {
            let result = await mergePairs(ready);
            // A refused pair stops a merge: the others go without it, and it's answered.
            const { refused } = result;
            const rest = ready.filter((p) => !refused.some((r) => r.source.id === p.source));
            if (!result.applied && refused.length && rest.length) {
              result = { ...(await mergePairs(rest)), refused };
              ready = rest;
            }
            merged = mergeBrief(result, await collectionPaths(api));
            if (result.applied) toMerge = toMerge.filter((p) => !ready.some((r) => r.target === p.target));
          }
        }
        const { total } = await api.get<{ total: number }>(
          `/api/versions?${queryString({ import: importId, limit: 1 })}`,
        );
        return json({
          import: importId,
          created,
          ...(skipped.length && { skipped }),
          ...(notSent.length && {
            notSent,
            note: 'Not all of these arrived: PUT them again to their addresses, then call finish_import again',
          }),
          ...(failed.length && { failed }),
          ...(waiting && {
            waiting,
            waitingNote: 'Not taken in yet (this call ran out of time): call finish_import again',
          }),
          ...(merged && { merged }),
          ...(toMerge.length && {
            toMerge,
            toMergeNote:
              'Not merged yet (still rendering, or refused above): call finish_import again in a few minutes, ' +
              'or merge_photos with these pairs',
          }),
          versionsInImport: total,
          link: links.library(queryString({ import: importId })),
        });
      }),
    );
  }

  if (has('delete') && has('curate')) {
    server.registerTool(
      'merge_photos',
      {
        title: 'Merge JPEGs into their RAW files',
        description:
          "Merge images (a camera's JPEGs, culled and tagged before their RAW files were in the library) into the " +
          'RAW files of the same captures, then move them to the trash. The RAW gets the tags (but leaveTags), ' +
          'the higher rating, and the label, flag, title and description it lacks; its photo goes to the ' +
          "image's collection. The image's edits don't carry over. Checked: the source is an image and the " +
          'target a RAW file of the same camera captured within a second, or it is refused. Give pairs, or find ' +
          "(the images, by ids or filters): each one's RAW is found by capture time, the file names (a date " +
          'prefix ignored) telling apart a burst; those without a single one are answered as unpaired and left ' +
          'alone. All or nothing: a refused pair stops it. Check with dryRun first.',
        inputSchema: z.object({
          pairs: z
            .array(z.object({ source: Uuid.describe('The image (JPEG)'), target: Uuid.describe('Its RAW file') }))
            .min(1)
            .max(500)
            .optional(),
          find: Target.optional().describe('Or the images whose RAW files are to be found'),
          leaveTags: LeaveTags,
          dryRun: DryRun,
        }),
        annotations: { destructiveHint: true, openWorldHint: false },
      },
      handle(async ({ pairs, find, leaveTags, dryRun }) => {
        if (!pairs === !find) return refused('Give either pairs or find');
        const result = await api.post<MergeResult>('/api/versions/merge', {
          ...(pairs && { pairs }),
          ...(find && { find: await apiTarget(api, find) }),
          leaveTags,
          dryRun: !!dryRun,
        } satisfies MergeRequest);
        return json(mergeBrief(result, await collectionPaths(api)));
      }),
    );
  }
}
