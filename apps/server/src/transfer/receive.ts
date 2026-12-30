/**
 * Receiving from another instance (`send.ts` on the other side), with an access token
 * (`tokens.ts`): `/api/transfer/…` can add versions, presets, styles and LUTs to the
 * token's user's library, and nothing else. A copy remembers its origin, so sending it
 * again updates it: its history is replaced by the sender's if it wasn't edited here
 * since, else the sender's current recipe goes on top, as one more step. Its culling,
 * metadata and collection merge with what they are here against what was last agreed
 * (`merge.ts`, roadmap 8.24): what was changed here since stays. A copy sent back to the
 * instance it came from updates the version it's a copy of (`SentVersion.home`).
 */
import type { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import type { Queryable } from '@databases/pg';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  EDIT_PARAMS_VERSION,
  MODULE_KINDS,
  PRESET_KINDS,
  type ModuleKind,
  normalizeEditParams,
  normalizeModulePreset,
  normalizeStyle,
} from '@rawtisserie/pipeline';
import type { SessionUser } from '../auth/sessions.ts';
import { db, sql, versions } from '../db.ts';
import { HttpError, badRequest, conflict } from '../errors.ts';
import type Photos from '../__generated__/photos.ts';
import type Versions from '../__generated__/versions.ts';
import { acceptPackedLuts, addLut } from '../luts/routes.ts';
import { resolveImportedLuts } from '../luts/storage.ts';
import { collectionAt, collectionPath } from '../photos/collections.ts';
import { ingestFile } from '../photos/ingest.ts';
import { applyRedirect, keepTag, redirectTags, redirected, tagRedirects } from '../photos/tags.ts';
import { NO_COLLECTION, TOP_LEVEL, normalizeFilterQuery } from '../photos/query.ts';
import { MAX_COUNT, checkCount } from '../limits.ts';
import {
  PHOTO_FIELDS,
  Sha256,
  VERSION_FIELDS,
  type VersionPatch,
  applyHistoryChange,
  toColumns,
} from '../photos/routes.ts';
import { type Shared, mergeShared, sameJson, shareable } from './merge.ts';
import { checkPresetCount } from '../presets/routes.ts';
import type { RenderQueue } from '../render/queue.ts';
import { instanceId } from './instance.ts';
import {
  type Hello,
  PROTOCOL,
  type ReceivedStatus,
  Removals,
  SentPreset,
  SentRedirect,
  SentSearch,
  SentTag,
  SentTrash,
  SentVersion,
} from './protocol.ts';
import { tokenAccess } from './tokens.ts';
import { AS_USER_HEADER } from '../auth/routes.ts';
import { pullRoutes } from './pull.ts';
import { notForAgents } from '../mcp/exposure.ts';

declare module 'fastify' {
  interface FastifyRequest {
    /** The user of the request's access token (`/api/transfer/…` only). */
    tokenUser: SessionUser | null;
    /** What that token allows of `transfer` and `pull`. */
    tokenScopes: string[];
  }
}

const userOf = (request: FastifyRequest) => request.tokenUser!;

