-- Exports rendered on the server (roadmap 6.7, admins only for now): a job per export,
-- run one at a time by the export worker, its files kept in the object store
-- (`exports/<export id>/<position>`) until `expires_at`, then swept with the rows.
-- They don't count in the storage quota (temporary, and admins only).
CREATE TABLE exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- `ExportSettings`, normalised.
  settings jsonb NOT NULL,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'cancelled')),
  -- An address for the files that authorises by itself (an agent's curl): only its hash.
  link_hash text NOT NULL UNIQUE,
  -- The agent that asked for it, by its connection's name (as `imports.agent_name`).
  agent_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  expires_at timestamptz NOT NULL
);
CREATE INDEX exports_owner_idx ON exports (owner_id, created_at DESC);
CREATE INDEX exports_running_idx ON exports (created_at) WHERE status = 'running';
CREATE INDEX exports_expires_idx ON exports (expires_at);

CREATE TABLE export_items (
  export_id uuid NOT NULL REFERENCES exports (id) ON DELETE CASCADE,
  position integer NOT NULL,
  -- Null once the version is deleted for good: a file made already stays until it expires.
  version_id uuid REFERENCES versions (id) ON DELETE SET NULL,
  -- The file's name, given when the export was made (unique in it).
  name text NOT NULL,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'done', 'failed')),
  error text,
  size bigint,
  PRIMARY KEY (export_id, position)
);
