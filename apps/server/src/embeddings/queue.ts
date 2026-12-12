/**
 * Embeds versions for search by description (roadmap 8.16): each version's thumbnail
 * render, through the image encoder (`model.ts`), into `version_embeddings`. A version
 * is embedded again when it's rendered again (an edit, a crop: what it shows may change)
 * or when the model changes (`EMBEDDING_MODEL`).
 *
 * The database says what's left (`pendingClause`), so nothing is lost by a restart:
 * versions just rendered come first (`rendered`, called by the render queue), then the
 * rest, most recent captures first: the whole library the first time. One photo at a
 * time on one thread, beside the renders. A version whose render can't be read or
 * embedded is skipped until it's rendered again.
 */
import type { FastifyBaseLogger } from 'fastify';
import { db, sql } from '../db.ts';
import { renderKey, type RenderFormat } from '../photos/storage.ts';
import { storage } from '../storage/index.ts';
import { EMBEDDING_MODEL, embedImage, embeddingsAvailable, releaseModels, vectorLiteral } from './model.ts';

const BATCH = 16;
const FOREIGN_KEY_VIOLATION = '23503';

/** Versions whose embedding is missing, of another model or of an older render. */
const pendingClause = sql`
  v.render_status = 'ready' AND v.render_version > 0 AND v.trashed_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM version_embeddings e
    WHERE e.version_id = v.id AND e.model = ${EMBEDDING_MODEL} AND e.render_version = v.render_version
  )`;

interface Pending {
  id: string;
  render_version: number;
  render_format: RenderFormat;
}

export class EmbeddingQueue {
  /** Rendered since the last look: embedded before the rest. */
  private readonly first = new Set<string>();
  /** Couldn't be embedded: left alone until rendered again. */
  private readonly failed = new Set<string>();
  private running: Promise<void> | null = null;
  private stopped = false;
  private readonly log: FastifyBaseLogger;

  constructor(log: FastifyBaseLogger) {
    this.log = log;
  }

  /** Embed what's left (the whole library the first time, or after a model change). */
  start() {
    if (!embeddingsAvailable()) {
      this.log.info('no embedding model: photos are not embedded, searches match text only');
      return;
    }
    this.kick();
  }

  /** A version was rendered (again): embed it next. */
  rendered(versionId: string) {
    this.failed.delete(versionId);
    this.first.add(versionId);
    this.kick();
  }

  async stop() {
    this.stopped = true;
    await this.running;
    await releaseModels();
  }

  private kick() {
    if (this.running || this.stopped || !embeddingsAvailable()) return;
    this.running = this.drain()
      .catch((err: unknown) => this.log.error({ err }, 'embedding stopped'))
      .finally(() => {
        this.running = null;
        // Rendered while the last batch ran, after it looked.
        if (this.first.size) this.kick();
      });
  }

  private async drain() {
    let embedded = 0;
    const started = Date.now();
    while (!this.stopped) {
      const batch = await this.next();
      if (!batch.length) break;
      for (const version of batch) {
        if (this.stopped) break;
        if (await this.embed(version)) embedded++;
      }
    }
    if (embedded) this.log.info({ embedded, ms: Date.now() - started }, 'embedded');
  }

  /** The next versions to embed: those just rendered, else the most recent captures. */
  private async next(): Promise<Pending[]> {
    const failed = [...this.failed];
    if (this.first.size) {
      const ids = [...this.first];
      this.first.clear();
      const rows = (await db.query(sql`
        SELECT v.id, v.render_version, v.render_format FROM versions v
        WHERE v.id = ANY(${ids}::uuid[]) AND ${pendingClause}`)) as Pending[];
      if (rows.length) return rows;
    }
    return (await db.query(sql`
      SELECT v.id, v.render_version, v.render_format FROM versions v JOIN photos p ON p.id = v.photo_id
      WHERE ${pendingClause} AND v.id <> ALL(${failed}::uuid[])
      ORDER BY p.captured_at DESC NULLS LAST, v.id LIMIT ${BATCH}`)) as Pending[];
  }

  private async embed(version: Pending): Promise<boolean> {
    try {
      const render = await storage.read(renderKey(version.id, 'thumb', version.render_format));
      if (!render) throw new Error('no thumbnail');
      const vector = vectorLiteral(await embedImage(render));
      await db.query(sql`
        INSERT INTO version_embeddings (version_id, model, render_version, embedding)
        VALUES (${version.id}, ${EMBEDDING_MODEL}, ${version.render_version}, ${vector}::halfvec)
        ON CONFLICT (version_id) DO UPDATE SET model = EXCLUDED.model,
          render_version = EXCLUDED.render_version, embedding = EXCLUDED.embedding, created_at = now()`);
      return true;
    } catch (err) {
      // Deleted while it was embedded: nothing to keep.
      if ((err as { code?: string }).code === FOREIGN_KEY_VIOLATION) return false;
      this.log.warn({ err, versionId: version.id }, 'could not embed');
      this.failed.add(version.id);
      return false;
    }
  }
}
