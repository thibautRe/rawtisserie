/**
 * Raw denoise kept on the server (roadmap 3.12): the browser denoises a photo (the
 * pipeline's `denoise/kept.rs`, `RTDN2`: the denoised mosaic against the RAW file,
 * quantised at σ/2 and entropy-coded, a fraction of the RAW file's size) and uploads it,
 * so that its other devices, exports and previews take it instead of denoising again.
 * One per photo, the latest made (`kept_denoise`, the file at `denoised/<photo id>`),
 * named by `denoiseKeyName` (the model and noise corrections: any strength). It's read
 * with the RAW file, which it's checked against there; here only its form and size are.
 *
 * Derived data, like fast copies and focus maps: outside the storage quota, one per
 * photo at most (no count of its own in `limits.ts`), and swept once unread for
 * `KEPT_UNREAD_DAYS` (a recipe that uses it makes it again). Deleted with the photo
 * (`deleteForever`). Shares that give originals serve it too (`shares/routes.ts`); its
 * renders and loupe tiles read it (`RenderSource.kept`), for the owner and shares alike.
 */
import type { FastifyBaseLogger, FastifyInstance, FastifyReply } from 'fastify';
import type { Readable } from 'node:stream';
import { z } from 'zod';
import { currentUser, requireUser } from '../auth/routes.ts';
import { db, photos, sql } from '../db.ts';
import { HttpError, badRequest, notFound } from '../errors.ts';
import { notForAgents } from '../mcp/exposure.ts';
import { storage } from '../storage/index.ts';
import { Id } from './routes.ts';
import type Photos from '../__generated__/photos.ts';
import { type EditParams, denoiseKeyName, normalizeEditParams } from '@rawtisserie/pipeline';
import type { KeptSource } from '../render/kept.ts';
import type { RenderQueue } from '../render/queue.ts';

/** Swept when unread this long. */
export const KEPT_UNREAD_DAYS = 183;
const SWEEP_EVERY = 6 * 3600_000;
/** `read_at` is written at most this often per photo. */
const READ_EVERY_HOURS = 24;

const MAGIC = Buffer.from('RTDN2\0\0\0', 'latin1');
/** Its header (JSON) is small: tiles are a grid of 1536 px squares. */
const MAX_HEADER = 1024 * 1024;
/**
 * A kept file weighs no more than its RAW file: measured, a quarter to a half of a
 * compressed one (0.2–0.5 bytes a photosite against ~1). Its header (the tiles) is
 * allowed beyond that. A RAW file compressed lossily more than that (Nikon's High
 * Efficiency) may have one refused: it's kept in the browser only, then.
 */
const MAX_SLACK = 256 * 1024;
export const maxKeptBytes = (photo: Pick<Photos, 'file_size'>) => Number(photo.file_size) + MAX_SLACK;

/** The key a kept denoise of the photo is named by: model, noise corrections, as `denoiseKeyName`. */
const Key = z.string().regex(/^denoise-[a-z]+-[a-z]+-v[1-9][0-9]*\/n[0-9]+\/r[0-9]+g[0-9]+b[0-9]+$/);

export const keptKey = (photoId: string) => `denoised/${photoId}`;

/** The query naming a kept denoise: `?key=` (`denoiseKeyName`). */
export const KeptQuery = z.object({ key: Key });

/**
 * Answer the photo's kept denoise for `key` (whoever asks may read the photo: checked
 * by the caller), or 404 (none, or made for another key).
 */
export async function sendKept(reply: FastifyReply, photoId: string, key: string) {
  const [row] = (await db.query(sql`
    SELECT read_at < now() - ${READ_EVERY_HOURS} * interval '1 hour' AS stale
    FROM kept_denoise WHERE photo_id = ${photoId} AND key = ${key}`)) as { stale: boolean }[];
  if (!row) throw notFound('No kept denoise for this photo and key');
  const bytes = await storage.read(keptKey(photoId));
  if (!bytes) {
    // Swept or replaced meanwhile: the row goes too, unless a new file came.
    await db.query(sql`DELETE FROM kept_denoise WHERE photo_id = ${photoId} AND key = ${key}`);
    throw notFound('No kept denoise for this photo and key');
  }
  if (row.stale) await db.query(sql`UPDATE kept_denoise SET read_at = now() WHERE photo_id = ${photoId}`);
  return reply
    .header('content-type', 'application/octet-stream')
    .header('content-length', bytes.length)
    .header('cache-control', 'private, no-cache')
    .send(bytes);
}

/** The key named in a kept file's header, or null if it isn't one. */
export function keptFileKey(bytes: Buffer): string | null {
  if (bytes.length < 16 || !bytes.subarray(0, 8).equals(MAGIC)) return null;
  const len = bytes.readUInt32LE(8);
  if (len > MAX_HEADER || bytes.length < 16 + len) return null;
  try {
    const header = JSON.parse(bytes.subarray(16, 16 + len).toString('utf8')) as { key?: unknown };
    return typeof header.key === 'string' ? header.key : null;
  } catch {
    return null;
  }
}

