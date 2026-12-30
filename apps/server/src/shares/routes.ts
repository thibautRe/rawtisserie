/**
 * Sharing between accounts (roadmap 8.18), phase 1: a share is a search of its owner's
 * library and an audience (accounts of this instance, or links). Its owner manages it
 * under `/api/shares`; its audience reads the library through it under
 * `/api/shared/:key`, where `key` is the share's id (accounts, signed in) or a link's
 * token (anyone with it). Those routes only read, and only within the share's scope
 * (`Scope`, `photos/library.ts`): nothing outside it is counted, listed or served.
 */
import { sendFast } from '../photos/fast.ts';
import type {
  Facets,
  NewShare,
  NewShareLink,
  Share,
  ShareLinkCreated,
  ShareLinkPatch,
  ShareMember,
  SharePatch,
  SharedLibrary,
  SharedWithMe,
  VersionPage,
  VersionShare,
  VersionPosition,
  ZoomInfo,
  VersionFocus,
} from '@rawtisserie/api';
import { LUT_ID, MAP_KINDS, isBuiltinLut } from '@rawtisserie/pipeline';
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { currentUser, requireUser } from '../auth/routes.ts';
import { findUserByEmail } from '../auth/sessions.ts';
import { db, historyEntries, photos, sql } from '../db.ts';
import { HttpError, badRequest, conflict, notFound } from '../errors.ts';
import { KeptQuery, sendKept } from '../photos/keptDenoise.ts';
import { MAX_COUNT, RATE_LIMITS, checkCount } from '../limits.ts';
import { streamLut } from '../luts/files.ts';
import { notForAgents } from '../mcp/exposure.ts';
import { type SharedAs, VERSIONS_FROM, sharedVersionDetailDto, sharedVersionDto } from '../photos/dto.ts';
import { sendMap, withMaps } from '../photos/maps.ts';
import { photoFocus, storeFocus } from '../photos/focus.ts';
import {
  clientGone,
  collectionsIn,
  facetsOf,
  findInScope,
  listPage,
  positionOf,
  sendOriginal,
  sendRender,
  zoomFailed,
} from '../photos/library.ts';
import {
  type Fits,
  PhotoFilters,
  PhotoListQuery,
  type Scope,
  Target,
  listClause,
  normalizeFilterQuery,
  parseLibraryQuery,
  parseShareQuery,
  whereClause,
} from '../photos/query.ts';
import { RENDER_SIZES, type RenderSize } from '../photos/storage.ts';
import { renderSource } from '../render/source.ts';
import type { ZoomRenderer } from '../render/zoom.ts';
import { ZOOM_TILE } from '../render/zoomTypes.ts';
import type Shares from '../__generated__/shares.ts';
import type Versions from '../__generated__/versions.ts';

/** Where the routes of a share's audience are. */
export const SHARED_BASE = '/api/shared';

const hashToken = (token: string) => createHash('sha256').update(token).digest('base64url');
/** A link's token: 32 random bytes, as base64url. */
const LinkToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const Key = z.object({ key: z.union([z.uuid(), LinkToken]) });
const Id = z.object({ id: z.uuid() });
const Name = z.string().trim().min(1).max(200);
/** The most versions a hand-picked share names (`ShareFilters`). */
const MAX_SHARE_IDS = 5000;

const NewShareBody = z.object({
  name: Name,
  target: Target,
  allowOriginals: z.boolean().default(false),
  showMetadata: z.boolean().default(false),
});
type _SentNewShare = Fits<NewShare, z.input<typeof NewShareBody>>;
const SharePatchBody = z
  .object({ name: Name, allowOriginals: z.boolean(), showMetadata: z.boolean(), query: z.string().max(200_000) })
  .partial()
  .strict();
type _SentSharePatch = Fits<SharePatch, z.input<typeof SharePatchBody>>;
const NewLinkBody = z.object({
  label: z.string().trim().max(200).nullable().optional(),
  expiresAt: z.coerce.date().nullable().optional(),
});
type _SentNewLink = Fits<NewShareLink, z.input<typeof NewLinkBody>>;
const LinkPatchBody = z.object({ label: z.string().trim().max(200).nullable() }).strict();
type _SentLinkPatch = Fits<ShareLinkPatch, z.input<typeof LinkPatchBody>>;

