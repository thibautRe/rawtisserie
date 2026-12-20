/**
 * Pulling from another instance (roadmap 8.24 phase 3): the side that can reach the
 * other takes what changed there, so a laptop keeps up with a server that can't reach
 * it. The source serves its feed to `pull` tokens (`pullRoutes`): versions past a cursor
 * (`versions.change_seq`) as it would send them (`feed.ts`), their originals, its
 * settings and LUTs. The puller (`runPull`) takes them through its own receiving routes
 * (`receive.ts`), called in-process as the user, so a pulled version merges exactly as a
 * sent one does; it remembers where it got to (`remote_instances.pulled_seq`) and what
 * it took (`pulled_settings`; `sent_versions`, so a link's sending doesn't send back
 * what it just pulled). The source remembers what was pulled (`pulled_versions`): when
 * the copy comes back, the base of its merge.
 */
import { Readable } from 'node:stream';
import type { ReadableStream as WebStream } from 'node:stream/web';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AS_USER_HEADER, asUser } from '../auth/routes.ts';
import type { SessionUser } from '../auth/sessions.ts';
import { toSessionUser } from '../auth/sessions.ts';
import { db, sql } from '../db.ts';
import { notFound } from '../errors.ts';
import { readLut } from '../luts/files.ts';
import { notForAgents } from '../mcp/exposure.ts';
import { originalKey } from '../photos/storage.ts';
import { storage } from '../storage/index.ts';
import type Users from '../__generated__/users.ts';
import { agreedPatch, feedVersion, fingerprintOf } from './feed.ts';
import { instanceId } from './instance.ts';
import { PULL_PROTOCOL, type PulledPage, type PulledSetting, type Removals, type SentTrash } from './protocol.ts';
import { type Remote, RemoteError, hello, remoteError, remoteFetch } from './remote.ts';
import { versionBody } from './send.ts';
import { settingsOf, takeSettings } from './settings.ts';

/** Versions a page of the feed holds. */
const PAGE = 50;
/** Downloading an original can take a while. */
const ORIGINAL_TIMEOUT_MS = 30 * 60_000;

const PageQuery = z.object({
  after: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(PAGE),
  /** The puller's instance: what it pulls is remembered for when it sends it back. */
  instance: z.uuid(),
  /** Trashed versions too (the puller's trash follows). */
  trash: z.enum(['0', '1']).default('0'),
});

const userOf = (request: FastifyRequest) => request.tokenUser!;

/** The source's side: its feed, for `pull` tokens (inside `receiveRoutes`, which checks them). */
export async function pullRoutes(app: FastifyInstance) {
  const config = { mcp: notForAgents('for other instances, with pull tokens') };

  app.get('/api/transfer/pull/versions', { config }, async (request): Promise<PulledPage> => {
    const user = userOf(request);
    const q = PageQuery.parse(request.query);
    const rows = (await db.query(sql`
      SELECT v.id, v.change_seq FROM versions v JOIN photos p ON p.id = v.photo_id
      WHERE p.owner_id = ${user.id} AND v.change_seq > ${q.after}
      ORDER BY v.change_seq LIMIT ${q.limit}`)) as { id: string; change_seq: string }[];
    const next = rows.length ? Number(rows.at(-1)!.change_seq) : q.after;
    const [{ remaining }] = (await db.query(sql`
      SELECT count(*)::int AS remaining FROM versions v JOIN photos p ON p.id = v.photo_id
      WHERE p.owner_id = ${user.id} AND v.change_seq > ${next}`)) as [{ remaining: number }];
    const origin = { instance: await instanceId(), label: request.host };
    const versions: PulledPage['versions'] = [];
    for (const r of rows) {
      const v = await feedVersion(user.id, r.id, origin, { trashed: q.trash === '1' });
      if (!v) continue;
      versions.push({ seq: Number(r.change_seq), meta: v.meta, trashed: v.trashed });
      if (!v.trashed)
        await db.query(sql`
          INSERT INTO pulled_versions (owner_id, instance, version_id, patch, revision)
          VALUES (${user.id}, ${q.instance}, ${r.id}, ${agreedPatch(v.meta)}::jsonb, ${v.revision})
          ON CONFLICT (owner_id, instance, version_id) DO UPDATE
          SET patch = excluded.patch, revision = excluded.revision`);
    }
    return { versions, next, remaining };
  });

  app.get('/api/transfer/pull/originals/:id', { config }, async (request, reply) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    const [row] = (await db.query(sql`
      SELECT p.storage_key FROM versions v JOIN photos p ON p.id = v.photo_id
      WHERE v.id = ${id} AND p.owner_id = ${userOf(request).id}`)) as { storage_key: string }[];
    const file = row && (await storage.get(originalKey(row.storage_key)));
    if (!file) throw notFound('Original not found');
    return reply.type('application/octet-stream').send(file);
  });

  app.get('/api/transfer/pull/settings', { config }, async (request) => {
    const settings: PulledSetting[] = await settingsOf(userOf(request).id, {
      instance: await instanceId(),
      label: request.host,
    });
    return { settings };
  });

  app.get('/api/transfer/pull/luts/:id', { config }, async (request, reply) => {
    const { id } = z.object({ id: z.string().max(100) }).parse(request.params);
    const [row] = await db.query(sql`
      SELECT 1 FROM user_luts WHERE owner_id = ${userOf(request).id} AND lut_id = ${id}`);
    const packed = row && (await readLut(id));
    if (!packed) throw notFound('LUT not found');
    return reply.type('application/octet-stream').send(packed);
  });
}

