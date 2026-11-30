/**
 * OAuth 2.1 for agents (roadmap 8.17 phase 2): MCP clients (claude.ai's connectors,
 * Claude Code, others) sign in as the user rather than being given a token by hand.
 *
 * - Discovery: `/.well-known/oauth-protected-resource` (RFC 9728) names this server as
 *   `/mcp`'s authorization server, whose metadata is `/.well-known/oauth-authorization-server`
 *   (RFC 8414). `/mcp`'s 401 points at the first.
 * - Clients: client ID metadata documents (the client id is the document's URL) or
 *   dynamic registration (`/oauth/register`); all public, with PKCE (S256).
 * - The user agrees on the app's page `/oauth/authorize` (signed in), which reads the
 *   request with `GET /api/oauth/authorize` and answers with `POST /api/oauth/authorize`:
 *   a code, sent back to the client's redirect.
 * - `/oauth/token` exchanges it for an access token (an hour) and a refresh token
 *   (rotated on each use), stored as one `access_tokens` row: the connection, listed
 *   in Settings → Agents and revoked there. Its scopes are those the user ticked.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  AGENT_SCOPES,
  type OAuthDecision,
  type OAuthParams,
  type OAuthRequestInfo,
  type TokenScope,
} from '@rawtisserie/api';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { currentUser, requireUser } from '../auth/routes.ts';
import { db, sql } from '../db.ts';
import { MAX_COUNT, RATE_LIMITS } from '../limits.ts';
import { MCP_PATH } from '../mcp/routes.ts';
import { RegistrationError, findClient, redirectHost, redirectMatches, registerClient } from './clients.ts';
import { notForAgents } from '../mcp/exposure.ts';

const ACCESS_TTL_S = 3600;
const REFRESH_TTL_DAYS = 90;
const CODE_TTL_S = 300;
/** Access tokens look like the ones made by hand (`tokenAccess` reads both); refresh tokens apart. */
const ACCESS_PREFIX = 'rtt_';
const REFRESH_PREFIX = 'rtr_';

const hash = (token: string) => createHash('sha256').update(token).digest('base64url');
const secret = (prefix = '') => prefix + randomBytes(32).toString('base64url');

/** This server's origin as clients reach it (behind Caddy: from X-Forwarded-*, `TRUST_PROXY`). */
export const originOf = (request: FastifyRequest) => `${request.protocol}://${request.host}`;

/** Where `/mcp`'s 401 sends clients to learn how to sign in. */
export const resourceMetadataUrl = (request: FastifyRequest) =>
  `${originOf(request)}/.well-known/oauth-protected-resource${MCP_PATH}`;

/** What a client is given without asking: the scopes a token made in the settings has by default. */
const DEFAULT_SCOPES: TokenScope[] = ['read', 'curate', 'edit'];

/** The agent scopes a `scope` parameter names, `read` always among them (unknown ones, as `offline_access`, ignored). */
function requestedScopes(scope: string | undefined): TokenScope[] {
  if (!scope?.trim()) return DEFAULT_SCOPES;
  const asked = scope.split(/\s+/);
  return AGENT_SCOPES.filter((s) => s === 'read' || asked.includes(s));
}

interface CheckedRequest {
  clientId: string;
  client: { name: string; host: string | null };
  redirectUri: string;
  state: string | undefined;
  challenge: string;
  scopes: TokenScope[];
}

/** Where to send an error back to the client (RFC 6749 §4.1.2.1). */
function errorRedirect(redirectUri: string, state: string | undefined, error: string, description: string) {
  const url = new URL(redirectUri);
  url.searchParams.set('error', error);
  url.searchParams.set('error_description', description);
  if (state !== undefined) url.searchParams.set('state', state);
  return url.toString();
}

/**
 * An authorization request checked: what to ask the user about, or what to tell them
 * (no redirect: the client or its redirect is unknown), or where to send them back.
 */
async function checkRequest(
  params: OAuthParams,
  origin: string,
): Promise<CheckedRequest | Exclude<OAuthRequestInfo, { kind: 'ask' }>> {
  const clientId = params.client_id;
  if (!clientId) return { kind: 'error', message: 'The application didn’t say who it is (client_id).' };
  let client;
  try {
    client = await findClient(clientId);
  } catch (err) {
    return {
      kind: 'error',
      message: `The application’s description couldn’t be read: ${err instanceof Error ? err.message : err}`,
    };
  }
  if (!client) return { kind: 'error', message: 'This application isn’t known here: try connecting it again.' };
  const redirectUri = params.redirect_uri ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : undefined);
  if (!redirectUri || !redirectMatches(client.redirectUris, redirectUri))
    return { kind: 'error', message: 'The application asked to send you back somewhere it didn’t register.' };
  const state = params.state;
  const back = (error: string, description: string): { kind: 'redirect'; to: string } => ({
    kind: 'redirect',
    to: errorRedirect(redirectUri, state, error, description),
  });
  if (params.response_type !== 'code') return back('unsupported_response_type', 'Only response_type=code');
  if (!params.code_challenge || params.code_challenge_method !== 'S256')
    return back('invalid_request', 'PKCE with S256 is required');
  if (params.resource && params.resource.replace(/\/$/, '') !== `${origin}${MCP_PATH}`)
    return back('invalid_target', `This server signs in to ${origin}${MCP_PATH} only`);
  return {
    clientId,
    client: { name: client.name, host: client.kind === 'document' ? new URL(client.id).host : null },
    redirectUri,
    state,
    challenge: params.code_challenge,
    scopes: requestedScopes(params.scope),
  };
}