/** A share as its audience reads through it. */
interface Access {
  share: Shares;
  ownerName: string;
  /** The member it's opened as; null for its owner. */
  memberId: string | null;
  scope: Scope;
  /** Where its files are served, and whether its metadata shows (`sharedVersionDto`). */
  as: SharedAs;
  own: boolean;
}

/**
 * The share `key` opens for this request: by id, for an account it's shared with (or its
 * owner); by a link's token, for anyone, until it expires. Unknown, expired and not
 * shared with this account all look the same (404).
 */
async function accessOf(request: FastifyRequest, key: string): Promise<Access> {
  let row: (Shares & { owner_name: string; member_id: string | null }) | undefined;
  if (z.uuid().safeParse(key).success) {
    if (!request.user) throw new HttpError(401, 'Authentication required');
    const userId = request.user.id;
    [row] = (await db.query(sql`
      SELECT s.*, u.display_name AS owner_name, m.id AS member_id
      FROM shares s JOIN users u ON u.id = s.owner_id
      LEFT JOIN share_members m ON m.share_id = s.id AND m.user_id = ${userId}
      WHERE s.id = ${key} AND (s.owner_id = ${userId} OR m.id IS NOT NULL)`)) as (typeof row)[];
  } else {
    [row] = (await db.query(sql`
      SELECT s.*, u.display_name AS owner_name, m.id AS member_id
      FROM share_members m JOIN shares s ON s.id = m.share_id JOIN users u ON u.id = s.owner_id
      WHERE m.token_hash = ${hashToken(key)} AND (m.expires_at IS NULL OR m.expires_at > now())`)) as (typeof row)[];
  }
  if (!row) throw notFound('This share doesn’t exist, or isn’t yours to open');
  const { owner_name, member_id, ...share } = row;
  const own = !!request.user && share.owner_id === request.user.id && !member_id;
  return {
    share,
    ownerName: owner_name,
    memberId: member_id,
    scope: scopeOf(share),
    as: { base: `${SHARED_BASE}/${key}`, metadata: share.show_metadata },
    own,
  };
}

const iso = (d: Date | null) => d?.toISOString() ?? null;

interface MemberRow {
  id: string;
  user_id: string | null;
  display_name: string | null;
  email: string | null;
  label: string | null;
  expires_at: Date | null;
  accepted_at: Date | null;
  last_seen_at: Date | null;
  created_at: Date;
}
const MEMBER_COLUMNS = sql`m.id, m.user_id, u.display_name, u.email, m.label, m.expires_at, m.accepted_at,
  m.last_seen_at, m.created_at`;

const memberDto = (m: MemberRow): ShareMember => ({
  id: m.id,
  kind: m.user_id ? 'account' : 'link',
  displayName: m.display_name,
  email: m.email,
  label: m.label,
  expiresAt: iso(m.expires_at),
  acceptedAt: iso(m.accepted_at),
  lastSeenAt: iso(m.last_seen_at),
  createdAt: m.created_at.toISOString(),
});

/** How many versions a share shows now. */
async function countIn(scope: Scope): Promise<number> {
  const [{ count }] = (await db.query(sql`
    SELECT count(*)::int AS count FROM ${VERSIONS_FROM} WHERE ${await whereClause(scope, {})}`)) as [{ count: number }];
  return count;
}

const scopeOf = (share: Pick<Shares, 'owner_id' | 'query' | 'show_metadata'>): Scope => ({
  ownerId: share.owner_id,
  within: parseShareQuery(share.query),
  hideMetadata: !share.show_metadata,
});

/**
 * The query a share keeps for a selection: a filter as it is (Ctrl+A: the search
 * itself), or versions by id when picked by hand, or when some were unticked or kept
 * listed outside the filters (which a search can't say).
 */
