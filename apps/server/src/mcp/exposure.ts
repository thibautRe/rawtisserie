/**
 * Parity between the app and agents (roadmap 8.17): every `/api/` route says, where it's
 * defined, whether agents can do what it does, and through which MCP tools, or why not
 * (`config: { mcp: … }`). A route without it stops the server from starting
 * (`requireMcpExposure`), so a new feature is decided for agents as it's written; the
 * tools named must exist (`mcp/parity.test.ts`).
 *
 *   app.post('/api/tags/rename', { config: { mcp: agents('rename_tag', 'merge_tags') } }, …)
 *   app.post('/api/trash/empty', { config: { mcp: notForAgents('deleting for good stays in the app') } }, …)
 *
 * What only the browser does on top of general routes (copy and paste through the
 * history route) can't be seen here: CLAUDE.md asks for those.
 */
import type { FastifyInstance } from 'fastify';

export type McpExposure =
  /** Agents do it with these tools. */
  | { tools: readonly string[] }
  /** Deliberately not for agents, and why. */
  | { excluded: string };

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Whether agents can do what this route does (see `mcp/exposure.ts`). */
    mcp?: McpExposure;
  }
}

/** The route's capability is the agents' through these MCP tools. */
export const agents = (...tools: [string, ...string[]]): McpExposure => ({ tools });

/** The route isn't for agents, and why (stays in the app, the browser's plumbing…). */
export const notForAgents = (why: string): McpExposure => ({ excluded: why });

/** What every `/api/` route registered so far declared, by `METHOD path`. */
export const declared = new Map<string, McpExposure>();

/** Refuse to register an `/api/` route that doesn't say whether agents get it. Before any route. */
export function requireMcpExposure(app: FastifyInstance) {
  app.addHook('onRoute', (route) => {
    if (!route.url.startsWith('/api/')) return;
    for (const method of [route.method].flat()) {
      if (method === 'HEAD') continue;
      const mcp = route.config?.mcp;
      if (!mcp)
        throw new Error(
          `${method} ${route.url} must say whether agents can do this: config.mcp = agents('tool', …) or ` +
            "notForAgents('why') (apps/server/src/mcp/exposure.ts)",
        );
      declared.set(`${method} ${route.url}`, mcp);
    }
  });
}
