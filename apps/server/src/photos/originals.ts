/**
 * Original files: checking which the user has, uploading and serving them
 * (registered by `photoRoutes`, in `routes.ts`, behind its `requireUser`).
 */
import { type Photo } from '@rawtisserie/api';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { currentUser } from '../auth/routes.ts';
import { db, photos, sql } from '../db.ts';
import type { RenderQueue } from '../render/queue.ts';
import { versionDto } from './dto.ts';
import { sendOriginal } from './library.ts';
import { sendFast } from './fast.ts';
import type { ZoomRenderer } from '../render/zoom.ts';
import { type SkipKind, ingestFile, versionFor } from './ingest.ts';

import { agents, notForAgents } from '../mcp/exposure.ts';
import { Id, Sha256, findVersion } from './routes.ts';

export function originalRoutes(
  app: FastifyInstance,
  { renderQueue, zoom }: { renderQueue: RenderQueue; zoom: ZoomRenderer },
) {
  // ── Photos (original files) ───────────────────────────────────────────────

  /**
   * Which of these files the user has: in the library, only in the trash, or deleted for
   * good. By SHA-256 (`hashes`), or before hashing them by name, size and modification
   * time (`files`, as the upload recorded them: files imported before that aren't found,
   * and a file deleted for good is only known by its hash). An import asks before
   * sending them; the upload checks again.
   */
  app.post('/api/photos/check', { config: { mcp: agents('start_import') } }, async (request) => {
    const { hashes = [], files = [] } = z
      .object({
        hashes: z.array(Sha256).max(1000).optional(),
        files: z
          .array(z.object({ name: z.string().max(1000), size: z.number().int().min(0), modified: z.number().int() }))
          .max(5000)
          .optional(),
      })
      .refine((b) => b.hashes?.length || b.files?.length, 'Nothing to check')
      .parse(request.body);
    const user = currentUser(request);
    const rows = hashes.length
      ? ((await db.query(sql`
          SELECT p.sha256, p.original_filename AS filename,
            (SELECT v.id FROM versions v WHERE v.photo_id = p.id AND v.trashed_at IS NULL
              ORDER BY v.position, v.id LIMIT 1) AS version_id
          FROM photos p WHERE p.owner_id = ${user.id} AND p.sha256 = ANY(${hashes})`)) as {
          sha256: string;
          filename: string;
          version_id: string | null;
        }[])
      : [];
    const deleted = hashes.length
      ? ((await db.query(sql`
          SELECT sha256 FROM deleted_originals WHERE owner_id = ${user.id} AND sha256 = ANY(${hashes})`)) as {
          sha256: string;
        }[])
      : [];
    const byName = files.length
      ? ((await db.query(sql`
          SELECT DISTINCT ON (f.i) f.i,
            EXISTS (SELECT 1 FROM versions v WHERE v.photo_id = p.id AND v.trashed_at IS NULL) AS in_library
          FROM jsonb_to_recordset(${JSON.stringify(files.map((f, i) => ({ ...f, i })))}::jsonb)
            AS f(i int, name text, size bigint, modified bigint)
          JOIN photos p ON p.owner_id = ${user.id} AND p.original_filename = f.name AND p.file_size = f.size
            AND p.file_modified_at = 'epoch'::timestamptz + f.modified * interval '1 millisecond'
          ORDER BY f.i, in_library DESC`)) as { i: number; in_library: boolean }[])
      : [];
    const known = new Set(rows.map((r) => r.sha256));
    return {
      files: [
        ...rows.map((r) => ({
          sha256: r.sha256,
          status: r.version_id ? ('library' as const) : ('trash' as const),
          filename: r.filename,
          /** Its first version in the library. */
          ...(r.version_id && { versionId: r.version_id }),
        })),
        ...deleted.filter((d) => !known.has(d.sha256)).map((d) => ({ sha256: d.sha256, status: 'deleted' as const })),
      ],
      /** By index in `files`: those found. */
      named: byName.map((r) => ({ index: r.i, status: r.in_library ? ('library' as const) : ('trash' as const) })),
    };
  });

  /**
   * Upload one or more RAW files (multipart/form-data, field name `files`). Each gets one
   * version, marked with `import` (the client's id for this import) when given. A file
   * deleted before (for good, or only in the trash) is skipped unless `allowDeleted`.
   */
  app.post(
    '/api/photos',
    {
      config: {
        mcp: notForAgents('files sent from the browser in one request: agents import through start_import’s addresses'),
      },
    },
    async (request, reply) => {
      const user = currentUser(request);
      const query = z
        .object({
          import: z.uuid().optional(),
          allowDeleted: z.enum(['true', 'false']).optional(),
          /** The file's modification time (ms since the epoch), as the browser saw it. */
          modified: z.coerce.number().int().optional(),
        })
        .parse(request.query);
      const importId = query.import ?? null;
      // When it began, for the library's list of imports (its versions are counted there).
      if (importId)
        await db.query(sql`INSERT INTO imports (owner_id, id) VALUES (${user.id}, ${importId}) ON CONFLICT DO NOTHING`);
      const created: Photo[] = [];
      const skipped: { filename: string; kind: SkipKind; reason: string }[] = [];

      for await (const part of request.files()) {
        const filename = path.basename(part.filename || 'unnamed');
        const result = await ingestFile(user.id, filename, part.file, {
          allowDeleted: query.allowDeleted === 'true',
          version: { import_id: importId },
          modifiedAt: query.modified === undefined ? null : new Date(query.modified),
        });
        const taken = await versionFor(result, filename, { import_id: importId });
        if ('skipped' in taken) {
          skipped.push(taken.skipped);
          continue;
        }
        created.push(versionDto(await findVersion(user.id, taken.versionId)));
        renderQueue.enqueue(taken.versionId);
      }
      return reply.code(created.length ? 201 : 200).send({ created, skipped });
    },
  );

  app.get(
    '/api/photos/:id/original',
    {
      config: {
        mcp: notForAgents('original files, for the browser’s developer: agents see renders'),
        rateLimit: false,
      },
    },
    async (request, reply) => {
      const { id } = Id.parse(request.params);
      return sendOriginal(reply, await photos(db).findOne({ id, owner_id: currentUser(request).id }));
    },
  );

  /** The original's fast copy (roadmap 10.4), made the first time it's asked for. */
  app.get(
    '/api/photos/:id/fast',
    { config: { mcp: notForAgents('a light copy of the original, for the browser’s developer: agents see renders') } },
    async (request, reply) => {
      const { id } = Id.parse(request.params);
      return sendFast(reply, await photos(db).findOne({ id, owner_id: currentUser(request).id }), zoom);
    },
  );

  // By its hash: what multiple exposures refer to another photo by, and its fast copy
  // (roadmap 10.4), which the developer blends in while in Fast mode.
  app.get(
    '/api/originals/:sha256/fast',
    { config: { mcp: notForAgents('a light copy of an original, for the browser’s developer: agents see renders') } },
    async (request, reply) => {
      const sha256 = Sha256.parse((request.params as { sha256: string }).sha256);
      return sendFast(reply, await photos(db).findOne({ sha256, owner_id: currentUser(request).id }), zoom);
    },
  );
  app.get(
    '/api/originals/:sha256',
    {
      config: {
        mcp: notForAgents('original files, for the browser’s developer: agents see renders'),
        rateLimit: false,
      },
    },
    async (request, reply) => {
      const sha256 = Sha256.parse((request.params as { sha256: string }).sha256);
      return sendOriginal(reply, await photos(db).findOne({ sha256, owner_id: currentUser(request).id }));
    },
  );
}