async function shareQuery(ownerId: string, target: Target): Promise<string> {
  if ('filter' in target && !target.except.length && !target.keep?.length) {
    const query = normalizeFilterQuery(target.filter);
    // The share's own reading of it, which takes more ids than an address.
    parseShareQuery(query);
    return query;
  }
  let ids: string[];
  if ('ids' in target) {
    const rows = await db.query(sql`
      SELECT v.id FROM ${VERSIONS_FROM}
      WHERE p.owner_id = ${ownerId} AND v.trashed_at IS NULL AND v.id = ANY(${target.ids}::uuid[])`);
    ids = rows.map((r) => r.id as string);
  } else {
    const rows = await db.query(sql`
      SELECT v.id FROM ${VERSIONS_FROM}
      WHERE ${await listClause(ownerId, parseLibraryQuery(target.filter), target.keep)} AND v.id <> ALL(${target.except}::uuid[])
      LIMIT ${MAX_SHARE_IDS + 1}`);
    ids = rows.map((r) => r.id as string);
  }
  if (!ids.length) throw badRequest('Nothing to share');
  if (ids.length > MAX_SHARE_IDS)
    throw badRequest(
      `A share of photos picked one by one holds ${MAX_SHARE_IDS} at most: share a collection or a search instead`,
    );
  const query = new URLSearchParams();
  for (const id of ids) query.append('id', id);
  return query.toString();
}

