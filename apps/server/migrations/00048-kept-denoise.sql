-- Raw denoise kept on the server (roadmap 3.12): one file per photo, made by the browser
-- from the RAW file and uploaded (`denoised/<photo id>` in the object store), read beside
-- the RAW file. Derived data, outside the storage quota; swept when unread for long
-- (`read_at`, `KEPT_UNREAD_DAYS`).
CREATE TABLE kept_denoise (
  photo_id uuid PRIMARY KEY REFERENCES photos (id) ON DELETE CASCADE,
  -- `denoiseKeyName`: the model and the noise corrections it was made with.
  key text NOT NULL,
  size bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX kept_denoise_read_at ON kept_denoise (read_at);