// ── The puller's side ───────────────────────────────────────────────────────

/** This side's own `/api/transfer/…` routes, as the user: what a pull takes goes through them. */
class Here {
  app: FastifyInstance;
  user: SessionUser;
  constructor(app: FastifyInstance, user: SessionUser) {
    this.app = app;
    this.user = user;
  }

  inject(method: 'POST' | 'PUT', url: string, payload: unknown, type = 'application/json') {
    return this.app.inject({
      method,
      url,
      headers: { [AS_USER_HEADER]: asUser(this.user), 'content-type': type },
      payload: (type === 'application/json' ? JSON.stringify(payload) : payload) as string,
    });
  }

  async request<T>(method: 'POST' | 'PUT', url: string, payload: unknown, type = 'application/json'): Promise<T> {
    const res = await this.inject(method, url, payload, type);
    if (res.statusCode >= 400) {
      let message = `${url}: ${res.statusCode}`;
      try {
        message = (JSON.parse(res.body) as { error?: string }).error ?? message;
      } catch {
        // Not JSON: the status says enough.
      }
      throw new RemoteError(message);
    }
    return (res.body ? JSON.parse(res.body) : null) as T;
  }
}

/** A pull: settings first (LUTs before the versions that use them), then versions, page by page. */
export async function runPull(app: FastifyInstance, id: string, log: FastifyBaseLogger) {
  const [t] = (await db.query(sql`
    SELECT t.owner_id, t.settings_sent, t.origin_label, r.id AS remote_id, r.url, r.token, r.remote_id AS remote_instance,
      r.sync, r.pulled_seq
    FROM transfers t JOIN remote_instances r ON r.id = t.remote_id WHERE t.id = ${id}`)) as {
    owner_id: string;
    settings_sent: boolean;
    origin_label: string;
    remote_id: string;
    url: string;
    token: string;
    remote_instance: string;
    sync: string[];
    pulled_seq: string;
  }[];
  if (!t) return;
  const remote: Remote = { url: t.url, token: t.token };
  const there = await hello(remote);
  if (there.instance !== t.remote_instance)
    throw new RemoteError(`${t.url} is another instance now: connect it again`, true);
  if (there.protocol < PULL_PROTOCOL)
    throw new RemoteError(`${t.url} can’t be pulled from: update RAWtisserie there first`, true);
  if (!there.scopes?.includes('pull'))
    throw new RemoteError(
      'The token from there doesn’t allow pulling: make one that does, and edit the instance',
      true,
    );
  const [user] = (await db.query(sql`SELECT * FROM users WHERE id = ${t.owner_id}`)) as Users[];
  if (!user) return;
  const here = new Here(app, toSessionUser(user));
  const me = await instanceId();

  if (!t.settings_sent) {
    const n = await pullSettings(remote, here, t.remote_id, there.instance, t.sync);
    await db.query(sql`UPDATE transfers SET extras_sent = ${n}, settings_sent = true WHERE id = ${id}`);
  }

  const trash = t.sync.includes('trash');
  let after = Number(t.pulled_seq);
  for (;;) {
    const [state] = (await db.query(sql`SELECT status FROM transfers WHERE id = ${id}`)) as { status: string }[];
    if (state?.status !== 'running') return;
    const query = new URLSearchParams({ after: String(after), instance: me, trash: trash ? '1' : '0' });
    const res = await remoteFetch(remote, `/api/transfer/pull/versions?${query}`, {});
    if (!res.ok) throw new RemoteError(await remoteError(res));
    const page = (await res.json()) as PulledPage;
    for (const { meta, trashed } of page.versions) {
      const what = `“${meta.filename}”`;
      if (trashed) {
        await here.request('POST', '/api/transfer/trash', {
          instance: meta.origin.instance,
          versions: [{ id: meta.origin.id, home: meta.home ?? null, trashed: true }],
        } satisfies SentTrash);
        continue;
      }
      const taken = { ...meta, importId: id };
      let result: { status: 'created' | 'updated'; versionId: string };
      try {
        result = await takeVersion(here, taken, remote);
      } catch (err) {
        log.warn({ err, version: meta.origin.id }, 'could not pull a version');
        // Where it stopped: retrying goes on from this version.
        throw new RemoteError(`${what}: ${err instanceof Error ? err.message : String(err)}`);
      }
      await tookVersion(t.remote_id, t.owner_id, result.versionId, meta, t.origin_label);
      await db.query(sql`
        INSERT INTO transfer_items (transfer_id, version_id, position, status)
        VALUES (${id}, ${result.versionId}, ${(await itemCount(id)) + 1}, ${result.status})
        ON CONFLICT (transfer_id, version_id) DO UPDATE SET status = excluded.status`);
    }
    after = page.next;
    await db.query(sql`UPDATE remote_instances SET pulled_seq = ${after} WHERE id = ${t.remote_id}`);
    await db.query(sql`UPDATE transfers SET remaining = ${page.remaining} WHERE id = ${id}`);
    if (page.remaining === 0) return;
  }
}

