/**
 * Access tokens: a user makes one here and pastes it into another instance, which can
 * then add to their library through `/api/transfer/…` (scope `transfer`, and nothing
 * else), or read all of it to take it (`pull`, `/api/transfer/pull/…`), or into an agent, which reaches the library through `/mcp` with the agent's
 * scopes it was given (`mcp/`). Shown once, stored hashed, revocable.
 */
import {
  AGENT_SCOPES,
  type AccessToken,
  type AccessTokenPatch,
  INSTANCE_SCOPES,
  TOKEN_SCOPES,
  type TokenScope,
} from '@rawtisserie/api';

const isInstanceScope = (s: TokenScope) => (INSTANCE_SCOPES as readonly TokenScope[]).includes(s);
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { currentUser, requireUser } from '../auth/routes.ts';
import { type SessionUser, toSessionUser } from '../auth/sessions.ts';
import { db, sql } from '../db.ts';
import type Users from '../__generated__/users.ts';
import { badRequest, notFound } from '../errors.ts';
import type { Fits } from '../photos/query.ts';
import { MAX_COUNT, checkCount } from '../limits.ts';
import { notForAgents } from '../mcp/exposure.ts';

/** What tokens start with, so they're recognisable (in a password manager, a leak scan). */
const PREFIX = 'rtt_';
const hash = (token: string) => createHash('sha256').update(token).digest('base64url');

/** What an `Authorization: Bearer …` token gives: its user and scopes, or null. */
export async function tokenAccess(
  request: FastifyRequest,
): Promise<{ tokenId: string; tokenName: string; user: SessionUser; scopes: TokenScope[] } | null> {
  const token = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1];
  if (!token?.startsWith(PREFIX)) return null;
  const [row] = (await db.query(sql`
    UPDATE access_tokens t SET last_used_at = now()
    FROM users u
    WHERE t.token_hash = ${hash(token)} AND u.id = t.owner_id
      -- An application's (OAuth): an hour, then renewed with its refresh token.
      AND (t.expires_at IS NULL OR t.expires_at > now())
    RETURNING u.*, t.id AS token_id, t.name AS token_name, t.scopes`)) as (Users & {
    token_id: string;
    token_name: string;
    scopes: TokenScope[];
  })[];
  return row
    ? { tokenId: row.token_id, tokenName: row.token_name, user: toSessionUser(row), scopes: row.scopes }
    : null;
}

/** The user an `Authorization: Bearer …` token is for, if it has `scope`; else null. */
export async function tokenUser(request: FastifyRequest, scope: TokenScope): Promise<SessionUser | null> {
  const access = await tokenAccess(request);
  return access?.scopes.includes(scope) ? access.user : null;
}

/**
 * A token is for an instance (`transfer`, `pull`, or both) or for an agent: `read`, and any other
 * of `AGENT_SCOPES`.
 */
export const Scopes = z
  .array(z.enum(TOKEN_SCOPES))
  .min(1)
  .transform((s) => TOKEN_SCOPES.filter((scope) => s.includes(scope)))
  .refine(
    (s) => (s.some((x) => isInstanceScope(x)) ? s.every((x) => isInstanceScope(x)) : s.includes('read')),
    'A token is for another instance (transfer, pull, or both) or for an agent (read, and more)',
  );

const Id = z.object({ id: z.uuid() });
const Name = z.string().trim().min(1).max(100);
const Patch = z
  .object({ name: Name.optional(), scopes: Scopes.optional() })
  .refine((p) => p.name !== undefined || p.scopes !== undefined, 'Nothing to change');
type _SentPatch = Fits<AccessTokenPatch, z.input<typeof Patch>>;

