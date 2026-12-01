-- Sharing between accounts (roadmap 8.18), phase 1: share-scoped access.
--
-- A share is a search of its owner's library (`query`, the library's filters as a query
-- string, copied when the share is made) and an audience: accounts of this instance, or
-- links. Viewers read the library through it (`photos/scope.ts`), never past it.

CREATE TABLE shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name text NOT NULL,
  -- The filters, as the library's query string (`normalizeFilterQuery`). Tag renames
  -- follow into it (`followTagRenameInShares`); nothing else changes it.
  query text NOT NULL,
  -- Only 'view' for now: 'adopt' and 'edit' are phases 2 and 3.
  role text NOT NULL DEFAULT 'view' CHECK (role IN ('view', 'adopt', 'edit')),
  -- Viewers may download originals (and so open photos in the developer).
  allow_originals boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX shares_owner ON shares (owner_id);

-- Who a share is for: an account (`user_id`), or a link (`token_hash`, the SHA-256 of its
-- token, shown once). Links may expire; deleting a row revokes it.
CREATE TABLE share_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  share_id uuid NOT NULL REFERENCES shares (id) ON DELETE CASCADE,
  user_id uuid REFERENCES users (id) ON DELETE CASCADE,
  token_hash text UNIQUE,
  -- A link's name, for its owner ("Clients", "Family").
  label text,
  expires_at timestamptz,
  -- When an account first opened it, and when anyone last did.
  accepted_at timestamptz,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT share_members_user_or_link CHECK ((user_id IS NULL) <> (token_hash IS NULL)),
  CONSTRAINT share_members_once UNIQUE (share_id, user_id)
);
CREATE INDEX share_members_user ON share_members (user_id) WHERE user_id IS NOT NULL;