const itemCount = async (id: string) =>
  ((await db.query(sql`SELECT count(*)::int AS n FROM transfer_items WHERE transfer_id = ${id}`)) as [{ n: number }])[0]
    .n;

/** A version taken here: as sent, its original fetched from there only when it's needed. */
async function takeVersion(here: Here, meta: PulledPage['versions'][number]['meta'], remote: Remote) {
  type Taken = { status: 'created' | 'updated'; versionId: string };
  const post = (file: AsyncIterable<Buffer> | null) => {
    const { type, body } = versionBody(meta, file);
    return here.inject('POST', '/api/transfer/versions', body, type);
  };
  const first = await post(null);
  if (first.statusCode < 400) return first.json<Taken>();
  const answer = first.json<{ error?: string; needOriginal?: boolean }>();
  if (!(first.statusCode === 409 && answer.needOriginal)) throw new RemoteError(answer.error ?? `${first.statusCode}`);
  const res = await remoteFetch(remote, `/api/transfer/pull/originals/${meta.origin.id}`, {
    timeoutMs: ORIGINAL_TIMEOUT_MS,
  });
  if (!res.ok || !res.body) throw new RemoteError(await remoteError(res));
  const second = await post(Readable.fromWeb(res.body as WebStream<Uint8Array>) as AsyncIterable<Buffer>);
  if (second.statusCode >= 400)
    throw new RemoteError(second.json<{ error?: string }>().error ?? `${second.statusCode}`);
  return second.json<Taken>();
}

/**
 * Taken: this side's version is what the other side has, as far as sending goes, so a
 * link's sending skips it until it changes here (its fingerprint, as `sendVersion`
 * makes it), and what was taken is the base of the next merge either way.
 */
async function tookVersion(
  remoteId: string,
  ownerId: string,
  versionId: string,
  taken: PulledPage['versions'][number]['meta'],
  label: string,
) {
  const v = await feedVersion(ownerId, versionId, { instance: await instanceId(), label });
  if (!v) return;
  await db.query(sql`
    INSERT INTO sent_versions (remote_id, version_id, fingerprint, patch, revision)
    VALUES (${remoteId}, ${versionId}, ${fingerprintOf(v.meta)}, ${agreedPatch(taken)}::jsonb, ${v.revision})
    ON CONFLICT (remote_id, version_id) DO UPDATE
    SET fingerprint = excluded.fingerprint, patch = excluded.patch, revision = excluded.revision`);
}

/** The other side's settings, taken here (`settings.ts`): answers how many changed. */
async function pullSettings(remote: Remote, here: Here, remoteId: string, instance: string, sync: string[]) {
  const res = await remoteFetch(remote, '/api/transfer/pull/settings', {});
  if (!res.ok) throw new RemoteError(await remoteError(res));
  const { settings } = (await res.json()) as { settings: PulledSetting[] };
  return takeSettings(
    remoteId,
    sync,
    settings,
    async (s) => {
      if (s.kind !== 'lut') {
        await here.request('PUT', s.path, s.body);
        return;
      }
      const lut = await remoteFetch(remote, `/api/transfer/pull/luts/${encodeURIComponent(s.key)}`, {});
      if (!lut.ok) throw new RemoteError(`The LUT “${s.key}”: ${await remoteError(lut)}`);
      await here.request('POST', s.path, Buffer.from(await lut.arrayBuffer()), 'application/octet-stream');
    },
    async (removals) => {
      await here.request('POST', '/api/transfer/removals', { instance, ...removals } satisfies Removals);
    },
  );
}
