-- What an access token allows (roadmap 8.17): `transfer` (another instance sending here,
-- what every token made before could do), and for agents through `/mcp`: `read`,
-- `curate`, `edit` and `delete`.
ALTER TABLE access_tokens ADD COLUMN scopes text[] NOT NULL DEFAULT '{transfer}';
ALTER TABLE access_tokens ALTER COLUMN scopes DROP DEFAULT;
ALTER TABLE access_tokens ADD CONSTRAINT access_tokens_scopes_known
  CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY['transfer', 'read', 'curate', 'edit', 'delete']);
