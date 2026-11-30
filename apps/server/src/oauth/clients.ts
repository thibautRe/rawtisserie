/**
 * The applications that may sign in as a user (roadmap 8.17 phase 2): registered by
 * themselves (RFC 7591), or known by the URL of their client ID metadata document (what
 * claude.ai calls its published identity, and Claude Code's client), read from there.
 * All are public clients: they prove themselves with PKCE, not with a secret.
 */
import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import { db, sql } from '../db.ts';
import { checkAddress } from '../transfer/remote.ts';

export interface OAuthClient {
  id: string;
  name: string;
  redirectUris: string[];
  kind: 'registered' | 'document';
}

/** A metadata document is read again after this long. */
const DOCUMENT_TTL_MS = 24 * 3600_000;
const DOCUMENT_MAX_BYTES = 64 * 1024;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
/** Schemes a redirect may never use: they run or read something in the browser. */
const UNSAFE_SCHEMES = new Set(['javascript:', 'data:', 'file:', 'vbscript:', 'blob:', 'about:']);

const isLoopback = (url: URL) => url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);

/**
 * Whether `uri` may be a redirect: HTTPS, HTTP to this computer (a program the user
 * runs, as Claude Code), or a native application's own scheme; never with a fragment.
 */
export function validRedirect(uri: string): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.hash || UNSAFE_SCHEMES.has(url.protocol)) return false;
  if (url.protocol === 'http:') return isLoopback(url);
  return true;
}

/**
 * Whether `asked` is one of `registered`: the same, or for a loopback redirect the same
 * but for the port, which a program picks when it starts (RFC 8252 §7.3).
 */
export function redirectMatches(registered: readonly string[], asked: string): boolean {
  if (registered.includes(asked)) return true;
  let url: URL;
  try {
    url = new URL(asked);
  } catch {
    return false;
  }
  if (!isLoopback(url)) return false;
  return registered.some((r) => {
    const reg = new URL(r);
    return (
      isLoopback(reg) && reg.hostname === url.hostname && reg.pathname === url.pathname && reg.search === url.search
    );
  });
}

/** The host a redirect goes back to, as the consent page shows it ("this computer" for loopback). */
export function redirectHost(uri: string): { host: string; loopback: boolean } {
  const url = new URL(uri);
  if (isLoopback(url)) return { host: url.hostname, loopback: true };
  return { host: url.host || url.protocol.replace(/:$/, ''), loopback: false };
}

const Registration = z.object({
  redirect_uris: z.array(z.string().max(2000)).min(1).max(10),
  client_name: z.string().trim().max(100).optional(),
});

/** What a client sent to register (RFC 7591), checked; what it's told back. */
export async function registerClient(body: unknown) {
  const parsed = Registration.safeParse(body);
  if (!parsed.success) throw new RegistrationError('invalid_client_metadata', 'redirect_uris is required');
  const { redirect_uris, client_name } = parsed.data;
  const bad = redirect_uris.find((u) => !validRedirect(u));
  if (bad) throw new RegistrationError('invalid_redirect_uri', `Not a redirect this server accepts: ${bad}`);
  const id = randomUUID();
  const name = client_name || 'An application';
  const [row] = (await db.query(sql`
    INSERT INTO oauth_clients (id, name, redirect_uris, kind) VALUES (${id}, ${name}, ${redirect_uris}, 'registered')
    RETURNING created_at`)) as { created_at: Date }[];
  return {
    client_id: id,
    client_id_issued_at: Math.floor(row!.created_at.getTime() / 1000),
    client_name: name,
    redirect_uris,
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  };
}

export class RegistrationError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const Document = z.object({
  client_id: z.string(),
  client_name: z.string().trim().max(100).optional(),
  redirect_uris: z.array(z.string().max(2000)).min(1).max(20),
});

/** Whether a client id is the URL of a metadata document (an HTTPS URL with a path). */
export const isDocumentId = (id: string) => /^https:\/\/[^/]+\/./.test(id);

/** Read a client's metadata document from its URL (the client id), checked. */
async function fetchDocument(id: string): Promise<{ name: string; redirectUris: string[] }> {
  await checkAddress(id);
  const res = await fetch(id, {
    redirect: 'manual',
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`Its metadata document answered ${res.status}`);
  const text = await res.text();
  if (text.length > DOCUMENT_MAX_BYTES) throw new Error('Its metadata document is too large');
  const doc = Document.parse(JSON.parse(text));
  if (doc.client_id !== id) throw new Error('Its metadata document names another client');
  const redirectUris = doc.redirect_uris.filter(validRedirect);
  if (!redirectUris.length) throw new Error('Its metadata document has no redirect this server accepts');
  return { name: doc.client_name || new URL(id).host, redirectUris };
}

/** The client `id` names: registered here, or its metadata document (read when new or old). */
export async function findClient(id: string): Promise<OAuthClient | null> {
  const [row] = (await db.query(sql`
    SELECT id, name, redirect_uris, kind, fetched_at FROM oauth_clients WHERE id = ${id}`)) as {
    id: string;
    name: string;
    redirect_uris: string[];
    kind: 'registered' | 'document';
    fetched_at: Date | null;
  }[];
  const known = row && { id: row.id, name: row.name, redirectUris: row.redirect_uris, kind: row.kind };
  if (!isDocumentId(id)) return known?.kind === 'registered' ? known : null;
  if (known && row!.fetched_at && Date.now() - row!.fetched_at.getTime() < DOCUMENT_TTL_MS) return known;
  let doc: { name: string; redirectUris: string[] };
  try {
    doc = await fetchDocument(id);
  } catch (err) {
    // Unreachable for now: as it was last read, if it ever was.
    if (known) return known;
    throw err;
  }
  await db.query(sql`
    INSERT INTO oauth_clients (id, name, redirect_uris, kind, fetched_at)
    VALUES (${id}, ${doc.name}, ${doc.redirectUris}, 'document', now())
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, redirect_uris = EXCLUDED.redirect_uris, fetched_at = now()`);
  return { id, name: doc.name, redirectUris: doc.redirectUris, kind: 'document' };
}

/**
 * Forget what's left over: codes past their time, connections whose refresh token
 * expired, and registered clients that never got a connection within a day.
 */
export async function sweepOAuth() {
  await db.query(sql`DELETE FROM oauth_codes WHERE expires_at < now()`);
  await db.query(sql`DELETE FROM access_tokens WHERE client_id IS NOT NULL AND refresh_expires_at < now()`);
  await db.query(sql`
    DELETE FROM oauth_clients c WHERE c.kind = 'registered' AND c.created_at < now() - interval '1 day'
      AND NOT EXISTS (SELECT 1 FROM access_tokens t WHERE t.client_id = c.id)
      AND NOT EXISTS (SELECT 1 FROM oauth_codes o WHERE o.client_id = c.id)`);
}

/** Sweep now, then every hour. */
export function startOAuthSweep(log: FastifyBaseLogger): () => void {
  const run = () => sweepOAuth().catch((err) => log.error({ err }, 'could not sweep OAuth leftovers'));
  void run();
  const timer = setInterval(run, 3600_000);
  timer.unref();
  return () => clearInterval(timer);
}
