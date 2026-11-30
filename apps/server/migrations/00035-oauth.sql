-- OAuth 2.1 for agents (roadmap 8.17 phase 2): claude.ai's connectors and other MCP
-- clients sign in rather than being given a token by hand.

-- The applications that may ask: registered by themselves (RFC 7591), or known by the
-- URL of their metadata document (`id` is that URL), read again when it's old.
CREATE TABLE oauth_clients (
  id text PRIMARY KEY,
  name text NOT NULL,
  redirect_uris text[] NOT NULL,
  -- 'registered' (dynamic registration) or 'document' (a client ID metadata document).
  kind text NOT NULL CHECK (kind IN ('registered', 'document')),
  fetched_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Authorization codes, once the user agreed: exchanged once, within minutes.
CREATE TABLE oauth_codes (
  code_hash text PRIMARY KEY,
  client_id text NOT NULL REFERENCES oauth_clients (id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  redirect_uri text NOT NULL,
  code_challenge text NOT NULL,
  scopes text[] NOT NULL,
  token_name text NOT NULL,
  expires_at timestamptz NOT NULL
);

-- A token an application got by signing in: short-lived, renewed with its refresh
-- token (rotated on each use). Revoking it in the settings ends the connection.
ALTER TABLE access_tokens
  ADD COLUMN client_id text REFERENCES oauth_clients (id) ON DELETE CASCADE,
  ADD COLUMN expires_at timestamptz,
  ADD COLUMN refresh_token_hash text UNIQUE,
  ADD COLUMN refresh_expires_at timestamptz;