const Params = z.record(z.string(), z.string().max(4000));

/** A token endpoint's error (RFC 6749 §5.2). */
const tokenError = (reply: FastifyReply, error: string, description: string, status = 400) =>
  reply.code(status).header('cache-control', 'no-store').send({ error, error_description: description });

/** A new access token and refresh token for a connection, as the token endpoint answers. */
function issued(access: string, refresh: string, scopes: string[]) {
  return {
    access_token: access,
    token_type: 'Bearer',
    expires_in: ACCESS_TTL_S,
    refresh_token: refresh,
    scope: scopes.join(' '),
  };
}

export async function oauthRoutes(app: FastifyInstance) {
  // Token and revocation requests are forms (RFC 6749): parsed here only.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_request, body, done) =>
    done(null, Object.fromEntries(new URLSearchParams(body as string))),
  );

  // ── Discovery ──

  const protectedResource = async (request: FastifyRequest) => ({
    resource: `${originOf(request)}${MCP_PATH}`,
    authorization_servers: [originOf(request)],
    scopes_supported: [...AGENT_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'RAWtisserie',
  });
  app.get('/.well-known/oauth-protected-resource', protectedResource);
  app.get(`/.well-known/oauth-protected-resource${MCP_PATH}`, protectedResource);

  app.get('/.well-known/oauth-authorization-server', async (request) => {
    const origin = originOf(request);
    return {
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      revocation_endpoint: `${origin}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      scopes_supported: [...AGENT_SCOPES],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    };
  });

  // ── Registration (RFC 7591) ──

  app.post('/oauth/register', { config: { rateLimit: RATE_LIMITS.oauthRegister } }, async (request, reply) => {
    try {
      return reply
        .code(201)
        .header('cache-control', 'no-store')
        .send(await registerClient(request.body));
    } catch (err) {
      if (err instanceof RegistrationError)
        return reply.code(400).send({ error: err.code, error_description: err.message });
      throw err;
    }
  });

  // ── The user's consent (the app's page `/oauth/authorize` calls these, signed in) ──

  app.get(
    '/api/oauth/authorize',
    { config: { mcp: notForAgents('the consent page: the user’s own answer') }, preHandler: requireUser },
    async (request): Promise<OAuthRequestInfo> => {
      const params = Params.parse(request.query);
      const checked = await checkRequest(params, originOf(request));
      if ('kind' in checked) return checked;
      const { host, loopback } = redirectHost(checked.redirectUri);
      return {
        kind: 'ask',
        client: checked.client.name,
        clientHost: checked.client.host,
        redirectHost: host,
        loopback,
        requested: checked.scopes,
      };
    },
  );

  const Decision = z.object({
    params: Params,
    approve: z.boolean(),
    scopes: z.array(z.enum(AGENT_SCOPES)).default([]),
    name: z.string().trim().min(1).max(100),
  }) satisfies z.ZodType<OAuthDecision, unknown>;

  app.post(
    '/api/oauth/authorize',
    { config: { mcp: notForAgents('the consent page: the user’s own answer') }, preHandler: requireUser },
    async (request): Promise<{ to: string }> => {
      const { params, approve, scopes, name } = Decision.parse(request.body);
      const origin = originOf(request);
      const checked = await checkRequest(params, origin);
      if ('kind' in checked) {
        if (checked.kind === 'redirect') return { to: checked.to };
        throw Object.assign(new Error(checked.message), { statusCode: 400 });
      }
      if (!approve)
        return { to: errorRedirect(checked.redirectUri, checked.state, 'access_denied', 'The user said no') };
      const granted = AGENT_SCOPES.filter((s) => s === 'read' || scopes.includes(s));
      const code = secret();
      await db.query(sql`
      INSERT INTO oauth_codes (code_hash, client_id, owner_id, redirect_uri, code_challenge, scopes, token_name, expires_at)
      VALUES (${hash(code)}, ${checked.clientId}, ${currentUser(request).id}, ${checked.redirectUri},
        ${checked.challenge}, ${granted}, ${name}, now() + ${CODE_TTL_S} * interval '1 second')`);
      const url = new URL(checked.redirectUri);
      url.searchParams.set('code', code);
      if (checked.state !== undefined) url.searchParams.set('state', checked.state);
      url.searchParams.set('iss', origin);
      return { to: url.toString() };
    },
  );

  // ── Tokens ──

  const Form = z.record(z.string(), z.string());

  app.post('/oauth/token', { config: { rateLimit: RATE_LIMITS.oauth } }, async (request, reply) => {
    const form = Form.safeParse(request.body);
    if (!form.success) return tokenError(reply, 'invalid_request', 'Send the parameters as a form');
    const f = form.data;
    if (f.grant_type === 'authorization_code') {
      if (!f.code || !f.code_verifier || !f.client_id || !f.redirect_uri)
        return tokenError(reply, 'invalid_request', 'code, code_verifier, client_id and redirect_uri are required');
      // Once only: taken out as it's read.
      const [code] = (await db.query(sql`
        DELETE FROM oauth_codes WHERE code_hash = ${hash(f.code)} RETURNING *`)) as {
        client_id: string;
        owner_id: string;
        redirect_uri: string;
        code_challenge: string;
        scopes: string[];
        token_name: string;
        expires_at: Date;
      }[];
      if (!code || code.expires_at < new Date()) return tokenError(reply, 'invalid_grant', 'Unknown or expired code');
      if (code.client_id !== f.client_id || code.redirect_uri !== f.redirect_uri)
        return tokenError(reply, 'invalid_grant', 'The code was given to another client or redirect');
      if (createHash('sha256').update(f.code_verifier).digest('base64url') !== code.code_challenge)
        return tokenError(reply, 'invalid_grant', 'The code verifier doesn’t match');
      const access = secret(ACCESS_PREFIX);
      const refresh = secret(REFRESH_PREFIX);
      const made = await db.tx(async (tx) => {
        // One connection per application and user: signing in again replaces it.
        await tx.query(
          sql`DELETE FROM access_tokens WHERE owner_id = ${code.owner_id} AND client_id = ${code.client_id}`,
        );
        const [mine] = (await tx.query(sql`
          SELECT count(*)::int AS n FROM access_tokens WHERE owner_id = ${code.owner_id}`)) as { n: number }[];
        if (mine!.n >= MAX_COUNT.accessTokens) return false;
        await tx.query(sql`
          INSERT INTO access_tokens (owner_id, name, token_hash, scopes, client_id, expires_at, refresh_token_hash, refresh_expires_at)
          VALUES (${code.owner_id}, ${code.token_name}, ${hash(access)}, ${code.scopes}, ${code.client_id},
            now() + ${ACCESS_TTL_S} * interval '1 second', ${hash(refresh)},
            now() + ${REFRESH_TTL_DAYS} * interval '1 day')`);
        return true;
      });
      if (!made)
        return tokenError(
          reply,
          'access_denied',
          `The user has ${MAX_COUNT.accessTokens} tokens already: revoke one in the settings`,
        );
      return reply.header('cache-control', 'no-store').send(issued(access, refresh, code.scopes));
    }
    if (f.grant_type === 'refresh_token') {
      if (!f.refresh_token || !f.client_id)
        return tokenError(reply, 'invalid_request', 'refresh_token and client_id are required');
      const access = secret(ACCESS_PREFIX);
      const refresh = secret(REFRESH_PREFIX);
      // Rotated: the old refresh token stops working as the new one is handed out.
      const [row] = (await db.query(sql`
        UPDATE access_tokens SET token_hash = ${hash(access)}, refresh_token_hash = ${hash(refresh)},
          expires_at = now() + ${ACCESS_TTL_S} * interval '1 second',
          refresh_expires_at = now() + ${REFRESH_TTL_DAYS} * interval '1 day'
        WHERE refresh_token_hash = ${hash(f.refresh_token)} AND client_id = ${f.client_id}
          AND refresh_expires_at > now()
        RETURNING scopes`)) as { scopes: string[] }[];
      if (!row) return tokenError(reply, 'invalid_grant', 'Unknown, expired or revoked refresh token');
      return reply.header('cache-control', 'no-store').send(issued(access, refresh, row.scopes));
    }
    return tokenError(reply, 'unsupported_grant_type', 'authorization_code or refresh_token');
  });

  /** RFC 7009: an access or refresh token, and the connection it belongs to, revoked. Always 200. */
  app.post('/oauth/revoke', { config: { rateLimit: RATE_LIMITS.oauth } }, async (request) => {
    const token = Form.safeParse(request.body).data?.token;
    if (token)
      await db.query(sql`
        DELETE FROM access_tokens WHERE client_id IS NOT NULL
          AND (token_hash = ${hash(token)} OR refresh_token_hash = ${hash(token)})`);
    return {};
  });
}
