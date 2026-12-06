/**
 * The library for agents (roadmap 8.17): a Model Context Protocol server at `/mcp`
 * (Streamable HTTP, stateless: a server per request), for an access token with agent
 * scopes (`AGENT_SCOPES`) in `Authorization: Bearer …`. Its tools (`tools.ts`) are those
 * of the token's scopes, and go through the app's own routes as the token's user
 * (`Api`), so they do what the app does, checks included.
 */
import { Readable } from 'node:stream';
import { AGENT_SCOPES, type TokenScope } from '@rawtisserie/api';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { SessionUser } from '../auth/sessions.ts';
import { RATE_LIMITS } from '../limits.ts';
import { originOf, resourceMetadataUrl } from '../oauth/routes.ts';
import { tokenAccess } from '../transfer/tokens.ts';
import { Api } from './api.ts';
import { INSTRUCTIONS, registerTools } from './tools.ts';

export const MCP_PATH = '/mcp';

interface Access {
  tokenId: string;
  /** What the user called it: history entries the agent makes say so. */
  tokenName: string;
  user: SessionUser;
  scopes: TokenScope[];
}

declare module 'fastify' {
  interface FastifyRequest {
    /** The access token of a request to `/mcp`, if it's one for an agent. */
    agent: Access | null;
  }
}

const VERSION = '1.0.0';

export async function mcpRoutes(app: FastifyInstance) {
  app.decorateRequest('agent', null);

  const handler = createMcpHandler(
    ({ authInfo }) => {
      const access = authInfo!.extra!.access as Access;
      const server = new McpServer({ name: 'rawtisserie', version: VERSION }, { instructions: INSTRUCTIONS });
      registerTools(
        server,
        new Api(app, access.user, access.tokenName),
        access.scopes,
        access.tokenName,
        authInfo!.extra!.origin as string,
      );
      return server;
    },
    { onerror: (err) => app.log.warn({ err }, 'mcp') },
  );
  app.addHook('onClose', () => handler.close());

  // Before the rate limit (a preHandler), so that it counts by token.
  app.addHook('onRequest', async (request, reply) => {
    if (request.url !== MCP_PATH && !request.url.startsWith(`${MCP_PATH}?`)) return;
    const access = await tokenAccess(request);
    if (!access || !access.scopes.some((s) => (AGENT_SCOPES as readonly string[]).includes(s))) {
      // Where to sign in (RFC 9728), and what to ask for: OAuth clients (claude.ai) follow it.
      const presented = !!request.headers.authorization;
      const challenge = [
        `Bearer resource_metadata="${resourceMetadataUrl(request)}"`,
        'scope="read curate edit"',
        ...(presented ? ['error="invalid_token"'] : []),
      ].join(', ');
      return reply
        .code(401)
        .header('www-authenticate', challenge)
        .send({ error: 'Sign in, or use an access token for agents (Settings, Agents)' });
    }
    request.agent = access;
  });

  const serve = async (request: FastifyRequest, reply: FastifyReply) => {
    const access = request.agent!;
    const url = new URL(request.url, `${request.protocol}://${request.host}`);
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      for (const v of [value ?? []].flat()) headers.append(name, v);
    }
    const ac = new AbortController();
    reply.raw.on('close', () => !reply.raw.writableFinished && ac.abort());
    const response = await handler.fetch(new Request(url, { method: request.method, headers, signal: ac.signal }), {
      authInfo: {
        token: '',
        clientId: access.tokenId,
        scopes: access.scopes,
        extra: { access, origin: originOf(request) },
      },
      ...(request.body !== undefined && { parsedBody: request.body }),
    });
    reply.code(response.status);
    response.headers.forEach((value, name) => reply.header(name, value));
    return reply.send(response.body ? Readable.fromWeb(response.body as WebReadableStream) : null);
  };
  const config = {
    rateLimit: { ...RATE_LIMITS.mcp, keyGenerator: (request: FastifyRequest) => `mcp:${request.agent?.tokenId}` },
  };
  app.post(MCP_PATH, { config }, serve);
  app.get(MCP_PATH, { config }, serve);
  app.delete(MCP_PATH, { config }, serve);
}
