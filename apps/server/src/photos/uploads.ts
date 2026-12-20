/**
 * Uploads in chunks (roadmap 8.2), so that an interrupted one resumes where it stopped
 * instead of sending a 60 MB file again. An upload is created with what the file is
 * (`POST /api/uploads`: checked for its type, size and the quota before any byte is
 * sent), filled in order (`PUT /api/uploads/:id`, each chunk at the offset the server
 * has, which `GET` tells), then taken in like `POST /api/photos` (`…/complete`). The
 * bytes stay on local disk (`STORAGE_DIR/tmp/uploads`) until then; uploads left
 * untouched for `ABANDONED_AFTER` are deleted.
 */
import { COLOR_LABELS } from '@rawtisserie/api';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { MAX_IMPORTED_EDITS_LENGTH, detectImportedEdits } from '@rawtisserie/pipeline';
import { fits, quotaExceeded, storageUsage } from '../accounts/quota.ts';
import { currentUser, requireUser } from '../auth/routes.ts';
import { config } from '../config.ts';
import { HttpError } from '../errors.ts';
import { RATE_LIMITS } from '../limits.ts';
import { db, sql, uploads, versions } from '../db.ts';
import type Uploads from '../__generated__/uploads.ts';
import type Versions from '../__generated__/versions.ts';
import type { RenderQueue } from '../render/queue.ts';
import { VERSIONS_FROM, VERSION_COLUMNS, type VersionRow, versionDto } from './dto.ts';
import { type SkipKind, UNSUPPORTED, ingestReceived, isSupportedName, versionFor } from './ingest.ts';
import { CollectionPath, collectionAt } from './collections.ts';
import { Tag, redirected, tagRedirects } from './tags.ts';
import { MAX_COUNT, checkCount } from '../limits.ts';
import { agents, notForAgents } from '../mcp/exposure.ts';

/** The most a chunk may hold (the app sends 8 MiB). */
export const MAX_CHUNK = 16 * 1024 * 1024;
const ABANDONED_AFTER = 24 * 3600_000;
const SWEEP_EVERY = 3600_000;

const uploadsDir = () => path.join(config.storageDir, 'tmp', 'uploads');
const fileOf = (id: string) => path.join(uploadsDir(), id);
/** Bytes received so far. */
const received = async (id: string) => (await stat(fileOf(id)).catch(() => null))?.size ?? null;

/** An error answered with more than its message (`offset`, for the app to resume from). */
class UploadError extends HttpError {
  body: Record<string, unknown>;
  constructor(statusCode: number, message: string, body: Record<string, unknown> = {}) {
    super(statusCode, message);
    this.body = body;
  }
}

/** What a version gets from its files (an upload's own, and each of darktable's duplicates). */
const VersionFields = z.object({
  /** What the file says about itself (its XMP, sidecars, its JPEG). */
  tags: z.array(Tag).max(500).optional(),
  rating: z.number().int().min(0).max(5).optional(),
  label: z.enum(COLOR_LABELS).optional(),
  flag: z.enum(['picked', 'rejected']).optional(),
  /** Its name in the application it comes from (darktable's version name). */
  versionName: z.string().trim().max(200).optional(),
  /** Edits made in another application (a darktable sidecar), imported when it's first rendered. */
  importedEdits: z.string().max(MAX_IMPORTED_EDITS_LENGTH).optional(),
});

/** `VersionFields` as an upload keeps them (its columns, and each of its `duplicates`). */
type UploadColumns = Pick<Uploads, 'tags' | 'rating' | 'color_label' | 'flag' | 'version_name' | 'imported_edits'>;

const uploadColumns = (f: z.infer<typeof VersionFields>): UploadColumns => ({
  tags: [...new Set(f.tags ?? [])],
  rating: f.rating ?? 0,
  color_label: f.label ?? null,
  flag: f.flag ?? null,
  version_name: f.versionName || null,
  // Only what we import: the sidecar may carry other applications' data too.
  imported_edits: f.importedEdits && detectImportedEdits(f.importedEdits) ? f.importedEdits : null,
});