/** The body, up to `max` bytes (else a 413). */
async function readBody(stream: Readable, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > max) {
      stream.resume();
      throw new HttpError(413, 'Too large for a kept denoise of this photo');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Keep `bytes` (checked by the caller: its key, `maxKeptBytes`) as the photo's denoise,
 * in place of any other. Answers the versions to render again with it (`versionsUsing`).
 */
export async function storeKept(photoId: string, key: string, bytes: Uint8Array): Promise<string[]> {
  await storage.put(keptKey(photoId), bytes);
  await db.query(sql`
    INSERT INTO kept_denoise (photo_id, key, size)
    SELECT ${photoId}, ${key}, ${bytes.length} WHERE EXISTS (SELECT 1 FROM photos WHERE id = ${photoId})
    ON CONFLICT (photo_id) DO UPDATE
      SET key = EXCLUDED.key, size = EXCLUDED.size, created_at = now(), read_at = now()`);
  // Deleted meanwhile: nothing refers to the file (its deletion may have run first).
  const [kept] = await db.query(sql`SELECT 1 FROM photos WHERE id = ${photoId}`);
  if (!kept) {
    await deleteKept([photoId]);
    return [];
  }
  return versionsUsing(photoId, key);
}

/**
 * The photo's kept denoise, when it's for `recipe` (`RenderSource.kept`): read, so it's
 * not swept for a while yet.
 */
export async function keptSource(photoId: string, recipe: EditParams | null): Promise<KeptSource | null> {
  const key = recipe && denoiseKeyName(recipe);
  if (!key) return null;
  const [row] = await db.query(sql`SELECT 1 FROM kept_denoise WHERE photo_id = ${photoId} AND key = ${key}`);
  if (!row) return null;
  await touchKept(photoId);
  return { storageKey: keptKey(photoId), key };
}

/** The photo's versions whose current recipe has raw denoise for `key`: rendered again once it's kept. */
export async function versionsUsing(photoId: string, key: string): Promise<string[]> {
  const rows = (await db.query(sql`
    SELECT v.id, h.recipe FROM versions v
    JOIN history_entries h ON h.version_id = v.id AND h.seq = v.history_end
    WHERE v.photo_id = ${photoId} AND v.trashed_at IS NULL`)) as { id: string; recipe: EditParams }[];
  return rows.filter((r) => denoiseKeyName(normalizeEditParams(r.recipe)) === key).map((r) => r.id);
}

/** The photo's kept denoise was read (by a worker): not swept for a while yet. */
export async function touchKept(photoId: string): Promise<void> {
  await db.query(sql`
    UPDATE kept_denoise SET read_at = now()
    WHERE photo_id = ${photoId} AND read_at < now() - ${READ_EVERY_HOURS} * interval '1 hour'`);
}

/** Delete the kept denoise of these photos (their rows go with them, or have gone). */
export async function deleteKept(photoIds: string[]): Promise<void> {
  await Promise.all(photoIds.map((id) => storage.delete(keptKey(id))));
}

/** Delete those unread for `KEPT_UNREAD_DAYS`. */
export async function sweepKept(): Promise<number> {
  const gone = (await db.query(sql`
    DELETE FROM kept_denoise WHERE read_at < now() - ${KEPT_UNREAD_DAYS} * interval '1 day'
    RETURNING photo_id`)) as { photo_id: string }[];
  await deleteKept(gone.map((g) => g.photo_id));
  return gone.length;
}

export function startKeptSweep(log: FastifyBaseLogger): () => void {
  const run = () =>
    sweepKept()
      .then((n) => n && log.info({ photos: n }, 'deleted kept denoise unread for long'))
      .catch((err) => log.error({ err }, 'could not sweep kept denoise'));
  void run();
  const timer = setInterval(run, SWEEP_EVERY);
  timer.unref();
  return () => clearInterval(timer);
}

export async function keptDenoiseRoutes(app: FastifyInstance, { renderQueue }: { renderQueue: RenderQueue }) {
  app.addHook('preHandler', requireUser);
  // Read as a stream, counted as it comes (`MAX_RATIO`), not the API's 2 MB.
  app.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));
  const mcp = notForAgents('raw denoise made by the browser’s developer, for itself');

  /** The photo's kept denoise for `key`, or 404 (none, or made for another key). */
  app.get('/api/photos/:id/denoised', { config: { mcp } }, async (request, reply) => {
    const { id } = Id.parse(request.params);
    const { key } = KeptQuery.parse(request.query);
    const photo = await photos(db).findOne({ id, owner_id: currentUser(request).id });
    if (!photo) throw notFound('Photo not found');
    return sendKept(reply, id, key);
  });

  /** Keep the photo's denoise (`RTDN2`, for `key`), in place of any other it had. */
  app.put('/api/photos/:id/denoised', { config: { mcp } }, async (request, reply) => {
    const { id } = Id.parse(request.params);
    const { key } = KeptQuery.parse(request.query);
    const photo = await photos(db).findOne({ id, owner_id: currentUser(request).id });
    const stream = request.body as Readable | undefined;
    if (!photo || !stream || typeof stream.pipe !== 'function') {
      stream?.resume?.();
      if (!photo) throw notFound('Photo not found');
      throw badRequest('Send the file as application/octet-stream');
    }
    const bytes = await readBody(stream, maxKeptBytes(photo));
    if (keptFileKey(bytes) !== key) throw badRequest('Not a kept denoise for this key');
    // Previews and loupe tiles read it from now on.
    for (const version of await storeKept(id, key, bytes)) renderQueue.enqueue(version);
    return reply.code(204).send();
  });
}
