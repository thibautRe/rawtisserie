/**
 * Sending to another instance (`receive.ts` there): the instances a user connected,
 * and transfers, run here one at a time (they go on without the page, and resume when
 * the server starts). A transfer sends versions (a selection, or all of them), after the
 * user's settings that changed (`settings.ts`); each version takes the LUTs its recipes
 * use, and its original only if the other side doesn't have it. What was sent is
 * remembered by a fingerprint, so sending again skips what hasn't changed. A transfer
 * may pull instead (`pull.ts`), and a connection kept in step (a link, roadmap 8.24
 * phase 4) pulls and sends on its own, on a timer (`TransferRunner.links`).
 */
import { INSTANCE_SCOPES, type InstancePatch, type RemoteInstance, SYNC_KINDS, type Transfer } from '@rawtisserie/api';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import { type EditParams, isBuiltinLut, lutIds } from '@rawtisserie/pipeline';
import { currentUser, requireUser } from '../auth/routes.ts';
import { db, sql } from '../db.ts';
import { badRequest, conflict, notFound } from '../errors.ts';
import { type Fits, Target, targetClause } from '../photos/query.ts';
import { readLut } from '../luts/files.ts';
import { originalKey } from '../photos/storage.ts';
import { storage } from '../storage/index.ts';
import { instanceId } from './instance.ts';
import {
  type Hello,
  PULL_PROTOCOL,
  SETTINGS_PROTOCOL,
  type SentPreset,
  type SentTrash,
  type SentVersion,
} from './protocol.ts';
import { syncSettings } from './settings.ts';
import { type Remote, RemoteError, hello, normalizeUrl, remoteError, remoteFetch } from './remote.ts';
import { agreedPatch, feedVersion, fingerprintOf } from './feed.ts';
import { runPull } from './pull.ts';
import { MAX_COUNT, checkCount } from '../limits.ts';
import { notForAgents } from '../mcp/exposure.ts';

const Id = z.object({ id: z.uuid() });
const Patch = z
  .object({
    url: z.string().min(1).max(500).optional(),
    token: z.string().trim().min(1).max(200).optional(),
    sync: z.array(z.enum(SYNC_KINDS)).optional(),
    link: z.boolean().optional(),
  })
  .refine((p) => Object.values(p).some((v) => v !== undefined), 'Nothing to change');
type _SentPatch = Fits<InstancePatch, z.input<typeof Patch>>;
/** Uploading an original can take a while. */
const ORIGINAL_TIMEOUT_MS = 30 * 60_000;

interface RemoteRow {
  id: string;
  owner_id: string;
  url: string;
  token: string;
  remote_id: string;
  remote_account: string;
  created_at: Date;
  sync: string[];
  can: string[];
  link: boolean;
  linked_at: Date | null;
}

const remoteDto = (r: RemoteRow): RemoteInstance => ({
  id: r.id,
  url: r.url,
  account: r.remote_account,
  createdAt: r.created_at.toISOString(),
  sync: SYNC_KINDS.filter((k) => r.sync.includes(k)),
  can: INSTANCE_SCOPES.filter((k) => r.can.includes(k)),
  link: r.link,
  linkedAt: r.linked_at?.toISOString() ?? null,
});

/** What a token allows there, as it says (`transfer` alone before it could say). */
const canOf = (there: Hello) => INSTANCE_SCOPES.filter((s) => (there.scopes ?? ['transfer']).includes(s));
/** How often a link pulls and sends (when nothing failed meanwhile). */
export const LINK_MINUTES = 5;

