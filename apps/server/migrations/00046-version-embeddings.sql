-- Search by description (roadmap 8.16): each version's image embedding (SigLIP 2), made
-- from its render by `embeddings/queue.ts`, compared with a query's in `photos/query.ts`.
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE version_embeddings (
  version_id uuid PRIMARY KEY REFERENCES versions (id) ON DELETE CASCADE,
  -- The model that made it (`EMBEDDING_MODEL`): another model's are made again.
  model text NOT NULL,
  -- The render it was made from (`versions.render_version`): a newer one is embedded again.
  render_version integer NOT NULL,
  -- Normalised: inner products are cosines.
  embedding halfvec(768) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
