-- Roadmap 8.24 phases 3 and 4: pulling from another instance, and links that keep two
-- instances in step.

-- What a version shares changed (its curation, metadata, history, trash, its photo's
-- fields or collection path): it takes the next number, and the feed other instances
-- pull (`/api/transfer/pull/versions`) reads versions past a cursor in that order.
CREATE SEQUENCE version_changes;
ALTER TABLE versions ADD COLUMN change_seq bigint NOT NULL DEFAULT nextval('version_changes');
CREATE INDEX versions_change_seq_idx ON versions (change_seq);

CREATE FUNCTION version_changed() RETURNS trigger AS $$
BEGIN
  NEW.change_seq := nextval('version_changes');
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER versions_changed BEFORE UPDATE ON versions FOR EACH ROW
WHEN (
  (OLD.name, OLD.title, OLD.description, OLD.rating, OLD.flag, OLD.color_label, OLD.tags,
    OLD.history_end, OLD.revision, OLD.trashed_at IS NULL, OLD.imported_edits, OLD.photo_id)
  IS DISTINCT FROM
  (NEW.name, NEW.title, NEW.description, NEW.rating, NEW.flag, NEW.color_label, NEW.tags,
    NEW.history_end, NEW.revision, NEW.trashed_at IS NULL, NEW.imported_edits, NEW.photo_id)
)
EXECUTE FUNCTION version_changed();

CREATE FUNCTION photo_changed() RETURNS trigger AS $$
BEGIN
  UPDATE versions SET change_seq = nextval('version_changes') WHERE photo_id = NEW.id;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER photos_changed AFTER UPDATE ON photos FOR EACH ROW
WHEN (
  (OLD.original_filename, OLD.file_modified_at, OLD.collection_id, OLD.camera_make, OLD.camera_model,
    OLD.lens, OLD.iso, OLD.exposure_time, OLD.f_number, OLD.focal_length, OLD.exposure_bias,
    OLD.captured_at, OLD.gps_latitude, OLD.gps_longitude, OLD.artist, OLD.copyright, OLD.exif::text)
  IS DISTINCT FROM
  (NEW.original_filename, NEW.file_modified_at, NEW.collection_id, NEW.camera_make, NEW.camera_model,
    NEW.lens, NEW.iso, NEW.exposure_time, NEW.f_number, NEW.focal_length, NEW.exposure_bias,
    NEW.captured_at, NEW.gps_latitude, NEW.gps_longitude, NEW.artist, NEW.copyright, NEW.exif::text)
)
EXECUTE FUNCTION photo_changed();

-- A collection renamed or moved changes the path of every photo under it.
CREATE FUNCTION collection_changed() RETURNS trigger AS $$
BEGIN
  WITH RECURSIVE sub AS (
    SELECT NEW.id AS id
    UNION ALL SELECT c.id FROM collections c JOIN sub ON c.parent_id = sub.id
  )
  UPDATE versions v SET change_seq = nextval('version_changes')
  FROM photos p WHERE p.id = v.photo_id AND p.collection_id IN (SELECT id FROM sub);
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER collections_changed AFTER UPDATE ON collections FOR EACH ROW
WHEN ((OLD.name, OLD.parent_id) IS DISTINCT FROM (NEW.name, NEW.parent_id))
EXECUTE FUNCTION collection_changed();

-- A connection to pull from (its token has `pull` there) or to send to (`transfer`), or
-- both: what its token allows, as the other side said (`Hello.scopes`).
ALTER TABLE remote_instances
  ADD COLUMN can text[] NOT NULL DEFAULT '{transfer}',
  -- Where pulling got to in the other side's feed (its `change_seq`).
  ADD COLUMN pulled_seq bigint NOT NULL DEFAULT 0,
  -- Where sending got to in this side's feed, for a link's sendings.
  ADD COLUMN pushed_seq bigint NOT NULL DEFAULT 0,
  -- Kept in step (phase 4): pulled from and sent to on a timer and on demand.
  ADD COLUMN link boolean NOT NULL DEFAULT false,
  ADD COLUMN linked_at timestamptz,
  -- How this instance is called there by a link's sendings ("Sent from …"): the address
  -- the link was turned on from.
  ADD COLUMN origin_label text;

-- A transfer sends to the connection, or pulls from it. A pull's items are what it
-- brought (version ids here), added as they arrive; `remaining` what the other side said
-- was left; a link's sending, what it covers of this side's feed (`upto_seq`).
ALTER TABLE transfers
  ADD COLUMN direction text NOT NULL DEFAULT 'send' CHECK (direction IN ('send', 'pull')),
  ADD COLUMN remaining integer NOT NULL DEFAULT 0,
  ADD COLUMN upto_seq bigint,
  ADD COLUMN via_link boolean NOT NULL DEFAULT false;

-- What a pull brought of the other side's settings, as `sent_settings` for sendings:
-- gone there since, it's removed here.
CREATE TABLE pulled_settings (
  remote_id uuid NOT NULL REFERENCES remote_instances (id) ON DELETE CASCADE,
  kind text NOT NULL,
  key text NOT NULL,
  fingerprint text NOT NULL,
  home jsonb,
  PRIMARY KEY (remote_id, kind, key)
);

-- What another instance pulled of a version, as `sent_versions` for sendings: when that
-- instance sends the copy back, the merge's base (`transfer/merge.ts`).
CREATE TABLE pulled_versions (
  owner_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  instance uuid NOT NULL,
  version_id uuid NOT NULL REFERENCES versions (id) ON DELETE CASCADE,
  patch jsonb NOT NULL,
  revision integer NOT NULL,
  PRIMARY KEY (owner_id, instance, version_id)
);

-- A token for an instance pulling from here (read only, the whole library and its originals).
ALTER TABLE access_tokens DROP CONSTRAINT access_tokens_scopes_known;
ALTER TABLE access_tokens ADD CONSTRAINT access_tokens_scopes_known
  CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY['transfer', 'pull', 'read', 'curate', 'edit', 'delete']);

-- Moved to the trash because it was on another instance kept in step (`trashed_via_name`: its address).
ALTER TABLE versions DROP CONSTRAINT versions_trashed_via_check;
ALTER TABLE versions ADD CONSTRAINT versions_trashed_via_check CHECK (trashed_via IN ('app', 'agent', 'instance'));