export async function sendRoutes(app: FastifyInstance, { runner }: { runner: TransferRunner }) {
  app.addHook('preHandler', requireUser);

  app.get(
    '/api/instances',
    { config: { mcp: notForAgents('connecting and sending to other instances is the user’s') } },
    async (request) => {
      const rows = (await db.query(sql`
      SELECT * FROM remote_instances WHERE owner_id = ${currentUser(request).id} ORDER BY created_at`)) as RemoteRow[];
      return { instances: rows.map(remoteDto) };
    },
  );

  /** Connect an instance: its address and a token made there, checked by asking it. */
  app.post(
    '/api/instances',
    { config: { mcp: notForAgents('connecting and sending to other instances is the user’s') } },
    async (request, reply) => {
      const input = z.object({ url: z.string().min(1).max(500), token: z.string().trim().min(1).max(200) });
      const { url: given, token } = input.parse(request.body);
      const url = normalizeUrl(given);
      const [mine] = (await db.query(sql`
      SELECT count(*)::int AS n FROM remote_instances WHERE owner_id = ${currentUser(request).id} AND url <> ${url}`)) as {
        n: number;
      }[];
      checkCount(mine!.n, MAX_COUNT.instances, 'connected instances');
      const there = await hello({ url, token });
      if (there.instance === (await instanceId())) throw badRequest('That’s this instance');
      const account = `${there.account.displayName} <${there.account.email}>`;
      const [row] = (await db.query(sql`
      INSERT INTO remote_instances (owner_id, url, token, remote_id, remote_account, can)
      VALUES (${currentUser(request).id}, ${url}, ${token}, ${there.instance}, ${account}, ${canOf(there)})
      ON CONFLICT (owner_id, url) DO UPDATE SET token = excluded.token, remote_id = excluded.remote_id,
        remote_account = excluded.remote_account, can = excluded.can
      RETURNING *`)) as RemoteRow[];
      return reply.code(201).send(remoteDto(row!));
    },
  );

  /**
   * Edit an instance: a new address (it moved) or token, checked by asking it. It must be
   * the same instance (its id), so what was sent there and its transfers carry over.
   */
  app.patch(
    '/api/instances/:id',
    { config: { mcp: notForAgents('connecting and sending to other instances is the user’s') } },
    async (request) => {
      const { id } = Id.parse(request.params);
      const user = currentUser(request);
      const patch = Patch.parse(request.body);
      const [row] = (await db.query(sql`
      SELECT * FROM remote_instances WHERE id = ${id} AND owner_id = ${user.id}`)) as RemoteRow[];
      if (!row) throw notFound('Instance not found');
      if (patch.sync)
        await db.query(
          sql`UPDATE remote_instances SET sync = ${patch.sync} WHERE id = ${id} AND owner_id = ${user.id}`,
        );
      if (patch.link !== undefined) {
        await db.query(sql`
          UPDATE remote_instances SET link = ${patch.link}, origin_label = ${request.host}
          WHERE id = ${id} AND owner_id = ${user.id}`);
        if (patch.link) runner.links();
      }
      // What follows each transfer, or the link: nothing to ask the other side.
      if (patch.url === undefined && patch.token === undefined) {
        const [updated] = (await db.query(sql`SELECT * FROM remote_instances WHERE id = ${id}`)) as RemoteRow[];
        return remoteDto(updated!);
      }
      const url = patch.url === undefined ? row.url : normalizeUrl(patch.url);
      const token = patch.token ?? row.token;
      const [taken] = await db.query(sql`
      SELECT 1 FROM remote_instances WHERE owner_id = ${user.id} AND url = ${url} AND id <> ${id}`);
      if (taken) throw conflict('Another connected instance has that address');
      const there = await hello({ url, token });
      if (there.instance !== row.remote_id)
        throw badRequest('That’s another instance: connect it instead (Connect an instance…)');
      const account = `${there.account.displayName} <${there.account.email}>`;
      const updated = await db.tx(async (tx) => {
        const [r] = (await tx.query(sql`
        UPDATE remote_instances SET url = ${url}, token = ${token}, remote_account = ${account}, can = ${canOf(there)}
        WHERE id = ${id} AND owner_id = ${user.id}
        RETURNING *`)) as RemoteRow[];
        // Another account there has none of what was sent: send it all again next time.
        if (r && account !== row.remote_account) {
          await tx.query(sql`DELETE FROM sent_versions WHERE remote_id = ${id}`);
          await tx.query(sql`DELETE FROM sent_settings WHERE remote_id = ${id}`);
          await tx.query(sql`DELETE FROM pulled_settings WHERE remote_id = ${id}`);
          await tx.query(sql`UPDATE remote_instances SET pulled_seq = 0, pushed_seq = 0 WHERE id = ${id}`);
        }
        return r;
      });
      if (!updated) throw notFound('Instance not found');
      return remoteDto(updated);
    },
  );

  app.delete(
    '/api/instances/:id',
    { config: { mcp: notForAgents('connecting and sending to other instances is the user’s') } },
    async (request) => {
      const { id } = Id.parse(request.params);
      const gone = await db.query(sql`
      DELETE FROM remote_instances WHERE id = ${id} AND owner_id = ${currentUser(request).id} RETURNING id`);
      if (!gone.length) throw notFound('Instance not found');
      return { ok: true };
    },
  );

  /** Send versions (a `Target`: ids or a filter), or everything, to an instance: a transfer, run here. */
  app.post(
    '/api/instances/:id/send',
    { config: { mcp: notForAgents('connecting and sending to other instances is the user’s') } },
    async (request, reply) => {
      const { id } = Id.parse(request.params);
      const user = currentUser(request);
      const body = z.union([Target, z.object({ everything: z.literal(true) })]).parse(request.body);
      const [remote] = (await db.query(sql`
      SELECT id, can FROM remote_instances WHERE id = ${id} AND owner_id = ${user.id}`)) as { can: string[] }[];
      if (!remote) throw notFound('Instance not found');
      if (!remote.can.includes('transfer'))
        throw badRequest('Its token there doesn’t allow sending: make one that does, and edit the instance');
      const everything = 'everything' in body;
      const transferId = await db.tx(async (tx) => {
        const [t] = (await tx.query(sql`
        INSERT INTO transfers (owner_id, remote_id, everything, origin_label)
        VALUES (${user.id}, ${id}, ${everything}, ${request.host})
        RETURNING id`)) as { id: string }[];
        // In the library's order of files, versions of a file together: its original goes once.
        await tx.query(sql`
        INSERT INTO transfer_items (transfer_id, version_id, position)
        SELECT ${t!.id}, v.id, row_number() OVER (ORDER BY p.created_at, p.id, v.position, v.id)
        FROM versions v JOIN photos p ON p.id = v.photo_id
        WHERE ${'everything' in body ? sql`p.owner_id = ${user.id} AND v.trashed_at IS NULL` : await targetClause(user.id, body)}`);
        return t!.id;
      });
      runner.kick();
      return reply.code(201).send(await transferDto(user.id, transferId));
    },
  );

  /** Pull from an instance (its token there allows it): what changed there since the last pull. */
  app.post(
    '/api/instances/:id/pull',
    { config: { mcp: notForAgents('connecting and sending to other instances is the user’s') } },
    async (request, reply) => {
      const { id } = Id.parse(request.params);
      const user = currentUser(request);
      const [remote] = (await db.query(sql`
      SELECT can FROM remote_instances WHERE id = ${id} AND owner_id = ${user.id}`)) as { can: string[] }[];
      if (!remote) throw notFound('Instance not found');
      if (!remote.can.includes('pull'))
        throw badRequest('Its token there doesn’t allow pulling: make one that does, and edit the instance');
      const [t] = (await db.query(sql`
        INSERT INTO transfers (owner_id, remote_id, everything, origin_label, direction)
        VALUES (${user.id}, ${id}, false, ${request.host}, 'pull') RETURNING id`)) as { id: string }[];
      runner.kick();
      return reply.code(201).send(await transferDto(user.id, t!.id));
    },
  );

  /** A link's pull and sending, now rather than on its timer. */
  app.post(
    '/api/instances/:id/sync',
    { config: { mcp: notForAgents('connecting and sending to other instances is the user’s') } },
    async (request) => {
      const { id } = Id.parse(request.params);
      const user = currentUser(request);
      const [remote] = await db.query(sql`
      SELECT 1 FROM remote_instances WHERE id = ${id} AND owner_id = ${user.id} AND link`);
      if (!remote) throw notFound('Linked instance not found');
      const ids = await startLink(id);
      runner.kick();
      return { transfers: await Promise.all(ids.map((t) => transferDto(user.id, t))) };
    },
  );

  app.get(
    '/api/transfers/:id',
    { config: { mcp: notForAgents('connecting and sending to other instances is the user’s') } },
    async (request) => {
      const { id } = Id.parse(request.params);
      return transferDto(currentUser(request).id, id);
    },
  );

  /** Send the failed versions again. */
  app.post(
    '/api/transfers/:id/retry',
    { config: { mcp: notForAgents('connecting and sending to other instances is the user’s') } },
    async (request) => {
      const { id } = Id.parse(request.params);
      const user = currentUser(request);
      const updated = await db.query(sql`
      UPDATE transfers SET status = 'running', error = NULL, finished_at = NULL
      WHERE id = ${id} AND owner_id = ${user.id} AND status <> 'running' RETURNING id`);
      if (!updated.length) throw notFound('Transfer not found (or still running)');
      await db.query(sql`
      UPDATE transfer_items SET status = 'waiting', error = NULL WHERE transfer_id = ${id} AND status = 'failed'`);
      runner.kick();
      return transferDto(user.id, id);
    },
  );

  app.post(
    '/api/transfers/:id/cancel',
    { config: { mcp: notForAgents('connecting and sending to other instances is the user’s') } },
    async (request) => {
      const { id } = Id.parse(request.params);
      const user = currentUser(request);
      await db.query(sql`
      UPDATE transfers SET status = 'cancelled', finished_at = now()
      WHERE id = ${id} AND owner_id = ${user.id} AND status = 'running'`);
      return transferDto(user.id, id);
    },
  );
}

