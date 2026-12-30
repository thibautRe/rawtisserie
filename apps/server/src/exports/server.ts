/**
 * Exports rendered on the server (roadmap M6, server exports; admins only for now): the
 * export dialog's settings applied to a selection by the export worker (`worker.ts`), the
 * same pipeline as the browser's export, so a phone can export without developing the
 * RAW files itself. An export is a job (`exports`, `export_items`) run here one at a
 * time, which goes on without the page and resumes when the server starts. Its files are
 * kept in the object store (`exports/<id>/<position>`) for `SERVER_EXPORT_HOURS`, then
 * swept; they don't count in the storage quota (temporary, admins only).
 *
 * The app downloads them signed in; an agent (`export_photos`) through the address the
 * export was made with, which authorises by itself (its hash is kept).
 */
import {
  MAX_SERVER_EXPORT,
  SERVER_EXPORT_HOURS,
  type ServerExport,
  type ServerExportCreated,
  type ServerExportRequest,
  photoFilenameFields,
  uniqueName,
} from '@rawtisserie/api';
import { createHash, randomBytes } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { EXPORT_FORMATS, exportFilename, exportOptions, normalizeExportSettings } from '@rawtisserie/pipeline';
import { currentUser, requireAdmin } from '../auth/routes.ts';
import { db, photos, sql } from '../db.ts';
import { maxKeptBytes, storeKept } from '../photos/keptDenoise.ts';
import { badRequest, conflict, notFound } from '../errors.ts';
import { MAX_COUNT, checkCount } from '../limits.ts';
import { agents, notForAgents } from '../mcp/exposure.ts';
import { VERSIONS_FROM, versionDto } from '../photos/dto.ts';
import { findInScope } from '../photos/library.ts';
import { type Fits, Target, orderBy, parseLibraryQuery, targetClause } from '../photos/query.ts';
import { withMaps } from '../photos/maps.ts';
import { renderSource } from '../render/source.ts';
import type { ZoomRenderer } from '../render/zoom.ts';
import { storage } from '../storage/index.ts';
import type { ExportJob, ExportJobResult } from './types.ts';

const Id = z.object({ id: z.uuid() });
const FileParams = z.object({ id: z.uuid(), position: z.coerce.number().int().min(0) });
const Request = z.object({ target: Target, settings: z.unknown() });
type _SentRequest = Fits<ServerExportRequest, z.input<typeof Request>>;

const HOUR_MS = 3_600_000;
/** How often expired exports are looked for. */
const SWEEP_MS = HOUR_MS;
/** A worker with nothing to do stops: WebAssembly memory never shrinks. */
const IDLE_MS = 2 * 60_000;

const fileKey = (exportId: string, position: number) => `exports/${exportId}/${position}`;
const hashLink = (token: string) => createHash('sha256').update(token).digest('base64url');
/** Where an export's files are without signing in: `<link>/<position>`. */
export const exportLink = (token: string) => `/api/export-links/${token}`;

interface ExportRow {
  id: string;
  owner_id: string;
  settings: unknown;
  status: ServerExport['status'];
  agent_name: string | null;
  created_at: Date;
  finished_at: Date | null;
  expires_at: Date;
}

interface ItemRow {
  position: number;
  version_id: string | null;
  name: string;
  status: 'waiting' | 'done' | 'failed';
  error: string | null;
  size: string | number | null;
}

async function exportDto(row: ExportRow): Promise<ServerExport> {
  const items = (await db.query(sql`
    SELECT position, version_id, name, status, error, size FROM export_items
    WHERE export_id = ${row.id} ORDER BY position`)) as ItemRow[];
  return {
    id: row.id,
    status: row.status,
    settings: normalizeExportSettings(row.settings),
    files: items.map((i) => ({
      position: i.position,
      versionId: i.version_id,
      name: i.name,
      status: i.status,
      error: i.error,
      size: i.size === null ? null : Number(i.size),
    })),
    agentName: row.agent_name,
    createdAt: row.created_at.toISOString(),
    finishedAt: row.finished_at?.toISOString() ?? null,
    expiresAt: row.expires_at.toISOString(),
  };
}