const versionColumns = (u: UploadColumns): Partial<Versions> => ({
  tags: u.tags,
  rating: u.rating,
  color_label: u.color_label as Versions['color_label'],
  flag: u.flag as Versions['flag'],
  name: u.version_name,
  imported_edits: u.imported_edits,
});

/**
 * More versions of `versionId`'s photo, after its others (darktable's duplicates), as many
 * as the photo may still have. Returns their ids.
 */
async function addDuplicates(versionId: string, duplicates: Partial<Versions>[]): Promise<string[]> {
  if (!duplicates.length) return [];
  return db.tx(async (tx) => {
    const [version] = await versions(tx).find({ id: versionId }).select('photo_id').all();
    const photo_id = version!.photo_id;
    // Locked: positions follow the others'.
    const siblings = (await tx.query(sql`
      SELECT position FROM versions WHERE photo_id = ${photo_id} ORDER BY position FOR UPDATE`)) as {
      position: number;
    }[];
    const room = Math.max(0, MAX_COUNT.versionsPerPhoto - siblings.length);
    const last = Math.max(0, ...siblings.map((s) => s.position));
    const ids: string[] = [];
    for (const [i, columns] of duplicates.slice(0, room).entries()) {
      const [row] = await versions(tx).insert({ ...columns, photo_id, position: last + 1 + i });
      ids.push(row!.id);
    }
    return ids;
  });
}

/**
 * The versions an upload made (`complete` taken in, though its answer was lost): its
 * photo's, of its import, its own first like `complete` answers them.
 */
async function madeBy(ownerId: string, row: Uploads): Promise<VersionRow[]> {
  return (await db.query(sql`
    SELECT ${VERSION_COLUMNS} FROM ${VERSIONS_FROM}
    WHERE p.owner_id = ${ownerId} AND p.sha256 = ${row.sha256} AND v.trashed_at IS NULL
      AND v.import_id IS NOT DISTINCT FROM ${row.import_id}
    ORDER BY v.position, v.id`)) as VersionRow[];
}

/** Uploads with a chunk being written: one at a time each. */
const writing = new Set<string>();

/** How long an upload's address (`link`, for an agent's HTTP client) takes the file. */
export const LINK_LIFETIME_MS = 12 * 3600_000;
const hashLink = (token: string) => createHash('sha256').update(token).digest('base64url');

/**
 * Write `stream` at `offset` (what the server has; null: from the start again, dropping
 * what it had), at most `max` bytes and never past the upload's size. Answers the new
 * offset; a request cut short keeps what arrived.
 */
async function append(row: Uploads, stream: Readable, offset: number | null, declared: number, max: number) {
  if (writing.has(row.id)) throw new UploadError(409, 'A chunk is being written', { offset: await received(row.id) });
  writing.add(row.id);
  try {
    const have = await received(row.id);
    if (have === null) throw new UploadError(404, 'Upload not found');
    if (offset !== null && offset !== have)
      throw new UploadError(409, 'Not at the end of what was received', { offset: have });
    const start = offset ?? 0;
    // Refused before reading it, when it says how long it is.
    if (declared > max || start + declared > row.size) throw new UploadError(413, 'Too much data');
    let length = 0;
    stream.on('data', (chunk: Buffer) => {
      length += chunk.length;
      if (length > max || start + length > row.size) stream.destroy(new UploadError(413, 'Too much data'));
    });
    await pipeline(stream, createWriteStream(fileOf(row.id), { flags: offset === null ? 'w' : 'a' }));
    await uploads(db).update({ id: row.id }, { updated_at: new Date() });
    return start + length;
  } finally {
    writing.delete(row.id);
  }
}

/** An open upload as `GET /api/uploads` lists it. */
const listed = async (row: Uploads) => ({
  id: row.id,
  filename: row.filename,
  size: row.size,
  offset: (await received(row.id)) ?? 0,
  replaces: row.replaces,
});