async function transferDto(ownerId: string, id: string): Promise<Transfer> {
  const [t] = (await db.query(sql`
    SELECT t.*, r.url FROM transfers t JOIN remote_instances r ON r.id = t.remote_id
    WHERE t.id = ${id} AND t.owner_id = ${ownerId}`)) as {
    id: string;
    url: string;
    everything: boolean;
    direction: Transfer['direction'];
    via_link: boolean;
    remaining: number;
    status: Transfer['status'];
    error: string | null;
    extras_sent: number;
    created_at: Date;
    finished_at: Date | null;
  }[];
  if (!t) throw notFound('Transfer not found');
  const counts = (await db.query(sql`
    SELECT status, count(*)::int AS n FROM transfer_items WHERE transfer_id = ${id} GROUP BY status`)) as {
    status: string;
    n: number;
  }[];
  const failed = (await db.query(sql`
    SELECT i.version_id, p.original_filename, i.error
    FROM transfer_items i JOIN versions v ON v.id = i.version_id JOIN photos p ON p.id = v.photo_id
    WHERE i.transfer_id = ${id} AND i.status = 'failed' ORDER BY i.position LIMIT 200`)) as {
    version_id: string;
    original_filename: string;
    error: string | null;
  }[];
  const count = (s: string) => counts.find((c) => c.status === s)?.n ?? 0;
  return {
    id: t.id,
    url: t.url,
    everything: t.everything,
    direction: t.direction,
    viaLink: t.via_link,
    status: t.status,
    error: t.error,
    // A pull's items are what it brought; what's left there, as the other side said.
    total: counts.reduce((sum, c) => sum + c.n, 0) + t.remaining,
    created: count('created'),
    updated: count('updated'),
    unchanged: count('unchanged'),
    failed: count('failed'),
    waiting: count('waiting') + t.remaining,
    extrasSent: t.extras_sent,
    failures: failed.map((f) => ({ versionId: f.version_id, filename: f.original_filename, error: f.error })),
    createdAt: t.created_at.toISOString(),
    finishedAt: t.finished_at?.toISOString() ?? null,
  };
}

