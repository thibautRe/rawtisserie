-- Imports through the MCP server (roadmap 8.21).
--
-- An upload started by an agent has an address of its own, which authorises by itself
-- (the agent's HTTP client sends the file there, holding no cookie or token): only its
-- hash is kept, and it expires. `replaces` is the version (a JPEG) the file is the RAW
-- of: merged into it once it's in (roadmap 8.20).
ALTER TABLE uploads
  ADD COLUMN link_hash text UNIQUE,
  ADD COLUMN link_expires_at timestamptz,
  ADD COLUMN replaces uuid REFERENCES versions (id) ON DELETE SET NULL;

-- The agent that made an import, by its connection's name (as `versions.trashed_via_name`).
ALTER TABLE imports ADD COLUMN agent_name text;
