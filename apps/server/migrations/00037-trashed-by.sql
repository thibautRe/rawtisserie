-- What moved a version to the trash, shown in the trash: the app, or an agent (through
-- the MCP server), by the name of its connection. Null for what was trashed before this,
-- and when a version is restored. Shares that may delete (an 'edit' role) will add theirs.
ALTER TABLE versions
  ADD COLUMN trashed_via text CHECK (trashed_via IN ('app', 'agent')),
  ADD COLUMN trashed_via_name text;