// ── Running transfers ───────────────────────────────────────────────────────

/** Runs transfers one at a time, in the order they were made; and links on their timer. */
export class TransferRunner {
  private running: Promise<void> | null = null;
  private again = false;
  private log: FastifyBaseLogger;
  /** The app, whose own routes a pull takes what it brings through (`pull.ts`). */
  app: FastifyInstance | null = null;
  private timer: NodeJS.Timeout | null = null;
  private linking: Promise<void> | null = null;

  constructor(log: FastifyBaseLogger) {
    this.log = log;
  }

  /** There's something to send (or the server started: resume what was running). */
  kick() {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = this.drain().finally(() => {
      this.running = null;
      if (this.again) {
        this.again = false;
        this.kick();
      }
    });
  }

  /** Wait for what's running, links being started included (tests, shutdown). */
  async idle() {
    await this.linking;
    await this.running;
  }

  /**
   * Links due (kept in step every `LINK_MINUTES`, none of their transfers running or
   * started since): pull and send now. Checked every minute once started (`startLinks`).
   */
  links() {
    this.linking = dueLinks()
      .then(async (due) => {
        for (const id of due) await startLink(id);
        if (due.length) this.kick();
      })
      .catch((err: unknown) => this.log.error({ err }, 'could not start links'));
  }