export async function receiveRoutes(app: FastifyInstance, { renderQueue }: { renderQueue: RenderQueue }) {
  app.decorateRequest('tokenUser', null);
  app.decorateRequest('tokenScopes', null as unknown as string[]);
  // `/api/transfer/luts` takes a packed LUT: without this, 415 Unsupported Media Type.
  acceptPackedLuts(app);
  app.addHook('onRequest', async (request, reply) => {
    if (!request.url.startsWith('/api/transfer/')) return;
    // A pull here takes what it brings through these routes, in-process (`pull.ts`).
    if (request.headers[AS_USER_HEADER] && request.user) {
      request.tokenUser = request.user;
      request.tokenScopes = ['transfer'];
      return;
    }
    const access = await tokenAccess(request);
    const scopes = access?.scopes.filter((s) => s === 'transfer' || s === 'pull') ?? [];
    const pulling = request.url.startsWith('/api/transfer/pull/');
    const allowed = request.url.startsWith('/api/transfer/hello')
      ? scopes.length > 0
      : scopes.includes(pulling ? 'pull' : 'transfer');
    if (!access || !allowed)
      return reply.code(401).send({
        error: pulling
          ? 'This access token isn’t valid (revoked, or not for pulling?)'
          : 'This access token isn’t valid (revoked, or not for transfers?)',
      });
    request.tokenUser = access.user;
    request.tokenScopes = scopes;
  });

  app.get(
    '/api/transfer/hello',
    { config: { mcp: notForAgents('for other instances, with transfer tokens') } },
    async (request): Promise<Hello> => {
      const user = userOf(request);
      return {
        protocol: PROTOCOL,
        instance: await instanceId(),
        editParamsVersion: EDIT_PARAMS_VERSION,
        account: { displayName: user.displayName, email: user.email },
        scopes: request.tokenScopes,
      };
    },
  );

  /** Which of these originals the user has here (in the library or the trash). */
  app.post(
    '/api/transfer/check',
    { config: { mcp: notForAgents('for other instances, with transfer tokens') } },
    async (request) => {
      const { hashes } = z.object({ hashes: z.array(Sha256).min(1).max(1000) }).parse(request.body);
      const rows = (await db.query(sql`
      SELECT sha256 FROM photos WHERE owner_id = ${userOf(request).id} AND sha256 = ANY(${hashes})`)) as {
        sha256: string;
      }[];
      return { have: rows.map((r) => r.sha256) };
    },
  );

  /**
   * A version (multipart: `meta`, a `SentVersion`, then its original as `file` if the
   * user doesn't have it here; without it, 409 `needOriginal`).
   */
  app.post(
    '/api/transfer/versions',
    { config: { mcp: notForAgents('for other instances, with transfer tokens') } },
    async (request, reply) => {
      const user = userOf(request);
      let meta: SentVersion | null = null;
      let found: Found | null = null;
      for await (const part of request.parts()) {
        if (part.type === 'field') {
          // Parsed already when sent as JSON (`content-type: application/json`).
          if (part.fieldname === 'meta')
            meta = SentVersion.parse(typeof part.value === 'string' ? JSON.parse(part.value) : part.value);
          continue;
        }
        if (!meta || found) {
          part.file.resume();
          continue;
        }
        checkRecipes(meta);
        // The original: only stored if it's still needed (another transfer may have brought it).
        found = await findOrCreate(user.id, meta, part.file);
      }
      if (!meta) throw badRequest('Expected the version’s `meta` first');
      checkRecipes(meta);
      await db.query(sql`
      INSERT INTO imports (owner_id, id, source) VALUES (${user.id}, ${meta.importId}, ${meta.origin.label})
      ON CONFLICT DO NOTHING`);
      if (!found) {
        try {
          found = await findOrCreate(user.id, meta, null);
        } catch (err) {
          if (err instanceof NeedOriginal) return reply.code(409).send({ error: err.message, needOriginal: true });
          throw err;
        }
      }
      const { versionId, status } = found;
      await update(user.id, found, meta);
      renderQueue.enqueue(versionId);
      return reply.code(status === 'created' ? 201 : 200).send({ status, versionId });
    },
  );

  /** A LUT, packed (`?name=`). A name taken by another LUT gets a number. */
  app.post(
    '/api/transfer/luts',
    { config: { mcp: notForAgents('for other instances, with transfer tokens') } },
    async (request) => {
      const { name } = z.object({ name: z.string().trim().min(1).max(80) }).parse(request.query);
      const user = userOf(request);
      for (let n = 1; ; n++) {
        try {
          const lut = await addLut(user.id, n === 1 ? name : `${name} (${n})`, request.body);
          // Edits imported here from another application may be waiting for it.
          const lutRef = { id: lut.lut_id, name: lut.name };
          for (const id of await resolveImportedLuts(db, user.id, lutRef)) renderQueue.enqueue(id);
          return { lutId: lut.lut_id };
        } catch (err) {
          if (!(err instanceof HttpError && err.statusCode === 409) || n >= 20) throw err;
        }
      }
    },
  );

  /**
   * A module preset or a style: updates the copy sent before, else is saved like one
   * made here (replacing one of the same name).
   */
  await settingsRoutes(app);
  // Another instance pulling from here (`pull` tokens).
  await pullRoutes(app);

  /** Copies of the sender's versions (or what they're copies of here) to the trash, or back. */
  app.post(
    '/api/transfer/trash',
    { config: { mcp: notForAgents('for other instances, with transfer tokens') } },
    async (request) => {
      const { instance, versions: sent } = SentTrash.parse(request.body);
      const user = userOf(request);
      const me = await instanceId();
      const [{ label }] = (await db.query(sql`
        SELECT coalesce((SELECT url FROM remote_instances WHERE owner_id = ${user.id} AND remote_id = ${instance} LIMIT 1),
          'another instance') AS label`)) as [{ label: string }];
      const name = label.replace(/^https?:\/\//, '');
      let n = 0;
      for (const { id, home, trashed } of sent) {
        const own = home?.instance === me ? home.id : null;
        const changed = await db.query(sql`
          UPDATE versions v SET
            trashed_at = ${trashed ? sql`now()` : sql`NULL`},
            trashed_via = ${trashed ? 'instance' : null}, trashed_via_name = ${trashed ? name : null}, updated_at = now()
          FROM photos p
          WHERE p.id = v.photo_id AND p.owner_id = ${user.id}
            AND (v.id = ${own} OR (v.origin_instance = ${instance} AND v.origin_version = ${id}))
            AND (v.trashed_at IS NULL) = ${trashed}
          RETURNING v.id`);
        n += changed.length;
      }
      return { changed: n };
    },
  );

  app.put(
    '/api/transfer/presets',
    { config: { mcp: notForAgents('for other instances, with transfer tokens') } },
    async (request) => {
      const input = SentPreset.parse(request.body);
      const user = userOf(request);
      let moduleKind: ModuleKind | null = null;
      if (input.kind === 'module') {
        const kind = z
          .enum(MODULE_KINDS)
          .refine((k) => PRESET_KINDS.includes(k))
          .safeParse(input.moduleKind);
        if (!kind.success) throw badRequest(`No presets for module “${input.moduleKind}”`);
        moduleKind = kind.data;
      }
      const payload = JSON.stringify(
        moduleKind ? normalizeModulePreset(moduleKind, input.payload) : normalizeStyle(input.payload),
      );
      const { instance, id } = input.origin;
      // A copy sent back home updates the preset it's a copy of (roadmap 8.24).
      const home = input.home?.instance === (await instanceId()) ? input.home.id : null;
      const updated = await db
        .query(
          sql`
          UPDATE presets SET name = ${input.name}, payload = ${payload}::jsonb, updated_at = now()
          WHERE owner_id = ${user.id}
            AND (id = ${home} OR (origin_instance = ${instance} AND origin_preset = ${id}))
          RETURNING id`,
        )
        .catch((err: { code?: string }) => {
          throw err.code === '23505' ? conflict(`There is already a preset named “${input.name}”`) : err;
        });
      if (updated.length) return { status: 'updated' };
      await checkPresetCount(user.id, input.kind, moduleKind, input.name);
      await db.query(sql`
      INSERT INTO presets (owner_id, kind, module_kind, name, payload, origin_instance, origin_preset)
      VALUES (${user.id}, ${input.kind}, ${moduleKind}, ${input.name}, ${payload}::jsonb, ${instance}, ${id})
      ON CONFLICT (owner_id, kind, module_kind, name)
      DO UPDATE SET payload = excluded.payload, origin_instance = excluded.origin_instance,
        origin_preset = excluded.origin_preset, updated_at = now()`);
      return { status: 'created' };
    },
  );
}

/**
 * Settings that follow each transfer (roadmap 8.24, phase 2): tags kept without photos
 * and shortcuts, tag redirects (applied as renames too), saved searches, and what the
 * sender removed since. Presets, styles and LUTs have their routes above.
 */
async function settingsRoutes(app: FastifyInstance) {
  app.put(
    '/api/transfer/tags',
    { config: { mcp: notForAgents('for other instances, with transfer tokens') } },
    async (request) => {
      const { tag, shortcut } = SentTag.parse(request.body);
      const kept = await db.tx((tx) => keepTag(tx, userOf(request).id, tag, shortcut));
      return { status: kept ? 'updated' : 'skipped' };
    },
  );

  app.put(
    '/api/transfer/redirects',
    { config: { mcp: notForAgents('for other instances, with transfer tokens') } },
    async (request) => {
      const { from, to } = SentRedirect.parse(request.body);
      await db.tx((tx) => applyRedirect(tx, userOf(request).id, from, to));
      return { status: 'updated' };
    },
  );

  app.put(
    '/api/transfer/searches',
    { config: { mcp: notForAgents('for other instances, with transfer tokens') } },
    async (request) => {
      const input = SentSearch.parse(request.body);
      const user = userOf(request);
      const home = input.home?.instance === (await instanceId()) ? input.home.id : null;
      return db.tx(async (tx) => {
        const query = await receivedQuery(tx, user.id, input);
        if (!query) return { status: 'skipped' };
        const updated = (await tx
          .query(
            sql`
            UPDATE filter_presets SET name = ${input.name}, query = ${query}, updated_at = now()
            WHERE owner_id = ${user.id}
              AND (id = ${home} OR (origin_instance = ${input.origin.instance} AND origin_preset = ${input.origin.id}))
            RETURNING id`,
          )
          .catch((err: { code?: string }) => {
            throw err.code === '23505' ? conflict(`There is already a saved search named “${input.name}”`) : err;
          })) as { id: string }[];
        if (updated.length) return { status: 'updated' };
        const [{ others }] = (await tx.query(sql`
          SELECT count(*)::int AS others FROM filter_presets WHERE owner_id = ${user.id} AND name <> ${input.name}`)) as [
          { others: number },
        ];
        checkCount(others, MAX_COUNT.filterPresets, 'saved filters');
        await tx.query(sql`
          INSERT INTO filter_presets (owner_id, name, query, origin_instance, origin_preset)
          VALUES (${user.id}, ${input.name}, ${query}, ${input.origin.instance}, ${input.origin.id})
          ON CONFLICT (owner_id, name) DO UPDATE SET query = excluded.query, origin_instance = excluded.origin_instance,
            origin_preset = excluded.origin_preset, updated_at = now()`);
        return { status: 'created' };
      });
    },
  );

  /** What the sender removed since it sent it: copies of its, or one's own it had a copy of (`home`). */
  app.post(
    '/api/transfer/removals',
    { config: { mcp: notForAgents('for other instances, with transfer tokens') } },
    async (request) => {
      const r = Removals.parse(request.body);
      const user = userOf(request);
      const me = await instanceId();
      const ids = (list: { id: string }[]) => list.map((x) => x.id);
      const homes = (list: { home?: { instance: string; id: string } | null }[]) =>
        list.flatMap((x) => (x.home?.instance === me ? [x.home.id] : []));
      await db.tx(async (tx) => {
        await tx.query(sql`
          DELETE FROM presets WHERE owner_id = ${user.id}
            AND (id = ANY(${homes(r.presets)}::uuid[]) OR (origin_instance = ${r.instance} AND origin_preset = ANY(${ids(r.presets)}::uuid[])))`);
        await tx.query(sql`
          DELETE FROM filter_presets WHERE owner_id = ${user.id}
            AND (id = ANY(${homes(r.searches)}::uuid[]) OR (origin_instance = ${r.instance} AND origin_preset = ANY(${ids(r.searches)}::uuid[])))`);
        if (r.luts.length)
          await tx.query(sql`
            UPDATE user_luts SET hidden_at = now(), updated_at = now()
            WHERE owner_id = ${user.id} AND lut_id = ANY(${r.luts}) AND hidden_at IS NULL`);
        // Kept without photos no longer: a tag a photo has stays on it.
        if (r.tags.length)
          await tx.query(sql`DELETE FROM user_tags WHERE owner_id = ${user.id} AND tag = ANY(${r.tags})`);
        if (r.redirects.length)
          await tx.query(sql`DELETE FROM tag_redirects WHERE owner_id = ${user.id} AND from_tag = ANY(${r.redirects})`);
      });
      return { status: 'updated' };
    },
  );
}

/**
 * A saved search's query as this user has it: its collections found (or made) here by
 * path, its tags through the user's redirects; filters by ids of the sender's that mean
 * nothing here (imports, versions) dropped. Null when nothing's left of it.
 */
async function receivedQuery(tx: Queryable, userId: string, input: SentSearch): Promise<string | null> {
  const params = new URLSearchParams(input.query);
  const out = new URLSearchParams();
  const redirects = await tagRedirects(tx, userId);
  for (const [key, value] of params) {
    if (key === 'import' || key === 'id') continue;
    if (key === 'collection' && value !== NO_COLLECTION) {
      const path = input.collections[value];
      if (path?.length) out.append(key, await collectionAt(tx, userId, path));
      continue;
    }
    if (key === 'tag' || key === 'notTag' || (key === 'tagAny' && value !== TOP_LEVEL)) {
      for (const t of redirected([value], redirects)) out.append(key, t);
      continue;
    }
    out.append(key, value);
  }
  return normalizeFilterQuery(out.toString()) || null;
}

/** Recipes this instance can't read yet (sent by a newer one) are refused, not guessed at. */
function checkRecipes(meta: SentVersion) {
  if (meta.history.end > meta.history.entries.length) throw badRequest('The history has no such entry');
  for (const e of meta.history.entries) {
    const version = (e.recipe as { version?: unknown }).version;
    if (typeof version === 'number' && version > EDIT_PARAMS_VERSION)
      throw new HttpError(422, 'This photo was edited with a newer version of RAWtisserie: update this instance first');
  }
}

const newVersionColumns = (meta: SentVersion): Partial<Versions> => ({
  import_id: meta.importId,
  origin_instance: meta.origin.instance,
  origin_version: meta.origin.id,
});

class NeedOriginal extends Error {}

/** The version a `SentVersion` lands on: a copy here (made now, or before), or one's own coming back (`home`). */
interface Found {
  versionId: string;
  status: ReceivedStatus;
  home: boolean;
}

/**
 * One's own version a copy sent back is of (`meta.home` naming this instance), or another
 * copy of the same version (sent here from its home before): the same photo's, not deleted.
 */
async function homeOf(userId: string, meta: SentVersion): Promise<Found | null> {
  const home = meta.home;
  if (!home) return null;
  if (home.instance === (await instanceId())) {
    const [own] = (await db.query(sql`
      SELECT v.id FROM versions v JOIN photos p ON p.id = v.photo_id
      WHERE v.id = ${home.id} AND p.owner_id = ${userId} AND p.sha256 = ${meta.sha256}`)) as { id: string }[];
    return own ? { versionId: own.id, status: 'updated', home: true } : null;
  }
  const [sibling] = (await db.query(sql`
    SELECT v.id FROM versions v JOIN photos p ON p.id = v.photo_id
    WHERE p.owner_id = ${userId} AND v.origin_instance = ${home.instance} AND v.origin_version = ${home.id}
    LIMIT 1`)) as { id: string }[];
  return sibling ? { versionId: sibling.id, status: 'updated', home: false } : null;
}

/**
 * The copy of `meta`'s version here: the one sent before, else a new one on the photo
 * (stored from `file` if the user doesn't have its original, else `NeedOriginal`). A
 * file that isn't needed is read to its end and dropped.
 */
async function findOrCreate(
  userId: string,
  meta: SentVersion,
  file: (Readable & { truncated?: boolean }) | null,
): Promise<Found> {
  const [copy] = (await db.query(sql`
    SELECT v.id FROM versions v JOIN photos p ON p.id = v.photo_id
    WHERE p.owner_id = ${userId} AND v.origin_instance = ${meta.origin.instance} AND v.origin_version = ${meta.origin.id}
    LIMIT 1`)) as { id: string }[];
  const known = copy ? { versionId: copy.id, status: 'updated' as const, home: false } : await homeOf(userId, meta);
  if (known) {
    await drain(file);
    return known;
  }
  const [photo] = (await db.query(sql`
    SELECT id FROM photos WHERE owner_id = ${userId} AND sha256 = ${meta.sha256}`)) as Pick<Photos, 'id'>[];
  if (!photo) {
    if (!file) throw new NeedOriginal('The original is needed');
    const result = await ingestFile(userId, meta.filename, file, {
      allowDeleted: true,
      version: newVersionColumns(meta),
      modifiedAt: meta.fileModifiedAt == null ? null : new Date(meta.fileModifiedAt),
    });
    if (result.status === 'skipped') throw new HttpError(422, result.reason);
    if (result.status === 'created') return { versionId: result.versionId, status: 'created', home: false };
    return createOn(result.photoId, meta);
  }
  await drain(file);
  return createOn(photo.id, meta);
}

async function drain(file: Readable | null) {
  if (!file) return;
  file.resume();
  await finished(file).catch(() => {});
}

async function createOn(photoId: string, meta: SentVersion) {
  const [row] = await versions(db).insert({ ...newVersionColumns(meta), photo_id: photoId });
  return { versionId: row!.id, status: 'created' as const, home: false };
}

/**
 * What a version here shares with its copies elsewhere, as `SentVersion` carries it
 * (`patch`'s fields, and the collection's path), to merge against.
 */
async function sharedHere(tx: Queryable, userId: string, v: Versions & Photos): Promise<Shared> {
  const here: Shared = {};
  const columns = v as unknown as Record<string, unknown>;
  for (const [key, column] of Object.entries({ ...VERSION_FIELDS, ...PHOTO_FIELDS }))
    here[key] = key === 'tags' ? (v.tags.filter((t) => !!t) as string[]) : columns[column as string];
  here.collection = v.collection_id ? await collectionPath(tx, userId, v.collection_id) : null;
  return shareable(here);
}

/**
 * Make the version match what was sent: culling, metadata, the photo's corrections and
 * collection merged over what's here against what both last agreed on (`merge.ts`), the
 * history replaced if untouched here since, else the sender's recipe on top. What was
 * sent is then what both agreed on: the copy's `origin_patch`, or, for one's own version
 * come back (`found.home`), the connection to the sender's (`sent_versions`).
 */
async function update(userId: string, found: Found, meta: SentVersion) {
  const { versionId, home } = found;
  const isNew = found.status === 'created';
  await db.tx(async (tx) => {
    const [v] = (await tx.query(sql`
      SELECT v.*, p.*, v.id, p.exif IS NULL AS no_exif,
        (SELECT h.recipe FROM history_entries h WHERE h.version_id = v.id AND h.seq = v.history_end) AS current
      FROM versions v JOIN photos p ON p.id = v.photo_id
      WHERE v.id = ${versionId} AND p.owner_id = ${userId} FOR UPDATE OF v`)) as (Versions &
      Photos & { no_exif: boolean; current: unknown })[];
    if (!v) throw conflict('The copy went away while it was updated');
    // What this instance last sent the sender of one's own version, if it's connected to
    // it, or what the sender last pulled of it (roadmap 8.24).
    const [agreed] = home
      ? ((await tx.query(sql`
          SELECT 'sent' AS via, s.remote_id::text AS remote_id, s.patch, s.revision
          FROM sent_versions s JOIN remote_instances r ON r.id = s.remote_id
          WHERE r.owner_id = ${userId} AND r.remote_id = ${meta.origin.instance} AND s.version_id = ${versionId}
          UNION ALL
          SELECT 'pulled', NULL, patch, revision FROM pulled_versions
          WHERE owner_id = ${userId} AND instance = ${meta.origin.instance} AND version_id = ${versionId}
          LIMIT 1`)) as {
          via: 'sent' | 'pulled';
          remote_id: string | null;
          patch: Shared | null;
          revision: number | null;
        }[])
      : [];
    // Its tags as this user has them (their redirects, roadmap 8.19).
    const sent: Shared = shareable({
      ...meta.patch,
      ...(meta.patch.tags && { tags: await redirectTags(tx, userId, meta.patch.tags) }),
      ...(meta.collection && { collection: meta.collection }),
    });
    const base = isNew ? null : home ? (agreed?.patch ?? null) : ((v.origin_patch as Shared | null) ?? null);
    const merged = mergeShared(base, await sharedHere(tx, userId, v), sent);
    const { collection, ...patch } = merged as VersionPatch & { collection?: string[] };
    await versions(tx).update(
      { id: versionId },
      {
        ...toColumns<Versions>(patch, VERSION_FIELDS),
        // Sent again, a copy comes back from the trash (one's own stays where it was put);
        // it belongs to this transfer's import.
        ...(!home && { trashed_at: null }),
        import_id: meta.importId,
        ...(meta.importedEdits !== undefined && { imported_edits: meta.importedEdits }),
      },
    );
    const photo = toColumns<Photos>(patch, PHOTO_FIELDS);
    if (meta.exif) Object.assign(photo, { exif: meta.exif, ...exifColumns(meta.exif) });
    // In the sender's collection; one without collection there leaves it where it is here.
    if (collection?.length) Object.assign(photo, { collection_id: await collectionAt(tx, userId, collection) });
    if (Object.keys(photo).length) await tx.query(updatePhoto(v.photo_id, photo));

    const { entries, end } = meta.history;
    const agreedRevision = home ? (agreed?.revision ?? null) : v.origin_revision;
    const untouched = isNew || v.revision === agreedRevision;
    let ops;
    if (untouched) {
      // The same history (sent back unchanged, a link's round): nothing to do, no render.
      const stored = (await tx.query(sql`
        SELECT label, recipe FROM history_entries WHERE version_id = ${versionId} ORDER BY seq`)) as {
        label: string;
        recipe: unknown;
      }[];
      const same =
        !isNew &&
        end === v.history_end &&
        stored.length === entries.length &&
        stored.every(
          (s, i) =>
            s.label === entries[i]!.label && sameJson(s.recipe, normalizeEditParams(entries[i]!.recipe as never)),
        );
      if (!same) ops = [{ type: 'splice' as const, from: 1, entries, end }];
    } else if (end > 0 && JSON.stringify(entries[end - 1]!.recipe) !== JSON.stringify(v.current)) {
      // Edited here since: kept, under the sender's current recipe.
      const label = `Sent from ${meta.origin.label}`;
      const entry = { label, recipe: entries[end - 1]!.recipe };
      ops = [{ type: 'splice' as const, from: v.history_end + 1, entries: [entry], end: v.history_end + 1 }];
    }
    const revision = ops ? (await applyHistoryChange(tx, userId, versionId, { ops }))!.revision : v.revision;
    if (!home) await versions(tx).update({ id: versionId }, { origin_revision: revision, origin_patch: sent });
    else if (agreed?.via === 'sent')
      await tx.query(sql`
        UPDATE sent_versions SET patch = ${JSON.stringify(sent)}::jsonb, revision = ${revision}
        WHERE remote_id = ${agreed.remote_id}::uuid AND version_id = ${versionId}`);
    else if (agreed)
      await tx.query(sql`
        UPDATE pulled_versions SET patch = ${JSON.stringify(sent)}::jsonb, revision = ${revision}
        WHERE owner_id = ${userId} AND instance = ${meta.origin.instance} AND version_id = ${versionId}`);
  });
}

/**
 * The columns a render fills from the file's metadata that aren't corrections (those come
 * in `patch`): the copy's renders never read them, since it already has `exif`.
 */
export function exifColumns(exif: Record<string, unknown>): Pick<Partial<Photos>, 'width' | 'height'> {
  const { width, height } = exif;
  const size = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;
  // Without both, the copy keeps what it has.
  return size(width) && size(height) ? { width, height } : {};
}

function updatePhoto(id: string, columns: Partial<Photos>) {
  const sets = Object.entries(columns).map(([column, value]) =>
    column === 'exif' ? sql`exif = ${JSON.stringify(value)}::jsonb` : sql`${sql.ident(column)} = ${value}`,
  );
  return sql`UPDATE photos SET ${sql.join(sets, sql`, `)}, updated_at = now() WHERE id = ${id}`;
}