export async function tokenRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireUser);

  app.get(
    '/api/access-tokens',
    { config: { mcp: notForAgents('tokens are the user’s to give') } },
    async (request): Promise<{ tokens: AccessToken[] }> => {
      const rows = (await db.query(sql`
      SELECT t.id, t.name, t.scopes, t.created_at, t.last_used_at, c.name AS client
      FROM access_tokens t LEFT JOIN oauth_clients c ON c.id = t.client_id
      WHERE t.owner_id = ${currentUser(request).id} ORDER BY t.created_at DESC`)) as {
        id: string;
        name: string;
        scopes: TokenScope[];
        created_at: Date;
        last_used_at: Date | null;
        client: string | null;
      }[];
      return {
        tokens: rows.map((r) => ({
          id: r.id,
          name: r.name,
          scopes: r.scopes,
          createdAt: r.created_at.toISOString(),
          lastUsedAt: r.last_used_at?.toISOString() ?? null,
          ...(r.client && { client: r.client }),
        })),
      };
    },
  );

  /** A new token: the only time it's shown. */
  app.post(
    '/api/access-tokens',
    { config: { mcp: notForAgents('tokens are the user’s to give') } },
    async (request, reply) => {
      const { name, scopes } = z
        .object({
          name: Name,
          // Tokens made before scopes were all for transfers.
          scopes: Scopes.default(['transfer']),
        })
        .parse(request.body);
      const [mine] = (await db.query(sql`
      SELECT count(*)::int AS n FROM access_tokens WHERE owner_id = ${currentUser(request).id}`)) as { n: number }[];
      checkCount(mine!.n, MAX_COUNT.accessTokens, 'access tokens');
      const token = PREFIX + randomBytes(32).toString('base64url');
      const [row] = (await db.query(sql`
      INSERT INTO access_tokens (owner_id, name, token_hash, scopes)
      VALUES (${currentUser(request).id}, ${name}, ${hash(token)}, ${scopes})
      RETURNING id, created_at`)) as { id: string; created_at: Date }[];
      const created: AccessToken = {
        id: row!.id,
        name,
        scopes,
        token,
        createdAt: row!.created_at.toISOString(),
        lastUsedAt: null,
      };
      return reply.code(201).send(created);
    },
  );

  /**
   * An agent's token renamed or given other scopes (an application's connection too: its
   * renewals keep them). It applies to the agent's next request: `/mcp` is stateless.
   */
  app.patch(
    '/api/access-tokens/:id',
    { config: { mcp: notForAgents('tokens are the user’s to give') } },
    async (request): Promise<AccessToken> => {
      const { id } = Id.parse(request.params);
      const { name, scopes } = Patch.parse(request.body);
      const user = currentUser(request);
      const [token] = (await db.query(sql`
        SELECT scopes FROM access_tokens WHERE id = ${id} AND owner_id = ${user.id}`)) as { scopes: TokenScope[] }[];
      if (!token) throw notFound('Token not found');
      const forAgent = (s: TokenScope[]) => s.some((x) => (AGENT_SCOPES as readonly string[]).includes(x));
      if (scopes && forAgent(scopes) !== forAgent(token.scopes))
        throw badRequest('A token for another instance can’t become an agent’s, nor the other way round');
      const [row] = (await db.query(sql`
        UPDATE access_tokens t SET name = COALESCE(${name ?? null}, t.name), scopes = COALESCE(${scopes ?? null}, t.scopes)
        WHERE t.id = ${id} AND t.owner_id = ${user.id}
        RETURNING t.id, t.name, t.scopes, t.created_at, t.last_used_at,
          (SELECT c.name FROM oauth_clients c WHERE c.id = t.client_id) AS client`)) as {
        id: string;
        name: string;
        scopes: TokenScope[];
        created_at: Date;
        last_used_at: Date | null;
        client: string | null;
      }[];
      if (!row) throw notFound('Token not found');
      return {
        id: row.id,
        name: row.name,
        scopes: row.scopes,
        createdAt: row.created_at.toISOString(),
        lastUsedAt: row.last_used_at?.toISOString() ?? null,
        ...(row.client && { client: row.client }),
      };
    },
  );

  app.delete(
    '/api/access-tokens/:id',
    { config: { mcp: notForAgents('tokens are the user’s to give') } },
    async (request) => {
      const { id } = Id.parse(request.params);
      const gone = await db.query(sql`
      DELETE FROM access_tokens WHERE id = ${id} AND owner_id = ${currentUser(request).id} RETURNING id`);
      if (!gone.length) throw notFound('Token not found');
      return { ok: true };
    },
  );
}