  startLinks() {
    this.links();
    this.timer ??= setInterval(() => this.links(), 60_000).unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async drain() {
    for (;;) {
      const [next] = (await db.query(sql`
        SELECT id, direction FROM transfers WHERE status = 'running' ORDER BY created_at LIMIT 1`)) as {
        id: string;
        direction: 'send' | 'pull';
      }[];
      if (!next) return;
      try {
        if (next.direction === 'pull') {
          if (!this.app) throw new Error('Pulling needs the app');
          await runPull(this.app, next.id, this.log);
        } else await runTransfer(next.id, this.log);
        await db.query(sql`
          UPDATE transfers SET status = 'done', finished_at = now() WHERE id = ${next.id} AND status = 'running'`);
        await linkDone(next.id);
      } catch (err) {
        if (!(err instanceof RemoteError)) this.log.error({ err, transfer: next.id }, 'transfer failed');
        const message = err instanceof Error ? err.message : String(err);
        await db.query(sql`
          UPDATE transfers SET status = 'failed', error = ${message}, finished_at = now()
          WHERE id = ${next.id} AND status = 'running'`);
      }
    }
  }
}

/** Linked connections due a pull and a sending. */
async function dueLinks(): Promise<string[]> {
  const rows = (await db.query(sql`
    SELECT r.id FROM remote_instances r
    WHERE r.link AND NOT EXISTS (
      SELECT 1 FROM transfers t WHERE t.remote_id = r.id
        AND (t.status = 'running' OR (t.via_link AND t.created_at > now() - ${`${LINK_MINUTES} minutes`}::interval))
    )`)) as { id: string }[];
  return rows.map((r) => r.id);
}

/**
 * A link's round (roadmap 8.24 phase 4): a pull first (what changed there), then a
 * sending of what changed here since the last one (`pushed_seq`), versions the pull just
 * brought left out by their fingerprints. Answers the transfers made.
 */
export async function startLink(remoteId: string): Promise<string[]> {
  const [r] = (await db.query(sql`
    SELECT owner_id, can, sync, pushed_seq, origin_label, url FROM remote_instances WHERE id = ${remoteId}`)) as {
    owner_id: string;
    can: string[];
    sync: string[];
    pushed_seq: string;
    origin_label: string | null;
    url: string;
  }[];
  if (!r) return [];
  const label = r.origin_label ?? 'another instance';
  const made: string[] = [];
  await db.tx(async (tx) => {
    if (r.can.includes('pull')) {
      const [t] = (await tx.query(sql`
        INSERT INTO transfers (owner_id, remote_id, everything, origin_label, direction, via_link)
        VALUES (${r.owner_id}, ${remoteId}, false, ${label}, 'pull', true) RETURNING id`)) as { id: string }[];
      made.push(t!.id);
    }
    if (r.can.includes('transfer')) {
      const [{ upto }] = (await tx.query(sql`SELECT last_value AS upto FROM version_changes`)) as [{ upto: string }];
      const [t] = (await tx.query(sql`
        INSERT INTO transfers (owner_id, remote_id, everything, origin_label, direction, via_link, upto_seq)
        VALUES (${r.owner_id}, ${remoteId}, false, ${label}, 'send', true, ${upto}) RETURNING id`)) as { id: string }[];
      const trash = r.sync.includes('trash');
      await tx.query(sql`
        INSERT INTO transfer_items (transfer_id, version_id, position)
        SELECT ${t!.id}, v.id, row_number() OVER (ORDER BY p.created_at, p.id, v.position, v.id)
        FROM versions v JOIN photos p ON p.id = v.photo_id
        WHERE p.owner_id = ${r.owner_id} AND v.change_seq > ${r.pushed_seq} AND v.change_seq <= ${upto}
          ${trash ? sql`` : sql`AND v.trashed_at IS NULL`}`);
      made.push(t!.id);
    }
  });
  return made;
}

/** A link's transfer done: its sending's place in the feed, and when the link was last in step. */
async function linkDone(transferId: string) {
  const [t] = (await db.query(sql`
    SELECT remote_id, via_link, upto_seq, direction FROM transfers WHERE id = ${transferId} AND status = 'done'`)) as {
    remote_id: string;
    via_link: boolean;
    upto_seq: string | null;
    direction: string;
  }[];
  if (!t?.via_link) return;
  if (t.direction === 'send' && t.upto_seq !== null)
    await db.query(sql`
      UPDATE remote_instances SET pushed_seq = greatest(pushed_seq, ${t.upto_seq}) WHERE id = ${t.remote_id}`);
  await db.query(sql`
    UPDATE remote_instances r SET linked_at = now() WHERE r.id = ${t.remote_id}
      AND NOT EXISTS (SELECT 1 FROM transfers x WHERE x.remote_id = r.id AND x.status = 'running')`);
}

async function runTransfer(id: string, log: FastifyBaseLogger) {
  const [t] = (await db.query(sql`
    SELECT t.owner_id, t.everything, t.extras_sent, t.settings_sent, t.origin_label,
      r.id AS remote_id, r.url, r.token, r.remote_id AS remote_instance, r.sync
    FROM transfers t JOIN remote_instances r ON r.id = t.remote_id WHERE t.id = ${id}`)) as {
    owner_id: string;
    everything: boolean;
    extras_sent: number;
    settings_sent: boolean;
    origin_label: string;
    remote_id: string;
    url: string;
    token: string;
    remote_instance: string;
    sync: string[];
  }[];
  if (!t) return;
  const remote: Remote = { url: t.url, token: t.token };
  const there = await hello(remote);
  if (there.instance !== t.remote_instance)
    throw new RemoteError(`${t.url} is another instance now: connect it again`, true);
  const origin = { instance: await instanceId(), label: t.origin_label };
  const sentLuts = new Set<string>();

  if (there.protocol >= SETTINGS_PROTOCOL) {
    // What changed of the user's settings since the last transfer there (roadmap 8.24), once per transfer.
    if (!t.settings_sent) {
      const n = await syncSettings({
        remote,
        remoteId: t.remote_id,
        ownerId: t.owner_id,
        origin,
        sync: t.sync,
        sendLut: (lutId) => sendLut(remote, t.owner_id, lutId, sentLuts),
      });
      await db.query(sql`UPDATE transfers SET extras_sent = ${n}, settings_sent = true WHERE id = ${id}`);
    }
  } else if (t.everything && t.extras_sent === 0) {
    // An older instance: everything's presets, styles and LUTs, as they are.
    const n = (await sendAllLuts(remote, t.owner_id, sentLuts)) + (await sendPresets(remote, t.owner_id, origin));
    await db.query(sql`UPDATE transfers SET extras_sent = ${n} WHERE id = ${id}`);
  }

  const trash = there.protocol >= PULL_PROTOCOL && t.sync.includes('trash');
  for (;;) {
    const [state] = (await db.query(sql`SELECT status FROM transfers WHERE id = ${id}`)) as { status: string }[];
    if (state?.status !== 'running') return;
    const [item] = (await db.query(sql`
      SELECT version_id FROM transfer_items WHERE transfer_id = ${id} AND status = 'waiting'
      ORDER BY position LIMIT 1`)) as { version_id: string }[];
    if (!item) return;
    let status: string;
    let error: string | null = null;
    try {
      status = await sendVersion(remote, t.remote_id, there, t.owner_id, item.version_id, {
        origin,
        importId: id,
        sentLuts,
        trash,
      });
    } catch (err) {
      if (err instanceof RemoteError && err.fatal) throw err;
      if (!(err instanceof RemoteError)) log.warn({ err, version: item.version_id }, 'could not send a version');
      status = 'failed';
      error = err instanceof Error ? err.message : String(err);
    }
    await db.query(sql`
      UPDATE transfer_items SET status = ${status}, error = ${error}
      WHERE transfer_id = ${id} AND version_id = ${item.version_id}`);
  }
}

interface SendContext {
  origin: { instance: string; label: string };
  /** This transfer's id: the other side shows what it brought as one import. */
  importId: string;
  /** LUTs sent already in this transfer. */
  sentLuts: Set<string>;
  /** Trash follows (the connection's `sync`, and the other side takes it). */
  trash: boolean;
}

/** What `sent_versions` remembers of a version whose copy was moved to the trash there. */
const TRASHED = 'trashed';

async function sendVersion(
  remote: Remote,
  remoteId: string,
  there: Hello,
  ownerId: string,
  versionId: string,
  { origin, importId, sentLuts, trash }: SendContext,
): Promise<string> {
  const v = await feedVersion(ownerId, versionId, origin, { trashed: trash });
  // Moved to the trash since: not sent.
  if (!v) return 'unchanged';
  const [prev] = (await db.query(sql`
    SELECT fingerprint FROM sent_versions WHERE remote_id = ${remoteId} AND version_id = ${versionId}`)) as {
    fingerprint: string;
  }[];
  if (v.trashed) {
    // Only a copy there (or what it's a copy of) goes to the trash: nothing new is sent.
    if (prev?.fingerprint === TRASHED || (!prev && v.meta.home?.instance !== there.instance)) return 'unchanged';
    await postTrash(remote, origin.instance, [{ id: versionId, home: v.meta.home ?? null, trashed: true }]);
    await db.query(sql`
      INSERT INTO sent_versions (remote_id, version_id, fingerprint) VALUES (${remoteId}, ${versionId}, ${TRASHED})
      ON CONFLICT (remote_id, version_id) DO UPDATE SET fingerprint = excluded.fingerprint`);
    return 'updated';
  }
  // Back from the trash here: back from it there.
  const restored = prev?.fingerprint === TRASHED;
  if (restored)
    await postTrash(remote, origin.instance, [{ id: versionId, home: v.meta.home ?? null, trashed: false }]);
  if (v.newestRecipe > there.editParamsVersion)
    throw new RemoteError('Edited with a newer version of RAWtisserie than the other instance: update it first');

  const meta: SentVersion = { ...v.meta, importId };
  const fingerprint = fingerprintOf(meta);
  if (prev?.fingerprint === fingerprint) return 'unchanged';

  // The LUTs its recipes use, first: it renders with them as soon as it arrives.
  const luts = new Set(meta.history.entries.flatMap((e) => lutIds(e.recipe as EditParams)));
  for (const lutId of luts) await sendLut(remote, ownerId, lutId, sentLuts);

  let res = await postVersion(remote, meta, null);
  if (
    res.status === 409 &&
    (
      (await res
        .clone()
        .json()
        .catch(() => null)) as { needOriginal?: boolean }
    )?.needOriginal
  ) {
    const file = await storage.get(originalKey(v.storageKey));
    if (!file) throw new RemoteError('Its original file is missing here');
    res = await postVersion(remote, meta, file);
  }
  if (!res.ok) throw new RemoteError(await remoteError(res));
  const { status } = (await res.json()) as { status: 'created' | 'updated' };
  await agreed(remoteId, versionId, meta, v.revision, fingerprint, there.instance);
  return status;
}

/**
 * What both sides now agree on about a version (`merge.ts`): the other side's next
 * sending, or this side's, merges against it. Also called by a pull for what it took.
 */
export async function agreed(
  remoteId: string,
  versionId: string,
  meta: SentVersion,
  revision: number,
  fingerprint: string,
  thereInstance: string,
) {
  const patch = agreedPatch(meta);
  await db.query(sql`
    INSERT INTO sent_versions (remote_id, version_id, fingerprint, patch, revision)
    VALUES (${remoteId}, ${versionId}, ${fingerprint}, ${patch}::jsonb, ${revision})
    ON CONFLICT (remote_id, version_id) DO UPDATE
    SET fingerprint = excluded.fingerprint, patch = excluded.patch, revision = excluded.revision`);
  // A copy sent back home: what it was last sent is now this.
  if (meta.home?.instance === thereInstance)
    await db.query(sql`
      UPDATE versions SET origin_patch = ${patch}::jsonb, origin_revision = ${revision}
      WHERE id = ${versionId} AND revision = ${revision}`);
}

async function postTrash(remote: Remote, instance: string, versions: SentTrash['versions']) {
  const res = await remoteFetch(remote, '/api/transfer/trash', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ instance, versions } satisfies SentTrash),
  });
  if (!res.ok) throw new RemoteError(await remoteError(res));
}