export async function uploadRoutes(app: FastifyInstance, { renderQueue }: { renderQueue: RenderQueue }) {
  app.addHook('preHandler', requireUser);
  // Chunks are read as a stream, counted as they come (`MAX_CHUNK`).
  app.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));
  // Not the API's limit: an import's requests come as fast as the files are read.
  const limited = {
    config: {
      rateLimit: RATE_LIMITS.uploads,
      mcp: agents('start_import'),
    },
  };

  const find = async (ownerId: string, id: string): Promise<Uploads> => {
    const row = z.uuid().safeParse(id).success ? await uploads(db).findOne({ id, owner_id: ownerId }) : null;
    if (!row) throw new UploadError(404, 'Upload not found');
    return row;
  };
  const fail = (err: unknown, reply: FastifyReply) => {
    if (err instanceof HttpError)
      return reply.code(err.statusCode).send({ error: err.message, ...(err instanceof UploadError && err.body) });
    throw err;
  };

  /**
   * Start an upload: `{ id }`, or `{ skipped }` (as `POST /api/photos` reports it) when
   * the file can't be taken: not a RAW file, too large, or over the quota.
   */
  app.post('/api/uploads', limited, async (request, reply) => {
    const user = currentUser(request);
    const body = z
      .object({
        name: z.string().trim().min(1).max(500),
        size: z.number().int().min(1),
        /** The file's modification time (ms since the epoch), as the browser saw it. */
        modified: z.number().int().optional(),
        import: z.uuid().optional(),
        allowDeleted: z.boolean().optional(),
        /** The collection it goes to (roadmap 8.14), as a path of names: made if needed. */
        collection: CollectionPath.optional(),
        /**
         * Answer an address that takes the file by itself (`PUT /api/upload-links/:token`,
         * no cookie): for an agent's HTTP client (roadmap 8.21). Shown once, stored hashed.
         */
        link: z.boolean().optional(),
        /** The version (a JPEG) it's the RAW file of: merged into it once in (roadmap 8.20). */
        replaces: z.uuid().optional(),
        /** darktable's duplicates of the photo: more versions, created with it. */
        duplicates: z
          .array(VersionFields)
          .max(MAX_COUNT.versionsPerPhoto - 1)
          .optional(),
      })
      .extend(VersionFields.shape)
      .parse(request.body);
    const filename = path.basename(body.name);
    const skip = (kind: SkipKind, reason: string) => reply.send({ skipped: { filename, kind, reason } });
    if (!isSupportedName(filename)) return skip('unsupported', UNSUPPORTED);
    if (body.size > config.maxUploadBytes) return skip('tooLarge', 'File too large');
    // Uploads not completed yet count too: they're on this server's disk already, or will be.
    const [open] = (await db.query(sql`
      SELECT count(*)::int AS count, coalesce(sum(size), 0)::bigint AS bytes
      FROM uploads WHERE owner_id = ${user.id}`)) as { count: number; bytes: number }[];
    checkCount(open!.count, MAX_COUNT.openUploads, 'uploads in progress');
    const usage = await storageUsage(db, user.id);
    // Files only in the trash are counted already, but that's only known once hashed:
    // `complete` checks again, and such an upload over the quota is taken in then.
    if (!fits(usage, Number(open!.bytes) + body.size)) return skip('quota', quotaExceeded(usage));
    if (body.replaces) {
      const [found] = await db.query(sql`
        SELECT 1 FROM ${VERSIONS_FROM}
        WHERE v.id = ${body.replaces} AND p.owner_id = ${user.id} AND v.trashed_at IS NULL`);
      if (!found) throw new HttpError(404, `No version ${body.replaces} in the library (replaces)`);
    }
    if (body.import)
      await db.query(sql`
        INSERT INTO imports (owner_id, id, agent_name) VALUES (${user.id}, ${body.import}, ${request.actingAgent})
        ON CONFLICT DO NOTHING`);
    const link = body.link ? randomBytes(32).toString('base64url') : null;
    const linkExpiresAt = link ? new Date(Date.now() + LINK_LIFETIME_MS) : null;
    const [row] = await uploads(db).insert({
      owner_id: user.id,
      filename,
      size: body.size,
      file_modified_at: body.modified === undefined ? null : new Date(body.modified),
      import_id: body.import ?? null,
      allow_deleted: body.allowDeleted ?? false,
      ...uploadColumns(body),
      collection: body.collection ?? null,
      // pg-typed encodes jsonb columns itself.
      duplicates: body.duplicates?.length ? body.duplicates.map(uploadColumns) : null,
      link_hash: link && hashLink(link),
      link_expires_at: linkExpiresAt,
      replaces: body.replaces ?? null,
    });
    await mkdir(uploadsDir(), { recursive: true });
    await writeFile(fileOf(row!.id), '');
    return reply
      .code(201)
      .send({ id: row!.id, offset: 0, ...(link && { link, linkExpiresAt: linkExpiresAt!.toISOString() }) });
  });

  /**
   * The uploads of an import not taken in yet (an agent's, to finish it), with what the
   * server has of each; and the merges its files taken in still wait for (`merges`: the
   * JPEG each replaces, both still out of the trash), with the RAW's render status.
   */
  app.get('/api/uploads', { config: { ...limited.config, mcp: agents('finish_import') } }, async (request) => {
    const { import: importId } = z.object({ import: z.uuid() }).parse(request.query);
    const ownerId = currentUser(request).id;
    const rows = (await db.query(sql`
      SELECT * FROM uploads WHERE owner_id = ${ownerId} AND import_id = ${importId}
      ORDER BY created_at, id`)) as Uploads[];
    const merges = (await db.query(sql`
      SELECT s.id AS source, v.id AS target, v.render_status AS "renderStatus"
      FROM ${VERSIONS_FROM} JOIN versions s ON s.id = v.merge_from
      WHERE p.owner_id = ${ownerId} AND v.import_id = ${importId} AND v.trashed_at IS NULL AND s.trashed_at IS NULL
      ORDER BY v.created_at, v.id`)) as { source: string; target: string; renderStatus: string }[];
    return { uploads: await Promise.all(rows.map(listed)), merges };
  });

  /** How much of it the server has. */
  app.get(
    '/api/uploads/:id',
    { config: { ...limited.config, mcp: agents('finish_import') } },
    async (request, reply) => {
      try {
        const row = await find(currentUser(request).id, (request.params as { id: string }).id);
        return { offset: (await received(row.id)) ?? 0, size: row.size };
      } catch (err) {
        return fail(err, reply);
      }
    },
  );

  /**
   * The next chunk, at `Upload-Offset` (what the server has: otherwise 409 with the
   * right `offset`). Answers the new offset. A chunk cut short keeps what arrived.
   */
  app.put(
    '/api/uploads/:id',
    {
      config: {
        ...limited.config,
        mcp: notForAgents('the browser’s chunks: agents send whole files to the address start_import answers'),
      },
    },
    async (request, reply) => {
      const stream = request.body as Readable;
      try {
        const row = await find(currentUser(request).id, (request.params as { id: string }).id);
        const offset = Number(request.headers['upload-offset']);
        const declared = Number(request.headers['content-length'] ?? 0);
        return { offset: await append(row, stream, offset, declared, MAX_CHUNK) };
      } catch (err) {
        stream.resume();
        if (err instanceof HttpError) return fail(err, reply);
        throw err;
      }
    },
  );

  /**
   * Take it in, once it's all there: answers like `POST /api/photos`, for this file. The
   * upload is deleted only once that's done, so a `complete` cut short (the server
   * restarting) can be sent again: the file is gone by then (taken in), but its hash
   * finds the versions it made.
   */
  app.post(
    '/api/uploads/:id/complete',
    { config: { ...limited.config, mcp: agents('finish_import') } },
    async (request, reply) => {
      const user = currentUser(request);
      try {
        const row = await find(user.id, (request.params as { id: string }).id);
        if (writing.has(row.id))
          throw new UploadError(409, 'A chunk is being written', { offset: await received(row.id) });
        const have = await received(row.id);
        if (have === null && row.sha256) {
          const made = await madeBy(user.id, row);
          await uploads(db).delete({ id: row.id });
          // Taken in, but its answer was lost.
          if (made.length) return reply.code(201).send({ created: made.map(versionDto), skipped: [] });
          // Skipped, or lost while taken in: sent again from the start, it gets its answer.
          throw new UploadError(404, 'Upload not found');
        }
        if (have !== row.size) throw new UploadError(409, 'Not all of it was received', { offset: have ?? 0 });
        writing.add(row.id);
        try {
          const hash = createHash('sha256');
          await pipeline(createReadStream(fileOf(row.id)), hash);
          const sha256 = hash.digest('hex');
          await uploads(db).update({ id: row.id }, { sha256 });
          // The files' tags as the user has them now (their redirects, roadmap 8.19).
          const redirects = await tagRedirects(db, user.id);
          const arriving = (u: UploadColumns) => ({
            ...versionColumns(u),
            tags: redirected(
              u.tags.filter((t): t is string => !!t),
              redirects,
            ),
          });
          // Checked like the versions' columns when stored.
          const columns: Partial<Versions> = {
            import_id: row.import_id,
            ...arriving(row),
            // Merged into it once rendered (`pendingMerges`): kept by the version, as the upload goes.
            merge_from: row.replaces,
          };
          const result = await ingestReceived(
            user.id,
            row.filename,
            { tempPath: fileOf(row.id), size: row.size, sha256 },
            { allowDeleted: row.allow_deleted, version: columns, modifiedAt: row.file_modified_at },
          );
          const taken = await versionFor(result, row.filename, columns);
          if ('skipped' in taken) {
            await uploads(db).delete({ id: row.id });
            return { created: [], skipped: [taken.skipped] };
          }
          // A photo in a collection already (back from the trash) stays there.
          const path = row.collection?.filter((n): n is string => !!n);
          if (path?.length)
            await db.tx(async (tx) => {
              const collectionId = await collectionAt(tx, user.id, path);
              await tx.query(sql`
              UPDATE photos SET collection_id = ${collectionId}
              WHERE id = (SELECT photo_id FROM versions WHERE id = ${taken.versionId}) AND collection_id IS NULL`);
            });
          // Uploads started before the fix kept them as a JSON string.
          const stored = typeof row.duplicates === 'string' ? (JSON.parse(row.duplicates) as unknown) : row.duplicates;
          const duplicates = (Array.isArray(stored) ? stored : []) as UploadColumns[];
          const ids = [
            taken.versionId,
            ...(await addDuplicates(
              taken.versionId,
              duplicates.map((d) => ({ import_id: row.import_id, ...arriving(d) })),
            )),
          ];
          const created = (await db.query(sql`
          SELECT ${VERSION_COLUMNS} FROM ${VERSIONS_FROM} WHERE v.id = ANY(${ids})
          ORDER BY v.position, v.id`)) as VersionRow[];
          for (const id of ids) renderQueue.enqueue(id);
          await uploads(db).delete({ id: row.id });
          // The upload's own version first.
          return reply.code(201).send({
            created: created.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)).map(versionDto),
            skipped: [],
          });
        } finally {
          writing.delete(row.id);
        }
      } catch (err) {
        return fail(err, reply);
      }
    },
  );

  /** Give up on it. */
  app.delete('/api/uploads/:id', { config: { mcp: agents('finish_import') } }, async (request, reply) => {
    try {
      const row = await find(currentUser(request).id, (request.params as { id: string }).id);
      if (writing.has(row.id)) throw new UploadError(409, 'A chunk is being written');
      await uploads(db).delete({ id: row.id });
      await rm(fileOf(row.id), { force: true });
      return reply.code(204).send();
    } catch (err) {
      return fail(err, reply);
    }
  });
}

