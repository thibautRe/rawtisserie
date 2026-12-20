-- Tag redirects (roadmap 8.19): a tag arriving from elsewhere (an import's files, a
-- transfer from another instance) as `from_tag`, or one under it, arrives as `to_tag`
-- (`Lieux|Paris` → `Places|France|Paris` with `Lieux` → `Places|France`); with no
-- `to_tag`, it's dropped (a tag deleted stays deleted). The longest `from_tag` that
-- applies wins. Renames and deletions may leave one behind; targets are kept final (a
-- rename moves the redirects pointing at what it renames), so redirects never chain.
CREATE TABLE tag_redirects (
  owner_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  from_tag text NOT NULL,
  to_tag text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, from_tag)
);