/** `POST /api/transfer/versions`' body: `meta`, then the original (streamed) if given. */
export function versionBody(meta: SentVersion, file: AsyncIterable<Buffer> | null) {
  const boundary = `rawtisserie-${randomUUID()}`;
  async function* body() {
    yield Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="meta"\r\n` +
        `Content-Type: application/json\r\n\r\n${JSON.stringify(meta)}\r\n`,
    );
    if (file) {
      yield Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="original"\r\n` +
          `Content-Type: application/octet-stream\r\n\r\n`,
      );
      yield* file;
      yield Buffer.from('\r\n');
    }
    yield Buffer.from(`--${boundary}--\r\n`);
  }
  return { type: `multipart/form-data; boundary=${boundary}`, body: Readable.from(body()) };
}

/** `POST /api/transfer/versions` as multipart: `meta`, then the original (streamed) if given. */
function postVersion(remote: Remote, meta: SentVersion, file: Readable | null) {
  const { type, body } = versionBody(meta, file);
  return remoteFetch(remote, '/api/transfer/versions', {
    method: 'POST',
    headers: { 'content-type': type },
    body: Readable.toWeb(body) as ReadableStream,
    // Node's fetch needs this for a streamed body.
    duplex: 'half',
    timeoutMs: file ? ORIGINAL_TIMEOUT_MS : undefined,
  });
}