export async function shareRoutes(app: FastifyInstance, { zoom }: { zoom: ZoomRenderer }) {
  // ── The owner's ──────────────────────────────────────────────────────────

  const ownShare = async (ownerId: string, id: string) => {
    const [share] = (await db.query(sql`SELECT * FROM shares WHERE id = ${id} AND owner_id = ${ownerId}`)) as Shares[];
    if (!share) throw notFound('Share not found');
    return share;
  };

  const shareDto = async (share: Shares): Promise<Share> => {
    const [members, photos] = await Promise.all([
      db.query(sql`
        SELECT ${MEMBER_COLUMNS} FROM share_members m LEFT JOIN users u ON u.id = m.user_id
        WHERE m.share_id = ${share.id} ORDER BY m.created_at`) as Promise<MemberRow[]>,
      countIn(scopeOf(share)),
    ]);
    return {
      id: share.id,
      name: share.name,
      query: share.query,
      role: 'view',
      allowOriginals: share.allow_originals,
      showMetadata: share.show_metadata,
      photos,
      members: members.map(memberDto),
      createdAt: share.created_at.toISOString(),
    };
  };

  const ownerConfig = { preHandler: requireUser, config: { mcp: notForAgents('sharing stays in the app') } };

  /** The user's shares, newest first. */
  app.get('/api/shares', ownerConfig, async (request): Promise<{ shares: Share[] }> => {
    const rows = (await db.query(sql`
      SELECT * FROM shares WHERE owner_id = ${currentUser(request).id} ORDER BY created_at DESC`)) as Shares[];
    return { shares: await Promise.all(rows.map(shareDto)) };
  });

  /**
   * The shares that show a version now (its info panel): each share's query matched
   * against it, as its audience would list it. Its owner's only, never through a share.
   */
  app.get('/api/versions/:id/shares', ownerConfig, async (request): Promise<{ shares: VersionShare[] }> => {
    const { id } = Id.parse(request.params);
    const shares = (await db.query(sql`
      SELECT * FROM shares WHERE owner_id = ${currentUser(request).id} ORDER BY created_at DESC`)) as Shares[];
    if (!shares.length) return { shares: [] };
    const showing = new Set(
      (
        await db.query(
          sql.join(
            await Promise.all(
              shares.map(
                async (share) => sql`
                  SELECT ${share.id}::uuid AS id WHERE EXISTS (
                    SELECT 1 FROM ${VERSIONS_FROM} WHERE ${await whereClause(scopeOf(share), {})} AND v.id = ${id})`,
              ),
            ),
            sql` UNION ALL `,
          ),
        )
      ).map((r) => r.id as string),
    );
    const found = shares.filter((s) => showing.has(s.id));
    if (!found.length) return { shares: [] };
    const audiences = (await db.query(sql`
      SELECT share_id, count(user_id)::int AS accounts, count(*) FILTER (WHERE user_id IS NULL)::int AS links
      FROM share_members WHERE share_id = ANY(${found.map((s) => s.id)}::uuid[]) GROUP BY share_id`)) as {
      share_id: string;
      accounts: number;
      links: number;
    }[];
    const audience = new Map(audiences.map((a) => [a.share_id, a]));
    return {
      shares: found.map((s) => ({
        id: s.id,
        name: s.name,
        accounts: audience.get(s.id)?.accounts ?? 0,
        links: audience.get(s.id)?.links ?? 0,
      })),
    };
  });

  /** Share a selection (a `Target`): its query is kept, so a share by filter stays live. */
  app.post('/api/shares', ownerConfig, async (request, reply): Promise<Share> => {
    const user = currentUser(request);
    const { name, target, allowOriginals, showMetadata } = NewShareBody.parse(request.body);
    const query = await shareQuery(user.id, target);
    const share = await db.tx(async (tx) => {
      const [{ count }] = (await tx.query(sql`
        SELECT count(*)::int AS count FROM shares WHERE owner_id = ${user.id}`)) as [{ count: number }];
      checkCount(count, MAX_COUNT.shares, 'shares');
      const [row] = (await tx.query(sql`
        INSERT INTO shares (owner_id, name, query, allow_originals, show_metadata)
        VALUES (${user.id}, ${name}, ${query}, ${allowOriginals}, ${showMetadata}) RETURNING *`)) as Shares[];
      return row!;
    });
    return reply.code(201).send(await shareDto(share));
  });

  app.patch('/api/shares/:id', ownerConfig, async (request): Promise<Share> => {
    const user = currentUser(request);
    const { id } = Id.parse(request.params);
    const patch = SharePatchBody.parse(request.body);
    const share = await ownShare(user.id, id);
    // New filters (the library's query string, its sort left out): read as a share reads them.
    let query = share.query;
    if (patch.query !== undefined) {
      query = normalizeFilterQuery(patch.query);
      parseShareQuery(query);
    }
    const [row] = (await db.query(sql`
      UPDATE shares SET name = ${patch.name ?? share.name}, query = ${query},
        allow_originals = ${patch.allowOriginals ?? share.allow_originals},
        show_metadata = ${patch.showMetadata ?? share.show_metadata}, updated_at = now()
      WHERE id = ${id} RETURNING *`)) as Shares[];
    return shareDto(row!);
  });

  /** Stop sharing: every member and link loses it at once. */
  app.delete('/api/shares/:id', ownerConfig, async (request) => {
    const user = currentUser(request);
    const { id } = Id.parse(request.params);
    await ownShare(user.id, id);
    await db.query(sql`DELETE FROM shares WHERE id = ${id}`);
    return { ok: true };
  });

  const checkMemberCount = async (shareId: string) => {
    const [{ count }] = (await db.query(sql`
      SELECT count(*)::int AS count FROM share_members WHERE share_id = ${shareId}`)) as [{ count: number }];
    checkCount(count, MAX_COUNT.shareMembers, 'people and links on a share');
  };

  /** Share it with an account of this instance, by its email. */
  app.post('/api/shares/:id/members', ownerConfig, async (request, reply): Promise<ShareMember> => {
    const user = currentUser(request);
    const { id } = Id.parse(request.params);
    const { email } = z.object({ email: z.email().max(320) }).parse(request.body);
    await ownShare(user.id, id);
    const member = await findUserByEmail(email);
    if (!member) throw notFound('No account on this instance has this email: send a link instead');
    if (member.id === user.id) throw badRequest('That’s you');
    await checkMemberCount(id);
    const [added] = (await db.query(sql`
      INSERT INTO share_members (share_id, user_id) VALUES (${id}, ${member.id})
      ON CONFLICT ON CONSTRAINT share_members_once DO NOTHING RETURNING id`)) as { id: string }[];
    if (!added) throw conflict('It’s shared with them already');
    const [row] = (await db.query(sql`
      SELECT ${MEMBER_COLUMNS} FROM share_members m LEFT JOIN users u ON u.id = m.user_id
      WHERE m.id = ${added.id}`)) as MemberRow[];
    return reply.code(201).send(memberDto(row!));
  });

  /** A link to it, for anyone who has it: its token is answered once, only its hash is kept. */
  app.post('/api/shares/:id/links', ownerConfig, async (request, reply): Promise<ShareLinkCreated> => {
    const user = currentUser(request);
    const { id } = Id.parse(request.params);
    const { label, expiresAt } = NewLinkBody.parse(request.body ?? {});
    if (expiresAt && expiresAt <= new Date()) throw badRequest('That date has passed');
    await ownShare(user.id, id);
    await checkMemberCount(id);
    const token = randomBytes(32).toString('base64url');
    const [row] = (await db.query(sql`
      INSERT INTO share_members (share_id, token_hash, label, expires_at)
      VALUES (${id}, ${hashToken(token)}, ${label || null}, ${expiresAt ?? null})
      RETURNING id, NULL::uuid AS user_id, NULL AS display_name, NULL AS email, label, expires_at,
        accepted_at, last_seen_at, created_at`)) as MemberRow[];
    return reply.code(201).send({ member: memberDto(row!), token });
  });

  /** A link's name, for its owner only. */
  app.patch('/api/shares/:id/members/:memberId', ownerConfig, async (request): Promise<ShareMember> => {
    const user = currentUser(request);
    const { id, memberId } = Id.extend({ memberId: z.uuid() }).parse(request.params);
    const { label } = LinkPatchBody.parse(request.body);
    await ownShare(user.id, id);
    const [row] = (await db.query(sql`
      UPDATE share_members m SET label = ${label || null}
      WHERE m.id = ${memberId} AND m.share_id = ${id} AND m.token_hash IS NOT NULL
      RETURNING m.id, NULL::uuid AS user_id, NULL AS display_name, NULL AS email, m.label, m.expires_at,
        m.accepted_at, m.last_seen_at, m.created_at`)) as MemberRow[];
    if (!row) throw notFound('No such link on this share');
    return memberDto(row);
  });

  /** Take an account off it, or revoke a link. */
  app.delete('/api/shares/:id/members/:memberId', ownerConfig, async (request) => {
    const user = currentUser(request);
    const { id, memberId } = Id.extend({ memberId: z.uuid() }).parse(request.params);
    await ownShare(user.id, id);
    const gone = await db.query(sql`
      DELETE FROM share_members WHERE id = ${memberId} AND share_id = ${id} RETURNING id`);
    if (!gone.length) throw notFound('Not on this share');
    return { ok: true };
  });

  // ── Its audience's ───────────────────────────────────────────────────────

  const memberConfig = {
    preHandler: requireUser,
    config: { mcp: notForAgents('sharing stays in the app (phase 1)') },
  };

  /** What other accounts shared with the signed-in user, newest first. */
  app.get('/api/shared', memberConfig, async (request): Promise<{ shares: SharedWithMe[] }> => {
    const rows = (await db.query(sql`
      SELECT s.*, u.display_name AS owner_name, m.accepted_at, m.last_seen_at, m.created_at AS shared_at
      FROM share_members m JOIN shares s ON s.id = m.share_id JOIN users u ON u.id = s.owner_id
      WHERE m.user_id = ${currentUser(request).id} ORDER BY m.created_at DESC`)) as (Shares & {
      owner_name: string;
      accepted_at: Date | null;
      last_seen_at: Date | null;
      shared_at: Date;
    })[];
    return {
      shares: await Promise.all(
        rows.map(async (r) => ({
          id: r.id,
          name: r.name,
          ownerName: r.owner_name,
          role: 'view' as const,
          photos: await countIn(scopeOf(r)),
          acceptedAt: iso(r.accepted_at),
          lastSeenAt: iso(r.last_seen_at),
          createdAt: r.shared_at.toISOString(),
        })),
      ),
    };
  });

  /** Leave a share made for you. */
  app.delete('/api/shared/:id', memberConfig, async (request) => {
    const { id } = Id.parse(request.params);
    const gone = await db.query(sql`
      DELETE FROM share_members WHERE share_id = ${id} AND user_id = ${currentUser(request).id} RETURNING id`);
    if (!gone.length) throw notFound('Not shared with you');
    return { ok: true };
  });

  /**
   * A share's library, for its audience: accounts by the share's id (signed in), anyone
   * by a link's token. Only reads, within the share. Not for agents yet: they work on
   * their own library (which agents get a share is for a later phase to decide).
   */
  const viewer = (why = 'a shared library, for the people it’s shared with (agents: later)') => ({
    config: { mcp: notForAgents(why) },
  });
  const files = { config: { ...viewer().config, rateLimit: false as const } };

  /** The share, as its audience opens it; marks it seen (and accepted, the first time). */
  app.get(`${SHARED_BASE}/:key`, viewer(), async (request): Promise<SharedLibrary> => {
    const { key } = Key.parse(request.params);
    const access = await accessOf(request, key);
    if (access.memberId)
      await db.query(sql`
        UPDATE share_members SET last_seen_at = now(),
          accepted_at = CASE WHEN user_id IS NOT NULL THEN coalesce(accepted_at, now()) END
        WHERE id = ${access.memberId}`);
    return {
      id: access.share.id,
      name: access.share.name,
      ownerName: access.ownerName,
      role: 'view',
      allowOriginals: access.share.allow_originals,
      showMetadata: access.share.show_metadata,
      own: access.own,
    };
  });

  app.get(`${SHARED_BASE}/:key/versions`, viewer(), async (request): Promise<VersionPage> => {
    const { key } = Key.parse(request.params);
    const access = await accessOf(request, key);
    const q = PhotoListQuery.parse(request.query);
    return listPage(access.scope, q, (row) => sharedVersionDto(row, access.as));
  });

  app.get(`${SHARED_BASE}/:key/versions/position`, viewer(), async (request): Promise<VersionPosition> => {
    const { key } = Key.parse(request.params);
    const access = await accessOf(request, key);
    const q = PhotoListQuery.parse(request.query);
    const { version } = z.object({ version: z.uuid() }).parse(request.query);
    return positionOf(access.scope, q, version);
  });

  app.get(`${SHARED_BASE}/:key/versions/facets`, viewer(), async (request): Promise<Facets> => {
    const { key } = Key.parse(request.params);
    const access = await accessOf(request, key);
    return facetsOf(access.scope, PhotoFilters.parse(request.query), { imports: false });
  });

  app.get(`${SHARED_BASE}/:key/collections`, viewer(), async (request) => {
    const { key } = Key.parse(request.params);
    return collectionsIn((await accessOf(request, key)).scope);
  });

  app.get(`${SHARED_BASE}/:key/versions/:id`, viewer(), async (request) => {
    const { key, id } = Key.extend(Id.shape).parse(request.params);
    const access = await accessOf(request, key);
    const row = await findInScope(access.scope, id);
    const inScope = await whereClause(access.scope, {});
    const [photo, history, siblings] = await Promise.all([
      photos(db).findOne({ id: row.photo_id }),
      // All of it, as stored: a share can show how a photo was developed.
      historyEntries(db).find({ version_id: id }).orderByAsc('seq').all(),
      // Its photo's other versions in the share.
      db.query(sql`
        SELECT v.* FROM ${VERSIONS_FROM} WHERE v.photo_id = ${row.photo_id} AND ${inScope}
        ORDER BY v.position, v.id`) as Promise<Versions[]>,
    ]);
    return sharedVersionDetailDto(row, photo!, history, siblings, access.as);
  });

  app.get(`${SHARED_BASE}/:key/versions/:id/render/:size`, files, async (request, reply) => {
    const { key, id, size } = Key.extend(Id.shape)
      .extend({ size: z.enum(Object.keys(RENDER_SIZES) as [RenderSize]) })
      .parse(request.params);
    const version = await findInScope((await accessOf(request, key)).scope, id);
    return sendRender(reply, version, size, (request.query as Record<string, string>).v);
  });

  const zoomSource = async (request: FastifyRequest, key: string, id: string) => {
    await findInScope((await accessOf(request, key)).scope, id);
    const source = await renderSource(id);
    if (!source) throw notFound('Photo not found');
    return withMaps(zoom, source).catch(() => source);
  };

  /** The loupe's zoom levels (as `/api/versions/:id/zoom`). */
  app.get(`${SHARED_BASE}/:key/versions/:id/zoom`, viewer(), async (request, reply) => {
    const { key, id } = Key.extend(Id.shape).parse(request.params);
    const source = await zoomSource(request, key, id);
    const { levels, focus, measured } = await zoom.levels(source, clientGone(reply)).catch((err) => {
      throw zoomFailed(err);
    });
    if (measured) await storeFocus(source.photoId, source.storageKey, measured);
    return { key: String(source.revision), tileSize: ZOOM_TILE, levels, focus } satisfies ZoomInfo;
  });

  for (const kind of MAP_KINDS) {
    /** The photo's map of `kind` (as `/api/versions/:id/<kind>`). */
    app.get(`${SHARED_BASE}/:key/versions/:id/${kind}`, viewer(), async (request, reply) => {
      const { key, id } = Key.extend(Id.shape).parse(request.params);
      return sendMap(reply, zoom, kind, await zoomSource(request, key, id));
    });
  }

  /** Where the photo is in focus (as `/api/versions/:id/focus`). */
  app.get(`${SHARED_BASE}/:key/versions/:id/focus`, viewer(), async (request, reply) => {
    const { key, id } = Key.extend(Id.shape).parse(request.params);
    const source = await zoomSource(request, key, id);
    const map = await photoFocus(zoom, source, clientGone(reply)).catch((err) => {
      throw zoomFailed(err);
    });
    return { map } satisfies VersionFocus;
  });

  app.get(
    `${SHARED_BASE}/:key/versions/:id/zoom/:level/:col/:row`,
    { config: { ...viewer().config, rateLimit: RATE_LIMITS.zoomTiles } },
    async (request, reply: FastifyReply) => {
      const { key, id, level, col, row } = Key.extend(Id.shape)
        .extend({
          level: z.coerce.number().int().min(0).max(8),
          col: z.coerce.number().int().min(0).max(1000),
          row: z.coerce.number().int().min(0).max(1000),
        })
        .parse(request.params);
      const source = await zoomSource(request, key, id);
      const jpeg = await zoom.tile(source, level, col, row, clientGone(reply)).catch((err) => {
        throw zoomFailed(err);
      });
      const versioned = (request.query as Record<string, string>).k === String(source.revision);
      return reply
        .header('content-type', 'image/jpeg')
        .header('cache-control', versioned ? 'private, max-age=31536000, immutable' : 'private, no-cache')
        .send(Buffer.from(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength));
    },
  );

  const originalsAllowed = (access: Access) => {
    if (!access.share.allow_originals) throw new HttpError(403, 'This share doesn’t give its originals');
  };

  /** The original of a photo in the share, when the share gives originals. */
  app.get(`${SHARED_BASE}/:key/photos/:id/original`, files, async (request, reply) => {
    const { key, id } = Key.extend(Id.shape).parse(request.params);
    const access = await accessOf(request, key);
    originalsAllowed(access);
    const [inScope] = await db.query(sql`
      SELECT 1 FROM ${VERSIONS_FROM} WHERE p.id = ${id} AND ${await whereClause(access.scope, {})} LIMIT 1`);
    return sendOriginal(reply, inScope ? await photos(db).findOne({ id }) : null);
  });

  /**
   * The kept raw denoise (roadmap 3.12) of a photo in the share, when the share gives
   * originals (it's read with them): the audience's developer needn't denoise again.
   */
  app.get(`${SHARED_BASE}/:key/photos/:id/denoised`, files, async (request, reply) => {
    const { key, id } = Key.extend(Id.shape).parse(request.params);
    const { key: denoiseKey } = KeptQuery.parse(request.query);
    const access = await accessOf(request, key);
    originalsAllowed(access);
    const [inScope] = await db.query(sql`
      SELECT 1 FROM ${VERSIONS_FROM} WHERE p.id = ${id} AND ${await whereClause(access.scope, {})} LIMIT 1`);
    if (!inScope) throw notFound('Photo not found');
    return sendKept(reply, id, denoiseKey);
  });

  /** The fast copy (roadmap 10.4) of a photo in the share, when the share gives originals. */
  // Rate-limited, unlike the files: one not made yet takes the zoom worker a second.
  app.get(`${SHARED_BASE}/:key/photos/:id/fast`, viewer(), async (request, reply) => {
    const { key, id } = Key.extend(Id.shape).parse(request.params);
    const access = await accessOf(request, key);
    originalsAllowed(access);
    const [inScope] = await db.query(sql`
      SELECT 1 FROM ${VERSIONS_FROM} WHERE p.id = ${id} AND ${await whereClause(access.scope, {})} LIMIT 1`);
    return sendFast(reply, inScope ? await photos(db).findOne({ id }) : null, zoom);
  });

  /**
   * A string a recipe in the share refers to (a LUT's id, a photo's hash): JSON text
   * holds it quoted wherever it is, in any recipe version. The histories are shared
   * whole, so any of their entries counts (`current`: the current recipes only, which
   * are asked first, being far fewer to read).
   */
  const referencedIn = async (scope: Scope, value: string, current: boolean) => sql`EXISTS (
    SELECT 1 FROM ${VERSIONS_FROM}
      JOIN history_entries h ON h.version_id = v.id ${current ? sql`AND h.seq = v.history_end` : sql``}
    WHERE ${await whereClause(scope, {})} AND strpos(h.recipe::text, ${JSON.stringify(value)}) > 0)`;
  /** Whether `found` finds it among the current recipes, else among the whole histories. */
  const inCurrentThenAll = async <T>(found: (current: boolean) => Promise<T | undefined>) =>
    (await found(true)) ?? (await found(false));

  /**
   * By its hash: a photo in the share, or one that a multiple exposure in the share
   * blends in (`PhotoRef`), which may not be in it itself.
   */
  const byHash = async (request: FastifyRequest) => {
    const { key, sha256 } = Key.extend({ sha256: z.string().regex(/^[0-9a-f]{64}$/) }).parse(request.params);
    const access = await accessOf(request, key);
    originalsAllowed(access);
    const found = await inCurrentThenAll(
      async (current) =>
        (
          (await db.query(sql`
            SELECT p.id FROM photos p WHERE p.owner_id = ${access.share.owner_id} AND p.sha256 = ${sha256}
              AND (EXISTS (SELECT 1 FROM ${VERSIONS_FROM} WHERE p.sha256 = ${sha256} AND ${await whereClause(access.scope, {})})
                OR ${await referencedIn(access.scope, sha256, current)})
            LIMIT 1`)) as { id: string }[]
        )[0],
    );
    return found ? await photos(db).findOne({ id: found.id }) : null;
  };
  app.get(`${SHARED_BASE}/:key/originals/:sha256`, files, async (request, reply) =>
    sendOriginal(reply, await byHash(request)),
  );
  /** Its fast copy (roadmap 10.4), blended in while the developer is in Fast mode. */
  app.get(`${SHARED_BASE}/:key/originals/:sha256/fast`, viewer(), async (request, reply) =>
    sendFast(reply, await byHash(request), zoom),
  );

  /** A LUT's table that a recipe in the share uses (built-in ones are public anyway). */
  app.get(
    `${SHARED_BASE}/:key/luts/:lutId/data`,
    viewer('LUT tables, for the browser’s renderers'),
    async (request, reply) => {
      const { key, lutId } = Key.extend({ lutId: z.string().regex(LUT_ID) }).parse(request.params);
      const access = await accessOf(request, key);
      if (!isBuiltinLut(lutId)) {
        const owned = await inCurrentThenAll(
          async (current) =>
            (
              await db.query(sql`
                SELECT 1 FROM user_luts WHERE owner_id = ${access.share.owner_id} AND lut_id = ${lutId}
                  AND ${await referencedIn(access.scope, lutId, current)} LIMIT 1`)
            )[0],
        );
        if (!owned) throw notFound('LUT not found');
      }
      const file = await streamLut(lutId);
      if (!file) throw notFound('LUT not found');
      return reply
        .header('content-type', 'application/octet-stream')
        .header('cache-control', 'private, max-age=31536000, immutable')
        .send(file);
    },
  );
}
