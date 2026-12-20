/**
 * The app's routes, called in-process as a user (`asUser`): what the MCP tools are made
 * of, so they share the routes' queries and checks rather than repeating them.
 */
import type { FastifyInstance } from 'fastify';
import { AS_USER_HEADER, asUser } from '../auth/routes.ts';
import type { SessionUser } from '../auth/sessions.ts';

/** A route's refusal (4xx), in its words: the agent is told why. */
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export class Api {
  app: FastifyInstance;
  user: SessionUser;
  /** Whom the requests are for: the connection's name (`request.actingAgent`). */
  agent: string | null;
  constructor(app: FastifyInstance, user: SessionUser, agent: string | null = null) {
    this.app = app;
    this.user = user;
    this.agent = agent;
  }

  /** The response's bytes (renders; a POST with `body`), or null when the route answers 404. */
  async bytes(url: string, body?: unknown): Promise<{ body: Buffer; type: string } | null> {
    const res = await this.inject(body === undefined ? 'GET' : 'POST', url, body);
    if (res.statusCode === 404) return null;
    if (res.statusCode >= 400) throw failure(res.statusCode, res.body);
    return { body: res.rawPayload, type: String(res.headers['content-type'] ?? '') };
  }

  async request<T>(method: Method, url: string, body?: unknown): Promise<T> {
    const res = await this.inject(method, url, body);
    if (res.statusCode >= 400) throw failure(res.statusCode, res.body);
    return (res.body ? JSON.parse(res.body) : null) as T;
  }

  get = <T>(url: string) => this.request<T>('GET', url);
  post = <T>(url: string, body: unknown = {}) => this.request<T>('POST', url, body);
  patch = <T>(url: string, body: unknown) => this.request<T>('PATCH', url, body);
  put = <T>(url: string, body: unknown) => this.request<T>('PUT', url, body);
  delete = <T>(url: string) => this.request<T>('DELETE', url);

  private inject(method: Method, url: string, body?: unknown) {
    return this.app.inject({
      method,
      url,
      headers: { [AS_USER_HEADER]: asUser(this.user, this.agent) },
      ...(body !== undefined && { payload: body as object }),
    });
  }
}

function failure(status: number, body: string): Error {
  let message = `Request failed (${status})`;
  try {
    const parsed = JSON.parse(body) as { error?: string; issues?: { path: unknown[]; message: string }[] };
    if (parsed.issues?.length)
      message = parsed.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');
    else if (parsed.error) message = parsed.error;
  } catch {
    // Not JSON: the status says enough.
  }
  return status < 500 ? new ApiError(status, message) : new Error(message);
}

/** A query string from filters, arrays as repeated keys (the library's own form). */
export function queryString(fields: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) {
    for (const v of [value ?? []].flat()) if (v !== '' && v !== null) params.append(key, String(v));
  }
  return params.toString();
}