async function ownExport(ownerId: string, id: string): Promise<ExportRow> {
  const [row] = (await db.query(sql`
    SELECT * FROM exports WHERE id = ${id} AND owner_id = ${ownerId} AND expires_at > now()`)) as ExportRow[];
  if (!row) throw notFound('Export not found (its files are kept for a day)');
  return row;
}

/** The versions a target holds, in its order: the ids' as given, a filter's as the library sorts it. */
async function targetIds(ownerId: string, target: Target): Promise<string[]> {
  if ('ids' in target) {
    const rows = await db.query(sql`SELECT v.id FROM ${VERSIONS_FROM} WHERE ${await targetClause(ownerId, target)}`);
    const found = new Set(rows.map((r) => r.id as string));
    return [...new Set(target.ids)].filter((id) => found.has(id));
  }
  const where = await targetClause(ownerId, target);
  const rows = await db.query(sql`
    SELECT v.id FROM ${VERSIONS_FROM} WHERE ${where}
    ORDER BY ${orderBy(ownerId, parseLibraryQuery(target.filter))}
    LIMIT ${MAX_SERVER_EXPORT + 1}`);
  return rows.map((r) => r.id as string);
}

/** Send a file of an export, made already. */
async function sendFile(reply: FastifyReply, row: ExportRow, position: number) {
  const [item] = (await db.query(sql`
    SELECT * FROM export_items WHERE export_id = ${row.id} AND position = ${position}`)) as ItemRow[];
  if (!item) throw notFound('No such file in this export');
  if (item.status === 'waiting') throw conflict('This file isn’t made yet');
  if (item.status === 'failed') throw notFound(`This photo couldn’t be exported: ${item.error ?? 'unknown error'}`);
  const file = await storage.get(fileKey(row.id, position));
  if (!file) throw notFound('This file is gone');
  const format = EXPORT_FORMATS.find((f) => f.value === normalizeExportSettings(row.settings).format);
  return reply
    .header('content-type', format?.mimeType ?? 'application/octet-stream')
    .header('content-length', Number(item.size))
    .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(item.name)}`)
    .header('cache-control', 'private, max-age=86400, immutable')
    .send(file);
}

/** Delete exports (their files, then their rows). */
/** Delete exports, their files first. */
export async function deleteExports(rows: { id: string }[]) {
  for (const { id } of rows) {
    const items = (await db.query(sql`
      SELECT position FROM export_items WHERE export_id = ${id} AND status = 'done'`)) as { position: number }[];
    for (const { position } of items) await storage.delete(fileKey(id, position));
    await db.query(sql`DELETE FROM exports WHERE id = ${id}`);
  }
}

export async function serverExportRoutes(app: FastifyInstance, { runner }: { runner: ExportRunner }) {
  app.addHook('preHandler', requireAdmin);

  /** Export versions (a `Target`) with the export dialog's settings: a job, run here. */
  app.post(
    '/api/exports',
    { config: { mcp: agents('export_photos') } },
    async (request, reply): Promise<ServerExportCreated> => {
      const user = currentUser(request);
      const body = Request.parse(request.body);
      const settings = normalizeExportSettings(body.settings);
      const ids = await targetIds(user.id, body.target);
      if (!ids.length) throw badRequest('No photos to export');
      if (ids.length > MAX_SERVER_EXPORT)
        throw badRequest(`At most ${MAX_SERVER_EXPORT} photos are exported on the server at once`);
      const [{ kept }] = (await db.query(sql`
        SELECT count(*)::int AS kept FROM exports WHERE owner_id = ${user.id} AND expires_at > now()`)) as [
        { kept: number },
      ];
      checkCount(kept, MAX_COUNT.serverExports, 'exports kept');
      // Named now, in the export's order, as the browser's export names them.
      const format = EXPORT_FORMATS.find((f) => f.value === settings.format)!;
      const taken = new Set<string>();
      const names: string[] = [];
      for (const id of ids) {
        const photo = versionDto(await findInScope({ ownerId: user.id }, id));
        const name = uniqueName(exportFilename(settings.filename, photoFilenameFields(photo), format.extension), (n) =>
          taken.has(n),
        );
        taken.add(name);
        names.push(name);
      }
      const token = randomBytes(32).toString('base64url');
      const row = await db.tx(async (tx) => {
        const [made] = (await tx.query(sql`
          INSERT INTO exports (owner_id, settings, link_hash, agent_name, expires_at)
          VALUES (${user.id}, ${JSON.stringify(settings)}::jsonb, ${hashLink(token)}, ${request.actingAgent},
            now() + ${`${SERVER_EXPORT_HOURS} hours`}::interval)
          RETURNING *`)) as ExportRow[];
        await tx.query(sql`
          INSERT INTO export_items (export_id, position, version_id, name)
          SELECT ${made!.id}, n - 1, id, name FROM unnest(${ids}::uuid[], ${names}::text[]) WITH ORDINALITY AS t(id, name, n)`);
        return made!;
      });
      runner.kick();
      reply.code(201);
      return { export: await exportDto(row), link: exportLink(token) };
    },
  );

  /** The exports kept (made within `SERVER_EXPORT_HOURS`), the latest first. */
  app.get(
    '/api/exports',
    { config: { mcp: notForAgents('the app’s list of recent exports: agents follow theirs with get_export') } },
    async (request): Promise<ServerExport[]> => {
      const rows = (await db.query(sql`
        SELECT * FROM exports WHERE owner_id = ${currentUser(request).id} AND expires_at > now()
        ORDER BY created_at DESC`)) as ExportRow[];
      return Promise.all(rows.map(exportDto));
    },
  );

  app.get(
    '/api/exports/:id',
    { config: { mcp: agents('export_photos', 'get_export') } },
    async (request): Promise<ServerExport> => {
      const { id } = Id.parse(request.params);
      return exportDto(await ownExport(currentUser(request).id, id));
    },
  );

  app.get(
    '/api/exports/:id/files/:position',
    {
      config: {
        mcp: notForAgents('agents download through the address export_photos answers'),
        rateLimit: false,
      },
    },
    async (request, reply) => {
      const { id, position } = FileParams.parse(request.params);
      return sendFile(reply, await ownExport(currentUser(request).id, id), position);
    },
  );

  /** Stop: the photos not exported yet aren't; those made stay until the export expires. */
  app.post(
    '/api/exports/:id/cancel',
    { config: { mcp: notForAgents('stopping an export stays in the app') } },
    async (request): Promise<ServerExport> => {
      const { id } = Id.parse(request.params);
      const user = currentUser(request);
      const cancelled = await db.query(sql`
        UPDATE exports SET status = 'cancelled', finished_at = now()
        WHERE id = ${id} AND owner_id = ${user.id} AND status = 'running' RETURNING id`);
      if (cancelled.length)
        await db.query(sql`
          UPDATE export_items SET status = 'failed', error = 'Cancelled' WHERE export_id = ${id} AND status = 'waiting'`);
      return exportDto(await ownExport(user.id, id));
    },
  );

  /** Delete an export and its files now, rather than when it expires. */
  app.delete(
    '/api/exports/:id',
    { config: { mcp: notForAgents('deleting exports stays in the app (they expire by themselves)') } },
    async (request, reply) => {
      const { id } = Id.parse(request.params);
      const row = await ownExport(currentUser(request).id, id);
      // A file being made goes once the worker answers (`ExportRunner` finds no export).
      await db.query(sql`UPDATE exports SET status = 'cancelled' WHERE id = ${row.id} AND status = 'running'`);
      await deleteExports([row]);
      return reply.code(204).send();
    },
  );
}

/** An export's files without signing in: its address (`exportLink`), for an agent's `curl`. */
export async function exportLinkRoutes(app: FastifyInstance) {
  app.get(
    '/api/export-links/:token/:position',
    { config: { mcp: agents('export_photos') } },
    async (request, reply) => {
      const { token, position } = z
        .object({ token: z.string().min(20).max(100), position: z.coerce.number().int().min(0) })
        .parse(request.params);
      const [row] = (await db.query(sql`
        SELECT * FROM exports WHERE link_hash = ${hashLink(token)} AND expires_at > now()`)) as ExportRow[];
      if (!row) throw notFound('No such export: it expired, or was deleted');
      return sendFile(reply, row, position);
    },
  );
}

// ── Running exports ─────────────────────────────────────────────────────────

/** The export worker: started when there's a photo to export, stopped once idle. */
class ExportWorker {
  private worker: Worker | null = null;
  private pending: { jobId: number; resolve: (r: ExportJobResult) => void } | null = null;
  private nextJobId = 1;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private log: FastifyBaseLogger;

  constructor(log: FastifyBaseLogger) {
    this.log = log;
  }

  run(job: Omit<ExportJob, 'jobId'>): Promise<ExportJobResult> {
    clearTimeout(this.idle);
    const jobId = this.nextJobId++;
    return new Promise<ExportJobResult>((resolve) => {
      this.pending = { jobId, resolve };
      this.spawn().postMessage({ ...job, jobId } satisfies ExportJob);
    }).finally(() => {
      this.pending = null;
      this.idle = setTimeout(() => void this.stop(), IDLE_MS);
    });
  }

  async stop() {
    clearTimeout(this.idle);
    const worker = this.worker;
    this.worker = null;
    await worker?.terminate();
  }

  private spawn(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./worker.ts', import.meta.url));
    worker.on('message', (res: ExportJobResult) => {
      if (this.pending?.jobId === res.jobId) this.pending.resolve(res);
    });
    // Out of memory (a very large photo) among others: that photo fails, the next gets a new worker.
    worker.on('error', (err) => {
      this.log.error({ err }, 'export worker crashed');
      if (this.worker === worker) this.worker = null;
      this.pending?.resolve({ jobId: this.pending.jobId, ok: false, error: 'The export worker crashed' });
    });
    worker.on('exit', () => {
      if (this.worker === worker) this.worker = null;
      this.pending?.resolve({ jobId: this.pending.jobId, ok: false, error: 'The export worker stopped' });
    });
    worker.unref();
    this.worker = worker;
    return worker;
  }
}

/** Runs exports one photo at a time, in the order they were asked for. */
export class ExportRunner {
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  private worker: ExportWorker;
  private sweep: ReturnType<typeof setInterval> | undefined;
  private log: FastifyBaseLogger;

  /** Versions to render again (a raw denoise kept here, which their previews then read). */
  private rerender: (versions: string[]) => void;
  /** What estimates a photo's maps, for recipes with depth or sky parts (roadmap 4.23). */
  private zoom: ZoomRenderer | undefined;

  constructor(log: FastifyBaseLogger, rerender: (versions: string[]) => void = () => {}, zoom?: ZoomRenderer) {
    this.log = log;
    this.rerender = rerender;
    this.zoom = zoom;
    this.worker = new ExportWorker(log);
  }

  /** Resume what was running, and sweep expired exports from now on. */
  start() {
    this.kick();
    const sweep = () =>
      void this.deleteExpired().catch((err) => this.log.warn({ err }, 'could not delete expired exports'));
    sweep();
    this.sweep = setInterval(sweep, SWEEP_MS);
    this.sweep.unref();
  }

  /** There's something to export. */
  kick() {
    if (this.stopped) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = this.drain()
      .catch((err) => this.log.error({ err }, 'exports stopped'))
      .finally(() => {
        this.running = null;
        if (this.again) {
          this.again = false;
          this.kick();
        }
      });
  }

  /** Wait for what's running (tests). */
  idle() {
    return this.running ?? Promise.resolve();
  }

  async stop() {
    this.stopped = true;
    clearInterval(this.sweep);
    await this.worker.stop();
  }

  async deleteExpired() {
    const rows = (await db.query(sql`SELECT id FROM exports WHERE expires_at <= now()`)) as { id: string }[];
    await deleteExports(rows);
  }

  private async drain() {
    while (!this.stopped) {
      const [next] = (await db.query(sql`
        SELECT e.id, e.owner_id, e.settings, i.position, i.version_id
        FROM exports e JOIN export_items i ON i.export_id = e.id
        WHERE e.status = 'running' AND i.status = 'waiting'
        ORDER BY e.created_at, i.position LIMIT 1`)) as {
        id: string;
        owner_id: string;
        settings: unknown;
        position: number;
        version_id: string | null;
      }[];
      if (!next) {
        // Exports with nothing left waiting are done.
        await db.query(sql`
          UPDATE exports e SET status = 'done', finished_at = now()
          WHERE status = 'running'
            AND NOT EXISTS (SELECT 1 FROM export_items i WHERE i.export_id = e.id AND i.status = 'waiting')`);
        return;
      }
      const result = await this.exportOne(next).catch((err: unknown): ExportJobResult => ({
        jobId: 0,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }));
      const key = fileKey(next.id, next.position);
      const updated = await db.query(sql`
        UPDATE export_items SET
          status = ${result.ok ? 'done' : 'failed'},
          size = ${result.ok ? result.size : null},
          error = ${result.ok ? null : result.error}
        WHERE export_id = ${next.id} AND position = ${next.position}
          AND EXISTS (SELECT 1 FROM exports WHERE id = ${next.id} AND status = 'running')
        RETURNING position`);
      // Cancelled or deleted meanwhile: the file made goes.
      if (!updated.length && result.ok) await storage.delete(key);
      if (!updated.length)
        await db.query(sql`
          UPDATE export_items SET status = 'failed', error = 'Cancelled'
          WHERE export_id = ${next.id} AND status = 'waiting'`);
      await db.query(sql`
        UPDATE exports e SET status = 'done', finished_at = now()
        WHERE id = ${next.id} AND status = 'running'
          AND NOT EXISTS (SELECT 1 FROM export_items i WHERE i.export_id = e.id AND i.status = 'waiting')`);
    }
  }

  private async exportOne(item: {
    id: string;
    owner_id: string;
    settings: unknown;
    position: number;
    version_id: string | null;
  }): Promise<ExportJobResult> {
    const gone: ExportJobResult = { jobId: 0, ok: false, error: 'The photo is no longer in the library' };
    if (!item.version_id) return gone;
    const row = await findInScope({ ownerId: item.owner_id }, item.version_id).catch(() => null);
    const found = row && (await renderSource(item.version_id));
    if (!row || !found) return gone;
    // Without its maps, depth and sky parts select everything (as in the developer).
    const source = this.zoom
      ? await withMaps(this.zoom, found).catch((err: unknown) => {
          this.log.warn({ err }, 'could not estimate the photo’s maps');
          return found;
        })
      : found;
    const photo = await photos(db).findOne({ id: row.photo_id });
    if (!photo) return gone;
    const result = await this.worker.run({
      sourceKey: source.sourceKey,
      params: source.params,
      autoDefaults: source.autoDefaults,
      importedEdits: source.importedEdits,
      userLuts: source.userLuts,
      luts: source.luts,
      exposures: source.exposures,
      options: exportOptions(normalizeExportSettings(item.settings)),
      photo: versionDto(row),
      key: fileKey(item.id, item.position),
      kept: source.kept,
      maps: source.maps,
      maxKept: maxKeptBytes(photo),
    });
    // Raw denoise read, or made here: kept for the next (roadmap 3.12).
    // The export is done whatever comes of it.
    if (result.ok && result.made)
      await storeKept(photo.id, result.made.key, result.made.bytes)
        .then(this.rerender)
        .catch((err: unknown) => this.log.warn({ err }, 'could not keep a raw denoise'));
    return result;
  }
}