/**
 * Upload addresses (roadmap 8.21): an upload started with `link` takes its file at
 * `/api/upload-links/:token`, without a cookie or a token (an agent's `curl -T`), until
 * `LINK_LIFETIME_MS`. A PUT without `Upload-Offset` sends the whole file (again, from the
 * start); with it, the rest from there, as the app's chunks. GET says how much is there.
 */
export async function uploadLinkRoutes(app: FastifyInstance) {
  // Whatever its type (curl sends none, or what the file is): read as it comes.
  app.addContentTypeParser('*', (_req, payload, done) => done(null, payload));
  const config = {
    rateLimit: RATE_LIMITS.uploads,
    mcp: agents('start_import'),
  };
  const byLink = async (token: string): Promise<Uploads> => {
    const [row] = (await db.query(sql`
      SELECT * FROM uploads WHERE link_hash = ${hashLink(token)} AND link_expires_at > now()`)) as Uploads[];
    if (!row) throw new UploadError(404, 'No such upload: its address expired, or the file was taken in');
    return row;
  };
  const fail = (err: unknown, reply: FastifyReply) => {
    if (err instanceof HttpError)
      return reply.code(err.statusCode).send({ error: err.message, ...(err instanceof UploadError && err.body) });
    throw err;
  };

  app.get('/api/upload-links/:token', { config }, async (request, reply) => {
    try {
      const row = await byLink((request.params as { token: string }).token);
      return { filename: row.filename, offset: (await received(row.id)) ?? 0, size: row.size };
    } catch (err) {
      return fail(err, reply);
    }
  });

  app.put('/api/upload-links/:token', { config }, async (request, reply) => {
    const stream = (request.body as Readable | undefined) ?? request.raw;
    try {
      const row = await byLink((request.params as { token: string }).token);
      const header = request.headers['upload-offset'];
      const offset = header === undefined ? null : Number(header);
      const declared = Number(request.headers['content-length'] ?? 0);
      const at = await append(row, stream, offset, declared, row.size);
      return { filename: row.filename, offset: at, size: row.size, complete: at === row.size };
    } catch (err) {
      stream.resume();
      return fail(err, reply);
    }
  });
}