/** A LUT the user has (built-in ones are there already), under the user's name for it. */
async function sendLut(remote: Remote, ownerId: string, lutId: string, sent: Set<string>) {
  if (sent.has(lutId) || isBuiltinLut(lutId)) return;
  sent.add(lutId);
  const [row] = (await db.query(sql`
    SELECT name FROM user_luts WHERE owner_id = ${ownerId} AND lut_id = ${lutId}`)) as { name: string }[];
  const packed = await readLut(lutId);
  // Not this user's, or its file is gone: the copy renders without it, as it does here.
  if (!row || !packed) return;
  const res = await remoteFetch(remote, `/api/transfer/luts?${new URLSearchParams({ name: row.name })}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: new Uint8Array(packed),
  });
  if (!res.ok) throw new RemoteError(`The LUT “${row.name}”: ${await remoteError(res)}`);
}

async function sendAllLuts(remote: Remote, ownerId: string, sent: Set<string>): Promise<number> {
  const rows = (await db.query(sql`
    SELECT lut_id FROM user_luts WHERE owner_id = ${ownerId} AND hidden_at IS NULL`)) as { lut_id: string }[];
  let n = 0;
  for (const { lut_id } of rows) {
    if (sent.has(lut_id) || isBuiltinLut(lut_id)) continue;
    await sendLut(remote, ownerId, lut_id, sent);
    n++;
  }
  return n;
}

async function sendPresets(remote: Remote, ownerId: string, origin: SendContext['origin']): Promise<number> {
  const rows = (await db.query(sql`
    SELECT id, kind, module_kind, name, payload FROM presets WHERE owner_id = ${ownerId} ORDER BY created_at`)) as {
    id: string;
    kind: 'module' | 'style';
    module_kind: string | null;
    name: string;
    payload: Record<string, unknown>;
  }[];
  for (const p of rows) {
    const body: SentPreset = {
      origin: { ...origin, id: p.id },
      kind: p.kind,
      moduleKind: p.module_kind,
      name: p.name,
      payload: p.payload,
    };
    const res = await remoteFetch(remote, '/api/transfer/presets', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new RemoteError(`The preset “${p.name}”: ${await remoteError(res)}`);
  }
  return rows.length;
}