/**
 * Delete uploads untouched for `ABANDONED_AFTER`, and files in the uploads folder that
 * no upload refers to (their user deleted, or the server stopped while taking one in).
 */
export async function sweepUploads(log?: FastifyBaseLogger): Promise<number> {
  const old = (await db.query(sql`
    DELETE FROM uploads WHERE updated_at < now() - ${ABANDONED_AFTER} * interval '1 millisecond'
    RETURNING id`)) as { id: string }[];
  const live = new Set(((await db.query(sql`SELECT id FROM uploads`)) as { id: string }[]).map((r) => r.id));
  let removed = 0;
  for (const name of await readdir(uploadsDir()).catch(() => [] as string[])) {
    if (live.has(name)) continue;
    const info = await stat(path.join(uploadsDir(), name)).catch(() => null);
    // A file just created, whose row isn't visible yet, is left alone.
    if (!info || Date.now() - info.mtimeMs < ABANDONED_AFTER) continue;
    await rm(path.join(uploadsDir(), name), { force: true }).catch((err) =>
      log?.warn({ err }, 'could not delete an abandoned upload'),
    );
    removed++;
  }
  for (const { id } of old) await rm(fileOf(id), { force: true }).catch(() => {});
  return removed + old.length;
}

/** Sweep abandoned uploads now, then every hour. */
export function startUploadSweep(log: FastifyBaseLogger): () => void {
  const run = () =>
    sweepUploads(log)
      .then((n) => n && log.info({ uploads: n }, 'deleted abandoned uploads'))
      .catch((err) => log.error({ err }, 'could not sweep uploads'));
  void run();
  const timer = setInterval(run, SWEEP_EVERY);
  timer.unref();
  return () => clearInterval(timer);
}
